import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { step,releaseCutoff } from '../src/engine/gestures/engine';
import { cursorAnchor,extractFeatures } from '../src/engine/gestures/features';
import { physicalSide,selectHands } from '../src/engine/gestures/identity';
import { initialEngineState,defaultGestureSettings,type Hand,type Landmark,type EngineEvent } from '../src/engine/gestures/types';
import { dwellStep,initialDwellState } from '../src/features/gestureUI';
import { recognizeShape } from '../src/engine/gestures/snap';
import { filter } from '../src/engine/gestures/filter';
import { calibrate } from '../src/engine/gestures/calibration';
import { comparison,replay } from '../scripts/replay-gestures';
import type { Recording } from '../scripts/gesture-baseline';
import type { Point,Stroke } from '../src/types';

// All generated poses in this file are SYNTHETIC unit inputs, never accuracy/evaluation data.
function syntheticHand(pose:'open'|'point'|'peace'|'fist'|'pinch'='open',ratio?:number,shift=0,side='Right'):Hand{
  const l:Landmark[]=Array.from({length:21},()=>({x:.5+shift,y:.7,z:0}));l[0]={x:.5+shift,y:.85,z:0};
  [5,9,13,17].forEach((base,i)=>{const x=.4+i*.07+shift,extended=pose==='open'||pose==='pinch'||(pose==='point'&&i===0)||(pose==='peace'&&i<2);l[base]={x,y:.65,z:0};l[base+1]={x,y:.52,z:0};l[base+2]={x:x+(extended?0:.025),y:extended?.42:.64,z:0};l[base+3]={x:x+(extended?0:.02),y:extended?.32:.73,z:0};});
  l[1]={x:.37+shift,y:.78,z:0};l[2]={x:.30+shift,y:.70,z:0};l[3]={x:.25+shift,y:.62,z:0};l[4]={x:.2+shift,y:.55,z:0};
  if(pose==='fist'){l[2]={x:.36+shift,y:.69,z:0};l[3]={x:.42+shift,y:.70,z:0};l[4]={x:.44+shift,y:.75,z:0};}
  const hand={landmarks:l,side,score:.99};if(ratio!==undefined){const palm=extractFeatures(hand)!.palm;l[4]={x:l[8].x+ratio*palm,y:l[8].y,z:0};}return hand;
}
const settings={...defaultGestureSettings,region:.05};
function sequence(ratios:number[]){let state=initialEngineState();const out=[];for(let i=0;i<ratios.length;i++){const o=step({t:i*50,hands:[syntheticHand('pinch',ratios[i])]},state,settings);state=o.state;out.push(o);}return out;}
describe('real camera regression — supplied 541-frame session',{skip:!fs.existsSync(new URL('./fixtures/user-session.json',import.meta.url))},()=>{
  if(!fs.existsSync(new URL('./fixtures/user-session.json',import.meta.url)))return;
  const recording=JSON.parse(fs.readFileSync(new URL('./fixtures/user-session.json',import.meta.url),'utf8')) as Recording;
  it('retains real provenance and reproduces the four old pause toggles',()=>{const result=comparison(recording);assert.equal(result.evidence.frames,541);assert.equal(result.evidence.handFrames,291);assert.equal(result.before.commands.filter(e=>e.type==='pause-toggle').length,4);});
  it('emits zero pause, undo or page actions with only one recorded hand',()=>{const result=replay(recording);assert.equal(result.events.filter(e=>['pause-toggle','undo','page'].includes(e.type)).length,0);assert.equal(result.strokes.length,3);});
  it('has no pen-state-induced jump, bounds onset displacement and trims opening samples',()=>{const result=replay(recording);assert.ok(result.modeSwitchJumps.length>0);assert.ok(Math.max(...result.modeSwitchJumps)<=8);assert.ok(Math.max(...result.confirmationMotion)<=8+1e-8);assert.ok(result.trimmedSamples.some(n=>n>0));assert.ok(result.recoveredStartMs.every(ms=>ms>=0));});
});
describe('intent and continuous cursor — synthetic inputs',()=>{
  it('starts at the first 0.6 crossing after two close frames, without skipped points',()=>{const out=sequence([.8,.57,.42,.28,.25]);const begin=out.at(-1)!.events.find(e=>e.type==='begin');assert.ok(begin?.type==='begin');assert.equal(begin.points[0].t,50);assert.deepEqual(begin.points.map(p=>p.t),[50,100,150,200]);});
  it('releases immediately at the exit threshold and trims the final opening samples',()=>{const out=sequence([.8,.55,.25,.24,.25,.34,.43,.55]);const end=out.at(-1)!.events.find(e=>e.type==='end');assert.ok(end?.type==='end');assert.equal(out.at(-1)!.state.pinching,false);assert.equal(end.trimAfter,200);});
  it('does not enter on a single-frame pinch spike',()=>{const out=sequence([.8,.2,.8]);assert.equal(out.flatMap(o=>o.events).filter(e=>e.type==='begin').length,0);});
  it('keeps the continuous anchor close on either side of enter/exit thresholds',()=>{const h=syntheticHand('pinch',.3);for(const r of [.30,.50]){const a=cursorAnchor(h,r-1e-6),b=cursorAnchor(h,r+1e-6);assert.ok(Math.hypot(a.x-b.x,a.y-b.y)*1440<.01);}});
  it('ends an active stroke on hand loss and does not reconnect a held pinch',()=>{const out=sequence([.8,.2,.2]);let state=out.at(-1)!.state;const lost=step({t:150,hands:[]},state,settings);assert.ok(lost.events.some(e=>e.type==='end'));state=lost.state;for(const t of [200,250,300]){const o=step({t,hands:[syntheticHand('pinch',.2)]},state,settings);state=o.state;assert.ok(!o.events.some(e=>e.type==='begin'));}});
  it('ends and disarms when crossing a toolbar, with no ink until release',()=>{let s=sequence([.8,.2,.2]).at(-1)!.state;let o=step({t:150,hands:[syntheticHand('pinch',.2)]},s,settings,{overUI:true});assert.ok(o.events.some(e=>e.type==='end'));s=o.state;o=step({t:200,hands:[syntheticHand('pinch',.2)]},s,settings);assert.ok(!o.events.some(e=>e.type==='begin'));});
  it('keeps the release requirement through multiple lost frames',()=>{let s=sequence([.8,.2,.2]).at(-1)!.state;for(const t of [150,200,250])s=step({t,hands:[]},s,settings).state;for(const t of [300,350,400]){const o=step({t,hands:[syntheticHand('pinch',.2)]},s,settings);s=o.state;assert.ok(!o.events.some(e=>e.type==='begin'));}});
  it('rejects a tracker teleport mid-stroke rather than connecting it with a stray line',()=>{const s=sequence([.8,.2,.2]).at(-1)!.state;const o=step({t:150,hands:[syntheticHand('pinch',.2,.30)]},s,settings);assert.ok(o.events.some(e=>e.type==='end'));assert.ok(!o.events.some(e=>e.type==='point'||e.type==='begin'));});
  it('peace settles for 100 ms before erasing and releases without leaving ink',()=>{let s=initialEngineState();const all:EngineEvent[]=[];for(let i=0;i<5;i++){const o=step({t:i*50,hands:[syntheticHand(i<4?'peace':'open')]},s,settings);s=o.state;if(i<2)assert.ok(!o.events.some(e=>e.type==='begin'));all.push(...o.events);}assert.ok(all.some(e=>e.type==='begin'&&e.erase));assert.ok(all.some(e=>e.type==='end'));assert.ok(!all.some(e=>e.type==='begin'&&!e.erase));});
  it('does not mutate its previous state',()=>{const previous=initialEngineState(),copy=structuredClone(previous);step({t:0,hands:[syntheticHand()]},previous,settings);assert.deepEqual(previous,copy);});
  it('trims no stable tail and never removes more than two opening samples',()=>{const pts=[.2,.21,.2,.3,.4].map((ratio,i)=>({x:0,y:0,t:i,ratio}));assert.equal(releaseCutoff(pts),2);assert.equal(releaseCutoff(pts.slice(0,3)),undefined);});
});
describe('hand identity and command gates — synthetic inputs',()=>{
  it('one hand always draws, independent of preferred side',()=>{const h=syntheticHand('open',undefined,0,'Left');assert.equal(selectHands({t:0,hands:[h]},undefined,settings).draw,h);});
  it('corrects mirrored inference labels, without confusing CSS mirroring',()=>{const h=syntheticHand();assert.equal(physicalSide(h,false),'Right');assert.equal(physicalSide(h,true),'Left');const l=syntheticHand('open',undefined,.4,'Left');for(const mirror of [false,true])assert.equal(selectHands({t:0,hands:[h,l]},undefined,{...settings,mirror}).draw,h);});
  it('keeps the nearest wrist when detector order and handedness labels change',()=>{const first=selectHands({t:0,hands:[syntheticHand()]},undefined,settings);const draw=syntheticHand('open',undefined,.01,'Left'),other=syntheticHand('open',undefined,.4,'Right');assert.equal(selectHands({t:50,hands:[other,draw]},first.identity,settings).draw,draw);});
  it('can explicitly swap the initial two-hand preference',()=>{const right=syntheticHand(),left=syntheticHand('open',undefined,.4,'Left');assert.equal(selectHands({t:0,hands:[right,left]},undefined,{...settings,swapHands:true}).draw,left);});
  it('never fires holds from one visible open palm or fist',()=>{for(const pose of ['open','fist'] as const){let s=initialEngineState();const events:EngineEvent[]=[];for(let t=0;t<4000;t+=50){const o=step({t,hands:[syntheticHand(pose)]},s,settings);s=o.state;events.push(...o.events);}assert.equal(events.filter(e=>e.type==='undo'||e.type==='page').length,0);}});
  it('requires a stable high-score second hand before one held-fist undo',()=>{let s=initialEngineState();const events:EngineEvent[]=[];for(let t=0;t<2200;t+=50){const o=step({t,hands:[syntheticHand('open'),syntheticHand(t<500?'open':'fist',undefined,.35,'Left')]},s,settings);s=o.state;events.push(...o.events);}assert.equal(events.filter(e=>e.type==='undo').length,1);});
  it('rejects a weak second-hand classification and commands during writing',()=>{for(const weak of [true,false]){let s=initialEngineState();const events:EngineEvent[]=[];for(let t=0;t<1700;t+=50){const other=syntheticHand('fist',undefined,.35,'Left');if(weak)other.score=.65;const o=step({t,hands:[syntheticHand(weak?'open':'pinch',weak?undefined:.2),other]},s,settings);s=o.state;events.push(...o.events);}assert.equal(events.filter(e=>e.type==='undo').length,0);}});
  it('recognizes synthetic angle-based point, peace, palm and fist without distance-ratio fingers',()=>{for(const [pose,expected] of [['point','POINT'],['peace','PEACE'],['open','OPEN_PALM'],['fist','FIST']] as const)assert.equal(extractFeatures(syntheticHand(pose))?.gesture,expected);});
  it('two pinched hands transform without accidentally starting ink',()=>{let s=initialEngineState();const events:EngineEvent[]=[];for(let i=0;i<5;i++){const o=step({t:i*50,hands:[syntheticHand('pinch',.2,-i*.01),syntheticHand('pinch',.2,.35+i*.01,'Left')]},s,settings);s=o.state;events.push(...o.events);}assert.ok(events.some(e=>e.type==='transform'&&e.scale>1));assert.ok(!events.some(e=>e.type==='begin'));});
  it('a second-hand palm swipe changes a page once, and is blocked while writing',()=>{for(const writing of [false,true]){let s=initialEngineState();const events:EngineEvent[]=[];for(let i=0;i<10;i++){const o=step({t:i*50,hands:[syntheticHand(writing?'pinch':'open',writing?.2:undefined),syntheticHand('open',undefined,-.18-i*.04,'Left')]},s,settings);s=o.state;events.push(...o.events);}assert.equal(events.filter(e=>e.type==='page').length,writing?0:1);}});
  it('does not interpret an unarmed resting second-hand fist as Undo',()=>{let state=initialEngineState();for(let t=0;t<3000;t+=50){const o=step({t,hands:[syntheticHand('open'),syntheticHand('fist',undefined,.35,'Left')]},state,settings);state=o.state;assert.ok(!o.events.some(e=>e.type==='undo'||e.type==='redo'));}});
  it('fires one Redo from an armed second-hand peace, then requires an open-palm reset',()=>{let state=initialEngineState();const events:EngineEvent[]=[];for(let t=0;t<3500;t+=50){const o=step({t,hands:[syntheticHand('open'),syntheticHand(t<500?'open':'peace',undefined,.35,'Left')]},state,settings);state=o.state;events.push(...o.events);}assert.equal(events.filter(e=>e.type==='redo').length,1);assert.ok(!events.some(e=>e.type==='begin'&&e.erase));});
  it('keeps a captured two-hand transform active over controls and requires release before ink',()=>{let state=initialEngineState();const hands=[syntheticHand('pinch',.2),syntheticHand('pinch',.2,.35,'Left')];for(let t=0;t<=200;t+=50)state=step({t,hands},state,settings).state;const moving=step({t:250,hands},state,settings,{overUI:true,allowInk:false});assert.equal(moving.state.mode,'transform');assert.ok(moving.events.some(e=>e.type==='transform'));state=moving.state;for(const t of [300,350,400]){const o=step({t,hands:[hands[0]]},state,settings);state=o.state;assert.ok(!o.events.some(e=>e.type==='begin'));}});
  it('uses a valid personal profile for a pinch that default thresholds cannot close',()=>{const calibration=calibrate(Array(32).fill(1.2),Array(32).fill(.36),1).profile;assert.ok(calibration);let state=initialEngineState(),plain=initialEngineState();const events:EngineEvent[]=[],baseline:EngineEvent[]=[];for(const [i,ratio] of [1.2,.85,.6,.4,.39].entries()){const frame={t:i*50,hands:[syntheticHand('pinch',ratio)]};const output=step(frame,state,{...settings,calibration}),old=step(frame,plain,settings);state=output.state;plain=old.state;events.push(...output.events);baseline.push(...old.events);}assert.ok(events.some(e=>e.type==='begin'));assert.ok(!baseline.some(e=>e.type==='begin'));});
});
describe('tracking and destructive intent guards - synthetic poses',()=>{
  it('ignores a brief peace transition instead of erasing nearby ink',()=>{let state=initialEngineState();const events:EngineEvent[]=[];for(const [i,pose]of ['open','peace','peace','open'].entries()){const o=step({t:i*30,hands:[syntheticHand(pose as 'open'|'peace')]},state,settings);state=o.state;events.push(...o.events);}assert.ok(!events.some(e=>e.type==='begin'));});
  it('ends ink for an isolated implausible fingertip jump while the wrist stays still',()=>{const previous=sequence([.8,.2,.2]).at(-1)!.state,h=syntheticHand('pinch',.2);h.landmarks[8]={...h.landmarks[8],x:.9};const o=step({t:150,hands:[h]},previous,settings);assert.ok(o.events.some(e=>e.type==='end'&&e.reason==='fingertip tracking jumped'));assert.ok(!o.events.some(e=>e.type==='begin'||e.type==='point'));assert.equal(o.state.armed,false);});
  it('accepts whole-hand translation rather than imposing a global drawing speed cap',()=>{const previous=sequence([.8,.2,.2]).at(-1)!.state,h=syntheticHand('pinch',.2,.16),o=step({t:150,hands:[h]},previous,settings);assert.ok(o.events.some(e=>e.type==='point'));assert.ok(!o.events.some(e=>e.type==='end'));});
  it('does not immediately hand drawing to the command hand when the drawing hand disappears',()=>{const draw=syntheticHand('open',undefined,0,'Right'),other=syntheticHand('open',undefined,.16,'Left'),first=selectHands({t:0,hands:[draw,other]},undefined,settings);assert.equal(first.draw,draw);const lost=selectHands({t:50,hands:[other]},first.identity,settings);assert.equal(lost.draw,undefined);assert.equal(lost.ambiguous,true);assert.equal(selectHands({t:400,hands:[other]},first.identity,settings).draw,other);});
});
describe('gesture UI timing',()=>{
  it('clicks after 0.8 seconds of dwell, once, with a progress value',()=>{let s=initialDwellState(),clicks=0;const target={};for(let t=0;t<=2000;t+=50){const o=dwellStep(s,{target,x:20,y:20,t,pinching:false,allowDwell:true});s=o.state;if(t===400)assert.equal(o.progress,.5);clicks+=Number(o.click);}assert.equal(clicks,1);});
  it('pinch clicks once, and entering UI while already pinched does not click',()=>{const target={};let s=dwellStep(initialDwellState(),{x:0,y:0,t:0,pinching:true,allowDwell:false}).state;assert.equal(dwellStep(s,{target,x:0,y:0,t:50,pinching:true,allowDwell:false}).click,false);s=dwellStep(s,{target,x:0,y:0,t:100,pinching:false,allowDwell:false}).state;assert.equal(dwellStep(s,{target,x:0,y:0,t:150,pinching:true,allowDwell:false}).click,true);});
  it('does not chain a dwell click into a newly opened confirmation dialog',()=>{const a={},b={};let s=initialDwellState();for(let t=0;t<=800;t+=50)s=dwellStep(s,{target:a,x:20,y:20,t,pinching:false,allowDwell:true}).state;for(let t=850;t<3000;t+=50){const o=dwellStep(s,{target:b,x:20,y:20,t,pinching:false,allowDwell:true});s=o.state;assert.equal(o.click,false);}});
});
describe('timing, rendering geometry and shape fitting — synthetic',()=>{
  it('uses real time deltas and resets the filter across a camera gap',()=>{let f=filter(0,0,undefined,'balanced');f=filter(10,50,f,'balanced');assert.ok(f.value>0&&f.value<10);assert.equal(filter(90,300,f,'balanced').value,90);});
  const stroke=(points:Point[]):Stroke=>({id:'synthetic-shape',kind:'stroke',tool:'pen',color:'#26324f',width:3,createdAt:0,points});
  const path=(vertices:[number,number][])=>vertices.flatMap((a,i)=>i===vertices.length-1?[]:Array.from({length:12},(_,k)=>({x:a[0]+(vertices[i+1][0]-a[0])*k/12,y:a[1]+(vertices[i+1][1]-a[1])*k/12,t:i*12+k}))).concat([{x:vertices.at(-1)![0],y:vertices.at(-1)![1],t:1000}]);
  it('snaps a straight stroke into one line object with the same identity',()=>{const s=stroke(path([[0,0],[200,0]])),fit=recognizeShape(s);assert.equal(fit?.shape,'line');assert.equal(fit?.id,s.id);});
  it('fits a rectangle, ellipse, triangle and arrow',()=>{assert.equal(recognizeShape(stroke(path([[0,0],[200,0],[200,120],[0,120],[0,0]])))?.shape,'rectangle');const ellipse=Array.from({length:81},(_,i)=>({x:100+90*Math.cos(i/80*Math.PI*2),y:100+60*Math.sin(i/80*Math.PI*2),t:i}));assert.equal(recognizeShape(stroke(ellipse))?.shape,'ellipse');assert.equal(recognizeShape(stroke(path([[100,0],[200,150],[0,150],[100,0]])))?.shape,'triangle');assert.equal(recognizeShape(stroke(path([[0,0],[200,0],[160,-35],[200,0],[160,35]])))?.shape,'arrow');});
  it('leaves a complex scribble as handwriting',()=>{assert.equal(recognizeShape(stroke(path([[0,0],[100,50],[20,150],[170,20],[50,70],[200,140]]))),undefined);});
});

