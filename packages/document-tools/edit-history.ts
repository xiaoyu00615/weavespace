/** One bounded in-memory ledger for one Shell-owned document lifecycle.
 * Only confirmed authoritative changes enter history. The UI must route native
 * input/IME and tool edits through this ledger before intercepting browser undo.
 * This module has no persistence, DOM or permission authority.
 */
import {DOCUMENT_EDIT_MAX_LENGTH,type DocumentSelection} from '../contracts/document-edit-command.ts';
import {validateSelection} from './edit-transform.ts';
export const EDIT_HISTORY_MAX_STEPS=64;
export const EDIT_HISTORY_MAX_UNITS=2*1024*1024;
export interface EditSnapshot {readonly text:string;readonly selection:DocumentSelection}
type Step={readonly before:EditSnapshot;readonly after:EditSnapshot;readonly units:number};
type Direction='undo'|'redo';
export type HistoryPlan={readonly ticket:object;readonly snapshot:EditSnapshot};
function snapshot(value:EditSnapshot):EditSnapshot|null{
 if(typeof value.text!=='string'||value.text.length>DOCUMENT_EDIT_MAX_LENGTH)return null;
 const selection=validateSelection(value.selection,value.text);
 return selection?Object.freeze({text:value.text,selection}):null;
}
export function createEditHistory(initial:string){
 let current:string|null=initial.length<=DOCUMENT_EDIT_MAX_LENGTH?initial:null;
 let undo:Step[]=[],redo:Step[]=[],units=0;
 let pending:{ticket:object;direction:Direction;step:Step}|null=null;
 function reset(text:string){current=text.length<=DOCUMENT_EDIT_MAX_LENGTH?text:null;undo=[];redo=[];units=0;pending=null;}
 function record(before:EditSnapshot,after:EditSnapshot,authoritative:string):'recorded'|'unchanged'|'reset'{
  pending=null;
  const a=snapshot(before),b=snapshot(after);
  // A refused edit is not a history entry; an unexpected external change
  // invalidates both stacks rather than overwriting the external content.
  if(!a||!b||current!==a.text||authoritative!==b.text){reset(authoritative);return 'reset';}
  if(a.text===b.text)return 'unchanged';
  for(const s of redo)units-=s.units;redo=[];
  const step=Object.freeze({before:a,after:b,units:a.text.length+b.text.length});
  undo.push(step);units+=step.units;current=b.text;
  while(undo.length>EDIT_HISTORY_MAX_STEPS||units>EDIT_HISTORY_MAX_UNITS){const old=undo.shift();if(!old)break;units-=old.units;}
  return 'recorded';
 }
 function prepare(direction:Direction,authoritative:string):HistoryPlan|null{
  pending=null;
  if(current!==authoritative){reset(authoritative);return null;}
  const step=(direction==='undo'?undo:redo).at(-1);if(!step)return null;
  const ticket=Object.freeze({});pending={ticket,direction,step};
  return Object.freeze({ticket,snapshot:direction==='undo'?step.before:step.after});
 }
 function complete(ticket:object,authoritative:string):'applied'|'declined'|'stale'{
  if(!pending||pending.ticket!==ticket)return 'stale';
  const {direction,step}=pending;pending=null;
  const expected=direction==='undo'?step.before.text:step.after.text;
  if(authoritative!==expected){if(authoritative===current)return 'declined';reset(authoritative);return 'stale';}
  const from=direction==='undo'?undo:redo,to=direction==='undo'?redo:undo;
  if(from.at(-1)!==step){reset(authoritative);return 'stale';}
  from.pop();to.push(step);current=authoritative;return 'applied';
 }
 return Object.freeze({record,prepare,complete,reset,inspect:()=>Object.freeze({undo:undo.length,redo:redo.length,units,tracked:current!==null})});
}
