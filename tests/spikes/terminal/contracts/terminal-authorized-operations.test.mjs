import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {createTerminalApprovalGate} from '../../../../plugins/terminal/host/terminal-approval-gate.ts';
import {createPtyHostPort} from '../../../../plugins/terminal/host/pty-host-port.ts';
import {PTY_CREDITS,PTY_INPUT_BYTES,PTY_OUTPUT_BYTES,validInput,validSize} from '../../../../plugins/terminal/host/pty-wire.ts';

const released=Object.freeze({status:'released'});
const denied={status:'denied'},invalid={status:'invalid'},accepted={status:'accepted'},busy={status:'backpressure'};
const factsFor=key=>({rootIdentity:'root-a',contextId:'context-'+key,executionAllowed:true});
const intent=(projectId='p1',operationId='op1')=>({projectId,operationId,profileId:'cmd'});
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture deadline');}
function request(session,kind,extra={}){return {sessionId:session.sessionId,generation:session.generation,kind,...extra};}
function fixture({operations=true,acquireDelay=false,override={},releaseProof=released}={}){
  let gate,resolver=factsFor,releases=0;
  const dialogs=[],handles=[],frames=[],ports=new WeakMap(),acquisitions=[],calls=[];
  const s=createSessionSupervisor({limits:{maxActive:5,maxRecords:12},acquire:(handle,context)=>{
    handles.push(handle);
    const port=createPtyHostPort(context,frame=>{frames.push({handle,frame});return true;});
    ports.set(handle,port);port.ready();
    const owned={status:'owned',owner:{release:()=>{releases++;port.stop();return releaseProof;}}};
    if(!acquireDelay)return owned;
    const wait=deferred();acquisitions.push(()=>wait.resolve(owned));return wait.promise;
  },scheduleDeadline:()=>()=>{}});
  const adapter=Object.freeze({
    write:(handle,text)=>{calls.push(['write',handle]);return ports.get(handle)?.write(text)??false;},
    resize:(handle,cols,rows)=>{calls.push(['resize',handle]);return ports.get(handle)?.resize(cols,rows)??false;},
    interrupt:handle=>{calls.push(['interrupt',handle]);return ports.get(handle)?.interrupt()??false;},
    drainOutput:handle=>{calls.push(['drain',handle]);return ports.get(handle)?.drain()??null;},...override
  });
  gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
    resolveContext:(key,id)=>resolver(key,id),requestApproval:(binding,signal)=>{
      const d=deferred();dialogs.push({...d,binding,signal});return d.promise;},
    scheduleApprovalDeadline:()=>()=>{},...(operations?{operations:adapter}:{})});
  return {gate,dialogs,handles,frames,ports,calls,acquisitions,get releases(){return releases;},
    change:fn=>{resolver=fn;},begin:(key='a',project='p1',op='op1')=>gate.begin(key,intent(project,op)).session,
    async running(key='a',project='p1',op='op1'){
      const r=gate.begin(key,intent(project,op));dialogs.at(-1).resolve(true);
      await until(()=>gate.read(key,r.session.sessionId).phase==='running');return r.session;
    },
    async stop(){for(const d of dialogs)d.resolve(false);for(const done of acquisitions)done();await gate.shutdown();}};
}
test('T03DC1-P01 original PTY validation and credit bounds remain authority',()=>{
  assert.equal(PTY_INPUT_BYTES,4096);assert.equal(PTY_OUTPUT_BYTES,131072);assert.equal(PTY_CREDITS,16);
  assert.equal(validInput('中'.repeat(1365)),true);assert.equal(validInput('中'.repeat(1366)),false);
  assert.equal(validSize(500,200),true);assert.equal(validSize(501,200),false);
  const port=createPtyHostPort({signal:new AbortController().signal},()=>true);
  assert.equal(port.write('x'),false);port.ready();
  for(let i=0;i<PTY_CREDITS;i++)assert.equal(port.write('x'),true);
  assert.equal(port.write('x'),false);port.stop();assert.equal(port.drain(),null);
});
test('T03DC1-R01 approved operation uses original handle and actual bounded PTY port in all four directions',async()=>{
  const f=fixture();
  try{
    const a=await f.running(),handle=f.handles[0];
    assert.deepEqual(f.gate.operate('a',request(a,'write',{text:'fixture'})),accepted);
    assert.deepEqual(f.gate.operate('a',request(a,'resize',{cols:101,rows:37})),accepted);
    assert.deepEqual(f.gate.operate('a',request(a,'interrupt')),accepted);
    assert.equal(f.ports.get(handle).receive({kind:'output',seq:1,text:'synthetic output'}),true);
    assert.deepEqual(f.gate.operate('a',request(a,'drain')),{status:'output',text:'synthetic output'});
    assert.deepEqual(f.gate.operate('a',request(a,'drain')),{status:'output',text:''});
    assert.ok(f.calls.every(([,h])=>h===handle));
    assert.deepEqual(f.frames.map(x=>x.frame.kind),['write','resize','interrupt','outputAck']);
    assert.ok(f.frames.every(x=>x.handle===handle));
    assert.equal(Object.hasOwn(a,'handle'),false);
  }finally{await f.stop();}
});
test('T03DC1-R02 foreign client, stale generation and closed or pending session never reach PTY',async()=>{
  const f=fixture();
  try{
    const a=f.begin(),cmd=request(a,'write',{text:'x'});
    assert.deepEqual(f.gate.operate('a',cmd),denied);
    f.dialogs[0].resolve(true);await until(()=>f.gate.read('a',a.sessionId).phase==='running');
    assert.deepEqual(f.gate.operate('b',cmd),denied);
    assert.deepEqual(f.gate.operate('a',{...cmd,generation:a.generation+1}),denied);
    assert.deepEqual(f.gate.operate('a',{...cmd,sessionId:'unknown'}),denied);
    assert.equal(f.calls.length,0);
    const close=f.gate.close('a',a.sessionId);
    assert.deepEqual(f.gate.operate('a',cmd),denied);
    await close;assert.deepEqual(f.gate.operate('a',cmd),denied);
    assert.equal(f.calls.length,0);
  }finally{await f.stop();}
});
test('T03DC1-R03 exact operation shape, existing UTF8 and resize bounds, no wire ack or arbitrary native config',async()=>{
  const f=fixture();
  try{
    const a=await f.running(),cmd=request(a,'write',{text:'x'});let reads=0;
    for(const raw of [null,{...cmd,text:''},{...cmd,text:'中'.repeat(1366)},{...cmd,seq:1},
      {...cmd,rootIdentity:'root-a'},{...cmd,clientKey:'a'},{...cmd,pid:12},{...cmd,cwd:'fixture'},
      {...cmd,get text(){reads++;return 'x';}},request(a,'outputAck',{seq:1}),request(a,'inputAck',{seq:1}),
      request(a,'resize',{cols:1,rows:30}),request(a,'resize',{cols:80,rows:201}),
      request(a,'resize',{cols:80.5,rows:20}),request(a,'interrupt',{text:'x'}),
      {...cmd,generation:0},{...cmd,generation:'1'}]){
      assert.deepEqual(f.gate.operate('a',raw),invalid);
    }
    assert.equal(reads,0);assert.equal(f.calls.length,0);
    assert.deepEqual(f.gate.operate('a',request(a,'write',{text:'中'.repeat(1365)})),accepted);
  }finally{await f.stop();}
});
test('T03DC1-R04 existing input credit backpressure is preserved, no retry or synthetic acceptance',async()=>{
  const f=fixture();
  try{
    const a=await f.running(),cmd=request(a,'write',{text:'x'});
    for(let i=0;i<PTY_CREDITS;i++)assert.deepEqual(f.gate.operate('a',cmd),accepted);
    assert.deepEqual(f.gate.operate('a',cmd),busy);assert.equal(f.frames.length,PTY_CREDITS);
    assert.equal(f.ports.get(f.handles[0]).receive({kind:'inputAck',seq:1}),true);
    assert.deepEqual(f.gate.operate('a',cmd),accepted);assert.equal(f.frames.length,PTY_CREDITS+1);
  }finally{await f.stop();}
});
test('T03DC1-R05 every operation including output drain rechecks live context and revokes on mismatch',async()=>{
  for(const [kind,extra] of [['write',{text:'x'}],['resize',{cols:80,rows:24}],['interrupt',{}],['drain',{}]]){
    const f=fixture();
    try{
      const a=await f.running();
      f.ports.get(f.handles[0]).receive({kind:'output',seq:1,text:'private fixture'});
      f.change(key=>({...factsFor(key),rootIdentity:'root-b'}));
      assert.deepEqual(f.gate.operate('a',request(a,kind,extra)),denied);
      assert.equal(f.calls.length,0);assert.equal(f.frames.length,0);
      assert.equal(f.gate.read('a',a.sessionId).phase,'closing');
      await until(()=>f.releases===1);
    }finally{await f.stop();}
  }
});
test('T03DC1-R06 authorization callback reentry cannot dispatch or bypass a simultaneous close',async()=>{
  const f=fixture();
  try{
    const a=await f.running(),cmd=request(a,'write',{text:'x'});let nested,checks=0;
    f.change(key=>{
      checks++;nested=f.gate.operate(key,cmd);
      void f.gate.close(key,a.sessionId);return factsFor(key);
    });
    assert.deepEqual(f.gate.operate('a',cmd),denied);assert.deepEqual(nested,denied);
    assert.equal(checks,1);assert.equal(f.calls.length,0);
  }finally{await f.stop();}
});
test('T03DC1-R07 proactive refresh revokes pending and running scopes without an operation; unrelated scope stays live',async()=>{
  const f=fixture();
  try{
    const a=await f.running('a','p1','op1'),b=f.begin('a','p2','op2'),c=await f.running('b','p1','op1');
    f.change(key=>key==='a'?null:factsFor(key));
    let observed;
    f.dialogs[1].signal.addEventListener('abort',()=>{observed=f.gate.canUse('a',a.sessionId);},{once:true});
    const result=f.gate.refresh();
    assert.equal(f.dialogs[1].signal.aborted,true);assert.equal(observed,false);
    assert.equal(f.gate.read('a',a.sessionId).phase,'closing');
    assert.equal(f.gate.canUse('b',c.sessionId),true);
    f.dialogs[1].resolve(true);
    assert.deepEqual(await result,released);assert.equal(f.releases,1);
    assert.ok(['closed','failed'].includes(f.gate.read('a',b.sessionId).phase));
    assert.deepEqual(f.gate.operate('b',request(c,'write',{text:'x'})),accepted);
  }finally{await f.stop();}
});
test('T03DC1-R08 proactive refresh during acquisition aborts startup and releases late owner',async()=>{
  const f=fixture({acquireDelay:true});
  try{
    const a=f.begin();f.dialogs[0].resolve(true);
    await until(()=>f.acquisitions.length===1);
    assert.equal(f.gate.read('a',a.sessionId).phase,'starting');
    f.change(()=>null);
    const refresh=f.gate.refresh();
    assert.equal(f.gate.read('a',a.sessionId).phase,'closing');
    assert.deepEqual(f.gate.operate('a',request(a,'interrupt')),denied);
    f.acquisitions[0]();assert.deepEqual(await refresh,released);
    assert.equal(f.releases,1);assert.equal(f.calls.length,0);
    assert.notEqual(f.gate.read('a',a.sessionId).phase,'running');
  }finally{await f.stop();}
});
test('T03DC1-R09 gate without trusted operations port denies interaction, even after approval',async()=>{
  const f=fixture({operations:false});
  try{
    const a=await f.running();assert.equal(f.gate.canUse('a',a.sessionId),true);
    assert.deepEqual(f.gate.operate('a',request(a,'write',{text:'x'})),denied);
    assert.equal(f.calls.length,0);
  }finally{await f.stop();}
});

