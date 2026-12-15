import type {DocumentToolHelp,DocumentToolsContribution,DocumentToolsContext} from '../contracts/document-tools.ts';
import {documentToolKey,isDocumentToolAvailable} from './registry.ts';
import type {ToolItem} from './presentation.ts';
export interface ToolHelpItem{
 readonly key:string;
 readonly owner:string;
 readonly entry:DocumentToolHelp;
 readonly action?:ToolItem;
}
/** Project only already validated owner-local descriptors, never document contents. */
function actionFor(contribution:DocumentToolsContribution,entry:DocumentToolHelp,context:DocumentToolsContext):ToolItem|undefined{
 const command=contribution.bundle.commands.find(c=>c.id===entry.insertCommand&&c.kind==='edit');
 return command&&entry.example!==undefined?Object.freeze({key:documentToolKey(contribution.owner,command.id),owner:contribution.owner,command,eligible:isDocumentToolAvailable(command,context)}):undefined;
}
export function projectDocumentHelp(contributions:readonly DocumentToolsContribution[],context:DocumentToolsContext):readonly ToolHelpItem[]{
 return Object.freeze(contributions.flatMap(contribution=>(contribution.bundle.help??[]).map(entry=>{
  const action=actionFor(contribution,entry,context);
  return Object.freeze({key:documentToolKey(contribution.owner,entry.id),owner:contribution.owner,entry,...(action?{action}:{})});
 })));
}
/** Re-resolve the same owner-local entry against fresh, validated contributions.
 * The displayed example is never executable source or a patch. */
export function resolveDocumentHelpAction(contributions:readonly DocumentToolsContribution[],context:DocumentToolsContext,item:ToolHelpItem):ToolItem|null{
 const c=contributions.find(x=>x.owner===item.owner),entry=c?.bundle.help?.find(h=>h.id===item.entry.id);
 if(!c||!entry||item.key!==documentToolKey(c.owner,entry.id)||entry.title!==item.entry.title||entry.body!==item.entry.body||entry.example!==item.entry.example||entry.insertCommand!==item.entry.insertCommand)return null;
 const action=actionFor(c,entry,context);
 return action?.eligible?action:null;
}
/** Bounded offline literal search. No regex supplied by the user, no network. */
export function searchDocumentHelp(items:readonly ToolHelpItem[],query:string):readonly ToolHelpItem[]{
 const terms=query.slice(0,256).trim().toLowerCase().split(/\s+/).filter(Boolean);
 if(!terms.length)return items;
 return items.filter(({entry})=>{
  const haystack=[entry.title,entry.body,entry.example??''].join('\n').toLowerCase();
  return terms.every(term=>haystack.includes(term));
 });
}


/** A safe offline fallback for extensions without an active help contribution.
 * Unknown extensions are never promoted to editable text by this presentation. */
export function createDefaultDocumentHelp(context:DocumentToolsContext):readonly ToolHelpItem[]{
 const extension=context.extension||'（无扩展名）';
 const withoutFormatTools=context.kind==='binary';
 const preview=context.mode==='preview';
 const entry=Object.freeze({
  id:'general',
  title:withoutFormatTools?'格式工具说明':'文件使用说明',
  body:withoutFormatTools
   ?'扩展名 '+extension+' 当前没有可用的专属格式工具。此工具栏不提供格式编辑命令；文件能否在主编辑器中编辑，取决于当前打开模式及权限状态。工具栏不会猜测语法或自动改写内容。'
   :preview
    ?'扩展名 '+extension+' 当前没有已注册的专属编辑命令。此时处于预览模式；切换至源码模式后，是否可以编辑仍由当前权限决定。工具栏不会猜测语法或自动改写内容。'
    :context.writable
     ?'扩展名 '+extension+' 当前没有已注册的专属编辑命令。你仍可在源码编辑区直接编辑，并使用 WeaveSpace 的撤销、重做和保存功能；工具栏不会猜测语法或自动改写内容。'
     :'扩展名 '+extension+' 当前没有已注册的专属编辑命令。当前上下文不提供可写的格式命令；源码编辑与保存由主编辑器的打开模式及权限决定。工具栏不会猜测语法或自动改写内容。',
  example:withoutFormatTools?'无专属格式工具 · 编辑能力由主编辑器与权限决定':preview?'预览模式 → 切换至源码模式':context.writable?'直接编辑源码 · 使用 Ctrl+S 保存':'源码编辑与保存 · 由当前权限决定',
 });
 return Object.freeze([Object.freeze({
  key:documentToolKey('weavespace.core','general'),
  owner:'weavespace.core',
  entry,
 })]);
}
