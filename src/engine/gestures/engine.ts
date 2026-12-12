import { palmPose } from './hand-shortcuts';
import { observePinch, penClosure } from './pinch';
import { clamp, cursorAnchor, extractFeatures } from './features';
import {holdStep,pageSwipeStep,shortcutPose} from './shortcut-hold';
import { contactAnchor,contactLimits,stabilizePointer } from './precision';
import { centerReach,paperAxis,reachBounds } from './reach';
import { filter } from './filter';
import { selectHands } from './identity';
import { thresholds } from './calibration';
import { transformStep } from './transform';
import { commandStep } from './commands';
import { isolatedTipJump,trackingSample } from './tracking-quality';
import { initialEngineState, type Context, type Cursor, type EngineEvent, type EngineOutput, type EngineState, type Frame, type GestureSettings, type Sample } from './types';

export function releaseCutoff(samples:Sample[]):number|undefined {
  // Only the final two opening samples can be removed. Normal movement is not trimmed.
  let cut=samples.length-1;
  for(let i=samples.length-1;i>0&&i>=samples.length-2;i--){
    if(samples[i].ratio>samples[i-1].ratio+.025)cut=i-1;else break;
  }
  return cut<samples.length-1?samples[cut].t:undefined;
}
export function step(frame:Frame,previous:EngineState,settings:GestureSettings,context:Context={},route?:(cursor:Cursor)=>Pick<Context,'overUI'|'allowInk'>):EngineOutput {
  const events:EngineEvent[]=[];
  const state:EngineState={...previous,ring:[...previous.ring],command:{...previous.command,swipe:[...previous.command.swipe]}};
  const end=(reason:string,trim=false)=>{
    if(state.mode==='ink'||state.mode==='erase'){
      const cutoff=trim && !frame.indexPen && state.mode==='ink'?releaseCutoff(state.ring):undefined;
      events.push({type:'end',reason,...(cutoff!==undefined?{trimAfter:cutoff}:{})});
    }
    state.edgeSince=undefined;
    state.mode='hover';
  };
  const reset=()=>{
    state.pageSwipe=state.pageSwipe?.fired?{...state.pageSwipe,releaseSince:undefined}:undefined;
    if(state.shortcut)state.shortcut=holdStep(state.shortcut,'missing',frame.t).state;
    state.pinching=false;state.closeFrames=0;state.closeSince=undefined;state.releaseFrames=0;
    state.heldThroughLoss=false;state.candidate=undefined;state.ring=[];
    state.closure=undefined;state.resume=undefined;state.contact=undefined;state.edgeSince=undefined;state.indexSince=undefined;
    state.fx=state.fy=undefined;state.features=state.commandFeatures=undefined;
    state.eraseFrames=0;state.eraseSince=undefined;state.tracking=undefined;
    state.transform=undefined;state.transformReady=0;
    state.command={...initialEngineState().command,cooldown:state.command.cooldown};
  };
  if(frame.t<=previous.t)return{state:previous,events:[],gesture:'NONE',status:'Waiting for a new camera frame',activeHand:'None',commandReady:false};
  const width=Math.max(1,frame.viewport?.width??1440),height=Math.max(1,frame.viewport?.height??900);
  const identityConfig=`${!!frame.indexPen}:${settings.dominantHand}:${settings.swapHands}:${width}x${height}:${settings.mirror}:${settings.region}:${settings.calibration?.enter??.3}:${settings.calibration?.exit??.5}`;
  if(previous.identityConfig!==identityConfig){end('hand preference changed');state.identity=undefined;reset();if(previous.identityConfig)state.armed=false;}
  const presentation=!!context.presentation;
  if(previous.presentation!==undefined && previous.presentation!==presentation){
    end('presentation mode changed',true);reset();state.armed=false;
  }
  state.presentation=presentation;
  state.identityConfig=identityConfig;
  const maxGap=Math.max(frame.mobile?320:150,frame.fps?clamp(2400/frame.fps,150,450):150);
  const discontinuity=frame.t-previous.t>maxGap;
  // A tracking outage may split a line. Remember the last *observed*
  // position, not predicted ink. A UI interaction never grants this permit.
  const mayResume=frame.pairedRoles && !frame.indexPen && !presentation && !context.dialog &&
    !context.paused && !context.shortcuts?.locked && !context.shortcuts?.waitingForPalm &&
    !context.overUI && context.allowInk!==false && frame.hands.length<2 &&
    previous.identityConfig===identityConfig && previous.presentation===presentation;
  const lastSample=previous.ring.at(-1);
  const interrupted=mayResume && previous.mode==='ink' && previous.armed && previous.pinching &&
      previous.edgeSince===undefined && lastSample && previous.tracking && previous.identity?
    {x:lastSample.x,y:lastSample.y,t:lastSample.t,palm:previous.tracking.palm,side:previous.identity.side,count:0}:
    mayResume?previous.resume:undefined;
  const recover=interrupted && frame.t-interrupted.t<=560?interrupted:undefined;
  if(!recover)state.resume=undefined;
  if(discontinuity){end('camera frame gap',true);reset();state.identity=frame.t-previous.t>300?undefined:state.identity;state.armed=previous.armed&&!previous.pinching;state.resume=recover;}
  state.t=frame.t;
  const selection=frame.pairedRoles ? {...selectHands({...frame,hands:frame.hands.slice(0,1)},undefined,settings),command:frame.hands[1]} : selectHands(frame,state.identity,settings);
  const hand=selection.draw;
  const lossGrace=frame.pairedRoles?clamp(3100/(frame.fps||15),205,315):frame.mobile?230:0;
  if(!hand && state.shortcut)state.shortcut=holdStep(state.shortcut,'missing',frame.t).state;
  if(!hand && !context.paused && !context.dialog && !context.shortcuts?.locked && lossGrace>0 && !selection.ambiguous && state.mode==='ink' && state.identity && frame.t-state.identity.t<=lossGrace) {
    state.pageSwipe=state.pageSwipe?.fired?{...state.pageSwipe,releaseSince:undefined}:undefined;
    state.heldThroughLoss=true;
    return {state,events,gesture:'NONE',status:'Hand briefly out of view',activeHand:'None',commandReady:false};
  }
  // A brief missed observation should not erase the beginning of a paired palm sweep.
  if(!hand && frame.pairedRoles && state.mode==='hover' && state.pageSwipe && state.identity &&
      frame.t-state.identity.t<=Math.min(270,lossGrace) && !context.dialog && !context.paused && !context.shortcuts?.locked){
    return {state,events,gesture:'NONE',status:'Finding your paired hand',activeHand:'None',commandReady:false};
  }
  if(!hand){
    end('hand lost',true);reset();
    // Bridge a brief missed observation without adding a vote. Longer
    // gaps and interrupted strokes keep only the open reference.
    if(mayResume && previous.closure && frame.t-previous.closure.t<=700){
      const recent=frame.t-previous.closure.t<200 && previous.mode==='hover' && !previous.closure.active;
      state.closure=recent?previous.closure:{...previous.closure,count:0,active:false};
    }
    state.resume=recover?{...recover,count:0,first:undefined}:undefined;
    state.armed=previous.armed&&!previous.pinching;
    return {state,events,gesture:'NONE',status:selection.ambiguous?'Hands overlap - separate them':'Hand lost - bring it into view',activeHand:'None',commandReady:false};
  }
  if(state.identity&&frame.t-state.identity.t<150&&Math.hypot(hand.landmarks[0].x-state.identity.wrist.x,(hand.landmarks[0].y-state.identity.wrist.y)*(frame.aspect??1))>.22){end('tracking position jumped',true);reset();state.armed=false;}
  const previousIdentity=state.identity;
  state.identity=selection.identity;
  const features=extractFeatures(hand,discontinuity?undefined:state.features,frame.aspect??1);
  if(!features){end('invalid landmarks',true);reset();state.armed=false;return{state,events,gesture:'NONE',status:'Tracking uncertain — show your whole hand',activeHand:state.identity!.side,commandReady:false};}
  state.features=features;
  const tracking=trackingSample(hand,frame.t,frame.aspect??1),jump=isolatedTipJump(state.tracking,tracking);state.tracking=tracking;
  if(jump && state.mode==='ink' && !context.paused && !context.dialog && !context.shortcuts?.locked && previous.identity &&
      frame.t-previous.identity.t<=lossGrace){
    state.identity=previous.identity;
    state.tracking=previous.tracking;
    state.features=previous.features;
    state.heldThroughLoss=true;
    return {state,events,gesture:'NONE',status:'Waiting for a clear fingertip',activeHand:hand.side,commandReady:false};
  }
  if(jump){end('fingertip tracking jumped',true);reset();state.tracking=tracking;state.armed=false;return{state,events,gesture:'NONE',status:'Fingertip tracking uncertain — release and show your tips',activeHand:state.identity!.side,commandReady:false};}
  const base=thresholds(settings.calibration,frame.mobile);
  const limits=frame.pairedRoles && !settings.calibration && features.gesture!=='FIST'?
    contactLimits(hand,frame.aspect??1,tracking.palm,features.pinch,base):base;
  const second=selection.command;
  const secondFeatures=second?extractFeatures(second,state.commandFeatures,frame.aspect??1):undefined;
  state.commandFeatures=secondFeatures;
  const policy=context.shortcuts;
  if(policy && frame.pairedRoles){
    const reserved=context.paused || context.dialog || policy.waitingForPalm;
    const continuingContact=!policy.locked && features.gesture!=='FIST' &&
      (state.closure?.active || ((state.pinching || state.closeFrames>0 || features.pinch<limits.enter) &&
      features.pinch<limits.exit));
    const pose=reserved?'missing':continuingContact?'neutral':shortcutPose(hand,features,frame.aspect??1,settings.mirror,policy);
    const canSwipe=!state.closure?.active && (policy.pages?.count??2)>1 && !reserved && !policy.locked && !policy.editing &&
      state.mode==='hover' && !state.pinching && (secondFeatures?.pinch??Infinity)>limits.exit &&
      features.pinch>limits.exit && (features.extended.filter(Boolean).length>=3 || palmPose(hand,frame.aspect??1)==='OPEN_PALM');
    const swipe=canSwipe?pageSwipeStep(state.pageSwipe,hand,frame.t,frame.aspect??1,settings.mirror,policy.pages):undefined;
    if(swipe)state.pageSwipe=swipe.state;
    else if(state.pageSwipe?.fired){
      const releaseSince=state.pageSwipe.releaseSince??frame.t;
      state.pageSwipe=frame.t-releaseSince>=160?undefined:{...state.pageSwipe,releaseSince};
    }else {
      const last=state.pageSwipe?.samples.at(-1);
      const uncertain=pose==='neutral' && !reserved && !policy.editing && !policy.locked &&
        state.mode==='hover' && features.gesture==='NONE' && features.pinch>limits.exit;
      if(!uncertain || !last || frame.t-last.t>140)state.pageSwipe=undefined;
    }
    if(swipe?.direction){
      events.push({type:'page',direction:swipe.direction});
      return {state,events,gesture:'OPEN_PALM',status:'Changing page',activeHand:hand.side,commandReady:false};
    }
    const held=holdStep(state.shortcut,pose,frame.t);
    // A momentary curled finger during pen lift is not a lock command.
    // Suppress ink while evaluating it without disarming an idle pen.
    if(policy.locked || policy.waitingForPalm || (pose!=='missing' && pose!=='neutral')){
      const keepArmed=state.armed && !state.pinching && state.mode==='hover' &&
        !held.state.latched && !policy.locked && !policy.waitingForPalm;
      end('board shortcut',true);reset();state.armed=keepArmed;
      // A single pinky misclassification should not erase the user's
      // open-hand measurement. Never carry contact through a shortcut.
      if(keepArmed && previous.closure && !reserved && !held.action){
        state.closure={...previous.closure,count:0,active:false};
      }
      state.features=features;state.tracking=tracking;state.shortcut=held.state;
      if(held.action==='lock')events.push({type:'toggle-lock'});
      else if(held.action)events.push({type:'page',direction:held.action==='next'?1:-1});
      const status=policy.waitingForPalm?'Open your drawing palm to start':pose==='lock'?'Hold pinky to toggle board lock':
        policy.locked?'Board locked':pose==='next'?'Hold thumb right for next page':'Hold thumb left for previous page';
      return {state,events,gesture:'NONE',status,activeHand:state.identity!.side,commandReady:false};
    }
    state.shortcut=held.state;
  }
  const ratio=features.pinch,margin=clamp(settings.region,.03,.32);
  const pointing=frame.indexPen && features.gesture==='POINT';
  const raw=pointing?hand.landmarks[8]:cursorAnchor(hand,ratio,settings.calibration,frame.mobile);
  const trackingContact=!!state.closure?.active && ratio<.68 && !!context.allowDot;
  state.contact=frame.pairedRoles && !second && !frame.indexPen && features.gesture!=='FIST' &&
    (trackingContact || (ratio<limits.exit && (state.pinching || ratio<limits.enter)))
    ?contactAnchor(hand,raw,frame.aspect??1,tracking.palm,frame.t,state.contact,settings.smoothness,trackingContact)
    :undefined;
  const anchor=state.contact??raw;
  const reach=frame.reach?reachBounds(frame.reach,frame.aspect??1,width/height):undefined;
  const normalize=(n:number)=>(n-margin)/(1-2*margin);
  const mapX=(n:number)=>{
    const left=reach&&settings.mirror?1-reach.left-reach.width:reach?.left??0;
    let x=normalize((n-left)/(reach?.width??1));
    if(frame.paper&&frame.reach&&reach){
      const rest=settings.mirror?1-frame.reach.x:frame.reach.x;
      const center=normalize((rest-left)/reach.width);
      const {left:a,right:b}=frame.paper;
      x=centerReach(x,center,a,b);
    }
    return frame.paper?paperAxis(x,frame.paper.left,frame.paper.right):x;
  };
  const mapY=(n:number)=>{
    let y=normalize((n-(reach?.top??0))/(reach?.height??1));
    if(frame.paper&&frame.reach&&reach){
      const center=normalize((frame.reach.y-reach.top)/reach.height);
      const {top:a,bottom:b}=frame.paper;
      y=centerReach(y,center,a,b);
    }
    return frame.paper?paperAxis(y,frame.paper.top,frame.paper.bottom):y;
  };
  const x=mapX(settings.mirror?1-anchor.x:anchor.x),y=mapY(anchor.y);
  let measuredClosure=frame.pairedRoles && context.allowDot && state.armed && !frame.indexPen &&
    !settings.calibration && !context.dialog && !context.paused && !second && !presentation && !state.pageSwipe?.fired?
    penClosure(state.closure,hand,features,frame.aspect??1,frame.t):undefined;
  if(state.heldThroughLoss && previousIdentity) {
    const wrist=hand.landmarks[0], tip=hand.landmarks[8];
    const moved=Math.hypot(wrist.x-previousIdentity.wrist.x,(wrist.y-previousIdentity.wrist.y)*(frame.aspect??1));
    const jumped=previous.tracking && Math.hypot(tip.x-previous.tracking.tips[0].x,tip.y*(frame.aspect??1)-previous.tracking.tips[0].y)>.11;
    const prior=previous.ring.at(-1);
    const brokenPath=frame.pairedRoles && prior &&
      Math.hypot((x-prior.x)*width,(y-prior.y)*height)>Math.min(width,height)*.105;
    if(brokenPath || frame.t-previousIdentity.t>lossGrace || moved>Math.min(.07,tracking.palm*1.15) || jumped || (frame.indexPen?!pointing:ratio>=limits.exit && !(state.closure?.active && measuredClosure?.active)) || features.gesture==='FIST') {
      end('hand returned in a different position or pose',true);
      state.resume=recover;state.ring=[];state.candidate=undefined;
      if(state.closure)state.closure={...state.closure,count:0,active:false};
      measuredClosure=state.closure;
      state.pinching=false;state.closeFrames=0;state.closeSince=undefined;state.releaseFrames=0;
      state.fx=state.fy=undefined;state.contact=undefined;
      state.armed=false;
      if(frame.indexPen)state.indexBlocked=true;
    }
    state.heldThroughLoss=false;
  }
  const wasPinching=state.pinching;
  Object.assign(state,observePinch(state,features,limits,frame.t,frame.mobile||frame.pairedRoles));
  // The release frame itself is neutral. Requiring an extra open frame
  // after a short loss can disarm the next deliberate pinch at low fps.
  if(frame.pairedRoles && wasPinching && !state.pinching && ratio>=limits.exit &&
     features.gesture!=='FIST' && !context.paused && !context.dialog)state.armed=true;
  // Candidate starts at the first observed sample crossing 0.6, before close confirmation.
  if(!wasPinching){if((frame.mobile||frame.pairedRoles) && ratio>=limits.exit && features.gesture!=='FIST')state.armed=true;if(ratio>=limits.lead){state.candidate=undefined;state.ring=[];state.armed=true;}else if(state.candidate===undefined)state.candidate=frame.t;}
  // Keep hand smoothing and stroke distances comparable across display sizes.
  const unit=Math.min(1.8,Math.max(.65,Math.min(width,height)/900));
  const oldX=state.fx?.value,oldY=state.fy?.value;
  if(frame.pairedRoles){
    const next=stabilizePointer(x*width/unit,y*height/unit,frame.t,state.fx,state.fy,settings.smoothness,tracking.palm,maxGap);
    state.fx=next.fx;state.fy=next.fy;
  }else{
    state.fx=filter(x*width/unit,frame.t,state.fx,settings.smoothness,maxGap);
    state.fy=filter(y*height/unit,frame.t,state.fy,settings.smoothness,maxGap);
  }
  // Limit cursor displacement on the confirmation frame, in CSS pixels.
  const onset=state.pinching&&!wasPinching;
  if(onset&&oldX!==undefined&&oldY!==undefined){const dx=state.fx.value-oldX,dy=state.fy.value-oldY,d=Math.hypot(dx,dy);if(d>8){state.fx={...state.fx,value:oldX+dx*8/d};state.fy={...state.fy,value:oldY+dy*8/d};}}
  const point:Sample={x:clamp(state.fx.value*unit/width),y:clamp(state.fy.value*unit/height),t:frame.t,ratio};
  const priorRing=[...state.ring];
  state.ring.push(point);state.ring=state.ring.filter(p=>frame.t-p.t<=350).slice(-12);
  const gesture=state.pinching?'PINCH':features.gesture==='PINCH'?'NONE':features.gesture;
  const outside=x<0||x>1||y<0||y>1;
  const cursor:Cursor={...point,inBounds:!outside,hand:state.identity!.side,gesture,eraser:gesture==='PEACE'};
  if(route)context={...context,...route(cursor)};
  // Paused means no writing or direct commands; cursor clicks can still resume tracking.
  const captured=previous.mode==='transform';
  // An active stroke can briefly leave the sheet for blank gutter space.
  // Do not emit ink there. Never carry a pressed pen through a control,
  // a dialog, a long excursion or a return at a distant point.
  if(frame.pairedRoles && frame.paper && state.mode==='ink' && (frame.indexPen?pointing:state.pinching || measuredClosure?.active) &&
      !context.paused && !context.dialog && !context.overUI && !second){
    const last=priorRing.at(-1);
    const near=last && Math.hypot((last.x-point.x)*width,(last.y-point.y)*height)<75*unit;
    if(state.edgeSince!==undefined && (!near || frame.t-state.edgeSince>240)){
      end('left writing area',true);state.armed=false;if(frame.indexPen)state.indexBlocked=true;
    }else if(context.allowInk===false || outside){
      if(near){
        state.edgeSince??=frame.t;
        state.ring=priorRing;
        return {state,events,cursor,gesture,status:'Move back onto the paper',activeHand:hand.side,commandReady:false};
      }
    }else state.edgeSince=undefined;
  }
  const blocked=context.paused||context.dialog||(!captured&&(context.overUI||outside||context.allowInk===false));
  if(blocked){end(context.overUI?'over UI':context.paused?'paused':'outside canvas',true);if(state.pinching || state.closeFrames>0 || state.closure?.active)state.armed=false;state.ring=[];state.candidate=undefined;}

  if(state.resume){
    const token=state.resume;
    const close=ratio<limits.enter && features.gesture!=='FIST' && tracking.palm>0 &&
      Math.abs(Math.log(tracking.palm/token.palm))<.30 && hand.side===token.side;
    const distance=Math.hypot((token.x-point.x)*width,(token.y-point.y)*height);
    if(blocked || !mayResume || state.armed || !close || distance>.22*Math.min(width,height)){
      state.resume=undefined;
    }else{
      const start=token.first??point;
      const travel=Math.hypot((point.x-start.x)*width,(point.y-start.y)*height);
      // Deliberate contact and fresh travel on paper start a separate
      // segment. Never connect across the gap or stamp a stationary dot.
      if(state.pinching && token.count>=1 && frame.t-start.t>=40 && travel>=4*unit && travel<90*unit){
        state.armed=true;state.candidate=start.t;state.resume=undefined;
        state.ring=state.ring.filter(p=>p.t>=start.t);
      }else state.resume={...token,first:start,count:token.count+1};
    }
  }

  state.closure=state.armed && !context.overUI?measuredClosure:undefined;
  if(blocked && state.closure)state.closure={...state.closure,count:0,active:false};
  const firstClosure=state.closure?.active?state.ring.find(p=>p.t>=state.closure!.since):undefined;
  const inferredContact=state.closure?.active===true && (state.mode==='ink' ||
    (!!firstClosure && Math.hypot((point.x-firstClosure.x)*width,(point.y-firstClosure.y)*height)>6*unit));
  if(inferredContact && !state.pinching && state.mode!=='ink')state.candidate=state.closure?.since;

  // Optional index pen uses an intentional one-finger hold on paper.
  // Pinches can still click controls and two-hand zoom remains available.
  // Dragging a pointing finger from a toolbar cannot start a line.
  if(frame.indexPen && !context.presentation){
    if(gesture==='OPEN_PALM' || gesture==='PEACE')state.indexBlocked=false;
    if(gesture==='POINT' && blocked)state.indexBlocked=true;
    if(!blocked && !state.indexBlocked && gesture==='POINT'){
      state.indexSince??=frame.t;
    }else state.indexSince=undefined;
  }else {state.indexSince=undefined;state.indexBlocked=false;}
  const penDown=frame.indexPen?
    state.indexSince!==undefined && frame.t-state.indexSince>=125:state.pinching||inferredContact;

  const zoomEnter=Math.min(limits.exit-.03,limits.enter+.12);
  const dualPinch=!blocked&&(captured||state.transformReady>0||state.armed)&&!!second&&(frame.pairedRoles||second.score>.7)&&features.gesture!=='FIST'&&secondFeatures?.gesture!=='FIST'&&features.pinch<(captured?limits.exit:zoomEnter)&&(secondFeatures?.pinch??Infinity)<(captured?limits.exit:zoomEnter);
  state.transformReady=dualPinch?state.transformReady+1:0;
  if(dualPinch&&state.transformReady<3){end('confirming two-hand intent',true);state.armed=false;return{state,events,cursor,gesture:'PINCH',status:'Hold both pinches — preparing zoom',activeHand:state.identity!.side,commandReady:false};}
  if(dualPinch&&state.transformReady>=3){
    end('two-hand transform');state.armed=false;
    const a=hand.landmarks[0],b=second!.landmarks[0],dist=Math.hypot(a.x-b.x,(a.y-b.y)*(frame.aspect??1)),mid={x:settings.mirror?1-(a.x+b.x)/2:(a.x+b.x)/2,y:(a.y+b.y)/2};
    const screenMid={x:mapX(mid.x),y:mapY(mid.y)};
    const transformed=transformStep(dist,screenMid,frame.t,state.transform);
    if(state.transform)events.push({type:'transform',scale:transformed.scale,factor:transformed.state.scale,dx:transformed.dx,dy:transformed.dy,anchor:{x:clamp(screenMid.x),y:clamp(screenMid.y)}});
    else events.push({type:'transform-start'});
    state.transform=transformed.state;state.mode='transform';state.command.ready=0;
    return{state,events,cursor,gesture:'PINCH',status:'Two hands — zoom & pan',activeHand:state.identity!.side,commandReady:false};
  }
  if(state.mode==='transform'){state.mode='hover';state.transform=undefined;state.armed=false;}
  if(!dualPinch)state.transform=undefined;
  const slideHand=context.presentation?hand:second;
  const command=commandStep(slideHand,frame.t,state.command,state.mode==='ink'||state.mode==='erase'||state.pinching||!!context.paused||!!context.dialog||!!context.overUI||(!context.presentation&&gesture==='PEACE'),settings.mirror,context.presentation?features:secondFeatures,settings.guardCommands!==false,frame.mobile,frame.pairedRoles,!(frame.pairedRoles&&policy));
  state.command=command.state;
  const commands=command.events.filter(e=>!context.presentation||e.type==='page');
  if(commands.length){
    events.push(...commands);state.ring=[];state.candidate=undefined;state.armed=false;
    return {state,events,gesture,status:commands[0].type==='page'?'Changing page':'Board command',activeHand:state.identity!.side,commandReady:false};
  }

  state.eraseFrames=gesture==='PEACE'?state.eraseFrames+1:0;
  state.eraseSince=gesture==='PEACE'&&!blocked?(state.eraseSince??frame.t):undefined;
  if(!blocked&&!context.presentation){
    const approach=previous.ring.at(-2),contact=previous.ring.at(-1);
    if(!frame.indexPen && context.allowDot && previous.armed && state.armed && previous.closeFrames===1 && !wasPinching && ratio>=limits.exit && !second && state.mode==='hover' &&
      contact && approach && approach.ratio>=limits.enter && approach.ratio<limits.lead && contact.ratio<limits.enter*.72 &&
      frame.t-approach.t<=300 && Math.hypot((contact.x-approach.x)*width,(contact.y-approach.y)*height)<8*unit &&
      Math.hypot((point.x-contact.x)*width,(point.y-contact.y)*height)<10*unit){
      events.push({type:'begin',point:contact,points:[contact],erase:false},{type:'end',reason:'short pinch dot'});
    }
    if(state.mode==='ink'&&!penDown){state.ring=priorRing;end(frame.indexPen?'index lifted':'pinch released',true);state.ring=[point];state.candidate=undefined;}
    if(state.mode==='erase'&&gesture!=='PEACE')end('eraser released');
    if(penDown&&state.armed){
      if(state.mode==='erase')end('switch to ink');
      if(state.mode!=='ink'){
        // Limit lead-in ink to the recent approach near confirmed contact.
        const earliest=frame.indexPen?frame.t:Math.max(state.candidate??frame.t,frame.t-180);
        let first=state.ring.length-1;
        while(first>0){
          const prior=state.ring[first-1];
          if(prior.t<earliest || Math.hypot((point.x-prior.x)*width,(point.y-prior.y)*height)>45*unit)break;
          first--;
        }
        const points=state.ring.slice(first);
        events.push({type:'begin',point:points[0]??point,points:points.length?points:[point],erase:false});state.mode='ink';
      }else if(!state.releaseFrames)events.push({type:'point',point,erase:false});
    }else if(gesture==='PEACE'&&state.armed&&state.eraseFrames>=2&&state.eraseSince!==undefined&&frame.t-state.eraseSince>=100){
      if(state.mode==='ink')end('switch to eraser',true);
      if(state.mode!=='erase'){events.push({type:'begin',point,points:[point],erase:true});state.mode='erase';}
      else events.push({type:'point',point,erase:true});
    }
  }else if(context.presentation)end('presentation pointer',true);
  const status=context.paused?'Paused — use Resume':context.overUI?(gesture==='POINT'?'Point steadily or pinch to select':'Over controls — point or pinch to select'):context.allowInk===false?'Outside paper — move onto the canvas':outside?'Move inside the writing area':state.mode==='ink'?(frame.indexPen?'Writing — open palm to lift':'Pinching — writing'):state.mode==='erase'?'Peace — erasing':context.presentation?'Point — laser':frame.indexPen?(state.indexBlocked?'Open palm to resume':'Point with one finger to write'):state.resume?'Confirm pinch on paper':!state.armed?'Open thumb and index to resume':'Not pinching — move to draw or choose a control';
  const reported=inferredContact && state.mode==='ink'?'PINCH':gesture;
  return{state,events,cursor:{...cursor,gesture:reported},gesture:reported,status,activeHand:state.identity!.side,commandReady:state.command.ready>=3&&(settings.guardCommands===false||state.command.armed===true)};
}
