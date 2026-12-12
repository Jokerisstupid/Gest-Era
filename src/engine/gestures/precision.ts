import type { FilterState, Hand, Smoothness } from './types';

// Measure jitter in the projection used by the cursor. With a small palm,
// a single noisy source pixel can span many pixels on a classroom display.
export function stabilizePointer(x:number,y:number,t:number,fx:FilterState|undefined,fy:FilterState|undefined,
  preset:Smoothness,palm:number,maxGap:number){
  const sample=(value:number,raw:number,derivative:number)=>({value,raw,derivative,t});
  if(!fx||!fy||t<=fx.t||t-fx.t>maxGap)return {fx:sample(x,x,0),fy:sample(y,y,0)};
  const dt=(t-fx.t)/1000;
  const radius=Math.max(2.5,Math.min(10,.32/Math.max(.018,palm)))*
    (preset==='fast'?.65:preset==='precise'?1.35:1);
  const dx=x-fx.value,dy=y-fy.value;
  const vx=x-fx.raw,vy=y-fy.raw;
  const distance=Math.hypot(dx,dy);
  // A reversal inside the noise band shouldn't raise the cutoff. Use one
  // radial gain so diagonals and curves aren't distorted independently.
  const aligned=vx*fx.derivative+vy*fy.derivative>0;
  const travel=Math.max(0,distance-radius);
  const moving=travel/(travel+radius*(aligned?1.4:3));
  const hz=(preset==='fast'?2.4:preset==='precise'?.8:1.25)+moving*17;
  const gain=1-Math.exp(-2*Math.PI*hz*dt);
  return {fx:sample(fx.value+gain*dx,x,vx/dt),fy:sample(fy.value+gain*dy,y,vy/dt)};
}

// For tiny hands require agreement from both the image and the depth
// estimate before relaxing desktop contact. Never override calibration.
export function distantContact(hand:Hand,aspect:number,palm:number,ratio:number){
  if((palm>=.075 && palm*(hand.sourceWidth??960)>=65) || ratio>=.46 || !hand.worldLandmarks)return false;
  const a=hand.landmarks[4],b=hand.landmarks[8];
  return Math.hypot(a.x-b.x,(a.y-b.y)*aspect)<palm*.36;
}

export interface ContactAnchor {x:number;y:number;cx:number;cy:number;t:number}

// During contact, measure translation from five stable palm joints and
// flexion from the thumb/index midpoint. Suppress only *relative* noise,
// so moving the whole hand does not add another frame of pen lag.
export function contactAnchor(hand:Hand,point:{x:number;y:number},aspect:number,palm:number,
  t:number,previous:ContactAnchor|undefined,preset:Smoothness,inferred=false):ContactAnchor {
  let cx=0,cy=0;
  for(const id of [0,5,9,13,17]){
    cx+=hand.landmarks[id].x/5;cy+=hand.landmarks[id].y/5;
  }
  const current={...point,cx,cy,t};
  if(!previous || t<=previous.t || t-previous.t>210)return current;
  const predictedX=previous.x+cx-previous.cx,predictedY=previous.y+cy-previous.cy;
  const dx=point.x-predictedX,dy=point.y-predictedY;
  const residual=Math.hypot(dx,dy*aspect);
  const pixels=palm*(hand.sourceWidth??960);
  const band=palm*(pixels<55?.10:.068)*(preset==='fast'?.7:preset==='precise'?1.25:1);
  const movement=Math.max(0,Math.min(1,(residual-band)/Math.max(.0001,band*2)));
  // With inferred contact, changing tip separation can move the apparent
  // tip by a large fraction of a palm. Keep the measured hand translation
  // and limit only the rate at which that uncertain offset can change.
  const rate=inferred && pixels<80?.004+movement*.003:.004+movement*.038;
  const gain=1-Math.exp(-(t-previous.t)*rate);
  return {x:predictedX+dx*gain,y:predictedY+dy*gain,cx,cy,t};
}

// Only relax default contact when both image distance and the independent
// world landmark estimate are close. A measured personal profile wins.
export function contactLimits(hand:Hand,aspect:number,palm:number,ratio:number,
  limits:{enter:number;exit:number;lead:number}){
  if(!hand.worldLandmarks || palm<=0)return limits;
  const a=hand.landmarks[4],b=hand.landmarks[8];
  const projected=Math.hypot(a.x-b.x,(a.y-b.y)*aspect)/palm;
  if(distantContact(hand,aspect,palm,ratio))return {...limits,enter:Math.max(limits.enter,.46)};
  if(projected<.30 && ratio<.40)return {...limits,enter:Math.max(limits.enter,.40)};
  return limits;
}
