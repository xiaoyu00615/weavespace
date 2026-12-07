import { useId, useState, type RefObject } from 'react';
import { useWorkspace } from '../state/WorkspaceContext';
import { listWorkbenchCommands, nextCommandId, resolveWorkbenchAction, searchWorkbenchCommands } from './workbench-commands';
import './command-palette.css';

interface Props {
  dialogRef: RefObject<HTMLDialogElement|null>;
  closeCommands(): void;
  restoreFocus(): void;
}
/** Presentation only; all execution is admitted against the synchronous current workspace. */
export function CommandPalette({dialogRef,closeCommands,restoreFocus}:Props) {
  const {state,getState,dispatch}=useWorkspace();
  const titleId=useId(),listId=useId();
  const [query,setQuery]=useState('');
  const [activeId,setActiveId]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  const rows=searchWorkbenchCommands(listWorkbenchCommands(state),query);
  const active=rows.find(row=>row.id===activeId&&row.enabled)?.id??nextCommandId(rows,null,1);
  const run=(id:string)=>{
    if(!dialogRef.current?.open)return;
    const action=resolveWorkbenchAction(getState(),id);
    if(!action){setNotice('当前命令不可用，请重新选择。');return;}
    closeCommands();
    dispatch(action);
  };
  return (
    <dialog ref={dialogRef} className="ws-command-palette" aria-modal="true" aria-labelledby={titleId}
      onClose={()=>{setQuery('');setActiveId(null);setNotice('');restoreFocus();}}
      onClick={event=>{if(event.target===event.currentTarget)closeCommands();}}>
      <div className="ws-command-palette__body">
        <header className="ws-command-palette__header">
          <h2 id={titleId}>命令面板</h2>
          <button type="button" onClick={closeCommands} aria-label="关闭命令面板">Esc</button>
        </header>
        <input aria-label="搜索命令" placeholder="输入命令名称…" value={query} autoComplete="off"
          aria-controls={listId}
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
        <ul id={listId} className="ws-command-palette__list" aria-label="可用命令">
          {rows.map(row=><li key={row.id}>
            <button id={listId+'-'+row.id} type="button" data-command-id={row.id}
              data-selected={row.id===active||undefined} disabled={!row.enabled}
              onFocus={()=>setActiveId(row.id)} onClick={()=>run(row.id)}>
              <span>{row.label}</span>{row.reason&&<small>{row.reason}</small>}
            </button>
          </li>)}
          {!rows.length&&<li className="ws-command-palette__empty">没有匹配的命令</li>}
        </ul>
        <div className="ws-command-palette__footer"><span>↑ ↓ 选择 · Enter 执行</span><span>仅导航和布局</span></div>
        {notice&&<p role="status">{notice}</p>}
      </div>
    </dialog>
  );
}
