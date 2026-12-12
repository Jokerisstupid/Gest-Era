import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { calibrate,thresholds,validCalibration } from '../src/engine/gestures/calibration';
import { transformStep,transformViewport } from '../src/engine/gestures/transform';
import { FrameGate } from '../src/engine/frameGate';
import { eraseSweep,splitStroke } from '../src/engine/erase';
import { initialEngineState,defaultGestureSettings } from '../src/engine/gestures/types';
import { step } from '../src/engine/gestures/engine';
import { History } from '../src/engine/history';
import type { Point,Stroke } from '../src/types';
describe('personal pinch calibration — synthetic distributions',()=>{
  const sample=(mid:number,noise=.015)=>Array.from({length:32},(_,i)=>mid+Math.sin(i)*noise);
  it('separates measured open and closed ranges and preserves hysteresis',()=>{const r=calibrate(sample(1.2),sample(.24),1);assert.ok(r.profile);assert.ok(validCalibration(r.profile));assert.ok(r.profile.enter>.24);assert.ok(r.profile.exit>r.profile.enter+.07);assert.equal(thresholds(r.profile).enter,r.profile.enter);});
  it('rejects too few, overlapping and highly variable samples',()=>{assert.ok(calibrate([1],[.2]).error);assert.ok(calibrate(sample(.5),sample(.46)).error);assert.ok(calibrate(sample(.8,.35),sample(.3,.25)).error);});
  it('does not trust corrupted saved profiles',()=>{assert.deepEqual(thresholds({enter:NaN} as never),{enter:.3,exit:.5,lead:.6});});
  it('rejects an open pose incorrectly recorded as a closed pinch',()=>{assert.ok(calibrate(sample(1.2),sample(.8)).error);});
});
const p=(x:number,y=0,t=x):Point=>({x,y,t});
const stroke=(points:Point[]):Stroke=>({id:'original',kind:'stroke',tool:'pen',color:'#26324f',width:2,createdAt:0,points});
describe('precise swept eraser',()=>{
  it('cuts the middle of a sparse stroke into two exact surviving fragments',()=>{let i=0;const result=splitStroke(stroke([p(0),p(100)]),p(50),p(50),10,()=>`part-${++i}`);assert.equal(result.length,2);assert.ok(Math.abs(result[0].points.at(-1)!.x-39)<.001);assert.ok(Math.abs(result[1].points[0].x-61)<.001);assert.equal(result[0].id,'original');assert.notEqual(result[1].id,'original');});
  it('does not miss ink between fast eraser samples',()=>{const s=stroke([p(50,-50),p(50,50)]),r=eraseSweep([s],p(0),p(100),5,'stroke',()=> 'new');assert.equal(r.changed,true);assert.equal(r.objects.length,2);});
  it('leaves untouched objects and point arrays unchanged',()=>{const s=stroke([p(0),p(100)]),copy=structuredClone(s),all=[s];assert.equal(eraseSweep(all,p(300),p(400),10,'stroke').objects,all);assert.deepEqual(s,copy);});
  it('supports whole-object mode and one history step for precise erasing',()=>{const s=stroke([p(0),p(100)]);assert.equal(eraseSweep([s],p(50),p(50),10,'object').objects.length,0);const h=new History<Stroke[]>();h.push([s]);const cut=splitStroke(s,p(50),p(50),10,()=> 'fragment');assert.deepEqual(h.undo(cut),[s]);assert.deepEqual(h.redo([s]),cut);});
  it('erases a dot and handles repeated points without non-finite geometry',()=>{assert.equal(splitStroke(stroke([p(10)]),p(10),p(10),4).length,0);const r=splitStroke(stroke([p(0),p(0),p(100)]),p(50),p(50),4,()=> 'fragment');assert.ok(r.every(s=>s.points.every(q=>Number.isFinite(q.x)&&Number.isFinite(q.y))));});
  it('touching the empty middle of a large rectangle does not erase its outline',()=>{const rect={id:'r',kind:'shape' as const,shape:'rectangle' as const,x:0,y:0,w:300,h:200,color:'#26324f',width:2,createdAt:0};assert.equal(eraseSweep([rect],p(150,100),p(150,100),10,'stroke').changed,false);assert.equal(eraseSweep([rect],p(0,100),p(0,100),10,'stroke').changed,true);});
  it('recognizes arrowheads outside the shaft bounds and the body of a text object',()=>{const arrow={id:'a',kind:'shape' as const,shape:'arrow' as const,x:0,y:0,w:200,h:0,color:'#26324f',width:2,createdAt:0};assert.equal(eraseSweep([arrow],p(186,7),p(186,7),2,'stroke').changed,true);const text={id:'t',kind:'text' as const,text:'An example',fontSize:40,x:0,y:100,color:'#26324f',width:2,createdAt:0};assert.equal(eraseSweep([text],p(100,80),p(100,80),4,'stroke').changed,true);});
});
describe('steady two-hand transforms',()=>{
  it('does not zoom or pan on small stationary hand noise',()=>{let state=transformStep(.3,{x:.5,y:.5},0).state;for(let i=1;i<80;i++){const r=transformStep(.3+Math.sin(i)*.003,{x:.5+Math.cos(i)*.002,y:.5},i*50,state);state=r.state;assert.equal(r.scale,1);assert.equal(r.dx,0);assert.equal(r.dy,0);}});
  it('responds cumulatively to intentional spread and translation without drift',()=>{let state=transformStep(.3,{x:.5,y:.5},0).state,scale=1,x=0;for(let i=1;i<=30;i++){const r=transformStep(.45,{x:.6,y:.5},i*50,state);state=r.state;scale*=r.scale;x+=r.dx;}assert.ok(scale>1.4&&scale<1.5);assert.ok(x>.09&&x<.1);});
  it('returns to the session scale after spreading past a viewport zoom limit',()=>{let view={zoom:2,pan:{x:0,y:0}};const anchor={x:700,y:300},size={w:1000,h:600};for(const factor of [2,2.5,2,1.5,1.1,1])view=transformViewport(view,2,{factor,anchor,dx:0,dy:0},size);assert.equal(view.zoom,2);assert.ok(Math.abs(view.pan.x)<1e-8);assert.ok(Math.abs(view.pan.y)<1e-8);});
  it('keeps the world location under a stationary zoom anchor fixed',()=>{const original={zoom:1.2,pan:{x:40,y:-30}},anchor={x:740,y:250},size={w:1000,h:700},next=transformViewport(original,1.2,{factor:1.4,anchor,dx:0,dy:0},size);assert.ok(Math.abs((anchor.x-500-original.pan.x)/original.zoom-(anchor.x-500-next.pan.x)/next.zoom)<1e-8);assert.ok(Math.abs((anchor.y-350-original.pan.y)/original.zoom-(anchor.y-350-next.pan.y)/next.zoom)<1e-8);});
});
describe('asynchronous capture and cleanup',()=>{
  it('processes only one frame in flight and discards late results after stop',async()=>{const gate=new FrameGate();let finish!:(v:number)=>void,count=0;const pending=gate.run(()=>new Promise<number>(r=>finish=r),()=>count++,()=>{});assert.equal(await gate.run(async()=>2,()=>count++,()=>{}),false);gate.stop();finish(1);await pending;assert.equal(count,0);assert.equal(gate.busy,false);});
  it('releases backpressure when a backend rejects',async()=>{const gate=new FrameGate();let errors=0;await gate.run(async()=>{throw Error('test')},()=>{},()=>errors++);assert.equal(errors,1);assert.equal(await gate.run(async()=>1,()=>{},()=>{}),true);});
  it('ships the matching classic-worker SDK namespace',()=>{const source=fs.readFileSync(new URL('../node_modules/@mediapipe/tasks-vision/vision_bundle.js',import.meta.url),'utf8'),context=vm.createContext({self:{},navigator:{userAgent:'Synthetic test'}});vm.runInContext(source,context);assert.equal(typeof context.Vision.FilesetResolver,'function');assert.equal(typeof context.Vision.HandLandmarker,'function');});
});
describe('new real recordings — unlabeled regression, no accuracy claims',()=>{
  for(let i=0;i<3;i++)it(`replays session ${i} with finite cursors and no single-hand undo/redo/swipe`,{skip:!fs.existsSync(new URL(`./fixtures/session-v03-${i}.json`,import.meta.url))},()=>{const recording=JSON.parse(fs.readFileSync(new URL(`./fixtures/session-v03-${i}.json`,import.meta.url),'utf8'));let state=initialEngineState();for(const f of recording.frames){const r=step(f,state,{...defaultGestureSettings,...recording.metadata.settings});state=r.state;if(r.cursor)assert.ok(Number.isFinite(r.cursor.x)&&Number.isFinite(r.cursor.y));if(f.hands.length<2)assert.ok(!r.events.some(e=>['undo','redo','page'].includes(e.type)));}assert.ok(recording.frames.every((f:{label:string})=>f.label==='unlabeled'));});
});