describe('cross-device pinch input',()=>{
  for(const fps of [15,30,60,120]){
    it('requires sustained contact and releases immediately at '+fps+' fps',()=>{
      let state=initialEngineState();
      const viewport={width:390,height:844};
      let starts=0;
      for(let i=0;i<Math.ceil(fps/4);i++){
        const t=i*1000/fps;
        const output=step({t,viewport,hands:[syntheticHand('pinch',.2)]},state,settings);
        state=output.state;
        if(t<24)assert.equal(state.pinching,false);
        starts+=output.events.filter(event=>event.type==='begin').length;
      }
      assert.equal(starts,1);
      const release=step({t:350,viewport,hands:[syntheticHand('open')]},state,settings);
      assert.equal(release.events.filter(e=>e.type==='end').length,1);
    });
  }
  it('requires release after rotating the viewport during a stroke',()=>{
    let state=initialEngineState();
    for(const t of [0,40,80])state=step({t,viewport:{width:390,height:844},hands:[syntheticHand('pinch',.2)]},state,settings).state;
    assert.equal(state.mode,'ink');
    const change=step({t:120,viewport:{width:844,height:390},hands:[syntheticHand('pinch',.2)]},state,settings);
    assert.ok(change.events.some(event=>event.type==='end'));
    const held=step({t:160,viewport:{width:844,height:390},hands:[syntheticHand('pinch',.2)]},change.state,settings);
    assert.equal(held.state.mode,'hover');
  });
});

