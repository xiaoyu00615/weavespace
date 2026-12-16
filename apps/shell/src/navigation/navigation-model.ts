import {coreAliasForKey} from '../capabilities/primary-page-descriptor.ts';
import {findActiveCorePage} from '../capabilities/primary-pages.ts';
import type {NavKey,PluginNavKey} from '../state/types.ts';

export type NavigationPosition='top'|'bottom';
export type NavigationGlyph='projects'|'trash'|'plugins'|'diagnostics'|'commands'|'expand'|'collapse'|'settings';
export interface NavigationPageSource {
 readonly owner:string;readonly key:string;readonly navKey:NavKey;readonly id:string;readonly title:string;
 readonly position:NavigationPosition;readonly order:number;readonly iconPath?:string;
}
export interface NavigationPreferenceItem {readonly key:string;readonly position:NavigationPosition;readonly hidden:boolean}
export interface NavigationRow {
 readonly key:string;readonly navKey:NavKey;readonly owner:string;readonly id:string;readonly title:string;
 readonly hint?:string;readonly glyph?:NavigationGlyph;readonly iconPath?:string;
 readonly position:NavigationPosition;readonly order:number;readonly kind:'core'|'plugin';
 readonly available:boolean;readonly hidden:boolean;readonly visible:boolean;
 readonly configurable:boolean;readonly protected:boolean;readonly canHide:boolean;readonly canMoveGroup:boolean;readonly canReorder:boolean;
}

export const RAIL_GLYPHS:Readonly<Record<NavigationGlyph,string>>=Object.freeze({
 projects:'M2 5h4l1.4 1.5H14l-1.4 6H2zM2 5V3.5h4.4l1.5 1.4H13v1.6',
 trash:'M2.8 4.5h10.4M6 4.5V2.8h4v1.7M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v3.5m2.6-3.5v3.5',
 plugins:'M6.2 3H3v3.3a1.7 1.7 0 1 1 0 3.4V13h3.3a1.7 1.7 0 1 0 3.4 0H13V9.7a1.7 1.7 0 1 1 0-3.4V3H9.8a1.8 1.8 0 1 0-3.6 0Z',
 diagnostics:'M1.5 8h3L6 4l3 8 1.5-4h4',
 commands:'M3 4h10M3 8h10M3 12h6',
 expand:'M6 4.5 9.5 8 6 11.5',
 collapse:'m10 4.5-3.5 3.5 3.5 3.5',
 settings:'M6.5 2.5h3l.5 1.7 1.4.8 1.7-.5 1.5 2.6-1.2 1.3v1.6l1.2 1.3-1.5 2.6-1.7-.5-1.4.8-.5 1.7h-3L6 14.7l-1.4-.8-1.7.5-1.5-2.6 1.2-1.3V8.9L1.4 7.6l1.5-2.6 1.7.5L6 4.7zM8 6.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Z',
});

export const CORE_NAVIGATION_ITEMS:readonly NavigationRow[]=Object.freeze([
 Object.freeze({key:'projects',navKey:'projects',owner:'weavespace.project-workbench',id:'projects',title:'项目',hint:'项目与文件树',glyph:'projects',position:'top',order:0,kind:'core',available:true,hidden:false,visible:true,configurable:false,protected:true,canHide:false,canMoveGroup:false,canReorder:false}),
 Object.freeze({key:'trash',navKey:'trash',owner:'weavespace.trash-page',id:'trash',title:'回收区',hint:'已移入回收区的文件（可恢复，不会永久删除）',glyph:'trash',position:'top',order:1,kind:'core',available:true,hidden:false,visible:true,configurable:true,protected:false,canHide:true,canMoveGroup:true,canReorder:true}),
 Object.freeze({key:'plugins',navKey:'plugins',owner:'weavespace.plugin-manager',id:'plugins',title:'插件',hint:'查看已注册插件与能力',glyph:'plugins',position:'top',order:2,kind:'core',available:true,hidden:false,visible:true,configurable:true,protected:true,canHide:false,canMoveGroup:false,canReorder:true}),
 Object.freeze({key:'diagnostics',navKey:'diagnostics',owner:'weavespace.diagnostics-page',id:'diagnostics',title:'诊断',hint:'查看本机工作台的当前状态',glyph:'diagnostics',position:'top',order:3,kind:'core',available:true,hidden:false,visible:true,configurable:true,protected:false,canHide:true,canMoveGroup:true,canReorder:true}),
] as NavigationRow[]);

