import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const entry = join(root,'tools/dev/v01-launcher.mjs');
const wait = ms => new Promise(r => setTimeout(r,ms));
function port() {
  return new Promise((ok,fail) => {
    const s = createServer();
    s.once('error',fail);
    s.listen(0,'127.0.0.1',() => { const n = s.address().port; s.close(e => e ? fail(e) : ok(n)); });
  });
}
function launch(args) {
  const p = spawn(process.execPath,[entry,...args],{cwd:root,stdio:['pipe','pipe','pipe']});
  const state = {p, output:'', closed:false, code:null};
  for (const s of [p.stdout,p.stderr]) s.on('data',b => {state.output += b.toString();});
  state.done = new Promise((ok,fail) => {
    p.once('error',fail);
    p.once('close',code => {state.closed = true; state.code = code; ok(code);});
  });
  return state;
}
async function until(fn, state, ms=70000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {
    if(await fn()) return;
    if(state.closed) break;
    await wait(100);
  }
  assert.fail('Expected launcher state not observed:\n'+state.output);
}
async function stop(state) {
  if(!state.closed) state.p.stdin.write('q\n');
  await until(() => state.closed,state,20000);
  return state.code;
}
async function health(port) {
  const r=await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(2000)});
  assert.equal(r.status,200);
  return r.json();
}

test('real managed Host and Vite start, refuse occupied port, stop and restart', {timeout:180000}, async () => {
  assert.ok(existsSync(join(root,'apps/shell/node_modules/vite/bin/vite.js')), 'install Shell dependencies first');
  const fixture=mkdtempSync(join(tmpdir(),'ws-dev-live-'));
  const store=join(fixture,'store');
  const hp=await port();let sp=await port();while(sp===hp)sp=await port();
  const flags=['--store',store,'--host-port',String(hp),'--shell-port',String(sp)];
  let live, conflict, restart;
  try {
    live=launch(['all',...flags]);
    await until(()=>live.output.includes('DEV READY:'),live);
    const direct=await health(hp), proxied=await health(sp);
    assert.equal(direct.status,'APPLIED');assert.equal(direct.workspaceMode,'multi');
    assert.equal(proxied.mode,'live');assert.equal(proxied.workspaceKey,direct.workspaceKey);
    assert.ok(live.output.includes('Host PID:'));assert.ok(live.output.includes('Shell PID:'));
    assert.ok(live.output.includes('Shell URL: http://127.0.0.1:'+sp+'/'));
    assert.ok(live.output.includes('Host API: http://127.0.0.1:'+hp+'/'));
    assert.equal(live.output.includes('浏览器请访问 http://127.0.0.1:5178'),false,'Host must not advertise a guessed UI port');
    assert.ok(existsSync(join(store,'workspace.lock')));
    const other=join(fixture,'must-not-create');
    conflict=launch(['all','--store',other,'--host-port',String(hp),'--shell-port',String(sp)]);
    await until(()=>conflict.closed,conflict,10000);
    assert.notEqual(conflict.code,0);
    assert.match(conflict.output,/unavailable/);
    assert.equal(existsSync(other),false);
    assert.equal((await health(hp)).status,'APPLIED');
    assert.equal(await stop(live),0);
    assert.match(live.output,/Host shutdown confirmed/);
    assert.match(live.output,/Shell shutdown confirmed/);
    assert.equal(existsSync(join(store,'workspace.lock')),false);
    restart=launch(['host',...flags]);
    await until(()=>restart.output.includes('DEV READY:'),restart);
    assert.equal((await health(hp)).mode,'live');
    assert.equal(await stop(restart),0);
    assert.equal(existsSync(join(store,'workspace.lock')),false);
  } finally {
    for(const s of [live,conflict,restart]) if(s&&!s.closed) await stop(s);
    rmSync(fixture,{recursive:true,force:true});
  }
});

test('F06-01 shutdown timeout diagnoses owned PID but waits for real close, never kills or releases locks',async()=>{
  const {waitForOwnedExit}=await import('../../tools/dev/v01-launcher.mjs');
  assert.equal(typeof waitForOwnedExit,'function');
  const p=spawn(process.execPath,['-e','process.stdin.resume();process.stdin.once("data",()=>process.exit(0))'],{stdio:['pipe','ignore','ignore']});
  const state={p,closed:false,code:null};
  state.done=new Promise(ok=>p.once('close',code=>{state.closed=true;state.code=code;ok();}));
  const messages=[];let completed=false;
  try{
    const running=waitForOwnedExit('Host',state,50,m=>messages.push(m)).then(value=>{completed=true;return value;});
    await until(()=>messages.some(m=>m.includes('shutdown not confirmed')),state,5000);
    assert.equal(state.closed,false);assert.equal(completed,false);
    assert.ok(messages.some(m=>m.includes(String(p.pid))));
    p.stdin.write('finish\n');
    assert.equal(await running,false,'deadline breach is retained after eventual exit');
    assert.equal(state.closed,true);assert.equal(state.code,0);
    assert.ok(messages.some(m=>m.includes('shutdown confirmed')));
  }finally{if(!state.closed){p.stdin.end('finish\n');await state.done;}}
});

