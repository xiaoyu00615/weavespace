/** Trusted local CLI bootstrap: explicit project selection, no model keys. */
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline/promises';
import { realpathSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectAiProjects, buildAiHostConfig } from '../build-ai-host-config.mjs';
import { createAiBootstrapReceiptCodec } from '../../packages/ai/ai-bootstrap-receipt.ts';
export { validateBootstrap } from '../../packages/ai/ai-bootstrap-receipt.ts';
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
export function createBootstrapStore(store,vault,{kind='development'}={}){
 const codec=createAiBootstrapReceiptCodec(store,vault,kind);
 const root=realpathSync.native(resolve(store));
 const lock=join(root,'workspace.lock');
 return {
  exists:codec.exists,
  load:()=>codec.load().raw,
  save(raw){
   if(existsSync(lock))throw Error('Close Host normally before AI initialization');
   const pending=codec.stage(raw);
   if(existsSync(lock))throw Error('Host started during AI initialization; no receipt committed');
   pending.publish();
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
