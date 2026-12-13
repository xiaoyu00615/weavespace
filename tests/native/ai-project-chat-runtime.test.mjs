import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
const ref={projectId:'project-test',projectDataId:randomUUID(),sessionId:randomUUID()};
function fixture({model,readStatus='ready',userStatus='committed',assistantStatus='committed',history=[]}={}){
 const messages=[...history],calls=[],appends=[];let head=null,revision=0,active=false;
 const sessions={
  async read(r){calls.push(['read',r]);return readStatus==='ready'?{status:'ready',revision,head,messages:[...messages]}:{status:readStatus};},
  async append(r,q){
   calls.push(['append',q]);appends.push(q);
   if(q.message.role==='user'&&userStatus!=='committed')return {status:userStatus};
   if(q.message.role==='assistant'&&assistantStatus!=='committed')return {status:assistantStatus};
   head='h'+(++revision);messages.push(q.message);
   return {status:'committed',digest:head,revision};
  }
 };
 const defaultModel={async run(actor,profile,items,emit,signal){
  emit({version:1,runId:'run-1',sequence:1,type:'started'});
  emit({version:1,runId:'run-1',sequence:2,type:'delta',text:'answer'});
  emit({version:1,runId:'run-1',sequence:3,type:'completed'});
  return {status:'completed',runId:'run-1',text:'answer'};
 },cancel(){return true;}};
 const runtime=createProjectChatRuntime({actorId:'host-actor',sessions,models:model??defaultModel});
 return {runtime,sessions,messages,calls,appends,get active(){return active;},set active(v){active=v;}};
}
test('C01 user and assistant are durably appended in order; completion waits for assistant commit',async()=>{
 const f=fixture(),events=[];
 const r=await f.runtime.send(ref,'model-main','hello',e=>events.push(e));
 assert.deepEqual(r,{status:'completed',runId:'run-1',userRevision:1,assistantRevision:2});
 assert.deepEqual(f.messages,[{role:'user',content:'hello'},{role:'assistant',content:'answer'}]);
 assert.deepEqual(f.appends.map(x=>x.message.role),['user','assistant']);
 assert.equal(f.appends[0].expectedHead,null);assert.equal(f.appends[1].expectedHead,'h1');
 assert.deepEqual(events.map(e=>e.type),['message-accepted','model','model','assistant-committed','model']);
 assert.equal(events.at(-1).event.type,'completed');
});
test('C02 model failure keeps user message but never persists a fabricated assistant answer',async()=>{
 const model={async run(_a,_p,_m,emit){emit({version:1,runId:'r',sequence:1,type:'started'});emit({version:1,runId:'r',sequence:2,type:'failed',code:'network'});return {status:'failed',runId:'r',code:'network'};},cancel(){return true;}};
 const f=fixture({model}),events=[];const r=await f.runtime.send(ref,'model-main','question',e=>events.push(e));
 assert.deepEqual(r,{status:'failed',stage:'model',code:'network'});
 assert.deepEqual(f.messages,[{role:'user',content:'question'}]);
 assert.equal(f.appends.length,1);assert.equal(events.at(-1).type,'turn-failed');
});
test('C03 user persistence conflict prevents any model invocation',async()=>{
 let invoked=0;const model={async run(){invoked++;return {status:'completed',runId:'r',text:'x'};},cancel(){return true;}};
 const f=fixture({model,userStatus:'conflict'}),events=[];const r=await f.runtime.send(ref,'model-main','question',e=>events.push(e));
 assert.deepEqual(r,{status:'failed',stage:'user-append',code:'conflict'});assert.equal(invoked,0);assert.equal(f.appends.length,1);
});
test('C04 assistant persistence conflict does not emit completed',async()=>{
 const f=fixture({assistantStatus:'conflict'}),events=[];const r=await f.runtime.send(ref,'model-main','question',e=>events.push(e));
 assert.deepEqual(r,{status:'failed',stage:'assistant-append',code:'conflict'});
 assert.ok(!events.some(e=>e.type==='model'&&e.event.type==='completed'));assert.equal(events.at(-1).type,'turn-failed');
});
test('C05 concurrent turns in one conversation are rejected and cancellation is scoped to active run',async()=>{
 let release,started;const wait=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 const model={async run(_a,_p,_m,emit,signal){
  emit({version:1,runId:'active-run',sequence:1,type:'started'});started();
  await Promise.race([wait,new Promise(r=>signal.addEventListener('abort',r,{once:true}))]);
  return signal.aborted?{status:'cancelled',runId:'active-run',code:'cancelled'}:{status:'completed',runId:'active-run',text:'answer'};
 },cancel(){return true;}};
 const f=fixture({model}),events=[];
 const first=f.runtime.send(ref,'model-main','one',e=>events.push(e));await ready;
 assert.deepEqual(await f.runtime.send(ref,'model-main','two',()=>{}),{status:'busy'});
 assert.equal(f.runtime.cancel('unknown'),false);assert.equal(f.runtime.cancel('active-run'),true);
 assert.deepEqual(await first,{status:'cancelled'});assert.equal(f.messages.length,1);
 release();
});
test('C06 old history is bounded to most recent context and current user is last',async()=>{
 const history=Array.from({length:200},(_,i)=>({role:i%2?'assistant':'user',content:'m'+i}));
 let captured;const model={async run(_a,_p,m){captured=m;return {status:'completed',runId:'r',text:'ok'};},cancel(){return true;}};
 const f=fixture({model,history});const r=await f.runtime.send(ref,'model-main','latest',()=>{});
 assert.equal(r.status,'completed');assert.equal(captured.length,128);assert.deepEqual(captured.at(-1),{role:'user',content:'latest'});
 assert.deepEqual(captured[0],history[73]);
});
test('C07 external abort before read avoids storage and model calls',async()=>{
 let reads=0,models=0;const sessions={async read(){reads++;return {status:'unavailable'};},async append(){assert.fail();}};
 const model={async run(){models++;return {status:'completed',runId:'r',text:'x'};},cancel(){return true;}};
 const f=createProjectChatRuntime({actorId:'host',sessions,models});const c=new AbortController();c.abort();
 assert.deepEqual(await f.send(ref,'model-main','hello',()=>{},c.signal),{status:'cancelled'});assert.equal(reads,0);assert.equal(models,0);
});
test('C08 malformed references, model IDs and oversized user messages are rejected',async()=>{
 const f=fixture();
 assert.equal((await f.runtime.send({...ref,sessionId:'bad'},'model-main','x',()=>{})).status,'invalid');
 assert.equal((await f.runtime.send(ref,'bad id','x',()=>{})).status,'invalid');
 assert.equal((await f.runtime.send(ref,'model-main','x'.repeat(65537),()=>{})).status,'invalid');
 assert.equal(f.calls.length,0);
});
test('C09 event consumer disconnect cancels model and leaves only accepted user message',async()=>{
 const model={async run(_a,_p,_m,emit,signal){emit({version:1,runId:'r',sequence:1,type:'started'});emit({version:1,runId:'r',sequence:2,type:'delta',text:'x'});await Promise.resolve();return {status:'cancelled',runId:'r',code:'cancelled'};},cancel(){return true;}};
 const f=fixture({model});const r=await f.runtime.send(ref,'model-main','q',e=>{if(e.type==='model')throw Error('consumer closed');});
 assert.deepEqual(r,{status:'cancelled'});assert.deepEqual(f.messages,[{role:'user',content:'q'}]);
});