describe('mobile pinch tolerance',()=>{
  it('keeps one Android stroke through a short dropout and near-threshold noise',()=>{
    let state=initialEngineState();
    const record=(t:number,ratio?:number)=>{
      const output=step({t,mobile:true,hands:ratio===undefined?[]:[syntheticHand('pinch',ratio)]},state,settings);
      state=output.state;
      return output.events.map(event=>event.type);
    };
    record(0,.9);
    record(165,.36);
    assert.deepEqual(record(330,.36),['begin']);
    assert.deepEqual(record(412),[]);
    assert.deepEqual(record(500,.36),['point']);
    assert.deepEqual(record(580,.59),[]);
    assert.deepEqual(record(660,.36),['point']);
    assert.deepEqual(record(740,.85),['end']);
  });

  it('ends the stroke when the hand reappears far from the last point',()=>{
    let state=initialEngineState();
    for(const t of [0,80,145])state=step({t,mobile:true,hands:[syntheticHand('pinch',.24)]},state,settings).state;
    const missing=step({t:200,mobile:true,hands:[]},state,settings);
    const result=step({t:270,mobile:true,hands:[syntheticHand('pinch',.24,.12)]},missing.state,settings);
    assert.deepEqual(result.events.map(event=>event.type),['end']);
  });
});

import {PresenterHands} from '../src/engine/gestures/presenter';
import {presenterRegion,fullFrameHand} from '../src/engine/gesture-crop';
import {holdStep,type ShortcutHold} from '../src/engine/gestures/shortcut-hold';
import {inkPoints} from '../src/engine/gestures/dot';

describe('paired classroom controls',()=>{
  it('requires explicit selection, ignores a bystander and expires a lost hand',()=>{
    const owner=new PresenterHands(),teacher=syntheticHand(),student=syntheticHand('pinch',.2,-.3);
    assert.equal(owner.follow([teacher,student],1,0).draw,undefined);
    assert.ok(owner.pair('draw',teacher,1,0));
    assert.deepEqual(owner.follow([student,teacher],1,80),{draw:teacher,command:undefined});
    assert.equal(owner.follow([student],1,160).draw,undefined);
    assert.equal(owner.follow([teacher],1,910).draw,undefined);
    assert.equal(owner.paired,false);
  });
  it('reacquires the paired hand after a brief loss without accepting a visible bystander',()=>{
    const owner=new PresenterHands(),teacher=syntheticHand(),student=syntheticHand('open',undefined,-.22);
    assert.ok(owner.pair('draw',teacher,1,0));
    assert.equal(owner.follow([student,teacher],1,60).draw,teacher);
    assert.equal(owner.follow([student],1,250).draw,undefined);
    assert.equal(owner.follow([],1,420).draw,undefined);
    assert.equal(owner.follow([student,teacher],1,650).draw,teacher);
  });
  it('requires a fresh selection after an ambiguous crossing',()=>{
    const owner=new PresenterHands(),teacher=syntheticHand();
    owner.pair('draw',teacher,1,0);
    assert.equal(owner.follow([teacher,syntheticHand('open',undefined,.008)],1,80).draw,undefined);
    assert.equal(owner.follow([teacher],1,120).draw,undefined);
  });
  it('gives zoom and commands exclusively to a separately selected hand',()=>{
    const owner=new PresenterHands(),teacher=syntheticHand('pinch',.2),second=syntheticHand('pinch',.2,-.30,'Left');
    owner.pair('draw',teacher,1,0);
    assert.equal(owner.pair('command',teacher,1,10),false);
    assert.ok(owner.pair('command',second,1,10));
    assert.deepEqual(owner.follow([second,teacher],1,70),{draw:teacher,command:second});
    assert.equal(owner.follow([second],1,140).draw,undefined);
  });
  it('maps cropped portrait landmarks back to camera coordinates without changing world measurements',()=>{
    const original=syntheticHand('pinch',.22);
    const small={...original,landmarks:original.landmarks.map(p=>({...p,x:.25+p.x*.38,y:.12+p.y*.38}))};
    const region=presenterRegion(small)!;
    assert.ok(region.size<1 && region.x>=0 && region.y>=0);
    const cropped={...small,worldLandmarks:small.landmarks,landmarks:small.landmarks.map(p=>({...p,x:(p.x-region.x)/region.size,y:(p.y-region.y)/region.size}))};
    const restored=fullFrameHand(cropped,region);
    assert.equal(restored.worldLandmarks,cropped.worldLandmarks);
    for(let i=0;i<21;i++) assert.ok(Math.hypot(restored.landmarks[i].x-small.landmarks[i].x,restored.landmarks[i].y-small.landmarks[i].y)<1e-8);
  });
  it('toggles a held pinky once and requires a deliberate release before unlocking',()=>{
    let state:ShortcutHold|undefined,count=0;
    for(let t=0;t<=3500;t+=70){const next=holdStep(state,t<1400||t>=1900?'lock':'neutral',t);state=next.state;if(next.action)count++;}
    assert.equal(count,2);
    assert.equal(holdStep(holdStep(undefined,'lock',0).state,'lock',1100).action,undefined);
  });
  it('uses brief stationary pinches for punctuation while preserving the motion of a line',()=>{
    const p=(x:number,t:number)=>({x,y:50,t});
    assert.deepEqual(inkPoints([p(41,0),p(50,50),p(51,100)],p(50,50),1),[p(50,50)]);
    const line=[p(54,50),p(65,100)];
    assert.deepEqual(inkPoints(line,line[0],1),line);
    const stationary=[.9,.52,.12,.86];
    let state=initialEngineState();const events:EngineEvent[]=[];
    for(const [i,r] of stationary.entries()){
      const out=step({t:i*75,hands:[syntheticHand('pinch',r)],mobile:true,viewport:{width:240,height:480}},state,settings,{allowDot:true});
      events.push(...out.events);state=out.state;
    }
    assert.deepEqual(events.map(e=>e.type),['begin','end']);
  });
  it('accepts the selected presenter palm for slides and keeps the same motion ink-free',()=>{
    let state=initialEngineState();const events:EngineEvent[]=[];
    for(let i=0;i<16;i++){
      const hand=syntheticHand('open',undefined,Math.max(0,i-7)*.033);
      const out=step({t:i*65,pairedRoles:true,hands:[hand],mobile:true},state,settings,{presentation:true});
      events.push(...out.events);state=out.state;
    }
    assert.deepEqual(events,[{type:'page',direction:1}]);
  });
  it('recovers visually closed tips when world depth drifts slightly, and rejects large disagreements',()=>{
    const image=syntheticHand('pinch',.08),world=syntheticHand('pinch',.39);
    assert.ok(extractFeatures({...image,worldLandmarks:world.landmarks})!.pinch<.30);
    assert.ok(extractFeatures({...image,worldLandmarks:syntheticHand('pinch',.8).landmarks})!.pinch>.7);
  });
});

