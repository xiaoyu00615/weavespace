/** Actual preview-supported inline code and link template commands. */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {parseInline,safeHref,type Inline} from '../../../packages/markdown/index.ts';
import {insertionRange,insertionPatch,tick} from './insertion-range.ts';
function tokenLength(token:Inline){
 return token.kind==='link'?token.raw.length:token.value.length+(token.kind==='strong'||token.kind==='strike'?4:token.kind==='em'||token.kind==='code'?2:0);
}
export function tokens(body:string,offset:number){
 let pos=offset;
 return parseInline(body).map(token=>{const start=pos;pos+=tokenLength(token);return {token,start,end:pos};});
}
export function plainSpan(items:ReturnType<typeof tokens>,start:number,end:number,emptyLine:boolean){
 if(emptyLine&&start===end)return true;
 return items.some(t=>t.token.kind==='text'&&start>=t.start&&end<=t.end);
}
export function inlineCode(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r||!r.single||r.end>r.first.end)return null;
 const {start,end}=r,items=tokens(r.first.body,r.first.start);
 // Only remove a complete existing code token, not a partial nested span.
 const existing=items.find(t=>t.token.kind==='code'&&(start===t.start&&end===t.end||start===t.start+1&&end===t.end-1));
 if(existing&&existing.token.kind==='code')return insertionPatch(input,existing.start,existing.end,existing.token.value,existing.start,existing.start+existing.token.value.length);
 if(!plainSpan(items,start,end,r.first.body.length===0)||input.text[start-1]===tick||input.text[end]===tick)return null;
 const body=start===end?'代码':input.text.slice(start,end);
 if(!body.trim()||body.includes(tick))return null;
 const value=tick+body+tick,parsed=parseInline(value);
 if(parsed.length!==1||parsed[0].kind!=='code'||parsed[0].value!==body)return null;
 return insertionPatch(input,start,end,value,start+1,start+1+body.length);
}
export function link(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r||!r.single||r.end>r.first.end)return null;
 const {start,end}=r,items=tokens(r.first.body,r.first.start);
 if(!plainSpan(items,start,end,r.first.body.length===0))return null;
 const label=start===end?'链接文字':input.text.slice(start,end);
 // The existing parser does not support nested label syntax or escapes.
 if(!label.trim()||/[\[\]()*\x60\\]/.test(label)||input.text[start-1]==='!')return null;
 const url='https://example.com';
 if(safeHref(url)!==url)return null;
 const value='['+label+']('+url+')',parsed=parseInline(value);
 if(parsed.length!==1||parsed[0].kind!=='link'||parsed[0].label!==label||parsed[0].href!==url)return null;
 const a=start+label.length+3;
 return insertionPatch(input,start,end,value,a,a+url.length,'forward');
}
