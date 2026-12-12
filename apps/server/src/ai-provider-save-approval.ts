/** Trusted native V2 save approval; never includes credential bytes. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {APPROVAL_SCRIPT_SOURCE} from './ai-catalog-approval.ts';
import {normalizeAiEndpoint} from '../../../packages/contracts/ai-model-catalog.ts';
import type {ProviderSaveApproval} from './ai-provider-management.ts';
export const PROVIDER_SAVE_SCRIPT=APPROVAL_SCRIPT_SOURCE
 .replace('WeaveSpace - Approve AI provider catalog','WeaveSpace - Save AI provider configuration')
 .replace('Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.','Save this complete AI configuration for subsequent requests? Review destinations and credential operations. No project permissions are changed.')
 .replace('Approve for next startup','Approve and save');
export function providerSaveApprovalText(d:ProviderSaveApproval):string{
 return JSON.stringify({migrateLegacy:d.migrateLegacy,providers:d.catalog.providers.map(p=>({id:p.id,name:p.name,protocol:p.protocol,endpoint:normalizeAiEndpoint(p.baseUrl,'base'),enabled:p.enabled,models:p.models})),credentialOperations:d.credentialOperations.map(e=>({providerId:e.providerId,operation:e.operation}))},null,2)
 .replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export async function approveProviderSaveOnWindows(details:ProviderSaveApproval,signal:AbortSignal):Promise<boolean>{
 if(process.platform!=='win32'||signal.aborted||!process.env.SystemRoot)return false;
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const bytes=Buffer.from(providerSaveApprovalText(details),'utf8');
 if(bytes.length>131072)return false;
 return new Promise(resolve=>{
  try{
   const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(PROVIDER_SAVE_SCRIPT,'utf16le').toString('base64')],{
    shell:false,windowsHide:true,timeout:120000,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>resolve(!error&&!signal.aborted&&stdout==='APPROVED'));
   child.stdin?.on('error',()=>{});child.stdin?.end(bytes.toString('base64'));
  }catch{resolve(false);}
 });
}
