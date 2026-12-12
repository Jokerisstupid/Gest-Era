// node --import ./scripts/register-ts.mjs scripts/benchmark-presenter.mjs frames.json [scenario.json]
// Inputs are local. Only aggregate counts and page directions go to stdout.
import { readFileSync } from 'node:fs';
import { PresenterHands,palmOf } from '../src/engine/gestures/presenter.ts';
import { initialEngineState,defaultGestureSettings } from '../src/engine/gestures/types.ts';
import { step } from '../src/engine/gestures/engine.ts';

const read=path=>JSON.parse(readFileSync(path,'utf8'));
const data=read(process.argv[2]);
const frames=data.frames??data;
const scenario=process.argv[3]?read(process.argv[3]):{};
const settings={...defaultGestureSettings,...data.metadata?.settings,...scenario.settings};
if(!Array.isArray(frames)||!frames.length)throw Error('Expected an array of camera observations');

function replay(reselect){
  const totals={frames:0,detected:0,matched:0,selections:0,lost:0,inkStarts:0,inkPoints:0,
    eraseStarts:0,unobservedInk:0,otherCommands:0,turns:[]};
  const timings=[];
  for(const segment of scenario.segments??[{}]){
    const pages={index:0,count:1,...segment.pages};
    let state=initialEngineState(),reach,selected=false,previous=-Infinity;
    const owner=new PresenterHands();
    for(const frame of frames){
      const {t,hands,aspect=1}=frame;
      if(t<(segment.start??-Infinity)||t>=(segment.end??Infinity))continue;
      if(!Number.isFinite(t)||t<=previous)throw Error('Expected increasing millisecond timestamps within each segment');
      previous=t;
      totals.frames++;
      if(Number.isFinite(frame.ms))timings.push(frame.ms);
      if(hands.length)totals.detected++;
      // Simulate manual selection. The strict run never reselects after a loss.
      if(!owner.paired && (!selected||reselect) && hands.length===1 && owner.pair('draw',hands[0],aspect,t)){
        const p=hands[0].landmarks;
        reach={x:p[5].x+.7*(p[5].x-p[0].x),y:p[5].y+.7*(p[5].y-p[0].y),size:palmOf(hands[0],aspect,t).size};
        state=initialEngineState();state.armed=false;selected=true;totals.selections++;
      }
      const paired=owner.paired;
      const {draw}=owner.follow(hands,aspect,t);
      if(draw)totals.matched++;
      if(paired&&!owner.paired)totals.lost++;
      const paper=scenario.paper??frame.paper;
      const result=step({...frame,pairedRoles:true,paper,reach:frame.reach??reach,
        viewport:scenario.viewport??frame.viewport,hands:draw?[draw]:[]},state,settings,
        {allowDot:true,shortcuts:{locked:false,waitingForPalm:false,thumbPages:true,editing:false,pages}},
        ({x,y})=>({allowInk:!paper||x>=paper.left&&x<=paper.right&&y>=paper.top&&y<=paper.bottom}));
      state=result.state;
      for(const event of result.events){
        if(event.type==='begin')totals[event.erase?'eraseStarts':'inkStarts']++;
        else if(event.type==='point'){if(!event.erase)totals.inkPoints++;}
        else if(event.type==='page'){pages.index+=event.direction;totals.turns.push(event.direction);}
        else if(event.type!=='end')totals.otherCommands++;
        if(!draw&&(event.type==='begin'||event.type==='point'))totals.unobservedInk++;
      }
    }
  }
  timings.sort((a,b)=>a-b);
  return {...totals,medianMs:timings[timings.length>>1],p95Ms:timings[Math.floor(timings.length*.95)]};
}
console.log(JSON.stringify({singleSelection:replay(false),withReselection:replay(true)}));
