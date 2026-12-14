/** DOC-TOOLS-02C-2: Shell-owned shared history, never a second buffer authority.
 * One controller per workspace store; only the future trusted editor adapter
 * calls it. No DOM, React, plugin callbacks exposed to plugins, or persistence.
 */
import {createEditHistory,type EditSnapshot} from '../../../../packages/document-tools/edit-history.ts';
import {prepareEditInput} from '../../../../packages/document-tools/edit-transform.ts';
import type {DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
import {captureEditSource,admitsEditSource,type EditSource} from '../state/edit-source.ts';
import {verifyOwnership,type ViewOwnership} from '../state/view-lifecycle.ts';
import type {DocTab,WorkspaceState} from '../state/types.ts';
import type {SyncListener} from '../state/sync-store.ts';

export const MAX_HISTORY_DOCUMENTS=8;
type Ledger={owner:ViewOwnership;history:ReturnType<typeof createEditHistory>};
type Target={source:EditSource;tab:DocTab};
type Intent={ticket:object;target:Target;before:EditSnapshot};
type Transaction={source:EditSource;ledger:Ledger;changes:number;invalid:boolean};
export interface EditorHistoryPort{
 getState():WorkspaceState;
 subscribe(listener:SyncListener):()=>void;
 writable(state:WorkspaceState,tab:DocTab):boolean;
 editDoc(docId:string,text:string,source:EditSource):void;
}
export type EditorHistoryResult={status:'applied'|'unchanged';selection:DocumentSelection}|{status:'denied'|'stale'|'declined'|'unconfirmed'|'empty'};

export function createEditorHistoryController(port:EditorHistoryPort){
 const ledgers=new Map<string,Ledger>();
 // Only lifecycle identity, not buffer snapshots. Retain until document closes.
 const claimed=new Map<string,ViewOwnership>();
 let pending:Intent|null=null,active:Transaction|null=null,disposed=false;
 const tabOf=(state:WorkspaceState,id:string)=>state.tabs.find(t=>t.docId===id);
 function admitted(state:WorkspaceState,source:EditSource):boolean{
  const id=source.owner.docId,tab=tabOf(state,id);
  return !disposed&&!!tab&&source.owner.lifecycle>0&&tab.mode===state.mode&&!tab.saving
   &&state.focusedGroupId===source.owner.groupId&&admitsEditSource(state,id,source,'edit')
   &&(tab.mode!=='live'||!!tab.sessionId&&!!source.instance.hostViewId)
   &&port.writable(state,tab);
 }
 function target(id:string,view:string):Target|null{
  const state=port.getState(),tab=tabOf(state,id),source=captureEditSource(state,id,view);
  return tab&&source&&admitted(state,source)&&prepareEditInput(tab.buffer,{start:0,end:0,direction:'none'})?{tab,source}:null;
 }
 function ledger(t:Target):Ledger{
  const id=t.tab.docId;let item=ledgers.get(id);
  if(!item||!verifyOwnership(item.owner,port.getState()).owned)item={owner:{...t.source.owner,groupId:null},history:createEditHistory(t.tab.buffer)};
  ledgers.delete(id);ledgers.set(id,item);
  while(ledgers.size>MAX_HISTORY_DOCUMENTS){const first=ledgers.keys().next().value;if(first===undefined)break;ledgers.delete(first);}
  return item;
 }
 const off=port.subscribe((before,after,action)=>{
  // Observe every synchronous commit, including ABA hidden by React batching.
  if(pending&&(!admitted(after,pending.target.source)||tabOf(after,pending.target.tab.docId)?.buffer!==pending.before.text))pending=null;
  if(active&&!admitted(after,active.source))active.invalid=true;
  for(const [id,owner] of claimed)if(!verifyOwnership(owner,after).owned)claimed.delete(id);
  for(const [id,item] of ledgers){
   if(!verifyOwnership(item.owner,after).owned){ledgers.delete(id);if(active?.ledger===item)active.invalid=true;continue;}
   const a=tabOf(before,id),b=tabOf(after,id);
   if(!a||!b||a.buffer===b.buffer)continue;
   if(active?.ledger===item){
    // Even an unconfirmed managed mutation can invalidate native history.
    claimed.set(id,item.owner);
    if(!active.invalid&&action.type==='EDIT_DOC'&&action.docId===id&&action.text===b.buffer&&++active.changes===1)continue;
    active.invalid=true;
   }
   item.history.reset(b.buffer);
  }
 });
 function capture(id:string,view:string,selection:DocumentSelection):object|null{
  pending=null;if(disposed||active)return null;
  const t=target(id,view),input=t&&prepareEditInput(t.tab.buffer,selection);
  if(!t||!input)return null;
  const ticket=Object.freeze({});
  pending={ticket,target:t,before:{text:input.text,selection:input.selection}};return ticket;
 }
 /** Synchronously wrap the existing edit port OR trusted command bridge.
  * A callback result alone is not evidence: exactly one observed EDIT_DOC
  * and the final authoritative buffer must agree. Never retry.
  */
 function run(ticket:object,operation:(source:EditSource)=>EditSnapshot|null):EditorHistoryResult{
  if(!pending||pending.ticket!==ticket||disposed||active)return {status:'stale'};
  const intent=pending;pending=null;
  const {target:t,before}=intent,id=t.tab.docId;
  if(!admitted(port.getState(),t.source)||tabOf(port.getState(),id)?.buffer!==before.text)return {status:'stale'};
  const item=ledger(t),tx:Transaction={source:t.source,ledger:item,changes:0,invalid:false};active=tx;
  let result:EditSnapshot|null=null,threw=false;
  try{result=operation(t.source);}catch{threw=true;}finally{active=null;}
  const state=port.getState(),now=tabOf(state,id);
  if(tx.invalid||!admitted(state,t.source)||ledgers.get(id)!==item||!now){if(now&&ledgers.get(id)===item)item.history.reset(now.buffer);return {status:'unconfirmed'};}
  const output=result&&prepareEditInput(result.text,result.selection);
  if(!threw&&output&&output.text===before.text&&now.buffer===before.text&&tx.changes===0)return {status:'unchanged',selection:output.selection};
  if(tx.changes===0&&now.buffer===before.text)return {status:'declined'};
  if(threw||!output||tx.changes!==1||now.buffer!==output.text){item.history.reset(now.buffer);return {status:'unconfirmed'};}
  if(item.history.record(before,{text:output.text,selection:output.selection},now.buffer)!=='recorded')return {status:'unconfirmed'};
  return {status:'applied',selection:output.selection};
 }
 function commit(ticket:object,after:EditSnapshot):EditorHistoryResult{
  const next=prepareEditInput(after.text,after.selection);
  if(!next){if(pending?.ticket===ticket)pending=null;return {status:'denied'};}
  return run(ticket,source=>{
   if(tabOf(port.getState(),source.owner.docId)?.buffer!==next.text)port.editDoc(source.owner.docId,next.text,source);
   return {text:next.text,selection:next.selection};
  });
 }
 /** Native history must not take over after an observed managed mutation. */
 function claims(id:string):boolean{
  const owner=claimed.get(id);
  return !disposed&&!!owner&&verifyOwnership(owner,port.getState()).owned;
 }
 // Availability covers both directions while either stack exists; an empty
 // direction must not silently switch to an older native browser stack.
 function owns(id:string,view:string):boolean{
  if(disposed||active)return false;
  const t=target(id,view),item=ledgers.get(id);
  if(!t||!item||!verifyOwnership(item.owner,port.getState()).owned)return false;
  const info=item.history.inspect();
  return info.tracked&&(info.undo>0||info.redo>0);
 }
 function move(id:string,view:string,direction:'undo'|'redo'):EditorHistoryResult{
  pending=null;if(disposed||active)return {status:'denied'};
  const t=target(id,view);if(!t)return {status:'denied'};
  const item=ledgers.get(id);if(!item)return {status:'empty'};
  const plan=item.history.prepare(direction,t.tab.buffer);if(!plan)return {status:'empty'};
  const tx:Transaction={source:t.source,ledger:item,changes:0,invalid:false};active=tx;
  let threw=false;try{port.editDoc(id,plan.snapshot.text,t.source);}catch{threw=true;}finally{active=null;}
  const state=port.getState(),now=tabOf(state,id);
  if(threw||tx.invalid||!now||!admitted(state,t.source)||ledgers.get(id)!==item||tx.changes>1){
   if(now&&ledgers.get(id)===item)item.history.reset(now.buffer);
   return {status:'unconfirmed'};
  }
  if(tx.changes===0&&now.buffer===t.tab.buffer){item.history.complete(plan.ticket,now.buffer);return {status:'declined'};}
  if(tx.changes!==1||item.history.complete(plan.ticket,now.buffer)!=='applied'){item.history.reset(now.buffer);return {status:'unconfirmed'};}
  ledgers.delete(id);ledgers.set(id,item);
  // Selection belongs to this invocation's admitted view, not the prior view.
  return {status:'applied',selection:plan.snapshot.selection};
 }
 return Object.freeze({capture,run,commit,move,owns,claims,
  isPending(ticket:object){return !disposed&&pending?.ticket===ticket;},
  cancel(ticket:object){if(pending?.ticket===ticket)pending=null;},
  inspect(id:string){return ledgers.get(id)?.history.inspect()??null;},
  count:()=>ledgers.size,
  dispose(){if(!disposed){disposed=true;pending=null;if(active)active.invalid=true;ledgers.clear();claimed.clear();off();}}
 });
}
