/** Windows native approval: renderer data is displayed as text, never executable code. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {parseAiCatalog} from '../../../packages/contracts/ai-model-catalog.ts';
export const APPROVAL_SCRIPT_SOURCE=[
 "$ErrorActionPreference = 'Stop'",
 'try {',
 '  Add-Type -AssemblyName System.Windows.Forms | Out-Null',
 '  Add-Type -AssemblyName System.Drawing | Out-Null',
 '  $encoded = [Console]::In.ReadToEnd()',
 '  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))',
 '  $form = New-Object System.Windows.Forms.Form',
 "  $form.Text = 'WeaveSpace - Approve AI provider catalog'",
 '  $form.Width = 900; $form.Height = 650; $form.StartPosition = "CenterScreen"',
 '  $form.TopMost = $true',
 '  $message = New-Object System.Windows.Forms.Label',
 "  $message.Text = 'Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.'",
 '  $message.Dock = "Top"; $message.Height = 65',
 '  $details = New-Object System.Windows.Forms.TextBox',
 '  $details.Multiline = $true; $details.ReadOnly = $true; $details.WordWrap = $true',
 '  $details.ScrollBars = "Vertical"; $details.Dock = "Fill"; $details.MaxLength = 131072',
 '  $details.Text = $text.Replace([string][char]10, [Environment]::NewLine)',
 '  if ($details.Text.Replace([Environment]::NewLine, [string][char]10) -cne $text) { exit 2 }',
 '  $buttons = New-Object System.Windows.Forms.FlowLayoutPanel',
 '  $buttons.Dock = "Bottom"; $buttons.Height = 48',
 '  $cancel = New-Object System.Windows.Forms.Button',
 "  $cancel.Text = 'Cancel'; $cancel.Width = 150; $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel",
 '  $approve = New-Object System.Windows.Forms.Button',
 "  $approve.Text = 'Approve for next startup'; $approve.Width = 230; $approve.DialogResult = [System.Windows.Forms.DialogResult]::OK",
 '  $buttons.Controls.Add($cancel); $buttons.Controls.Add($approve)',
 '  $form.Controls.Add($details); $form.Controls.Add($buttons); $form.Controls.Add($message)',
 '  $form.CancelButton = $cancel; $form.ActiveControl = $cancel',
 '  if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 1 }',
 "  [Console]::Out.Write('APPROVED'); exit 0",
 '} catch { exit 2 }'
].join('\n');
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
    shell:false,windowsHide:false,timeout:120000,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>resolve(!error&&!signal.aborted&&stdout==='APPROVED'));
   child.stdin?.on('error',()=>{});
   child.stdin?.end(bytes.toString('base64'));
  }catch{resolve(false);}
 });
};
