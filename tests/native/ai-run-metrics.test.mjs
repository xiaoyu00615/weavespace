import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {createModelService} from '../../packages/ai/model-service.ts';
import {createChatCompletionsAdapter} from '../../packages/ai/chat-completions-adapter.ts';
import {resolveChatFrameAdapter} from '../../packages/ai/adapters/registry.ts';
import {agnesContribution} from '../../plugins/agnes-adapter/host.ts';
const endpoint='https://provider.example/v1/chat/completions',agnes='https://apihub.agnes-ai.cn/v1/chat/completions';
const messages=[{role:'user',content:'问😀'}],secret='synthetic-only-key';
const usage={prompt_tokens:3,completion_tokens:2,total_tokens:5};
const expected={inputTokens:3,outputTokens:2,totalTokens:5};
const start='2026-12-13T03:00:00.000Z',end='2026-12-13T03:00:00.100Z';
const frame=(delta={},finish_reason=null)=>({choices:[{index:0,delta,finish_reason}]});
const tail=(u=usage)=>({choices:[],usage:u});
const raw=x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\r\n\r\n';
const normal=(t=tail())=>[frame({content:'答😀'}),frame({},'stop'),t,'[DONE]'];
function fragmented(frames){const b=Buffer.from(frames.map(raw).join(''));return new Response(new ReadableStream({start(c){for(let i=0;i<b.length;i+=3)c.enqueue(b.subarray(i,i+3));c.close();}}),{headers:{'content-type':'text/event-stream'}});}
function service(adapter,model='test-model',extra={}){
 return createModelService({profiles:[{id:'chat',label:'Chat',model,adapterId:'test',credentialId:'secret-ref'}],adapters:new Map([['test',adapter]]),credential:async()=>secret,allow:(a,p)=>a==='local'&&p==='chat',...extra});
}
function adapter(frames,host=endpoint,resolve){return createChatCompletionsAdapter(host,async()=>fragmented(frames),resolve);}
const run=(s,events=[])=>s.run('local','chat',messages,e=>events.push(e));
const metrics=r=>{assert.ok(r.metrics,'AI-UX-06 missing actual Host run metrics');return r.metrics;};
test('AIUX06-U01 real fragmented standard SSE usage, text and sequence stay exact',async()=>{
 const events=[],r=await run(service(adapter(normal())),events);
 assert.equal(r.status,'completed');assert.equal(r.text,'答😀');assert.deepEqual(events.map(e=>e.type),['started','delta','completed']);assert.deepEqual(events.map(e=>e.sequence),[1,2,3]);
 assert.deepEqual(metrics(r).usage,expected);assert.ok(!JSON.stringify({r,events}).includes(secret));
});
test('AIUX06-U02 only exact Agnes adapter accepts singleton empty-delta usage, extras never projected',async()=>{
 const trailer={id:'fixture',object:'chat.completion.chunk',created:1,model:'agnes-3.0-flash',choices:[{index:0,delta:{}}],usage:{...usage,fixture_extra:100,completion_tokens_details:{reasoning_tokens:1}}};
 const resolve=(url,model)=>resolveChatFrameAdapter(url,model,[agnesContribution]);
 const r=await run(service(adapter(normal(trailer),agnes,resolve),'agnes-3.0-flash'));
 assert.equal(r.status,'completed');assert.deepEqual(metrics(r).usage,expected);assert.ok(!JSON.stringify(r).includes('reasoning_tokens'));
 const denied=await run(service(adapter(normal(trailer),endpoint,resolve),'agnes-3.0-flash'));assert.equal(denied.code,'protocol');
});
test('AIUX06-U03 absent usage unknown, provider-reported zero preserved',async()=>{
 const r=await run(service(adapter([frame({content:'ok'}),frame({},'stop'),'[DONE]'])));assert.equal(r.status,'completed');assert.equal(metrics(r).usage,null);
 const z=await run(service(adapter(normal(tail({prompt_tokens:0,completion_tokens:0,total_tokens:0})))));assert.deepEqual(metrics(z).usage,{inputTokens:0,outputTokens:0,totalTokens:0});
});
test('AIUX06-U04 illegal, duplicate, incomplete and tool trailers still fail; no fabricated usage',async()=>{
 const invalid=[normal(tail({...usage,total_tokens:-1})),normal(tail({...usage,prompt_tokens:1.5})),normal(tail({...usage,completion_tokens:'2'})),[...normal().slice(0,-1),tail(),'[DONE]'],normal().slice(0,-1),normal({choices:[{index:0,delta:{tool_calls:[{}]}}],usage})];
 for(const frames of invalid){
  const r=await run(service(adapter(frames)));assert.equal(r.status,'failed');assert.equal(r.code,'protocol');assert.equal(metrics(r).usage,null);
 }
});
test('AIUX06-U05 monotonic elapsed/first visible timing, blank and hidden reasoning not first text',async()=>{
 let tick=10,wall=0;
 const clock={now:()=>tick,utc:()=>wall++===0?start:end};
 const s=service({async *stream(i){tick=30;yield '';tick=52.9;yield 'first';tick=80.5;yield 'second';tick=110.9;i.reportUsage?.(expected);}},'test-model',{clock});
 const r=await run(s);assert.equal(r.status,'completed');assert.equal(r.text,'firstsecond');
 assert.deepEqual(metrics(r),{version:1,startedAt:start,endedAt:end,elapsedMs:100,firstVisibleMs:42,usage:expected});
 const hidden=await run(service(adapter([frame({reasoning_content:'secret hidden'}),frame({content:'ok'}),frame({},'stop'),tail(),'[DONE]'])));
 assert.equal(hidden.text,'ok');assert.ok(!JSON.stringify(hidden).includes('secret hidden'));
});
test('AIUX06-U06 cancelled/failed timing retained; usage never falsely final',async()=>{
 let tick=0;const clock={now:()=>tick,utc:()=>start},ctrl=new AbortController();
 const cancelled=await service({async *stream(i){tick=12;i.reportUsage?.(expected);yield 'partial';tick=35;await new Promise(()=>{});}},'test-model',{clock}).run('local','chat',messages,e=>{if(e.type==='delta'){tick=30;ctrl.abort();}},ctrl.signal);
 assert.equal(cancelled.status,'cancelled');assert.equal(metrics(cancelled).usage,null);assert.equal(metrics(cancelled).firstVisibleMs,12);assert.equal(metrics(cancelled).elapsedMs,30);
 tick=0;const failed=await run(service({async *stream(i){tick=9;i.reportUsage?.(expected);throw Error(secret);}},'test-model',{clock}));assert.equal(failed.status,'failed');assert.equal(metrics(failed).usage,null);assert.equal(metrics(failed).firstVisibleMs,null);assert.equal(metrics(failed).elapsedMs,9);
});
test('AIUX06-U07 optional callbacks, malformed or duplicate stats do not mutate text or replay',async()=>{
 for(const reports of [[],[expected,expected],[{...expected,inputTokens:NaN}],[{...expected,raw:'secret'}]]){
  let sends=0;const r=await run(service({async *stream(i){sends++;for(const u of reports)i.reportUsage?.(u);yield 'ok';}}));
  assert.equal(r.status,'completed');assert.equal(r.text,'ok');assert.equal(metrics(r).usage,null);assert.equal(sends,1);
 }
});
test('AIUX06-U08 strict projected decoder rejects invalid/extra counters and timing',async()=>{
 const path=new URL('../../packages/contracts/ai-run-metrics.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-06 expected missing run metrics contract');
 const p=await import(path.href),m={version:1,startedAt:start,endedAt:end,elapsedMs:100,firstVisibleMs:42,usage:expected};
 assert.deepEqual(p.parseRunMetrics(m),m);assert.deepEqual(p.parseProviderUsage({...usage,unknown:5}),expected);
 for(const x of [{...m,extra:'raw'},{...m,elapsedMs:-1},{...m,firstVisibleMs:101},{...m,usage:{...expected,raw:'x'}},{...m,startedAt:'not utc'},{...m,usage:{...expected,totalTokens:Infinity}}])assert.equal(p.parseRunMetrics(x),null);
 assert.equal(p.parseProviderUsage({prompt_tokens:3,completion_tokens:2}),null);
 assert.deepEqual(p.parseRunMetrics({...m,startedAt:end,endedAt:start,usage:null}),{...m,startedAt:end,endedAt:start,usage:null});
});
