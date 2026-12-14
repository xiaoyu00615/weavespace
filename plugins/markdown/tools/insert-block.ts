/** Insert whole-line structures without deleting unselected content.
 * Existing EOL bytes and BOM remain untouched; new lines use local EOL.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {insertionRange,insertionPatch,fence} from './insertion-range.ts';
export function codeBlock(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r)return null;
 const {start,end,first,last,eol}=r;
 if(start!==end){
  const body=input.text.slice(first.start,last.end);
  if(!body.trim())return null;
  // The current preview treats any leading triple backtick as a fence.
  const value=fence+eol+body+eol+fence,shift=fence.length+eol.length;
  return insertionPatch(input,first.start,last.end,value,start+shift,Math.min(end,last.end)+shift);
 }
 const blank=!first.body.trim(),at=first.end;
 const prefix=blank&&first.body.length===0?'':eol;
 const body='代码',value=prefix+fence+eol+body+eol+fence;
 const a=at+prefix.length+fence.length+eol.length;
 return insertionPatch(input,at,at,value,a,a+body.length,'forward');
}
export function divider(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r)return null;
 const at=r.last.end;
 const prefix=r.last.body.length? r.eol:'';
 const value=prefix+'---';
 // Preserve a nonempty original selection; collapsed caret follows the rule.
 return insertionPatch(input,at,at,value,r.start===r.end?at+value.length:r.start,r.start===r.end?at+value.length:r.end);
}
