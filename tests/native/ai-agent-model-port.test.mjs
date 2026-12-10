import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAgentModelPort} from '../../apps/server/src/ai-agent-model-port.ts';
import {createModelService} from '../../packages/ai/model-service.ts';
const binding={actorId:'local',projectId:'p',projectDataId:'pd',sessionId:'s',runId:'r',profileId:'chosen'};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(options={}){
 let enabled=true,reads=0,calls=0,seen;
 const controller=new AbortController();
 const models=createModelService({
  profiles:[{id:'chosen',label:'Chosen',model:'trusted-model',adapterId:'adapter',credentialId:'key'}],
  adapters:new Map([['adapter',{async *stream(input){calls++;seen=input;if(options.stream)yield* options.stream(input);else yield 'synthetic answer';}}]]),
  credential:async()=>{reads++;await options.credential?.();return 'synthetic-host-secret';},
  allow:()=>true,timeoutMs:5000,
 });
 const port=createAgentModelPort({models,allow:s=>enabled&&JSON.stringify(s)===JSON.stringify(binding),signal:controller.signal},binding);
 const req={version:1,grantId:port.grantId,requestId:'one',messages:[{role:'user',content:'synthetic question'}]};
 return {port,req,controller,revoke:()=>{enabled=false;},reads:()=>reads,calls:()=>calls,seen:()=>seen};
}
test('MB01 trusted profile only, response has no transport metadata or credential',async()=>{
 const f=fixture();
 try{
  const r=await f.port.request(f.req);
  assert.deepEqual(r,{status:'completed',requestId:'one',text:'synthetic answer'});
  assert.equal(f.seen().credential,'synthetic-host-secret');
  assert.equal(f.seen().model,'trusted-model');
  assert.deepEqual(f.seen().messages,f.req.messages);
  assert.equal(f.calls(),1);
  assert.equal((await f.port.request(f.req)).status,'denied');
  assert.equal(f.calls(),1);
 }finally{f.port.close();}
});
test('MB02 worker cannot select identity, provider, URL, tool roster or raw content blocks',async()=>{
 const f=fixture();
 try{
  for(const r of [{...f.req,grantId:'wrong'},{...f.req,actorId:'foreign'},{...f.req,profileId:'other'},{...f.req,url:'https://foreign.example'},{...f.req,tools:[]},{...f.req,messages:[{role:'tool',content:'x'}]},{...f.req,messages:[{role:'user',content:'x',path:'doc.md'}]},{...f.req,messages:[{role:'user',content:'a'.repeat(262145)}]}])
   assert.equal((await f.port.request(r)).status,'denied');
  assert.equal(f.reads(),0);assert.equal(f.calls(),0);
 }finally{f.port.close();}
});
test('MB03 revoke during credential resolution prevents model transport',async()=>{
 const entered=deferred(),release=deferred();
 const f=fixture({credential:async()=>{entered.resolve();await release.promise;}});
 try{
  const p=f.port.request(f.req);await entered.promise;
  f.revoke();release.resolve();
  assert.equal((await p).status,'denied');assert.equal(f.calls(),0);
  assert.equal((await f.port.request({...f.req,requestId:'two'})).status,'denied');
 }finally{release.resolve();f.port.close();}
});
test('MB04 one active request, abort revokes grant and prevents later response',async()=>{
 const entered=deferred(),release=deferred();
 const f=fixture({stream:async function*(input){entered.resolve();await release.promise;if(input.signal.aborted)return;yield 'late';}});
 try{
  const p=f.port.request(f.req);await entered.promise;
  assert.equal((await f.port.request({...f.req,requestId:'two'})).status,'denied');
  f.controller.abort();release.resolve();
  assert.equal((await p).status,'denied');
  assert.equal((await f.port.request({...f.req,requestId:'three'})).status,'denied');assert.equal(f.calls(),1);
 }finally{release.resolve();f.port.close();}
});
test('MB05 bounded request budget and closed port never invoke transport',async()=>{
 const f=fixture();
 try{
  for(let i=0;i<8;i++)assert.equal((await f.port.request({...f.req,requestId:'r'+i})).status,'completed');
  assert.equal((await f.port.request({...f.req,requestId:'ninth'})).status,'denied');
  f.port.close();assert.equal((await f.port.request({...f.req,requestId:'closed'})).status,'denied');
  assert.equal(f.calls(),8);
 }finally{f.port.close();}
});
