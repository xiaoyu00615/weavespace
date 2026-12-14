/** Single-line strike toggle with parser-backed token identity. */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {parseInline} from '../../../packages/markdown/index.ts';
import {insertionRange,insertionPatch} from './insertion-range.ts';
import {tokens,plainSpan} from './insert-inline.ts';
export function strike(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r||!r.single||r.end>r.first.end)return null;
 let {start,end}=r;
 const items=tokens(r.first.body,r.first.start);
 const existing=items.find(t=>t.token.kind==='strike'&&(start===t.start&&end===t.end||start===t.start+2&&end===t.end-2));
 if(existing&&existing.token.kind==='strike'){
  const body=existing.token.value;
  if(body.includes('~')||input.text[existing.start-1]==='~'||input.text[existing.end]==='~')return null;
  return insertionPatch(input,existing.start,existing.end,body,existing.start,existing.start+body.length);
 }
 if(!plainSpan(items,start,end,r.first.body.length===0))return null;
 let body=start===end?'文字':input.text.slice(start,end);
 if(start!==end){start+=body.length-body.trimStart().length;end-=body.length-body.trimEnd().length;body=input.text.slice(start,end);}
 if(start>end||!body.trim()||/[~*\x60\[\]\\]/.test(body)||input.text[start-1]==='~'||input.text[end]==='~')return null;
 const value='~~'+body+'~~',parsed=parseInline(value);
 if(parsed.length!==1||parsed[0].kind!=='strike'||parsed[0].value!==body)return null;
 return insertionPatch(input,start,end,value,start+2,start+2+body.length);
}