test('F06-02 already-closed child produces confirmed diagnostic without timeout',async()=>{
  const {waitForOwnedExit}=await import('../../tools/dev/v01-launcher.mjs');
  assert.equal(typeof waitForOwnedExit,'function');
  const messages=[];
  const state={p:{pid:123},closed:true,code:0,done:Promise.resolve()};
  assert.equal(await waitForOwnedExit('Shell',state,50,m=>messages.push(m)),true);
  assert.equal(messages.length,1);assert.match(messages[0],/Shell shutdown confirmed/);
});

test('F07-05 developer Host refuses marked formal Store without touching lock or starting a process',{timeout:30000},async()=>{
 const {ensureStoreKind}=await import('../../tools/release/manager.mjs');
 const fixture=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-formal-refusal-'));
 const hp=await port();let sp=await port();while(sp===hp)sp=await port();
 let child;
 try{
  ensureStoreKind(fixture,'release');
  child=launch(['host','--store',fixture,'--host-port',String(hp),'--shell-port',String(sp)]);
  await until(()=>child.closed,child,10000);
  assert.notEqual(child.code,0);assert.match(child.output,/Store kind mismatch/);
  assert.equal(child.output.includes('Host PID:'),false);
  assert.equal(existsSync(join(fixture,'workspace.lock')),false);
 }finally{if(child&&!child.closed)await stop(child);rmSync(fixture,{recursive:true,force:true});}
});

test('T6-1 opt-in terminal dev server starts with exact headers and stops cleanly', {timeout:180000}, async () => {
  assert.ok(existsSync(join(root,'apps/terminal/node_modules/vite/bin/vite.js')), 'install terminal dependencies first');
  const fixture=mkdtempSync(join(tmpdir(),'ws-dev-terminal-'));
  const store=join(fixture,'store');
  const hp=await port();let sp=await port();while(sp===hp)sp=await port();
  let tp=await port();while([hp,sp].includes(tp))tp=await port();
  const live=launch(['all','--terminal','--store',store,'--host-port',String(hp),'--shell-port',String(sp),'--terminal-port',String(tp)]);
  try {
    await until(()=>live.output.includes('DEV READY:'),live,90000);
    const terminalOrigin='http://127.0.0.1:'+tp,shellOrigin='http://127.0.0.1:'+sp;
    assert.ok(live.output.includes('Terminal URL: '+terminalOrigin+'/'));
    assert.ok(live.output.includes('Terminal PID:'));
    const terminal=await fetch(terminalOrigin+'/',{signal:AbortSignal.timeout(5000)});
    assert.equal(terminal.status,200);
    assert.equal(terminal.headers.get('x-frame-options'),null);
    assert.equal(terminal.headers.get('content-security-policy'),
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; "+
      "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors "+shellOrigin);
    assert.equal(terminal.headers.get('cache-control'),'no-store');
    assert.match(await terminal.text(),/src="\/src\/main\.tsx"/);
    const shell=await fetch(shellOrigin+'/',{signal:AbortSignal.timeout(5000)});
    assert.equal(shell.headers.get('x-frame-options'),'DENY');
    assert.equal(shell.headers.get('content-security-policy'),"frame-ancestors 'none'; frame-src "+terminalOrigin);
    const html=await shell.text();
    assert.ok(html.includes('<meta name="ws-terminal-origin" content="'+terminalOrigin+'" />'));
    // T6-2: launcher passed paired --terminal/--terminal-origin to the managed Host.
    const token=(await (await fetch(terminalOrigin+'/api/session-token',{signal:AbortSignal.timeout(5000)})).json()).token;
    const statusRes=await fetch(terminalOrigin+'/api/extensions/terminal/status',{method:'POST',headers:{
      'content-type':'application/json','x-ws-token':token,origin:terminalOrigin,'sec-fetch-site':'same-origin'
    },body:'{}',signal:AbortSignal.timeout(5000)});
    assert.equal(statusRes.status,200);
    const statusBody=await statusRes.json();
    assert.equal(statusBody.status,'ok');
    assert.equal(typeof statusBody.available,'boolean');
    assert.ok(['ready','unsupported-platform','unsupported-build','native-launcher-missing'].includes(statusBody.reason));
    assert.equal((await health(sp)).mode,'live');
    assert.equal(await stop(live),0);
    assert.match(live.output,/Terminal shutdown confirmed/);
  } finally {
    if(!live.closed){live.p.stdin.write('q\n');try{await until(()=>live.closed,live,15000)}catch{}}
    rmSync(fixture,{recursive:true,force:true});
  }
});
