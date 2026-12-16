import { useId, useRef, useState, type RefObject } from 'react';
import { useWorkspace } from '../state/WorkspaceContext';
import {useCapabilities,usePrimaryPages} from '../capabilities/CapabilityContext';
import {findActiveCorePage} from '../capabilities/primary-pages.ts';
import { listWorkbenchCommands, nextCommandId, resolveWorkbenchAction, searchWorkbenchCommands } from './workbench-commands';
import './command-palette.css';

interface Props {
  dialogRef: RefObject<HTMLDialogElement|null>;
  closeCommands(): void;
  restoreFocus(): void;
  projectWorkbenchAvailable?: boolean;
}
/** Presentation only; all execution is admitted against the synchronous current workspace. */
export function CommandPalette({dialogRef,closeCommands,restoreFocus,projectWorkbenchAvailable}:Props) {
  const {state,getState,dispatch}=useWorkspace();
  const {registry,ready}=useCapabilities();
  const pages=usePrimaryPages();
  const titleId=useId(),listId=useId();
  const closeButtonRef=useRef<HTMLButtonElement>(null);
  const searchInputRef=useRef<HTMLInputElement>(null);
  const [query,setQuery]=useState('');
  const [activeId,setActiveId]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  const rows=searchWorkbenchCommands(listWorkbenchCommands({...state,
    projectWorkbenchAvailable:projectWorkbenchAvailable===undefined?undefined:projectWorkbenchAvailable&&ready&&!!findActiveCorePage(pages,'projects'),
    trashAvailable:ready&&!!findActiveCorePage(pages,'trash'),
    diagnosticsAvailable:ready&&!!findActiveCorePage(pages,'diagnostics'),
  }),query);
  const active=rows.find(row=>row.id===activeId&&row.enabled)?.id??nextCommandId(rows,null,1);
  // The list is always expanded while its native dialog is exposed. Keep DOM focus
  // on the combobox; its active descendant is the same enabled command Enter uses.
  const activeOptionId=active===null?undefined:listId+'-'+active;
  const run=(id:string)=>{
    if(!dialogRef.current?.open)return;
    const currentPages=ready?registry.primaryPages():[];
    const action=resolveWorkbenchAction({...getState(),
      projectWorkbenchAvailable:projectWorkbenchAvailable===undefined?undefined:projectWorkbenchAvailable&&!!findActiveCorePage(currentPages,'projects'),
      trashAvailable:!!findActiveCorePage(currentPages,'trash'),
      diagnosticsAvailable:!!findActiveCorePage(currentPages,'diagnostics'),
    },id);
    if(!action){setNotice('当前命令不可用，请重新选择。');return;}
    closeCommands();
    dispatch(action);
  };
  return (
    <dialog ref={dialogRef} className="ws-command-palette" aria-modal="true" aria-labelledby={titleId}
      onClose={()=>{setQuery('');setActiveId(null);setNotice('');restoreFocus();}}
      onKeyDown={event=>{
        // The listbox options are not Tab stops. Native modal inertness does not
        // prevent focus from reaching browser chrome at the two Tab boundaries.
        if(!event.currentTarget.open||event.key!=='Tab'||event.defaultPrevented
          ||event.ctrlKey||event.metaKey||event.altKey||event.nativeEvent.isComposing
          ||event.nativeEvent.keyCode===229)return;
        const first=closeButtonRef.current,last=searchInputRef.current;
        if(!first||!last||first.disabled||last.disabled)return;
        const focused=event.currentTarget.ownerDocument.activeElement;
        if(event.shiftKey&&focused===first){
          event.preventDefault();
          last.focus();
        }else if(!event.shiftKey&&focused===last){
          event.preventDefault();
          first.focus();
        }
      }}
      onClick={event=>{if(event.target===event.currentTarget)closeCommands();}}>
      <div className="ws-command-palette__body">
        <header className="ws-command-palette__header">
          <h2 id={titleId}>命令面板</h2>
          <button ref={closeButtonRef} type="button" onClick={closeCommands} aria-label="关闭命令面板">Esc</button>
        </header>
        <input ref={searchInputRef} aria-label="搜索命令" placeholder="输入命令名称…" value={query} autoComplete="off"
          role="combobox" aria-expanded="true" aria-autocomplete="list"
          aria-controls={listId} aria-activedescendant={activeOptionId}
          onChange={event=>{setQuery(event.target.value);setActiveId(null);setNotice('');}}
          onKeyDown={event=>{
            if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||event.defaultPrevented)return;
            if(event.key==='ArrowDown'||event.key==='ArrowUp'){
              event.preventDefault();
              const next=nextCommandId(rows,active,event.key==='ArrowDown'?1:-1);
              setActiveId(next);
              if(next)document.getElementById(listId+'-'+next)?.scrollIntoView({block:'nearest'});
            }else if(event.key==='Enter'){
              event.preventDefault();
              if(!event.repeat&&active)run(active);
            }
          }}/>
        <ul id={listId} className="ws-command-palette__list" role="listbox" aria-label="可用命令">
          {rows.map(row=><li key={row.id} role="presentation">
            <button id={listId+'-'+row.id} type="button" role="option" tabIndex={-1}
              data-command-id={row.id} aria-selected={row.id===active}
              data-selected={row.id===active||undefined} disabled={!row.enabled}
              onMouseDown={event=>event.preventDefault()}
              onFocus={()=>{setActiveId(row.id);dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus();}}
              onClick={()=>run(row.id)}>
              <span>{row.label}</span>{row.reason&&<small>{row.reason}</small>}
            </button>
          </li>)}
        </ul>
        <div className="ws-command-palette__empty" role="status">{!rows.length?'没有匹配的命令':''}</div>
        <div className="ws-command-palette__footer"><span>↑ ↓ 选择 · Enter 执行</span><span>仅导航和布局</span></div>
        {notice&&<p role="status">{notice}</p>}
      </div>
    </dialog>
  );
}