import { PracticeMotion } from '../src/features/practiceMotion';
describe('guided gesture rehearsal',()=>{
  const p=(x:number,y:number)=>({x,y,t:100});
  it('requires pen travel, two-axis shape sizing and a closed lasso',()=>{
    for(const id of ['write','highlight','move','handPan','shape','lasso'] as const){
      const motion=new PracticeMotion();
      motion.accepts(id,{type:'begin',point:p(.4,.4),points:[],erase:false},false);
      assert.equal(motion.accepts(id,{type:'point',point:p(.4,.4),erase:false},false),false);
      assert.equal(motion.accepts(id,{type:'point',point:p(.5,.4),erase:false},false),!['shape','lasso'].includes(id));
      assert.equal(motion.accepts(id,{type:'point',point:p(.5,.5),erase:false},false),id!=='lasso');
      motion.accepts(id,{type:'point',point:p(.4,.4),erase:false},false);
      assert.equal(motion.accepts(id,{type:'end',reason:'pinch released'},false),id==='lasso');
    }
  });
  it('distinguishes thumb shortcuts from palm sweeps and rejects a lost-hand dot',()=>{
    for(const direction of [-1,1] as const){
      const motion=new PracticeMotion(),page={type:'page' as const,direction};
      assert.ok(motion.accepts(direction===1?'right':'left',page,true));
      assert.equal(motion.accepts(direction===1?'right':'left',page,false),false);
      assert.ok(motion.accepts(direction===1?'thumbRight':'thumbLeft',page,false));
    }
    const m=new PracticeMotion();
    for(const reason of ['hand lost','short pinch dot']){
      m.accepts('dot',{type:'begin',point:p(.5,.5),points:[],erase:false},false);
      assert.equal(m.accepts('dot',{type:'end',reason},false),reason==='short pinch dot');
    }
  });
});

