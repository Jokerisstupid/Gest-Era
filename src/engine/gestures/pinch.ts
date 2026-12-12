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
  extension:number; aperture:number;
  samples?:{t:number;curled:boolean}[]; open:number; openedAt:number; t:number; count:number; since:number; active:boolean;
}
export function penClosure(last:Closure|undefined,hand:Hand,pose:Features,aspect:number,t:number){
  const world=hand.worldLandmarks,p=hand.landmarks;
  if(world?.length!==21 || pose.gesture==='FIST' || pose.gesture==='PEACE' ||
      pose.gesture==='POINT' || !world.every(v=>Number.isFinite(v.x+v.y+(v.z??0))))return;
  const gap=(a:number,b:number)=>Math.hypot(p[a].x-p[b].x,(p[a].y-p[b].y)*aspect);
  const projected=gap(4,8)/Math.max(.001,gap(0,9),gap(5,17));
  const ratio=pose.pinch;
  const reach=distance(world[8],world[0])/pose.palm;
  if(ratio>.74 && projected>.68 && pose.extended.filter(Boolean).length>=2){
    const smooth=(old:number|undefined,value:number)=>last && old && t-last.t<180?old*.7+value*.3:value;
    return {open:smooth(last?.open,ratio),extension:smooth(last?.extension,reach),
      aperture:smooth(last?.aperture,projected),openedAt:t,t,count:0,since:t,active:false};
  }
  if(!last || t-last.t>700 || (!last.active && t-last.openedAt>8000))return;
  // Compare tip separation to the paired user's open hand and the distance
  // between the bases of the two fingers. A closing index can alternate
  // between extended and bent as the fingertips occlude one another.
  const approach=distance(world[4],world[8])/Math.max(.0001,distance(world[2],world[6]));
  const thumb=distance(world[4],world[5])/pose.palm;
  const opposed=thumb<.54 && reach>1.18 && approach<.91;
  const compressed=reach<last.extension*.92 && projected<last.aperture*.74;
  const close=opposed && ratio<Math.min(.62,last.open*.75) && projected<Math.min(.68,last.aperture*.88);
  const separated=ratio>=Math.min(.68,last.open*.82) || projected>.74 || approach>1.04 || thumb>.65;
  const fresh=t>last.t && t-last.t<=250;
  if(last.active && fresh && !separated)return {...last,t};
  // A blank frame contributes no votes. Evidence must span at least 90 ms
  // and fit in a short window, with actual flexion on multiple samples.
  const samples=fresh && !separated && last.count?(last.samples??[]).filter(s=>t-s.t<=460):[];
  if(close)samples.push({t,curled:!pose.extended[0] || compressed});
  const since=samples[0]?.t??t,count=samples.length;
  const bent=samples.filter(s=>s.curled).length;
  return {...last,t,count,samples,since,active:close && count>=3 && bent>=2 && t-since>=90};
}
