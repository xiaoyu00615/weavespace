import {useLayoutEffect,useRef} from 'react';
import {flushSync} from 'react-dom';
import {useWorkspace} from '../state/WorkspaceContext';
import {useDocumentActions} from '../state/DocumentActionsContext';
import {useCapabilities} from '../capabilities/CapabilityContext';
import type {DocTab} from '../state/types.ts';
import {collectDocumentTools,isDocumentToolAvailable,documentToolKey} from '../../../../packages/document-tools/registry.ts';
import type {ToolItem} from '../../../../packages/document-tools/presentation.ts';
import {captureTextareaSelection,restoreTextareaSelection} from '../../../../packages/document-tools/textarea-selection.ts';
import {DOCUMENT_EDIT_MAX_LENGTH} from '../../../../packages/contracts/document-edit-command.ts';
import {focusedDocumentTools} from './focused-document-tools.ts';
import {createDocumentEditBridge,resolveTrustedDocumentEdit} from './edit-command-bridge.ts';
import {TRUSTED_DOCUMENT_EDIT_OWNERS} from './trusted-edit-owners.ts';
import {useEditorHistoryAccess} from './EditorHistoryContext';
import {findEditorToolHandle} from './editor-tool-handles.ts';
import {runDocumentToolEdit} from './run-document-tool-edit.ts';
import {resolveFormatShortcut} from './format-shortcut.ts';
import type {DocumentShortcutEvent} from '../../../../packages/document-tools/shortcut-policy.ts';

function modalOpen(){
 return Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]:not(dialog)')).some(n=>n.getClientRects().length>0&&!n.closest('[hidden],[inert]')&&getComputedStyle(n).visibility!=='hidden');
}
export function useDocumentToolExecution(blocked:boolean,identity:string|null,knownText:(tab:DocTab)=>boolean){
 const {getState,subscribe}=useWorkspace(),actions=useDocumentActions();
 const {registry,ready}=useCapabilities(),history=useEditorHistoryAccess();
 const current=useRef({blocked,identity,knownText,ready,actions});
 useLayoutEffect(()=>{current.current={blocked,identity,knownText,ready,actions};});
 function target(){
  const c=current.current;
  if(!c.ready||c.blocked)return null;
  const t=focusedDocumentTools(getState(),false,c.knownText);
  return t&&t.identity===c.identity?t:null;
 }
 function eligible(item:ToolItem,render=false){
  const t=render?focusedDocumentTools(getState(),blocked||!ready,knownText):target();
  if(render&&t?.identity!==identity)return false;
  if(!t||item.command.kind!=='edit'||!t.context.writable)return false;
  const tab=getState().tabs.find(x=>x.docId===t.docId);
  if(!tab||tab.buffer.length>DOCUMENT_EDIT_MAX_LENGTH)return false;
  const cmd=collectDocumentTools(registry.runtime,t.context).find(x=>x.owner===item.owner)?.bundle.commands.find(x=>x.id===item.command.id);
  return !!cmd&&cmd.kind==='edit'&&isDocumentToolAvailable(cmd,t.context)&&!!resolveTrustedDocumentEdit(registry.runtime,TRUSTED_DOCUMENT_EDIT_OWNERS,item.owner,cmd.id);
 }
 function invoke(item:ToolItem){
  if(!eligible(item)||modalOpen())return;
  const t=target(),h=history();if(!t||!h)return;
  const editor=findEditorToolHandle(t.docId,t.viewInstanceId);
  const buffer=()=>getState().tabs.find(x=>x.docId===t.docId)?.buffer??null;
  const text=buffer();
  if(!editor||editor.node.disabled||editor.node.readOnly||editor.composing()||text===null)return;
  const selection=captureTextareaSelection(text,editor.node.value,editor.selection(),editor.composing());
  if(!selection)return;
  const bridge=createDocumentEditBridge({runtime:registry.runtime,trustedOwners:TRUSTED_DOCUMENT_EDIT_OWNERS,getState,subscribe,
   contextFor:(_s,tab)=>{const fresh=target();return fresh?.docId===tab.docId?{context:fresh.context}:null;},
   editDoc:(id,value,source)=>current.current.actions.editDoc(id,value,source)});
  try{
   const result=flushSync(()=>runDocumentToolEdit({bridge,history:h,readBuffer:buffer},{owner:item.owner,commandId:item.command.id,docId:t.docId,viewInstanceId:t.viewInstanceId,selection}));
   if(result.status!=='applied'&&result.status!=='unchanged')return;
   const after=target(),newText=buffer();
   if(after?.identity!==t.identity||newText===null||modalOpen()||findEditorToolHandle(t.docId,t.viewInstanceId)!==editor||editor.composing())return;
   const dom=restoreTextareaSelection(newText,editor.node.value,result.selection,false);
   if(!dom)return;
   editor.node.focus({preventScroll:true});
   // Focus itself can change workspace state; re-admit the original identity.
   if(target()?.identity===t.identity&&findEditorToolHandle(t.docId,t.viewInstanceId)===editor&&buffer()===newText)
    editor.node.setSelectionRange(dom.start,dom.end,dom.direction);
  }finally{bridge.dispose();}
 }
 function shortcut(event:DocumentShortcutEvent,node:HTMLTextAreaElement,cancelable:boolean,consume:()=>void){
  if(!cancelable||event.defaultPrevented||event.isComposing||event.keyCode===229||!(event.ctrlKey||event.metaKey)||!['b','i'].includes(event.key.toLowerCase()))return;
  const t=target();if(!t)return;
  const editor=findEditorToolHandle(t.docId,t.viewInstanceId),tab=getState().tabs.find(x=>x.docId===t.docId);
  if(!editor||editor.node!==node||document.activeElement!==node||node.disabled||node.readOnly||!tab||editor.composing()||modalOpen())return;
  if(!captureTextareaSelection(tab.buffer,node.value,editor.selection(),false))return;
  const items=collectDocumentTools(registry.runtime,t.context).flatMap(({owner,bundle})=>bundle.commands.map(command=>({key:documentToolKey(owner,command.id),owner,command,eligible:isDocumentToolAvailable(command,t.context)})));
  const item=resolveFormatShortcut(event,items,i=>eligible(i),{editorTarget:true,modalOpen:false,composing:false,cancelable});
  if(item&&history()){consume();invoke(item);}
 }
 return {canInvoke:(item:ToolItem)=>eligible(item,true),invoke,shortcut};
}
