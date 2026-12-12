import type { Hand } from './gestures/types';

export interface CameraRegion { x:number; y:number; size:number }
export function presenterRegion(hand:Hand, previous?:CameraRegion,lead={x:0,y:0}):CameraRegion|undefined {
  const xs=hand.landmarks.map(p=>p.x), ys=hand.landmarks.map(p=>p.y);
  const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
  const span=Math.max(right-left,bottom-top);
  const motion=Math.max(Math.abs(lead.x),Math.abs(lead.y));
  if(previous && span>previous.size*.20 && left+Math.min(0,lead.x)>=previous.x+.12*previous.size && right+Math.max(0,lead.x)<=previous.x+.88*previous.size &&
    top+Math.min(0,lead.y)>=previous.y+.12*previous.size && bottom+Math.max(0,lead.y)<=previous.y+.88*previous.size)return previous;
  // A distant presenter in a high-resolution source can use a tighter
  // crop. Keep enough pixels around the fingers on low-resolution feeds.
  const minimum=Math.max(.16,Math.min(.22,212/(hand.sourceWidth||960)));
  // Avoid oscillating between a tight fist and a distant open palm. Keep
  // a stable camera coordinate system for VIDEO inference until a boundary
  // is approaching, with extra room in the direction of fast motion.
  const palmHeight=Math.abs(hand.landmarks[0].y-hand.landmarks[9].y);
  const extent=Math.max(span,1.65*palmHeight);
  const close=span>=.34;
  const size=Math.min(1,Math.max(minimum,close?span*2.25+2*motion:Math.ceil((extent*1.85+2.5*motion)*24)/24));
  if(size>=.98)return;
  const origin=(mid:number)=>Math.min(1-size,Math.max(0,mid-size/2));
  return {x:origin((left+right)/2+lead.x),y:origin((top+bottom)/2+lead.y),size};
}
export function fullFrameHand(hand:Hand, region:CameraRegion):Hand {
  return {...hand,landmarks:hand.landmarks.map(p=>({...p,x:region.x+p.x*region.size,
    y:region.y+p.y*region.size,z:p.z===undefined?undefined:p.z*region.size}))};
}

// Keep both paired hands in the same coordinate system and crop.
export function pairRegion(first:Hand,second:Hand){
  return presenterRegion({...first,landmarks:[...first.landmarks,...second.landmarks]});
}

// Adapt to the observed field of view. Don't move an ROI for every noisy
// knuckle reading, or shrink it just because the user curled their fingers.
export function trackingWindow(hand:Hand,aspect:number,previous?:CameraRegion,lead={x:0,y:0}){
  const points=hand.landmarks;
  const span=Math.hypot(points[0].x-points[9].x,(points[0].y-points[9].y)*aspect);
  // Full-frame context is already sufficient at conventional laptop range.
  if(span>=(previous && previous.size<.95 ? .125 : .105))return;
  const next=presenterRegion(hand,previous,lead);
  if(!previous || !next || previous===next)return next;
  const margin=previous.size*.085;
  const safe=points.every(p=>p.x+lead.x>=previous.x+margin && p.x+lead.x<=previous.x+previous.size-margin &&
    p.y+lead.y>=previous.y+margin && p.y+lead.y<=previous.y+previous.size-margin);
  if(safe && next.size>=previous.size*.60)return previous;
  const size=Math.max(next.size,Math.min(previous.size,span*6));
  const center=(value:number)=>Math.min(1-size,Math.max(0,value+(next.size-size)/2));
  return {size,x:center(next.x),y:center(next.y)};
}
