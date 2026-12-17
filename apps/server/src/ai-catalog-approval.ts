/** Windows native approval: renderer data is displayed as text, never executable code. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {parseAiCatalog} from '../../../packages/contracts/ai-model-catalog.ts';
import {buildNativeConfirmationScript} from './windows-native-confirmation.ts';
export const APPROVAL_SCRIPT_SOURCE=buildNativeConfirmationScript({"title":"WeaveSpace - Approve AI provider catalog","message":"Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.","approve":"Approve for next startup"});
export type CatalogApproval=(catalog:unknown,signal:AbortSignal)=>Promise<boolean>;
/** Escape invisible direction/control characters so endpoint and model text cannot spoof the prompt. */
export function approvalText(catalog:unknown):string{
 const normalized=parseAiCatalog(catalog);
 return JSON.stringify(normalized,null,2).replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export const approveCatalogOnWindows:CatalogApproval=async(catalog,signal)=>{
 if(process.platform!=='win32'||signal.aborted)return false;
 const text=approvalText(catalog);
 const bytes=Buffer.from(text,'utf8');
 if(bytes.length>131072)return false;
 const systemRoot=process.env.SystemRoot;
 if(!systemRoot)return false;
 const exe=join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const encoded=Buffer.from(APPROVAL_SCRIPT_SOURCE,'utf16le').toString('base64');
 return new Promise<boolean>(resolve=>{
  try{
   const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',encoded],{
    shell:false,windowsHide:true,timeout:120000,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>resolve(!error&&!signal.aborted&&stdout==='APPROVED'));
   child.stdin?.on('error',()=>{});
   child.stdin?.end(bytes.toString('base64'));
  }catch{resolve(false);}
 });
};
