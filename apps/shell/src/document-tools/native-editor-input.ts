/** Native input recorder. DOM-independent; history is optional, normal editing
 * is not. An untracked input uses the original source-aware edit port exactly
 * once. A controller that attempted an edit is never retried by the adapter.
 */
import type {DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
import {captureTextareaSelection,textareaValue} from '../../../../packages/document-tools/textarea-selection.ts';
import {reconcileNativeTextareaInput} from '../../../../packages/document-tools/native-input-text.ts';
import type {EditSource} from '../state/edit-source.ts';
import type {createEditorHistoryController} from './editor-history-controller.ts';
type History=ReturnType<typeof createEditorHistoryController>;
export interface NativeTextSnapshot{
 readonly value:string;
 readonly selection:DocumentSelection;
}
interface Origin{readonly text:string;readonly source:EditSource}
interface Port{
 read():Origin|null;
 history():History|null;
 edit(text:string,source:EditSource):void;
}
interface Pending{
 readonly origin:Origin;
 readonly inputType:string;
 readonly history:History|null;
 readonly ticket:object|null;
 readonly staleDom:boolean;
}
function sameOrigin(a:Origin,b:Origin):boolean{
 const x=a.source.owner,y=b.source.owner;
 return a.text===b.text&&x.docId===y.docId&&x.lifecycle===y.lifecycle&&x.projectId===y.projectId&&x.sessionId===y.sessionId&&x.mode===y.mode&&x.workspaceMode===y.workspaceMode&&x.workspaceKey===y.workspaceKey&&x.groupId===y.groupId
 &&a.source.instance.viewInstanceId===b.source.instance.viewInstanceId&&a.source.instance.hostViewId===b.source.instance.hostViewId
 &&(a.source.instance.hostViewId!==null||a.source.instance===b.source.instance);
}
const nativeHistory=(type:string)=>type==='historyUndo'||type==='historyRedo';
export function createNativeEditorInput(port:Port){
 let pending:Pending|null=null,composing=false,blurredComposition=false,compositionEpoch=0,rejectNext=false;
 function startComposition(){if(!composing)compositionEpoch++;composing=true;blurredComposition=false;}
 function endComposition(){composing=false;blurredComposition=false;}
 // A committed render is evidence for input-only events, not authority to write.
 let rendered:Origin|null=null;
 function observe(){
  const now=port.read();
  if(rendered&&(!now||!sameOrigin(rendered,now)))rendered=null;
  if(pending&&(!now||!sameOrigin(pending.origin,now)))invalidate();
 }
 function markRendered(text:string){
  const now=port.read();rendered=now&&now.text===text?now:null;
 }
 function clear(){
  if(pending?.ticket)pending.history?.cancel(pending.ticket);
  pending=null;
 }
 // Retain a tombstone until the next input or fresh beforeinput. Merely
 // dropping a stale capture would reopen the input-only fallback.
 function invalidate(){if(pending){clear();rejectNext=true;}}
 function beforeInput(dom:NativeTextSnapshot,inputType:string,isComposing:boolean){
  clear();rejectNext=false;
  if(isComposing)startComposition();
  else if(blurredComposition&&!inputType.includes('Composition'))endComposition();
  const origin=port.read();if(!origin){rejectNext=true;return;}
  const history=port.history();
  const selection=captureTextareaSelection(origin.text,dom.value,dom.selection,composing||isComposing||nativeHistory(inputType));
  const ticket=selection&&history?history.capture(origin.source.owner.docId,origin.source.instance.viewInstanceId,selection):null;
  pending={origin,inputType,history,ticket,staleDom:textareaValue(origin.text)!==dom.value};
 }
 function input(dom:NativeTextSnapshot,inputType:string,isComposing:boolean):'recorded'|'native'|'ignored'|'unconfirmed'{
  if(isComposing)startComposition();
  const previous=pending,denied=rejectNext;pending=null;rejectNext=false;
  const cancel=()=>{if(previous?.ticket)previous.history?.cancel(previous.ticket);};
  const origin=port.read();if(!origin||denied){cancel();return 'ignored';}
  if(!previous&&(!rendered||!sameOrigin(rendered,origin))){cancel();return 'ignored';}
  // If an actual beforeinput was captured, never apply it to another document
  // or overwrite a newer buffer that arrived between the two DOM events.
  if(previous&&(previous.staleDom||!sameOrigin(previous.origin,origin))){cancel();return 'ignored';}
  // No native fallback after a managed mutation, even if its ledger is empty.
  if((nativeHistory(inputType)||previous&&nativeHistory(previous.inputType))&&port.history()?.claims(origin.source.owner.docId)){cancel();return 'ignored';}
  if(previous?.ticket&&(!previous.history||previous.history!==port.history()||!previous.history.isPending(previous.ticket)||previous.inputType!==inputType)){cancel();return 'ignored';}
  const text=reconcileNativeTextareaInput(origin.text,dom.value,dom.selection.start);
  if(text===origin.text){cancel();return 'ignored';}
  const selection=captureTextareaSelection(text,dom.value,dom.selection,composing||isComposing||nativeHistory(inputType));
  if(previous?.ticket&&previous.history&&previous.history===port.history()&&previous.inputType===inputType&&selection){
   const result=previous.history.commit(previous.ticket,{text,selection});
   return result.status==='applied'?'recorded':'unconfirmed';
  }
  // No trustworthy before/after selection (IME, synthetic input, oversized
  // text, unbound view, native undo, etc.): preserve existing edit behavior.
  cancel();port.edit(text,origin.source);return 'native';
 }
 return Object.freeze({beforeInput,input,clear,observe,markRendered,isComposing:()=>composing,compositionEpoch:()=>compositionEpoch,
  compositionStart(){invalidate();startComposition();},
  // Preserve a pending final composition beforeinput until its input arrives.
  compositionEnd(){endComposition();},
  blur(){invalidate();rendered=null;if(composing)blurredComposition=true;}
 });
}