import {paperAxis} from '../src/engine/gestures/reach';
it('gives a short portrait sheet more hand travel and still reaches both toolbar edges',()=>{
  const mapped=Array.from({length:101},(_,i)=>paperAxis(i/100,.46,.69));
  assert.ok(Math.abs(mapped[0])<1e-8 && Math.abs(mapped.at(-1)!-1)<1e-8);
  assert.ok(mapped.filter(v=>v>=.46 && v<=.69).length>=61);
  assert.ok(mapped.every((v,i)=>i===0||v>mapped[i-1]));
  assert.equal(paperAxis(.63,.07,.93),.63);
});

import { HandCyclePairing, NumberPairing, fingerCount, palmPose, thumbDirection } from '../src/engine/gestures/hand-shortcuts';
import { eraseSweep } from '../src/engine/erase';
describe('classroom hand shortcuts',()=>{
  it('counts fingers independently of handedness',()=>{
    for(let n=1;n<=5;n++){
      const hand=syntheticHand('open'),folded=syntheticHand('fist');
      if(n<5)hand.landmarks.splice(1,4,...folded.landmarks.slice(1,5));
      for(let i=n;i<4;i++)hand.landmarks.splice(5+i*4,4,...folded.landmarks.slice(5+i*4,9+i*4));
      assert.equal(fingerCount(hand,1),n);
      hand.landmarks=hand.landmarks.map(p=>({...p,x:1-p.x}));
      assert.equal(fingerCount(hand,1),n);
    }
  });
  it('counts three distinct fist/open cycles and resets on hand loss',()=>{
    const pairing=new HandCyclePairing();
    let t=0;
    const hold=(pose:'fist'|'open')=>{
      const hand=syntheticHand(pose);
      // Thumb stays extended even when the other fingers close.
      hand.landmarks.splice(1,4,...syntheticHand('open').landmarks.slice(1,5));
      pairing.observe([hand],1,t);
      t+=100;
      const result=pairing.observe([hand],1,t);
      t+=100;
      return result;
    };
    hold('fist');hold('open');hold('open');
    assert.equal(pairing.cycles,1);
    pairing.observe([],1,t);
    assert.equal(pairing.cycles,1);
    t+=500;
    pairing.observe([],1,t);
    assert.equal(pairing.cycles,0);
    for(let i=0;i<2;i++){hold('fist');assert.equal(hold('open'),undefined);}
    hold('fist');assert.ok(hold('open'));
  });
  it('requires an explicitly requested number on one continuous hand',()=>{
    const hand=syntheticHand(),number=fingerCount(hand,1);
    assert.equal(number,5);
    const pairing=new NumberPairing();
    assert.equal(pairing.observe([hand],1,0),undefined);
    pairing.request(number);
    for(let t=0;t<600;t+=100)assert.equal(pairing.observe([hand],1,t),undefined);
    assert.equal(pairing.observe([hand,syntheticHand('open',undefined,.15)],1,600),undefined);
    for(let t=700;t<1500;t+=100)assert.equal(pairing.observe([hand],1,t),undefined);
    assert.ok(pairing.observe([hand],1,1500));
    assert.equal(pairing.requested,0);
  });
  it('requires horizontal thumb extension and accounts for a mirrored preview',()=>{
    const hand=syntheticHand(),pose={...extractFeatures(hand)!,extended:[false,false,false,false],thumb:true,pinch:1};
    hand.landmarks[4]={x:.12,y:hand.landmarks[2].y};
    assert.equal(thumbDirection(hand,pose,1,false),-1);
    assert.equal(thumbDirection(hand,pose,1,true),1);
    assert.equal(thumbDirection(hand,{...pose,extended:[true,false,false,false]},1,true),0);
    hand.landmarks[4].x=hand.landmarks[2].x;
    assert.equal(thumbDirection(hand,pose,1,true),0);
  });
  it('turns once per hold, including across frame loss and a direction reversal',()=>{
    let state:ShortcutHold|undefined;const events=[];
    for(let t=0;t<=2800;t+=100){
      const direction=t<=700?1:t<=1000?undefined:t<1700?-1:t<2100?0:-1;
      const next=holdStep(state,direction===1?'next':direction===-1?'previous':direction===0?'neutral':'missing',t);state=next.state;if(next.action)events.push(next.action);
    }
    assert.deepEqual(events,['next','previous']);
  });
  it('removes an entire touched ink stroke while preserving underlying slide content',()=>{
    const line:Stroke={kind:'stroke',tool:'pen',id:'line',color:'#112233',createdAt:0,width:2,points:[{x:0,y:20,t:0},{x:100,y:20,t:100}]};
    const note={kind:'text' as const,id:'note',color:'#112233',createdAt:0,width:1,x:40,y:25,text:'Slide',fontSize:20};
    const p={x:50,y:35,t:120};
    assert.equal(eraseSweep([note,line],p,p,8,'ink').changed,false);
    assert.deepEqual(eraseSweep([note,line],p,p,24,'ink').objects,[note]);
  });
});

describe('gesture ownership across frame boundaries',()=>{
  const policy={locked:false,waitingForPalm:false,thumbPages:true,editing:false};
  it('requires release when a partial toolbar pinch moves onto paper',()=>{
    let state=initialEngineState();
    const frames=[.9,.2,.2,.2,.9,.9,.2,.2];
    const starts:number[]=[];
    for(const [i,ratio] of frames.entries()){
      const out=step({t:i*50,hands:[syntheticHand('pinch',ratio)]},state,settings,{overUI:i===1});
      if(out.events.some(e=>e.type==='begin'))starts.push(i);
      state=out.state;
    }
    assert.deepEqual(starts,[7]);
  });
  it('keeps two held pinches from starting zoom when leaving a dialog',()=>{
    let state=initialEngineState();
    for(let i=0;i<12;i++){
      const hands=[syntheticHand('pinch',.2),syntheticHand('pinch',.2,.3,'Left')];
      const out=step({t:i*50,hands,pairedRoles:true},state,settings,{dialog:i<4});
      assert.ok(!out.events.some(e=>e.type==='transform-start'||e.type==='begin'));
      state=out.state;
    }
  });
  it('ends an active transform when a dialog opens',()=>{
    let state=initialEngineState();
    for(let i=0;i<5;i++){
      const hands=[syntheticHand('pinch',.2),syntheticHand('pinch',.2,.3,'Left')];
      const out=step({t:i*50,hands,pairedRoles:true},state,settings,{dialog:i===4});
      if(i===3)assert.equal(out.state.mode,'transform');
      if(i===4){assert.equal(out.state.mode,'hover');assert.equal(out.events.length,0);}
      state=out.state;
    }
  });
  it('keeps a paired zoom when only the SDK left-right score drops',()=>{
    let state=initialEngineState();
    for(let i=0;i<6;i++){
      const second={...syntheticHand('pinch',.2,.3,'Left'),score:i<3?.95:.52};
      state=step({t:i*50,pairedRoles:true,hands:[syntheticHand('pinch',.2),second]},state,settings).state;
      if(i>=2)assert.equal(state.mode,'transform');
    }
  });
  it('holds paired desktop ink over a brief gap and ends it if pause takes ownership',()=>{
    let state=initialEngineState();
    for(let i=0;i<3;i++)state=step({t:i*50,pairedRoles:true,hands:[syntheticHand('pinch',i?.2:.9)]},state,settings).state;
    assert.equal(state.mode,'ink');
    const lost=step({t:150,pairedRoles:true,hands:[]},state,settings);
    assert.equal(lost.events.length,0);
    const paused=step({t:200,pairedRoles:true,hands:[]},lost.state,settings,{paused:true});
    assert.equal(paused.events[0]?.type,'end');
  });
  it('validates tracking and interrupts the hold before accepting a thumb page turn',()=>{
    const hand=syntheticHand('fist');
    hand.landmarks.splice(1,4,...[.41,.34,.25,.16].map(x=>({x,y:.72})));
    let state=initialEngineState();const fired:number[]=[];
    for(let t=0;t<=1800;t+=100){
      const observed=t===500?{...hand,landmarks:hand.landmarks.map((p,i)=>i===8?{...p,x:NaN}:p)}:hand;
      const out=step({t,hands:[observed],pairedRoles:true},state,settings,{shortcuts:policy});
      assert.ok(out.events.every(e=>e.type==='page'));
      if(out.events.length)fired.push(t);state=out.state;
    }
    assert.deepEqual(fired,[1200]);
  });
});

import {FrameGate} from '../src/engine/frameGate';
it('ignores inference from a replaced camera stream without overlapping backend calls',async()=>{
  const gate=new FrameGate(),seen:number[]=[];
  let resolve!:(n:number)=>void;
  const old=gate.run(()=>new Promise<number>(done=>{resolve=done;}),n=>seen.push(n),assert.fail);
  gate.discardPending();
  assert.equal(await gate.run(async()=>2,n=>seen.push(n),assert.fail),false);
  resolve(1);await old;
  await gate.run(async()=>3,n=>seen.push(n),assert.fail);
  assert.deepEqual(seen,[3]);
});

