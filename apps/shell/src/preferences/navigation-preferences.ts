import type {PreferenceStorage} from './workbench-preferences.ts';

export const PRIMARY_NAVIGATION_PREFERENCE_STORAGE_KEY='ws:preferences:v1:primary-navigation';
export const MAX_NAVIGATION_PREFERENCE_BYTES=8192;
export const MAX_NAVIGATION_PREFERENCE_ITEMS=32;
export type NavigationPosition='top'|'bottom';
export interface NavigationPreferenceItem {readonly key:string;readonly position:NavigationPosition;readonly hidden:boolean}
const PLUGIN_KEY=/^plugin:[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/;
const CORE_KEYS=new Set(['trash','diagnostics','plugins']);
function isRecord(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function exactKeys(value:Record<string,unknown>,keys:readonly string[]):boolean{
 const actual=Object.keys(value);return actual.length===keys.length&&keys.every(key=>Object.prototype.hasOwnProperty.call(value,key));
}
function byteLength(value:string):number{return new TextEncoder().encode(value).byteLength;}
function validItem(value:unknown):value is NavigationPreferenceItem{
 if(!isRecord(value)||!exactKeys(value,['key','position','hidden'])||typeof value.key!=='string'||
  (value.position!=='top'&&value.position!=='bottom')||typeof value.hidden!=='boolean')return false;
 if(value.key==='plugins')return value.position==='top'&&value.hidden===false;
 return value.key!=='projects'&&(CORE_KEYS.has(value.key)||PLUGIN_KEY.test(value.key));
}
function decode(raw:string|null):readonly NavigationPreferenceItem[]{
 if(raw===null||byteLength(raw)>MAX_NAVIGATION_PREFERENCE_BYTES)return Object.freeze([]);
 try{
  const root:unknown=JSON.parse(raw);
  if(!isRecord(root)||!exactKeys(root,['version','items'])||root.version!==1||
   !Array.isArray(root.items)||root.items.length>MAX_NAVIGATION_PREFERENCE_ITEMS)return Object.freeze([]);
  const seen=new Set<string>(),items:NavigationPreferenceItem[]=[];
  for(const value of root.items){
   if(!validItem(value)||seen.has(value.key))return Object.freeze([]);
   seen.add(value.key);items.push(Object.freeze({key:value.key,position:value.position,hidden:value.hidden}));
  }
  return Object.freeze(items);
 }catch{return Object.freeze([]);}
}
export function readNavigationPreferences(storage:PreferenceStorage|null):readonly NavigationPreferenceItem[]{
 try{return decode(storage?.getItem(PRIMARY_NAVIGATION_PREFERENCE_STORAGE_KEY)??null);}catch{return Object.freeze([]);}
}
/** Only the caller's current trusted/core keys may be written; stale uninstalled entries are read-only. */
export function writeNavigationPreferences(
 storage:PreferenceStorage|null,
 items:readonly NavigationPreferenceItem[],
 allowedKeys:readonly string[],
):boolean{
 if(!storage||!Array.isArray(items)||!Array.isArray(allowedKeys)||items.length>MAX_NAVIGATION_PREFERENCE_ITEMS)return false;
 const allowed=new Set(allowedKeys);
 if(allowed.size!==allowedKeys.length)return false;
 const seen=new Set<string>(),normalized:NavigationPreferenceItem[]=[];
 for(const item of items){
  if(!validItem(item)||!allowed.has(item.key)||seen.has(item.key))return false;
  seen.add(item.key);normalized.push({key:item.key,position:item.position,hidden:item.hidden});
 }
 const raw=JSON.stringify({version:1,items:normalized});
 if(byteLength(raw)>MAX_NAVIGATION_PREFERENCE_BYTES)return false;
 try{storage.setItem(PRIMARY_NAVIGATION_PREFERENCE_STORAGE_KEY,raw);return true;}catch{return false;}
}
