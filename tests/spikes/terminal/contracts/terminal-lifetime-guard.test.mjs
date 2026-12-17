import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

const require=createRequire(import.meta.url);
const jobModuleEntry=require.resolve('@seydx/win-job');
const workerEntry=fileURLToPath(new URL('../native-owner-fixture.cjs',import.meta.url));
const ownerEntry=fileURLToPath(new URL('../../../../plugins/terminal/host/windows-owner-process.ts',import.meta.url));
const load=()=>import('../../../../plugins/terminal/host/windows-lifetime-guard.ts');
const options=(entry=jobModuleEntry,deadlineMs=5000)=>({jobModuleEntry:entry,deadlineMs});
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(k)));
function start(entry,args=[],execArgv=[]){
  const child=fork(entry,args,{execArgv,env,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  const exited=once(child,'exit');exited.catch(()=>{});
  return {child,exited};
}
function bounded(p,ms=12000){
  let timer;
  return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('fixture deadline')),ms)})])
    .finally(()=>clearTimeout(timer));
}
async function cleanup(f){
  if(f.child.exitCode===null&&f.child.signalCode===null){f.child.kill();await bounded(f.exited);}
}
const released={status:'released'},unconfirmed={status:'unconfirmed'};
test('T03CC2G1-R01 real outer guard admits existing nested owner only after membership proof',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const f=start(ownerEntry,[],['--experimental-strip-types']);
  let guard;
  try{
    guard=await bounded(attachWindowsLifetimeGuard(f.child,options()));
    assert.equal(guard.status,'guarded');assert.equal(f.child.exitCode,null);
    const identity={sessionId:'fixture-guard',generation:1};
    const ready=once(f.child,'message');
    f.child.send({kind:'init',identity,config:{workerEntry,workerArgs:['ready'],jobModuleEntry,startupMs:5000,cleanupMs:5000}});
    assert.deepEqual((await bounded(ready))[0],{...identity,kind:'ready'});
    const proof=once(f.child,'message');
    f.child.send({...identity,kind:'close'});
    assert.deepEqual((await bounded(proof))[0],{...identity,kind:'released'});
    assert.deepEqual(await bounded(f.exited),[0,null]);
    assert.deepEqual(await bounded(guard.close()),released);
  }finally{
    try{if(guard?.status==='guarded')await bounded(guard.close());}finally{await cleanup(f);}
  }
});
test('T03CC2G1-R02 explicit guard closes live owned child once; independent canary survives',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const f=start(workerEntry,['ready']),canary=start(workerEntry,['ready']);
  let guard;
  try{
    guard=await bounded(attachWindowsLifetimeGuard(f.child,options()));
    assert.equal(guard.status,'guarded');
    const ready=once(f.child,'message');f.child.send({kind:'go'});
    assert.deepEqual((await bounded(ready))[0],{kind:'ready'});
    assert.equal(f.child.exitCode,null);
    const first=guard.close(),second=guard.close();assert.equal(first,second);
    assert.deepEqual(await bounded(first),released);
    await bounded(f.exited);
    assert.equal(guard.close(),first);
    assert.equal(canary.child.exitCode,null);
    const response=once(canary.child,'message');canary.child.send({kind:'go'});
    assert.deepEqual((await bounded(response))[0],{kind:'ready'});
  }finally{try{if(guard?.status==='guarded')await bounded(guard.close());}finally{await Promise.all([cleanup(f),cleanup(canary)]);}}
});
test('T03CC2G1-R03 invalid child/config and missing native binding cannot certify a guard',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const f=start(workerEntry,['ready']);
  let reads=0;
  try{
    await assert.rejects(async()=>attachWindowsLifetimeGuard(f.child.pid,options()));
    await assert.rejects(async()=>attachWindowsLifetimeGuard(f.child,{...options(),deadlineMs:0}));
    await assert.rejects(async()=>attachWindowsLifetimeGuard(f.child,{...options(),get jobModuleEntry(){reads++;return jobModuleEntry}}));
    assert.equal(reads,0);
    assert.deepEqual(await bounded(attachWindowsLifetimeGuard(f.child,options(join(tmpdir(),'ws-missing-binding-for-guard.cjs')))),unconfirmed);
  }finally{await cleanup(f);}
  await assert.rejects(async()=>attachWindowsLifetimeGuard(f.child,options()));
});
test('T03CC2G1-R04 blocked native guard call does not block Host; uncertainty is retained and late cleanup observed',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const root=await mkdtemp(join(tmpdir(),'ws-guard-stall-'));
  const f=start(workerEntry,['wait']);
  const marker=join(root,'entered.flag'),moduleEntry=join(root,'stall.cjs');
  let ticks=0,timer;
  try{
    // Synthetic injected binding; only the first native membership query stalls.
    await writeFile(moduleEntry,'const {Job:Native,supported}=require('+JSON.stringify(jobModuleEntry)+');'+
      'class Job{constructor(o){this.j=new Native(o);this.first=true}assign(p){this.j.assign(p)}'+
      'pids(){if(this.first){this.first=false;require("node:fs").writeFileSync('+JSON.stringify(marker)+',"entered");'+
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,6000)}return this.j.pids()}'+
      'terminate(c){this.j.terminate(c)}close(){this.j.close()}}module.exports={Job,supported}');
    timer=setInterval(()=>ticks++,25);
    const began=Date.now();
    const result=await bounded(attachWindowsLifetimeGuard(f.child,options(moduleEntry,2000)),4000);
    assert.deepEqual(result,unconfirmed);assert.ok(Date.now()-began<4000);
    await access(marker);assert.ok(ticks>=10,'Host event loop did not remain responsive');
    await bounded(f.exited,12000); // late guard cleanup, not original success
    assert.deepEqual(result,unconfirmed);
  }finally{clearInterval(timer);try{await cleanup(f);}finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
});

test('T03CC2G1-V01 duplicate attachment is rejected; original guard remains usable',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const f=start(workerEntry,['wait']);
  let guard;
  try{
    const first=attachWindowsLifetimeGuard(f.child,options());
    await assert.rejects(()=>attachWindowsLifetimeGuard(f.child,options()));
    guard=await bounded(first);
    assert.equal(guard.status,'guarded');
    assert.deepEqual(await bounded(guard.close()),released);
  }finally{try{if(guard?.status==='guarded')await bounded(guard.close());}finally{await cleanup(f);}}
});
test('T03CC2G1-V02 lost outer native close proof stays unconfirmed even after actual exit',async()=>{
  const {attachWindowsLifetimeGuard}=await load();
  const root=await mkdtemp(join(tmpdir(),'ws-guard-close-fault-'));
  const f=start(workerEntry,['wait']);
  let guard;
  try{
    const moduleEntry=join(root,'close-fault.cjs');
    await writeFile(moduleEntry,'const {Job:Native,supported}=require('+JSON.stringify(jobModuleEntry)+');'+
      'class Job{constructor(o){this.j=new Native(o)}assign(p){this.j.assign(p)}pids(){return this.j.pids()}'+
      'terminate(c){this.j.terminate(c)}close(){this.j.close();throw Error("fixture lost proof")}}module.exports={Job,supported}');
    guard=await bounded(attachWindowsLifetimeGuard(f.child,options(moduleEntry)));
    assert.equal(guard.status,'guarded');
    const first=guard.close();
    assert.deepEqual(await bounded(first),unconfirmed);
    await bounded(f.exited);
    assert.equal(guard.close(),first);
    assert.deepEqual(await guard.close(),unconfirmed);
  }finally{try{if(guard?.status==='guarded')await bounded(guard.close());}finally{await cleanup(f);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
});
