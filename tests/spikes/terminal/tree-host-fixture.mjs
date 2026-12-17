// Test-only actual adapter composition. No user project, browser or arbitrary command.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {writeFileSync,renameSync,existsSync,readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {createSessionSupervisor} from '../../../plugins/terminal/host/session-supervisor.ts';
import {createWindowsPtyAdapter} from '../../../plugins/terminal/host/windows-pty.ts';
import {canDeactivateTerminal} from '../../../packages/contracts/terminal.ts';

const [mode,root]=process.argv.slice(2);
const faultModes=['blocked-close','blocked-host-crash','close-proof-failure'];
const known=['close','host-crash','owner-crash','worker-crash','interrupt',...faultModes];
assert.ok(known.includes(mode)&&root&&process.platform==='win32');
const require=createRequire(import.meta.url);
const profileId=mode==='interrupt'?'windows-powershell-5.1':'cmd';
if(faultModes.includes(mode))writeFileSync(join(root,'fault-mode.txt'),mode);
const adapter=createWindowsPtyAdapter({ptyModuleEntry:require.resolve('node-pty'),
  jobModuleEntry:require.resolve(faultModes.includes(mode)?'./fault-job-fixture.cjs':'@seydx/win-job'),
  cwd:root,profileId,startupMs:20000,cleanupMs:8000,
  guard:{jobModuleEntry:require.resolve('@seydx/win-job'),deadlineMs:5000}});
const deadline=ms=>fn=>{const t=setTimeout(fn,ms);return ()=>clearTimeout(t);};
const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:adapter.acquire,
  scheduleStartupDeadline:deadline(25000),scheduleDeadline:deadline(12000)});
const a=s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId,operationId:'tree'});
const read=()=>s.read('fixture-client',a.session.sessionId);
const childFile=join(root,'fixture-child.cjs'),pidFile=join(root,'child.pid');
const put=(name,value)=>{
  const target=join(root,name);
  writeFileSync(target+'.tmp',JSON.stringify(value));renameSync(target+'.tmp',target);
};
function checkWrite(text){assert.equal(adapter.write(a.handle,text),true);}
async function line(command){
  if(profileId==='cmd')checkWrite(command+'\r');
  else {checkWrite(command);await delay(100);checkWrite('\r');}
}
async function until(fn,ms=20000,label='condition'){
  const end=Date.now()+ms;
  while(Date.now()<end){if(fn())return;await delay(25);}
  assert.fail('tree fixture deadline: '+label);
}
let text='';
const strip=t=>t.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
const pump=setInterval(()=>{
  const chunk=adapter.drainOutput(a.handle);
  if(typeof chunk==='string')text=(text+chunk).slice(-32768);
},20);
let result;
const interruptEvidence={childExitConfirmed:false,promptObserved:false,recoveryInputSent:false,recoveryOutputObserved:false};
try{
  assert.ok(!/["\r\n%!\x60$]/.test(process.execPath+childFile),'unsafe fixture path');
  writeFileSync(childFile,'require("node:fs").writeFileSync('+JSON.stringify(pidFile)+',String(process.pid));setInterval(()=>{},1000);');
  assert.equal((await s.start(a.handle)).phase,'running');
  await delay(600);
  await line((profileId==='cmd'?'':'& ')+'"'+process.execPath+'" "'+childFile+'"');
  await until(()=>existsSync(pidFile)&&/^[1-9]\d*$/.test(readFileSync(pidFile,'utf8')));
  const childPid=Number(readFileSync(pidFile,'utf8'));
  assert.ok(Number.isSafeInteger(childPid)&&childPid>0);
  assert.equal(read().phase,'running');
  put('ready.json',{mode,hostPid:process.pid,childPid,phase:read().phase});
  await until(()=>existsSync(join(root,'action.flag')),60000);
  if(mode==='host-crash')assert.fail('host-crash case must terminate fixture externally');
  if(mode==='interrupt'){
    text='';assert.equal(adapter.interrupt(a.handle),true);
    // Independent runner checks the retained child handle before allowing further input.
    await until(()=>existsSync(join(root,'interrupt-checked.flag')),15000,'retained child exit');
    interruptEvidence.childExitConfirmed=true;
    // Child exit can precede PSReadLine restoring an interactive prompt. Reuse
    // the 01A worker's post-interrupt prompt gate, not a blind command retry.
    // text was cleared immediately before Ctrl+C, so this is a new observation.
    await until(()=>/PS [^\n]*>\s*$/.test(strip(text)),15000,'post-interrupt PowerShell prompt');
    interruptEvidence.promptObserved=true;
    await delay(300);
    assert.equal(read().phase,'running');
    text='';
    await line("'WS-C-'+'AFTER-INTERRUPT'");
    interruptEvidence.recoveryInputSent=true;
    await until(()=>strip(text).includes('WS-C-AFTER-INTERRUPT'),10000,'transformed recovery output');
    interruptEvidence.recoveryOutputObserved=true;
    assert.equal(read().phase,'running');
  }
  if(mode==='worker-crash'||mode==='owner-crash'){
    await until(()=>read().phase==='closing'||read().phase==='failed');
  }
  const close=await s.close(a.handle);
  assert.equal(adapter.write(a.handle,'x'),false);
  const uncertain=mode==='owner-crash'||faultModes.includes(mode);
  assert.deepEqual(close,{status:uncertain?'unconfirmed':'released'});
  assert.equal(read().phase,uncertain?'closing':mode==='worker-crash'?'failed':'closed');
  assert.equal(canDeactivateTerminal(s.activity()),!uncertain);
  result={mode,ok:true,close:close.status,phase:read().phase,stopAllowed:canDeactivateTerminal(s.activity()),
    interruptRecovery:mode==='interrupt',...(mode==='interrupt'?{interruptEvidence}:{})};
}catch(e){
  result={mode,ok:false,error:e instanceof Error?e.name:'Error',phase:read()?.phase??null,
    ...(mode==='interrupt'?{interruptEvidence}:{})};
  console.error(e instanceof Error?e.stack:'fixture failed');process.exitCode=1;
}finally{
  clearInterval(pump);text='';
  try{await s.shutdown();}catch{process.exitCode=1;}
  put('host-result.json',result);
}
