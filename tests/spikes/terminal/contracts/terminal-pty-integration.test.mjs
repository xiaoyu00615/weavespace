import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {plain,hasPowerShellPrompt} from '../pty-prompt-fixture.mjs';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';

const require=createRequire(import.meta.url);
const ptyModuleEntry=require.resolve('node-pty');
const jobModuleEntry=require.resolve('@seydx/win-job');
const load=()=>import('../../../../plugins/terminal/host/windows-pty.ts');
const deadline=ms=>fn=>{const id=setTimeout(fn,ms);return ()=>clearTimeout(id)};

async function eventually(fn,ms=15000,label='condition'){
  const end=Date.now()+ms;
  while(Date.now()<end){if(fn())return;await delay(25);}
  assert.fail('expected '+label+' not observed before fixture deadline');
}
function options(cwd,profileId){return {ptyModuleEntry,cwd,profileId,startupMs:20000,cleanupMs:8000}}
async function setup(cwd,profileId){
  const {createWindowsPtyAdapter}=await load();
  const adapter=createWindowsPtyAdapter(options(cwd,profileId));
  const s=createSessionSupervisor({limits:{maxActive:2,maxRecords:4},acquire:adapter.acquire,
    scheduleStartupDeadline:deadline(25000),scheduleDeadline:deadline(12000)});
  const a=s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId,operationId:'op-1'});
  return {adapter,s,a,read:()=>s.read('fixture-client',a.session.sessionId)};
}
async function withFixture(profileId,run){
  const cwd=await mkdtemp(join(tmpdir(),'ws-pty-b2-'));
  let f;
  try{f=await setup(cwd,profileId);await run(f);}
  finally{try{if(f)await f.s.shutdown();}finally{await rm(cwd,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
}
async function output(f,expected,ms=15000,label=expected){
  let text='';
  await eventually(()=>{
    const chunk=f.adapter.drainOutput(f.a.handle);
    if(typeof chunk==='string')text=(text+chunk).slice(-131072);
    return typeof expected==='function'?expected(text):plain(text).includes(expected);
  },ms,label);
}
async function line(f,command,isPs=false){
  if(isPs){assert.equal(f.adapter.write(f.a.handle,command),true);await delay(100);assert.equal(f.adapter.write(f.a.handle,'\r'),true);}
  else assert.equal(f.adapter.write(f.a.handle,command+'\r'),true);
}
async function start(f){
  assert.equal((await f.s.start(f.a.handle)).phase,'running');
  await delay(600);
}
test('T03CB2-P01 actual pinned native modules and temporary fixture directory',async()=>{
  assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
  assert.equal(require('node-pty/package.json').version,'1.1.0');
  assert.equal(typeof require(ptyModuleEntry).spawn,'function');
  assert.equal(require(jobModuleEntry).supported,true);
  const cwd=await mkdtemp(join(tmpdir(),'ws-pty-b2-control-'));
  await rm(cwd,{recursive:true,force:true});
});
test('T03CB2-R01 real CMD transformed output and natural exit, no late writes',async()=>{
  await withFixture('cmd',async f=>{
    assert.equal(f.adapter.write(f.a.handle,'x'),false);
    await start(f);
    await line(f,'set WS_B2_MARK=CMD_OK');
    await line(f,'echo WS-B2-%WS_B2_MARK%');
    await output(f,'WS-B2-CMD_OK');
    await line(f,'exit 0');
    await eventually(()=>f.read().phase==='closed',15000);
    assert.equal(f.adapter.write(f.a.handle,'echo late\r'),false);
    assert.equal(f.adapter.drainOutput(f.a.handle),null);
    assert.deepEqual(await f.s.close(f.a.handle),{status:'released'});
  });
});
test('T03CB2-R02 actual PS5.1 Unicode, resize and interrupt returns to prompt',async()=>{
  await withFixture('windows-powershell-5.1',async f=>{
    await start(f);
    await line(f,"'WS-B2-PS-'+$PSVersionTable.PSVersion.Major+'.'+$PSVersionTable.PSVersion.Minor",true);
    await output(f,'WS-B2-PS-5.1');
    await line(f,"$v='中文'; 'WS-B2-'+'ASSIGN-OK'",true);
    await output(f,'WS-B2-ASSIGN-OK');
    await line(f,"'WS-B2-'+'UNICODE-'+$v[1]+$v[0]",true);
    await output(f,'WS-B2-UNICODE-文中');
    assert.equal(f.adapter.resize(f.a.handle,101,37),true);await delay(500);
    await line(f,"'WS-B2-SIZE-'+[Console]::WindowWidth+'x'+[Console]::WindowHeight",true);
    await output(f,'WS-B2-SIZE-101x37');
    await line(f,"'WS-B2-'+'WAIT'; Start-Sleep -Seconds 30",true);
    await output(f,'WS-B2-WAIT');
    const recovery={interruptAccepted:false,promptObserved:false,recoveryInputSent:false,recoveryOutputObserved:false};
    try {
      // Discard the previous command's remaining synthetic output, then require
      // a fresh prompt observation after Ctrl+C, as in the C1 retained-handle test.
      f.adapter.drainOutput(f.a.handle);
      assert.equal(f.adapter.interrupt(f.a.handle),true);recovery.interruptAccepted=true;
      await output(f,hasPowerShellPrompt,15000,'post-interrupt PowerShell prompt');
      recovery.promptObserved=true;
      await delay(300);
      assert.equal(f.read().phase,'running');
      f.adapter.drainOutput(f.a.handle);
      await line(f,"'WS-B2-'+'AFTER-INTERRUPT'",true);recovery.recoveryInputSent=true;
      await output(f,'WS-B2-AFTER-INTERRUPT',10000);
      recovery.recoveryOutputObserved=true;
      assert.equal(f.read().phase,'running');
    }finally{console.log(JSON.stringify({case:'B2-interrupt-recovery',...recovery}));}
    assert.deepEqual(await f.s.close(f.a.handle),{status:'released'});
  });
});
test('T03CB2-R03 actual session transport rejects copied handles and invalid I/O, isolates output',async()=>{
  await withFixture('cmd',async f=>{
    const b=f.s.reserve('fixture-client','fixture-root',{projectId:'fixture-project',profileId:'cmd',operationId:'op-2'});
    await start(f);assert.equal((await f.s.start(b.handle)).phase,'running');await delay(600);
    const fake={...f.a.handle};
    assert.equal(f.adapter.write(fake,'echo fake\r'),false);
    assert.equal(f.adapter.resize(fake,80,24),false);
    assert.equal(f.adapter.interrupt(fake),false);
    assert.equal(f.adapter.drainOutput(fake),null);
    for(const invalid of ['',null,'x'.repeat(4097),{}])assert.equal(f.adapter.write(f.a.handle,invalid),false);
    for(const [cols,rows] of [[0,24],[501,24],[80,201],[80.5,24]])assert.equal(f.adapter.resize(f.a.handle,cols,rows),false);
    f.adapter.drainOutput(b.handle);
    await line(f,'echo WS-B2-^ONLY-A');
    await output(f,'WS-B2-ONLY-A');
    assert.ok(!plain(f.adapter.drainOutput(b.handle)??'').includes('WS-B2-ONLY-A'));
    const close=f.s.close(f.a.handle);
    assert.equal(f.adapter.write(f.a.handle,'x'),false);
    assert.equal(f.adapter.resize(f.a.handle,80,24),false);
    assert.equal(f.adapter.interrupt(f.a.handle),false);
    assert.deepEqual(await close,{status:'released'});
    assert.equal(f.s.read('fixture-client',b.session.sessionId).phase,'running');
    assert.deepEqual(await f.s.close(b.handle),{status:'released'});
  });
});
test('T03CB2-R04 reject invalid profile and trusted composition fields before launch',async()=>{
  const {createWindowsPtyAdapter}=await load();
  const cwd=await mkdtemp(join(tmpdir(),'ws-pty-b2-invalid-'));
  try{
    const good=options(cwd,'cmd');let reads=0;
    for(const raw of [{...good,profileId:'custom'},{...good,profileId:'powershell-7'},
      {...good,cwd:'relative'},{...good,executable:'cmd.exe'},{...good,env:{}},
      {...good,get cwd(){reads++;return cwd}}])assert.throws(()=>createWindowsPtyAdapter(raw));
    assert.equal(reads,0);
  }finally{await rm(cwd,{recursive:true,force:true});}
});

test('T03CB2-V01 bounded host credit, sequence and close revocation without native I/O',async()=>{
  const {createPtyHostPort}=await import('../../../../plugins/terminal/host/pty-host-port.ts');
  const c=new AbortController(),sent=[];
  const port=createPtyHostPort({signal:c.signal,notify:()=>false},frame=>{sent.push(frame);return true});
  assert.equal(port.write('x'),false);port.ready();
  for(let i=0;i<16;i++)assert.equal(port.write('x'),true);
  assert.equal(port.write('x'),false);assert.equal(port.receive({kind:'inputAck',seq:2}),false);
  assert.equal(port.receive({kind:'inputAck',seq:1}),true);assert.equal(port.interrupt(),true);
  assert.equal(port.receive({kind:'output',seq:2,text:'wrong'}),false);
  for(let i=1;i<=16;i++)assert.equal(port.receive({kind:'output',seq:i,text:'a'}),true);
  assert.equal(port.receive({kind:'output',seq:17,text:'overflow'}),false);
  assert.equal(port.drain(),'a'.repeat(16));
  assert.deepEqual(sent.filter(x=>x.kind==='outputAck').map(x=>x.seq),Array.from({length:16},(_,i)=>i+1));
  c.abort();assert.equal(port.write('x'),false);assert.equal(port.drain(),null);
  port.stop();assert.equal(port.resize(80,24),false);
});
test('T03CB2-V02 exact bounded PTY wire rejects accessor, extra fields and wrong identity',async()=>{
  const {readPtyFrame,readPtyEnvelope,ptyEnvelope}=await import('../../../../plugins/terminal/host/pty-wire.ts');
  let reads=0;
  for(const bad of [{kind:'write',seq:1,text:'文'.repeat(1366)},{kind:'resize',seq:1,cols:1,rows:24},
    {kind:'interrupt',seq:0},{kind:'outputAck',seq:1,extra:true},
    {kind:'write',seq:1,get text(){reads++;return 'x'}}])assert.equal(readPtyFrame(bad),null);
  assert.equal(reads,0);
  const id={sessionId:'fixture-a',generation:1},frame={kind:'write',seq:1,text:'中文'};
  assert.deepEqual(readPtyEnvelope(ptyEnvelope(id,frame),id),frame);
  assert.equal(readPtyEnvelope(ptyEnvelope(id,frame),{...id,generation:2}),null);
});

test('T03CB2-V03 real blocked consumer bounds burst input, keeps Ctrl+C available and recovers after refill',async()=>{
  await withFixture('windows-powershell-5.1',async f=>{
    await start(f);
    await line(f,"'WS-IN-WAIT'; Start-Sleep -Seconds 30",true);
    await output(f,'WS-IN-WAIT');
    f.adapter.drainOutput(f.a.handle);
    const chunk='x'.repeat(4096),loopStart=Date.now();
    let accepted=0;
    for(let i=0;i<24;i++){
      if(f.adapter.write(f.a.handle,chunk)!==true)break;
      accepted++;
      await delay(10); // let each inputAck drain so refusals isolate the byte budget
    }
    const burstMs=Date.now()-loopStart;
    console.log(JSON.stringify({case:'input-budget-burst',acceptedChunks:accepted,acceptedBytes:accepted*4096,burstMs}));
    assert.ok(accepted>=15,'at least one burst minus command bytes must be accepted: '+accepted);
    assert.ok(accepted*4096<=65536+Math.ceil((burstMs+5)*4096/1000),
      'accepted bytes must stay within burst plus elapsed refill: '+accepted*4096+' '+burstMs);
    // Credits have drained (10 ms after each accepted chunk). 150 ms refills only
    // about 614 bytes, so a 4 KiB frame is still refused by the byte budget.
    await delay(150);
    assert.equal(f.adapter.write(f.a.handle,chunk),false);
    // 1.1 s more refills at least one 4 KiB frame (default 4 KiB/s).
    await delay(1100);
    assert.equal(f.adapter.write(f.a.handle,chunk),true);
    assert.equal(f.read().phase,'running');
    // Zero-byte control (Ctrl+C) remains available after the byte budget refused input.
    assert.equal(f.adapter.interrupt(f.a.handle),true);
    await delay(250);
    assert.equal(f.read().phase,'running');
    assert.deepEqual(await f.s.close(f.a.handle),{status:'released'});
    // Late write after close is refused; no budget/credit resurrection.
    assert.equal(f.adapter.write(f.a.handle,'late'),false);
    assert.equal(f.adapter.interrupt(f.a.handle),false);
  });
});
