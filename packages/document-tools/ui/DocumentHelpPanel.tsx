import {useLayoutEffect,useRef,useState,useId} from 'react';
import {searchDocumentHelp,type ToolHelpItem} from '../help.ts';
import './document-help.css';

export function DocumentHelpPanel({items,onClose,canApply,apply,referenceOnly=false}:{items:readonly ToolHelpItem[];onClose:()=>void;canApply?:(item:ToolHelpItem)=>boolean;apply?:(item:ToolHelpItem)=>void;referenceOnly?:boolean}){
 const [query,setQuery]=useState('');
 const dialog=useRef<HTMLDialogElement>(null);
 const search=useRef<HTMLInputElement>(null);
 const titleId=useId();
 const onCloseRef=useRef(onClose);
 useLayoutEffect(()=>{onCloseRef.current=onClose;},[onClose]);
 const closeDialog=()=>{if(dialog.current?.open)dialog.current.close();onCloseRef.current();};
 useLayoutEffect(()=>{
  const node=dialog.current;
  if(!node)return;
  if(!node.open)node.showModal();
  search.current?.focus({preventScroll:true});
  return ()=>{if(node.open)node.close();};
 },[]);
 const matches=searchDocumentHelp(items,query);
 const multipleOwners=new Set(items.map(i=>i.owner)).size>1;
 return <dialog ref={dialog} className="ws-doc-help" aria-labelledby={titleId} aria-modal="true"
  onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();closeDialog();}}}
  onCancel={event=>{event.preventDefault();closeDialog();}}
  onClick={event=>{if(event.target!==event.currentTarget)return;const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)closeDialog();}}>
  <header className="ws-doc-help__header">
   <div className="ws-doc-help__heading">
    <strong id={titleId}>文档帮助</strong>
    <span className="ws-doc-help__offline">{referenceOnly?'离线参考说明':'离线语法参考 · 应用工具针对原选区'}</span>
   </div>
   <button type="button" onClick={closeDialog} aria-label="关闭文档帮助">关闭</button>
  </header>
  <label className="ws-doc-help__search">
   <span>{referenceOnly?'搜索说明':'搜索语法'}</span>
   <input ref={search} type="search" aria-label="搜索文档帮助" placeholder={referenceOnly?"搜索功能、操作或格式…":"标题、引用、#、链接…"} value={query} maxLength={256} onChange={e=>setQuery(e.currentTarget.value)}/>
  </label>
  <div className="ws-doc-help__results" role="status" aria-live="polite">{matches.length} / {items.length} {referenceOnly?' 条参考说明':' 条语法说明'}</div>
  <div className="ws-doc-help__entries">
   {!matches.length&&<p className="ws-doc-help__empty">{referenceOnly?"没有匹配的说明，试试其他关键词。":"没有匹配的语法，试试其他关键词。"}</p>}
   {matches.map(item=>{const {key,owner,entry,action}=item;const enabled=!!action&&!!apply&&canApply?.(item)===true;return <article className="ws-doc-help__entry" key={key} data-help-key={key}>
    <h3>{entry.title}</h3>
    {multipleOwners&&<small>{owner}</small>}
    <p>{entry.body}</p>
    {entry.example!==undefined&&<pre><code>{entry.example}</code></pre>}
    {action&&<div className="ws-doc-help__action"><button type="button" disabled={!enabled} aria-label={'应用工具：'+action.command.label} title={enabled?'对打开帮助时的选区应用此工具':'仅可在有效源码选区中应用，请关闭帮助后重新选择'} onClick={()=>{
     if(!enabled)return;
     if(dialog.current?.open)dialog.current.close();
     apply?.(item);
    }}>应用：{action.command.label}</button>{action.command.shortcut&&<kbd>{action.command.shortcut}</kbd>}</div>}
   </article>;})}
  </div>
 </dialog>;
}
