import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, existsSync, rmSync, realpathSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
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


async function readRows(hp,source){
 const base='http://127.0.0.1:'+hp;
 const h=await health(hp),token=(await(await fetch(base+'/api/session-token')).json()).token;
 assert.ok(token);
 const r=await fetch(base+'/api/diagnostics/read',{method:'POST',headers:{'content-type':'application/json','x-ws-token':token,origin:base},body:JSON.stringify({source,workspaceKey:h.workspaceKey??null,limit:100}),signal:AbortSignal.timeout(8000)});
 const b=await r.json();
 return {http:r.status,body:b};
}
test('DIAG04B-01 actual developer launcher, owned native history and cross-process restart',{timeout:120000},async()=>{
 const fixture=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-launcher-')),store=join(fixture,'store');
 const hp=await port(),sp=await port(),flags=['host','--store',store,'--host-port',String(hp),'--shell-port',String(sp)];
 const expected=process.platform==='win32'?'ready':'memory-only';
 let first,second;
 try{
  first=launch(flags);await until(()=>first.output.includes('DEV READY:'),first);
  assert.ok(first.output.includes('DIAGNOSTIC HISTORY: '+expected),first.output);
  assert.equal((await health(hp)).diagnosticHistory,expected);
  const a=await readRows(hp,'live');assert.equal(a.http,200);assert.equal(a.body.status,'ready');assert.ok(a.body.rows.some(r=>r.event==='HOST_READY'));const firstRun=a.body.runId;
  assert.equal(await stop(first),0);assert.equal(existsSync(join(store,'workspace.lock')),false);
  if(expected==='ready')assert.ok(readdirSync(join(store,'diagnostics-v1')).some(n=>n.startsWith('diag-segment-')));
  else assert.equal(existsSync(join(store,'diagnostics-v1')),false);
  second=launch(flags);await until(()=>second.output.includes('DEV READY:'),second);
  const b=await readRows(hp,'live');assert.equal(b.http,200);assert.notEqual(b.body.runId,firstRun);assert.ok(b.body.rows.every(r=>r.runId===b.body.runId));
  const history=await readRows(hp,'history');
  if(expected==='ready'){assert.equal(history.http,200);assert.ok(history.body.rows.some(r=>r.runId===firstRun&&r.event==='HOST_READY'));assert.ok(history.body.rows.some(r=>r.runId===firstRun&&r.event==='HOST_STOPPING'));}
  else{assert.equal(history.http,503);assert.equal(history.body.status,'unavailable');}
  assert.equal(await stop(second),0);assert.equal(existsSync(join(store,'workspace.lock')),false);
  console.log('DIAG04B-LAUNCHER actual '+expected+' cross-process restart PASS');
 }finally{for(const s of [first,second])if(s&&!s.closed)await stop(s);rmSync(fixture,{recursive:true,force:true});}
});
test('DIAG04B-02 foreign history directory does not block startup, no adoption or deletion',{timeout:90000},async()=>{
 const fixture=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-launcher-foreign-')),store=join(fixture,'store');
 const {ensureStoreKind}=await import('../../tools/release/manager.mjs');
 ensureStoreKind(store,'development',{create:true});
 const dir=join(store,'diagnostics-v1');mkdirSync(dir);writeFileSync(join(dir,'foreign.txt'),'preserve');
 const hp=await port(),sp=await port();let live;
 try{
  live=launch(['host','--store',store,'--host-port',String(hp),'--shell-port',String(sp)]);await until(()=>live.output.includes('DEV READY:'),live);
  assert.equal((await health(hp)).diagnosticHistory,'memory-only');assert.ok(live.output.includes('DIAGNOSTIC HISTORY: memory-only'));
  assert.equal((await readRows(hp,'live')).http,200);assert.equal((await readRows(hp,'history')).http,503);
  assert.equal(await stop(live),0);assert.deepEqual(readdirSync(dir),['foreign.txt']);assert.equal(readFileSync(join(dir,'foreign.txt'),'utf8'),'preserve');assert.equal(existsSync(join(store,'workspace.lock')),false);
  console.log('DIAG04B-LAUNCHER foreign history untouched, memory-only PASS');
 }finally{if(live&&!live.closed)await stop(live);rmSync(fixture,{recursive:true,force:true});}
});
