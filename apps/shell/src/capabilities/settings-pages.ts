import type {SettingsPageCapability} from '../../../../packages/contracts/types.ts';
import type {PluginRuntime} from '../../../../packages/plugin-runtime/index.ts';
import type {SidePanelContribution} from './side-panels.ts';

export const SETTINGS_PAGE_CAPABILITY='workspace.settings-page';
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
type NavIdentity=Readonly<Pick<SidePanelContribution,'key'|'owner'|'id'|'title'|'order'>>;
export type SettingsEntry=NavIdentity & (
 | {readonly status:'empty'|'unavailable'}
 | {readonly status:'ready';readonly render:SettingsPageCapability['render']}
);

/**
 * Project the actual rendered Side Dock list, in exactly its existing order.
 * One entry per panel, including owners without a settings declaration.
 * Do not collect from a second list, sort, filter, borrow another owner's
 * implementation, or execute plugin render functions during discovery.
 */
export function collectSettingsPages(runtime:RuntimePort,panels:readonly SidePanelContribution[]):readonly SettingsEntry[]{
 const declared=new Set(runtime.providersOf(SETTINGS_PAGE_CAPABILITY).filter(p=>p.status==='ACTIVE'&&p.capabilities.includes(SETTINGS_PAGE_CAPABILITY)).map(p=>p.pluginId));
 return Object.freeze(panels.map((panel):SettingsEntry=>{
  const base={key:panel.key,owner:panel.owner,id:panel.id,title:panel.title,order:panel.order};
  const unavailable=():SettingsEntry=>Object.freeze({...base,status:'unavailable'});
  if(!declared.has(panel.owner))return Object.freeze({...base,status:'empty'});
  try{
   const r=runtime.resolveCapability<unknown>(SETTINGS_PAGE_CAPABILITY,{preferPluginId:panel.owner});
   if(!r.ok||r.capability!==SETTINGS_PAGE_CAPABILITY||r.provider.pluginId!==panel.owner||r.provider.status!=='ACTIVE'||!r.provider.capabilities.includes(SETTINGS_PAGE_CAPABILITY))return unavailable();
   if(!r.value||typeof r.value!=='object'||Array.isArray(r.value))return unavailable();
   const {apiVersion,panelId,render}=r.value as Partial<SettingsPageCapability>;
   if(apiVersion!==1||panelId!==panel.id||typeof render!=='function')return unavailable();
   return Object.freeze({...base,status:'ready',render});
  }catch{return unavailable();}
 }));
}
/** The current selection is a stable panel key, never a positional index. */
export function resolveSettingsKey(entries:readonly Pick<SettingsEntry,'key'>[],requested:string|null):string|null{
 return entries.some(e=>e.key===requested)?requested:entries[0]?.key??null;
}
/** Synchronous errors are contained; a UI error boundary is still required. */
export function renderSettingsSafely(entry:SettingsEntry):{ok:true;node:unknown}|{ok:false}{
 if(entry.status!=='ready')return {ok:false};
 try{return {ok:true,node:entry.render()};}catch{return {ok:false};}
}
