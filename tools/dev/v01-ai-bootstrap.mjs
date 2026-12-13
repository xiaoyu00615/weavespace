/** Trusted local CLI bootstrap: explicit project selection, no model keys. */
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline/promises';
import { openSync, closeSync, readSync, writeFileSync, fsyncSync, lstatSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectAiProjects, buildAiHostConfig } from '../build-ai-host-config.mjs';
const MAX=65536;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const invalid=()=>Error('AI bootstrap receipt or configuration unavailable; use explicit AI initialization while Host is closed');
const require=createRequire(import.meta.url);

export function loadBootstrapVault(root){
 if(process.platform!=='win32')throw Error('AI bootstrap requires Windows');
 try{
  const native=require(join(root,'packages/storage/native/windows/build/Release/ai_session_native.node'));
  const vault=require(join(root,'packages/ai/native/windows/build/Release/ai_credential_vault.node'));
  if(typeof native.listNames!=='function'||typeof native.openDirectory!=='function'||!['read','write','remove'].every(k=>typeof vault[k]==='function'))throw Error();
  return vault;
 }catch{throw Error('AI native modules missing or unavailable; run npm run build:ai-native and node tools/build-ai-credential-native.mjs');}
}
export function validateBootstrap(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3||raw.version!==1||!Array.isArray(raw.projects)||raw.projects.length>128||!Array.isArray(raw.catalog)||raw.catalog.length!==0)throw invalid();
 const seen=new Set();
 for(const p of raw.projects){
  if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==2||typeof p.projectId!=='string'||!p.projectId||p.projectId.length>128||seen.has(p.projectId)||typeof p.rootToken!=='string'||!/^\d+:\d+:\d+$/.test(p.rootToken))throw invalid();
  seen.add(p.projectId);
 }
 return raw;
}
export function createBootstrapStore(store,vault,{kind='development'}={}){
 if(!['development','release'].includes(kind))throw invalid();
 const namespace=kind==='release'?'weavespace-release-ai-bootstrap-v1':'weavespace-dev-ai-bootstrap-v1';
 const root=realpathSync.native(resolve(store));
 if(!lstatSync(root).isDirectory())throw invalid();
 const target=hash(JSON.stringify([namespace,process.platform==='win32'?root.toLowerCase():root]));
 const checkRoot=()=>{if(realpathSync.native(resolve(store))!==root||!lstatSync(root).isDirectory())throw invalid();};
 function receipt(){
  const raw=vault.read(target);
  if(raw===null)return null;
  if(typeof raw!=='string'||raw.length>256)throw invalid();
  const m=/^v1:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([0-9a-f]{64})$/.exec(raw);
  if(!m)throw invalid();
  return {id:m[1],digest:m[2]};
 }
 const path=id=>join(root,(kind==='release'?'ai-release-bootstrap-':'ai-dev-bootstrap-')+id+'.json');
 function read(id){
  checkRoot();
  const file=path(id),s=lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>MAX||realpathSync.native(file)!==file)throw invalid();
  const fd=openSync(file,'r');
  try{
   const buf=Buffer.alloc(MAX+1);let size=0;
   while(size<buf.length){const n=readSync(fd,buf,size,buf.length-size,null);if(!n)break;size+=n;}
   if(size>MAX)throw invalid();
   return buf.subarray(0,size);
  }finally{closeSync(fd);}
 }
 return {
  exists(){return receipt()!==null;},
  load(){
   const r=receipt();if(!r)throw invalid();
   const bytes=read(r.id);if(hash(bytes)!==r.digest)throw invalid();
   try{validateBootstrap(JSON.parse(bytes.toString('utf8')));}catch{throw invalid();}
   return bytes.toString('utf8');
  },
  save(raw){
   checkRoot();if(existsSync(join(root,'workspace.lock')))throw Error('Close Host normally before AI initialization');
   const bytes=Buffer.from(JSON.stringify(validateBootstrap(raw),null,2)+'\n','utf8');
   if(bytes.length>MAX)throw invalid();
   const id=randomUUID(),fd=openSync(path(id),'wx',0o600);
   try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
   if(!read(id).equals(bytes))throw invalid();
   checkRoot();if(existsSync(join(root,'workspace.lock')))throw Error('Host started during AI initialization; no receipt committed');
   const value='v1:'+id+':'+hash(bytes);
   if(!vault.write(target,value)||vault.read(target)!==value)throw invalid();
  }
 };
}
export function selectProjects(input,eligible){
 if(typeof input==='string'&&input.trim()==='NONE')return [];
 if(typeof input!=='string'||!/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(input))throw Error('Enter explicit project numbers separated by commas');
 const indexes=input.split(',').map(x=>Number(x.trim()));
 if(indexes.some(n=>!Number.isSafeInteger(n)||n<1||n>eligible.length)||new Set(indexes).size!==indexes.length)throw Error('Invalid or duplicate project selection');
 return indexes.map(n=>eligible[n-1].projectId);
}
function safeDisplay(value){
 return JSON.stringify(String(value)).replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export async function initializeDevAi(root,store,{kind='development'}={}){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('AI initialization requires your interactive local terminal');
 const vault=loadBootstrapVault(root);
 const {eligible,skipped}=inspectAiProjects(store);
 if(!eligible.length)console.log('No eligible projects. Choose NONE to configure AI without granting project access.');
 const persisted=createBootstrapStore(store,vault,{kind});
 console.log((kind==='release'?'RELEASE AI':'DEV AI')+' | store='+store);
 console.log('Choose only projects to authorize for AI chat; all others remain excluded.');
 eligible.forEach((p,i)=>console.log((i+1)+'. '+safeDisplay(p.name)+' ('+safeDisplay(p.projectId)+')'));
 console.log('Ineligible projects excluded: '+skipped.length);
 const reader=createInterface({input:process.stdin,output:process.stdout});
 try{
  const ids=selectProjects(await reader.question('Project numbers (comma separated), or NONE for settings only: '),eligible);
  // Re-read disk and exact root identity after the user selects.
  const config=buildAiHostConfig({storeDir:store,projectIds:ids,catalog:[],allowEmpty:true,allowNoProjects:true});
  console.log('Selected project IDs: '+ids.map(safeDisplay).join(', '));
  console.log(persisted.exists()?'This replaces the previous AI project allowlist. Approved provider catalogs and keys are unchanged.':'This enables AI with an empty initial model catalog. Approved provider catalogs and keys are unchanged.');
  if(await reader.question('Type APPROVE to save this local authorization: ')!=='APPROVE'){console.log('Cancelled; no configuration saved.');return;}
  const current=buildAiHostConfig({storeDir:store,projectIds:ids,catalog:[],allowEmpty:true,allowNoProjects:true});
  if(JSON.stringify(current)!==JSON.stringify(config))throw Error('Project identity changed during approval; no configuration saved');
  persisted.save(current);
  console.log(kind==='release'?'AI authorization saved. Start the current installed version with explicit --ai or the desktop AI option.':'AI authorization saved. Run npm run dev:ai with the same --store (if specified).');
 }finally{reader.close();}
}
