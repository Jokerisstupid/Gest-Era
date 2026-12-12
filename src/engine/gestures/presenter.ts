import { extractFeatures, palmPose } from './features';
import type { Hand } from './types';

type Palm = { x:number; y:number; size:number; width:number; side:string; score:number; t:number };
const recoveryMs=800;
// Preserve rival evidence even when a tighter crop temporarily hides it.
const rivalLifetime=800;
export const isolatedRecoveryMs=2600;
export type HandRole = 'draw' | 'command';
export function palmOf(hand:Hand, aspect:number, t:number):Palm | undefined {
  const p=hand.landmarks;
  if(p.length!==21 || p.some(v=>!Number.isFinite(v.x)||!Number.isFinite(v.y)))return;
  const dist=(a:number,b:number)=>Math.hypot(p[a].x-p[b].x,(p[a].y-p[b].y)*aspect);
  const size=dist(0,9), width=dist(5,17);
  // Judge the resolution available in the original feed, not the percentage
  // of the room in view. A 24 px palm in a 1920 px feed was discarded.
  const scale=960/Math.max(960,Math.min(1920,hand.sourceWidth??960));
  if(size<.018*scale || width<.009*scale)return;
  return {x:(p[0].x+p[9].x+p[5].x+p[17].x)/4,y:(p[0].y+p[9].y+p[5].y+p[17].y)/4,
    size,width,side:hand.side,score:hand.score,t};
}
type Velocity={x:number;y:number};
function rankPalm(previous:Palm, hands:Hand[], aspect:number,t:number,maxAge=400,velocity?:Velocity) {
  const dt=t-previous.t;
  if(dt<0 || dt>maxAge)return {ambiguous:false};
  const ranked=hands.flatMap(hand=>{
    const palm=palmOf(hand,aspect,t);
    if(!palm)return [];
    const distance=Math.hypot(palm.x-previous.x,(palm.y-previous.y)*aspect);
    const scale=Math.abs(Math.log(palm.size/previous.size));
    const width=Math.abs(Math.log(palm.width/previous.width));
    // Knuckle span collapses when the hand turns edge-on. Compare the
    // wrist and middle MCP segment independently of projected width.
    const roll=dt<=200 && scale<.3 && distance<previous.size*.62 &&
      Math.min(previous.width/previous.size,palm.width/palm.size)<.48;
    const reach=dt>400?Math.min(.10,previous.size*.75):Math.min(.21,previous.size*.48+Math.min(dt,230)*.00085);
    // A fast sweep can travel farther than the stationary gate during a
    // missed frame. Permit only motion along the last confirmed trajectory.
    let error=distance;
    if(velocity && dt>0 && dt<=220 && palm.side===previous.side && scale<.35 && width<.48){
      const horizon=Math.min(dt,150);
      const residual=Math.hypot(palm.x-previous.x-velocity.x*horizon,
        (palm.y-previous.y-velocity.y*horizon)*aspect);
      if(distance<.30 && residual<reach*.78)error=Math.min(distance,residual+reach*.18);
    }
    if(error>reach || scale>(dt>400?.32:.56) || (width>.8 && !roll))return [];
    if(!roll && previous.score>.86 && palm.score>.86 && palm.side!==previous.side && (dt>180 || distance>previous.size*.28))return [];
    return [{hand,palm,cost:error/reach+.7*scale+.25*width+(palm.side!==previous.side?.18:0)}];
  }).sort((a,b)=>a.cost-b.cost);
  const ambiguous=!!ranked[1] && ranked[1].cost-ranked[0].cost<.42;
  return {ambiguous,match:ambiguous?undefined:ranked[0]};
}

export function matchPalm(previous:Palm,hands:Hand[],aspect:number,t:number){
  return rankPalm(previous,hands,aspect,t).match;
}

// VIDEO can briefly report both the previous and the new position of the
// same palm during a sweep. Never pick one of two overlapping detections.
// Suppress a single suspect frame only when the previous scene was isolated.
function overlappingPalms(hands:Hand[],aspect:number,t:number) {
  if(hands.length!==2)return false;
  const [a,b]=hands.map(h=>palmOf(h,aspect,t));
  if(!a || !b || a.side!==b.side || Math.abs(Math.log(a.size/b.size))>.28)return false;
  const size=Math.min(a.size,b.size);
  return Math.hypot(a.x-b.x,(a.y-b.y)*aspect)<size*.48;
}

