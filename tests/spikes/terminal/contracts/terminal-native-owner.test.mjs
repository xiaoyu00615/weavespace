import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';

const require=createRequire(import.meta.url);
const jobModuleEntry=require.resolve('@seydx/win-job');
const legacyWorkerEntry=fileURLToPath(new URL('../native-owner-fixture.cjs',import.meta.url));
const workerEntry=fileURLToPath(new URL('../native-channel-worker-fixture.mjs',import.meta.url));
const load=()=>import('../../../../plugins/terminal/host/windows-owner.ts');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(k)));
function child(mode){
  return fork(legacyWorkerEntry,[mode],{execArgv:[],env,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
}
function deadline(ms){return fn=>{const timer=setTimeout(fn,ms);return ()=>clearTimeout(timer)};}
function bounded(p,ms=10000){
  let timer;return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('fixture deadline')),ms)})]).finally(()=>clearTimeout(timer));
}
async function emptyJob(job){
  for(let i=0;i<100;i++){if(job.pids().length===0)return;await delay(25);}
  assert.deepEqual(job.pids(),[]);
}
test('T03CB1-P01 actual Windows x64 pinned native bindings load',()=>{
  assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
  assert.equal(process.version,'v22.23.5');
  const binding=require(jobModuleEntry),pty=require('node-pty');
  assert.equal(binding.supported,true);assert.equal(typeof binding.Job,'function');
  assert.equal(typeof pty.spawn,'function');
  assert.equal(require('@seydx/win-job/package.json').version,'0.1.0');
  assert.equal(require('node-pty/package.json').version,'1.1.0');
  console.log(JSON.stringify({platform:process.platform,arch:process.arch,node:process.version,napi:process.versions.napi,job:'0.1.0',pty:'1.1.0'}));
});
test('T03CB1-P02 actual Job owns child before private go and empties; canary survives',async()=>{
  const {Job}=require(jobModuleEntry);
  const job=new Job({killOnClose:true,allowBreakaway:false});
  let worker,canary,workerExit,canaryExit,closed=false;
  try{
    worker=child('ready');workerExit=once(worker,'exit');workerExit.catch(()=>{});
    canary=child('ready');canaryExit=once(canary,'exit');canaryExit.catch(()=>{});
    assert.ok(worker.pid&&canary.pid);
    job.assign(worker.pid);
    const before=job.pids();
    assert.ok(before.includes(worker.pid));assert.ok(!before.includes(canary.pid));assert.ok(!before.includes(process.pid));
    const ready=once(worker,'message');
    worker.send({kind:'go'});
    assert.deepEqual((await bounded(ready))[0],{kind:'ready'});
    assert.equal(worker.exitCode,null);
    job.terminate(1);
    await bounded(workerExit);
    await emptyJob(job);
    job.close();closed=true;
    assert.equal(canary.exitCode,null);assert.equal(canary.signalCode,null);
    const response=once(canary,'message');canary.send({kind:'go'});
    assert.deepEqual((await bounded(response))[0],{kind:'ready'});
    console.log(JSON.stringify({case:'actual-job',assignedBeforeGo:true,workerExitObserved:true,jobEmptyBeforeClose:true,canaryResponsive:true}));
  }finally{
    if(!closed){try{job.close()}catch{}}
    for(const [p,exit] of [[worker,workerExit],[canary,canaryExit]]){
      if(p&&p.exitCode===null&&p.signalCode===null){p.kill();await bounded(exit);}
    }
  }
});
async function adapter(mode){
  const {createWindowsOwnerAdapter}=await load();
  return createWindowsOwnerAdapter({workerEntry,workerArgs:[mode],startupMs:5000,cleanupMs:5000});
}
function session(acquire){
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire,
    scheduleDeadline:deadline(8000),scheduleStartupDeadline:deadline(8000)});
  const a=s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId:'cmd',operationId:'fixture-op'});
  return {s,a,read:()=>s.read('fixture-client',a.session.sessionId)};
}
test('T03CB1-R01 pre-aborted context cannot start native acquisition',async()=>{
  const acquire=await adapter('ready');
  const controller=new AbortController();controller.abort();
  let notifications=0;
  const result=await acquire(Object.freeze({sessionId:'fixture-aborted',generation:1}),
    Object.freeze({signal:controller.signal,notify(){notifications++;return false}}));
  assert.deepEqual(result,{status:'not-acquired'});assert.equal(notifications,0);
});
test('T03CB1-R02 real isolated owner reaches running then proves release through supervisor',async()=>{
  const acquire=await adapter('ready'),{s,a,read}=session(acquire);
  try{
    const started=await bounded(s.start(a.handle));
    assert.equal(started.phase,'running');
    const first=s.close(a.handle);assert.equal(s.close(a.handle),first);
    assert.deepEqual(await bounded(first),{status:'released'});
    assert.equal(read().phase,'closed');
    assert.deepEqual(await s.shutdown(),{status:'released'});
  }finally{await bounded(s.shutdown());}
});
test('T03CB1-R03 early real worker exit never publishes running',async()=>{
  const acquire=await adapter('early-exit'),{s,a,read}=session(acquire);
  try{
    const started=await bounded(s.start(a.handle));
    assert.notEqual(started.phase,'running');
    const result=await bounded(s.close(a.handle));
    assert.ok(['released','unconfirmed'].includes(result.status));
    assert.equal(read().faulted,true);
    assert.equal(read().phase,result.status==='released'?'failed':'closing');
  }finally{await bounded(s.shutdown());}
});

