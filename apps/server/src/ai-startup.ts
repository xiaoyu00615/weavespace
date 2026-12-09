/** Trusted Host-side configuration. The file contains model metadata and explicit project grants, never API keys. */
import {lstatSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createAiHostExtension,type AiHostConfig} from './ai-host-extension.ts';
import type {LocalHostExtensionDeps,LocalHostExtension} from './server.ts';
import {validateModelCatalog,type CredentialVault,type ModelCatalogProfile} from '../../../packages/ai/global-model-config.ts';

type Loader=(path:string)=>unknown;
const loadNative=createRequire(import.meta.url);
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}

export interface AiStartupConfig {
 readonly version:1;
 readonly projects:readonly {readonly projectId:string;readonly rootToken:string}[];
 readonly catalog:readonly ModelCatalogProfile[];
}
export interface AiStartupFileStat {
 readonly size:number;
 isFile():boolean;
 isSymbolicLink():boolean;
}
export interface AiStartupFileSystem {
 lstat(path:string):AiStartupFileStat;
 readFile(path:string,encoding:'utf8'):string;
}
const nodeFileSystem:AiStartupFileSystem={
 lstat:path=>lstatSync(path),
 readFile:(path,encoding)=>readFileSync(path,encoding),
};

/** Parse and validate the entire non-secret config before loading native modules. */
export function parseAiStartupConfig(raw:string):AiStartupConfig{
 if(typeof raw!=='string'||!raw||Buffer.byteLength(raw,'utf8')>65536)throw Error('AI configuration unavailable');
 let value:unknown;
 try{value=JSON.parse(raw);}catch{throw Error('invalid AI startup config');}
 if(!exact(value,['version','projects','catalog'])||value.version!==1||!Array.isArray(value.projects)||
    value.projects.length>128||!Array.isArray(value.catalog))throw Error('invalid AI startup config');
 const seen=new Set<string>();
 const projects=value.projects.map(p=>{
  if(!exact(p,['projectId','rootToken'])||typeof p.projectId!=='string'||
     !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(p.projectId)||seen.has(p.projectId)||
     typeof p.rootToken!=='string'||!/^[0-9]+:[0-9]+:[0-9]+$/.test(p.rootToken))throw Error('invalid AI project config');
  seen.add(p.projectId);
  return Object.freeze({projectId:p.projectId,rootToken:p.rootToken});
 });
 const catalog=validateModelCatalog(value.catalog);
 return Object.freeze({version:1 as const,projects:Object.freeze(projects),catalog});
}

export function readAiStartup(raw:string|undefined,platform=process.platform,load:Loader=loadNative):
 ((deps:LocalHostExtensionDeps)=>LocalHostExtension)|undefined {
 if(raw===undefined)return undefined;
 if(platform!=='win32')throw Error('AI configuration unavailable');
 const config=parseAiStartupConfig(raw);
 const native=load('../../../packages/storage/native/windows/build/Release/ai_session_native.node') as AiHostConfig['native'];
 const vault=load('../../../packages/ai/native/windows/build/Release/ai_credential_vault.node') as CredentialVault;
 if(!native||!vault||typeof native.listNames!=='function'||typeof native.openDirectory!=='function'||
    typeof vault.read!=='function'||typeof vault.write!=='function'||typeof vault.remove!=='function')throw Error('AI native backend unavailable');
 return deps=>createAiHostExtension({...deps,config:{native,projects:config.projects,models:{
  catalog:config.catalog,vault,canUse:(actor)=>actor===deps.actorId&&!deps.isDisposed(),
  canManage:(actor)=>actor===deps.actorId&&!deps.isDisposed(),
 }}});
}

/** Read only the fixed ai-host.json child of the managed workspace store. */
export function readAiStartupFile(
 storeDir:string|undefined,
 platform=process.platform,
 load:Loader=loadNative,
 fs:AiStartupFileSystem=nodeFileSystem,
):((deps:LocalHostExtensionDeps)=>LocalHostExtension)|undefined{
 if(storeDir===undefined)return undefined;
 if(typeof storeDir!=='string'||!storeDir.trim())throw Error('AI configuration unavailable');
 if(platform!=='win32')throw Error('AI configuration unavailable');
 const path=resolve(storeDir,'ai-host.json');
 let stat:AiStartupFileStat;
 try{stat=fs.lstat(path);}
 catch(err){
  if((err as {code?:string}|undefined)?.code==='ENOENT')return undefined;
  throw Error('AI startup configuration unavailable');
 }
 if(!stat.isFile()||stat.isSymbolicLink()||!Number.isSafeInteger(stat.size)||stat.size<=0||stat.size>65536)
  throw Error('AI startup configuration unavailable');
 const raw=fs.readFile(path,'utf8');
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>65536)throw Error('AI startup configuration unavailable');
 return readAiStartup(raw,platform,load);
}
