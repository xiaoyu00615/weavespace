/** Trusted native approval for a single explicitly requested probe, never secret text. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {APPROVAL_SCRIPT_SOURCE} from './ai-catalog-approval.ts';
import type {ProbeApprovalDetails} from './ai-provider-probe.ts';
export const PROBE_APPROVAL_SCRIPT=APPROVAL_SCRIPT_SOURCE
 .replace('WeaveSpace - Approve AI provider catalog','WeaveSpace - Approve AI provider connection')
 .replace('Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.','Allow one AI connection request to the exact destination shown? A configured or entered API key will be sent. This may incur usage charges. No configuration is saved.')
 .replace('Approve for next startup','Allow one request');
export function probeApprovalText(d:ProbeApprovalDetails){
 // Pick fields explicitly; never serialize caller extras or credentials.
 return JSON.stringify({operation:d.operation,endpoint:d.endpoint,providerId:d.providerId,modelId:d.modelId,credentialSource:d.credentialSource},null,2)
 .replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export async function approveProviderProbeOnWindows(details:ProbeApprovalDetails,signal:AbortSignal):Promise<boolean>{
 if(process.platform!=='win32'||signal.aborted||!process.env.SystemRoot)return false;
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const bytes=Buffer.from(probeApprovalText(details),'utf8');
 if(bytes.length>8192)return false;
 return new Promise(resolve=>{
  try{
   const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(PROBE_APPROVAL_SCRIPT,'utf16le').toString('base64')],{
    shell:false,windowsHide:true,timeout:120000,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>resolve(!error&&!signal.aborted&&stdout==='APPROVED'));
   child.stdin?.on('error',()=>{});child.stdin?.end(bytes.toString('base64'));
  }catch{resolve(false);}
 });
}
