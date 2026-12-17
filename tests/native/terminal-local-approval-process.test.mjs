import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {runProviderApproval} from '../../apps/server/src/ai-provider-native-approval.ts';
import {TERMINAL_APPROVAL_SCRIPT} from '../../plugins/terminal/host/terminal-local-approval.ts';
import {runNativeConfirmation} from '../../apps/server/src/windows-native-confirmation.ts';

test('T03DB2-W01 actual PS5.1 parses terminal confirmation; no interactive dialog in CI',()=>{
  assert.equal(process.platform,'win32');
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const parse="$ErrorActionPreference = 'Stop'; $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); [void][scriptblock]::Create($s); [Console]::Out.Write('PARSED')";
  const r=execFileSync(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(parse,'utf16le').toString('base64')],{
    input:Buffer.from(TERMINAL_APPROVAL_SCRIPT,'utf8').toString('base64'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r,'PARSED');assert.ok(TERMINAL_APPROVAL_SCRIPT.includes('$form.ActiveControl = $cancel'));
  assert.ok(TERMINAL_APPROVAL_SCRIPT.includes('$details.ReadOnly = $true'));
});
test('T03DB2-W02 shared close-observing transport exact stdout and abort; synthetic script only',async()=>{
  const signal=()=>new AbortController().signal;
  assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED'); exit 0",'fixture',signal(),1024,true),true);
  assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED '); exit 0",'fixture',signal(),1024,true),'approval-unavailable');
  assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); exit 1",'fixture',signal(),1024,true),false);
  const c=new AbortController(),timer=setTimeout(()=>c.abort(),300);
  try{assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); Start-Sleep -Seconds 30; exit 0",'fixture',c.signal,1024,true),false);}
  finally{clearTimeout(timer);}
});

test('C2-W03 actual Windows child excludes V2 until close-observing abort; no interactive UI',async()=>{
 assert.equal(process.platform,'win32');
 const c=new AbortController();
 const hold=runNativeConfirmation("[void][Console]::In.ReadToEnd(); Start-Sleep -Seconds 30; exit 0",'fixture',c.signal,1024,true);
 try{
  assert.equal(await runProviderApproval("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED'); exit 0",'fixture',new AbortController().signal,1024),'approval-unavailable');
 }finally{c.abort();assert.equal(await hold,false);}
 assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED'); exit 0",'fixture',new AbortController().signal,1024,true),true);
});
test('C2-W04 real asynchronous missing executable closes before next native approval',async()=>{
 assert.equal(process.platform,'win32');
 const old=process.env.SystemRoot;
 try{
  process.env.SystemRoot=join(old,'__weavespace_missing_'+randomUUID());
  assert.equal(await runNativeConfirmation('exit 0','fixture',new AbortController().signal,1024,true),'approval-unavailable');
 }finally{process.env.SystemRoot=old;}
 assert.equal(await runNativeConfirmation("[void][Console]::In.ReadToEnd(); [Console]::Out.Write('APPROVED'); exit 0",'fixture',new AbortController().signal,1024,true),true);
});
