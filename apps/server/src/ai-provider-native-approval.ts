/** V2 native approval transport. Legacy V1 remains unchanged. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
export type ProviderApprovalOutcome=boolean|'approval-timeout'|'approval-unavailable';
export const PROVIDER_APPROVAL_MS=60_000;
export function runProviderApproval(script:string,text:string,signal:AbortSignal,maxBytes:number):Promise<ProviderApprovalOutcome>{
 if(signal.aborted)return Promise.resolve(false);
 if(process.platform!=='win32'||!process.env.SystemRoot)return Promise.resolve('approval-unavailable');
 const bytes=Buffer.from(text,'utf8');
 if(bytes.length>maxBytes)return Promise.resolve('approval-unavailable');
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise(resolve=>{
  try{
   const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    shell:false,windowsHide:false,timeout:PROVIDER_APPROVAL_MS,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>{
    if(signal.aborted)return resolve(false);
    if(!error)return resolve(stdout==='APPROVED'?true:'approval-unavailable');
    if(error.code===1)return resolve(false);
    return resolve(error.killed?'approval-timeout':'approval-unavailable');
   });
   child.stdin?.on('error',()=>{});child.stdin?.end(bytes.toString('base64'));
  }catch{resolve('approval-unavailable');}
 });
}
/** Fixed trusted UI text, never interpolates renderer data into executable script. */
export function localizeProviderApproval(script:string){
 return script.replace("$cancel.Text = 'Cancel'","$cancel.Text = '取消'")
  .replace('$form.CancelButton = $cancel; $form.ActiveControl = $cancel',
   '$form.CancelButton = $cancel; $form.ActiveControl = $cancel\n  $form.ShowInTaskbar = $true\n  $form.Add_Shown({ $form.Activate() })');
}
