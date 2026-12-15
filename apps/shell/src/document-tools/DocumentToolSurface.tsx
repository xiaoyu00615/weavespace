import {useLayoutEffect,useRef,useState,useId,type KeyboardEvent,type PointerEvent,type MouseEvent} from 'react';
import type {DocumentToolPresentation,ToolItem} from '../../../../packages/document-tools/presentation.ts';
import './document-tools.css';
import {DocumentToolIcon} from './DocumentToolIcon';
import {DocumentHelpPanel} from './DocumentHelpPanel';
import {createCompositionPointerGuard} from './composition-pointer-guard.ts';
import type {useDocumentToolExecution} from './useDocumentToolExecution';

interface Props{
 readonly model:DocumentToolPresentation;
 readonly canInvoke?:(item:ToolItem)=>boolean;
 readonly invoke?:(item:ToolItem)=>void;
 readonly beginHelp?:ReturnType<typeof useDocumentToolExecution>['beginHelp'];
 readonly compositionBlocked?:()=>boolean;
}

/** One stable extension-owned toolbar row. Commands live in menu popovers;
 * Help is always present, including help-only and unknown file extensions. */
export function DocumentToolSurface({model,canInvoke,invoke,beginHelp,compositionBlocked}:Props){
 const root=useRef<HTMLElement>(null);
 const compositionPointer=useRef(createCompositionPointerGuard());
 const focusEdge=useRef<'first'|'last'>('first');
 const surfaceId=useId().replace(/:/g,'');
 const [open,setOpen]=useState<string|null>(null);
 const [popoverLeft,setPopoverLeft]=useState(8);
 const [helpSession,setHelpSession]=useState<ReturnType<NonNullable<Props['beginHelp']>>|null>(null);
 const buttonTarget=(target:EventTarget|null)=>target instanceof Element?target.closest('button'):null;
 const menuItems=(key:string)=>{
  const panel=Array.from(root.current?.querySelectorAll<HTMLElement>('[data-menu-panel]')??[]).find(n=>n.dataset.menuPanel===key);
  return Array.from(panel?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]);
 };
 const positionPopover=(trigger:HTMLButtonElement)=>{
  const bounds=root.current?.getBoundingClientRect();
  if(!bounds)return;
  const triggerBounds=trigger.getBoundingClientRect();
  const maxLeft=Math.max(8,bounds.width-368);
  setPopoverLeft(Math.max(8,Math.min(triggerBounds.left-bounds.left,maxLeft)));
 };
 const pointerDown=(e:PointerEvent<HTMLElement>)=>{
  const button=buttonTarget(e.target);
  if(button&&compositionPointer.current.pointerDown(button,compositionBlocked?.()===true)){e.preventDefault();e.stopPropagation();}
 };
 const captureClick=(e:MouseEvent<HTMLElement>)=>{
  const button=buttonTarget(e.target);
  if(button&&compositionPointer.current.click(button,compositionBlocked?.()===true)){e.preventDefault();e.stopPropagation();}
 };
 useLayoutEffect(()=>{
  if(!open||open==='@help')return;
  const items=menuItems(open);
  const target=focusEdge.current==='last'?items[items.length-1]:items[0];
  target?.focus({preventScroll:true});
 },[open]);
 // Keep the existing selection ticket's subscriptions bounded to this keyed surface.
 useLayoutEffect(()=>()=>helpSession?.dispose(),[helpSession]);
 useLayoutEffect(()=>{
  if(open!=='@help'&&helpSession){helpSession.dispose();setHelpSession(null);}
 },[open,helpSession]);
 useLayoutEffect(()=>{
  if(!open)return;
  const outside=(e:Event)=>{
   if(e.target instanceof Node&&!root.current?.contains(e.target)){
    setOpen(null);
    helpSession?.dispose();
    setHelpSession(null);
   }
  };
  document.addEventListener('pointerdown',outside);
  document.addEventListener('focusin',outside);
  return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside);};
 },[open,helpSession]);
 useLayoutEffect(()=>{
  if(!open||open==='@help')return;
  const reposition=()=>{
   const trigger=Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-doc-menu]')??[]).find(b=>b.dataset.docMenu===open);
   if(trigger)positionPopover(trigger);
  };
  window.addEventListener('resize',reposition);
  return ()=>window.removeEventListener('resize',reposition);
 },[open]);
 const help=model.help??[];
 // Help without an owner-local edit action is reference material, not a command surface.
 const referenceOnly=help.length>0&&!help.some(item=>item.action);
 const toggle=(key:string,trigger?:HTMLButtonElement,edge:'first'|'last'='first')=>{
  if(key==='@help'&&open!==key)setHelpSession(beginHelp?.()??null);
  else if(helpSession){helpSession.dispose();setHelpSession(null);}
  if(open===key){setOpen(null);return;}
  if(key!=='@help'&&trigger)positionPopover(trigger);
  focusEdge.current=edge;
  setOpen(key);
 };
 const closeMenu=()=>{
  const trigger=Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-doc-menu]')??[]).find(b=>b.dataset.docMenu===open);
  setOpen(null);
  trigger?.focus({preventScroll:true});
 };
 const keyDown=(event:KeyboardEvent<HTMLElement>)=>{
  compositionPointer.current.clear();
  if(event.key==='Escape'&&open&&open!=='@help'){event.preventDefault();closeMenu();return;}
  const trigger=event.target instanceof HTMLButtonElement?event.target.dataset.docMenu:undefined;
  if(trigger&&trigger!=='@help'&&(event.key==='ArrowDown'||event.key==='ArrowUp')){
   event.preventDefault();
   focusEdge.current=event.key==='ArrowUp'?'last':'first';
   if(open===trigger){
    const items=menuItems(trigger);
    const target=focusEdge.current==='last'?items[items.length-1]:items[0];
    target?.focus({preventScroll:true});
   }else toggle(trigger,event.target as HTMLButtonElement,focusEdge.current);
   return;
  }
  if(!open||open==='@help')return;
  const items=menuItems(open),index=items.indexOf(event.target as HTMLButtonElement);
  if(index<0)return;
  let next:number|null=null;
  if(event.key==='ArrowDown')next=(index+1)%items.length;
  else if(event.key==='ArrowUp')next=(index-1+items.length)%items.length;
  else if(event.key==='Home')next=0;
  else if(event.key==='End')next=items.length-1;
  if(next!==null){event.preventDefault();items[next]?.focus({preventScroll:true});}
 };
 const button=(item:ToolItem)=>{
  const enabled=item.eligible&&!!invoke&&canInvoke?.(item)===true;
  return <button key={item.key} type="button" role="menuitem" tabIndex={-1} className="ws-doc-tools__item"
   disabled={!enabled} aria-label={item.command.label}
   title={item.command.label+(item.command.shortcut?' · '+item.command.shortcut:'')+(enabled?'':' · 暂不可用')}
   onClick={()=>{if(enabled&&canInvoke?.(item)){closeMenu();invoke?.(item);}}}>
   <span className="ws-doc-tools__item-label"><DocumentToolIcon name={item.command.icon}/><span>{item.command.label}</span></span>
   {item.command.shortcut&&<small className="ws-doc-tools__shortcut">{item.command.shortcut}</small>}
  </button>;
 };
 const activeMenu=model.menus.find(m=>m.key===open);
 const activeIndex=activeMenu?model.menus.indexOf(activeMenu):-1;
 const panelId=surfaceId+'-active-menu';
 return <section className="ws-doc-tools" ref={root} aria-label="文档工具"
  onKeyDown={keyDown} onPointerDownCapture={pointerDown} onClickCapture={captureClick}
  onPointerCancel={()=>compositionPointer.current.clear()}>
  <div className="ws-doc-tools__menus" role="toolbar" aria-label="文档工具栏">
   <div className="ws-doc-tools__menu-list" role="group" aria-label="格式与插入菜单">
    {model.menus.map((m,i)=><div key={m.key} className="ws-doc-tools__menu">
     <button type="button" id={surfaceId+'-trigger-'+i} className="ws-doc-tools__menu-trigger" data-doc-menu={m.key}
      aria-haspopup="menu" aria-expanded={open===m.key} aria-controls={open===m.key?panelId:undefined}
      onClick={event=>toggle(m.key,event.currentTarget)}>
      <span>{m.label}</span>
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
     </button>
    </div>)}
   </div>
   <button type="button" className="ws-doc-tools__help" data-doc-menu="@help"
    aria-haspopup="dialog" aria-expanded={open==='@help'} onClick={()=>toggle('@help')}>
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
     <path d="M3 2.5h7.5L13 5v8.5H3zM10.5 2.5V5H13M5 7h6M5 9.5h6M5 12h4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
    <span>帮助</span>
   </button>
  </div>
  {activeMenu&&<div id={panelId} data-menu-panel={activeMenu.key} className="ws-doc-tools__popover"
   style={{left:popoverLeft}} role="menu" aria-label={activeMenu.label}
   aria-labelledby={surfaceId+'-trigger-'+activeIndex}>
   {activeMenu.groups.map((items,groupIndex)=><div key={groupIndex} className="ws-doc-tools__menu-group"
    role="group" aria-label={activeMenu.label+' '+(groupIndex+1)}>
    {items.map(button)}
   </div>)}
  </div>}
  {open==='@help'&&!!help.length&&<DocumentHelpPanel items={help} onClose={closeMenu}
   referenceOnly={referenceOnly}
   canApply={helpSession?.canApply} apply={item=>{
    const applied=helpSession?.apply(item)===true;
    setOpen(null);
    if(!applied){helpSession?.dispose();setHelpSession(null);}
   }}/>}
 </section>;
}
