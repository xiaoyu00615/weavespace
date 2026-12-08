import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createModelService} from '../../packages/ai/model-service.ts';
import {createChatCompletionsAdapter} from '../../packages/ai/chat-completions-adapter.ts';
const message=[{role:'user',content:'你好'}];
const profile={id:'chat',label:'Chat',model:'test-model',adapterId:'test',credentialId:'secret-ref'};
const secret='test-only-secret';
function service(adapter,overrides={}){
 return createModelService({profiles:[profile],adapters:new Map([['test',adapter]]),credential:async()=>secret,allow:(a,p)=>a==='local'&&p==='chat',...overrides});
}
test('M01 ordered stream events, isolated credential and safe model listing',async()=>{
 const events=[];const s=service({async *stream(i){assert.equal(i.credential,secret);assert.equal(i.model,profile.model);assert.deepEqual(i.messages,message);yield '你';yield '好';}});
 assert.deepEqual(s.list('local'),[{id:'chat',label:'Chat',model:'test-model'}]);
 assert.deepEqual(s.list('foreign'),[]);
 const r=await s.run('local','chat',message,e=>events.push(e));
 assert.equal(r.status,'completed');assert.equal(r.text,'你好');
 assert.deepEqual(events.map(e=>e.type),['started','delta','delta','completed']);
 assert.deepEqual(events.map(e=>e.sequence),[1,2,3,4]);assert.ok(events.every(e=>e.runId===r.runId));
 assert.ok(!JSON.stringify(events).includes(secret));
});
test('M02 denied or oversized input performs no credential resolution or adapter call',async()=>{
 const s=service({async *stream(){assert.fail('adapter');}},{credential:async()=>assert.fail('credential')});
 assert.equal((await s.run('foreign','chat',message,()=>{})).code,'permission');
 assert.equal((await s.run('local','chat',[{role:'user',content:'x'.repeat(262145)}],()=>{})).code,'limit');
 assert.equal((await s.run('local','chat',[{role:'user',content:'\ud800'}],()=>{})).code,'protocol');
});
test('M03 owner cancellation interrupts stalled adapter; foreign cancel cannot affect run',async()=>{
 let s;const events=[];
 s=service({async *stream({signal}){yield 'partial';await new Promise(r=>signal.addEventListener('abort',r,{once:true}));yield 'late';}});
 const r=await s.run('local','chat',message,e=>{events.push(e);if(e.type==='delta'){assert.equal(s.cancel('foreign',e.runId),false);assert.equal(s.cancel('local',e.runId),true);}});
 assert.equal(r.status,'cancelled');assert.deepEqual(events.map(e=>e.type),['started','delta','cancelled']);
 assert.equal(s.cancel('local',r.runId),false);
});
test('M04 timeout, output cap and provider errors never return raw exceptions',async()=>{
 const stall=service({async *stream(){await new Promise(()=>{});}},{timeoutMs:20});
 assert.equal((await stall.run('local','chat',message,()=>{})).code,'timeout');
 const big=service({async *stream(){yield 'x'.repeat(65537);}});
 assert.equal((await big.run('local','chat',message,()=>{})).code,'limit');
 const bad=service({async *stream(){throw Error(secret);}});
 const events=[];const result=await bad.run('local','chat',message,e=>events.push(e));
 assert.equal(result.code,'provider');assert.ok(!JSON.stringify({events,result}).includes(secret));
});
test('M05 revoked grant stops subsequent output',async()=>{
 let allowed=true;const s=service({async *stream(){yield 'a';yield 'b';}},{allow:()=>allowed});
 const events=[];const r=await s.run('local','chat',message,e=>{events.push(e);if(e.type==='delta')allowed=false;});
 assert.equal(r.code,'permission');assert.equal(events.filter(e=>e.type==='delta').length,1);
});
const endpoint='https://provider.example/v1/chat/completions';
const frame=(content,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta:content===null?{}:{content},finish_reason}]})+'\r\n\r\n';
function sse(text){
 const b=Buffer.from(text);
 return new Response(new ReadableStream({start(c){for(let i=0;i<b.length;i+=3)c.enqueue(b.subarray(i,i+3));c.close();}}),{headers:{'content-type':'text/event-stream'}});
}
test('M06 chat adapter handles fragmented UTF-8 SSE and sends only text payload',async()=>{
 const adapter=createChatCompletionsAdapter(endpoint,async(url,init)=>{
  assert.equal(url,endpoint);assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer '+secret);
  const body=JSON.parse(init.body);assert.deepEqual(body,{model:profile.model,messages:message,stream:true,n:1});
  return sse(frame('你')+frame('好')+frame(null,'stop')+'data: [DONE]\r\n\r\n');
 });
 const r=await service(adapter).run('local','chat',message,()=>{});
 assert.equal(r.status,'completed');assert.equal(r.text,'你好');
});
test('M07 truncated or tool-bearing streams fail closed, error body never exposed',async()=>{
 const tool='data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[{id:'test'}]},finish_reason:null}]})+'\n\n';
 for(const raw of [frame('partial'),tool,'data: [DONE]\n\n']){
  const r=await service(createChatCompletionsAdapter(endpoint,async()=>sse(raw))).run('local','chat',message,()=>{});
  assert.equal(r.code,'protocol');
 }
 const events=[];const r=await service(createChatCompletionsAdapter(endpoint,async()=>new Response(secret,{status:401}))).run('local','chat',message,e=>events.push(e));
 assert.equal(r.code,'provider');assert.ok(!JSON.stringify({r,events}).includes(secret));
});
test('M08 unsafe endpoint config is rejected before transport',()=>{
 for(const u of ['http://provider.example/v1/chat/completions','https://user:pass@provider.example/v1/chat/completions','https://provider.example/v1/chat/completions?key=x','https://provider.example/other']){
  assert.throws(()=>createChatCompletionsAdapter(u),{code:'configuration'});
 }
});
