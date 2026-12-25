import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTerminalConsole} from '../../../../plugins/terminal/host/terminal-console.ts';
import {
  TERMINAL_BUFFER_BYTES, TERMINAL_UI_LIMITS, TERMINAL_PROFILES
} from '../../../../packages/contracts/terminal.ts';

const actorId='fixture-actor';
const terminalOrigin='http://127.0.0.1:5196';
const projectA={projectId:'project-a',name:'  项目 A\u0000\u001b ',status:'READY'};
const projectB={projectId:'project-b',name:'',status:'READY'};
const projectBad={projectId:'project-off',name:'Offline',status:'UNAVAILABLE'};
const rootA=resolve('fixture-root-a'),rootB=resolve('fixture-root-b');

function fakeRuntime(){
  const projects=[projectA,projectB,projectBad];
  return {
    list:()=>projects.map(p=>({...p})),
    assertUsable(id){
      if(id==='project-a')return {projectId:id,providerId:'local:project-a',canonicalRoot:rootA,rootToken:'token-a'};
      if(id==='project-b')return {projectId:id,providerId:'local:project-b',canonicalRoot:rootB,rootToken:'token-b'};
      throw Error('project unavailable');
    }
  };
}
function fakePermission(){
  return {authorize(input){
    const allowed=input.action==='read'||input.action==='write';
    return {allowed:allowed&&(input.providerId==='local:project-a'||input.providerId==='local:project-b')};
  }};
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn,ms=4000,label='condition'){
  const end=Date.now()+ms;
  while(Date.now()<end){if(fn())return;await delay(10);}
  assert.fail('expected '+label+' not observed');
}
function adapterControl(){
  const c={made:[],writes:[],resizes:[],interrupts:[],releaseCalls:0,writeResult:true,resizeResult:true,interruptResult:true,releaseStatus:'released'};
  c.factory=(cfg)=>{
    const a={cfg,handle:null,context:null,queue:[],released:false};
    a.acquire=async(handle,context)=>{
      a.handle=handle;a.context=context;c.made.push(a);
      return {status:'owned',owner:{release:async()=>{
        c.releaseCalls++;a.released=true;
        return {status:c.releaseStatus==='released'?'released':'unconfirmed'};
      }}};
    };
    a.write=(handle,text)=>{c.writes.push({handle,text});return c.writeResult;};
    a.resize=(handle,cols,rows)=>{c.resizes.push({handle,cols,rows});return c.resizeResult;};
    a.interrupt=(handle)=>{c.interrupts.push({handle});return c.interruptResult;};
    a.drainOutput=(handle)=>a.queue.shift()??null;
    return a;
  };
  return c;
}
function makeConsole({availability='ready',control=adapterControl(),runConfirmation=()=>true,limits=TERMINAL_UI_LIMITS,extra={}}={}){
  const console=createTerminalConsole({
    actorId,terminalOrigin,runtime:fakeRuntime(),permission:fakePermission(),
    isDisposed:()=>false,availability,ptyModuleEntry:availability==='ready'?resolve('node-pty-fixture.js'):null,
    createAdapter:control.factory,runConfirmation,limits,pumpIntervalMs:5,...extra
  });
  return {console,control};
}
function streamCollector(){
  const events=[];
  const stream=(event)=>{events.push(event);};
  return {events,stream};
}
function sessionOf(result){
  return result.body?.session?.sessionId;
}
async function createReady(ctx,projectId='project-a',profileId='cmd',operationId='op-1'){
  const r=await ctx.console.create({projectId,profileId,operationId});
  assert.equal(r.httpStatus,200,JSON.stringify(r.body));
  const id=sessionOf(r);
  await until(()=>['running','closed','failed'].includes(ctx.console.sessions().body.sessions.find(s=>s.sessionId===id)?.phase),4000,'session running');
  assert.equal(ctx.console.sessions().body.sessions.find(s=>s.sessionId===id)?.phase,'running');
  return id;
}

