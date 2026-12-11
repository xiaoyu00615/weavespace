import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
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
    assert.ok(existsSync(join(store,'workspace.lock')));
    const other=join(fixture,'must-not-create');
    conflict=launch(['all','--store',other,'--host-port',String(hp),'--shell-port',String(sp)]);
    await until(()=>conflict.closed,conflict,10000);
    assert.notEqual(conflict.code,0);
    assert.match(conflict.output,/unavailable/);
    assert.equal(existsSync(other),false);
    assert.equal((await health(hp)).status,'APPLIED');
    assert.equal(await stop(live),0);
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
