import { distance } from './features';
import type { Features, Hand } from './types';

export interface PinchState {
  pinching:boolean;
  closeFrames:number;
  closeSince?:number;
  releaseFrames?:number;
}

export function observePinch(previous:PinchState,pose:Features,limits:{enter:number;exit:number},t:number,mobile=false):PinchState{
  const open={pinching:false,closeFrames:0,closeSince:undefined,releaseFrames:0};
  if(pose.gesture==='FIST')return open;
  if(previous.pinching){
    const releaseFrames=pose.pinch>=limits.exit?(previous.releaseFrames??0)+1:0;
    if(releaseFrames && (!mobile || pose.pinch>=limits.exit+.10 || releaseFrames>=2))return open;
    return {pinching:true,closeFrames:previous.closeFrames,closeSince:previous.closeSince,releaseFrames};
  }
  if(pose.pinch>=limits.enter)return open;
  const closeSince=previous.closeSince??t,closeFrames=previous.closeFrames+1;
  return {pinching:closeFrames>=2 && t-closeSince>=24,closeFrames,closeSince,releaseFrames:0};
}

// A partial curl alone is ambiguous. Require an observed open reference,
// converging tips in world space, visible image closure and repeated evidence.
// This second path is for pen strokes only, never clicks or commands.
export interface Closure {
  open:number; openedAt:number; t:number; count:number; since:number; active:boolean;
}
export function penClosure(last:Closure|undefined,hand:Hand,pose:Features,aspect:number,t:number){
  const world=hand.worldLandmarks,p=hand.landmarks;
  if(world?.length!==21 || pose.gesture==='FIST' || pose.gesture==='PEACE' ||
      pose.gesture==='POINT' || !world.every(v=>Number.isFinite(v.x+v.y+(v.z??0))))return;
  const gap=(a:number,b:number)=>Math.hypot(p[a].x-p[b].x,(p[a].y-p[b].y)*aspect);
  const projected=gap(4,8)/Math.max(.001,gap(0,9),gap(5,17));
  const ratio=pose.pinch;
  if(ratio>.74 && projected>.68 && pose.extended.filter(Boolean).length>=2){
    const open=last && t-last.t<180?last.open*.7+ratio*.3:ratio;
    return {open,openedAt:t,t,count:0,since:t,active:false};
  }
  if(!last || t-last.t>700 || (!last.active && t-last.openedAt>5000))return;
  const approach=distance(world[4],world[8])/Math.max(.0001,distance(world[2],world[6]));
  const separated=ratio>=Math.min(.68,last.open*.82) || projected>.74 || approach>1.04;
  if(last.active && !separated)return {...last,t};
  const close=!pose.extended.every(Boolean) && ratio<Math.min(.56,last.open*.68) && projected<.58 && approach<.86 &&
    distance(world[8],world[0])>pose.palm*1.18 && distance(world[4],world[5])<pose.palm*.53;
  const consecutive=t-last.t<=200 && last.count>0;
  const count=close?(consecutive?last.count+1:1):0,since=close && consecutive?last.since:t;
  return {...last,t,count,since,active:count>=3 && t-since>=90};
}