describe('single presenter page swipe',()=>{
  function replay(mirror:boolean,locked=false,vertical=false){
    let state=initialEngineState();
    const turns=[];
    for(let i=0;i<12;i++){
      const shift=Math.min(i,6)*.03;
      const hand=syntheticHand('open',undefined,vertical?0:shift);
      if(vertical)hand.landmarks.forEach(p=>p.y+=shift);
      const result=step({t:100+i*50,hands:[hand],pairedRoles:true},state,{...settings,mirror},
        {shortcuts:{locked,waitingForPalm:false,thumbPages:true,editing:false}});
      state=result.state;
      turns.push(...result.events.filter(e=>e.type==='page').map(e=>e.direction));
    }
    return turns;
  }
  it('recognizes a sweep across the old timeout and ignores the open-hand return trip',()=>{
    let state=initialEngineState();
    const turns=[];
    for(let i=0;i<=40;i++){
      const shift=Math.max(0,Math.min((i-11)*.025,.15,(35-i)*.025));
      const result=step({t:100+i*50,hands:[syntheticHand('open',undefined,shift)],pairedRoles:true},state,{...settings,mirror:false},
        {shortcuts:{locked:false,waitingForPalm:false,thumbPages:true,editing:false}});
      state=result.state;
      turns.push(...result.events.filter(e=>e.type==='page').map(e=>e.direction));
    }
    assert.deepEqual(turns,[1]);
  });
  it('turns once in screen direction and ignores vertical or locked motion',()=>{
    assert.deepEqual(replay(false),[1]);
    assert.deepEqual(replay(true),[-1]);
    assert.deepEqual(replay(false,true),[]);
    assert.deepEqual(replay(false,false,true),[]);
  });
});

import { cameraInputPlan,inputSize,liftCameraShadows } from '../src/engine/camera-input';
describe('camera adaptation',()=>{
  it('keeps the raster proportional on wide and portrait cameras and switches to full frame after loss',()=>{
    assert.deepEqual(inputSize(1920,800,768),{width:768,height:320});
    assert.deepEqual(inputSize(720,1280,480),{width:270,height:480});
    const region={x:.3,y:.2,size:.5};
    assert.equal(cameraInputPlan(region,1,false).region,region);
    assert.equal(cameraInputPlan(region,2,false).region,undefined);
    assert.equal(cameraInputPlan(region,2,true,false,true).region,region);
    assert.ok(cameraInputPlan(undefined,3,false,true).region);
    const pixels=new Uint8ClampedArray([30,60,255,123]);
    liftCameraShadows(pixels);
    assert.ok(pixels[0]>30&&pixels[1]>60);
    assert.deepEqual([...pixels.slice(2)],[255,123]);
  });
  it('resumes an active pinch after a brief detection gap without adding a point during the gap',()=>{
    let state=initialEngineState();
    const run=(t:number,hands:Hand[])=>{
      const result=step({t,hands,pairedRoles:true,aspect:.56,fps:10,viewport:{width:3840,height:2160}},state,settings);
      state=result.state;
      return result.events.map(e=>e.type);
    };
    run(0,[syntheticHand('pinch',.8)]);
    run(100,[syntheticHand('pinch',.12)]);
    assert.deepEqual(run(200,[syntheticHand('pinch',.12)]),['begin']);
    assert.deepEqual(run(300,[]),[]);
    assert.deepEqual(run(400,[syntheticHand('pinch',.12,.015)]),['point']);
    assert.deepEqual(run(500,[]),[]);
    assert.deepEqual(run(600,[syntheticHand('pinch',.12,.17)]),['end']);
  });
  it('uses the same swipe direction in presentation on a wide camera at low frame rate',()=>{
    let state=initialEngineState();
    const turns:number[]=[];
    for(let i=0;i<11;i++){
      const shift=Math.min(i,5)*.016;
      const hand=syntheticHand();
      hand.landmarks=hand.landmarks.map(p=>({...p,x:.38+p.x*.23+shift,y:.33+p.y*.40}));
      const result=step({t:100+i*130,aspect:.42,fps:7.7,pairedRoles:true,hands:[hand]},state,{...settings,mirror:false},
        {presentation:true,shortcuts:{locked:false,waitingForPalm:false,thumbPages:true,editing:false}});
      state=result.state;
      turns.push(...result.events.filter(e=>e.type==='page').map(e=>e.direction));
    }
    assert.deepEqual(turns,[1]);
  });
});

import { meterHandLight } from '../src/engine/camera-input';
import { reachBounds } from '../src/engine/gestures/reach';
describe('presenter reach and light transitions',()=>{
  it('fits a distant writing hand inside wide and portrait camera frames',()=>{
    for(const aspect of [.42,.75,1.78]){
      for(const ratio of [.5,1.78]){
        const small=reachBounds({x:.21,y:.8,size:.04},aspect,ratio);
        const large=reachBounds({x:.21,y:.8,size:.18},aspect,ratio);
        assert.ok(small.width<=large.width && small.height<=large.height);
        assert.ok(small.left>=0 && small.left+small.width<=1.00001 && small.top+small.height<=1.00001);
      }
    }
  });
  it('recovers visible contrast for both bright and dark hand regions',()=>{
    function meter(values:number[]){return meterHandLight(Uint8ClampedArray.from(values.flatMap(v=>[v,v,v,255])));}
    const bright=meter([195,205,218,225,236]),dark=meter([12,21,30,42,65]);
    assert.ok(bright.glare && bright.curve![210]<210);
    assert.ok(dark.lowLight && dark.curve![31]>31);
    assert.equal(meter([45,75,128,159,211]).curve,undefined);
  });
  it('turns twice after returning to rest with an open palm despite a missed camera frame',()=>{
    const offsets=[0,.035,null,.08,.13,.17,.13,.08,.03,0,0,0,0,0,0,.03,.075,.13,.17];
    let state=initialEngineState();
    const turns=[];
    for(const [i,shift] of offsets.entries()){
      const result=step({t:50+i*65,pairedRoles:true,hands:shift===null?[]:[syntheticHand('open',undefined,shift)]},
        state,{...settings,mirror:false},{presentation:true,shortcuts:{locked:false,waitingForPalm:false,thumbPages:true,editing:false}});
      state=result.state;
      turns.push(...result.events.filter(e=>e.type==='page').map(e=>e.direction));
    }
    assert.deepEqual(turns,[1,1]);
  });
});

it('keeps ownership when one nearby frame temporarily mislabels the presenter',()=>{
  const owner=new PresenterHands(), hand=syntheticHand('open');
  owner.pair('draw',hand,1,0);
  const noisy=syntheticHand('open',undefined,.08,'Left');
  assert.equal(owner.follow([noisy],1,100).draw,undefined);
  const recovered=syntheticHand('open',undefined,.08);
  assert.equal(owner.follow([recovered],1,180).draw,recovered);
});

import { CameraBudget } from '../src/engine/camera-input';
describe('camera workload and field of view',()=>{
  it('reaches all four frame corners while retaining full-frame scans',()=>{
    const scans=Array.from({length:10},(_,i)=>cameraInputPlan(undefined,i+3,false,true).region);
    for(const [x,y] of [[0,0],[1,0],[0,1],[1,1]]){
      assert.ok(scans.some(r=>r && r.x<=x && r.x+r.size>=x && r.y<=y && r.y+r.size>=y));
    }
    assert.equal(scans.filter(r=>!r).length,5);
  });
  it('keeps a steady inference budget around the threshold and recovers after sustained headroom',()=>{
    const budget=new CameraBudget();
    budget.observe(75,0);
    for(let i=1;i<=30;i++)budget.observe(45,i*100);
    assert.ok(budget.compact);
    for(let i=31;i<=60;i++)budget.observe(23,i*100);
    assert.equal(budget.compact,false);
    budget.observe(75,6100);
    assert.equal(budget.compact,false);
  });
});

import { isolatedTipJump,trackingSample } from '../src/engine/gestures/tracking-quality';
describe('distant hands and incomplete 3D observations',()=>{
  it('keeps a valid pinch and open palm when the optional depth geometry collapses',()=>{
    const collapsed=Array.from({length:21},()=>({x:0,y:0,z:0}));
    for(const aspect of [.46,1,1.7]){
      const hand=syntheticHand('pinch',.2);
      assert.deepEqual(extractFeatures({...hand,worldLandmarks:collapsed},undefined,aspect),extractFeatures(hand,undefined,aspect));
      const open=syntheticHand('open');
      assert.equal(palmPose({...open,worldLandmarks:collapsed},aspect),palmPose(open,aspect));
      assert.equal(extractFeatures({...hand,landmarks:collapsed,worldLandmarks:collapsed}),undefined);
    }
  });
  it('rejects a single stretched fingertip on a distant palm while allowing coherent travel',()=>{
    const hand=syntheticHand('open');
    hand.landmarks=hand.landmarks.map(p=>({...p,x:p.x*.25,y:p.y*.25}));
    const before=trackingSample(hand,100);
    const bad={...hand,landmarks:hand.landmarks.map((p,i)=>({...p,x:p.x+(i===8?.1:0)}))};
    const move={...hand,landmarks:hand.landmarks.map(p=>({...p,x:p.x+.1}))};
    assert.ok(isolatedTipJump(before,trackingSample(bad,160)));
    assert.equal(isolatedTipJump(before,trackingSample(move,160)),false);
  });
});

import { LatestFrame } from '../src/engine/latest-frame';
import { stabilizePointer, distantContact } from '../src/engine/gestures/precision';
import { airControlAllowed } from '../src/features/gestureUI';
import { palmOf } from '../src/engine/gestures/presenter';
import { centerReach } from '../src/engine/gestures/reach';

