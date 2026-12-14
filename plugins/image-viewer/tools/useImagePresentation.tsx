import {useLayoutEffect,useRef,useState,type KeyboardEvent,type PointerEvent} from 'react';
import type {ImageZoom} from './model.ts';
import {CENTER_PAN,panFromScroll,scrollFromPan,validZoom,type ImagePan,type ImagePresentationEvent} from './presentation-model.ts';
import {presentationLinkOf} from './presentation-link.ts';

export function useImagePresentation(scope:object|undefined,identity:unknown,ready:boolean){
 const [zoom,setZoom]=useState<ImageZoom>(null),[linked,setLinked]=useState(false);
 const viewport=useRef<HTMLDivElement>(null),member=useRef<object>({}),pan=useRef<ImagePan>(CENTER_PAN);
 const drag=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
 const link=scope?presentationLinkOf(scope):null;
 const applyPan=()=>{
  const el=viewport.current;if(el&&el.clientWidth&&el.clientHeight){const p=scrollFromPan(el,pan.current);el.scrollLeft=p.left;el.scrollTop=p.top;}
 };
 const remember=()=>{if(viewport.current)pan.current=panFromScroll(viewport.current,pan.current);};
 const publish=(event:ImagePresentationEvent)=>{if(linked&&ready)link?.publish(member.current,event);};
 useLayoutEffect(()=>{setZoom(null);setLinked(false);pan.current=CENTER_PAN;drag.current=null;},[identity,scope]);
 useLayoutEffect(()=>{
  if(!linked||!link||!ready)return;
  return link.join(member.current,event=>{
   if(event.kind==='zoom'){setZoom(event.zoom);}
   else{pan.current=event.pan;applyPan();}
  });
 },[linked,link,ready]);
 useLayoutEffect(()=>{if(ready)applyPan();},[zoom,ready]);
 useLayoutEffect(()=>{
  const el=viewport.current;if(!el||!ready)return;
  const observer=new ResizeObserver(()=>applyPan());observer.observe(el);return()=>observer.disconnect();
 },[ready]);
 function changeZoom(next:ImageZoom){
  if(!validZoom(next))return;remember();setZoom(next);publish({kind:'zoom',zoom:next});
 }
 function moveTo(el:HTMLDivElement,left:number,top:number){
  el.scrollLeft=left;el.scrollTop=top;pan.current=panFromScroll(el,pan.current);publish({kind:'pan',pan:pan.current});
 }
 function pointerDown(e:PointerEvent<HTMLDivElement>){
  const el=e.currentTarget;
  if(!ready||e.button!==0||drag.current||!(e.target as Element).closest('img')||
    (el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight))return;
  e.preventDefault();el.focus({preventScroll:true});el.setPointerCapture(e.pointerId);
  drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,left:el.scrollLeft,top:el.scrollTop};
 }
 function pointerMove(e:PointerEvent<HTMLDivElement>){
  const d=drag.current;if(!d||d.id!==e.pointerId)return;
  moveTo(e.currentTarget,d.left+d.x-e.clientX,d.top+d.y-e.clientY);
 }
 function pointerEnd(e:PointerEvent<HTMLDivElement>){if(drag.current?.id===e.pointerId)drag.current=null;}
 function keyDown(e:KeyboardEvent<HTMLDivElement>){
  if(!ready||e.target!==e.currentTarget||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return;
  const directions:Record<string,[number,number]>={ArrowLeft:[-40,0],ArrowRight:[40,0],ArrowUp:[0,-40],ArrowDown:[0,40]};
  const delta=directions[e.key];if(!delta)return;
  if(e.currentTarget.scrollWidth<=e.currentTarget.clientWidth&&e.currentTarget.scrollHeight<=e.currentTarget.clientHeight)return;
  e.preventDefault();e.stopPropagation();const el=e.currentTarget;moveTo(el,el.scrollLeft+delta[0],el.scrollTop+delta[1]);
 }
 return {zoom,changeZoom,linked:!!link&&linked,toggleLink:()=>{if(link&&ready)setLinked(v=>!v);},
  viewport,pointerDown,pointerMove,pointerEnd,keyDown};
}
