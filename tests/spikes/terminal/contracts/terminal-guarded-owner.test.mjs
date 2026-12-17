import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,writeFile,readFile,access} from 'node:fs/promises';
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
const ownerOptions=(entry=jobModuleEntry)=>({workerEntry,workerArgs:['ready'],jobModuleEntry:entry,startupMs:10000,cleanupMs:8000});
const guardOptions=(entry=jobModuleEntry)=>({jobModuleEntry:entry,deadlineMs:5000});
const ptyOptions=(cwd,entry=jobModuleEntry)=>({ptyModuleEntry,jobModuleEntry:entry,cwd,profileId:'cmd',startupMs:20000,cleanupMs:8000});
const deadline=ms=>fn=>{const t=setTimeout(fn,ms);return ()=>clearTimeout(t);};
const exists=async p=>{try{await access(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
const json=async p=>JSON.parse(await readFile(p,'utf8'));
async function until(fn,ms=10000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(await fn())return;await delay(25);}
  assert.fail('fixture evidence deadline');
}
function session(acquire){
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire,
    scheduleDeadline:deadline(15000),scheduleStartupDeadline:deadline(25000)});
  const a=s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId:'cmd',operationId:'guard-op'});
  return {s,a,read:()=>s.read('fixture-client',a.session.sessionId)};
}
// Wrap actual pinned Job calls to record only synthetic membership/proof observations.
// Files are unique per test; never use user project files or environment-injected paths.
async function fixture(mode,run){
  const root=await mkdtemp(join(tmpdir(),'ws-g2-'));
  const paths=Object.fromEntries(['outer-entry','inner-entry','outer-assign','outer-ready','outer-close','inner-init','inner-close'].map(k=>[k,join(root,k+(k.endsWith('entry')?'.cjs':'.json'))]));
  const q=JSON.stringify;
  const common='const fs=require("node:fs");const {Job:Native,supported}=require('+q(jobModuleEntry)+');'+
    'const put=(p,v)=>{fs.writeFileSync(p+".tmp",JSON.stringify(v));fs.renameSync(p+".tmp",p)};';
  const outer=common+'class Job{constructor(o){'+(mode==='fail'?'throw Error("fixture guard load failed");':'this.j=new Native(o);this.first=true;')+
    '}assign(pid){this.j.assign(pid);put('+q(paths['outer-assign'])+',{pid});}'+
    'pids(){const members=this.j.pids();if(this.first){this.first=false;'+
    (mode==='stall'?'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2000);':'')+
    'put('+q(paths['outer-ready'])+',{members});}return members;}'+
    'terminate(c){this.j.terminate(c)}close(){const members=this.j.pids();this.j.close();put('+q(paths['outer-close'])+',{members});'+
    (mode==='lost'?'throw Error("fixture lost outer close proof");':'')+
    '}}module.exports={Job,supported};';
  const inner=common+'class Job{constructor(o){const proof=JSON.parse(fs.readFileSync('+q(paths['outer-ready'])+',"utf8"));'+
    'if(proof.members.length!==1||proof.members[0]!==process.pid)throw Error("inner init before outer proof");'+
    'this.j=new Native(o);put('+q(paths['inner-init'])+',{pid:process.pid});}'+
    'assign(p){this.j.assign(p)}pids(){return this.j.pids()}terminate(c){this.j.terminate(c)}'+
    'close(){const members=this.j.pids();this.j.close();put('+q(paths['inner-close'])+',{members});}}module.exports={Job,supported};';
  await writeFile(paths['outer-entry'],outer);await writeFile(paths['inner-entry'],inner);
  let f;
  try{
    await run({root,paths,outer:guardOptions(paths['outer-entry']),inner:ownerOptions(paths['inner-entry']),
      start(acquire){f=session(acquire);return f;}});
  }finally{
    try{if(f)await f.s.shutdown();}
    finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
  }
}
const released={status:'released'},unconfirmed={status:'unconfirmed'};
test('T03CC2G2-R01 missing or malformed explicit guard configuration fails before spawn',async()=>{
  assert.throws(()=>createWindowsOwnerAdapter(ownerOptions()));
  assert.throws(()=>createWindowsOwnerAdapter(ownerOptions(),{...guardOptions(),extra:true}));
  let reads=0;
  assert.throws(()=>createWindowsOwnerAdapter(ownerOptions(),{...guardOptions(),get jobModuleEntry(){reads++;return jobModuleEntry}}));
  assert.equal(reads,0);
  const cwd=await mkdtemp(join(tmpdir(),'ws-g2-config-'));
  try{
    assert.throws(()=>createWindowsPtyAdapter(ptyOptions(cwd)));
    assert.throws(()=>createWindowsPtyAdapter({...ptyOptions(cwd),guard:guardOptions('relative.cjs')}));
  }finally{await rm(cwd,{recursive:true,force:true});}
});
test('T03CC2G2-R02 existing native owner proves outer membership before init and both closures',async()=>{
  await fixture('normal',async f=>{
    const {s,a,read}=f.start(createWindowsOwnerAdapter(f.inner,f.outer));
    assert.equal((await s.start(a.handle)).phase,'running');
    const outer=await json(f.paths['outer-ready']),inner=await json(f.paths['inner-init']);
    assert.deepEqual(outer.members,[inner.pid]);
    const first=s.close(a.handle);assert.equal(s.close(a.handle),first);
    assert.deepEqual(await first,released);assert.equal(read().phase,'closed');
    assert.deepEqual(await json(f.paths['inner-close']),{members:[]});
    assert.deepEqual(await json(f.paths['outer-close']),{members:[]});
    assert.equal(canDeactivateTerminal(s.activity()),true);
  });
});
test('T03CC2G2-R03 failed guard cannot invoke inner init or admit readiness',async()=>{
  await fixture('fail',async f=>{
    const {s,a,read}=f.start(createWindowsOwnerAdapter(f.inner,f.outer));
    assert.notEqual((await s.start(a.handle)).phase,'running');
    assert.deepEqual(await s.close(a.handle),unconfirmed);
    assert.equal(await exists(f.paths['inner-init']),false);
    assert.equal(read().phase,'closing');assert.equal(read().faulted,true);
    assert.equal(canDeactivateTerminal(s.activity()),false);
  });
});
test('T03CC2G2-R04 confirmed inner close cannot repair missing outer release proof',async()=>{
  await fixture('lost',async f=>{
    const {s,a,read}=f.start(createWindowsOwnerAdapter(f.inner,f.outer));
    assert.equal((await s.start(a.handle)).phase,'running');
    assert.deepEqual(await s.close(a.handle),unconfirmed);
    assert.deepEqual(await json(f.paths['inner-close']),{members:[]});
    assert.deepEqual(await json(f.paths['outer-close']),{members:[]});
    assert.equal(read().phase,'closing');assert.equal(canDeactivateTerminal(s.activity()),false);
    assert.deepEqual(await s.shutdown(),unconfirmed);
  });
});
test('T03CC2G2-R05 close during pending outer assignment cannot send init',async()=>{
  await fixture('stall',async f=>{
    const {s,a,read}=f.start(createWindowsOwnerAdapter(f.inner,f.outer));
    const started=s.start(a.handle);
    await until(()=>exists(f.paths['outer-assign']));
    assert.equal(read().phase,'starting');
    assert.equal(await exists(f.paths['inner-init']),false);
    const closed=s.close(a.handle);
    assert.equal(read().phase,'closing');
    assert.notEqual((await started).phase,'running');
    assert.deepEqual(await closed,released);
    assert.equal(await exists(f.paths['inner-init']),false);
    assert.deepEqual(await json(f.paths['outer-close']),{members:[]});
    assert.equal(read().phase,'failed'); // prior supervisor not-acquired semantics
  });
});
test('T03CC2G2-R06 actual PTY composition propagates guard before real shell and proves dual close',async()=>{
  await fixture('normal',async f=>{
    const adapter=createWindowsPtyAdapter({...ptyOptions(f.root,f.inner.jobModuleEntry),guard:f.outer});
    const {s,a,read}=f.start(adapter.acquire);
    assert.equal(adapter.write(a.handle,'x'),false);
    assert.equal((await s.start(a.handle)).phase,'running');
    assert.deepEqual((await json(f.paths['outer-ready'])).members,[(await json(f.paths['inner-init'])).pid]);
    assert.equal(adapter.write(a.handle,'echo WS-G2-^GUARDED\r'),true);
    let output='';
    await until(()=>{output=(output+(adapter.drainOutput(a.handle)??'')).slice(-32768);return output.includes('WS-G2-GUARDED');});
    const close=s.close(a.handle);assert.equal(adapter.write(a.handle,'x'),false);
    assert.deepEqual(await close,released);assert.equal(read().phase,'closed');
    assert.deepEqual(await json(f.paths['inner-close']),{members:[]});
    assert.deepEqual(await json(f.paths['outer-close']),{members:[]});
  });
});

