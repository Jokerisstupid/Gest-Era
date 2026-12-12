// A 55 ms inference on a 30 Hz feed used to wait until the next frame
// boundary (sometimes another 33 ms). Retain just the newest timestamp.
// The job reads the live video only once the previous inference has settled.
export class LatestFrame {
  private running=false;
  private stopped=false;
  private pending?:number;
  constructor(private process:(time:number)=>Promise<unknown>,private now=()=>performance.now()){}
  stop(){this.stopped=true;this.pending=undefined;}
  push(t:number){
    if(this.stopped)return;
    if(this.running){this.pending=t;return;}
    this.running=true;
    void this.process(t).finally(()=>{
      this.running=false;
      const next=this.pending;
      this.pending=undefined;
      if(next!==undefined && this.now()-next<90)this.push(next);
    });
  }
}
