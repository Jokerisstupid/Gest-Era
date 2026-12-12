import { extractFeatures, palmPose } from './features';
import { matchPalm, palmOf } from './presenter';
import type { Features, Hand } from './types';

export function fingerCount(hand:Hand,aspect:number){
  const features=extractFeatures(hand,undefined,aspect);
  if(!features || features.gesture==='FIST')return 0;
  const fingers=features.extended.filter(Boolean).length;
  const p=hand.landmarks, dx=p[5].x-p[17].x,dy=(p[5].y-p[17].y)*aspect;
  // A straight thumb resting across the palm should not turn a four into a five.
  const outward=(p[4].x-p[5].x)*dx+(p[4].y-p[5].y)*aspect*dy;
  const thumb=features.thumb && (!fingers || outward>.04*(dx*dx+dy*dy));
  return fingers+Number(thumb);
}

type Palm=NonNullable<ReturnType<typeof palmOf>>;
export class NumberPairing {
  requested=0;
  private palm?:Palm;
  private since=0;
  request(count:number){this.requested=count;this.palm=undefined;}
  observe(hands:Hand[],aspect:number,t:number){
    if(!this.requested)return;
    const matches=hands.filter(h=>fingerCount(h,aspect)===this.requested);
    const hand=matches[0],palm=hand&&palmOf(hand,aspect,t);
    if(matches.length!==1 || !palm || Math.abs(palm.x-.5)>.23 || Math.abs(palm.y-.5)>.30){
      this.palm=undefined;return;
    }
    if(!this.palm || t-this.palm.t>240 || matchPalm(this.palm,hands,aspect,t)?.hand!==hand)this.since=t;
    this.palm=palm;
    if(t-this.since>=800){this.request(0);return palm;}
  }
}

export { palmPose } from './features';

// A raised, still palm is an intentional alternative to cycling a fist.
// It must stay alone, in view, with the thumb and index separated. Rejoining
// a session also requires agreement with the last known presenter.
export class SteadyPalm {
  private start?:Palm;
  private last?:Palm;
  private count=0;
  progress=0;
  reset(){this.start=this.last=undefined;this.count=this.progress=0;}
  observe(hands:Hand[],aspect:number,t:number,returning?:Palm){
    const hand=hands.length===1?hands[0]:undefined;
    const p=hand&&palmOf(hand,aspect,t);
    const distanceTo=(a:Palm,b:Palm)=>Math.hypot(a.x-b.x,(a.y-b.y)*aspect);
    // A missed camera sample does not count as progress and need not
    // restart a nearly complete hold. A rival or changed pose still does.
    if(!hands.length && this.last && t-this.last.t<=200)return;
    if(!hand || !p || p.score<.70 || p.x<.09 || p.x>.91 || p.y>.79 ||
       hand.landmarks[0].y<=hand.landmarks[9].y ||
       palmPose(hand,aspect)!=='OPEN_PALM' || (extractFeatures(hand,undefined,aspect)?.pinch??0)<.62 ||
       (returning && (p.side!==returning.side || Math.abs(Math.log(p.size/returning.size))>.5 ||
         distanceTo(p,returning)>Math.min(.30,Math.max(.09,returning.size*4))))){
      this.reset();return;
    }
    if(!this.start || !this.last || p.side!==this.last.side || t<=this.last.t || t-this.last.t>210 ||
       distanceTo(p,this.start)>Math.max(.012,p.size*.46) || Math.abs(Math.log(p.size/this.start.size))>.28){
      this.reset();this.start=p;
    }
    this.last=p;
    this.count++;
    const dwell=returning?350:850;
    this.progress=Math.min(1,(t-this.start.t)/dwell);
    if(this.progress===1 && this.count>=(returning?4:6)){this.reset();return p;}
  }
}

export class HandCyclePairing {
  private palm?:Palm;
  private stable='';
  private pending='';
  private since=0;
  private started=0;
  cycles=0;

  reset(){
    this.palm=undefined;
    this.stable=this.pending='';
    this.cycles=0;
  }

  observe(hands:Hand[],aspect:number,t:number){
    if(!hands.length && this.palm && t-this.palm.t<=350){
      this.pending='';
      return;
    }
    let hand=this.palm && matchPalm(this.palm,hands,aspect,t)?.hand;
    if(!hand || t-this.started>10000){
      this.reset();
      const fists=hands.filter(h=>palmPose(h,aspect)==='FIST');
      if(fists.length!==1)return;
      hand=fists[0];
      this.started=t;
    }
    this.palm=palmOf(hand,aspect,t);
    if(!this.palm)return;
    const pose=palmPose(hand,aspect);
    if(pose!=='FIST' && pose!=='OPEN_PALM'){this.pending='';return;}
    if(this.pending!==pose){this.pending=pose;this.since=t;return;}
    if(t-this.since<30 || pose===this.stable)return;
    if(pose==='OPEN_PALM' && this.stable==='FIST')this.cycles++;
    this.stable=pose;
    if(this.cycles===3){const palm=this.palm;this.reset();return palm;}
  }
}

export function thumbDirection(hand:Hand,features:Features,aspect:number,mirror:boolean):0|1|-1 {
  if(!features.thumb || features.extended.some(Boolean) || features.pinch<.55)return 0;
  const p=hand.landmarks,dx=p[4].x-p[2].x,dy=(p[4].y-p[2].y)*aspect;
  const palm=Math.hypot(p[0].x-p[9].x,(p[0].y-p[9].y)*aspect);
  if(Math.abs(dx)<Math.max(.012,palm*.42) || Math.abs(dx)<Math.abs(dy)*1.65)return 0;
  return (mirror?-dx:dx)>0?1:-1;
}
