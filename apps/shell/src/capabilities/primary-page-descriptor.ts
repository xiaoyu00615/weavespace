import type {PrimaryPageDescriptor} from '../../../../packages/contracts/types.ts';
import type {CoreNavKey,NavKey,PluginNavKey} from '../state/types.ts';

export const CORE_NAV:readonly CoreNavKey[]=Object.freeze(['projects','plugins','trash','diagnostics']);
const CORE_IDENTITIES:Readonly<Record<CoreNavKey,string>>=Object.freeze({
 projects:'plugin:weavespace.project-workbench:projects',
 plugins:'plugin:weavespace.plugin-manager:plugins',
 trash:'plugin:weavespace.trash-page:trash',
 diagnostics:'plugin:weavespace.diagnostics-page:diagnostics',
});
const OWNER=/^[a-z][a-z0-9.-]{2,100}$/;
const LOCAL=/^[a-z][a-z0-9-]{0,47}$/;
const PATH=/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9., +\-]*$/;
const DESCRIPTOR_KEYS=new Set(['id','title','position','order','apiVersion','iconPath']);
export interface TrustedPrimaryPageDescriptor {readonly owner:string;readonly descriptor:PrimaryPageDescriptor}
export interface PrimaryPageIdentity extends PrimaryPageDescriptor {
 readonly owner:string;
 readonly key:PluginNavKey;
 readonly navKey:NavKey;
}
export function validPageOwner(owner:unknown):owner is string {
 return typeof owner==='string'&&OWNER.test(owner);
}
export function duplicateOwners(owners:readonly string[]):ReadonlySet<string>{
 const seen=new Set<string>(),duplicates=new Set<string>();
 for(const owner of owners){if(seen.has(owner))duplicates.add(owner);seen.add(owner);}
 return duplicates;
}
/** Only own bounded data fields; never invoke an accessor or render during discovery.
 * Layout/region metadata is deliberately deferred to the region contract. */
export function parsePageDescriptor(value:unknown,withRender=false):PrimaryPageDescriptor|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 try{
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(fields).some(key=>typeof key!=='string'||
    (!DESCRIPTOR_KEYS.has(key)&&!(withRender&&key==='render'))||
    !Object.hasOwn(fields[key],'value')))return null;
  const id=fields.id?.value,title=fields.title?.value,position=fields.position?.value;
  const order=fields.order?.value,apiVersion=fields.apiVersion?.value,iconPath=fields.iconPath?.value;
  if(typeof id!=='string'||!LOCAL.test(id)||typeof title!=='string'||!title.trim()||title.trim().length>32||
    (position!=='top'&&position!=='bottom')||typeof order!=='number'||!Number.isInteger(order)||order< -100||order>100||apiVersion!==1)return null;
  if(iconPath!==undefined&&(typeof iconPath!=='string'||iconPath.length>512||!PATH.test(iconPath)))return null;
  if(withRender&&typeof fields.render?.value!=='function')return null;
  return Object.freeze({id,title:title.trim(),position,order,apiVersion,...(iconPath?{iconPath}:{})});
 }catch{return null;}
}
/** Invalid or repeated trusted entries poison the entire owner, never fall back to V1. */
export function indexTrustedDescriptors(entries:readonly TrustedPrimaryPageDescriptor[]):ReadonlyMap<string,PrimaryPageDescriptor|null>{
 const result=new Map<string,PrimaryPageDescriptor|null>();
 for(const entry of entries){
  if(!entry||!validPageOwner(entry.owner))continue;
  const owner=entry.owner;
  result.set(owner,result.has(owner)?null:parsePageDescriptor(entry.descriptor));
 }
 return result;
}
export function samePageDescriptor(a:PrimaryPageDescriptor,b:PrimaryPageDescriptor):boolean{
 return a.id===b.id&&a.title===b.title&&a.position===b.position&&a.order===b.order&&a.apiVersion===b.apiVersion&&a.iconPath===b.iconPath;
}
export function coreAliasForKey(key:string):CoreNavKey|undefined{
 return CORE_NAV.find(alias=>CORE_IDENTITIES[alias]===key);
}
export function pageIdentity(owner:string,descriptor:PrimaryPageDescriptor,trusted:boolean):PrimaryPageIdentity{
 const key:PluginNavKey=`plugin:${owner}:${descriptor.id}`;
 const navKey=trusted?coreAliasForKey(key)??key:key;
 return Object.freeze({...descriptor,owner,key,navKey});
}
export function comparePageIdentity(a:PrimaryPageIdentity,b:PrimaryPageIdentity):number{
 return (a.position===b.position?0:a.position==='top'?-1:1)||a.order-b.order||(a.key<b.key?-1:a.key>b.key?1:0);
}