describe('classroom and laptop interaction regressions',()=>{
  it('allows only pause/resume in camera controls, leaving notebook controls accessible',()=>{
    assert.equal(airControlAllowed(true,false),false);
    assert.equal(airControlAllowed(true,true),true);
    assert.equal(airControlAllowed(false,false),true);
  });
  it('runs one inference at a time with the latest waiting frame and cancels on stop',async()=>{
    let resolve!:()=>void;
    const seen:number[]=[];
    const queue=new LatestFrame(t=>new Promise<void>(done=>{seen.push(t);resolve=done;}),()=>100);
    for(const time of [0,33,66,99])queue.push(time);
    assert.deepEqual(seen,[0]);
    resolve();await Promise.resolve();
    assert.deepEqual(seen,[0,99]);
    queue.push(100);queue.stop();resolve();await Promise.resolve();
    assert.deepEqual(seen,[0,99]);
  });
  it('centers off-axis hands while retaining both edges on small sheets',()=>{
    for(const rest of [.3,.52,.72]){
      const positions=Array.from({length:101},(_,i)=>paperAxis(centerReach(i/100,rest,.43,.68),.43,.68));
      assert.ok(Math.abs(positions[Math.round(100*rest)]-.555)<.001);
      assert.ok(positions.every((v,i)=>!i||v>positions[i-1]));
      assert.ok(positions[0]===0 && Math.abs(positions[100]-1)<1e-6);
    }
  });
  it('tracks a 24 pixel palm at full HD and rejects a sub-resolution detection',()=>{
    const h=syntheticHand();
    h.landmarks=h.landmarks.map(p=>({...p,x:.4+p.x*.062,y:.35+p.y*.062}));
    h.sourceWidth=1920;
    assert.ok(palmOf(h,1,0));
    assert.ok(presenterRegion(h)!.size<.2);
    h.sourceWidth=960;
    assert.equal(palmOf(h,1,0),undefined);
  });
  it('predicts a fast sweep across a frame loss without accepting an opposing jump',()=>{
    for(const sign of [1,-1]){
      const owner=new PresenterHands();
      owner.pair('draw',syntheticHand(),1,0);
      assert.ok(owner.follow([syntheticHand('open',undefined,.10)],1,70).draw);
      owner.follow([],1,140);
      const next=syntheticHand('open',undefined,.10+sign*.226);
      assert.equal(owner.follow([next],1,210).draw,sign===1?next:undefined);
    }
  });
  it('ignores single-page sweeps and accepts immediate reversal at either boundary',()=>{
    for(const index of [0,1])for(const count of [1,2]){
      if(index>=count)continue;
      const sign=index===0?1:-1;
      let state=initialEngineState();
      const turns:number[]=[];
      for(const [i,x] of [0,-.05,-.1,-.15,-.12,-.08,-.03,.02,.08].entries()){
        const result=step({t:i*80,pairedRoles:true,hands:[syntheticHand('open',undefined,sign*x)]},
          state,{...settings,mirror:false},{shortcuts:{locked:false,waitingForPalm:false,editing:false,thumbPages:true,pages:{index,count}}});
        state=result.state;
        for(const event of result.events)if(event.type==='page')turns.push(event.direction);
      }
      assert.deepEqual(turns,count===1?[]:[sign]);
    }
  });
  it('requires depth and tip proximity for marginal distant contact',()=>{
    const hand=syntheticHand('pinch',.02);
    assert.equal(distantContact(hand,1,.04,.37),false);
    hand.worldLandmarks=hand.landmarks;
    assert.equal(distantContact(hand,1,.04,.37),true);
    hand.landmarks[4].x+=.05;
    assert.equal(distantContact(hand,1,.04,.37),false);
  });
  it('attenuates alternating distant jitter but follows deliberate movement at 12 to 30 fps',()=>{
    for(const fps of [12,15,30]){
      const dt=1000/fps;
      let s=stabilizePointer(500,300,0,undefined,undefined,'balanced',.035,200);
      for(let i=1;i<=30;i++){
        s=stabilizePointer(500+(i%2?6:-6),300,i*dt,s.fx,s.fy,'balanced',.035,200);
        if(i>4)assert.ok(Math.abs(s.fx.value-500)<2.5);
      }
      s=stabilizePointer(575,375,31*dt,s.fx,s.fy,'balanced',.035,200);
      assert.ok(Math.hypot(575-s.fx.value,375-s.fy.value)<9);
    }
  });
});

import { ReachAdjustment } from '../src/engine/gestures/reach';
it('adapts to a sustained distance change only at rest, never mid-stroke or during a sweep',()=>{
  const adjustment=new ReachAdjustment();
  const far={x:.4,y:.4,size:.04},near={x:.45,y:.42,size:.10};
  for(let i=0;i<14;i++)assert.equal(adjustment.observe(far,near,.56,i*70,false),undefined);
  for(let i=0;i<14;i++)assert.equal(adjustment.observe(far,{...near,x:.1+i*.04},.56,1000+i*70,true),undefined);
  for(let i=0;i<10;i++)assert.equal(adjustment.observe(far,near,.56,2000+i*70,true),undefined);
  assert.equal(adjustment.observe(far,near,.56,2700,true),near);
});

import { SteadyPalm } from '../src/engine/gestures/hand-shortcuts';
import { MotionSearch, motionHeight, motionWidth } from '../src/engine/camera-search';
import { contactAnchor, contactLimits } from '../src/engine/gestures/precision';

describe('presenter continuity at low frame rates',()=>{
  it('accepts one still raised palm but rejects motion, a pinch or multiple candidates',()=>{
    const hold=new SteadyPalm();
    for(let t=0;t<900;t+=100)assert.equal(hold.observe([syntheticHand()],1,t),undefined);
    const palm=hold.observe([syntheticHand()],1,900);
    assert.ok(palm);
    for(let i=0;i<24;i++){
      const hand=syntheticHand('open',undefined,.15*Math.sin(i));
      assert.equal(hold.observe([hand],1,1000+i*70),undefined);
    }
    for(let i=0;i<20;i++)assert.equal(hold.observe([syntheticHand('pinch',.1)],1,3000+i*80),undefined);
    for(let i=0;i<20;i++)assert.equal(hold.observe([syntheticHand(),syntheticHand()],1,5000+i*80),undefined);
    for(let i=0;i<20;i++)assert.equal(hold.observe([syntheticHand('open',undefined,0,'Left')],1,7000+i*80,palm),undefined);
  });
  it('rejoins an isolated open hand after a one-second dropout without adopting a closed hand',()=>{
    const owner=new PresenterHands(),hand=syntheticHand();
    owner.pair('draw',hand,1,0);
    for(let t=100;t<=1000;t+=100)assert.equal(owner.follow([],1,t).draw,undefined);
    assert.ok(owner.paired);
    for(let t=1100;t<=1400;t+=100)assert.equal(owner.follow([syntheticHand('pinch',.13)],1,t).draw,undefined);
    assert.equal(owner.follow([hand],1,1500).draw,undefined);
    assert.equal(owner.follow([hand],1,1600).draw,undefined);
    assert.equal(owner.follow([hand],1,1700).draw,hand);
    owner.follow([],1,4500);
    assert.equal(owner.paired,false);
  });
  it('skips an isolated duplicate observation and requires selection on sustained overlap',()=>{
    const owner=new PresenterHands(),hand=syntheticHand(),echo=syntheticHand('open',undefined,.01);
    owner.pair('draw',hand,1,0);
    for(let t=80;t<=320;t+=80)assert.equal(owner.follow([hand],1,t).draw,hand);
    assert.equal(owner.follow([hand,echo],1,400).draw,undefined);
    assert.equal(owner.follow([hand],1,480).draw,hand);
    for(let t=560;t<=960;t+=80)owner.follow([hand],1,t);
    assert.equal(owner.follow([hand,echo],1,1040).draw,undefined);
    assert.equal(owner.follow([hand,echo],1,1120).draw,undefined);
    assert.equal(owner.paired,false);
  });
  it('does not turn a single wrong-side palm or a distant bystander into a recovery',()=>{
    for(const hand of [syntheticHand('open',undefined,.02,'Left'),syntheticHand('open',undefined,.32)]){
      const owner=new PresenterHands();
      owner.pair('draw',syntheticHand(),1,0);
      for(let t=1050;t<3000;t+=85)assert.equal(owner.follow([hand],1,t).draw,undefined);
    }
  });
  it('can rearm for a deliberate reverse on a two-page board without triggering the bounce',()=>{
    let state=initialEngineState(),index=1;
    const directions:number[]=[];
    const offsets=[0,-.06,-.14,-.17,-.15,-.14,-.14,-.14,-.14,-.14,-.14,-.14,-.14,-.08,0,.04];
    for(const [i,offset] of offsets.entries()){
      const r=step({t:i*85,hands:[syntheticHand('open',undefined,offset)],pairedRoles:true},state,
        {...settings,mirror:false},{shortcuts:{locked:false,waitingForPalm:false,editing:false,thumbPages:true,pages:{count:2,index}}});
      for(const e of r.events)if(e.type==='page'){directions.push(e.direction);index+=e.direction;}
      state=r.state;
    }
    assert.deepEqual(directions,[-1,1]);
  });
});