test('T62-C01 status, projects and sessions expose no paths and fail closed when unavailable',async()=>{
  const ctx=makeConsole();
  try{
    const status=ctx.console.status();
    assert.equal(status.httpStatus,200);
    assert.equal(status.body.available,true);
    assert.equal(status.body.reason,'ready');
    assert.deepEqual(status.body.profiles,TERMINAL_PROFILES);
    assert.deepEqual(status.body.activity,{state:'known',pendingApprovals:0,starting:0,running:0,closing:0});
    const projects=ctx.console.projects();
    assert.equal(projects.httpStatus,200);
    assert.deepEqual(projects.body.projects,[
      {projectId:'project-a',displayName:'项目 A'},
      {projectId:'project-b',displayName:'未命名项目'}
    ]);
    assert.equal(JSON.stringify(projects.body).includes(rootA),false);
    assert.deepEqual(ctx.console.sessions().body.sessions,[]);
    assert.equal((await ctx.console.create({projectId:'project-a',profileId:'powershell-7',operationId:'op-ps7'})).httpStatus,400);
  }finally{await ctx.console.close();}
  const off=makeConsole({availability:'native-launcher-missing',extra:{createAdapter:undefined}});
  try{
    const status=off.console.status();
    assert.equal(status.body.available,false);
    assert.equal(status.body.reason,'native-launcher-missing');
    assert.deepEqual(status.body.profiles,[]);
    for(const r of [off.console.projects(),off.console.sessions(),
      await off.console.create({projectId:'project-a',profileId:'cmd',operationId:'op-x'}),
      off.console.write({sessionId:'s',generation:1,text:'x'}),
      off.console.resize({sessionId:'s',generation:1,cols:80,rows:24}),
      off.console.interrupt({sessionId:'s',generation:1}),
      await off.console.closeSession('s')]){
      assert.equal(r.httpStatus,501);
      assert.equal(r.body.errorCode,'ERR_TERMINAL_UNAVAILABLE');
    }
  }finally{await off.console.close();}
});

