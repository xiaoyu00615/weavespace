import type { PrimaryPageCapability } from '../../../../packages/contracts/types.ts';
import type { PluginRuntime } from '../../../../packages/plugin-runtime/index.ts';
import type { CoreNavKey, NavKey, PluginNavKey } from '../state/types.ts';

export const PRIMARY_PAGE_CAPABILITY = 'workspace.primary-page';
const CORE_NAV: readonly CoreNavKey[] = ['projects','plugins','trash','diagnostics'];
export interface PrimaryPageContribution extends PrimaryPageCapability { readonly owner:string; readonly key:PluginNavKey }
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
export function isCoreNavKey(key:string):key is CoreNavKey {return CORE_NAV.some(k=>k===key);}
export function persistableNavKey(requested:string):CoreNavKey {return isCoreNavKey(requested)?requested:'projects';}
export function resolvePrimaryNavKey(pages:readonly {key:string}[],requested:string):NavKey {
 if(isCoreNavKey(requested))return requested;
 return /^plugin:[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/.test(requested)&&pages.some(p=>p.key===requested)?requested as PluginNavKey:'projects';
}
export function collectPrimaryPages(runtime:RuntimePort):readonly PrimaryPageContribution[]{
 const pages:PrimaryPageContribution[]=[];
 for(const provider of runtime.providersOf(PRIMARY_PAGE_CAPABILITY)){
  if(provider.status!=='ACTIVE'||!provider.capabilities.includes(PRIMARY_PAGE_CAPABILITY))continue;
  const owner=provider.pluginId;
  try{
   const r=runtime.resolveCapability<unknown>(PRIMARY_PAGE_CAPABILITY,{preferPluginId:owner});
   if(!r.ok||r.capability!==PRIMARY_PAGE_CAPABILITY||r.provider.pluginId!==owner||r.provider.status!=='ACTIVE'||!r.provider.capabilities.includes(PRIMARY_PAGE_CAPABILITY))continue;
   if(!r.value||typeof r.value!=='object'||Array.isArray(r.value))continue;
   const {id,title,position,order,apiVersion,iconPath,render}=r.value as Partial<PrimaryPageCapability>;
   if(typeof id!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(id)||typeof title!=='string'||!title.trim()||title.trim().length>32||
      (position!=='top'&&position!=='bottom')||typeof order!=='number'||!Number.isInteger(order)||order< -100||order>100||apiVersion!==1||typeof render!=='function')continue;
   if(iconPath!==undefined&&(typeof iconPath!=='string'||iconPath.length>512||!/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9., +\-]*$/.test(iconPath)))continue;
   const key:PluginNavKey=`plugin:${owner}:${id}`;
   pages.push(Object.freeze({key,owner,id,title:title.trim(),position,order,apiVersion,render,...(iconPath?{iconPath}:{})}));
  }catch{/* Isolate malformed contributions, never borrow another owner's page. */}
 }
 return Object.freeze(pages.sort((a,b)=>(a.position===b.position?0:a.position==='top'?-1:1)||a.order-b.order||(a.key<b.key?-1:a.key>b.key?1:0)));
}
export function renderPrimaryPageSafely(page:Pick<PrimaryPageContribution,'render'>):{ok:true;node:unknown}|{ok:false}{
 try{return {ok:true,node:page.render()};}catch{return {ok:false};}
}
