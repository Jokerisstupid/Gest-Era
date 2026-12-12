import type { Hand } from './types';

type Palm = { x:number; y:number; size:number; width:number; side:string; score:number; t:number };
const recoveryMs=800;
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
    if(error>reach || scale>(dt>400?.32:.56) || width>.8)return [];
    if(previous.score>.86 && palm.score>.86 && palm.side!==previous.side && (dt>180 || distance>previous.size*.28))return [];
    return [{hand,palm,cost:error/reach+.7*scale+.25*width+(palm.side!==previous.side?.18:0)}];
  }).sort((a,b)=>a.cost-b.cost);
  const ambiguous=!!ranked[1] && ranked[1].cost-ranked[0].cost<.42;
  return {ambiguous,match:ambiguous?undefined:ranked[0]};
}

export function matchPalm(previous:Palm,hands:Hand[],aspect:number,t:number){
  return rankPalm(previous,hands,aspect,t).match;
}

// Only an explicit pairing can create a presenter track.
export class PresenterHands {
  private draw?:Palm;
  private velocity?:Velocity;
  private command?:Palm;
  private others:Palm[]=[];
  clear(){this.velocity=undefined;this.draw=this.command=undefined;this.others=[];}
  releaseCommand(){this.command=undefined;}
  get paired(){return !!this.draw;}
  get hasCommand(){return !!this.command;}
  pair(role:HandRole, hand:Hand, aspect:number, t:number){
    const palm=palmOf(hand,aspect,t);
    if(!palm)return false;
    if(role==='command' && (!this.draw || matchPalm(this.draw,[hand],aspect,t)))return false;
    if(role==='draw'){this.velocity=undefined;this.command=undefined;this.others=[];}
    else this.others=this.others.filter(other=>!matchPalm(other,[hand],aspect,t));
    this[role]=palm;return true;
  }
  follow(hands:Hand[],aspect:number,t:number){
    if(!this.draw || t-this.draw.t>recoveryMs){this.clear();return {};}
    const candidates=rankPalm(this.draw,hands,aspect,t,recoveryMs,
      this.command||this.others.length||hands.length!==1?undefined:this.velocity);
    if(candidates.ambiguous){this.clear();return {};}
    const draw=candidates.match;
    if(this.command && t-this.command.t>recoveryMs)this.command=undefined;
    const second=this.command && rankPalm(this.command,hands,aspect,t,recoveryMs);
    if(second?.ambiguous)this.command=undefined;
    let command=second?.match;
    if(draw && draw.hand===command?.hand){this.clear();return {};}
    if(!draw){
      // A distorted reading at the presenter's position can fail the size/side check.
      // Do not register it as a bystander and reject the real hand on the next frame.
      const known=this.others.filter(p=>t-p.t<=recoveryMs);
      const visible=hands.filter(h=>h!==command?.hand);
      const updated=known.map(p=>rankPalm(p,visible,aspect,t,recoveryMs).match?.palm??p);
      for(const h of visible){
        const palm=palmOf(h,aspect,t);
        if(!palm || updated.some(p=>matchPalm(p,[h],aspect,t)))continue;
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
    this.others=hands.filter(h=>h!==draw.hand && h!==command?.hand).flatMap(h=>palmOf(h,aspect,t)??[]);
    const dt=t-this.draw.t;
    const dx=draw.palm.x-this.draw.x,dy=draw.palm.y-this.draw.y;
    const speed=Math.hypot(dx,dy*aspect)/dt;
    this.velocity=dt>=12 && dt<=160 && speed<.0028 && speed>.00012?
      {x:dx/dt,y:dy/dt}:undefined;
    this.draw=draw.palm;
    if(command)this.command=command.palm;
    return {draw:draw.hand,command:command?.hand};
  }
}
