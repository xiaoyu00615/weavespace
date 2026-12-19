/** Trusted CLI-side configuration. No project data or credentials in this JSON. */
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {createApprovedProviderStore} from './ai-approved-provider-store.ts';
import {createProviderManagement} from './ai-provider-management.ts';
import {approveProviderSaveOnWindows} from './ai-provider-save-approval.ts';
import {approveProviderProbeOnWindows} from './ai-provider-probe-approval.ts';
import {createRequire} from 'node:module';
import {createApprovedCatalogStore} from './ai-approved-catalog.ts';
import {approveCatalogOnWindows} from './ai-catalog-approval.ts';
import {createAiHostExtension,type AiHostConfig} from './ai-host-extension.ts';
import {composeProjectAuthorization} from './ai-project-authorization-wiring.ts';
import {isDevelopmentStore} from './store/store-kind.ts';
import type {LocalHostExtensionDeps,LocalHostExtension} from './server.ts';
import type {CredentialVault} from '../../../packages/ai/global-model-config.ts';
import {createAdapterPluginHost,createAdapterPluginPreference} from './ai-adapter-plugins.ts';
import {createApprovalPreference} from './ai-approval-preference.ts';
import type {ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
import type {ProjectAuthorizationApprovalDetails} from './ai-project-authorization-approval.ts';
import type {Logger} from '../../../packages/observability/index.ts';
import type {AiProviderApprovalMode} from '../../../packages/contracts/ai-provider-settings.ts';
/** Personal mode is an explicit local startup choice, only for marked development Stores.
 * Marker is an environment guard, not protection against malicious same-user native code.
 */
export function validateApprovalMode(mode:unknown,storeDir:string|undefined,enableProviderV2:boolean):AiProviderApprovalMode{
 if(mode==='strict')return mode;
 if(mode!=='personal'||!storeDir||!enableProviderV2)throw Error('AI approval mode unavailable');
 if(!isDevelopmentStore(storeDir))throw Error('AI approval mode requires development Store');
 return mode;
}
type Loader=(path:string)=>unknown;
const loadNative=createRequire(import.meta.url);
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}
export function readAiStartup(raw:string|undefined,platform=process.platform,load:Loader=loadNative,storeDir?:string,enableProviderV2=false,requestedApprovalMode:AiProviderApprovalMode|'auto'='strict',terminalApproval?:(remember:boolean,signal:AbortSignal)=>Promise<ProviderApprovalOutcome>,diagnosticLogger?:Logger,projectAuthorization=false,approveProjectAuthorization?:(details:ProjectAuthorizationApprovalDetails,signal:AbortSignal)=>Promise<boolean>):
 ((deps:LocalHostExtensionDeps)=>LocalHostExtension)|undefined {
 const startupMode=validateApprovalMode(requestedApprovalMode==='auto'?'personal':requestedApprovalMode,storeDir,enableProviderV2);
 if(raw===undefined)return undefined;
 if(platform!=='win32'||typeof raw!=='string'||!raw||Buffer.byteLength(raw,'utf8')>65536)throw Error('AI configuration unavailable');
 const value:unknown=JSON.parse(raw);
 if(!exact(value,['version','projects','catalog'])||value.version!==1||!Array.isArray(value.projects)||
    value.projects.length>128||!Array.isArray(value.catalog))throw Error('invalid AI startup config');
 if(startupMode==='personal'&&value.catalog.length!==0)throw Error('Personal mode requires managed provider settings');
 const projects=value.projects.map(p=>{
  if(!exact(p,['projectId','rootToken'])||typeof p.projectId!=='string'||typeof p.rootToken!=='string')throw Error('invalid project config');
  return Object.freeze({projectId:p.projectId,rootToken:p.rootToken});
 });
 const native=load('../../../packages/storage/native/windows/build/Release/ai_session_native.node') as AiHostConfig['native'];
 const vault=load('../../../packages/ai/native/windows/build/Release/ai_credential_vault.node') as CredentialVault;
 if(!native||!vault||typeof native.listNames!=='function'||typeof native.openDirectory!=='function'||typeof vault.read!=='function'||
 typeof vault.write!=='function'||typeof vault.remove!=='function')throw Error('AI native backend unavailable');
 const catalog=Object.freeze([...value.catalog]);
 return deps=>{
  // Composition happens only after the managed store has acquired its lock.
  const approved=storeDir?createApprovedCatalogStore(storeDir,vault):undefined;
  const candidate=enableProviderV2&&storeDir&&approved?createApprovedProviderStore(storeDir,vault):undefined;
  // An explicit trusted CLI V1 catalog is a supported legacy mode, not an
  // authenticated migration source. Never select it after a V2 receipt exists
  // (including an unreadable receipt), or when a V1 approved receipt exists.
  const explicitLegacy=candidate?.inspect().state==='absent'&&catalog.length>0&&approved?.inspect().state==='absent';
  const providerStore=explicitLegacy?undefined:candidate;
  // A migrated V2 catalog does not depend on the obsolete V1 receipt.
  const v2State=providerStore?.inspect().state;
  const active=v2State==='verified'||v2State==='unavailable'?[]:approved?approved.load(catalog):catalog;
  const models={catalog:active,vault,canUse:(actor:string)=>actor===deps.actorId&&!deps.isDisposed(),canManage:(actor:string)=>actor===deps.actorId&&!deps.isDisposed()};
  let preference:ReturnType<typeof createApprovalPreference>|undefined;
  if(providerStore&&storeDir&&(terminalApproval||requestedApprovalMode==='auto')){
   try{validateApprovalMode('personal',storeDir,enableProviderV2);preference=createApprovalPreference(storeDir,vault);}catch{/* release and unavailable stores remain strict */}
  }
  const approvalMode=requestedApprovalMode==='auto'?preference?.read()??'strict':startupMode;
  const providerManagement=providerStore&&storeDir&&approved?createProviderManagement({
   store:providerStore,legacy:approved,models,
   adapterPlugins:createAdapterPluginHost(createAdapterPluginPreference(storeDir,vault),undefined,diagnosticLogger),
   diagnosticLogger,
   storeScope:realpathSync.native(resolve(storeDir)).toLowerCase(),actorId:deps.actorId,
   authorize:()=>!deps.isDisposed(),approvalMode,...(preference&&terminalApproval?{modePreference:preference,approveMode:terminalApproval}:{}),approveSave:approveProviderSaveOnWindows,approveProbe:approveProviderProbeOnWindows,
  }):undefined;
  // Explicit development-only capability: requires both the startup request and
  // an owned-read proof handed over by the Host after it locked a development Store.
  const authorization=projectAuthorization?composeProjectAuthorization(deps,vault,approveProjectAuthorization):undefined;
  const authorityDeps=authorization?.status==='ready'
   ?{projectAdmission:authorization.admission,projectAuthorization:authorization.control}
   :{};
  const authorityConfig=authorization?.status==='unavailable'?{projectAuthorityUnavailable:true as const}:{};
  return createAiHostExtension({...deps,...authorityDeps,config:{native,projects:authorization?authorization.projects:projects,models,
   ...(providerManagement?{providerManagement}:approved?{catalogActivation:{store:approved,approve:approveCatalogOnWindows}}:{}),...authorityConfig}});
 };
}
