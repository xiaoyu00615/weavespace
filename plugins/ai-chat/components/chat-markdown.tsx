
import {useMemo,useState,type ReactNode} from 'react';
import {ChatActionButton} from './chat-action.tsx';
import type {Inline,Block} from '../../../packages/markdown/blocks.ts';
import {parseChatMarkdown} from '../chat-markdown.ts';
export function CopyText({content,label='复制原文'}:{content:string;label?:string}){
 const [state,setState]=useState<'idle'|'copied'|'error'>('idle');
 return <span className="ws-ai-copy"><ChatActionButton icon={state==='copied'?'check':'copy'} label={label} hint={state==='copied'?'已复制 · 再次点击复制':state==='error'?'复制失败 · 再试一次':label} onClick={async()=>{try{await navigator.clipboard.writeText(content);setState('copied');}catch{setState('error');}}}/><span role="status">{state==='copied'?'已复制':state==='error'?'复制失败，请手动选择文本':''}</span></span>;
}
function inline(nodes:Inline[]):ReactNode[]{
 return nodes.map((n,i)=>{
  switch(n.kind){
   case 'code':return <code key={i}>{n.value}</code>;
   case 'strong':return <b key={i}>{n.value}</b>;
   case 'strike':return <del key={i}>{n.value}</del>;
   case 'em':return <em key={i}>{n.value}</em>;
   case 'link':return n.href?<a key={i} href={n.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{n.label}</a>:n.raw;
   default:return n.value;
  }
 });
}
function block(b:Block,i:number):ReactNode{
 switch(b.kind){
  case 'heading':return <div key={i} role="heading" aria-level={b.level} className="ws-ai-markdown__heading">{inline(b.inlines)}</div>;
  case 'hr':return <hr key={i}/>;
  case 'code':return <div key={i} className="ws-ai-markdown__code"><CopyText content={b.text} label="复制代码"/><pre tabIndex={0}><code>{b.text}</code></pre></div>;
  case 'quote':return <blockquote key={i}>{inline(b.inlines)}</blockquote>;
  case 'list':{const items=b.items.map((x,i)=><li key={i}>{typeof b.taskStates?.[i]==='boolean'&&(b.taskStates[i]?'☑ ':'☐ ')}{inline(x)}</li>);return b.ordered?<ol key={i}>{items}</ol>:<ul key={i}>{items}</ul>;}
  case 'table':return <div key={i} className="ws-ai-markdown__table" tabIndex={0} role="region" aria-label="表格（可横向滚动）"><table><thead><tr>{b.head.map((x,i)=><th key={i}>{inline(x)}</th>)}</tr></thead><tbody>{b.body.map((r,i)=><tr key={i}>{r.map((x,j)=><td key={j}>{inline(x)}</td>)}</tr>)}</tbody></table></div>;
  default:return <p key={i}>{inline(b.inlines)}</p>;
 }
}
export function ChatMarkdown({source}:{source:string}){
 const blocks=useMemo(()=>parseChatMarkdown(source),[source]);
 return <div className="ws-ai-markdown">{blocks.map(block)}</div>;
}
