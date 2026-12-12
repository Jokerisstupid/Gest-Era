import { cameraHand, detailWindow, DetailDetector, type SearchAnchor } from './camera-cascade';
import { MotionSearch, motionWidth, motionHeight } from './camera-search';
import { palmOf } from './gestures/presenter';
import type { Hand } from './gestures/types';
import { createVisionBackend, type VisionBackend } from './vision-backend';
import { fullFrameHand, type CameraRegion } from './gesture-crop';
import { LatestFrame } from './latest-frame';
import { FrameGate } from './frameGate';
import { acquireCamera } from './camera-request';
import { watchCameraFrames } from './camera-frames';
import { cameraConstraints,searchWindow,sourceRect,CameraBudget,cameraInputPlan,inputSize,liftCameraShadows,meterHandLight } from './camera-input';

export type TrackedHand=Hand;
export interface CaptureMetrics {
  t:number; fps:number; captureFPS:number; inference:number; pipeline:number;
  backend:string; lowLight:boolean; glare:boolean; width:number; height:number; aspect:number; inputMirrored:false; cameraId:string;
}

export function captureSize(wide:boolean,apple:boolean,mobile:boolean){
  if(wide)return {width:1920,height:1080};
  if(apple)return {width:480,height:360};
  return mobile?{width:960,height:540}:{width:1280,height:720};
}

const model='/mediapipe/hand_landmarker.task';
const isAppleMobile=()=> /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
function deadline<T>(pending:Promise<T>, ms:number, message:string):Promise<T> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error(message)),ms);
    void pending.then(resolve,reject).finally(()=>clearTimeout(timer));
  });
}
function frameRate(samples:number[], t:number) {
  samples.push(t);
  while(samples.length>2 && t-samples[0]>1000) samples.shift();
  return samples.length>1 && t>samples[0]?(samples.length-1)*1000/(t-samples[0]):0;
}

export class CameraTracker {
  region?:CameraRegion;
  meterRegion?:CameraRegion;
  presenter?:SearchAnchor;
  trackingMissing=false;
  scanDetail=false;
  fixedRegion=false;
  flipY=false;
  wide=false;
  private stream?:MediaStream;
  private backend?:VisionBackend;
  private gate=new FrameGate();
  private stopFrames?:()=>void;
  private watchdog?:ReturnType<typeof setInterval>;
  private permission=new AbortController();
  private stopped=false;
  private recovered=false;
  constructor(
    private video:HTMLVideoElement,
    private onFrame:(hands:Hand[],metrics:CaptureMetrics)=>void,
    private onError:(message:string)=>void,
    private onRecover:()=>void=()=>{},
    private createBackend:typeof createVisionBackend=createVisionBackend
  ) {}

  private fail(error:unknown) {
    if(this.stopped) return;
    this.stop();
    const name=error instanceof Error?error.name:'';
    this.onError(name==='NotAllowedError'?'Allow camera access for GestEra in your browser, then restart the camera.':
      name==='NotFoundError'?'No camera found. Connect one or use touch and mouse controls.':
      name==='NotReadableError'?'The camera is unavailable. Close other camera apps and restart.':
      error instanceof Error?error.message:'Camera setup failed. Restart the camera.');
  }

  private async loadBackend(compatible:boolean) {
    const pending=this.createBackend(model,compatible);
    try {
      const backend=await deadline(pending,25000,'Hand tracking took too long to load. Restart on a stable connection.');
      if(this.stopped) backend.close();
      else this.backend=backend;
    } catch(error) {
      void pending.then(backend=>backend.close(),()=>{});
      throw error;
    }
  }

  private releaseStream() {
    this.video.onpause=null;
    this.stream?.getTracks().forEach(track=>{track.onended=null;track.stop();});
    this.stream=undefined;
    this.video.pause();
    this.video.srcObject=null;
  }

