/** Trusted native confirmation for AI project authorization. Text arrives through stdin only. */
import {runProviderApproval} from './ai-provider-native-approval.ts';

export const PROJECT_AUTHORIZATION_APPROVAL_SCRIPT=[
 "$ErrorActionPreference = 'Stop'",
 'try {',
 '  Add-Type -AssemblyName System.Windows.Forms | Out-Null',
 '  Add-Type -AssemblyName System.Drawing | Out-Null',
 '  $encoded = [Console]::In.ReadToEnd()',
 '  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))',
 '  $form = New-Object System.Windows.Forms.Form',
 "  $form.Text = 'WeaveSpace - AI 项目授权'",
 '  $form.Width = 820; $form.Height = 480; $form.StartPosition = "CenterScreen"',
 '  $form.TopMost = $true; $form.ShowInTaskbar = $true',
 '  $message = New-Object System.Windows.Forms.Label',
 "  $message.Text = '请核对项目名称与本机根目录。此操作只改变普通 AI 对该项目的访问授权，不修改项目文件、交付权限或 API 密钥。'",
 '  $message.Dock = "Top"; $message.Height = 60',
 '  $details = New-Object System.Windows.Forms.TextBox',
 '  $details.Multiline = $true; $details.ReadOnly = $true; $details.WordWrap = $true',
 '  $details.ScrollBars = "Vertical"; $details.Dock = "Fill"; $details.MaxLength = 16384',
 '  $details.Text = $text.Replace([string][char]10, [Environment]::NewLine)',
 '  if ($details.Text.Replace([Environment]::NewLine, [string][char]10) -cne $text) { exit 2 }',
 '  $buttons = New-Object System.Windows.Forms.FlowLayoutPanel',
 '  $buttons.Dock = "Bottom"; $buttons.Height = 48',
 '  $cancel = New-Object System.Windows.Forms.Button',
 "  $cancel.Text = '拒绝'; $cancel.Width = 150; $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel",
 '  $approve = New-Object System.Windows.Forms.Button',
 "  $approve.Text = '确认此操作'; $approve.Width = 200; $approve.DialogResult = [System.Windows.Forms.DialogResult]::OK",
 '  $buttons.Controls.Add($cancel); $buttons.Controls.Add($approve)',
 '  $form.Controls.Add($details); $form.Controls.Add($buttons); $form.Controls.Add($message)',
 '  $form.CancelButton = $cancel; $form.ActiveControl = $cancel',
 '  $form.Add_Shown({ $form.Activate() })',
 '  if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 1 }',
 "  [Console]::Out.Write('APPROVED'); exit 0",
 '} catch { exit 2 }',
].join('\n');

export const PROJECT_AUTHORIZATION_APPROVAL_MAX_BYTES=8192;

export type ProjectAuthorizationApprovalDetails=Readonly<{
 operation:'grant'|'revoke';
 name:string;
 rootDir?:string;
}>;

/** Escape control, bidi and separator characters so names or paths cannot spoof extra prompt lines. */
function oneLine(value:string):string{
 return value.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}

export function projectAuthorizationApprovalText(d:ProjectAuthorizationApprovalDetails):string{
 return [
  d.operation==='grant'?'操作：允许普通 AI 访问该项目':'操作：撤销普通 AI 对该项目的访问',
  '项目：'+oneLine(d.name),
  d.rootDir?'本机项目根目录：'+oneLine(d.rootDir)
   :d.operation==='grant'?'本机项目根目录：当前不可读（无法确认该根目录）'
   :'本机项目根目录：当前不可读（仍可撤销历史授权）',
  d.operation==='grant'
   ?'批准后：普通 AI 会话可使用该项目的已保存内容；不授予交付或文件编辑权限。'
   :'批准后：普通 AI 将不能继续访问该项目；进行中的请求不会被强制中断。',
 ].join('\n');
}

export async function approveProjectAuthorizationOnWindows(details:ProjectAuthorizationApprovalDetails,signal:AbortSignal):Promise<boolean>{
 const outcome=await runProviderApproval(
  PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,
  projectAuthorizationApprovalText(details),
  signal,
  PROJECT_AUTHORIZATION_APPROVAL_MAX_BYTES,
 );
 return outcome===true;
}