test('AIUX02-H06 conversation lock remains held until failure terminal write settles',async()=>{
 let release,enter;
 const blocked=new Promise(r=>release=r),entered=new Promise(r=>enter=r);
 const sessions={
  async read(){return {status:'ready',revision:0,head:null,messages:[]};},
  async append(){assert.fail('legacy append');},
  async appendTurn(_ref,_request,meta){assert.equal(meta.role,'user');return {status:'committed',digest:'a'.repeat(64),revision:1};},
  async writeTerminal(_ref,digest,terminal){assert.equal(digest,'a'.repeat(64));assert.equal(terminal.status,'failed');enter();await blocked;return {status:'committed'};}
 };
 const models={list:()=>[{id:'model',label:'Actual',model:'wire'}],async run(){return {status:'failed',runId:'r',code:'network'};},cancel(){return true;}};
 const chat=createProjectChatRuntime({actorId:'host',sessions,models});
 const admission=()=>({turnId:randomUUID(),displayName:'name',permit:()=>true});
 const first=chat.send(ref,'model','one',()=>{},undefined,admission());
 await entered;
 try{assert.deepEqual(await chat.send(ref,'model','two',()=>{},undefined,admission()),{status:'busy'});}
 finally{release();}
 assert.equal((await first).status,'failed');
});