describe('local camera motion and contact measurements',()=>{
  it('prioritizes a moving corner in upright camera space and leaves full-frame passes free',()=>{
    const frame=new Uint8ClampedArray(motionWidth*motionHeight*4).fill(60);
    const moved=frame.slice();
    for(let y=1;y<=5;y++)for(let x=39;x<=43;x++)moved.fill(180,(y*motionWidth+x)*4,(y*motionWidth+x+1)*4);
    for(const flip of [false,true]){
      const search=new MotionSearch();
      search.observe(frame,0,flip);search.observe(moved,120,flip);
      const crop=search.focus(140,5);
      assert.ok(crop && crop.x>.5 && (flip?crop.y>.5:crop.y<.15));
      assert.equal(search.focus(180,6),undefined);
      assert.equal(search.focus(700,9),undefined);
    }
  });
  it('ignores room-wide exposure changes, camera motion and isolated hot pixels',()=>{
    const search=new MotionSearch();
    const rgba=new Uint8ClampedArray(motionWidth*motionHeight*4).fill(100);
    search.observe(rgba,0,false);rgba.fill(205);search.observe(rgba,100,false);
    assert.equal(search.focus(100,5),undefined);
    rgba.fill(0,0,4);search.observe(rgba,200,false);
    assert.equal(search.focus(200,5),undefined);
    rgba.fill(0,0,rgba.length/2);search.observe(rgba,300,false);
    assert.equal(search.focus(300,5),undefined);
  });
  it('filters contact jitter without slowing whole-hand travel at 12 fps',()=>{
    const hand=syntheticHand('pinch',.12);
    const a=contactAnchor(hand,{x:.4,y:.4},1,.06,0,undefined,'balanced');
    const jitter=contactAnchor(hand,{x:.404,y:.4},1,.06,83,a,'balanced');
    assert.ok(jitter.x<.402);
    const move=contactAnchor(syntheticHand('pinch',.12,.08),{x:.48,y:.4},1,.06,83,a,'balanced');
    assert.ok(Math.abs(move.x-.48)<.0001);
  });
  it('requires both close projected tips and depth for relaxed default thresholds',()=>{
    const hand=syntheticHand('pinch',.03),base={enter:.3,exit:.5,lead:.6};
    assert.equal(contactLimits(hand,1,.05,.4,base).enter,.3);
    hand.worldLandmarks=hand.landmarks;
    assert.equal(contactLimits(hand,1,.05,.4,base).enter,.46);
    assert.equal(contactLimits(hand,1,.05,.52,base).enter,.3);
    hand.landmarks[4].x+=.06;
    assert.equal(contactLimits(hand,1,.05,.4,base).enter,.3);
  });
});

describe('writing on a sheet with a paired hand',()=>{
  const paper={left:.1,top:.1,right:.9,bottom:.9};
  it('lets a steady index write, lifts on open palm and leaves pinch as the default',()=>{
    for(const indexPen of [false,true]){
      let state=initialEngineState();
      const events:EngineEvent[]=[];
      for(const [i,pose] of (['open','point','point','point','point','open'] as const).entries()){
        const r=step({t:i*80,hands:[syntheticHand(pose)],pairedRoles:true,paper,indexPen},state,settings);
        events.push(...r.events);state=r.state;
      }
      assert.deepEqual(events.map(e=>e.type),indexPen?['begin','point','end']:[]);
    }
  });
  it('does not drag a toolbar point onto paper as ink',()=>{
    let state=initialEngineState();
    for(let i=0;i<9;i++){
      const r=step({t:i*80,hands:[syntheticHand('point')],pairedRoles:true,paper,indexPen:true},
        state,settings,{overUI:i===0});
      assert.equal(r.events.length,0);state=r.state;
    }
  });
  it('bridges a short blank gutter excursion but always releases on the toolbar',()=>{
    let state=initialEngineState();
    const events:string[]=[];
    for(let i=0;i<7;i++){
      const r=step({t:i*80,hands:[syntheticHand('pinch',i?.15:.9)],pairedRoles:true,paper},state,settings,
        {allowInk:i!==3,overUI:i===5});
      if(i===3)assert.equal(r.events.length,0);
      events.push(...r.events.map(e=>e.type));state=r.state;
    }
    assert.deepEqual(events,['begin','point','end']);
  });
});

import { trackingWindow } from '../src/engine/gesture-crop';
import { cameraConstraints,searchWindow } from '../src/engine/camera-input';
import { CameraTracker } from '../src/engine/vision';
import { penClosure, type Closure } from '../src/engine/gestures/pinch';

describe('paired capture to board regressions',()=>{
  const shortcuts={locked:false,waitingForPalm:false,editing:false,thumbPages:true};
  for(const fps of [10,12,15,20,30,60]){
    it('decodes one turn per sweep and ignores the bounce at '+fps+' fps',()=>{
      for(const mirror of [false,true])for(const direction of [-1,1])for(const presentation of [false,true]){
        let state=initialEngineState(),index=1;
        const turns:number[]=[];
        const owner=new PresenterHands();
        owner.pair('draw',syntheticHand(),1,0);
        for(let i=0;i<=fps;i++){
          const t=i*1000/fps;
          const movement=Math.max(0,Math.min(t/300,1,(720-t)/300))*.17;
          const h=syntheticHand('open',undefined,direction*movement*(mirror?-1:1));
          const draw=owner.follow([h],1,t).draw;
          assert.equal(draw,h);
          const r=step({t,fps,hands:[h],pairedRoles:true},state,{...settings,mirror},
            {presentation,shortcuts:{...shortcuts,pages:{index,count:3}}});
          state=r.state;
          for(const e of r.events){
            assert.notEqual(e.type,'begin');
            if(e.type==='page'){index+=e.direction;turns.push(e.direction);}
          }
        }
        assert.deepEqual(turns,[direction]);
      }
    });
    it('preserves confirmed pen contact around a missing sample at '+fps+' fps',()=>{
      for(const scale of [1,.16])for(const aspect of [.5625,1.333]){
        let state=initialEngineState();
        const events:EngineEvent[]=[];
        for(let i=0;i<=12;i++){
          const t=i*1000/fps,h=syntheticHand('pinch',i===0||i>=11?.93:.14);
          h.sourceWidth=1920;
          h.landmarks=h.landmarks.map(p=>({...p,x:.5+(p.x-.5)*scale+i*.001,y:.5+(p.y-.5)*scale/aspect}));
          const r=step({t,fps,aspect,hands:i===7?[]:[h],pairedRoles:true,viewport:{width:1920,height:1080}},state,settings);
          if(i===7)assert.equal(r.events.length,0);
          state=r.state;events.push(...r.events);
        }
        assert.equal(events.filter(e=>e.type==='begin').length,1);
        assert.equal(events.filter(e=>e.type==='end').length,1);
        assert.equal(state.mode,'hover');
      }
    });
  }
  it('splits ink after a gap and cannot carry a held UI click onto paper',()=>{
    for(const overUI of [true,false]){
      let state=initialEngineState();
      const events:EngineEvent[]=[];
      for(const t of [0,80,160,240,320,400,480,560,640]){
        const h=syntheticHand('pinch',t?.18:.85,t>=480?.02+(t-480)/6000:0);
        const r=step({t,fps:12,hands:t>160&&t<480?[]:[h],pairedRoles:true},state,settings,{overUI:overUI&&t===480});
        state=r.state;events.push(...r.events);
      }
      const starts=events.filter(e=>e.type==='begin');
      assert.equal(starts.length,overUI?1:2);
      if(!overUI)assert.ok(starts[1].points.every(p=>p.t>=480));
    }
  });
  it('keeps a stable wide crop and restores context for a close hand',()=>{
    const small=syntheticHand();
    small.landmarks=small.landmarks.map(p=>({...p,x:.5+(p.x-.5)*.14,y:.5+(p.y-.5)*.14}));
    const roi=trackingWindow(small,1)!;
    assert.ok(roi.size<.4);
    assert.equal(trackingWindow(small,1,roi),roi);
    assert.equal(trackingWindow(syntheticHand(),1,roi),undefined);
    const tiles=new Set();
    for(let n=1;n<=41;n++){
      const hint={x:.01,y:.01,size:.36};
      const r=searchWindow(roi,n,true,false,n%4===1?hint:undefined);
      if(n%2===0)assert.equal(r,undefined);
      if(r?.size===.4)tiles.add([r.x,r.y].join('/'));
      assert.equal(searchWindow(roi,n,true,true,hint),roi);
    }
    assert.equal(tiles.size,9);
    assert.deepEqual(cameraConstraints({width:1920,height:1080},{width:{max:960},height:{max:540},frameRate:{max:15}}),
      {width:{ideal:960},height:{ideal:540},frameRate:{ideal:15}});
  });
  it('does not claim an ambiguous fingertip overlap or an open pose as pen contact',()=>{
    let closure:Closure|undefined;
    for(const [i,ratio] of [.95,.5,.5,.5,.5,.5,.5,.5,.5].entries()){
      const hand=syntheticHand('pinch',ratio);
      hand.worldLandmarks=structuredClone(hand.landmarks);
      closure=penClosure(closure,hand,extractFeatures(hand)!,1,i*84);
      assert.ok(!closure?.active);
    }
  });
  it('requires an open reference and sustained convergence for marginal contact',()=>{
    const hand=syntheticHand('pinch',.48);
    hand.landmarks[8]={x:.4,y:.49,z:0};
    hand.landmarks[4]={x:.4,y:.595,z:0};
    hand.worldLandmarks=structuredClone(hand.landmarks);
    const pose=extractFeatures(hand)!;
    assert.equal(penClosure(undefined,hand,pose,1,100),undefined);
    const open=syntheticHand();
    open.worldLandmarks=structuredClone(open.landmarks);
    let s=penClosure(undefined,open,extractFeatures(open)!,1,0);
    assert.ok(s);
    for(const t of [80,160,240]){
      s=penClosure(s,hand,pose,1,t);
      assert.equal(s?.active,t===240);
    }
    assert.equal(penClosure(s,open,extractFeatures(open)!,1,320)?.active,false);
  });
  it('keeps a still open-palm hold through one blank sample only',()=>{
    const steady=new SteadyPalm();
    for(let t=0;t<900;t+=100)assert.equal(steady.observe(t===400?[]:[syntheticHand()],1,t),undefined);
    assert.ok(steady.observe([syntheticHand()],1,900));
  });
  it('does not silently hand a pen to a previously visible rival after a crop',()=>{
    const owner=new PresenterHands(),writer=syntheticHand(),other=syntheticHand('open',undefined,.17);
    owner.pair('draw',writer,1,0);
    owner.follow([writer,other],1,60);
    owner.follow([writer],1,110);
    assert.equal(owner.follow([other],1,240).draw,undefined);
  });
  it('starts capture, maps an inverted ROI, recovers the backend and closes the stream with fake devices',async()=>{
    const saved=['navigator','document','requestAnimationFrame','cancelAnimationFrame'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const);
    let stopped=0,closed=0,frame:VideoFrameRequestCallback|undefined;
    const results:Hand[][]=[],errors:string[]=[],modes:boolean[]=[];
    const track={stop(){stopped++},getSettings:()=>({deviceId:'fake'})};
    const stream={getVideoTracks:()=>[track],getTracks:()=>[track]};
    const video={videoWidth:960,videoHeight:540,readyState:4,paused:false,play:async()=>{},pause(){},
      requestVideoFrameCallback(f:VideoFrameRequestCallback){frame=f;return 1;},cancelVideoFrameCallback(){}};
    const ctx={drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(16*12*4).fill(128)}),setTransform(){},resetTransform(){},putImageData(){}};
    const fake={navigator:{userAgent:'Test',mediaDevices:{getUserMedia:async()=>stream}},
      document:{createElement:()=>({getContext:()=>ctx})},requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}};
    for(const [k,value] of Object.entries(fake))Object.defineProperty(globalThis,k,{configurable:true,value});
    const tracker=new CameraTracker(video as unknown as HTMLVideoElement,h=>results.push(h),e=>errors.push(e),()=>{},
      async(_,compatible=false)=>{
        modes.push(compatible);
        return {mode:'test',close(){closed++},async infer(){
          if(!compatible)throw Error('simulated worker loss');
          return {hands:[syntheticHand()],inference:1};
        }};
      });
    try{
      tracker.flipY=true;
      await tracker.start();
      for(const n of [1,2]){
        tracker.region={x:.1,y:.2,size:.5};
        frame!(n,{mediaTime:n/30,presentedFrames:n} as VideoFrameCallbackMetadata);
        await new Promise(resolve=>setTimeout(resolve,15));
      }
      assert.deepEqual(errors,[]);
      assert.deepEqual(modes,[false,true]);
      assert.equal(results.length,1);
      assert.equal(results[0][0].landmarks[0].x,.35);
      assert.equal(results[0][0].sourceWidth,960);
    }finally{
      tracker.stop();
      for(const [key,desc] of saved)if(desc)Object.defineProperty(globalThis,key,desc);else Reflect.deleteProperty(globalThis,key);
    }
    assert.equal(stopped,1);assert.equal(closed,2);
  });
});

