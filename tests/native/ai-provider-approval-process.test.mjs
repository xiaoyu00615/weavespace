import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {runProviderApproval} from '../../apps/server/src/ai-provider-native-approval.ts';
import {PROBE_APPROVAL_SCRIPT} from '../../apps/server/src/ai-provider-probe-approval.ts';
import {PROVIDER_SAVE_SCRIPT} from '../../apps/server/src/ai-provider-save-approval.ts';
test('FEEDBACK-W01 actual Windows PowerShell parses localized trusted approval scripts; no interactive window in CI',()=>{
 assert.equal(process.platform,'win32');
 const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 for(const script of [PROBE_APPROVAL_SCRIPT,PROVIDER_SAVE_SCRIPT]){
  const encoded=Buffer.from(script,'utf8').toString('base64');
  const parse="$ErrorActionPreference = 'Stop'; $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); [void][scriptblock]::Create($s); [Console]::Out.Write('PARSED')";
  const result=execFileSync(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(parse,'utf16le').toString('base64')],{input:encoded,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result,'PARSED');assert.ok(script.includes('$form.TopMost = $true'));assert.ok(script.includes('$form.Add_Shown'));assert.ok(script.includes("$cancel.Text = '取消'"));
 }
});
test('FEEDBACK-W02 actual process exit and abort are distinguished, without bypassing the production dialog',async()=>{
 assert.equal(process.platform,'win32');
 const signal=()=>new AbortController().signal;
 assert.equal(await runProviderApproval("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED'); exit 0",'fixture',signal(),1024),true);
 assert.equal(await runProviderApproval("[void][Console]::In.ReadToEnd(); exit 1",'fixture',signal(),1024),false);
 assert.equal(await runProviderApproval("[void][Console]::In.ReadToEnd(); exit 2",'fixture',signal(),1024),'approval-unavailable');
 const abort=new AbortController();const t=setTimeout(()=>abort.abort(),300);
 try{assert.equal(await runProviderApproval("[void][Console]::In.ReadToEnd(); Start-Sleep -Seconds 30; exit 0",'fixture',abort.signal,1024),false);}finally{clearTimeout(t);}
});
