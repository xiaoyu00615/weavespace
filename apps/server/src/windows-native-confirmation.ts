/** Shared trusted Windows confirmation transport; no renderer-supplied script. */
import {execFile} from 'node:child_process';
import {join} from 'node:path';
export type NativeConfirmationOutcome=boolean|'approval-timeout'|'approval-unavailable';
export const NATIVE_CONFIRMATION_MS=60_000;
export function runNativeConfirmation(script:string,text:string,signal:AbortSignal,maxBytes:number,observeClose=false):Promise<NativeConfirmationOutcome>{
 if(signal.aborted)return Promise.resolve(false);
 if(process.platform!=='win32'||!process.env.SystemRoot)return Promise.resolve('approval-unavailable');
 const bytes=Buffer.from(text,'utf8');
 if(bytes.length>maxBytes)return Promise.resolve('approval-unavailable');
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise(resolve=>{
  let closed=false,outcome:NativeConfirmationOutcome|undefined;
  const complete=(value:NativeConfirmationOutcome)=>{
   outcome=value;
   if(!observeClose||closed)resolve(signal.aborted?false:value);
  };
  try{
   const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    shell:false,windowsHide:true,timeout:NATIVE_CONFIRMATION_MS,maxBuffer:4096,encoding:'utf8',signal,
   },(error,stdout)=>{
    if(signal.aborted)return complete(false);
    if(!error)return complete(stdout==='APPROVED'?true:'approval-unavailable');
    if(error.code===1)return complete(false);
    return complete(error.killed?'approval-timeout':'approval-unavailable');
   });
   // execFile's abort callback can precede child close. Terminal single-flight
   // retains its slot until the actual child and stdio close are observed.
   child.once('close',()=>{closed=true;if(outcome!==undefined)resolve(signal.aborted?false:outcome);});
   child.stdin?.on('error',()=>{});child.stdin?.end(bytes.toString('base64'));
  }catch{resolve('approval-unavailable');}
 });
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
