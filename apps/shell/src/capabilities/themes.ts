import type { WorkbenchThemeCapability, WorkbenchThemeToken } from '../../../../packages/contracts/types.ts';
import type { PluginRuntime } from '../../../../packages/plugin-runtime/index.ts';

export const THEME_CAPABILITY='workspace.theme';
export const MAX_THEMES=4;
export interface ThemeContribution extends WorkbenchThemeCapability {
  readonly owner:string;
  readonly key:string;
}
const TOKEN_PROPERTIES:Readonly<Record<WorkbenchThemeToken,string>>=Object.freeze({
  chrome:'--ws-workbench-chrome',
  emptySurface:'--ws-workbench-empty-surface',
  emptyIconSurface:'--ws-workbench-empty-icon-surface',
  controlHover:'--ws-workbench-control-hover',
  paneControlHover:'--ws-workbench-pane-control-hover',
  paneActiveBadge:'--ws-workbench-pane-active-badge',
});
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function luminance(hex:string):number {
  const v=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
  return 0.2126*v[0]+0.7152*v[1]+0.0722*v[2];
}
function readable(hex:string):boolean {
  const l=luminance(hex);
  return ['#242629','#5e646b'].every(fg=>l>luminance(fg)&&(l+0.05)/(luminance(fg)+0.05)>=4.5);
}
/** Strict, atomic allowlist; no inherited properties, getters, arbitrary CSS, dark surfaces. */
export function validateThemeTokens(value:unknown):Readonly<Partial<Record<WorkbenchThemeToken,string>>>|null {
  try {
    if(!value||typeof value!=='object'||Array.isArray(value))return null;
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&proto!==null)return null;
    const keys=Reflect.ownKeys(value);
    if(!keys.length)return null;
    const result:Partial<Record<WorkbenchThemeToken,string>>={};
    for(const key of keys){
      if(typeof key!=='string'||!Object.hasOwn(TOKEN_PROPERTIES,key))return null;
      const d=Object.getOwnPropertyDescriptor(value,key);
      if(!d?.enumerable||!Object.hasOwn(d,'value')||typeof d.value!=='string'||!/^#[0-9a-fA-F]{6}$/.test(d.value)||!readable(d.value))return null;
      result[key as WorkbenchThemeToken]=d.value.toLowerCase();
    }
    return Object.freeze(result);
  }catch{return null;}
}
export function collectThemes(runtime:Pick<PluginRuntime,'providersOf'|'resolveCapability'>):readonly ThemeContribution[]{
  const themes:ThemeContribution[]=[];
  for(const {pluginId} of runtime.providersOf(THEME_CAPABILITY)){
    try{
      const r=runtime.resolveCapability<unknown>(THEME_CAPABILITY,{preferPluginId:pluginId});
      if(!r.ok||r.provider.pluginId!==pluginId||!r.value||typeof r.value!=='object'||Array.isArray(r.value))continue;
      const {id,title,apiVersion,order,tokens}=r.value as Partial<WorkbenchThemeCapability>;
      if(typeof id!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(id)||typeof title!=='string'||!title.trim()||title.trim().length>32||apiVersion!==1||typeof order!=='number'||!Number.isInteger(order)||order<-100||order>100)continue;
      const checked=validateThemeTokens(tokens);
      if(!checked)continue;
      themes.push(Object.freeze({owner:pluginId,key:pluginId+':'+id,id,title:title.trim(),apiVersion,order,tokens:checked}));
    }catch{/* Invalid contribution cannot block other providers. */}
  }
  return themes.sort((a,b)=>a.order-b.order||compare(a.key,b.key)).slice(0,MAX_THEMES);
}
export function resolveThemeKey(themes:readonly Pick<ThemeContribution,'key'>[],requested:string|null):string|null{
  return requested!==null&&themes.some(t=>t.key===requested)?requested:null;
}
/** The neutral baseline is the existing stylesheet, not a second hardcoded palette. */
export function themeStyle(theme:ThemeContribution|null|undefined):Readonly<Record<string,string>>{
  const checked=validateThemeTokens(theme?.tokens);
  const style:Record<string,string>={};
  if(checked)for(const [key,value] of Object.entries(checked))if(value)style[TOKEN_PROPERTIES[key as WorkbenchThemeToken]]=value;
  return style;
}
