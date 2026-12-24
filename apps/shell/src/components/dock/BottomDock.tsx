import { useLayoutEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useBottomPanels } from '../../capabilities/CapabilityContext';
import { resolveBottomPanelKey,type BottomPanelContribution } from '../../capabilities/bottom-panels';
import type {WorkbenchRegionBinding} from '../../capabilities/workbench-region-panels.ts';
import {
  getBrowserPreferenceStorage,
  readBottomDockHeight,
  readBottomDockPreference,
  writeBottomDockHeight,
  writeBottomDockPreference,
} from '../../preferences/workbench-preferences.ts';
import { useWorkspace } from '../../state/WorkspaceContext';
import { listPanes } from '../../state/layout-tree';
import { BottomPanelContent } from './BottomPanelContent';
import './dock.css';

/** Shell owns the container only. Provider lifetime is not an OS process lifetime. */
export function BottomDock({projectVisible,regionBinding}: {projectVisible:boolean;regionBinding?:WorkbenchRegionBinding<BottomPanelContribution>}) {
  const legacyPanels=useBottomPanels(regionBinding===undefined);
  const panels:readonly (BottomPanelContribution&{readonly instanceKey?:string})[]=regionBinding===undefined?legacyPanels:regionBinding.panels;
  const {state,dispatch}=useWorkspace();
  const [initialPreference]=useState(()=>readBottomDockPreference(getBrowserPreferenceStorage()));
  const [expanded,setExpanded]=useState(initialPreference.expanded);
  const [requested,setRequested]=useState<string|null>(initialPreference.selectedKey);
  const [preferredHeight,setPreferredHeight]=useState<number|null>(()=>readBottomDockHeight(getBrowserPreferenceStorage()));
  const [maxHeight,setMaxHeight]=useState(()=>Math.max(88,Math.min(420,Math.floor(window.innerHeight*0.45)-40)));
  const selected=resolveBottomPanelKey(panels,requested);
  const active=panels.find(p=>p.key===selected);
  const id=useId();
  const dockRef=useRef<HTMLElement|null>(null);
  const buttons=useRef(new Map<string,HTMLButtonElement>());
  const drag=useRef<{pointerId:number;y:number;height:number;changedHeight:number|null}|null>(null);
  const defaultHeight=Math.max(88,Math.min(220,Math.round(window.innerHeight*0.24)));
  const height=Math.min(preferredHeight??defaultHeight,maxHeight);
  const heightRef=useRef(height);

  const rendered=projectVisible&&!!active;
  useLayoutEffect(()=>{
    heightRef.current=height;
  },[height]);

  useLayoutEffect(()=>{
    // The Dock can mount after capabilities become ready, disappear on a page
    // switch, or return after all providers were disabled. Observe the actual
    // mounted parent every time it reappears, not only the component's first render.
    const parent=dockRef.current?.parentElement;
    if(!rendered||!parent)return;
    const update=()=>{
      if(!parent.isConnected||!parent.getClientRects().length||parent.clientHeight<=0)return;
      // 45% CSS limit applies to the entire Dock, including 29px header,
      // 10px separator and 1px border. Reserve all chrome even when collapsed.
      const header=dockRef.current?.querySelector('.ws-dock__header');
      const overhead=Math.ceil(header?.getBoundingClientRect().height??29)+11;
      setMaxHeight(Math.max(88,Math.min(420,Math.floor(parent.clientHeight*0.45)-overhead)));
    };
    update();
    const observer=new ResizeObserver(update);
    observer.observe(parent);
    const header=dockRef.current?.querySelector('.ws-dock__header');
    if(header)observer.observe(header);
    return ()=>observer.disconnect();
  },[rendered]);

  useLayoutEffect(()=>{
    // A removed separator may never emit lostpointercapture. End the exact
    // gesture; a later remount must be able to begin a fresh resize.
    if(rendered&&expanded)return;
    const current=drag.current;
    drag.current=null;
    if(current?.changedHeight!==null&&current?.changedHeight!==undefined)persistHeight(current.changedHeight);
  },[rendered,expanded]);

  // A fallback is display-only; only choose() changes the preferred provider.

  function persistDock(expandedValue:boolean,selectedKey:string|null){
    if(!writeBottomDockPreference(getBrowserPreferenceStorage(),{expanded:expandedValue,selectedKey}))
      dispatch({type:'NOTICE',message:'底部面板设置未能保存，本次调整仅在当前页面生效'});
  }
  function choose(key:string){
    setRequested(key);
    persistDock(expanded,key);
  }
  function changeHeight(value:number){
    const next=Math.max(88,Math.min(Math.round(value),maxHeight));
    heightRef.current=next;
    setPreferredHeight(next);
  }
  function persistHeight(value:number){
    if(!writeBottomDockHeight(getBrowserPreferenceStorage(),value))
      dispatch({type:'NOTICE',message:'底部面板高度未能保存，本次调整仅在当前页面生效'});
  }
  function stopResize(pointerId:number){
    const current=drag.current;
    if(current?.pointerId!==pointerId)return;
    drag.current=null;
    if(current.changedHeight!==null)persistHeight(current.changedHeight);
  }
  function onResizeKey(event:KeyboardEvent<HTMLDivElement>){
    if(event.defaultPrevented||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
    const step=event.shiftKey?40:10;
    const next=event.key==='ArrowUp'?height+step:event.key==='ArrowDown'?height-step
      :event.key==='Home'?88:event.key==='End'?maxHeight:null;
    if(next===null)return;
    event.preventDefault();
    changeHeight(next);
    persistHeight(heightRef.current);
  }
  function onTabKey(event:KeyboardEvent<HTMLButtonElement>,key:string) {
    if(event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode===229
      || event.ctrlKey || event.metaKey || event.altKey || !panels.length) return;
    const index=panels.findIndex(p=>p.key===key);
    if(index<0) return;
    const next=event.key==='ArrowLeft'?(index-1+panels.length)%panels.length
      :event.key==='ArrowRight'?(index+1)%panels.length
      :event.key==='Home'?0:event.key==='End'?panels.length-1:null;
    if(next===null) return;
    event.preventDefault();
    choose(panels[next].key);
    buttons.current.get(panels[next].key)?.focus();
  }

  // No plugin view is mounted in independent pages or with zero valid providers.
  if(!projectVisible || !active) return null;
  const bodyId=id+'-body';
  return (
    <section ref={dockRef} className="ws-dock" aria-label="底部插件面板" data-expanded={expanded} data-page-region={regionBinding?.region?.id}>
      {expanded&&<div className="ws-dock__resize" role="separator" tabIndex={0}
        aria-label="调整底部面板高度" aria-orientation="horizontal"
        aria-valuemin={88} aria-valuemax={maxHeight} aria-valuenow={height} aria-valuetext={height+' 像素'}
        title="拖动调整底部面板高度 · 双击恢复默认"
        onPointerDown={event=>{
          if(!event.isPrimary||event.button!==0||drag.current)return;
          event.preventDefault();
          event.currentTarget.focus({preventScroll:true});
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current={pointerId:event.pointerId,y:event.clientY,height,changedHeight:null};
        }}
        onPointerMove={event=>{
          const start=drag.current;
          if(start?.pointerId===event.pointerId&&event.clientY!==start.y){
            changeHeight(start.height+start.y-event.clientY);
            start.changedHeight=heightRef.current;
          }else if(start?.pointerId===event.pointerId&&start.changedHeight!==null){
            changeHeight(start.height);
            start.changedHeight=heightRef.current;
          }
        }}
        onPointerUp={event=>stopResize(event.pointerId)}
        onPointerCancel={event=>stopResize(event.pointerId)}
        onLostPointerCapture={event=>stopResize(event.pointerId)}
        onDoubleClick={()=>{
          const reset=Math.max(88,Math.min(220,defaultHeight,maxHeight));
          changeHeight(reset);
          persistHeight(reset);
        }}
        onKeyDown={onResizeKey}/>}
      <header className="ws-dock__header">
        <button className="ws-dock__toggle" type="button" aria-expanded={expanded}
          aria-controls={bodyId} aria-label={expanded?'收起底部面板':'展开底部面板'}
          onClick={()=>{
            const next=!expanded;
            setExpanded(next);
            persistDock(next,requested);
          }}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={expanded?'M4 6l4 4 4-4':'M4 10l4-4 4 4'} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
          <span>底部面板</span>
        </button>
        {!expanded && <span className="ws-dock__current">{active.title}</span>}
      </header>
      <div id={bodyId} className="ws-dock__body" hidden={!expanded} style={{height:height+'px'}}>
        {expanded && <>
          <div className="ws-dock__tabs" role="tablist" aria-label="底部插件">
            {panels.map(panel=><button type="button" role="tab" key={panel.instanceKey??panel.key} data-placement-key={panel.instanceKey}
              id={id+'-tab-'+panel.key} aria-controls={id+'-content-'+panel.key}
              aria-selected={selected===panel.key} tabIndex={selected===panel.key?0:-1}
              ref={node=>{if(node)buttons.current.set(panel.key,node);else buttons.current.delete(panel.key);}}
              onClick={()=>choose(panel.key)} onKeyDown={event=>onTabKey(event,panel.key)}>
              {panel.title}
            </button>)}
          </div>
          {panels.map(panel=><div key={panel.instanceKey??panel.key} data-placement-key={panel.instanceKey} className="ws-dock__panel" role="tabpanel"
            id={id+'-content-'+panel.key} aria-labelledby={id+'-tab-'+panel.key}
            hidden={panel.key!==selected} tabIndex={panel.key===selected?0:-1}>
            {panel.key===selected && <BottomPanelContent key={panel.key} panel={panel} visiblePaneCount={listPanes(state.layoutTree).length} activeProjectId={state.activeProjectId ?? null} />}
          </div>)}
        </>}
      </div>
    </section>
  );
}
