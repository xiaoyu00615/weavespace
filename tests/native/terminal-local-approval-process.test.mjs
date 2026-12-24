import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,fork} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {runProviderApproval} from '../../apps/server/src/ai-provider-native-approval.ts';
import {TERMINAL_APPROVAL_SCRIPT} from '../../plugins/terminal/host/terminal-local-approval.ts';
import {runNativeConfirmation} from '../../apps/server/src/windows-native-confirmation.ts';
import {attachAiModeTerminal} from '../../tools/dev/ai-mode-terminal.mjs';

const parentIpcFixture=fileURLToPath(new URL('../spikes/terminal/security/parent-ipc-child-fixture.mjs',import.meta.url));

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

test('T5G4-W05 real Windows child processes: parent prompt answer/close and live native dialog stay independent',async()=>{
 assert.equal(process.platform,'win32');
 const dir=mkdtempSync(join(tmpdir(),'ws-gate4-win-'));
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 async function waitFile(path,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(existsSync(path))return JSON.parse(readFileSync(path,'utf8'));await wait(30);}throw Error('fixture outcome missing');}
 async function waitCode(lines){const end=Date.now()+15000;while(Date.now()<end&&!lines.some(l=>/\bTRUST [A-F0-9]{8}\b/.test(l)))await wait(20);const line=lines.find(l=>/\bTRUST [A-F0-9]{8}\b/.test(l));assert.ok(line,'parent prompt did not print TRUST code');return line.match(/\bTRUST ([A-F0-9]{8})\b/)[1];}
 const nativeScript="[void][Console]::In.ReadToEnd(); Start-Sleep -Milliseconds 900; [Console]::Out.Write('APPROVED'); exit 0";
 try{
  const out1=join(dir,'parent-answer.json');
  const host1=fork(parentIpcFixture,['approve-after-junk',out1],{execArgv:['--experimental-strip-types'],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  const lines1=[];const broker1=attachAiModeTerminal(host1,line=>lines1.push(line));
  try{
   const code=await waitCode(lines1);
   const native=runNativeConfirmation(nativeScript,'fixture',new AbortController().signal,1024,true);
   assert.equal(broker1.line('TRUST '+code),true);
   assert.deepEqual(await waitFile(out1),{mode:'approve-after-junk',outcome:true});
   assert.equal(await native,true,'parent approval must not disturb the live native dialog child');
  }finally{try{broker1.close();}catch{};try{if(host1.connected)host1.kill();}catch{}}
  const out2=join(dir,'parent-close.json');
  const host2=fork(parentIpcFixture,['approve-after-junk',out2],{execArgv:['--experimental-strip-types'],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  const lines2=[];const broker2=attachAiModeTerminal(host2,line=>lines2.push(line));
  try{
   await waitCode(lines2);
   const native=runNativeConfirmation(nativeScript,'fixture',new AbortController().signal,1024,true);
   broker2.close();
   assert.deepEqual(await waitFile(out2),{mode:'approve-after-junk',outcome:false});
   assert.equal(await native,true,'parent close acknowledgement must not abort the live native dialog child');
  }finally{try{broker2.close();}catch{};try{if(host2.connected)host2.kill();}catch{}}
 }finally{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});
