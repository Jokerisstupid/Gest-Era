export interface PaperArea { left:number; right:number; top:number; bottom:number }

// Reserve more hand travel for a small sheet while keeping the surrounding controls reachable.
export function paperAxis(value:number,start:number,end:number){
  const lo=Math.max(0,start),hi=Math.min(1,end),span=hi-lo;
  if(span<=0 || span>=.62 || !Number.isFinite(span))return value;
  const paperSpan=.62,outerScale=(1-paperSpan)/(1-span);
  const a=lo*outerScale,b=a+paperSpan;
  if(value<a)return value/outerScale;
  if(value>b)return hi+(value-b)/outerScale;
  return lo+(value-a)*span/paperSpan;
}

export interface HandReach { x:number; y:number; size:number }

// Place the paired resting finger at the middle of the paper even if
// the presenter stands to one side. Leave a continuous path to controls.
export function centerReach(value:number,rest:number,start:number,end:number){
  const origin=Math.max(.25,Math.min(.75,rest));
  const span=end-start;
  // Invert paperAxis at the midpoint of a small sheet.
  const center=span>0&&span<.62?start*.38/(1-span)+.31:(start+end)/2;
  if(value<=origin)return value*center/origin;
  return center+(value-origin)*(1-center)/(1-origin);
}

// Capture once at pairing so a closing fist cannot change the writing gain.
export function reachBounds(hand:HandReach,aspect:number,screenRatio:number){
  const w=Math.max(.30,Math.min(1,hand.size*8));
  const h=Math.max(.34,Math.min(1,w/(screenRatio*aspect)));
  const spanX=Math.max(.27,Math.min(w,h*screenRatio*aspect));
  const left=Math.max(0,Math.min(1-spanX,hand.x-spanX/2));
  const top=Math.max(0,Math.min(1-h,hand.y-h/2));
  return {left,top,width:spanX,height:h};
}

// A presenter can walk closer after pairing. Require a sustained, stationary
// open hand before changing gain. Never chase the finger during a stroke.
export class ReachAdjustment {
  private candidate?:HandReach & {since:number;last:number};
  reset(){this.candidate=undefined;}
  observe(current:HandReach,next:HandReach,aspect:number,t:number,resting:boolean){
    const ratio=next.size/current.size;
    if(!resting || (ratio>.68 && ratio<1.48)){this.reset();return;}
    const c=this.candidate;
    if(!c||t-c.last>220||Math.hypot(next.x-c.x,(next.y-c.y)*aspect)>next.size*.28||
       Math.abs(next.size-c.size)>c.size*.18){
      this.candidate={...next,since:t,last:t};
      return;
    }
    c.last=t;
    if(t-c.since<650)return;
    this.reset();
    return next;
  }
}