it('rejects an out-and-back diagonal during lasso practice',()=>{
  const motion=new PracticeMotion();
  const point=(x:number,y:number)=>({x,y,t:100});
  motion.accepts('lasso',{type:'begin',point:point(.3,.3),points:[],erase:false},false);
  for(const n of [.4,.5,.4,.3])motion.accepts('lasso',{type:'point',point:point(n,n),erase:false},false);
  assert.equal(motion.accepts('lasso',{type:'end',reason:'pinch released'},false),false);
});

import { cameraInputPlan, meterHandLight, sourceRect } from '../src/engine/camera-input';
import { pairRegion, presenterRegion } from '../src/engine/gesture-crop';
import { pageSwipeStep, type PageSwipe } from '../src/engine/gestures/shortcut-hold';
import type { Hand as CameraHand } from '../src/engine/gestures/types';

describe('wide classroom camera',()=>{
  const palm=(x:number):CameraHand=>({side:'Right',score:.98,
    landmarks:Array.from({length:21},(_,i)=>({x:x+(i%5)*.005,y:i===0?.5:.45}))});
  it('flips the source crop and keeps upright preview coordinates',()=>{
    const r={x:.2,y:.125,size:.25};
    assert.deepEqual(sourceRect(r,1000,800,true),{x:200,y:500,w:250,h:200});
    assert.deepEqual(sourceRect(r,1000,800,false),{x:200,y:100,w:250,h:200});
  });
  it('searches all nine deep tiles, interleaving full frames at low budget',()=>{
    const cells=new Set<string>();
    for(let n=13;n<=29;n+=2){
      const tile=cameraInputPlan(undefined,n,true,true).region!;
      assert.equal(tile.size,.4);
      cells.add([tile.x,tile.y].join(','));
      assert.equal(cameraInputPlan(undefined,n+1,true,true).region,undefined);
    }
    assert.equal(cells.size,9);
  });
  it('expands a lost track near an edge without escaping a manual focus',()=>{
    const r=presenterRegion(palm(.97))!;
    assert.ok(r.size<.36);
    const expanded=cameraInputPlan(r,3,false).region!;
    assert.ok(expanded.size>r.size && expanded.x+expanded.size<=1);
    assert.equal(cameraInputPlan(r,3,false,false,true).region,r);
    const pair=pairRegion(palm(.3),palm(.52))!;
    assert.ok(pair.x<=.3 && pair.x+pair.size>=.54);
  });
  it('lifts fingers in front of a dominant window without blowing highlights',()=>{
    const pixels=Uint8ClampedArray.from({length:192*4},(_,i)=>i%4===3?255:i<180?40:242);
    const light=meterHandLight(pixels);
    assert.ok(light.glare && light.curve && light.curve[40]>40 && light.curve[242]<242);
    assert.ok(light.curve.every((v,i,a)=>!i||v>=a[i-1]));
  });
  it('recognizes short deliberate sweeps in both directions and ignores jitter',()=>{
    for(const mirror of [true,false])for(const sign of [1,-1]){
      let state:PageSwipe|undefined;
      const fired:number[]=[];
      for(const [i,dx] of [0,.008,0,.012,.024,.036,.02,0].entries()){
        const result=pageSwipeStep(state,palm(.4+sign*dx),i*70,.5625,mirror);
        state=result.state;
        if(result.direction)fired.push(result.direction);
        if(i<5)assert.equal(fired.length,0);
      }
      assert.deepEqual(fired,[mirror?-sign:sign]);
    }
  });
});
