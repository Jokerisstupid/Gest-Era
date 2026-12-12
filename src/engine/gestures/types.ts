import type { PinchState } from './pinch';
import type { Point } from '../../types';
import type { Landmark, Gesture } from '../gesture';
import type { PinchCalibration } from './calibration';
import type { TransformSession } from './transform';
import type { TrackingSample } from './tracking-quality';
export type { Landmark, Gesture };
export interface Hand { sourceWidth?:number; landmarks: Landmark[]; worldLandmarks?: Landmark[]; side: string; score: number; }
export interface Frame { indexPen?:boolean; reach?:import('./reach').HandReach; paper?:import('./reach').PaperArea; t: number; hands: Hand[]; inputMirrored?: boolean; aspect?: number; fps?:number; mobile?:boolean; pairedRoles?:boolean; viewport?: { width:number; height:number }; }
export type Smoothness = 'precise' | 'balanced' | 'fast';
export interface GestureSettings { dominantHand: 'Left'|'Right'; swapHands: boolean; mirror: boolean; region: number; smoothness: Smoothness; calibration?:PinchCalibration;guardCommands?:boolean; }
export const defaultGestureSettings: GestureSettings = {dominantHand:'Right',swapHands:false,mirror:true,region:.07,smoothness:'balanced',guardCommands:true};
export interface Features { pinch: number; palm: number; extended: boolean[]; thumb: boolean; gesture: Gesture; }
export interface FilterState { value: number; raw: number; derivative: number; t: number; }
export interface Sample extends Point { ratio: number; }
export interface Identity { wrist: Landmark; velocity: Landmark; t: number; side: string;otherWrist?:Landmark; }
export interface CommandState { ready: number; wrist?: Landmark; lastT: number; fistSince?: number; fired: boolean; cooldown: number; swipe: {x:number;y:number;t:number}[];openSince?:number;armed?:boolean;actionSince?:number;action?:string; }
export interface EngineState extends PinchState {
  pageSwipe?:import('./shortcut-hold').PageSwipe;
  shortcut?:import('./shortcut-hold').ShortcutHold; presentation?:boolean;
  t: number; identity?: Identity; identityConfig?: string; features?: Features; commandFeatures?: Features;
  contact?:import('./precision').ContactAnchor;
  edgeSince?:number;
  closure?:import('./pinch').Closure;
  // Only an interrupted ink stroke can create this short-lived permit.
  resume?:{t:number;x:number;y:number;palm:number;side:string;first?:Sample;count:number};
  indexSince?:number;
  indexBlocked?:boolean;
  fx?: FilterState; fy?: FilterState; heldThroughLoss?:boolean;
  mode: 'hover'|'ink'|'erase'|'transform'; ring: Sample[]; candidate?: number;
  eraseFrames: number; eraseSince?:number;armed: boolean;tracking?:TrackingSample;
  command: CommandState; transform?: TransformSession; transformReady: number;
}
export interface Cursor {inBounds:boolean;x:number;y:number;t:number;ratio:number;hand:string;gesture:Gesture;eraser:boolean;}
export type EngineEvent =
  | {type:'begin';point:Point;points:Point[];erase:boolean}
  | {type:'point';point:Point;erase:boolean}
  | {type:'end';reason:string;trimAfter?:number}
  | {type:'toggle-lock'}
  | {type:'undo'}
  | {type:'redo'}
  | {type:'page';direction:-1|1}
  | {type:'transform-start'}
  | {type:'transform';scale:number;factor:number;dx:number;dy:number;anchor:{x:number;y:number}};
export interface Context {shortcuts?:import('./shortcut-hold').ShortcutContext; dialog?:boolean;paused?:boolean;overUI?:boolean;presentation?:boolean;allowInk?:boolean;allowDot?:boolean;}
export interface EngineOutput {state:EngineState;events:EngineEvent[];cursor?:Cursor;gesture:Gesture;status:string;activeHand:string;commandReady:boolean;}
export function initialEngineState():EngineState{return{t:-Infinity,pinching:false,closeFrames:0,mode:'hover',ring:[],eraseFrames:0,armed:true,command:{ready:0,lastT:0,fired:false,cooldown:0,swipe:[]},transformReady:0};}