// A foreshortened palm may produce two differently scaled instances at
// nearly the same location. This only authorizes withholding a frame.
// Never choose between the two or acquire a new hand on this evidence.
function duplicateRoll(hands:Hand[],previous:Palm,aspect:number,t:number){
  if(hands.length!==2)return false;
  const [a,b]=hands.map(h=>palmOf(h,aspect,t));
  if(!a || !b || a.side!==b.side || a.side!==previous.side)return false;
  const size=Math.min(a.size,b.size);
  return Math.min(a.width/a.size,b.width/b.size)<.50 &&
    Math.abs(Math.log(a.size/b.size))<.38 &&
    Math.hypot(a.x-b.x,(a.y-b.y)*aspect)<size*.48 &&
    [a,b].every(p=>Math.hypot(p.x-previous.x,(p.y-previous.y)*aspect)<previous.size*1.5);
}

// Only an explicit pairing can create a presenter track.
export class PresenterHands {
  private draw?:Palm;
  private velocity?:Velocity;
  private command?:Palm;
  private others:Palm[]=[];
  private lastOpen=false;
  private sweep?:{start:Palm;last:Palm;count:number};
  private conflictUntil=-Infinity;
  private overlapAt=-Infinity;
  private rollAt=-Infinity;
  private visible:(Palm & {neutral:boolean})[]=[];
  // Track a possible return independently of the right to control the board.
  // Require an isolated, upright palm that reappears at the same location
  // and scale. A high-confidence open observation must finish the sequence.
  private verifyReturn(hands:Hand[],aspect:number,t:number){
    const old=this.draw!;
    if(!hands.length && this.visible.length && t-this.visible.at(-1)!.t<=360)return;
    const track=this.visible;
    this.visible=[];
    if(t-old.t<=recoveryMs || hands.length!==1 || this.command || this.others.length ||
       this.conflictUntil>old.t)return;
    const hand=hands[0],p=palmOf(hand,aspect,t);
    if(!p || p.side!==this.trustedSide || p.score<.65 ||
      Math.abs(Math.log(p.size/old.size))>.24 || Math.abs(Math.log(p.width/old.width))>.36 ||
      Math.hypot(p.x-old.x,(p.y-old.y)*aspect)>Math.min(.10,old.size) ||
      hand.landmarks[9].y>=hand.landmarks[0].y || palmPose(hand,aspect)!=='OPEN_PALM')return;
    const f=extractFeatures(hand,undefined,aspect);
    if(!f || f.gesture==='PINCH' || f.gesture==='POINT' || f.gesture==='PEACE' || f.gesture==='FIST')return;
    // Location evidence can arrive before the fingers open. Two independent
    // neutral observations must close the track before it can control input.
    const sample={...p,neutral:f.pinch>.62};
    const last=track.at(-1);
    const consistent=last && t-last.t<=360 && t-last.t>=15 &&
      Math.hypot(p.x-last.x,(p.y-last.y)*aspect)<p.size*.6;
    this.visible=consistent?[...track.slice(-4),sample]:[sample];
    const prior=this.visible.at(-2);
    if(this.visible.length>=3 && t-this.visible[0].t>=140 && p.score>.78 && f.pinch>.65 &&
      prior?.neutral && this.visible.reduce((sum,q)=>sum+q.score,0)/this.visible.length>.72){
      return {hand,palm:p,cost:1};
    }
  }
  private pending?:Palm;
  private trail:Palm[]=[];
  // A hand lowering out of view can return from below the last detection.
  // Use the paired hand's recent path and scale, never a room-wide search.
  private returningFromBelow(p:Palm,aspect:number){
    const last=this.draw!;
    const history=this.trail.filter(q=>last.t-q.t<=520 && q.side===this.trustedSide && q.score>.86);
    if(history.length<5 || p.score<.88 || p.y<last.y || last.y<.56)return false;
    const start=history[0];
    const span=history.map(q=>q.size).sort((a,b)=>a-b)[history.length>>1];
    return (last.y-start.y)*aspect>span*.42 && (p.y-last.y)*aspect<span*1.25 &&
      Math.abs(p.x-last.x)<span && Math.abs(Math.log(p.size/span))<.25 &&
      history.some(q=>Math.abs(q.x-p.x)<span*.4);
  }
  private trustedSide?:string;
  private recentMatches=0;
  private confirmations=0;
  get lastDrawingPalm(){return this.draw;}
  private resetMotion(){
    this.lastOpen=false;this.sweep=undefined;this.velocity=this.pending=undefined;
    this.overlapAt=this.conflictUntil=-Infinity;
    this.trustedSide=undefined;this.trail=[];this.visible=[];this.rollAt=-Infinity;
    this.recentMatches=this.confirmations=0;
  }
  clear(){this.resetMotion();this.draw=this.command=undefined;this.others=[];}
  releaseCommand(){this.command=undefined;}
  get paired(){return !!this.draw;}
  get hasCommand(){return !!this.command;}
  pair(role:HandRole, hand:Hand, aspect:number, t:number){
    const palm=palmOf(hand,aspect,t);
    if(!palm)return false;
    if(role==='command' && (!this.draw || matchPalm(this.draw,[hand],aspect,t)))return false;
    if(role==='draw'){this.resetMotion();this.trustedSide=palm.side;this.command=undefined;this.others=[];}
    else this.others=this.others.filter(other=>!matchPalm(other,[hand],aspect,t));
    this[role]=palm;return true;
  }
  // Require multiple consistent observations for an isolated hand that passed
  // outside the narrow match gate. Never extend the gate across a crossing.
  private confirmReturn(hands:Hand[],aspect:number,t:number){
    const previous=this.draw;
    const last=this.pending;
    // Only an already isolated return track can finish verification when a
    // second, clearly separate hand enters. A crossing cancels the attempt.
    const continuing=last && this.confirmations>=1 && hands.length===2 && t-last.t<=180 &&
      t-last.t>=15 && previous && t-previous.t>recoveryMs;
    const hand=continuing?rankPalm(last,hands,aspect,t,180).match?.hand:hands[0];
    const rival=continuing && hands.find(h=>h!==hand);
    const other=rival && palmOf(rival,aspect,t);
    const distinct=other && other.side!==this.trustedSide && other.score>.85 &&
      Math.hypot(other.x-last.x,(other.y-last.y)*aspect)>Math.max(.26,2.6*last.size);
    const p=hand && (hands.length===1 || distinct) && palmOf(hand,aspect,t);
    // One blank frame between good observations is common on low-FPS CPUs.
    if(!hands.length && last && t-last.t<=210)return;
    const count=this.confirmations;
    this.pending=undefined;this.confirmations=0;
    if(!previous || !hand || !p || this.command || this.others.length || (!distinct && t<this.conflictUntil) ||
       p.side!==this.trustedSide || p.score<.72 ||
       Math.abs(Math.log(p.size/previous.size))>.36)return;
    const dx=p.x-previous.x,dy=(p.y-previous.y)*aspect;
    const near=Math.hypot(dx,dy)<=Math.min(.14,previous.size*1.6);
    const v=this.velocity;
    const along=v && dx*v.x+dy*v.y*aspect>0 &&
      Math.hypot(dx-v.x*180,dy-v.y*180*aspect)<previous.size*1.6 &&
      Math.hypot(dx,dy)<Math.min(.29,previous.size*4);
    const longGap=t-previous.t>recoveryMs;
    if(!near && (longGap?!this.returningFromBelow(p,aspect):!along))return;
    if(longGap){
      const f=extractFeatures(hand,undefined,aspect);
      if(!f || f.pinch<.62 || palmPose(hand,aspect)!=='OPEN_PALM' ||
         hand.landmarks[9].y>=hand.landmarks[0].y)return;
    }
    this.pending=p;
    if(!last || t-last.t>280 || t-last.t<15 ||
       Math.hypot(p.x-last.x,(p.y-last.y)*aspect)>p.size*.95 ||
       Math.abs(Math.log(p.size/last.size))>.23)return;
    this.confirmations=count+1;
    if(longGap && this.confirmations<2)return;
    return {hand,palm:p,cost:1};
  }
  // A rapid open-palm sweep can outrun the ROI in one camera interval.
  // Require motion at two successive locations, consistent hand scale,
  // direction and pose. Never use this path to resume a pen or command.
  private followSweep(hands:Hand[],aspect:number,t:number){
    const old=this.draw!,hand=hands[0],last=this.sweep;
    if(!hand && last && t-last.last.t<160)return;
    this.sweep=undefined;
    if(hands.length!==1 || this.command || this.others.length || t<this.conflictUntil ||
       !this.lastOpen || this.recentMatches<3 || t-old.t>490)return;
    const p=palmOf(hand,aspect,t);
    if(!p || p.side!==this.trustedSide || p.score<.8 || Math.abs(Math.log(p.size/old.size))>.32 ||
       Math.abs(Math.log(p.width/old.width))>.55 || palmPose(hand,aspect)!=='OPEN_PALM' ||
       (extractFeatures(hand,undefined,aspect)?.pinch??0)<.62)return;
    const dx=p.x-old.x,dy=(p.y-old.y)*aspect;
    if(Math.abs(dx)>Math.min(.42,old.size*6) || Math.abs(dx)<1.9*Math.abs(dy))return;
    const prior=last?.last;
    const consistent=prior && t-prior.t>=12 && t-prior.t<=210 && (prior.x-old.x)*dx>0 &&
      Math.abs(p.x-prior.x)<Math.min(.17,p.size*2) && Math.abs(p.y-prior.y)*aspect<p.size*.75;
    const track=consistent?{...last,last:p,count:last.count+1}:{start:p,last:p,count:1};
    this.sweep=track;
    const evidence=(track.start.x-old.x)*(p.x-track.start.x);
    if(track.count>=2 && evidence>Math.abs(dx)*p.size*.12)return {hand,palm:p,cost:1};
  }
  follow(hands:Hand[],aspect:number,t:number){
    if(!this.draw)return {};
    const isolated=!this.command && !this.others.length && this.draw.t>=this.conflictUntil;
    // Maintain the isolated track without emitting anything. Beyond the fast
    // gate a raised palm has to be verified on three consecutive samples.
    if(t-this.draw.t>(isolated?isolatedRecoveryMs:recoveryMs)){this.clear();return {};}
    if(isolated && t-this.draw.t<=205 && duplicateRoll(hands,this.draw,aspect,t) &&
       (this.recentMatches>=3 || t-this.rollAt<=105)){
      if(this.recentMatches>=3)this.rollAt=t;
      this.overlapAt=t;this.recentMatches=0;this.pending=undefined;
      return {};
    }
    if(this.recentMatches>=3 && t-this.draw.t<=recoveryMs && !this.command && !this.others.length && t>=this.conflictUntil &&
        t-this.overlapAt>400 && overlappingPalms(hands,aspect,t)){
      this.overlapAt=t;this.pending=undefined;this.recentMatches=0;return {};
    }
    if(hands.length>1 || this.command)this.conflictUntil=t+1200;
    const candidates=rankPalm(this.draw,hands,aspect,t,recoveryMs,
      this.command||this.others.length||hands.length!==1?undefined:this.velocity);
    if(candidates.ambiguous){this.clear();return {};}
    const draw=candidates.match??this.followSweep(hands,aspect,t)??this.confirmReturn(hands,aspect,t)??this.verifyReturn(hands,aspect,t);
    if(this.command && t-this.command.t>recoveryMs)this.command=undefined;
    const second=this.command && rankPalm(this.command,hands,aspect,t,recoveryMs);
    if(second?.ambiguous)this.command=undefined;
    let command=second?.match;
    if(draw && draw.hand===command?.hand){this.clear();return {};}
    if(!draw){
      if(t-this.draw.t>recoveryMs || hands.length>1)this.recentMatches=0;
      // A distorted reading at the presenter's position can fail the size/side check.
      // Do not register it as a bystander and reject the real hand on the next frame.
      const known=this.others.filter(p=>t-p.t<=recoveryMs);
      const visible=hands.filter(h=>h!==command?.hand);
      const updated=known.map(p=>rankPalm(p,visible,aspect,t,recoveryMs).match?.palm??p);
      for(const h of visible){
        const palm=palmOf(h,aspect,t);
        if(!palm || this.pending || this.sweep || updated.some(p=>matchPalm(p,[h],aspect,t)))continue;
        const distance=Math.hypot(palm.x-this.draw.x,(palm.y-this.draw.y)*aspect);
        if(distance>Math.max(.14,this.draw.size*1.25))updated.push(palm);
      }
      this.others=updated;
      return {};
    }
    // A previously ignored hand moving into the presenter's path is still a bystander.
    for(const other of this.others){
      const rival=rankPalm(other,[draw.hand],aspect,t,recoveryMs).match;
      if(rival && rival.cost<=draw.cost+.10){this.clear();return {};}
      if(command){const otherMatch=rankPalm(other,[command.hand],aspect,t,recoveryMs).match;
        if(otherMatch && otherMatch.cost<=command.cost+.10){this.command=undefined;command=undefined;}
      }
    }
    const rivals=hands.filter(h=>h!==draw.hand && h!==command?.hand);
    const hidden=this.others.filter(p=>t-p.t<=rivalLifetime &&
      !rankPalm(p,rivals,aspect,t,rivalLifetime).match);
    this.others=[...rivals.flatMap(h=>palmOf(h,aspect,t)??[]),...hidden].slice(0,3);
    this.sweep=undefined;
    const dt=t-this.draw.t;
    const dx=draw.palm.x-this.draw.x,dy=draw.palm.y-this.draw.y;
    const speed=Math.hypot(dx,dy*aspect)/dt;
    this.velocity=dt>=12 && dt<=160 && speed<.0028 && speed>.00012?
      {x:dx/dt,y:dy/dt}:undefined;
    this.pending=undefined;this.confirmations=0;
    this.visible=[];this.rollAt=-Infinity;
    this.recentMatches=hands.length===1?this.recentMatches+1:0;
    // A low-confidence left/right flip while the wrist rolls should not
    // redefine which hand may rejoin after a gap.
    if(draw.palm.score>.9 && draw.palm.side===this.draw.side && this.recentMatches>=3)this.trustedSide=draw.palm.side;
    this.lastOpen=hands.length===1 && palmPose(draw.hand,aspect)==='OPEN_PALM';
    if(dt>recoveryMs || this.command || hands.length>1)this.trail=[];
    else this.trail=[...this.trail.slice(-19),draw.palm];
    this.draw=draw.palm;
    if(command)this.command=command.palm;
    return {draw:draw.hand,command:command?.hand};
  }
}
