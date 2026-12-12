import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useCapabilities, useSidePanels } from '../../capabilities/CapabilityContext';
import { resolveSidePanelKey } from '../../capabilities/side-panels';
import { useWorkspace } from '../../state/WorkspaceContext';
import { listPanes } from '../../state/layout-tree';
import { SidePanelContent } from './SidePanelContent';
import './side-dock.css';

/** The host owns layout and selection; the active plugin owns its internal view. */
interface SelectionBinding {requested:string|null;select(key:string|null,explicit:boolean):boolean;}
export function SideDock({projectVisible,dockId,selection}: {projectVisible:boolean;dockId:string;selection?:SelectionBinding}) {
  const {state,dispatch,getState}=useWorkspace();
  const {ready}=useCapabilities();
  const panels=useSidePanels();
  const [localRequested,setLocalRequested]=useState<string|null>(null);
  const requested=selection?selection.requested:localRequested;
  const selected=resolveSidePanelKey(panels,requested);
  const expanded=!state.auxCollapsed;
  const id=useId();
  const buttons=useRef(new Map<string,HTMLButtonElement>());
  const toggle=useRef<HTMLButtonElement>(null);
  const focusedOwner=useRef<string|null>(null);
  const dockRef=useRef<HTMLElement>(null);
  // A missing/disabled provider is a render-only fallback. Preserve the preferred
  // owner until an explicit selection, even if resize/collapse persists meanwhile.
  // Re-enabling that owner therefore restores its panel without inventing a plugin.
  // Only recover focus lost from this surface, never take it from the editor or another page.
  useLayoutEffect(()=>{
    const owner=focusedOwner.current;
    if(!projectVisible){focusedOwner.current=null;return;}
    if(owner && (!expanded || !panels.some(p=>p.key===owner) || owner!==selected)){
      // Clear the old owner BEFORE focus(), whose synchronous onFocus records the new owner.
      focusedOwner.current=null;
      if(document.activeElement===document.body || dockRef.current?.contains(document.activeElement)){
        (expanded && selected ? buttons.current.get(selected) : toggle.current)?.focus({preventScroll:true});
      }
    }
  },[projectVisible,expanded,panels,selected]);
  function choose(key:string){
    if(selection){if(!selection.select(key,true))return;}
    else setLocalRequested(key);
    if(getState().auxCollapsed)dispatch({type:'TOGGLE_AUX'});
  }
  function onKey(event:KeyboardEvent<HTMLButtonElement>,key:string){
    if(event.defaultPrevented||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    const i=panels.findIndex(p=>p.key===key);if(i<0)return;
    const next=event.key==='ArrowUp'?(i-1+panels.length)%panels.length
      :event.key==='ArrowDown'?(i+1)%panels.length:event.key==='Home'?0:event.key==='End'?panels.length-1:null;
    if(next===null)return;
    event.preventDefault();choose(panels[next].key);buttons.current.get(panels[next].key)?.focus();
  }
  if(!projectVisible)return null;
  return <aside id={dockId} ref={dockRef} className="ws-side-dock" aria-label="右侧插件面板" data-expanded={expanded}
    onBlurCapture={event=>{if(event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget))focusedOwner.current=null;}}>
    <div className="ws-side-dock__rail">
      <button ref={toggle} type="button" className="ws-side-dock__toggle" aria-expanded={expanded}
        aria-controls={id+'-body'} aria-label={expanded?'收起右侧面板':'展开右侧面板'}
        title={expanded?'收起右侧面板':'展开右侧面板'} onClick={()=>dispatch({type:'TOGGLE_AUX'})}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={expanded?'M6 4l4 4-4 4':'M10 4L6 8l4 4'} fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
      </button>
      <div className="ws-side-dock__tabs" role="tablist" aria-label="右侧插件" aria-orientation="vertical">
        {panels.map(p=><button type="button" role="tab" key={p.key} id={id+'-tab-'+p.key}
          aria-controls={id+'-panel-'+p.key} aria-selected={p.key===selected} aria-label={p.title} title={p.title}
          tabIndex={p.key===selected?0:-1} ref={node=>{if(node)buttons.current.set(p.key,node);else buttons.current.delete(p.key);}}
          onFocus={()=>{focusedOwner.current=p.key;}} onClick={()=>choose(p.key)} onKeyDown={event=>onKey(event,p.key)}>
          <span aria-hidden="true">{Array.from(p.title)[0]}</span>
        </button>)}
      </div>
    </div>
    <div className="ws-side-dock__body" id={id+'-body'} hidden={!expanded}>
      {panels.map(p=><div key={p.key} className="ws-side-dock__panel" role="tabpanel" id={id+'-panel-'+p.key}
        aria-labelledby={id+'-tab-'+p.key} hidden={!expanded||p.key!==selected} tabIndex={expanded&&p.key===selected?0:-1}
        onFocusCapture={()=>{focusedOwner.current=p.key;}}>
        {expanded&&p.key===selected&&<SidePanelContent key={state.mode+':'+state.workspaceMode} panel={p} visiblePaneCount={listPanes(state.layoutTree).length}/>}
      </div>)}
      {expanded&&selected===null&&<div className="ws-side-dock__empty">
        <p>{ready?'暂无可用插件面板':'正在加载插件…'}</p>
        {ready&&<button type="button" className="chip" onClick={()=>dispatch({type:'SET_NAV_KEY',key:'plugins'})}>管理插件</button>}
      </div>}
    </div>
  </aside>;
}
