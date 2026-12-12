import type { CameraRegion } from './gesture-crop';

// Search the center first, then all four corners. Full-frame observations run between tiles.
const searchTiles = [[.18,.18],[0,0],[.36,.36],[.36,0],[0,.36]] as const;

export class CameraBudget {
  private average=0;
  private changedAt=-Infinity;
  compact=false;
  observe(ms:number,t:number){
    if(!Number.isFinite(ms)||ms<=0)return;
    this.average=this.average?this.average*.85+Math.min(ms,250)*.15:Math.min(ms,250);
    if(t-this.changedAt<1800)return;
    const compact=this.compact?this.average>=36:this.average>56;
    if(compact!==this.compact){this.compact=compact;this.changedAt=t;}
  }
}

export function cameraInputPlan(region:CameraRegion|undefined,misses:number,slow:boolean,scanDetail=false,fixed=false){
  // Alternate detail and full context without adding a second inference to a frame.
  const phase=misses%4;
  const seek=scanDetail&&misses>=2&&phase%2===1;
  const tile=searchTiles[Math.floor(Math.max(0,misses-3)/2)%searchTiles.length];
  const detail=region??(seek?detailTile(misses)??{x:tile[0],y:tile[1],size:.64}:undefined);
  const useFull=!fixed&&(phase===2||(phase===0&&misses>0));
  return {
    region:useFull?undefined:region&&!fixed&&misses>=3?recoveryRegion(region,misses):detail,
    enhance:phase===1||phase===0&&misses>0,
    edge:slow?480:misses>0?768:640
  };
}

export function inputSize(width:number,height:number,maxEdge:number){
  const scale=Math.min(1,maxEdge/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}

// Meter the last known hand region. A bright window elsewhere should not set hand exposure.
export function meterHandLight(data:Uint8ClampedArray){
  const levels:number[]=[];
  for(let i=0;i<data.length;i+=4)levels.push(.2126*data[i]+.7152*data[i+1]+.0722*data[i+2]);
  levels.sort((a,b)=>a-b);
  const percentile=(q:number)=>levels[Math.floor(q*(levels.length-1))]??128;
  const low=percentile(.10),mid=percentile(.50),high=percentile(.90);
  const lowLight=mid<68,glare=mid>194||(high>226&&low<82);
  if(!lowLight&&!glare&&high-low>=58)return {lowLight,glare};
  // Backlit hands and a bright window can share a crop. A median-only
  // exposure correction would darken the fingers when the window dominates.
  if(high>226&&low<82){
    const curve=Uint8ClampedArray.from({length:256},(_,i)=>{
      const x=i/255;
      return 255*(x+.40*Math.sqrt(x)*(1-x)*(1-1.65*x));
    });
    return {lowLight,glare,curve};
  }
  const gamma=Math.max(.65,Math.min(1.6,Math.log(.48)/Math.log(Math.max(.01,Math.min(.99,mid/255)))));
  const contrast=Math.min(1.35,1+Math.max(0,90-(high-low))/180);
  const curve=Uint8ClampedArray.from({length:256},(_,i)=>128+(255*(i/255)**gamma-128)*contrast);
  return {lowLight,glare,curve};
}

export function liftCameraShadows(data:Uint8ClampedArray,curve:Uint8ClampedArray=SHADOW_CURVE){
  // Apply the same tone curve to every color channel, preserving alpha.

  for(let i=0;i<data.length;i+=4){
    data[i]=curve[data[i]];
    data[i+1]=curve[data[i+1]];
    data[i+2]=curve[data[i+2]];
  }
}
const SHADOW_CURVE=Uint8ClampedArray.from({length:256},(_,i)=>255*(i/255)**.68);

// One inference per frame. After the coarse pass, search overlapping smaller
// windows. Keep returning to the entire image for nearby hands.
export function detailTile(misses:number):CameraRegion|undefined {
  if(misses<13 || misses%2===0)return;
  const index=Math.floor((misses-13)/2)%9;
  const cell=[4,3,5,1,7,0,2,6,8][index];
  return {x:(cell%3)*.30,y:Math.floor(cell/3)*.30,size:.40};
}

export function recoveryRegion(region:CameraRegion,misses:number){
  const size=Math.min(1,region.size*(misses<3?1.35:1.9));
  const origin=(v:number)=>Math.max(0,Math.min(1-size,v+(region.size-size)/2));
  return {x:origin(region.x),y:origin(region.y),size};
}

// Crops live in upright preview coordinates before horizontal mirroring.
export function sourceRect(region:CameraRegion|undefined,width:number,height:number,flipY:boolean){
  const {x,y,size}=region??{x:0,y:0,size:1};
  return {x:x*width,y:(flipY?1-y-size:y)*height,w:size*width,h:size*height};
}

// The source camera can have a smaller native mode than the requested one.
// Keep ideal constraints so a driver can negotiate a supported aspect ratio.
export function cameraConstraints(size:{width:number;height:number},caps?:MediaTrackCapabilities){
  const width=Math.min(size.width,caps?.width?.max||Infinity);
  const height=Math.min(size.height,caps?.height?.max||Infinity);
  return {width:{ideal:width},height:{ideal:height},
    frameRate:{ideal:Math.min(30,caps?.frameRate?.max||Infinity)}};
}

// Search and tracking use different schedules. A stale tracking window must
// never override every detail tile. One inference per observed camera frame.
export function searchWindow(region:CameraRegion|undefined,misses:number,searching:boolean,
    fixed:boolean,hint?:CameraRegion){
  if(fixed || !misses)return region;
  if(!searching)return misses===1?region:undefined;
  if(region && misses===1)return recoveryRegion(region,1);
  if(misses%2===0)return;
  if(region && misses===3)return recoveryRegion(region,3);
  if(hint && misses%8===5)return hint;
  if(region && misses%8===7)return region;
  // Every group of eight contains two independent grid passes. Start
  // with the center and then cover all corners even in a moving room.
  const gridIndex=Math.floor(misses/8)*2+(misses%8===3?1:0);
  if(misses<9)return cameraInputPlan(undefined,misses,false,true).region;
  return detailTile(13+2*(gridIndex-2));
}
