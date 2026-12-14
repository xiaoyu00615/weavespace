import {useLayoutEffect,useMemo,useRef,type ChangeEvent,type KeyboardEvent} from 'react';
import {flushSync} from 'react-dom';
import {useWorkspace} from '../state/WorkspaceContext';
import {useDocumentActions} from '../state/DocumentActionsContext';
import {captureEditSource,admitsEditSource} from '../state/edit-source.ts';
import {useEditorHistoryAccess} from './EditorHistoryContext';
import {createNativeEditorInput,type NativeTextSnapshot} from './native-editor-input.ts';
import {captureTextareaSelection,restoreTextareaSelection,textareaValue} from '../../../../packages/document-tools/textarea-selection.ts';
import {keyboardHistory,beforeInputHistory,type HistoryGestureContext} from './history-gesture.ts';
import {registerEditorToolHandle} from './editor-tool-handles.ts';
import {useDocumentToolContext} from './DocumentToolContext';

function snapshot(node:HTMLTextAreaElement):NativeTextSnapshot{
 return {value:node.value,selection:{start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection??'none'}};
}
function modalOpen():boolean{
 return Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]:not(dialog)')).some(node=>
  node.getClientRects().length>0&&!node.closest('[hidden], [inert]')&&getComputedStyle(node).visibility!=='hidden');
}
/** Thin React adapter. Never use stale render buffer for an authoritative edit. */
export function useNativeEditorInput(docId:string,viewInstanceId:string){
 const {state,getState,subscribe}=useWorkspace(),actions=useDocumentActions(),history=useEditorHistoryAccess();
 const tools=useDocumentToolContext();
 const actionsRef=useRef(actions);
 useLayoutEffect(()=>{actionsRef.current=actions;},[actions]);
 const lifecycle=state.docLifecycle[docId],mode=state.mode,workspaceMode=state.workspaceMode,workspaceKey=state.workspaceKey;
 const binding=useMemo(()=>{
  function read(){
   const s=getState();
   if(s.docLifecycle[docId]!==lifecycle||s.mode!==mode||s.workspaceMode!==workspaceMode||s.workspaceKey!==workspaceKey)return null;
   const tab=s.tabs.find(t=>t.docId===docId),source=captureEditSource(s,docId,viewInstanceId);
   if(!tab||tab.saving||!source||s.focusedGroupId!==source.owner.groupId||!admitsEditSource(s,docId,source,'edit'))return null;
   return {text:tab.buffer,source};
  }
  const input=createNativeEditorInput({history,read,edit(text,source){actionsRef.current.editDoc(docId,text,source);}});
  return {read,input};
 },[docId,viewInstanceId,lifecycle,mode,workspaceMode,workspaceKey,getState,history]);
 const {input,read}=binding;
 const registerEditor=useMemo(()=>(node:HTMLTextAreaElement)=>registerEditorToolHandle({docId,viewInstanceId,node,composing:input.isComposing,compositionEpoch:input.compositionEpoch,selection:()=>snapshot(node).selection}),[docId,viewInstanceId,input]);
 useLayoutEffect(()=>{const stop=subscribe(()=>input.observe());return()=>{stop();input.blur();};},[input,subscribe]);
 // Only a completed React render may authorize an input without beforeinput.
 const renderedText=state.tabs.find(t=>t.docId===docId)?.buffer;
 useLayoutEffect(()=>{if(renderedText!==undefined)input.markRendered(renderedText);});
 function context(node:HTMLTextAreaElement,cancelable:boolean):HistoryGestureContext{
  const composing=input.isComposing();
  return {editorTarget:document.activeElement===node&&!node.disabled&&!node.readOnly,
   modalOpen:modalOpen(),composing,cancelable,
   managedHistory:history()?.claims(docId)===true};
 }
 function move(node:HTMLTextAreaElement,direction:'undo'|'redo'){
  const h=history();if(!h)return;
  input.clear();
  const origin=read(),dom=snapshot(node);
  if(!origin||!captureTextareaSelection(origin.text,dom.value,dom.selection,input.isComposing())||!h.owns(docId,viewInstanceId))return;
  // flush the controlled value before restoring the selection. Do not write
  // node.value, dispatch synthetic input, or restore into another pane.
  const expected=flushSync(()=>{
   const result=h.move(docId,viewInstanceId,direction);
   if(result.status!=='applied')return null;
   const origin=read();
   return origin?{text:origin.text,selection:result.selection,source:origin.source}:null;
  });
  if(!expected)return;
  const now=read();
  if(!now||now.text!==expected.text||now.source.instance.viewInstanceId!==expected.source.instance.viewInstanceId||
    now.source.owner.lifecycle!==expected.source.owner.lifecycle||document.activeElement!==node||!node.isConnected)return;
  const selection=restoreTextareaSelection(now.text,node.value,expected.selection,input.isComposing());
  if(selection)node.setSelectionRange(selection.start,selection.end,selection.direction);
 }
 return {
  registerEditor,
  onNativeBeforeInput(event:InputEvent){
   if(event.defaultPrevented||!(event.currentTarget instanceof HTMLTextAreaElement))return;
   const node=event.currentTarget;
   if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){
    const direction=beforeInputHistory(event.inputType,event,context(node,event.cancelable));
    if(direction){event.preventDefault();move(node,direction);return;}
    if(event.cancelable&&history()?.claims(docId)){event.preventDefault();input.clear();return;}
   }
   input.beforeInput(snapshot(node),event.inputType,event.isComposing);
  },
  onKeyDown(event:KeyboardEvent<HTMLTextAreaElement>){
   const node=event.currentTarget;
   const key={key:event.key,ctrlKey:event.ctrlKey,metaKey:event.metaKey,altKey:event.altKey,shiftKey:event.shiftKey,
    defaultPrevented:event.defaultPrevented,isComposing:event.nativeEvent.isComposing,keyCode:event.keyCode,repeat:event.repeat,altGraph:event.getModifierState('AltGraph')};
   const historyChord=(key.ctrlKey||key.metaKey)&&['z','y'].includes(key.key.toLowerCase());
   const direction=historyChord?keyboardHistory(key,context(node,event.cancelable)):null;
   if(direction){event.preventDefault();move(node,direction);return;}
   tools?.execution.shortcut(key,node,event.cancelable,()=>event.preventDefault());
  },
  onChange(event:ChangeEvent<HTMLTextAreaElement>){
   const native=event.nativeEvent as InputEvent;
   const node=event.currentTarget,type=native.inputType??'';
   const result=input.input(snapshot(node),type,native.isComposing===true);
   if(result==='ignored'){
    // Reconcile a rejected DOM mutation only in this still-admitted editor.
    const current=read();
    if(current&&node.isConnected&&node.value!==textareaValue(current.text)){
     const caret=Math.min(node.selectionStart,textareaValue(current.text).length);
     node.value=textareaValue(current.text);node.setSelectionRange(caret,caret);
    }
   }
  },
  onCompositionStart:input.compositionStart,
  onCompositionEnd:input.compositionEnd,
  onBlur:input.blur
 };
}
