/** One trusted command transaction, using the same history as native typing. */
import type {DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
import type {createDocumentEditBridge,EditCommandResult} from './edit-command-bridge.ts';
import type {createEditorHistoryController,EditorHistoryResult} from './editor-history-controller.ts';
type Bridge=ReturnType<typeof createDocumentEditBridge>;
type History=ReturnType<typeof createEditorHistoryController>;
export function runDocumentToolEdit(port:{
 bridge:Bridge;
 history:History;
 readBuffer():string|null;
},request:{owner:string;commandId:string;docId:string;viewInstanceId:string;selection:DocumentSelection}):EditorHistoryResult{
 const ticket=port.bridge.capture(request.owner,request.commandId,request.selection);
 if(!ticket)return {status:'denied'};
 const historyTicket=port.history.capture(request.docId,request.viewInstanceId,request.selection);
 if(!historyTicket)return {status:'denied'};
 // Both captures precede the single synchronous edit. The history controller
 // independently observes the authoritative commit, even if a handler lies.
 return port.history.run(historyTicket,()=>{
  const result:EditCommandResult=port.bridge.execute(ticket);
  if(result.status!=='applied'&&result.status!=='unchanged')return null;
  const text=port.readBuffer();
  return text===null?null:{text,selection:result.selection};
 });
}
