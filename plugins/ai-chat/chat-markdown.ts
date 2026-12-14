import {parseMarkdown,type Block,type Inline} from '../../packages/markdown/index.ts';
/** Explicit external HTTP(S), no ambient Host-relative URL, credentials or control characters. */
export function safeChatHref(raw:string):string|null{
 if(typeof raw!=='string'||!/^https?:\/\//i.test(raw)||/[\u0000-\u0020\u007f-\u009f\\]/.test(raw))return null;
 try{const u=new URL(raw);return (u.protocol==='https:'||u.protocol==='http:')&&u.hostname&&!u.username&&!u.password?raw:null;}catch{return null;}
}
function sanitize(nodes:Inline[]):Inline[]{
 const out:Inline[]=[];
 for(const n of nodes){
  if(n.kind==='image'){out.push({kind:'text',value:n.value});continue;}
  if(n.kind!=='link'){out.push(n);continue;}
  const prev=out[out.length-1];
  // Existing parser recognizes the link portion of image syntax. Keep it
  // inert, including its leading exclamation mark. No img element or fetch.
  const image=prev?.kind==='text'&&prev.value.endsWith('!');
  const href=image?null:n.href&&safeChatHref(n.href);
  out.push(href?{...n,href}:{kind:'text',value:n.raw});
 }
 return out;
}
/** Bound parser work; oversized or unusually complex content stays exact plaintext. */
export function parseChatMarkdown(source:string):Block[]{
 const plain=():Block[]=>[{kind:'paragraph',inlines:[{kind:'text',value:source}]}];
 if(source.length>32768)return plain();
 const blocks=parseMarkdown(source);
 if(blocks.length>256)return plain();
 let nodes=0;
 const checked=(xs:Inline[])=>{nodes+=xs.length;return sanitize(xs);};
 const result=blocks.map(b=>{
  switch(b.kind){
   case 'heading':case 'paragraph':case 'quote':return {...b,inlines:checked(b.inlines)};
   case 'list':return {...b,items:b.items.map(checked)};
   case 'table':return {...b,head:b.head.map(checked),body:b.body.map(r=>r.map(checked))};
   default:return b;
  }
 });
 return nodes>4096?plain():result;
}
