import type {PrimaryPageCapability} from '../../../../packages/contracts/types.ts';
import type {PluginRuntime} from '../../../../packages/plugin-runtime/index.ts';
import type {CoreNavKey,NavKey,PluginNavKey} from '../state/types.ts';
import {CORE_NAV,coreAliasForKey,comparePageIdentity,duplicateOwners,indexTrustedDescriptors,pageIdentity,parsePageDescriptor,samePageDescriptor,validPageOwner,type PrimaryPageIdentity,type TrustedPrimaryPageDescriptor} from './primary-page-descriptor.ts';

export const PRIMARY_PAGE_CAPABILITY='workspace.primary-page';
export interface PrimaryPageContribution extends PrimaryPageCapability,PrimaryPageIdentity {}
export type InstalledPrimaryPage=PrimaryPageIdentity;
export type {TrustedPrimaryPageDescriptor} from './primary-page-descriptor.ts';
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
export function isCoreNavKey(key:string):key is CoreNavKey{return CORE_NAV.some(k=>k===key);}
export function isMigratedCoreAlias(key:string):key is 'trash'|'diagnostics'{return key==='trash'||key==='diagnostics';}
export function persistableNavKey(requested:string):CoreNavKey{return isCoreNavKey(requested)?requested:'projects';}
/** Exact trusted alias projection, derived from active registry rows, never user preferences.
 * A duplicate canonical identity is ambiguous even if only one row claims the alias. */
export function findActiveCorePage<T extends {key:string;navKey?:NavKey}>(pages:readonly T[],alias:CoreNavKey):T|undefined{
 const matches=pages.filter(page=>coreAliasForKey(page.key)===alias);
 return matches.length===1&&matches[0].navKey===alias?matches[0]:undefined;
}
export function resolvePrimaryNavKey(pages:readonly {key:string;navKey?:NavKey}[],requested:string):NavKey{
 // Only migrated pages require exact trusted active identity. Preserve legacy routes.
 const alias=isCoreNavKey(requested)?requested:coreAliasForKey(requested);
 // The protected projects destination is always reachable; only the host's
 // exact active contribution may provide its business view.
 if(alias==='projects')return 'projects';
 // Keep the canonical manager route available even when its trusted page is missing;
 // Shell Core must render recovery instead of redirecting away or executing a spoof.
 if(alias==='plugins')return 'plugins';
 if(alias&&isMigratedCoreAlias(alias))return findActiveCorePage(pages,alias)?alias:'projects';
 if(isCoreNavKey(requested))return requested;
 if(!/^plugin:[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/.test(requested))return 'projects';
 const matches=pages.filter(p=>p.key===requested);
 if(matches.length!==1)return 'projects';
 const row=matches[0];
 return row.navKey&&row.navKey===coreAliasForKey(requested)?row.navKey:requested as PluginNavKey;
}
/** The optional metadata comes from the trusted composition root, not a capability
 * payload or user preference. Legacy V1 providers need no metadata. */
export function collectPrimaryPages(runtime:RuntimePort,trusted:readonly TrustedPrimaryPageDescriptor[]=[]):readonly PrimaryPageContribution[]{
 const pages:PrimaryPageContribution[]=[];
 const providers=runtime.providersOf(PRIMARY_PAGE_CAPABILITY);
 const duplicates=duplicateOwners(providers.map(p=>p.pluginId));
 const descriptors=indexTrustedDescriptors(trusted);
 for(const provider of providers){
  const owner=provider.pluginId;
  if(!validPageOwner(owner)||duplicates.has(owner)||provider.status!=='ACTIVE'||!provider.capabilities.includes(PRIMARY_PAGE_CAPABILITY))continue;
  try{
   const r=runtime.resolveCapability<unknown>(PRIMARY_PAGE_CAPABILITY,{preferPluginId:owner});
   if(!r.ok||r.capability!==PRIMARY_PAGE_CAPABILITY||r.provider.pluginId!==owner||r.provider.status!=='ACTIVE'||!r.provider.capabilities.includes(PRIMARY_PAGE_CAPABILITY))continue;
   const descriptor=parsePageDescriptor(r.value,true);
   if(!descriptor)continue;
   const expected=descriptors.get(owner);
   if(descriptors.has(owner)&&(!expected||!samePageDescriptor(expected,descriptor)))continue;
   const render=Object.getOwnPropertyDescriptor(r.value as object,'render')?.value;
   if(typeof render!=='function')continue;
   pages.push(Object.freeze({...pageIdentity(owner,descriptor,!!expected),render}));
  }catch{/* Isolate malformed contributions, never borrow another owner's page. */}
 }
 return Object.freeze(pages.sort(comparePageIdentity));
}
/** Installed metadata is a separate nonexecuting projection of registered owners.
 * Never resolve an implementation, activate a plugin, or return its render function. */
export function collectInstalledPrimaryPages(runtime:Pick<PluginRuntime,'status'>,trusted:readonly TrustedPrimaryPageDescriptor[]):readonly InstalledPrimaryPage[]{
 const pages:InstalledPrimaryPage[]=[];
 for(const [owner,descriptor] of indexTrustedDescriptors(trusted)){
  if(!descriptor)continue;
  const record=runtime.status(owner);
  if(!record||record.pluginId!==owner||!record.capabilities.includes(PRIMARY_PAGE_CAPABILITY))continue;
  pages.push(pageIdentity(owner,descriptor,true));
 }
 return Object.freeze(pages.sort(comparePageIdentity));
}
export function renderPrimaryPageSafely(page:Pick<PrimaryPageContribution,'render'>):{ok:true;node:unknown}|{ok:false}{
 try{return {ok:true,node:page.render()};}catch{return {ok:false};}
}
