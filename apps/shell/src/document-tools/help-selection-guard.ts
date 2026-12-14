import type {DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
export interface HelpSelectionSnapshot{
 identity:string;
 editor:object;
 text:string;
 revision:number;
 compositionEpoch?:number;
 selection:DocumentSelection;
}
/** One-use selection scope. Any observed source/selection mismatch permanently
 * invalidates the ticket, even if a later commit returns to the same state. */
export function createHelpSelectionGuard(read:()=>HelpSelectionSnapshot|null,subscribe:(listener:()=>void)=>()=>void){
 const initial=read();
 let valid=initial!==null,disposed=false;
 const check=()=>{
  if(!valid||disposed||!initial)return false;
  const now=read();
  if(!now||now.identity!==initial.identity||now.editor!==initial.editor||now.text!==initial.text||now.revision!==initial.revision||now.compositionEpoch!==initial.compositionEpoch||
     now.selection.start!==initial.selection.start||now.selection.end!==initial.selection.end||now.selection.direction!==initial.selection.direction)valid=false;
  return valid;
 };
 const stop=subscribe(()=>{check();});
 return {
  check,
  invalidate(){valid=false;},
  consume(){const ok=check();valid=false;return ok;},
  dispose(){if(disposed)return;disposed=true;valid=false;stop();},
 };
}
