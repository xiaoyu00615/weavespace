import {DOCUMENT_TOOLS_CAPABILITY,type DocumentToolsCapability,type DocumentToolCommand,type DocumentToolMenu,type DocumentToolGroup,type DocumentToolHelp,type DocumentToolMode,type DocumentToolsContribution,type DocumentToolsContext} from '../contracts/document-tools.ts';
import type {PluginRuntime,PluginRecord} from '../plugin-runtime/index.ts';

const ID=/^[a-z][a-z0-9-]{0,47}$/;
const EXT=/^\.[a-z0-9_-]{1,16}$/;
const SHORTCUT=/^(?:(?:Ctrl|Alt|Shift|Meta)\+){1,4}(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/;
const required=(_v:unknown):never=>{throw Error('invalid document tools descriptor');};
function data(value:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return required(value);
 const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null)return required(value);
 const result:Record<string,unknown>=Object.create(null);
 for(const key of Reflect.ownKeys(value)){
  if(typeof key!=='string'||!keys.includes(key))return required(value);
  const d=Object.getOwnPropertyDescriptor(value,key);
  if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return required(value);
  result[key]=d.value;
 }
 return result;
}
function array<T>(value:unknown,max:number,parse:(v:unknown)=>T,min=0):readonly T[]{
 if(!Array.isArray(value)||value.length>max||value.length<min)return required(value);
 if(Reflect.ownKeys(value).length!==value.length+1)return required(value);
 const out:T[]=[];
 for(let i=0;i<value.length;i++){
  const d=Object.getOwnPropertyDescriptor(value,String(i));
  if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return required(value);
  out.push(parse(d.value));
 }
 return Object.freeze(out);
}
function str(value:unknown,max:number,pattern?:RegExp):string{
 if(typeof value!=='string'||!value.trim()||value.length>max||pattern&&!pattern.test(value))return required(value);
 return value;
}
function id(v:unknown){return str(v,48,ID);}
function label(v:unknown){return str(v,64);}
function order(v:unknown):number{
 if(typeof v!=='number'||!Number.isInteger(v)||v< -100||v>100)return required(v);
 return v;
}
function unique<T>(items:readonly T[],key:(v:T)=>string):readonly T[]{
 const seen=new Set<string>();for(const v of items){const k=key(v);if(seen.has(k))return required(v);seen.add(k);}
 return items;
}
function command(v:unknown):DocumentToolCommand{
 const d=data(v,['id','label','kind','modes','icon','shortcut']);
 const kind=d.kind;if(kind!=='edit'&&kind!=='view'&&kind!=='help')return required(v);
 const modes=unique(array<DocumentToolMode>(d.modes,2,m=>m==='editor'||m==='preview'?m:required(m),1),m=>m);
 if(kind==='edit'&&(modes.length!==1||modes[0]!=='editor'))return required(v);
 let shortcut:string|undefined;
 if(d.shortcut!==undefined){
  shortcut=str(d.shortcut,32,SHORTCUT);
  const modifiers=shortcut.split('+').slice(0,-1);
  if(new Set(modifiers).size!==modifiers.length)return required(v);
 }
 return Object.freeze({id:id(d.id),label:label(d.label),kind,modes,...(d.icon===undefined?{}:{icon:id(d.icon)}),...(shortcut===undefined?{}:{shortcut})});
}
/** All descriptor sections are validated atomically; no plugin code is called.
 * Returned objects are newly copied/frozen; an invalid owner cannot leak a
 * partial menu or bind commands from another owner. This is not a sandbox.
 */
