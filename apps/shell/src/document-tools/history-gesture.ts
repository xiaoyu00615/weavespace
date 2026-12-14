/** Pure local history gesture arbitration. No DOM or global listeners.
 * A consumed gesture never also runs native history, even on refusal or
 * an empty direction. A noncancelable gesture cannot execute managed history.
 */
import {resolveDocumentShortcut,type DocumentShortcutEvent} from '../../../../packages/document-tools/shortcut-policy.ts';
type Direction='undo'|'redo';
export interface HistoryGestureContext{
 readonly editorTarget:boolean;
 readonly modalOpen:boolean;
 readonly composing:boolean;
 readonly managedHistory:boolean;
 readonly cancelable:boolean;
}
export function keyboardHistory(event:DocumentShortcutEvent,context:HistoryGestureContext):Direction|null{
 if(!context.cancelable)return null;
 const result=resolveDocumentShortcut(event,[],context);
 return result.kind==='history'?result.direction:null;
}
export function beforeInputHistory(inputType:string,event:{defaultPrevented:boolean;isComposing:boolean},context:HistoryGestureContext):Direction|null{
 if(!context.cancelable||!context.editorTarget||context.modalOpen||context.composing||!context.managedHistory||event.defaultPrevented||event.isComposing)return null;
 return inputType==='historyUndo'?'undo':inputType==='historyRedo'?'redo':null;
}
