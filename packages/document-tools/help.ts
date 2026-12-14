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
