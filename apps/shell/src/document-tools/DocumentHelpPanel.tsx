import {useLayoutEffect,useRef,useState} from 'react';
import {searchDocumentHelp,type ToolHelpItem} from '../../../../packages/document-tools/help.ts';
import './document-help.css';

export function DocumentHelpPanel({items,onClose}:{items:readonly ToolHelpItem[];onClose:()=>void}){
 const [query,setQuery]=useState('');
 const search=useRef<HTMLInputElement>(null);
 useLayoutEffect(()=>{search.current?.focus({preventScroll:true});},[]);
 const matches=searchDocumentHelp(items,query);
 const multipleOwners=new Set(items.map(i=>i.owner)).size>1;
 return <section className="ws-doc-help" aria-label="文档帮助">
  <header className="ws-doc-help__header">
   <strong>文档帮助</strong>
   <span className="ws-doc-help__offline">离线语法参考</span>
   <button type="button" onClick={onClose} aria-label="关闭文档帮助">关闭</button>
  </header>
  <label className="ws-doc-help__search">
   <span>搜索语法</span>
   <input ref={search} type="search" aria-label="搜索文档帮助" placeholder="标题、引用、#、链接…" value={query} maxLength={256} onChange={e=>setQuery(e.currentTarget.value)}/>
  </label>
  <div className="ws-doc-help__results" role="status" aria-live="polite">{matches.length} / {items.length} 条语法说明</div>
  <div className="ws-doc-help__entries">
   {!matches.length&&<p className="ws-doc-help__empty">没有匹配的语法，试试其他关键词。</p>}
   {matches.map(({key,owner,entry})=><article className="ws-doc-help__entry" key={key} data-help-key={key}>
    <h3>{entry.title}</h3>
    {multipleOwners&&<small>{owner}</small>}
    <p>{entry.body}</p>
    {entry.example!==undefined&&<pre><code>{entry.example}</code></pre>}
   </article>)}
  </div>
 </section>;
}
