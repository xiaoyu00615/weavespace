import {useLayoutEffect,useRef,useState,type KeyboardEvent,type PointerEvent,type MouseEvent} from 'react';
import {partitionDocumentToolbar,type DocumentToolPresentation,type ToolItem,type ToolGroup} from '../../../../packages/document-tools/presentation.ts';
import './document-tools.css';
import {DocumentToolIcon} from './DocumentToolIcon';
import {DocumentHelpPanel} from './DocumentHelpPanel';
import {createCompositionPointerGuard} from './composition-pointer-guard.ts';
import type {useDocumentToolExecution} from './useDocumentToolExecution';

interface Props{
 readonly model:DocumentToolPresentation;
 // The trusted Shell must supply both an execution port and a fresh
 // capability predicate. Descriptors alone never enable an action.
 readonly canInvoke?:(item:ToolItem)=>boolean;
 readonly invoke?:(item:ToolItem)=>void;
 readonly beginHelp?:ReturnType<typeof useDocumentToolExecution>['beginHelp'];
 readonly compositionBlocked?:()=>boolean;
}
export function DocumentToolSurface({model,canInvoke,invoke,beginHelp,compositionBlocked}:Props){
 const bar=useRef<HTMLDivElement>(null),root=useRef<HTMLElement>(null);
 const compositionPointer=useRef(createCompositionPointerGuard());
 const buttonTarget=(target:EventTarget|null)=>target instanceof Element?target.closest('button'):null;
 const pointerDown=(e:PointerEvent<HTMLElement>)=>{
  const button=buttonTarget(e.target);
  if(button&&compositionPointer.current.pointerDown(button,compositionBlocked?.()===true)){e.preventDefault();e.stopPropagation();}
 };
 const captureClick=(e:MouseEvent<HTMLElement>)=>{
  const button=buttonTarget(e.target);
  if(button&&compositionPointer.current.click(button,compositionBlocked?.()===true)){e.preventDefault();e.stopPropagation();}
 };
 const [width,setWidth]=useState(0),[open,setOpen]=useState<string|null>(null),[collapsed,setCollapsed]=useState(false);
 const [helpSession,setHelpSession]=useState<ReturnType<NonNullable<Props['beginHelp']>>|null>(null);
 useLayoutEffect(()=>()=>helpSession?.dispose(),[helpSession]);
 useLayoutEffect(()=>{if(open!=='@help'&&helpSession){helpSession.dispose();setHelpSession(null);}},[open,helpSession]);
 useLayoutEffect(()=>{
  const node=bar.current;if(!node)return;
  const measure=()=>setWidth(node.clientWidth);
  measure();const observer=new ResizeObserver(measure);observer.observe(node);
  return ()=>observer.disconnect();
 },[collapsed]);
 useLayoutEffect(()=>{
  if(!open)return;
  const outside=(e:Event)=>{if(e.target instanceof Node&&!root.current?.contains(e.target))setOpen(null);};
  document.addEventListener('pointerdown',outside);
  document.addEventListener('focusin',outside);
  return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside);};
 },[open]);
 const help=model.help??[];
 useLayoutEffect(()=>{if(open==='@help'&&!help.length)setOpen(null);},[open,help.length]);
 const partition=partitionDocumentToolbar(model.top,width);
 const toggle=(key:string)=>{
  if(key==='@help'&&open!==key)setHelpSession(beginHelp?.()??null);
  else if(helpSession)helpSession.dispose();
  setOpen(v=>v===key?null:key);
 };
 const closeMenu=()=>{
  const trigger=Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-doc-menu]')??[]).find(b=>b.dataset.docMenu===open);
  setOpen(null);trigger?.focus();
 };
 const escape=(event:KeyboardEvent<HTMLElement>)=>{
  compositionPointer.current.clear();
  if(event.key!=='Escape'||!open)return;
  event.preventDefault();closeMenu();
 };
 const button=(item:ToolItem,slot=false)=>{
  const enabled=item.eligible&&!!invoke&&canInvoke?.(item)===true;
  return <button key={item.key} type="button" className={slot?'ws-doc-tools__slot':'ws-doc-tools__item'}
   disabled={!enabled} aria-label={item.command.label} title={item.command.label+(item.command.shortcut?' · '+item.command.shortcut:'')+(enabled?'':' · 暂不可用')}
   onClick={()=>{if(enabled&&canInvoke?.(item)){setOpen(null);invoke?.(item);}}}>
    {slot&&<DocumentToolIcon name={item.command.icon}/>}<span>{item.command.label}</span>{!slot&&item.command.shortcut&&<small>{item.command.shortcut}</small>}
  </button>;
 };
 const group=(g:ToolGroup)=> <div key={g.key} className="ws-doc-tools__group" role="group" aria-label={g.label}>{g.items.map(i=>button(i,true))}</div>;
 const menu=model.menus.find(m=>m.key===open);
 return <section className="ws-doc-tools" ref={root} aria-label="文档工具" onKeyDown={escape} onPointerDownCapture={pointerDown} onClickCapture={captureClick} onPointerCancel={()=>compositionPointer.current.clear()}>
  <div className="ws-doc-tools__menus" role="group" aria-label="文档菜单">
   {model.menus.map(m=><button type="button" key={m.key} data-doc-menu={m.key} aria-expanded={open===m.key} onClick={()=>toggle(m.key)}>{m.label}</button>)}
   {!!help.length&&<button type="button" data-doc-menu="@help" aria-expanded={open==='@help'} onClick={()=>toggle('@help')}>帮助</button>}
   {!!model.top.length&&<button type="button" className="ws-doc-tools__collapse" aria-expanded={!collapsed} onClick={()=>{setCollapsed(v=>!v);setOpen(null);}}>{collapsed?'展开工具栏':'收起工具栏'}</button>}
  </div>
  {menu&&<div className="ws-doc-tools__panel" role="group" aria-label={menu.label}>
    {menu.groups.map((items,i)=><div key={i} className="ws-doc-tools__menu-group">{items.map(item=>button(item))}</div>)}
  </div>}
  {open==='@help'&&!!help.length&&<DocumentHelpPanel items={help} onClose={closeMenu} canApply={helpSession?.canApply} apply={item=>{if(helpSession?.apply(item))setOpen(null);}}/>}
  {!collapsed&&!!model.top.length&&<>
   <div className="ws-doc-tools__bar" ref={bar} data-measured-width={width} role="group" aria-label="文档工具栏">
    {partition.visible.map(group)}
    {!!partition.overflow.length&&<button type="button" className="ws-doc-tools__more" data-doc-menu="@overflow" aria-expanded={open==='@overflow'} onClick={()=>toggle('@overflow')}>更多工具</button>}
   </div>
   {open==='@overflow'&&!!partition.overflow.length&&<div className="ws-doc-tools__panel ws-doc-tools__overflow" role="group" aria-label="更多工具">
    {partition.overflow.map(g=><div key={g.key} className="ws-doc-tools__menu-group" role="group" aria-label={g.label}><small>{g.label}</small>{g.items.map(i=>button(i))}</div>)}
   </div>}
  </>}
 </section>;
}
