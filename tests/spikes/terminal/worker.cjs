// One terminal-session worker per process. No arbitrary commands or project files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const [kind, report] = process.argv.slice(2);
const root=path.dirname(report);
const state={kind,mode:'conpty-default',phase:'waiting',checks:[]};
const writeReport=()=>{fs.writeFileSync(report+'.tmp',JSON.stringify(state,null,2));fs.renameSync(report+'.tmp',report)};
const check=(name,details={})=>{state.checks.push({name,...details});writeReport()};
const known=new Set(['cmd','powershell','interrupt','cycle','race','tree']);
const system=process.env.SystemRoot;
assert.ok(known.has(kind)&&system&&path.isAbsolute(system));
const powershell=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
const cmd=path.join(system,'System32','cmd.exe');
// Record asynchronous native faults without suppressing Node's fatal behavior.
process.on('uncaughtExceptionMonitor', e=>{
  state.phase='failed';state.error=String(e.stack||e);
  writeReport();
});
function spawn(pty,exe,args) {
  assert.ok(fs.existsSync(exe));
  const env={}; for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS']) {
    const value=Object.entries(process.env).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1];if(value!==undefined)env[key]=value;
  }
  env.TERM='xterm-256color';
  const t=pty.spawn(exe,args,{name:'xterm-256color',cols:80,rows:24,cwd:root,env,useConpty:true,useConptyDll:false});
  const s={t,out:'',exit:null};
  s.data=t.onData(data=>{s.out=(s.out+data).slice(-131072)});
  s.end=t.onExit(e=>{s.exit=e;s.data.dispose();s.end.dispose()});
  return s;
}
const plain=s=>s.out.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
async function until(s,re,ms=12000) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){if(re.test(plain(s)))return;if(s.exit)break;await delay(30)}
  throw Error('missing '+re.source+'; exit='+JSON.stringify(s.exit)+'; rawTail='+JSON.stringify(s.out.slice(-1800))+'; plainTail='+JSON.stringify(plain(s).slice(-1200)));
}
async function waitExit(s,ms=12000){const end=Date.now()+ms;while(!s.exit&&Date.now()<end)await delay(30);assert.ok(s.exit,'PTY exit timed out');return s.exit}
const send=(s,str)=>s.t.write(str+'\r');
async function sendLine(s,str,isPs){if(isPs){s.t.write(str);await delay(80);s.t.write('\r')}else send(s,str)}
const psPrompt=/PS [^\n]*>\s*$/;
const cmdPrompt=/[A-Za-z]:\\[^\n]*>\s*$/i;
async function ready(s,isPs) {
  // Seed a deterministic readiness marker in the shell's startup command, not
  // by racing the first interactive keystroke against ConPTY initialization.
  await until(s,/WS-READY/,20000);
  await until(s,isPs?psPrompt:cmdPrompt,15000);
  await delay(300);
}
async function waitSignal(name,ms=25000) {
  const untilAt=Date.now()+ms;
  while(Date.now()<untilAt){if(fs.existsSync(path.join(root,name)))return;await delay(30)}
  throw Error('supervisor signal missing: '+name);
}
async function admit(s) {
  state.shellPid=s.t.pid;state.phase='session-ready';writeReport();
  await waitSignal('session.go');
  state.phase='running';check('interactive-start',{pid:s.t.pid});
}
// A fresh output marker cannot occur verbatim in its own input command.
// This protects against PSReadLine echo/redraw being accepted as output.
async function output(s,command,expected,isPs) {
  assert.ok(!command.includes(expected),'marker is present in input command');
  s.out='';
  await sendLine(s,command,isPs);
  const pattern=new RegExp(expected.replace(/[.*+?^$(){}|[\]\\]/g,'\\const cmdArgs=['/D','/Q','/K','echo WS-READY'];'));
  await until(s,pattern);
  return plain(s);
}
const cmdArgs=['/D','/Q','/K','echo WS-READY'];
function psArgs(){const encoded=Buffer.from("Write-Output 'WS-READY'",'utf16le').toString('base64');return ['-NoLogo','-NoProfile','-NoExit','-EncodedCommand',encoded];}
function fixtureCommand(isPs,file) {
  assert.ok(!/["\r\n]/.test(process.execPath+file));
  return (isPs?'& ':'')+'"'+process.execPath+'" "'+file+'"';
}
async function run(pty) {
  const isPs=kind==='powershell'||kind==='interrupt';
  const s=spawn(pty,isPs?powershell:cmd,isPs?psArgs():cmdArgs);
  await ready(s,isPs);await admit(s);
  if(kind==='cycle'||kind==='race'){
    await output(s,'echo WS-^RACE-READY','WS-RACE-READY',false);
    send(s,'exit 0');
    if(kind==='race'){
      // Keep writing real synthetic input while the exit event is pending.
      // Do not hide synchronous or async native errors. Stop at the exit event.
      let writes=0;
      const deadline=Date.now()+8000;
      while(!s.exit&&Date.now()<deadline){
        s.t.write(' ');writes++;await delay(10);
      }
      assert.ok(writes>0&&s.exit,'input pump did not overlap observed exit');
      assert.equal(s.exit.exitCode,0);
      // Guarded late admission: no native write after the observed exit event.
      const lateWrite=()=>{if(s.exit)return false;s.t.write(' ');return true};
      assert.equal(lateWrite(),false);
      check('concurrent-exit-input',{writes,exitObserved:true,lateInputRejected:true,exitCode:s.exit.exitCode});
      // Give asynchronous I/O faults time to surface before worker termination.
      await delay(2500);
    }else{
      const e=await waitExit(s);assert.equal(e.exitCode,0);
      check('natural-exit-cycle',{exitCode:e.exitCode});
      await delay(1200);
    }
    return;
  }
  if(kind==='cmd'){
    send(s,'set WS_SPIKE_MARK=CMD_OK');
    await output(s,'echo WS-%WS_SPIKE_MARK%','WS-CMD_OK',false);check('cmd-roundtrip');
  }else if(kind==='powershell'){
    await output(s,'Write-Output WS-PS-$($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)','WS-PS-5.1',true);
    check('powershell-5.1');
    // Actual typed Chinese input, negative control (assignment produces no
    // transformed marker), then an output-only marker containing reversed input.
    const expected='WS-UNICODE-文中';
    const negative=await output(s,"$v='中文'; 'WS-'+'ASSIGN-OK'",'WS-ASSIGN-OK',true);
    assert.ok(!negative.includes(expected),'negative control emitted result');
    check('unicode-negative-control',{unexpectedResult:false});
    const result=await output(s,"'WS-'+'UNICODE-'+$v[1]+$v[0]",expected,true);
    assert.ok(result.includes(expected));
    check('unicode-input-output',{typed:'中文',returned:'文中',outputDistinctFromInput:true});
    s.t.resize(101,37);await delay(500);
    await output(s,'Write-Output WS-SIZE-$([Console]::WindowWidth)x$([Console]::WindowHeight)','WS-SIZE-101x37',true);
    check('resize',{cols:101,rows:37});
  }else{
    const childFile=path.join(root,'child-'+kind+'.cjs');
    const pidFile=path.join(root,'child-'+kind+'.pid');
    fs.writeFileSync(childFile,'require("node:fs").writeFileSync('+JSON.stringify(pidFile)+',String(process.pid));console.log("WS-CHILD-READY");setInterval(()=>{},1000);');
    s.out='';await sendLine(s,fixtureCommand(isPs,childFile),isPs);await until(s,/WS-CHILD-READY/);
    assert.ok(fs.existsSync(pidFile));state.childPid=Number(fs.readFileSync(pidFile,'utf8'));
    check('long-lived-child');
    if(kind==='tree'){state.phase='tree-ready';writeReport();await new Promise(()=>{});return}
    // Supervisor retains the actual child handle while it is alive. Do not
    // mistake returning to a prompt or an echoed command for child termination.
    state.phase='interrupt-ready';writeReport();await waitSignal('interrupt.go');
    s.out='';s.t.write('\x03');await until(s,psPrompt,15000);
    await output(s,"'WS-'+'AFTER-CTRL-C'",'WS-AFTER-CTRL-C',true);
    state.phase='interrupt-returned';writeReport();await waitSignal('interrupt.checked');
    state.phase='running';check('ctrl-c-return-to-shell',{childExitVerifiedBySupervisor:true});
  }
  await sendLine(s,'exit 0',isPs);const e=await waitExit(s);assert.equal(e.exitCode,0);
  await delay(1200);check('natural-exit',{exitCode:e.exitCode});
}
(async()=>{
  const rl=readline.createInterface({input:process.stdin});
  const [go]=await once(rl,'line');rl.close();process.stdin.pause();
  assert.equal(go,'GO','supervisor must assign job before admission');
  state.phase='running';writeReport();
  try{
    const pty=require('node-pty');
    await run(pty);
    state.phase='passed';writeReport();
  }catch(e){state.phase='failed';state.error=String(e.stack||e);writeReport();process.exitCode=1}
  await delay(1000);
  state.activeResources=process.getActiveResourcesInfo();
  state.activeHandles=process._getActiveHandles().map(h=>h.constructor?.name||typeof h);
  writeReport();
  // This is the session worker process. Exiting it is the designed teardown:
  // the owning Job Object then reaps any remaining ConPTY host/descendants.
  if(state.phase==='passed')process.exit(0);
  process.exit(1);
})().catch(e=>{state.phase='failed';state.error=String(e.stack||e);writeReport();process.exit(1)});
