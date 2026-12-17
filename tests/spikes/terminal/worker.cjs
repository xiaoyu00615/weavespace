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
const known=new Set(['cmd','powershell','interrupt','race','tree']);
const system=process.env.SystemRoot;
assert.ok(known.has(kind)&&system&&path.isAbsolute(system));
const powershell=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
const cmd=path.join(system,'System32','cmd.exe');
let activePty=null;
function spawn(pty,exe,args) {
  assert.ok(fs.existsSync(exe));
  const env={}; for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS']) {
    const value=Object.entries(process.env).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1];if(value!==undefined)env[key]=value;
  }
  env.TERM='xterm-256color';
  const t=pty.spawn(exe,args,{name:'xterm-256color',cols:80,rows:24,cwd:root,env,useConpty:true,useConptyDll:false});
  const s={t,out:'',exit:null};
  activePty=s;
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
const psPrompt=/(?:^|\n)PS [^\n]*>\s*$/;
const cmdPrompt=/[A-Za-z]:\\[^\n]*>\s*$/i;
async function ready(s,isPs) {
  // Seed a deterministic readiness marker in the shell's startup command, not
  // by racing the first interactive keystroke against ConPTY initialization.
  await until(s,/WS-READY/,20000);
  await until(s,isPs?psPrompt:cmdPrompt,15000);
  await delay(300);
}
const cmdArgs=['/D','/Q','/K','echo WS-READY'];
function psArgs(){const encoded=Buffer.from("Write-Output 'WS-READY'",'utf16le').toString('base64');return ['-NoLogo','-NoProfile','-NoExit','-EncodedCommand',encoded];}
function fixtureCommand(isPs,file) {
  assert.ok(!/["\r\n]/.test(process.execPath+file));
  return (isPs?'& ':'')+'"'+process.execPath+'" "'+file+'"';
}
async function run(pty) {
  if(kind==='race'){
    const s=spawn(pty,cmd,cmdArgs);await ready(s,false);
    send(s,'echo WS-RACE-READY');await until(s,/WS-RACE-READY/);
    send(s,'exit');await waitExit(s);await delay(1200);
    check('natural-exit-cycle',{exitCode:s.exit.exitCode});
    return;
  }
  const isPs=kind==='powershell'||kind==='interrupt';
  const s=spawn(pty,isPs?powershell:cmd,isPs?psArgs():cmdArgs);
  await ready(s,isPs);check('interactive-start',{pid:s.t.pid});
  if(kind==='cmd'){
    send(s,'set WS_SPIKE_MARK=CMD_OK');send(s,'echo WS-%WS_SPIKE_MARK%');
    await until(s,/WS-CMD_OK/);check('cmd-roundtrip');
  }else if(kind==='powershell'){
    await sendLine(s,'Write-Output WS-PS-$($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)',true);
    await until(s,/WS-PS-5\.1/);check('powershell-5.1');
    await sendLine(s,'Write-Output WS-UNICODE-中文',true);
    await until(s,/WS-UNICODE-中文/);check('unicode-input-output');
    s.t.resize(101,37);await delay(500);
    await sendLine(s,'Write-Output WS-SIZE-$([Console]::WindowWidth)x$([Console]::WindowHeight)',true);
    await until(s,/WS-SIZE-101x37/);check('resize');
  }else{
    const childFile=path.join(root,'child-'+kind+'.cjs');
    const pidFile=path.join(root,'child-'+kind+'.pid');
    fs.writeFileSync(childFile,'require("node:fs").writeFileSync('+JSON.stringify(pidFile)+',String(process.pid));console.log("WS-CHILD-READY");setInterval(()=>{},1000);');
    await sendLine(s,fixtureCommand(isPs,childFile),isPs);await until(s,/WS-CHILD-READY/);
    assert.ok(fs.existsSync(pidFile));state.shellPid=s.t.pid;state.childPid=Number(fs.readFileSync(pidFile,'utf8'));
    check('long-lived-child');
    if(kind==='tree'){state.phase='tree-ready';writeReport();await new Promise(()=>{});return}
    s.t.write('\x03');await until(s,isPs?psPrompt:cmdPrompt,15000);
    await sendLine(s,isPs?'Write-Output WS-AFTER-CTRL-C':'echo WS-AFTER-CTRL-C',isPs);
    await until(s,/WS-AFTER-CTRL-C/);check('ctrl-c-return-to-shell');
  }
  send(s,'exit');const e=await waitExit(s);assert.ok(e.exitCode===0||e.exitCode===null);await delay(1200);check('natural-exit',{exitCode:e.exitCode});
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
