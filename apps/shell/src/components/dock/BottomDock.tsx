import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useBottomPanels } from '../../capabilities/CapabilityContext';
import { resolveBottomPanelKey } from '../../capabilities/bottom-panels';
import { useWorkspace } from '../../state/WorkspaceContext';
import { listPanes } from '../../state/layout-tree';
import { BottomPanelContent } from './BottomPanelContent';
import './dock.css';

/** Shell owns the container only. Provider lifetime is not an OS process lifetime. */
export function BottomDock({projectVisible}: {projectVisible:boolean}) {
  const panels=useBottomPanels();
  const {state}=useWorkspace();
  const [expanded,setExpanded]=useState(false);
  const [requested,setRequested]=useState<string|null>(null);
  const selected=resolveBottomPanelKey(panels,requested);
  const active=panels.find(p=>p.key===selected);
  const id=useId();
  const buttons=useRef(new Map<string,HTMLButtonElement>());
  useEffect(()=>{
    if(requested!==selected) setRequested(selected);
    if(selected===null) setExpanded(false);
  },[requested,selected]);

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
    setRequested(panels[next].key);
    buttons.current.get(panels[next].key)?.focus();
  }

  // No plugin view is mounted in independent pages or with zero valid providers.
  // The host's session-local selection and open state survive navigation.
  if(!projectVisible || !active) return null;
  const bodyId=id+'-body';
  return (
    <section className="ws-dock" aria-label="底部插件面板" data-expanded={expanded}>
      <header className="ws-dock__header">
        <button className="ws-dock__toggle" type="button" aria-expanded={expanded}
          aria-controls={bodyId} aria-label={expanded?'收起底部面板':'展开底部面板'}
          onClick={()=>setExpanded(v=>!v)}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={expanded?'M4 6l4 4 4-4':'M4 10l4-4 4 4'} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
          <span>底部面板</span>
        </button>
        {!expanded && <span className="ws-dock__current">{active.title}</span>}
      </header>
      <div id={bodyId} className="ws-dock__body" hidden={!expanded}>
        {expanded && <>
          <div className="ws-dock__tabs" role="tablist" aria-label="底部插件">
            {panels.map(panel=><button type="button" role="tab" key={panel.key}
              id={id+'-tab-'+panel.key} aria-controls={id+'-content-'+panel.key}
              aria-selected={selected===panel.key} tabIndex={selected===panel.key?0:-1}
              ref={node=>{if(node)buttons.current.set(panel.key,node);else buttons.current.delete(panel.key);}}
              onClick={()=>setRequested(panel.key)} onKeyDown={event=>onTabKey(event,panel.key)}>
              {panel.title}
            </button>)}
          </div>
          {panels.map(panel=><div key={panel.key} className="ws-dock__panel" role="tabpanel"
            id={id+'-content-'+panel.key} aria-labelledby={id+'-tab-'+panel.key}
            hidden={panel.key!==selected} tabIndex={panel.key===selected?0:-1}>
            {panel.key===selected && <BottomPanelContent key={panel.key} panel={panel} visiblePaneCount={listPanes(state.layoutTree).length} />}
          </div>)}
        </>}
      </div>
    </section>
  );
}
