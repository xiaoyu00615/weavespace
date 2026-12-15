/** Presentation only: no execution, DOM, or format-specific cases. */
import type {DocumentToolCommand,DocumentToolsContext,DocumentToolsContribution} from '../contracts/document-tools.ts';
import {documentToolKey,isDocumentToolAvailable} from './registry.ts';
import {createDefaultDocumentHelp,projectDocumentHelp,type ToolHelpItem} from './help.ts';

export interface ToolItem{
 readonly key:string;
 readonly owner:string;
 readonly command:DocumentToolCommand;
 readonly eligible:boolean;
}
export interface ToolMenu{
 readonly key:string;
 readonly label:string;
 readonly order:number;
 readonly groups:readonly (readonly ToolItem[])[];
}
export interface ToolGroup{
 readonly key:string;
 readonly label:string;
 readonly order:number;
 readonly items:readonly ToolItem[];
}
export interface DocumentToolPresentation{
 readonly menus:readonly ToolMenu[];
 readonly top:readonly ToolGroup[];
 readonly help?:readonly ToolHelpItem[];
}
function sorted<T extends {key:string;order:number}>(items:T[]):readonly T[]{
 return Object.freeze(items.sort((a,b)=>a.order-b.order||(a.key<b.key?-1:a.key>b.key?1:0)));
}
export function projectDocumentTools(contributions:readonly DocumentToolsContribution[],context:DocumentToolsContext):DocumentToolPresentation{
 const menus:ToolMenu[]=[],top:ToolGroup[]=[];
 for(const {owner,bundle} of contributions){
  const items=new Map(bundle.commands.map(command=>[command.id,Object.freeze({key:documentToolKey(owner,command.id),owner,command,eligible:isDocumentToolAvailable(command,context)})]));
  const refs=(ids:readonly string[])=>Object.freeze(ids.flatMap(id=>{const item=items.get(id);return item?[item]:[];}));
  for(const menu of bundle.menus??[]){
   const groups=Object.freeze(menu.groups.map(refs).filter(g=>g.length));
   if(groups.length)menus.push(Object.freeze({key:documentToolKey(owner,menu.id),label:menu.label,order:menu.order,groups}));
  }
  for(const group of bundle.toolbars??[]){
   if(group.placement!=='top')continue;
   const commands=refs(group.commands);
   if(commands.length)top.push(Object.freeze({key:documentToolKey(owner,group.id),label:group.label,order:group.order,items:commands}));
  }
 }
 const covered=new Set(menus.flatMap(menu=>menu.groups.flatMap(group=>group.map(item=>item.key))));
 for(const group of top){
  const remaining=group.items.filter(item=>!covered.has(item.key));
  if(!remaining.length)continue;
  menus.push(Object.freeze({key:group.key+':menu',label:group.label,order:group.order,groups:Object.freeze([Object.freeze(remaining)])}));
  for(const item of remaining)covered.add(item.key);
 }
 const help=projectDocumentHelp(contributions,context);
 return Object.freeze({menus:sorted(menus),top:sorted(top),help:help.length?help:createDefaultDocumentHelp(context)});
}
// Shared sizing contract: 88px slot, 4px intra-group gap, 8px group
// spacing, 76px overflow trigger. Keep a whole group together.
export const TOOL_SLOT=88,TOOL_GAP=4,GROUP_GAP=8,OVERFLOW_SLOT=76;
const groupWidth=(g:ToolGroup)=>g.items.length*TOOL_SLOT+Math.max(0,g.items.length-1)*TOOL_GAP;
export function partitionDocumentToolbar(groups:readonly ToolGroup[],width:number){
 const available=Number.isFinite(width)?Math.max(0,Math.floor(width)):0;
 const total=groups.reduce((n,g,i)=>n+groupWidth(g)+(i?GROUP_GAP:0),0);
 if(total<=available)return {visible:groups,overflow:[] as readonly ToolGroup[]};
 const budget=Math.max(0,available-OVERFLOW_SLOT-GROUP_GAP);
 let used=0,count=0;
 for(const group of groups){
  const cost=groupWidth(group)+(count?GROUP_GAP:0);
  if(used+cost>budget)break;
  used+=cost;count++;
 }
 return {visible:groups.slice(0,count),overflow:groups.slice(count)};
}