  async setWide(enabled:boolean){
    this.wide=enabled;
    const track=this.stream?.getVideoTracks()[0];
    if(!track?.applyConstraints)return false;
    const apple=isAppleMobile();
    const {width,height}=captureSize(enabled,apple,apple||/Android/.test(navigator.userAgent));
    try{
      await track.applyConstraints(cameraConstraints({width,height},track.getCapabilities?.()));
      return !this.stopped && this.stream?.getVideoTracks()[0]===track;
    }catch{return false;}
  }

  async start(deviceId?:string) {
    try {
      if(!navigator.mediaDevices?.getUserMedia) throw Error('Open GestEra directly in your browser over HTTPS to use the camera.');
      const appleMobile=isAppleMobile();
      const small=appleMobile||/Android/.test(navigator.userAgent);
      const {width,height}=captureSize(this.wide,appleMobile,small);
      const stream=await acquireCamera(navigator.mediaDevices.getUserMedia({
        video:{width:{ideal:width},height:{ideal:height},frameRate:{ideal:30},
          ...(deviceId?{deviceId:{exact:deviceId}}:{facingMode:{ideal:'user'}})},audio:false
      }),this.permission.signal);
      if(this.stopped) {stream.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;
      const track=stream.getVideoTracks()[0];
      if(!track) throw Error('The browser did not open a video track. Restart the camera.');
      track.onended=()=>this.fail(Error('The camera disconnected. Restart the camera to continue.'));
      this.video.muted=true;
      this.video.playsInline=true;
      this.video.srcObject=stream;
      await deadline(this.video.play(),8000,'The camera opened but video did not start. Tap Restart camera to retry.');
      if(this.stopped) return;
      if(!this.backend) await this.loadBackend(appleMobile);
      if(!this.stopped) this.trackFrames(track,appleMobile,appleMobile,deviceId);
    } catch(error) {this.fail(error);}
  }

  private trackFrames(track:MediaStreamTrack, compatible:boolean, mobileCapture:boolean, deviceId?:string) {
    this.region=undefined;
    const cropped=document.createElement('canvas'), cropContext=cropped.getContext('2d',{willReadFrequently:true});
    this.presenter=undefined;
    const detail=new DetailDetector();
    const patch=document.createElement('canvas'), patchContext=patch.getContext('2d');
    const captured:number[]=[], processed:number[]=[];
    const sample=document.createElement('canvas');
    sample.width=16;
    sample.height=12;
    const ctx=sample.getContext('2d',{willReadFrequently:true});
    const cameraId=track.getSettings?.().deviceId??'default';
    const budget=new CameraBudget(),motion=new MotionSearch();
    const thumbnail=document.createElement('canvas');
    thumbnail.width=motionWidth;thumbnail.height=motionHeight;
    const motionContext=thumbnail.getContext('2d',{willReadFrequently:true});
    let lastMotion=-Infinity;
    let lastFrame=performance.now(), lastLight=-Infinity, lowLight=false,glare=false,misses=0,lastAspect=0;

    let lightCurve:Uint8ClampedArray|undefined, holdLightingUntil=0;
    const fingerprint=mobileCapture && ctx?()=>{
      try {
        ctx.drawImage(this.video,0,0,16,12);
        const {data}=ctx.getImageData(0,0,16,12);
        let hash=0;
        for(let i=0;i<data.length;i+=4) hash=Math.imul(hash,31)+data[i]+data[i+1]*257+data[i+2]*65537|0;
        return hash;
      } catch {return NaN;}
    }:undefined;

    let captureFPS=0;
    let lastRegion:CameraRegion|undefined;
    let detailSamples=0,requestedDetail=false;
    const queue=new LatestFrame(async t=>{
      if(this.gate.busy||this.stopped)return;
      const width=this.video.videoWidth,height=this.video.videoHeight;
      if(!width||!height)return;
      const aspect=height/width;
      if(lastAspect && Math.abs(aspect-lastAspect)>.035){motion.reset();this.region=undefined;this.meterRegion=undefined;lightCurve=undefined;lastLight=-Infinity;misses=0;}
      lastAspect=aspect;
      await this.gate.run(async ()=>{
        const start=performance.now();
        const plan=cameraInputPlan(this.region,misses,budget.compact,this.scanDetail,this.fixedRegion);
        const flipY=this.flipY&&!!cropContext;
        const searching=!this.fixedRegion && (this.scanDetail || this.trackingMissing);
        if(searching && motionContext && t-lastMotion>=85){
          try{
            motionContext.drawImage(this.video,0,0,motionWidth,motionHeight);
            motion.observe(motionContext.getImageData(0,0,motionWidth,motionHeight).data,t,flipY);
          }catch{motion.reset();}
          lastMotion=t;
        }
        const hint=searching && (!this.region || misses>=4)?motion.focus(t,misses):undefined;
        const search=searchWindow(this.region,misses,searching,this.fixedRegion,hint);
        // Keep a continuous full-scene stream when paired. A second, native
        // orientation detector only runs when the scene reports no hands.
        const anchored=this.presenter && !this.fixedRegion;
        const dual=!!patchContext && !this.fixedRegion && detail.available;
        // Cooldown skips an inference, never changes the primary coordinate system.
        const keepScene=anchored && (dual || misses<2) || dual && searching;
        const retry=dual && detail.ready(t) && (misses<4 || !!search || misses%3===0);
        const region=cropContext && !keepScene?search:undefined;
        const selfie=!!cropContext && !region;
        const detailRegion=detailWindow(this.presenter,aspect,t)??(searching?search:undefined);
        if(misses && region!==lastRegion){
          // A previous tile's light curve is not a property of the next tile.
          lightCurve=undefined;lastLight=-Infinity;
        }
        lastRegion=region;
        if(t-lastLight>(misses?160:300) && ctx) {
          try {
            const roi=sourceRect(misses?region:this.meterRegion??region,width,height,flipY);
            ctx.drawImage(this.video,roi.x,roi.y,roi.w,roi.h,0,0,16,12);
            const light=meterHandLight(ctx.getImageData(0,0,16,12).data);
            lowLight=light.lowLight;
            glare=light.glare;
            if(light.curve){
              lightCurve=light.curve;
              holdLightingUntil=t+650;
            }else if(t>=holdLightingUntil)lightCurve=undefined;
          } catch { /* Lighting feedback is optional. */ }
          lastLight=t;
        }
        const backend=this.backend!;
        const edge=compatible?Math.min(plan.edge,480):plan.edge;
        // Preserve a consistent appearance across scene frames. Avoid
        // alternating gamma treatments inside the VIDEO landmark cache.
        const enhance=dual && selfie?!!lightCurve && (lowLight || glare):
          lightCurve?misses%4!==2:!glare&&plan.enhance&&misses>=3;
        let input:HTMLVideoElement|HTMLCanvasElement=this.video;
        if(cropContext && (selfie||flipY||region||enhance||Math.max(width,height)>edge)){
          const size=region?.size??1;
          const output=inputSize(width*size,height*size,enhance?Math.min(edge,480):edge);
          if(cropped.width!==output.width || cropped.height!==output.height){
            cropped.width=output.width;cropped.height=output.height;
          }
          const src=sourceRect(region,width,height,flipY);
          cropContext.setTransform(selfie?-1:1,0,0,flipY?-1:1,selfie?output.width:0,flipY?output.height:0);
          cropContext.drawImage(this.video,src.x,src.y,src.w,src.h,0,0,output.width,output.height);
          cropContext.resetTransform();
          if(enhance){
            const pixels=cropContext.getImageData(0,0,output.width,output.height);
            liftCameraShadows(pixels.data,lightCurve);
            cropContext.putImageData(pixels,0,0);
          }
          input=cropped;
        }
        // Freeze both views on the same decoded camera frame, before either
        // asynchronous inference. Never attach fresh pixels to an old timestamp.
        if(retry && patchContext){
          const src=sourceRect(detailRegion,width,height,flipY);
          const out=inputSize(src.w,src.h,edge);
          if(patch.width!==out.width || patch.height!==out.height){
            patch.width=out.width;patch.height=out.height;
          }
          patchContext.setTransform(1,0,0,flipY?-1:1,0,flipY?out.height:0);
          patchContext.drawImage(this.video,src.x,src.y,src.w,src.h,0,0,out.width,out.height);
          patchContext.resetTransform();
        }
        const result=await deadline(backend.infer(input,t),4500,'Hand tracking stopped responding.');
        if(selfie)result.hands=result.hands.map(cameraHand);
        if(region)result.hands=result.hands.map(hand=>fullFrameHand(hand,region));
        // A malformed detection must not keep resetting the search to full frame.
        result.hands=result.hands.map(h=>({...h,sourceWidth:width})).filter(h=>palmOf(h,aspect,t));
        const mobile=/Android/.test(navigator.userAgent) || mobileCapture;
        if(!compatible && (!mobile || this.wide) && patchContext && (result.hands.length || misses>=2) && !this.stopped){
          detail.start(()=>this.createBackend(model,false));
        }
        let recovered=false;
        if(!result.hands.length && retry && !this.stopped && performance.now()-start<110){
          try{
            const extra=await deadline(detail.infer(patch,t),900,'Detail detector unavailable');
            if(extra){
              result.inference+=extra.inference;
              result.hands=extra.hands.map(h=>({...(detailRegion?fullFrameHand(h,detailRegion):h),sourceWidth:width}))
                .filter(h=>palmOf(h,aspect,t));
              recovered=!!result.hands.length;
            }
          }catch{detail.close();}
        }
        return {...result,backend:backend.mode+(recovered?' + detail':''),pipeline:performance.now()-start};
      },result=>{
        budget.observe(result.pipeline,t);
        // A sustained small palm warrants more physical capture detail
        // only if the track exposes a higher mode. Keep inference capped.
        const palm=result.hands.length===1 && palmOf(result.hands[0],aspect,t);
        detailSamples=palm && palm.size*width<42 && !misses?detailSamples+1:0;
        if(this.wide && !requestedDetail && detailSamples>=8 && width<1600 && track.applyConstraints){
          requestedDetail=true;
          try{
            const caps=track.getCapabilities?.();
            if((caps?.width?.max??0)>width*1.2){
              void track.applyConstraints(cameraConstraints({width:1920,height:1080},caps)).catch(()=>{});
            }
          }catch{/* Keep the current capture mode if capabilities are unavailable. */}
        }
        this.onFrame(result.hands,{t,fps:frameRate(processed,t),captureFPS,inference:result.inference,
          pipeline:result.pipeline,backend:result.backend,lowLight,glare,width,height,aspect,inputMirrored:false,cameraId});
        misses=this.trackingMissing||!result.hands.length?misses+1:0;
      },error=>{
        if(compatible) {this.fail(error);return;}
        this.stopFrames?.();
        clearInterval(this.watchdog);
        this.backend?.close();
        this.backend=undefined;
        void this.loadBackend(true).then(()=>{
          if(!this.stopped) this.trackFrames(track,true,mobileCapture,deviceId);
        },failure=>this.fail(failure));
      });
    });
    const unsubscribe=watchCameraFrames(this.video,t=>{
      lastFrame=t;
      captureFPS=frameRate(captured,t);
      queue.push(t);
    },fingerprint);
    this.stopFrames=()=>{queue.stop();unsubscribe();detail.close();};

    this.watchdog=setInterval(()=>{
      const gap=performance.now()-lastFrame;
      if(!this.recovered && gap>=2500 && !document.hidden) {
        this.recovered=true;
        this.gate.discardPending();
        this.stopFrames?.();
        clearInterval(this.watchdog);
        this.onRecover();
        this.releaseStream();
        this.video.load();
        void this.start(deviceId);
      } else if(gap>=6000) {
        this.fail(Error('The live camera feed froze. Tap Restart camera to reopen it.'));
      }
    },500);
    this.video.onpause=()=>{
      if(!this.stopped && !document.hidden && this.stream?.active) void this.video.play().catch(()=>{});
    };
  }

  stop() {
    this.stopped=true;
    this.permission.abort();
    this.gate.stop();
    this.stopFrames?.();
    clearInterval(this.watchdog);
    this.releaseStream();
    this.backend?.close();
    this.backend=undefined;
  }
}