import { cameraHand, DetailDetector, detailWindow } from '../src/engine/camera-cascade';

describe('independent camera views and presenter history',()=>{
  it('reverses the scene reflection in image and world space before pairing or swiping',()=>{
    const h=syntheticHand('open',undefined,.15);
    h.worldLandmarks=structuredClone(h.landmarks);
    const reflected=cameraHand(h);
    assert.equal(reflected.side,'Left');
    assert.equal(reflected.worldLandmarks![5].x,-h.landmarks[5].x);
    const restored=cameraHand(reflected);
    assert.ok(restored.landmarks.every((p,i)=>Math.abs(p.x-h.landmarks[i].x)<1e-8));
    assert.deepEqual(restored.worldLandmarks,h.worldLandmarks);
    assert.equal(restored.side,h.side);
    assert.equal(cameraHand({...h,side:'Unknown'}).side,'Unknown');
    const edge={x:.97,y:.05,size:.03,t:100};
    assert.deepEqual(detailWindow(edge,.56,180),{size:.4,x:.6,y:0});
    assert.equal(detailWindow(edge,1,1850),undefined);
    assert.equal(detailWindow(edge,1,50),undefined);
  });
  it('loads the detail model once, limits slow retries and releases late initializations',async()=>{
    const detail=new DetailDetector(),late=new DetailDetector();
    let created=0,closed=0;
    const create=async()=>{created++;return {mode:'CPU',close(){closed++;},infer:async()=>({hands:[],inference:89})}};
    detail.start(create);detail.start(create);
    late.start(create);late.close();
    await Promise.resolve();
    assert.equal(created,2);assert.equal(closed,1);
    await detail.infer({} as HTMLCanvasElement,120);
    assert.equal(detail.ready(200),false);
    assert.equal(detail.ready(390),true);
    detail.close();detail.close();
    assert.equal(closed,2);assert.equal(detail.ready(500),false);
  });
  it('damps relative tip noise on small inferred strokes without delaying palm translation',()=>{
    const hand=syntheticHand('pinch',.22);
    const start=contactAnchor(hand,{x:.4,y:.4},1,.05,0,undefined,'balanced');
    const ordinary=contactAnchor(hand,{x:.42,y:.4},1,.05,83,start,'balanced');
    const inferred=contactAnchor(hand,{x:.42,y:.4},1,.05,83,start,'balanced',true);
    assert.ok(inferred.x>.4 && inferred.x<ordinary.x);
    const moved=contactAnchor(syntheticHand('pinch',.22,.08),{x:.48,y:.4},1,.05,83,start,'balanced',true);
    assert.ok(Math.abs(moved.x-.48)<1e-8);
  });
  it('accumulates only measured contact across a blank, then releases on a real opening',()=>{
    const open=syntheticHand();
    open.worldLandmarks=structuredClone(open.landmarks);
    let state=initialEngineState();
    const events:EngineEvent[]=[];
    for(const t of [0,80,160,240,320,400,480]){
      const hand=syntheticHand('pinch',.48,t/8000);
      hand.landmarks[8]={x:.4+t/8000,y:.49,z:0};
      hand.landmarks[4]={x:.4+t/8000,y:.595,z:0};
      hand.worldLandmarks=structuredClone(hand.landmarks);
      const hands=t===160?[]:[t===0 || t===480?open:hand];
      const output=step({t,hands,fps:12,pairedRoles:true},state,settings,{allowDot:true});
      state=output.state;
      if(t<=240)assert.ok(!output.events.some(e=>e.type==='begin'||e.type==='point'));
      events.push(...output.events);
    }
    assert.deepEqual(events.map(e=>e.type),['begin','point','end']);
  });
  it('keeps a return provisional and rejects a nearby rival on the third observation',()=>{
    for(const far of [true,false]){
      const owner=new PresenterHands();
      const raised=syntheticHand('open',undefined,-.25);
      owner.pair('draw',raised,1,0);
      for(const t of [1200,1280])assert.equal(owner.follow([raised],1,t).draw,undefined);
      const rival=syntheticHand('open',undefined,far?.32:-.19,'Left');
      const result=owner.follow([rival,raised],1,1360);
      assert.equal(result.draw,far?raised:undefined);
      assert.equal(result.command,undefined);
    }
  });
  it('does not transfer an open reference into UI, calibration, or a different hand',()=>{
    for(const guard of ['ui','calibration','second','paused','dialog']){
      let state=initialEngineState();
      for(const t of [0,80,160,240,320]){
        const h=syntheticHand('open',undefined,t/12000);
        if(t){
          h.landmarks[8]={x:.4+t/12000,y:.49,z:0};
          h.landmarks[4]={x:.4+t/12000,y:.595,z:0};
        }
        h.worldLandmarks=structuredClone(h.landmarks);
        const hands=guard==='second'?[h,syntheticHand('open',undefined,.27,'Left')]:[h];
        const profile=calibrate(Array(32).fill(1.2),Array(32).fill(.22),1).profile;
        const output=step({t,hands,pairedRoles:true},state,guard==='calibration'?{...settings,calibration:profile}:settings,
          {allowDot:true,overUI:guard==='ui',paused:guard==='paused',dialog:guard==='dialog'});
        assert.equal(output.state.closure,undefined);
        assert.ok(!output.events.some(e=>e.type==='begin'));
        state=output.state;
      }
    }
  });
  it('retains the actual presenter through the recorded two-hand re-entry without auto-pairing again',
    {skip:!fs.existsSync(new URL('./fixtures/session-v03-2.json',import.meta.url))},()=>{
      const {frames}=JSON.parse(fs.readFileSync(new URL('./fixtures/session-v03-2.json',import.meta.url),'utf8')) as Recording;
      const owner=new PresenterHands();
      let matches=0;
      for(const [index,{hands,t,aspect=1}] of frames.entries()){
        if(!matches && hands.length===1)owner.pair('draw',hands[0],aspect,t);
        const h=owner.follow(hands,aspect,t).draw;
        if(h)matches++;
        if(index===578 || index===579)assert.equal(h,undefined);
        if(index>=580 && index<=707)assert.equal(h?.side,'Right');
      }
      assert.ok(matches>=644);
    });
});