test('T62-C02 pending approval, replay, BUSY, running I/O and close diagnostics',async()=>{
  const control=adapterControl();
  const approval=deferred();
  const ctx=makeConsole({control,runConfirmation:()=>approval.promise});
  try{
    const r=await ctx.console.create({projectId:'project-a',profileId:'cmd',operationId:'op-1'});
    assert.equal(r.httpStatus,200);assert.equal(r.body.outcome,'pending');
    assert.equal(r.body.session.phase,'pendingApproval');
    assert.equal(r.body.session.projectLabel,'项目 A');
    assert.equal(r.body.session.profileLabel,'CMD');
    const replay=await ctx.console.create({projectId:'project-a',profileId:'cmd',operationId:'op-1'});
    assert.equal(replay.httpStatus,200);assert.equal(replay.body.outcome,'replayed');
    assert.equal(replay.body.session.sessionId,r.body.session.sessionId);
    const conflict=await ctx.console.create({projectId:'project-a',profileId:'windows-powershell-5.1',operationId:'op-1'});
    assert.equal(conflict.httpStatus,409);assert.equal(conflict.body.errorCode,'ERR_TERMINAL_CONFLICT');
    const busy=await ctx.console.create({projectId:'project-a',profileId:'cmd',operationId:'op-2'});
    assert.equal(busy.httpStatus,409);assert.equal(busy.body.errorCode,'ERR_TERMINAL_BUSY');
    const id=r.body.session.sessionId,generation=r.body.session.generation;
    assert.equal(ctx.console.write({sessionId:id,generation,text:'early\r'}).httpStatus,409);
    approval.resolve(true);
    await until(()=>ctx.console.sessions().body.sessions.find(s=>s.sessionId===id)?.phase==='running',4000,'running');
    assert.equal(ctx.control.made.length,1);
    assert.equal(ctx.control.writes.length,0);
    assert.deepEqual(ctx.console.write({sessionId:id,generation,text:'echo ok\r'}),{httpStatus:200,body:{status:'ok',accepted:true}});
    assert.equal(ctx.control.writes[0].text,'echo ok\r');
    ctx.control.writeResult=false;
    assert.deepEqual(ctx.console.write({sessionId:id,generation,text:'blocked\r'}),{httpStatus:200,body:{status:'ok',accepted:false}});
    assert.deepEqual(ctx.console.resize({sessionId:id,generation,cols:101,rows:37}),{httpStatus:200,body:{status:'ok',accepted:true}});
    assert.deepEqual(ctx.console.interrupt({sessionId:id,generation}),{httpStatus:200,body:{status:'ok',accepted:true}});
    const c=streamCollector();
    const attachPromise=ctx.console.attach({sessionId:id,generation},c.stream,new AbortController().signal);
    await until(()=>c.events.length>=2,2000,'attached frames');
    assert.equal(c.events[0].type,'attached');assert.equal(c.events[0].gap,false);
    assert.equal(c.events[0].session.sessionId,id);
    assert.equal(c.events[1].type,'buffer');assert.equal(c.events[1].text,'');
    ctx.control.made[0].queue.push('WS-T62-ONE\r\n');
    await until(()=>c.events.some(e=>e.type==='output'&&e.text.includes('WS-T62-ONE')),3000,'output frame');
    const out=c.events.find(e=>e.type==='output');
    assert.equal(Number.isSafeInteger(out.seq)&&out.seq>0,true);
    const closed=await ctx.console.closeSession(id);
    assert.equal(closed.httpStatus,200);
    assert.deepEqual(closed.body,{status:'ok',cleanup:{status:'released',restartRequired:false}});
    const ended=await attachPromise;
    assert.equal(ended.streamHandled,true);
    assert.ok(c.events.some(e=>e.type==='state'&&e.phase==='closed'));
    const closeFrame=c.events[c.events.length-1];
    assert.deepEqual(closeFrame,{type:'closed',phase:'closed',cleanup:{status:'released',restartRequired:false}});
    assert.deepEqual(await ctx.console.closeSession(id),closed);
    assert.equal(ctx.console.write({sessionId:id,generation,text:'late\r'}).httpStatus,409);
    assert.deepEqual(ctx.console.activity(),{state:'known',pendingApprovals:0,starting:0,running:0,closing:0});
  }finally{approval.resolve(true);await ctx.console.close();}
});

test('T62-C03 output pump drains without attach, bounds 64 KiB buffer and reports exact gap',async()=>{
  const control=adapterControl();
  const ctx=makeConsole({control});
  try{
    const id=await createReady(ctx);
    const generation=1;
    const big='A'.repeat(40000);
    const cjk='中'.repeat(5000)+'B'.repeat(20000); // 35000 UTF-8 bytes, split-safe tail needed
    control.made[0].queue.push(big,cjk,'尾巴');
    // Synchronize on the adapter queue rather than a guessed timer.
    await until(()=>control.made[0].queue.length===0,2000,'unattached output pump drains queued chunks');
    const c=streamCollector();
    const attachPromise=ctx.console.attach({sessionId:id,generation},c.stream,new AbortController().signal);
    await until(()=>c.events.length>=2,2000,'attach snapshot');
    assert.equal(c.events[0].type,'attached');assert.equal(c.events[0].gap,true);
    const buffer=c.events[1].text;
    assert.ok(Buffer.byteLength(buffer,'utf8')<=TERMINAL_BUFFER_BYTES);
    assert.ok(Buffer.byteLength(buffer,'utf8')>TERMINAL_BUFFER_BYTES-8);
    assert.equal(buffer.includes('\uFFFD'),false);
    assert.ok(buffer.endsWith('尾巴'));
    assert.equal(JSON.stringify(c.events[0]).includes(rootA),false);
    // a second attach with small output has no gap and exact buffer
    await ctx.console.closeSession(id);
    await attachPromise;
    const r=await ctx.console.create({projectId:'project-a',profileId:'cmd',operationId:'op-small'});
    const id2=r.body.session.sessionId;
    await until(()=>ctx.console.sessions().body.sessions.find(s=>s.sessionId===id2)?.phase==='running');
    const gen2=r.body.session.generation;
    control.made.at(-1).queue.push('小输出');
    await delay(60);
    const c2=streamCollector();
    const p2=ctx.console.attach({sessionId:id2,generation:gen2},c2.stream,new AbortController().signal);
    await until(()=>c2.events.length>=2);
    assert.equal(c2.events[0].gap,false);assert.equal(c2.events[1].text,'小输出');
    await ctx.console.closeSession(id2);await p2;
  }finally{await ctx.console.close();}
});

