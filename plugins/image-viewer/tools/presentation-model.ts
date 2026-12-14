import type {ImageZoom} from './model.ts';
export interface ImagePan{readonly x:number;readonly y:number}
export interface ScrollMetrics{scrollLeft:number;scrollTop:number;scrollWidth:number;scrollHeight:number;clientWidth:number;clientHeight:number}
export const CENTER_PAN:ImagePan=Object.freeze({x:.5,y:.5});
const clamp=(n:number)=>Math.max(0,Math.min(1,n));
export function validPan(p:ImagePan):boolean{return Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1;}
export function validZoom(z:ImageZoom):boolean{return z===null||Number.isFinite(z)&&z>=.125&&z<=8;}
export function panFromScroll(m:ScrollMetrics,previous:ImagePan=CENTER_PAN):ImagePan{
 const x=Math.max(0,m.scrollWidth-m.clientWidth),y=Math.max(0,m.scrollHeight-m.clientHeight);
 return {x:x&&m.clientWidth>0?clamp(m.scrollLeft/x):previous.x,y:y&&m.clientHeight>0?clamp(m.scrollTop/y):previous.y};
}
export function scrollFromPan(m:ScrollMetrics,p:ImagePan){
 return {left:Math.round(Math.max(0,m.scrollWidth-m.clientWidth)*clamp(p.x)),top:Math.round(Math.max(0,m.scrollHeight-m.clientHeight)*clamp(p.y))};
}
export type ImagePresentationEvent={kind:'zoom';zoom:ImageZoom}|{kind:'pan';pan:ImagePan};
export function validPresentationEvent(e:ImagePresentationEvent):boolean{return e.kind==='zoom'?validZoom(e.zoom):e.kind==='pan'&&validPan(e.pan);}
