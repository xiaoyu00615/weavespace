import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { collectSettingsPages,resolveSettingsKey } from '../../capabilities/settings-pages.ts';
import { SettingsCenter } from './SettingsCenter.tsx';
import { useCapabilities, useSidePanels } from '../../capabilities/CapabilityContext';
import { resolveSidePanelKey,type SidePanelContribution } from '../../capabilities/side-panels';
import type {WorkbenchRegionBinding} from '../../capabilities/workbench-region-panels.ts';
import { useWorkspace } from '../../state/WorkspaceContext';
import { listPanes } from '../../state/layout-tree';
import { SidePanelContent } from './SidePanelContent';
import './side-dock.css';

/** The host owns layout and selection; the active plugin owns its internal view. */
interface SelectionBinding {requested:string|null;select(key:string|null,explicit:boolean):boolean;}
export function SideDock({projectVisible,dockId,selection,regionBinding}: {projectVisible:boolean;dockId:string;selection?:SelectionBinding;regionBinding?:WorkbenchRegionBinding<SidePanelContribution>}) {
  const {state,dispatch,getState}=useWorkspace();
  const {ready,registry,revision}=useCapabilities();
  const legacyPanels=useSidePanels(regionBinding===undefined);
  const panels:readonly (SidePanelContribution&{readonly instanceKey?:string})[]=regionBinding===undefined?legacyPanels:regionBinding.panels;
  const [localRequested,setLocalRequested]=useState<string|null>(null);
  const requested=selection?selection.requested:localRequested;
  const selected=resolveSidePanelKey(panels,requested);
  // A rendered fallback becomes the current selection when its owner is disabled.
  // Re-enabling that owner must not steal the user's selection or focus back.
  useEffect(()=>{
    if(ready && requested!==selected) {
      if(selection) selection.select(selected,false);
      else setLocalRequested(selected);
    }
  },[ready,requested,selected,selection]);
  const settings=useMemo(()=>collectSettingsPages(registry.runtime,panels),[registry,panels,revision]);
  const [settingsRequested,setSettingsRequested]=useState<string|null>(null);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const settingsSelected=resolveSettingsKey(settings,settingsRequested);
  const dialog=useRef<HTMLDialogElement>(null);
  const settingsTrigger=useRef<HTMLButtonElement>(null);
  const settingsOrigin=useRef<HTMLElement|null>(null);
  function openSettings(key:string|null){
    const d=dialog.current;
    if(!projectVisible||!d||!settings.length)return;
    if(key!==null&&!settings.some(e=>e.key===key))return;
    if(d.open){setSettingsRequested(key);return;}
    if([...document.querySelectorAll('dialog[open],[aria-modal=true],[role=menu]')].some(n=>n!==d&&n.getClientRects().length>0&&!n.closest('[hidden],[inert]')))return;
    settingsOrigin.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    setSettingsRequested(key);
    try{d.showModal();setSettingsOpen(true);}catch{settingsOrigin.current=null;}
  }
  useLayoutEffect(()=>{
    if(settingsOpen&&dialog.current?.open){
      dialog.current.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
    }
  },[settingsOpen]);
  function closeSettings(){
    if(dialog.current?.open)return;
    setSettingsOpen(false);setSettingsRequested(null);
    const origin=settingsOrigin.current;settingsOrigin.current=null;
    if(!projectVisible)return;
    if(origin?.isConnected&&origin.getClientRects().length>0&&!origin.matches(':disabled')&&!origin.closest('[hidden],[inert]'))origin.focus({preventScroll:true});
    else settingsTrigger.current?.focus({preventScroll:true});
  }
  useLayoutEffect(()=>{
    if(!projectVisible){setSettingsOpen(false);setSettingsRequested(null);settingsOrigin.current=null;}
  },[projectVisible]);
  const expanded=!state.auxCollapsed;
  const id=useId();
  const buttons=useRef(new Map<string,HTMLButtonElement>());
  const toggle=useRef<HTMLButtonElement>(null);
  const focusedOwner=useRef<string|null>(null);
  const dockRef=useRef<HTMLElement>(null);
  // A disabled owner falls back to the first available panel as the current runtime
  // selection, without claiming an explicit preference. Re-enabling it must not
  // steal selection or focus from the panel the user has moved on to.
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
  return <aside id={dockId} ref={dockRef} className="ws-side-dock" aria-label="右侧插件面板" data-expanded={expanded} data-page-region={regionBinding?.region?.id}
    onBlurCapture={event=>{if(event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget))focusedOwner.current=null;}}>
    <div className="ws-side-dock__rail">
      <button ref={toggle} type="button" className="ws-side-dock__toggle" aria-expanded={expanded}
        aria-controls={id+'-body'} aria-label={expanded?'收起右侧面板':'展开右侧面板'}
        title={expanded?'收起右侧面板':'展开右侧面板'} onClick={()=>dispatch({type:'TOGGLE_AUX'})}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={expanded?'M6 4l4 4-4 4':'M10 4L6 8l4 4'} fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
      </button>
      <div className="ws-side-dock__tabs" role="tablist" aria-label="右侧插件" aria-orientation="vertical">
        {panels.map(p=><button type="button" role="tab" key={p.instanceKey??p.key} data-placement-key={p.instanceKey} id={id+'-tab-'+p.key}
          aria-controls={id+'-panel-'+p.key} aria-selected={p.key===selected} aria-label={p.title} title={p.title}
          tabIndex={p.key===selected?0:-1} ref={node=>{if(node)buttons.current.set(p.key,node);else buttons.current.delete(p.key);}}
          onFocus={()=>{focusedOwner.current=p.key;}} onClick={()=>choose(p.key)} onKeyDown={event=>onKey(event,p.key)}>
          <span aria-hidden="true">{Array.from(p.title)[0]}</span>
        </button>)}
      </div>
      <button ref={settingsTrigger} type="button" className="ws-side-dock__settings" aria-label="插件设置" title="插件设置"
        aria-haspopup="dialog" disabled={!settings.length} onClick={()=>openSettings(selected)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6.3 1.5h3.4l.5 2 1 .6 2-.5 1.7 2.9-1.5 1.5v1l1.5 1.5-1.7 2.9-2-.5-1 .6-.5 2H6.3l-.5-2-1-.6-2 .5L1.1 10.5l1.5-1.5V8L1.1 6.5l1.7-2.9 2 .5 1-.6z" fill="none" stroke="currentColor" strokeWidth="1.1"/><circle cx="8" cy="8.5" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2"/></svg>
      </button>
    </div>
    <div className="ws-side-dock__body" id={id+'-body'} hidden={!expanded}>
      {panels.map(p=><div key={p.instanceKey??p.key} data-placement-key={p.instanceKey} className="ws-side-dock__panel" role="tabpanel" id={id+'-panel-'+p.key}
        aria-labelledby={id+'-tab-'+p.key} hidden={!expanded||p.key!==selected} tabIndex={expanded&&p.key===selected?0:-1}
        onFocusCapture={()=>{focusedOwner.current=p.key;}}>
        {expanded&&p.key===selected&&<SidePanelContent key={state.mode+':'+state.workspaceMode} panel={p} visiblePaneCount={listPanes(state.layoutTree).length} openSettings={()=>openSettings(p.key)}/>}
      </div>)}
      {expanded&&selected===null&&<div className="ws-side-dock__empty">
        <p>{ready?'暂无可用插件面板':'正在加载插件…'}</p>
        {ready&&<button type="button" className="chip" onClick={()=>dispatch({type:'SET_NAV_KEY',key:'plugins'})}>管理插件</button>}
      </div>}
    </div>
    <SettingsCenter dialogRef={dialog} entries={settingsOpen?settings:[]} selected={settingsOpen?settingsSelected:null} onSelect={setSettingsRequested} onClose={closeSettings}/>
  </aside>;
}
