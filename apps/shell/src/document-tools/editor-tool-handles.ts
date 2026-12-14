/** Real editor handles, registered by the mounted textarea, never by plugins.
 * Weak keys avoid a second lifetime or cross-workspace lookup cache.
 */
import type {DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
export interface EditorToolHandle{
 readonly docId:string;
 readonly viewInstanceId:string;
 readonly node:HTMLTextAreaElement;
 composing():boolean;
 compositionEpoch():number;
 selection():DocumentSelection;
}
const handles=new WeakMap<HTMLTextAreaElement,EditorToolHandle>();
export function registerEditorToolHandle(handle:EditorToolHandle){
 handles.set(handle.node,handle);
 return ()=>{if(handles.get(handle.node)===handle)handles.delete(handle.node);};
}
export function findEditorToolHandle(docId:string,viewInstanceId:string):EditorToolHandle|null{
 const matches=Array.from(document.querySelectorAll<HTMLTextAreaElement>('.editor__area')).flatMap(node=>{
  const h=handles.get(node);
  return h&&h.docId===docId&&h.viewInstanceId===viewInstanceId&&node.isConnected&&node.getClientRects().length>0&&!node.closest('[hidden],[inert]')?[h]:[];
 });
 return matches.length===1?matches[0]:null;
}
