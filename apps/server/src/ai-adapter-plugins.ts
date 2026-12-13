/** Trusted Host composition of bundled adapter plugins. No dynamic code loading. */
import {createHash} from 'node:crypto';
import {observeDiagnosticOperation,diagnosticResult,type Logger} from '../../../packages/observability/index.ts';
import {realpathSync,lstatSync} from 'node:fs';
import {createPluginRuntime,type PluginModule} from '../../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../../packages/contracts/types.ts';
import type {AiAdapterPluginInfo,AiAdapterPluginChange} from '../../../packages/contracts/ai-adapter-plugins.ts';
import {AI_MODEL_ADAPTER_CAPABILITY,resolveChatFrameAdapter,type ChatAdapterContribution,type ChatAdapterResolver} from '../../../packages/ai/adapters/registry.ts';
import {resolveAdapterVisual} from '../../../packages/ai/adapters/visual-registry.ts';
import {resolveAdapterParameterSuggestion} from '../../../packages/ai/adapters/parameter-registry.ts';
import type {CredentialVault} from '../../../packages/ai/global-model-config.ts';
import agnesManifest from '../../../plugins/agnes-adapter/manifest.json' with {type:'json'};
import {createAgnesAdapterModule} from '../../../plugins/agnes-adapter/host.ts';

export interface AdapterPluginPreference{
 read(id:string):boolean|undefined;
 save(id:string,enabled:boolean):boolean;
}
export function createAdapterPluginPreference(dir:string,vault:CredentialVault):AdapterPluginPreference{
 const root=realpathSync.native(dir),identity=lstatSync(root,{bigint:true}),scope=process.platform==='win32'?root.toLowerCase():root;
 const unchanged=()=>{try{const s=lstatSync(root,{bigint:true});return realpathSync.native(dir)===root&&s.isDirectory()&&s.dev===identity.dev&&s.ino===identity.ino;}catch{return false;}};
 const target=(id:string)=>createHash('sha256').update(JSON.stringify(['weavespace-ai-adapter-plugin-v1',scope,id])).digest('hex');
 return {
  read(id){if(!unchanged())throw Error('adapter preference unavailable');const v=vault.read(target(id));if(v===null)return undefined;if(v!=='v1:on'&&v!=='v1:off')throw Error('adapter preference invalid');return v==='v1:on';},
  save(id,enabled){try{if(!unchanged())return false;const v=enabled?'v1:on':'v1:off';return vault.write(target(id),v)&&unchanged()&&vault.read(target(id))===v;}catch{return false;}}
 };
}
type Entry={manifest:PluginManifest;module:PluginModule;defaultEnabled:boolean};
export function createAdapterPluginHost(preference:AdapterPluginPreference,entries:readonly Entry[]=[{manifest:agnesManifest,module:createAgnesAdapterModule(),defaultEnabled:true}],diagnosticLogger?:Logger){
 const runtime=createPluginRuntime({logger:diagnosticLogger}),errors=new Map<string,string>();
 const admitted=new Map<string,Entry>();
 for(const e of entries){
  if(!e.manifest.provides.includes(AI_MODEL_ADAPTER_CAPABILITY)||e.manifest.requestedPermissions.length)throw Error('invalid adapter plugin contribution');
  if(!runtime.register(e.manifest,e.module).ok)throw Error('adapter plugin registration failed');
  admitted.set(e.manifest.id,e);
 }
 let busy=false;
 const ready=(async()=>{for(const [id,e] of admitted){
  try{if(preference.read(id)??e.defaultEnabled)await runtime.activate(id);}
  catch{errors.set(id,'ERR_ADAPTER_PREFERENCE_UNAVAILABLE');}
 }})();
 const info=(id:string):AiAdapterPluginInfo|undefined=>{
  const e=admitted.get(id),r=runtime.status(id);if(!e||!r)return undefined;
  const errorCode=errors.get(id)??r.lastErrorCode;
  return {manifest:e.manifest,status:r.status,...(errorCode?{errorCode}:{})};
 };
 const activeContributions=():readonly ChatAdapterContribution[]=>{
  const contributions:ChatAdapterContribution[]=[];
  for(const p of runtime.providersOf(AI_MODEL_ADAPTER_CAPABILITY)){
   const c=runtime.resolveCapability<ChatAdapterContribution>(AI_MODEL_ADAPTER_CAPABILITY,{preferPluginId:p.pluginId});
   if(c.ok&&c.provider.pluginId===p.pluginId)contributions.push(c.value);
  }
  return contributions;
 };
 const resolve:ChatAdapterResolver=(endpoint,model)=>resolveChatFrameAdapter(endpoint,model,activeContributions());
 return Object.freeze({
  ready,resolve,
  resolveVisual(endpoint:URL,model:string){return resolveAdapterVisual(endpoint,model,activeContributions());},
  resolveParameters(endpoint:URL,model:string){return resolveAdapterParameterSuggestion(endpoint,model,activeContributions());},
  async list(){await ready;return [...admitted.keys()].map(id=>info(id)!);},
  async setEnabled(id:unknown,enabled:unknown,expected:unknown,permit:()=>boolean):Promise<AiAdapterPluginChange>{
   return observeDiagnosticOperation(diagnosticLogger,'PLUGIN_CHANGE_RESULT',{...(typeof id==='string'&&admitted.has(id)?{pluginId:id}:{}),...(typeof enabled==='boolean'?{action:enabled?'enable':'disable'}:{})},async():Promise<AiAdapterPluginChange>=>{
   await ready;
   if(!permit())return {status:'denied'};
   if(typeof id!=='string'||!admitted.has(id)||typeof enabled!=='boolean'||typeof expected!=='boolean')return {status:'invalid'};
   if(busy)return {status:'busy'};
   const old=runtime.status(id)?.status==='ACTIVE';
   if(old!==expected)return {status:'conflict',plugin:info(id)};
   busy=true;
   try{
    if(!preference.save(id,enabled)){errors.set(id,'ERR_ADAPTER_PREFERENCE_UNAVAILABLE');return {status:'unavailable',plugin:info(id)};}
    if(!permit()){
     if(!preference.save(id,old))errors.set(id,'ERR_ADAPTER_PREFERENCE_ROLLBACK');
     return {status:'denied'};
    }
    if(old!==enabled){
     const ok=enabled?(await runtime.activate(id))?.status==='ACTIVE':(await runtime.deactivate(id)).ok;
     if(!ok){if(!preference.save(id,old))errors.set(id,'ERR_ADAPTER_PREFERENCE_ROLLBACK');return {status:'unavailable',plugin:info(id)};}
     if(!permit()){
      const restored=old?(await runtime.activate(id))?.status==='ACTIVE':(await runtime.deactivate(id)).ok;
      if(!restored||!preference.save(id,old))errors.set(id,'ERR_ADAPTER_PREFERENCE_ROLLBACK');
      return {status:'denied'};
     }
    }
    errors.delete(id);
    return {status:'ready',plugin:info(id)};
   }catch{errors.set(id,'ERR_ADAPTER_LIFECYCLE');return {status:'unavailable',plugin:info(id)};}
   finally{busy=false;}
   },value=>diagnosticResult(value.status));
  }
 });
}
