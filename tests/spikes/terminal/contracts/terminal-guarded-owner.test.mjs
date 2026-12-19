// H02 outer migration: real native outer owner with legacy inner fixture,
// real PTY composition, supervisor release proof, timeout and injection controls.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createWindowsOwnerAdapter} from '../../../../plugins/terminal/host/windows-owner.ts';
import {createWindowsPtyAdapter} from '../../../../plugins/terminal/host/windows-pty.ts';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {canDeactivateTerminal} from '../../../../packages/contracts/terminal.ts';

const require=createRequire(import.meta.url);
const jobModuleEntry=require.resolve('@seydx/win-job');
const ptyModuleEntry=require.resolve('node-pty');
const workerEntry=fileURLToPath(new URL('../native-owner-fixture.cjs',import.meta.url));
const deadline=ms=>fn=>{const t=setTimeout(fn,ms);return ()=>clearTimeout(t);};
const exists=async p=>{try{await readFile(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
const json=async p=>JSON.parse(await readFile(p,'utf8'));
async function until(fn,ms=12000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(await fn())return;await delay(25);}
  assert.fail('fixture evidence deadline');
}
function session(acquire,startupDeadlineMs=25000){
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire,
    scheduleDeadline:deadline(15000),scheduleStartupDeadline:deadline(startupDeadlineMs)});
  const a=s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId:'cmd',operationId:'guard-op'});
  return {s,a,read:()=>s.read('fixture-client',a.session.sessionId)};
}
async function innerJobStub(root){
  const entry=join(root,'inner-entry.cjs'),log=join(root,'inner-log.jsonl'),q=JSON.stringify;
  await writeFile(entry,
    'const fs=require("node:fs");const {Job:Native,supported}=require('+q(jobModuleEntry)+');'+
    'const record=v=>fs.appendFileSync('+q(log)+',JSON.stringify(v)+"\\n");'+
    'class Job{constructor(o){this.j=new Native(o)}'+
    'assign(v){this.j.assign(v);record({kind:"assign",argumentType:typeof v})}'+
    'pids(){return this.j.pids()}terminate(c){this.j.terminate(c)}'+
    'close(){const empty=this.j.pids().length===0;this.j.close();record({kind:"close",empty})}}'+
    'module.exports={Job,supported};');
  return {entry,log};
}
async function fixture(run){
  const root=await mkdtemp(join(tmpdir(),'ws-h02-g2-'));
  let f;
  try{await run({root,stub:await innerJobStub(root)});}
  finally{try{if(f)await f.s.shutdown();}finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
}
const ownerOptions=(root,innerEntry,over={})=>({workerEntry,workerArgs:['ready'],jobModuleEntry:innerEntry,
  startupMs:10000,cleanupMs:8000,...over});

test('H02-G2-O01 real native outer owner reaches running, proves inner closure and releases',async()=>{
  await fixture(async({root,stub})=>{
    const f=session(createWindowsOwnerAdapter(ownerOptions(root,stub.entry)));
    try{
      assert.equal((await f.s.start(f.a.handle)).phase,'running');
      const first=f.s.close(f.a.handle);assert.equal(f.s.close(f.a.handle),first);
      assert.deepEqual(await first,{status:'released'});
      assert.equal(f.read().phase,'closed');
      const rows=(await readFile(stub.log,'utf8')).trim().split(/\r?\n/).map(JSON.parse);
      assert.equal(rows.filter(r=>r.kind==='assign').length,1);
      assert.equal(rows.find(r=>r.kind==='assign').argumentType,'number');
      assert.deepEqual(rows.filter(r=>r.kind==='close'),[{kind:'close',empty:true}]);
      assert.equal(canDeactivateTerminal(f.s.activity()),true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O02 actual PTY composition reaches a real shell through native outer and releases',async()=>{
  await fixture(async({root,stub})=>{
    const adapter=createWindowsPtyAdapter({ptyModuleEntry,jobModuleEntry:stub.entry,cwd:root,
      profileId:'cmd',startupMs:20000,cleanupMs:8000});
    const f=session(adapter.acquire);
    try{
      assert.equal((await f.s.start(f.a.handle)).phase,'running');
      assert.equal(adapter.write(f.a.handle,'echo WS-H02-OUTER^\r'),true);
      let output='';
      await until(()=>{output=(output+(adapter.drainOutput(f.a.handle)??'')).slice(-32768);return output.includes('WS-H02-OUTER');});
      const close=f.s.close(f.a.handle);assert.equal(adapter.write(f.a.handle,'x'),false);
      assert.deepEqual(await close,{status:'released'});
      assert.equal(f.read().phase,'closed');
      const rows=(await readFile(stub.log,'utf8')).trim().split(/\r?\n/).map(JSON.parse);
      assert.deepEqual(rows.filter(r=>r.kind==='close'),[{kind:'close',empty:true}]);
      assert.equal(canDeactivateTerminal(f.s.activity()),true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O03 startup timeout without readiness never publishes running and still proves cleanup',async()=>{
  await fixture(async({root,stub})=>{
    const f=session(createWindowsOwnerAdapter({workerEntry,workerArgs:['wait'],jobModuleEntry:stub.entry,
      startupMs:600,cleanupMs:5000}),10000);
    try{
      const started=await f.s.start(f.a.handle);
      assert.notEqual(started.phase,'running');
      assert.equal(f.read().faulted,true);
      const closed=await f.s.close(f.a.handle);
      assert.deepEqual(closed,{status:'released'});
      const rows=(await readFile(stub.log,'utf8')).trim().split(/\r?\n/).map(JSON.parse);
      assert.deepEqual(rows.filter(r=>r.kind==='close'),[{kind:'close',empty:true}]);
      assert.equal(f.read().phase==='failed'||f.read().phase==='closed',true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O04 malformed pty/owner configuration is rejected before any spawn',async()=>{
  await fixture(async({root,stub})=>{
    const ptyGood={ptyModuleEntry,jobModuleEntry:stub.entry,cwd:root,profileId:'cmd',startupMs:20000,cleanupMs:8000};
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,guard:{jobModuleEntry,deadlineMs:5000}}),/Invalid PTY configuration/);
    const {jobModuleEntry:_,...missingJob}=ptyGood;
    assert.throws(()=>createWindowsPtyAdapter(missingJob),/Invalid PTY configuration/);
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,profileId:'bash'}),/Invalid PTY configuration/);
    let reads=0;
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,get cwd(){reads++;return root;}}),/Invalid PTY configuration/);
    assert.equal(reads,0);
    const ownerGood=ownerOptions(root,stub.entry);
    assert.throws(()=>createWindowsOwnerAdapter({...ownerGood,pty:true}),/Invalid native owner configuration/);
    assert.throws(()=>createWindowsOwnerAdapter(ownerGood,undefined,undefined,'relative.node'),/launcher entry/);
  });
});

test('H02-G2-O05 missing inner job binding fails closed without publishing running',async()=>{
  await fixture(async({root})=>{
    const missing=join(root,'missing-job-binding.cjs');
    const f=session(createWindowsOwnerAdapter({workerEntry,workerArgs:['ready'],jobModuleEntry:missing,
      startupMs:5000,cleanupMs:5000}));
    try{
      const started=await f.s.start(f.a.handle);
      assert.notEqual(started.phase,'running');
      assert.equal(f.read().faulted,true);
      assert.equal(await exists(missing),false);
      const closed=await f.s.close(f.a.handle);
      assert.equal(closed.status,'released');
    }finally{await f.s.shutdown();}
  });
});
