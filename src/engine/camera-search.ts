import type { CameraRegion } from './gesture-crop';

// Sequential search is slow when a distant hand occupies only a few pixels.
// Prioritize a patch of local motion between full-frame and grid passes.
// This is only a search hint. Only the landmarker can produce hand input.
export const motionWidth=48,motionHeight=30;
export class MotionSearch {
  private previous?:Uint8Array;
  private last=-Infinity;
  private candidate?:CameraRegion;
  private until=-Infinity;
  reset(){this.previous=this.candidate=undefined;this.last=this.until=-Infinity;}
  observe(rgba:Uint8ClampedArray,t:number,flipY:boolean){
    const w=motionWidth,h=motionHeight,n=w*h;
    if(rgba.length!==n*4)return;
    const prev=this.previous;
    const levels=new Uint8Array(n);
    let exposure=0;
    for(let i=0;i<n;i++){
      const j=i*4;
      const value=(rgba[j]+2*rgba[j+1]+rgba[j+2])>>2;
      levels[i]=value;
      if(prev)exposure+=value-prev[i];
    }
    const dt=t-this.last;
    this.last=t;
    this.previous=levels;
    if(!prev || dt<=0 || dt>450){this.candidate=undefined;return;}
    exposure/=n;
    // A moving camera, auto-exposure step or flickering room must not
    // pull the search toward one arbitrary corner.
    const weight=new Uint8Array(n);
    let changed=0;
    for(let i=0;i<n;i++){
      const d=Math.abs(levels[i]-prev[i]-exposure);
      if(d>15){changed++;weight[i]=Math.min(55,d-15);}
    }
    if(changed>n*.24){this.candidate=undefined;return;}
    let best=0,bx=0,by=0;
    for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++){
      let score=0;
      for(let j=y-2;j<=y+2;j++)for(let i=x-2;i<=x+2;i++)
        score+=weight[j*w+i]*(3-Math.max(Math.abs(i-x),Math.abs(j-y)));
      if(score>best){best=score;bx=x;by=y;}
    }
    if(best>=180){
      const size=.36,origin=(p:number)=>Math.max(0,Math.min(1-size,p-size/2));
      const y=(by+.5)/h;
      this.candidate={x:origin((bx+.5)/w),y:origin(flipY?1-y:y),size};
      this.until=t+380;
    }
  }
  focus(t:number,misses:number){
    // Keep deterministic scans for still hands, people and moving backgrounds.
    return misses%4===1 && t<=this.until?this.candidate:undefined;
  }
}
