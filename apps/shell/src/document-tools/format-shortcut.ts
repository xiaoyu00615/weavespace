/** Format shortcuts are candidates, not listeners. Both platforms share the
 * audited Ctrl/Meta+B/I policy. Conflicts include unavailable declarations. */
import {resolveDocumentShortcut,type DocumentShortcutEvent} from '../../../../packages/document-tools/shortcut-policy.ts';
import type {ToolItem} from '../../../../packages/document-tools/presentation.ts';
export function resolveFormatShortcut(event:DocumentShortcutEvent,items:readonly ToolItem[],available:(item:ToolItem)=>boolean,context:{editorTarget:boolean;modalOpen:boolean;composing:boolean;cancelable:boolean}):ToolItem|null{
 if(!context.cancelable)return null;
 const candidates=items.map(item=>({key:item.key,shortcut:event.metaKey&&!event.ctrlKey&&item.command.shortcut?.startsWith('Ctrl+')?item.command.shortcut.replace(/^Ctrl\+/,'Meta+'):item.command.shortcut,available:item.command.kind==='edit'&&item.eligible&&available(item)}));
 const decision=resolveDocumentShortcut(event,candidates,{...context,managedHistory:false});
 return decision.kind==='command'?items.find(i=>i.key===decision.key)??null:null;
}