test('T03CB1-V01 pending real worker cancellation completes without running',async()=>{
  const acquire=await adapter('wait'),{s,a,read}=session(acquire);
  try{
    const started=s.start(a.handle);
    await delay(300);
    assert.equal(read().phase,'starting');
    const closed=s.close(a.handle);
    assert.equal(read().phase,'closing');
    assert.notEqual((await bounded(started)).phase,'running');
    assert.deepEqual(await bounded(closed),{status:'released'});
    assert.equal(read().phase,'failed');
  }finally{await bounded(s.shutdown());}
});
test('T03CB1-V02 malformed real IPC readiness is rejected and cleaned',async()=>{
  const acquire=await adapter('bad-ready'),{s,a,read}=session(acquire);
  try{
    assert.notEqual((await bounded(s.start(a.handle))).phase,'running');
    assert.deepEqual(await bounded(s.close(a.handle)),{status:'released'});
    assert.equal(read().phase,'failed');
  }finally{await bounded(s.shutdown());}
});
test('T03CB1-V03 natural worker exit notifies supervisor and confirms cleanup separately',async()=>{
  const acquire=await adapter('natural-exit'),{s,a,read}=session(acquire);
  try{
    assert.equal((await bounded(s.start(a.handle))).phase,'running');
    const end=Date.now()+8000;
    while(read().phase!=='closed'&&Date.now()<end)await delay(25);
    assert.equal(read().phase,'closed');
    assert.deepEqual(await s.close(a.handle),{status:'released'});
  }finally{await bounded(s.shutdown());}
});
test('T03CB1-V04 exact trusted options reject malformed input without calling getters',async()=>{
  const {createWindowsOwnerAdapter}=await load();
  const good={workerEntry,workerArgs:['ready'],startupMs:5000,cleanupMs:5000};
  let reads=0;
  for(const invalid of [{...good,workerEntry:'relative.cjs'},{...good,cleanupMs:0},
    {...good,extra:true},{...good,get workerEntry(){reads++;return workerEntry}},
    {...good,workerArgs:Object.defineProperty(['ready'],'0',{get(){reads++;return 'ready'}})}]){
    assert.throws(()=>createWindowsOwnerAdapter(invalid));
  }
  assert.equal(reads,0);
});
