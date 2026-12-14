/** DOC-TOOLS-02A. A trusted Shell-owned bridge; not a plugin sandbox.
 * Captures one intent, invalidates on intermediate changes (including ABA),
 * re-resolves the exact owner, and calls the existing editDoc entry exactly once.
 * No direct state dispatch or persistence. UI wiring is deliberately separate.
 */
import type {PluginRuntime} from '../../../../packages/plugin-runtime/index.ts';
import {DOCUMENT_EDIT_COMMAND_CAPABILITY,type DocumentSelection} from '../../../../packages/contracts/document-edit-command.ts';
import {collectDocumentTools,isDocumentToolAvailable,type DocumentToolsContext} from '../../../../packages/document-tools/index.ts';
import {prepareEditInput,applyDocumentEditPatch,resolveEditHandler} from '../../../../packages/document-tools/edit-transform.ts';
import {captureEditSource,admitsEditSource,type EditSource} from '../state/edit-source.ts';
import type {DocTab,WorkspaceState} from '../state/types.ts';
import type {SyncListener} from '../state/sync-store.ts';
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'|'subscribeLifecycle'>;
export interface EditBridgePort {
 readonly runtime:RuntimePort;
 readonly trustedOwners:ReadonlySet<string>;
 getState():WorkspaceState;
 subscribe(listener:SyncListener):()=>void;
 /** Trusted document classification, never supplied by plugin or menu descriptor. */
 contextFor(state:WorkspaceState,tab:DocTab):{context:DocumentToolsContext;fallbackOwner?:string}|null;
 editDoc(docId:string,text:string,source:EditSource):void;
}
export type EditCommandResult={status:'applied'|'unchanged';selection:DocumentSelection}|{status:'stale'|'denied'|'invalid'|'unconfirmed'};
export function resolveTrustedDocumentEdit(runtime:Pick<RuntimePort,'resolveCapability'>,trustedOwners:ReadonlySet<string>,owner:string,id:string){
 if(!trustedOwners.has(owner))return null;
 try{
  const res=runtime.resolveCapability<unknown>(DOCUMENT_EDIT_COMMAND_CAPABILITY,{preferPluginId:owner});
  if(!res.ok||res.capability!==DOCUMENT_EDIT_COMMAND_CAPABILITY||res.provider.pluginId!==owner||res.provider.status!=='ACTIVE'||!res.provider.capabilities.includes(DOCUMENT_EDIT_COMMAND_CAPABILITY)||!res.provider.capabilities.includes('document.tools'))return null;
  return resolveEditHandler(res.value,id);
 }catch{return null;}
}
export function createDocumentEditBridge(port:EditBridgePort){
 let generation=0,disposed=false,busy=false;
 const tickets=new WeakMap<object,{generation:number;tab:DocTab;source:EditSource;owner:string;id:string;input:NonNullable<ReturnType<typeof prepareEditInput>>;handler:NonNullable<ReturnType<typeof resolveEditHandler>>}>();
 function focused(state:WorkspaceState){
  const group=state.viewGroups[state.focusedGroupId];
  const instance=group?.activeViewInstanceId?state.viewInstances[group.activeViewInstanceId]:null;
  const tab=instance?state.tabs.find(t=>t.docId===instance.docId):null;
  return {group,instance,tab};
 }
 const offState=port.subscribe((before,after)=>{
  const a=focused(before),b=focused(after);
  if(before.navKey!==after.navKey||before.mode!==after.mode||before.workspaceMode!==after.workspaceMode||before.workspaceKey!==after.workspaceKey||before.focusedGroupId!==after.focusedGroupId||a.instance!==b.instance||a.tab!==b.tab||a.group?.mode!==b.group?.mode)generation++;
 });
 const offRuntime=port.runtime.subscribeLifecycle(()=>{generation++;});
 function target(state:WorkspaceState,owner:string,id:string){
  if(disposed||!port.trustedOwners.has(owner)||state.navKey!=='projects')return null;
  const {group,instance,tab}=focused(state);
  if(!group||!instance||!tab||group.mode!=='editor'||tab.saving||tab.mode!==state.mode)return null;
  if(tab.mode==='live'&&(!tab.sessionId||!instance.hostViewId))return null;
  const source=captureEditSource(state,tab.docId,instance.viewInstanceId);
  if(!source||!admitsEditSource(state,tab.docId,source,'edit'))return null;
  const info=port.contextFor(state,tab);
  if(!info||info.context.extension!==tab.extension||info.context.mode!==group.mode||info.context.kind!=='text'||!info.context.writable)return null;
  const bundle=collectDocumentTools(port.runtime,info.context,info.fallbackOwner).find(c=>c.owner===owner)?.bundle;
  const command=bundle?.commands.find(c=>c.id===id);
  if(!command||command.kind!=='edit'||!isDocumentToolAvailable(command,info.context))return null;
  const handler=resolveTrustedDocumentEdit(port.runtime,port.trustedOwners,owner,id);if(!handler)return null;
  return {tab,source,handler};
 }
 function capture(owner:string,id:string,selection:DocumentSelection):object|null{
  if(disposed||busy)return null;
  try{
   const start=generation,t=target(port.getState(),owner,id);if(!t||start!==generation)return null;
   const input=prepareEditInput(t.tab.buffer,selection);if(!input)return null;
   const ticket=Object.freeze({});tickets.set(ticket,{generation:start,...t,owner,id,input});return ticket;
  }catch{return null;}
 }
 function execute(ticket:object):EditCommandResult{
  const entry=tickets.get(ticket);tickets.delete(ticket);
  if(!entry||disposed||busy||entry.generation!==generation)return {status:'stale'};
  busy=true;
  try{
   const admitted=()=>{
    if(entry.generation!==generation)return null;
    const t=target(port.getState(),entry.owner,entry.id);
    if(!t||t.tab!==entry.tab||t.handler!==entry.handler||!admitsEditSource(port.getState(),entry.tab.docId,entry.source,'edit')||entry.generation!==generation)return null;
    return t;
   };
   if(!admitted())return {status:'denied'};
   const raw:unknown=entry.handler(entry.input);
   // A rejected native Promise must not become an unhandled rejection; async
   // handlers are unsupported and never used as edit results.
   if(raw instanceof Promise){void raw.catch(()=>undefined);return {status:'invalid'};}
   if(raw===null)return admitted()?{status:'unchanged',selection:entry.input.selection}:{status:'stale'};
   const patch=applyDocumentEditPatch(entry.input,raw);
   if(!patch)return {status:'invalid'};
   if(!admitted())return {status:'stale'};
   if(patch.text===entry.input.text)return {status:'unchanged',selection:patch.selection};
   try{port.editDoc(entry.tab.docId,patch.text,entry.source);}catch{return {status:'unconfirmed'};}
   // editDoc is void and may decline (e.g. save arbiter). Confirm authority's
   // buffer, not a DOM value; do not retry automatically or claim disk save.
   const state=port.getState(),now=state.tabs.find(t=>t.docId===entry.tab.docId);
   if(now?.buffer!==patch.text||!admitsEditSource(state,entry.tab.docId,entry.source,'edit'))return {status:'unconfirmed'};
   return {status:'applied',selection:patch.selection};
  }catch{return {status:'invalid'};}
  finally{busy=false;}
 }
 return Object.freeze({capture,execute,dispose(){if(!disposed){disposed=true;generation++;offState();offRuntime();}}});
}
