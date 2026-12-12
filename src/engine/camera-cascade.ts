import type { Hand } from './gestures/types';
import type { CameraRegion } from './gesture-crop';
import type { VisionBackend } from './vision-backend';

export interface SearchAnchor { x:number; y:number; size:number; t:number }

// The scene model sees a selfie view. Restore camera space before associating
// hands, including the signed world coordinates used for gesture geometry.
// Display mirroring remains a separate user preference.
export function cameraHand(hand:Hand):Hand {
  return {...hand,
    side:hand.side==='Left'?'Right':hand.side==='Right'?'Left':hand.side,
    landmarks:hand.landmarks.map(p=>({...p,x:1-p.x})),
    worldLandmarks:hand.worldLandmarks?.map(p=>({...p,x:-p.x}))};
}

export function detailWindow(p:SearchAnchor|undefined,aspect:number,t:number):CameraRegion|undefined {
  if(!p || t<p.t || t-p.t>=1700 || !(aspect>0))return;
  const size=Math.max(.4,Math.min(.85,p.size*7));
  const origin=(v:number)=>Math.min(1-size,Math.max(0,v-size/2));
  return {size,x:origin(p.x),y:origin(p.y-p.size*.4/aspect)};
}

// Keep the second VIDEO graph independent. It can move between search
// tiles without corrupting the scene graph's temporal landmark cache.
export class DetailDetector {
  private requested=false;
  private closed=false;
  private backend?:VisionBackend;
  private cooldown=-Infinity;
  start(create:()=>Promise<VisionBackend>){
    if(this.requested || this.closed)return;
    this.requested=true;
    void create().then(detector=>{
      if(this.closed)detector.close();
      else this.backend=detector;
    },()=>{/* A single scene graph still works on memory-limited devices. */});
  }
  get available(){return !!this.backend;}
  ready(t:number){return this.available && t>=this.cooldown;}
  async infer(input:HTMLCanvasElement,t:number){
    if(!this.backend || !this.ready(t))return;
    const result=await this.backend.infer(input,t);
    if(this.closed)return;
    // Budget the extra pass on slow machines. Never queue an older frame.
    if(result.inference>75)this.cooldown=t+250;
    return result;
  }
  close(){
    this.closed=true;
    this.backend?.close();
    this.backend=undefined;
  }
}