const OWNER=/^[a-z][a-z0-9.-]{2,100}$/;
const LOCAL=/^[a-z][a-z0-9-]{0,47}$/;
const PLUGIN_KEY=/^plugin:[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/;

function validPage(page:NavigationPageSource):boolean{
 return !!page&&typeof page==='object'&&typeof page.owner==='string'&&OWNER.test(page.owner)&&
  typeof page.id==='string'&&LOCAL.test(page.id)&&page.key==='plugin:'+page.owner+':'+page.id&&
  typeof page.title==='string'&&page.title.trim().length>0&&page.title.trim().length<=32&&
  (page.position==='top'||page.position==='bottom')&&Number.isInteger(page.order)&&page.order>=-100&&page.order<=100&&
  (page.iconPath===undefined||(typeof page.iconPath==='string'&&page.iconPath.length<=512))&&
  (page.navKey===page.key||page.navKey===coreAliasForKey(page.key));
}
function uniquePages(pages:readonly NavigationPageSource[]):{rows:Map<string,NavigationPageSource>;duplicates:Set<string>}{
 const rows=new Map<string,NavigationPageSource>(),duplicates=new Set<string>();
 for(const page of pages){if(!validPage(page))continue;if(rows.has(page.key))duplicates.add(page.key);else rows.set(page.key,page);}
 for(const key of duplicates)rows.delete(key);
 return {rows,duplicates};
}
function sameSource(a:NavigationPageSource,b:NavigationPageSource):boolean{
 return a.owner===b.owner&&a.key===b.key&&a.id===b.id&&a.title===b.title&&a.position===b.position&&a.order===b.order&&a.iconPath===b.iconPath&&a.navKey===b.navKey;
}
function validPreference(item:NavigationPreferenceItem):boolean{
 if(!item||typeof item!=='object'||typeof item.key!=='string'||typeof item.hidden!=='boolean'||
  (item.position!=='top'&&item.position!=='bottom'))return false;
 if(item.key==='plugins')return item.position==='top'&&item.hidden===false;
 return item.key!=='projects'&&(item.key==='trash'||item.key==='diagnostics'||PLUGIN_KEY.test(item.key));
}
function preferenceIndex(items:readonly NavigationPreferenceItem[]):Map<string,{item:NavigationPreferenceItem;index:number}>{
 const found=new Map<string,{item:NavigationPreferenceItem;index:number}>(),duplicates=new Set<string>();
 if(!Array.isArray(items))return found;
 items.forEach((item,index)=>{
  if(!validPreference(item))return;
  if(found.has(item.key))duplicates.add(item.key);else found.set(item.key,{item,index});
 });
 for(const key of duplicates)found.delete(key);
 return found;
}
function pluginRow(page:NavigationPageSource,available:boolean,configurable:boolean):NavigationRow{
 return Object.freeze({
  owner:page.owner,key:page.key,navKey:page.key as PluginNavKey,id:page.id,title:page.title,
  ...(page.iconPath?{iconPath:page.iconPath}:{}),position:page.position,order:1000+page.order,kind:'plugin',
  available,hidden:false,visible:available,configurable,protected:false,
  canHide:configurable,canMoveGroup:configurable,canReorder:configurable,
 });
}

/** Pure, nonexecuting projection. Installed descriptors are metadata only; active pages alone enter the rail. */
export function projectNavigationItems(
 activePages:readonly NavigationPageSource[],
 installedPages:readonly NavigationPageSource[],
 preferences:readonly NavigationPreferenceItem[]=[],
):readonly NavigationRow[]{
 const active=uniquePages(activePages),installed=uniquePages(installedPages);
 const rows:NavigationRow[]=CORE_NAVIGATION_ITEMS.map(row=>{
  const alias=row.key==='trash'?'trash':row.key==='diagnostics'?'diagnostics':null;
  return alias?{...row,available:!!findActiveCorePage([...active.rows.values()],alias)}:row;
 });
 const activeKeys=new Set(active.rows.keys());
 for(const page of active.rows.values()){
  if(coreAliasForKey(page.key))continue;
  const trusted=installed.rows.get(page.key);
  rows.push(pluginRow(page,true,!!trusted&&sameSource(page,trusted)));
 }
 for(const page of installed.rows.values()){
  if(activeKeys.has(page.key)||coreAliasForKey(page.key))continue;
  rows.push(pluginRow(page,false,true));
 }
 const preferenceRows=preferenceIndex(preferences);
 const applied=rows.map(row=>{
  const saved=preferenceRows.get(row.key)?.item;
  const position=saved&&row.configurable&&row.canMoveGroup?saved.position:row.position;
  const hidden=saved&&row.configurable&&row.canHide?saved.hidden:false;
  return Object.freeze({...row,position,hidden,visible:row.available&&!hidden});
 });
 const rank=new Map<string,number>();
 for(const [key,value] of preferenceRows){const row=applied.find(item=>item.key===key);if(row?.configurable&&row.canReorder)rank.set(key,value.index);}
 applied.sort((a,b)=>{
  if(a.position!==b.position)return a.position==='top'?-1:1;
  if(a.position==='top'&&a.key==='projects')return -1;
  if(b.position==='top'&&b.key==='projects')return 1;
  const ar=rank.get(a.key),br=rank.get(b.key);
  if(ar!==undefined||br!==undefined){if(ar===undefined)return 1;if(br===undefined)return -1;if(ar!==br)return ar-br;}
  return a.order-b.order||(a.key<b.key?-1:a.key>b.key?1:0);
 });
 return Object.freeze(applied);
}
