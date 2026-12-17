// Fixed synthetic commands only. This process is isolated by the PowerShell supervisor's Job Object.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const [kind, report, mode='dll'] = process.argv.slice(2);
const root=path.dirname(report);
const state={kind,mode,phase:'waiting',checks:[]};
const writeReport=()=>{fs.writeFileSync(report+'.tmp',JSON.stringify(state,null,2));fs.renameSync(report+'.tmp',report)};
const check=(name,details={})=>{state.checks.push({name,...details});writeReport()};
const known=new Set(['cmd','powershell','interrupt','race','tree']);
const system=process.env.SystemRoot;
assert.ok(known.has(kind)&&system&&path.isAbsolute(system));
assert.ok(mode==='dll'||mode==='default');
const powershell=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
const cmd=path.join(system,'System32','cmd.exe');
const live=new Set();
const uncaught=[];
process.on('uncaughtException',e=>{uncaught.push(String(e.stack||e));state.uncaught=uncaught;writeReport()});
function spawn(pty,exe,args) {
  assert.ok(fs.existsSync(exe));
  const env={}; for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive']) {
    const value=Object.entries(process.env).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1];if(value!==undefined)env[key]=value;
  }
  env.TERM='xterm-256color';
  const t=pty.spawn(exe,args,{name:'xterm-256color',cols:80,rows:24,cwd:root,env,useConpty:true,useConptyDll:mode==='dll'});
  const s={t,out:'',exit:null};
  live.add(s);
  s.data=t.onData(data=>{s.out=(s.out+data).slice(-131072)});
  s.end=t.onExit(e=>{s.exit=e;live.delete(s);s.data.dispose();s.end.dispose()});
  return s;
}
const plain=s=>s.out.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
async function until(s,re,ms=15000) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){if(re.test(plain(s)))return;if(s.exit)break;await delay(30)}
  throw Error('missing '+re.source+'; exit='+JSON.stringify(s.exit)+'; tail='+JSON.stringify(plain(s).slice(-1500)));
}
async function waitExit(s,ms=12000){const end=Date.now()+ms;while(!s.exit&&Date.now()<end)await delay(30);assert.ok(s.exit,'PTY exit timed out');return s.exit}
const send=(s,str)=>s.t.write(str+'\r');
const psPrompt=/(?:^|\n)PS [^\n]*>\s*$/;
const cmdPrompt=/(?:^|\n)[A-Za-z]:\\[^\n]*>\s*$/i;
async function ready(s,isPs) {
  // Wait for the real shell prompt before writing. Sending during ConPTY startup
  // races PSReadLine/console initialization and can corrupt the first command.
  await until(s,isPs?psPrompt:cmdPrompt,20000);
  // ConPTY can publish the prompt before its input side has completed startup.
  await delay(500);
  send(s,isPs?'Write-Output WS-READY':'echo WS-READY');
  await until(s,/WS-READY/);
}
async function cleanup(s) {
  if(!s)return;
  try{s.t.kill()}catch{}
  await delay(6000);
}
const psArgs=['-NoLogo','-NoProfile'];
const cmdArgs=['/D','/Q'];
function fixtureCommand(isPs,file) {
  assert.ok(!/["\r\n]/.test(process.execPath+file));
  return (isPs?'& ':'')+'"'+process.execPath+'" "'+file+'"';
}
async function run(pty) {
  if(kind==='race'){
    for(let i=0;i<12;i++){
      const s=spawn(pty,cmd,cmdArgs);await ready(s,false);
      s.t.kill();await waitExit(s);
      // Reproduce the public post-kill write race in an isolated worker.
      await delay(2100);
      let syncThrows=0;
      for(let j=0;j<30;j++){try{s.t.write('x')}catch{syncThrows++}await delay(2)}
      await delay(2500);
      if(uncaught.length)throw Error('uncaught asynchronous PTY write error: '+uncaught.join('\n'));
      check('post-kill-write-'+i,{syncThrows});
    }
    return;
  }
  const isPs=kind==='powershell'||kind==='interrupt';
  const s=spawn(pty,isPs?powershell:cmd,isPs?psArgs:cmdArgs);
  await ready(s,isPs);check('interactive-start',{pid:s.t.pid});
  if(kind==='cmd'){
    send(s,'set WS_SPIKE_MARK=CMD_OK');send(s,'echo WS-%WS_SPIKE_MARK%');
    await until(s,/WS-CMD_OK/);check('cmd-roundtrip');
  }else if(kind==='powershell'){
    send(s,'Write-Output WS-PS-$($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)');
    await until(s,/WS-PS-5\.1/);check('powershell-5.1');
    send(s,'Write-Output WS-UNICODE-中文');
    await until(s,/WS-UNICODE-中文/);check('unicode-input-output');
    s.t.resize(101,37);await delay(500);
    send(s,'Write-Output WS-SIZE-$([Console]::WindowWidth)x$([Console]::WindowHeight)');
    await until(s,/WS-SIZE-101x37/);check('resize');
  }else{
    const childFile=path.join(root,'child-'+kind+'.cjs');
    const pidFile=path.join(root,'child-'+kind+'.pid');
    fs.writeFileSync(childFile,'require("node:fs").writeFileSync('+JSON.stringify(pidFile)+',String(process.pid));console.log("WS-CHILD-READY");setInterval(()=>{},1000);');
    send(s,fixtureCommand(isPs,childFile));await until(s,/WS-CHILD-READY/);
    assert.ok(fs.existsSync(pidFile));state.shellPid=s.t.pid;state.childPid=Number(fs.readFileSync(pidFile,'utf8'));
    check('long-lived-child');
    if(kind==='tree'){state.phase='tree-ready';writeReport();await new Promise(()=>{});return}
    s.t.write('\x03');await until(s,isPs?psPrompt:cmdPrompt,15000);
    send(s,isPs?'Write-Output WS-AFTER-CTRL-C':'echo WS-AFTER-CTRL-C');
    await until(s,/WS-AFTER-CTRL-C/);check('ctrl-c-return-to-shell');
  }
  send(s,'exit');const e=await waitExit(s);assert.ok(e.exitCode===0||e.exitCode===null);check('normal-exit',{exitCode:e.exitCode});
  await cleanup(s);
}
(async()=>{
  const rl=readline.createInterface({input:process.stdin});
  const [go]=await once(rl,'line');rl.close();process.stdin.pause();
  assert.equal(go,'GO','supervisor must assign job before admission');
  state.phase='running';writeReport();
  try{
    const pty=require('node-pty');
    await run(pty);
    if(uncaught.length)throw Error('uncaught errors: '+uncaught.join('\n'));
    state.phase='passed';writeReport();
  }catch(e){state.phase='failed';state.error=String(e.stack||e);writeReport();process.exitCode=1}
  finally{for(const s of live){try{s.t.kill()}catch{}}}
  await delay(1200);
  state.activeResources=process.getActiveResourcesInfo();
  state.activeHandles=process._getActiveHandles().map(h=>h.constructor?.name||typeof h);
  writeReport();
  if(state.phase==='passed'&&state.activeHandles.some(n=>n==='MessagePort')) {
    state.phase='failed';state.error='PTY worker thread remained active after explicit cleanup';writeReport();process.exitCode=1;
  }
  // If node-pty leaves native handles after kill, fail with evidence instead of
  // hanging the supervising job until its global timeout.
  if(state.phase!=='passed')process.exitCode=1;
})().catch(e=>{state.phase='failed';state.error=String(e.stack||e);writeReport();process.exitCode=1});