export function parseDocumentTools(value:unknown,declaredExtensions:readonly string[]):DocumentToolsCapability|null{
 try{
  const d=data(value,['apiVersion','extensions','textFallback','commands','menus','toolbars','help']);
  if(d.apiVersion!==1||(d.textFallback!==undefined&&d.textFallback!==true))return null;
  const extensions=unique(array(d.extensions,32,e=>str(e,17,EXT),d.textFallback===true?0:1),e=>e);
  if(extensions.some(e=>!declaredExtensions.includes(e)))return null;
  const commands=unique(array(d.commands,128,command),c=>c.id);
  const byId=new Map(commands.map(c=>[c.id,c]));
  const ref=(v:unknown)=>{const k=id(v);if(!byId.has(k))return required(v);return k;};
  const refs=(v:unknown)=>unique(array(v,128,ref,1),x=>x);
  const menus=d.menus===undefined?undefined:unique(array<DocumentToolMenu>(d.menus,16,v=>{
   const m=data(v,['id','label','order','groups']);
   const groups=array(m.groups,16,refs,1);
   unique(groups.flat(),x=>x);
   return Object.freeze({id:id(m.id),label:label(m.label),order:order(m.order),groups});
  }),m=>m.id);
  const toolbars=d.toolbars===undefined?undefined:unique(array<DocumentToolGroup>(d.toolbars,24,v=>{
   const t=data(v,['id','label','order','placement','commands']);
   const placement=t.placement;if(placement!=='top'&&placement!=='left'&&placement!=='context')return required(v);
   return Object.freeze({id:id(t.id),label:label(t.label),order:order(t.order),placement,commands:refs(t.commands)});
  }),t=>t.id);
  const help=d.help===undefined?undefined:unique(array<DocumentToolHelp>(d.help,128,v=>{
   const h=data(v,['id','title','body','example','insertCommand']);
   const insertCommand=h.insertCommand===undefined?undefined:ref(h.insertCommand);
   if(insertCommand!==undefined&&(byId.get(insertCommand)?.kind!=='edit'||h.example===undefined))return required(v);
   return Object.freeze({id:id(h.id),title:label(h.title),body:str(h.body,4096),...(h.example===undefined?{}:{example:str(h.example,4096)}),...(insertCommand===undefined?{}:{insertCommand})});
  }),h=>h.id);
  return Object.freeze({apiVersion:1,extensions,commands,...(d.textFallback===true?{textFallback:true as const}:{}),...(menus?{menus}:{}),...(toolbars?{toolbars}:{}),...(help?{help}:{})});
 }catch{return null;}
}

type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
/** A trusted caller supplies kind and fallbackOwner from actual document/viewer
 * resolution. Unknown binary data never enters the text fallback. If an active
 * exact declaration is malformed/missing, do not borrow another owner's tools.
 * A fresh read follows lifecycle changes; no stale capability cache.
 */
export function collectDocumentTools(runtime:RuntimePort,context:DocumentToolsContext,fallbackOwner?:string):readonly DocumentToolsContribution[]{
 if(context.extension!==''&&!EXT.test(context.extension))return Object.freeze([]);
 const active=runtime.providersOf(DOCUMENT_TOOLS_CAPABILITY).filter(p=>p.status==='ACTIVE'&&p.capabilities.includes(DOCUMENT_TOOLS_CAPABILITY));
 const exact=active.filter(p=>p.fileExtensions.includes(context.extension));
 const selected:PluginRecord[]=exact.length?exact:context.kind==='text'&&fallbackOwner?active.filter(p=>p.pluginId===fallbackOwner):[];
 const output:DocumentToolsContribution[]=[];
 for(const p of selected){
  try{
   const result=runtime.resolveCapability<unknown>(DOCUMENT_TOOLS_CAPABILITY,{preferPluginId:p.pluginId});
   if(!result.ok||result.capability!==DOCUMENT_TOOLS_CAPABILITY||result.provider.pluginId!==p.pluginId||result.provider.status!=='ACTIVE'||!result.provider.capabilities.includes(DOCUMENT_TOOLS_CAPABILITY))continue;
   const bundle=parseDocumentTools(result.value,result.provider.fileExtensions);
   if(!bundle||(exact.length?!bundle.extensions.includes(context.extension):bundle.textFallback!==true))continue;
   output.push(Object.freeze({owner:p.pluginId,bundle}));
  }catch{/* isolate malformed owners, do not surface raw error */}
 }
 return Object.freeze(output.sort((a,b)=>a.owner<b.owner?-1:a.owner>b.owner?1:0));
}
/** Presentation eligibility only; future execution must re-admit trusted source. */
export function isDocumentToolAvailable(command:DocumentToolCommand,context:DocumentToolsContext):boolean{
 return command.modes.includes(context.mode)&&(command.kind!=='edit'||context.kind==='text'&&context.mode==='editor'&&context.writable);
}
export function documentToolKey(owner:string,localId:string):string{return owner+':'+localId;}