test('T03CC2G2-V01 failed outer guard denies real PTY input and never initializes inner binding',async()=>{
  await fixture('fail',async f=>{
    const adapter=createWindowsPtyAdapter({...ptyOptions(f.root,f.inner.jobModuleEntry),guard:f.outer});
    const {s,a,read}=f.start(adapter.acquire);
    assert.notEqual((await s.start(a.handle)).phase,'running');
    assert.equal(adapter.write(a.handle,'x'),false);
    assert.equal(adapter.resize(a.handle,80,24),false);
    assert.equal(adapter.interrupt(a.handle),false);
    assert.equal(adapter.drainOutput(a.handle),null);
    assert.deepEqual(await s.close(a.handle),unconfirmed);
    assert.equal(await exists(f.paths['inner-init']),false);
    assert.equal(read().phase,'closing');
  });
});
test('T03CC2G2-V02 late outer proof after attachment deadline never admits inner owner',async()=>{
  await fixture('stall',async f=>{
    const {s,a,read}=f.start(createWindowsOwnerAdapter(f.inner,{...f.outer,deadlineMs:500}));
    assert.notEqual((await s.start(a.handle)).phase,'running');
    assert.deepEqual(await s.close(a.handle),unconfirmed);
    await until(()=>exists(f.paths['outer-close']),10000);
    assert.equal(await exists(f.paths['inner-init']),false);
    assert.deepEqual(await json(f.paths['outer-close']),{members:[]});
    assert.equal(read().phase,'closing');
    assert.equal(canDeactivateTerminal(s.activity()),false);
  });
});
