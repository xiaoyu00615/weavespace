/** Shared trusted Windows confirmation transport; no renderer-supplied script. */
import {startNativeDialog} from './native-dialog-process.ts';
import {join} from 'node:path';
export type NativeConfirmationOutcome=boolean|'approval-timeout'|'approval-unavailable';
export const NATIVE_CONFIRMATION_MS=60_000;
export async function runNativeConfirmation(script:string,text:string,signal:AbortSignal,maxBytes:number,observeClose=false,timeoutMs:60000|120000=NATIVE_CONFIRMATION_MS):Promise<NativeConfirmationOutcome>{
 if(signal.aborted)return false;
 if(process.platform!=='win32'||!process.env.SystemRoot)return 'approval-unavailable';
 const bytes=Buffer.from(text,'utf8');
 if(bytes.length>maxBytes)return 'approval-unavailable';
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const dialog=startNativeDialog(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  shell:false,windowsHide:false,timeout:timeoutMs,maxBuffer:4096,encoding:'utf8',signal,
 },bytes.toString('base64'));
 if(!dialog)return 'approval-unavailable';
 const {error,stdout}=await dialog.result;
 if(observeClose)await dialog.closed;
 if(signal.aborted)return false;
 if(error===null)return stdout==='APPROVED'?true:'approval-unavailable';
 const failure=error as {code?:unknown;killed?:unknown}|undefined;
 if(failure?.code===1)return false;
 return failure?.killed===true?'approval-timeout':'approval-unavailable';
}
/** Fixed trusted UI text, never interpolates renderer data into executable script. */
export function localizeNativeConfirmation(script:string){
 return script.replace("$cancel.Text = 'Cancel'","$cancel.Text = '取消'")
  .replace('$form.CancelButton = $cancel; $form.ActiveControl = $cancel',
   '$form.CancelButton = $cancel; $form.ActiveControl = $cancel\n  $form.ShowInTaskbar = $true\n  $form.Add_Shown({ $form.Activate() })');
}

/** Static code-owned copy only; dynamic display text travels through stdin. */
export function buildNativeConfirmationScript(copy:Readonly<{title:string;message:string;approve:string}>):string{
 const quote=(s:string)=>"'"+s.replace(/'/g,"''")+"'";
 return [
 "$ErrorActionPreference = 'Stop'",
 'try {',
 '  Add-Type -AssemblyName System.Windows.Forms | Out-Null',
 '  Add-Type -AssemblyName System.Drawing | Out-Null',
 '  $encoded = [Console]::In.ReadToEnd()',
 '  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))',
 '  $form = New-Object System.Windows.Forms.Form',
 `  $form.Text = ${quote(copy.title)}`,
 '  $form.Width = 900; $form.Height = 650; $form.StartPosition = "CenterScreen"',
 '  $form.TopMost = $true',
 '  $message = New-Object System.Windows.Forms.Label',
 `  $message.Text = ${quote(copy.message)}`,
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
 `  $approve.Text = ${quote(copy.approve)}; $approve.Width = 230; $approve.DialogResult = [System.Windows.Forms.DialogResult]::OK`,
 '  $buttons.Controls.Add($cancel); $buttons.Controls.Add($approve)',
 '  $form.Controls.Add($details); $form.Controls.Add($buttons); $form.Controls.Add($message)',
 '  $form.CancelButton = $cancel; $form.ActiveControl = $cancel',
 '  if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 1 }',
 "  [Console]::Out.Write('APPROVED'); exit 0",
 '} catch { exit 2 }'
].join('\n');
}
