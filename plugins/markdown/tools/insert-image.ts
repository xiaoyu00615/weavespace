/** Insert a local reference template; the selected path is edited as source.
 * Does not open a file picker, fetch, or assert that a referenced file exists.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {parseInline} from '../../../packages/markdown/index.ts';
import {insertionRange,insertionPatch} from './insertion-range.ts';
import {tokens,plainSpan} from './insert-inline.ts';
export function insertImageReference(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r||!r.single||r.end>r.first.end)return null;
 const {start,end}=r;
 if(!plainSpan(tokens(r.first.body,r.first.start),start,end,r.first.body.length===0))return null;
 const alt=start===end?'图片说明':input.text.slice(start,end);
 if(!alt.trim()||/[\[\]()*~\x60\\]/.test(alt)||input.text[start-1]==='!')return null;
 const path='./images/image.png',value='!['+alt+']('+path+')';
 const parsed=parseInline(value);
 if(parsed.length!==1||parsed[0].kind!=='image'||parsed[0].reference!==path)return null;
 const a=start+alt.length+4;
 return insertionPatch(input,start,end,value,a,a+path.length,'forward');
}
