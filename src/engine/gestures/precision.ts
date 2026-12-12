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
  if(palm>=.075 || ratio>=.44 || !hand.worldLandmarks)return false;
  const a=hand.landmarks[4],b=hand.landmarks[8];
  return Math.hypot(a.x-b.x,(a.y-b.y)*aspect)<palm*.26;
}