test('T62-C04 capacity, project unavailable, unknown and generation failures stay precise',async()=>{
  const control=adapterControl();
  const ctx=makeConsole({control,limits:{maxActive:1,maxRecords:2}});
  try{
    const id=await createReady(ctx,'project-a','cmd','op-1');
    const gen=1;
    const conflictProject=await ctx.console.create({projectId:'project-b',profileId:'cmd',operationId:'op-1'});
    assert.equal(conflictProject.httpStatus,409);assert.equal(conflictProject.body.errorCode,'ERR_TERMINAL_CONFLICT');
    const cap=await ctx.console.create({projectId:'project-b',profileId:'cmd',operationId:'op-2'});
    assert.equal(cap.httpStatus,409);assert.equal(cap.body.errorCode,'ERR_TERMINAL_CAPACITY');
    assert.equal((await ctx.console.attach({sessionId:'missing',generation:gen},()=>{},new AbortController().signal)).httpStatus,404);
    assert.equal((await ctx.console.attach({sessionId:id,generation:gen+1},()=>{},new AbortController().signal)).httpStatus,409);
    assert.equal(ctx.console.write({sessionId:id,generation:gen+1,text:'x'}).httpStatus,409);
    assert.equal(ctx.console.write({sessionId:'missing',generation:gen,text:'x'}).httpStatus,404);
    assert.equal(ctx.console.resize({sessionId:id,generation:gen,cols:1,rows:24}).httpStatus,400);
    await ctx.console.closeSession(id);
    const missing=await ctx.console.create({projectId:'project-off',profileId:'cmd',operationId:'op-3'});
    assert.equal(missing.httpStatus,403);assert.equal(missing.body.errorCode,'ERR_TERMINAL_PROJECT_UNAVAILABLE');
  }finally{await ctx.console.close();}
});

test('T62-C05 unconfirmed cleanup is sticky and natural exit closes released',async()=>{
  const control=adapterControl();control.releaseStatus='unconfirmed';
  const ctx=makeConsole({control});
  try{
    const id=await createReady(ctx);
    const c=streamCollector();
    const p=ctx.console.attach({sessionId:id,generation:1},c.stream,new AbortController().signal);
    await until(()=>c.events.length>=2);
    const closed=await ctx.console.closeSession(id);
    assert.equal(closed.httpStatus,200);
    assert.deepEqual(closed.body.cleanup,{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'});
    await p;
    assert.deepEqual(c.events.at(-1).cleanup,{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'});
    const again=await ctx.console.closeSession(id);
    assert.deepEqual(again.body,closed.body);
  }finally{await ctx.console.shutdown();await assert.rejects(ctx.console.close(),/cleanup incomplete/);}
  const control2=adapterControl();
  const ctx2=makeConsole({control:control2});
  try{
    const id=await createReady(ctx2);
    const c=streamCollector();
    const p=ctx2.console.attach({sessionId:id,generation:1},c.stream,new AbortController().signal);
    await until(()=>c.events.length>=2);
    const adapter=control2.made[0];
    assert.equal(adapter.context.notify({sessionId:id,generation:1,kind:'exited'}),true);
    await until(()=>ctx2.console.sessions().body.sessions.find(s=>s.sessionId===id)?.phase==='closed',4000,'natural close');
    await p;
    assert.equal(c.events.at(-1).type,'closed');
    assert.equal(c.events.at(-1).cleanup.status,'released');
  }finally{await ctx2.console.close();}
});
