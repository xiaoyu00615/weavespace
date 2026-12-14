import {useLayoutEffect,useMemo,type ChangeEvent} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
import {useDocumentActions} from '../state/DocumentActionsContext';
import {captureEditSource,admitsEditSource} from '../state/edit-source.ts';
import {useEditorHistoryAccess} from './EditorHistoryContext';
import {createNativeEditorInput,type NativeTextSnapshot} from './native-editor-input.ts';

function snapshot(node:HTMLTextAreaElement):NativeTextSnapshot{
 return {value:node.value,selection:{start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection??'none'}};
}
/** Thin React adapter. Never use stale render buffer for an authoritative edit. */
export function useNativeEditorInput(docId:string,viewInstanceId:string){
 const {state,getState}=useWorkspace(),actions=useDocumentActions(),history=useEditorHistoryAccess();
 const lifecycle=state.docLifecycle[docId],mode=state.mode,workspaceMode=state.workspaceMode,workspaceKey=state.workspaceKey;
 const input=useMemo(()=>createNativeEditorInput({
  history,
  read(){
   const s=getState();
   if(s.docLifecycle[docId]!==lifecycle||s.mode!==mode||s.workspaceMode!==workspaceMode||s.workspaceKey!==workspaceKey)return null;
   const tab=s.tabs.find(t=>t.docId===docId),source=captureEditSource(s,docId,viewInstanceId);
   if(!tab||tab.saving||!source||!admitsEditSource(s,docId,source,'edit'))return null;
   return {text:tab.buffer,source};
  },
  edit(text,source){actions.editDoc(docId,text,source);}
 }),[docId,viewInstanceId,lifecycle,mode,workspaceMode,workspaceKey,getState,actions,history]);
 useLayoutEffect(()=>()=>input.blur(),[input]);
 return {
  onNativeBeforeInput(event:InputEvent){
   if(event.defaultPrevented||!(event.currentTarget instanceof HTMLTextAreaElement))return;
   input.beforeInput(snapshot(event.currentTarget),event.inputType,event.isComposing);
  },
  onChange(event:ChangeEvent<HTMLTextAreaElement>){
   const native=event.nativeEvent as InputEvent;
   input.input(snapshot(event.currentTarget),native.inputType??'',native.isComposing===true);
  },
  onCompositionStart:input.compositionStart,
  onCompositionEnd:input.compositionEnd,
  onBlur:input.blur
 };
}