test('T03DC1-V01 invalid adapter results or exceptions fail closed without output or retry',async()=>{
  for(const override of [{write:()=>({accepted:true})},{write:()=>Promise.reject(Error('fixture'))},
    {write:()=>{throw Error('fixture');}},{drainOutput:()=>'中'.repeat(PTY_OUTPUT_BYTES)}]){
    const f=fixture({override});
    try{
      const a=await f.running(),kind=override.write?'write':'drain';
      assert.deepEqual(f.gate.operate('a',request(a,kind,kind==='write'?{text:'x'}:{})),denied);
      assert.equal(f.gate.read('a',a.sessionId).phase,'closing');
      await until(()=>f.releases===1);
    }finally{await f.stop();}
  }
});
test('T03DC1-V02 output is suppressed if adapter callback changes root or closes session',async()=>{
  for(const mode of ['root','close']){
    let f,a,calls=0;
    f=fixture({override:{drainOutput:()=>{
      calls++;
      if(mode==='root')f.change(()=>null);else void f.gate.close('a',a.sessionId);
      return 'private fixture';
    }}});
    try{
      a=await f.running();
      assert.deepEqual(f.gate.operate('a',request(a,'drain')),denied);
      assert.equal(calls,1);await until(()=>f.releases===1);
    }finally{await f.stop();}
  }
});
test('T03DC1-V03 refresh retains unconfirmed cleanup and never reopens authorization',async()=>{
  const f=fixture({releaseProof:{status:'unconfirmed'}});
  try{
    const a=await f.running();f.change(()=>null);
    assert.deepEqual(await f.gate.refresh(),{status:'unconfirmed'});
    f.change(factsFor);
    assert.deepEqual(await f.gate.refresh(),{status:'unconfirmed'});
    assert.equal(f.releases,1);assert.equal(f.gate.read('a',a.sessionId).phase,'closing');
    assert.deepEqual(f.gate.operate('a',request(a,'write',{text:'x'})),denied);
  }finally{await f.stop();}
});
test('T03DC1-V04 operation port configuration rejects extra, accessor and nonfunction fields',()=>{
  let reads=0;
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>({status:'not-acquired'}),scheduleDeadline:()=>()=>{}});
  const options={supervisor:s,now:()=>1000,approvalTtlMs:1000,resolveContext:factsFor,
    requestApproval:()=>false,scheduleApprovalDeadline:()=>()=>{}};
  const port={write:()=>true,resize:()=>true,interrupt:()=>true,drainOutput:()=>''};
  for(const operations of [null,{...port,extra:true},{...port,write:true},{...port,get write(){reads++;return ()=>true;}}])
    assert.throws(()=>createTerminalApprovalGate({...options,operations}));
  assert.equal(reads,0);return s.shutdown();
});
