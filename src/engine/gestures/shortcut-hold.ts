import { thumbDirection } from './hand-shortcuts';
import type { Features, Hand } from './types';

export type HeldAction='lock'|'next'|'previous';
type Pose=HeldAction|'neutral'|'missing';
export interface ShortcutHold { pose:Pose; since:number; last:number; latched:boolean }
export interface ShortcutContext { pages?:{index:number;count:number}; locked:boolean; waitingForPalm:boolean; thumbPages:boolean; editing:boolean }

// All held shortcuts share a latch. A different command needs a visible release.
export function holdStep(previous:ShortcutHold|undefined,pose:Pose,t:number){
  const continuous=previous?.pose===pose && t-previous.last<=250;
  const state:ShortcutHold={pose,since:continuous?previous.since:t,last:t,latched:previous?.latched??false};
  const elapsed=t-state.since;
  let action:HeldAction|undefined;
  if(pose==='neutral' && elapsed>=220)state.latched=false;
  if(pose!=='neutral' && pose!=='missing' && !state.latched && elapsed>=(pose==='lock'?850:550)){
    state.latched=true;action=pose;
  }
  return {state,action};
}

export function shortcutPose(hand:Hand,features:Features,aspect:number,mirror:boolean,policy:ShortcutContext):Pose {
  const [index,middle,ring,pinky]=features.extended;
  if(pinky && !index && !middle && !ring)return 'lock';
  if(policy.locked || policy.editing || !policy.thumbPages || policy.pages?.count===1)return 'neutral';
  const direction=thumbDirection(hand,features,aspect,mirror);
  return direction===1?'next':direction===-1?'previous':'neutral';
}

interface PalmSample { x:number; y:number; t:number }
export interface PageSwipe { samples:PalmSample[]; fired:boolean; releaseSince?:number; rest?:PalmSample; origin?:PalmSample; extreme?:PalmSample }

export function pageSwipeStep(previous:PageSwipe|undefined,hand:Hand,t:number,aspect:number,mirror:boolean,pages?:ShortcutContext['pages']){

  const palm=[0,5,9,13,17].map(i=>hand.landmarks[i]);
  const x=palm.reduce((sum,p)=>sum+p.x,0)/5;
  const y=palm.reduce((sum,p)=>sum+p.y,0)*aspect/5;
  if(previous?.fired){
    const last=previous.samples.at(-1);
    const anchor=previous.rest;
    const still=anchor && Math.hypot(x-anchor.x,y-anchor.y)<.022 && last && t-last.t<=250;
    const rest=still?anchor:{x,y,t};
    const origin=previous.origin;
    const returned=origin && Math.hypot(x-origin.x,y-origin.y)<.035;
    // A deliberate pause at either end arms the reverse sweep. A quick return stays latched.
    const atEnd=pages && (pages.index===0 || pages.index===pages.count-1);
    // After crossing the origin, sustained movement beyond the start
    // is an intentional reverse. A bounce back to the origin stays latched.
    const end=previous.extreme??last;
    const travel=end && origin?end.x-origin.x:0;
    const extreme=end && travel*(x-end.x)<=0?end:{x,y,t};
    const reversed=origin && end && last && t-last.t<=210 && Math.abs(travel)>.03 &&
      (last.x-origin.x)*Math.sign(travel)<-.035 &&
      (x-origin.x)*Math.sign(travel)<-Math.max(.05,Math.abs(travel)*.75) &&
      Math.abs(y-origin.y)<.08 && t-end.t>=150 && t-end.t<=600;
    if(reversed && pages){
      const direction=(mirror?travel:-travel)>0?1 as const:-1 as const;
      if(pages.index+direction>=0 && pages.index+direction<pages.count){
        return {direction,state:{samples:[{x,y,t}],origin:end,extreme:{x,y,t},fired:true}};
      }
    }
    if(t-rest.t<(returned?230:atEnd?360:650))return {state:{samples:[{x,y,t}],rest,origin,extreme,fired:true}};
    return {state:{samples:[{x,y,t}],fired:false}};
  }
  const samples=(previous?.samples??[]).filter(p=>t-p.t<=650);
  if(samples.length && t-samples[samples.length-1].t>300)samples.length=0;
  samples.push({x,y,t});
  const state:PageSwipe={samples,fired:false};
  const wrist=hand.landmarks[0],middle=hand.landmarks[9];
  const palmSize=Math.hypot(middle.x-wrist.x,(middle.y-wrist.y)*aspect);
  const minTravel=Math.max(.032,Math.min(.115,palmSize*.70));
  // A moving window lets a sweep start after any length of stationary hover.
  let path=0,minY=y,maxY=y;
  for(let i=samples.length-2;i>=0;i--){
    const p=samples[i],next=samples[i+1];
    path+=Math.abs(next.x-p.x);
    minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y);
    const dx=x-p.x,travel=Math.abs(dx),elapsed=t-p.t;
    // Require three coherent observations for a short, distant sweep.
    if(travel<.045 && (samples.length-i<3 || elapsed>480 || travel<path*.90))continue;
    const sparseSweep=samples.length-i===2 && elapsed>=100 && elapsed<=300 && travel>=minTravel*1.35;
    if((samples.length-i<3 && !sparseSweep) || elapsed<60 || travel<minTravel || travel/elapsed<minTravel/850)continue;
    // Reject gradual repositioning and single-frame jumps masquerading as sweeps.
    if(elapsed>540 && travel<minTravel*1.5)continue;
    if(travel<path*.80 || travel<(maxY-minY)*1.55)continue;
    const direction=(mirror?-dx:dx)>0?1 as const:-1 as const;
    // At a page boundary moving outwards is often preparation for the
    // real sweep. Don't latch a page turn that the board cannot take.
    if(pages && (pages.index+direction<0 || pages.index+direction>=pages.count)){
      state.samples=[{x,y,t}];
      return {state};
    }
    state.fired=true;
    state.origin=p;state.extreme={x,y,t};
    return {state,direction};
  }
  return {state};
}
