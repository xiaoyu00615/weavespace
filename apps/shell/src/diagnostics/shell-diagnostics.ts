/** Renderer-local observation only. Never posts to Host or persists browser data. */
import {createProjectedDiagnosticBuffer} from '../../../../packages/observability/diagnostic-buffer.ts';
import type {DiagnosticDestination,DiagnosticEventName,DiagnosticResult} from '../../../../packages/contracts/diagnostic-event.ts';
import type {PluginLifecycleEvent} from '../../../../packages/plugin-runtime/plugin-runtime.ts';
const transitions={REGISTERED:'PLUGIN_REGISTERED',BLOCKED_DEPENDENCY:'PLUGIN_BLOCKED',ACTIVE:'PLUGIN_ACTIVATED',QUARANTINED:'PLUGIN_FAILED',INACTIVE:'PLUGIN_DEACTIVATED',FAILED:'PLUGIN_DEACTIVATE_FAILED'} as const;
const coreDestinations=['projects','plugins','trash','diagnostics'] as const;
export function createShellDiagnostics(bundledIds:readonly string[]){
 let runId:string|null=null;try{runId='run-'+globalThis.crypto.randomUUID();}catch{/* no weak identity fallback */}
 const knownPluginIds=new Set(bundledIds);
 const buffer=runId?createProjectedDiagnosticBuffer({runId,knownPluginIds,source:'shell'}):undefined;
 let ready=false,lastNav:string|undefined;
 function emit(event:DiagnosticEventName,fields:Record<string,unknown>={}):void{
  try{buffer?.append({...fields,event,runId,timestamp:new Date().toISOString(),level:fields.level??'INFO'});}catch{/* observation only */}
 }
 return Object.freeze({
  markReady(){if(!ready){ready=true;emit('SHELL_READY',{result:'READY'});}},
  captureLifecycle(event:PluginLifecycleEvent){
   try{
    if(!knownPluginIds.has(event.pluginId)||!Object.hasOwn(transitions,event.status))return;
    emit(transitions[event.status as keyof typeof transitions],{pluginId:event.pluginId,status:event.status});
   }catch{/* no veto */}
  },
  recordNavigation(key:string){
   if(key===lastNav)return;
   let destination:DiagnosticDestination|undefined;
   if(coreDestinations.some(x=>x===key))destination=key as DiagnosticDestination;
   else if(key==='plugin:weavespace.profile:profile')destination='profile';
   else if(key.startsWith('plugin:'))destination='extension';
   if(destination){lastNav=key;emit('NAVIGATION_CHANGED',{destination});}
  },
  async observeToggle<T extends {ok:boolean;errorCode?:string}>(pluginId:string,enabled:boolean,work:()=>Promise<T>):Promise<T>{
   if(!knownPluginIds.has(pluginId))return work();
   const action=enabled?'enable':'disable';
   try{
    const value=await work();
    const result:DiagnosticResult=value.ok?'READY':value.errorCode==='ERR_PLUGIN_CRASHED'?'FAILED':value.errorCode==='ERR_PLUGIN_DEACTIVATE_BLOCKED'||value.errorCode==='ERR_PLUGIN_PREFERENCE_UNAVAILABLE'?'REJECTED':'UNKNOWN';
    emit('PLUGIN_CHANGE_RESULT',{pluginId,action,result,level:value.ok?'INFO':'WARN'});
    return value;
   }catch(error){emit('PLUGIN_CHANGE_RESULT',{pluginId,action,result:'UNKNOWN',level:'ERROR'});throw error;}
  },
  // Return a copy of the original trusted bundled IDs, not log-derived IDs.
  exportPluginIds:()=>new Set(knownPluginIds),
  snapshot:()=>buffer?.snapshot()??Object.freeze([]),
  health:()=>buffer?.health()??Object.freeze({records:0,bytes:0,dropped:0,rejected:0})
 });
}
export type ShellDiagnostics=ReturnType<typeof createShellDiagnostics>;
