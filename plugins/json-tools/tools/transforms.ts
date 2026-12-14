import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {rewriteJson,scanJson} from './syntax.ts';
/** Explicit whole-document formatting, no implicit save. Map selection by
 * token ordinal and intra-token offset rather than by stale absolute offsets. */
function transform(input:DocumentEditInput,mode:'pretty'|'compact'):DocumentEditPatch|null{
 const result=rewriteJson(input.text,mode);if(!result.ok)return null;
 const output=result.text;
 const old=scanJson(input.text),fresh=scanJson(output);
 if(!old.ok||!fresh.ok||old.tokens.length!==fresh.tokens.length)return null;
 const spans=(text:string,tokens:typeof old.tokens)=>{
  let offset=text.startsWith('\uFEFF')?1:0;
  return tokens.map(t=>{while(/[ \r\n\t]/.test(text[offset]??'')&&offset<text.length)offset++;const start=offset;offset+=t.raw.length;return {start,end:offset,raw:t.raw};});
 };
 const a=spans(input.text,old.tokens),b=spans(output,fresh.tokens);
 if(a.some((t,i)=>t.raw!==b[i].raw))return null;
 function map(offset:number,bias:'start'|'end'){
  if(offset===0)return 0;
  if(offset===input.text.length)return output.length;
  const i=a.findIndex(t=>bias==='start'?offset<t.end:offset<=t.end);
  if(i<0)return bias==='end'?(b.at(-1)?.end??0):output.length;
  if(offset<a[i].start&&bias==='end')return i>0?b[i-1].end:(input.text.startsWith('\uFEFF')?1:0);
  return b[i].start+Math.max(0,offset-a[i].start);
 }
 const start=map(input.selection.start,'start');
 const end=input.selection.start===input.selection.end?start:Math.max(start,map(input.selection.end,'end'));
 return {start:0,end:input.text.length,text:output,selection:{start,end,direction:start===end?'none':input.selection.direction}};
}
export const formatJson=(input:DocumentEditInput)=>transform(input,'pretty');
export const compactJson=(input:DocumentEditInput)=>transform(input,'compact');
