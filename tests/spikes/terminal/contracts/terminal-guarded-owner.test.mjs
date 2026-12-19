// H02 inner migration: real native owner and real native inner worker Job,
// real PTY composition, supervisor release proof, timeout and fault controls.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createWindowsOwnerAdapter} from '../../../../plugins/terminal/host/windows-owner.ts';
import {createWindowsPtyAdapter} from '../../../../plugins/terminal/host/windows-pty.ts';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {canDeactivateTerminal} from '../../../../packages/contracts/terminal.ts';

const require=createRequire(import.meta.url);
const ptyModuleEntry=require.resolve('node-pty');
const workerEntry=fileURLToPath(new URL('../native-channel-worker-fixture.mjs',import.meta.url));
const missingInnerLauncher=fileURLToPath(new URL('../missing-inner-launcher-fixture.cjs',import.meta.url));
const falseMembershipLauncher=fileURLToPath(new URL('../false-membership-launcher-fixture.cjs',import.meta.url));
const deadline=ms=>fn=>{const t=setTimeout(fn,ms);return ()=>clearTimeout(t);};
const exists=async p=>{try{await readFile(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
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
async function fixture(run){
  const root=await mkdtemp(join(tmpdir(),'ws-h02-g2-'));
  try{await run({root});}
  finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
const ownerOptions=over=>({workerEntry,workerArgs:['ready'],startupMs:10000,cleanupMs:8000,...over});

test('H02-G2-O01 real native owner and inner worker reach running, prove closure and release',async()=>{
  await fixture(async()=>{
    const f=session(createWindowsOwnerAdapter(ownerOptions()));
    try{
      assert.equal((await f.s.start(f.a.handle)).phase,'running');
      const first=f.s.close(f.a.handle);assert.equal(f.s.close(f.a.handle),first);
      assert.deepEqual(await first,{status:'released'});
      assert.equal(f.read().phase,'closed');
      assert.equal(canDeactivateTerminal(f.s.activity()),true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O02 actual PTY composition reaches a real shell through both native Jobs and releases',async()=>{
  await fixture(async({root})=>{
    const adapter=createWindowsPtyAdapter({ptyModuleEntry,cwd:root,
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
      assert.equal(canDeactivateTerminal(f.s.activity()),true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O03 startup timeout without readiness never publishes running and still proves cleanup',async()=>{
  await fixture(async()=>{
    const f=session(createWindowsOwnerAdapter({workerEntry,workerArgs:['wait'],
      startupMs:600,cleanupMs:5000}),10000);
    try{
      const started=await f.s.start(f.a.handle);
      assert.notEqual(started.phase,'running');
      assert.equal(f.read().faulted,true);
      const closed=await f.s.close(f.a.handle);
      assert.deepEqual(closed,{status:'released'});
      assert.equal(f.read().phase==='failed'||f.read().phase==='closed',true);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O04 malformed pty/owner configuration is rejected before any spawn',async()=>{
  await fixture(async({root})=>{
    const ptyGood={ptyModuleEntry,cwd:root,profileId:'cmd',startupMs:20000,cleanupMs:8000};
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,jobModuleEntry:'removed'}),/Invalid PTY configuration/);
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,guard:{jobModuleEntry:'x',deadlineMs:5000}}),/Invalid PTY configuration/);
    const {ptyModuleEntry:_,...missingPty}=ptyGood;
    assert.throws(()=>createWindowsPtyAdapter(missingPty),/Invalid PTY configuration/);
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,profileId:'bash'}),/Invalid PTY configuration/);
    let reads=0;
    assert.throws(()=>createWindowsPtyAdapter({...ptyGood,get cwd(){reads++;return root;}}),/Invalid PTY configuration/);
    assert.equal(reads,0);
    const ownerGood=ownerOptions();
    assert.throws(()=>createWindowsOwnerAdapter({...ownerGood,pty:true}),/Invalid native owner configuration/);
    assert.throws(()=>createWindowsOwnerAdapter({...ownerGood,jobModuleEntry:'removed'}),/Invalid native owner configuration/);
    assert.throws(()=>createWindowsOwnerAdapter(ownerGood,undefined,undefined,'relative.node'),/launcher entry/);
  });
});

test('H02-G2-O05 missing inner native binding fails closed without publishing running',async()=>{
  await fixture(async({root})=>{
    const f=session(createWindowsOwnerAdapter({workerEntry,workerArgs:['ready'],
      startupMs:5000,cleanupMs:5000},undefined,undefined,missingInnerLauncher));
    try{
      const started=await f.s.start(f.a.handle);
      assert.notEqual(started.phase,'running');
      assert.equal(f.read().faulted,true);
      const closed=await f.s.close(f.a.handle);
      assert.equal(closed.status,'released');
      assert.equal(await exists(join(root,'unused')),false);
    }finally{await f.s.shutdown();}
  });
});

test('H02-G2-O06 failed inner membership proof terminates and closes without ever resuming the worker',async()=>{
  await fixture(async({root})=>{
    const previous=process.cwd();
    process.chdir(root);
    try{
      const f=session(createWindowsOwnerAdapter({workerEntry,workerArgs:['ready'],
        startupMs:5000,cleanupMs:800},undefined,undefined,falseMembershipLauncher),10000);
      try{
        const started=await f.s.start(f.a.handle);
        assert.notEqual(started.phase,'running');
        assert.equal(f.read().faulted,true);
        const closed=await f.s.close(f.a.handle);
        assert.notEqual(closed.status,'released');
        const calls=(await readFile(join(root,'inner-membership-calls.log'),'utf8')).trim().split(/\r?\n/);
        assert.ok(calls.includes('launch'));
        assert.ok(calls.includes('inJob-false'));
        assert.equal(calls.includes('resume'),false,'worker must never resume before membership proof');
        assert.ok(calls.includes('lease.terminate'));
        assert.ok(calls.includes('job.terminate')||calls.includes('job.close'));
      }finally{await f.s.shutdown();}
    }finally{process.chdir(previous);}
  });
});
