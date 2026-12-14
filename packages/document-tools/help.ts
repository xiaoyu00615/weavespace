import type {DocumentToolHelp,DocumentToolsContribution} from '../contracts/document-tools.ts';
import {documentToolKey} from './registry.ts';
export interface ToolHelpItem{
 readonly key:string;
 readonly owner:string;
 readonly entry:DocumentToolHelp;
}
/** Project only already validated owner-local descriptors, never document contents. */
export function projectDocumentHelp(contributions:readonly DocumentToolsContribution[]):readonly ToolHelpItem[]{
 return Object.freeze(contributions.flatMap(({owner,bundle})=>(bundle.help??[]).map(entry=>Object.freeze({key:documentToolKey(owner,entry.id),owner,entry}))));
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
