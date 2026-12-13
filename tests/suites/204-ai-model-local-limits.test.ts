import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createModelService} from '../../packages/ai/model-service.ts';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {effectiveModelTimeout,resolveLocalModelLimits,AI_LOCAL_MODEL_CEILINGS} from '../../packages/contracts/ai-local-model-limits.ts';
import {AI_LOCAL_CAPACITY_PRESETS,resolveAiModelParameters} from '../../packages/contracts/ai-model-parameters.ts';
import {selectAiContext,AI_CONTEXT_DEFAULT_BUDGET} from '../../packages/contracts/ai-context-selection.ts';
const p={id:'m',label:'M',model:'wire',adapterId:'a',credentialId:'c'};
const parameters={maxOutputTokens:null,temperature:null,topP:null};
const messages=[{role:'user' as const,content:'hello'}];
test('ML03B1-01 effective limits retain storage ceilings and disclose every bounded field',()=>{
 const defaultLimits=resolveLocalModelLimits(resolveAiModelParameters().values);
 assert.equal(defaultLimits.maxInputChars,16384);assert.deepEqual(defaultLimits.context,AI_CONTEXT_DEFAULT_BUDGET);assert.equal(defaultLimits.timeoutMs,120000);assert.deepEqual(defaultLimits.limited,[]);
 const requested=resolveAiModelParameters({userModel:{...AI_LOCAL_CAPACITY_PRESETS.large,timeoutMs:600000}}).values;
 const effective=resolveLocalModelLimits(requested);
 assert.equal(effective.maxInputChars,65536);assert.deepEqual(effective.context,AI_CONTEXT_DEFAULT_BUDGET);assert.equal(effective.timeoutMs,300000);
 assert.deepEqual(new Set(effective.limited),new Set(['maxInputChars','maxInputBytes','maxContextBytes','maxContextMessages','timeoutMs']));
 assert.equal(requested.maxInputChars,131072);assert.equal(requested.timeoutMs,600000);
 assert.equal(AI_LOCAL_MODEL_CEILINGS.maxInputBytes,65536);assert.ok(Object.isFrozen(effective.context));
});
test('ML03B1-02 context selector uses bounded budgets, preserves newest chronological messages and reserves draft slot',()=>{
 const h=[{role:'user' as const,content:'old'},{role:'assistant' as const,content:'最近'},{role:'user' as const,content:'new'}];
 const v=selectAiContext(h,'😀',{maxMessages:3,maxBytes:13,maxDraftBytes:4});
 assert.deepEqual(v.messages,[...h.slice(1),{role:'user',content:'😀'}]);assert.equal(v.preview.totalBytes,13);assert.equal(v.preview.omittedHistoryMessages,1);assert.equal(v.preview.remainingBytes,0);
 assert.deepEqual(selectAiContext(h,'',{maxMessages:1,maxBytes:4,maxDraftBytes:4}).messages,[]);
 assert.throws(()=>selectAiContext(h,'😀x',{maxMessages:3,maxBytes:13,maxDraftBytes:4}),RangeError);
 for(const bad of [{maxMessages:129,maxBytes:13,maxDraftBytes:4},{maxMessages:3,maxBytes:262145,maxDraftBytes:4},{maxMessages:3,maxBytes:13,maxDraftBytes:14},{maxMessages:0,maxBytes:13,maxDraftBytes:4}])assert.throws(()=>selectAiContext(h,'',bad),RangeError);
 assert.deepEqual(selectAiContext(h,'a'),selectAiContext(h,'a',AI_CONTEXT_DEFAULT_BUDGET));
});
test('ML03B1-03 explicit timeout inherits configured fallback for null and clamps only at trusted ceiling',()=>{
 assert.equal(effectiveModelTimeout(null,25),25);assert.equal(effectiveModelTimeout(1000,25),1000);assert.equal(effectiveModelTimeout(600000),300000);
 for(const x of [0,999,600001,NaN,Infinity,1.5])assert.throws(()=>effectiveModelTimeout(x));
 assert.throws(()=>effectiveModelTimeout(null,300001));
});
test('ML03B1-04 admitted model timeout overrides default, explicit null restores fallback; no repeated resolution',async()=>{
 let n=0,reads=0,selected:number|null=1000,delay=80;
 const s=createModelService({profiles:[p],adapters:new Map([['a',{async *stream(){await new Promise(r=>setTimeout(r,delay));yield 'ok';}}]]),allow:a=>a==='chat',credential:async()=>{reads++;return 'fixture';},timeoutMs:20,runConfiguration:()=>{n++;return {parameters,timeoutMs:selected};}});
 assert.equal((await s.run('foreign','m',messages,()=>{})).status,'failed');assert.equal(n,0);assert.equal(reads,0);
 assert.equal((await s.run('chat','m',messages,()=>{})).status,'completed');
 selected=null;const short=await s.run('chat','m',messages,()=>{});assert.equal(short.status,'failed');assert.equal(short.status==='failed'&&short.code,'timeout');
 assert.equal(n,2);assert.equal(reads,2);
});
test('ML03B1-05 actual configured provider/model timeout and plugin override apply to next request; cancellation unchanged',async()=>{
 let calls=0,plugin:number|null=1000;
 const s=createProviderModelConfig({catalog:{version:2,providers:[{id:'p',name:'P',baseUrl:'https://example.test/v1',protocol:'openai-chat-completions',enabled:true,parameterDefaults:{timeoutMs:1000},models:[{id:'m',modelId:'wire',displayName:'M',enabled:true,parameters:{timeoutMs:null}},{id:'other',modelId:'other',displayName:'Other',enabled:true}]}]},storeScope:'fixture',vault:{read:()=> 'fixture',write:()=>false,remove:()=>false},canManageProvider:()=>false,canUseModel:()=>true,canMutateCredential:()=>false,timeoutMs:20,parameterResolver:()=>({overrides:{timeoutMs:plugin}}),
 fetcher:async(_url,init)=>{calls++;await new Promise(r=>setTimeout(r,80));if(init?.signal?.aborted)throw Error('aborted');return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});}});
 const a=await s.run('chat','m',messages,()=>{});assert.equal(a.status,'failed');assert.equal(a.status==='failed'&&a.code,'timeout');
 assert.equal((await s.run('chat','other',messages,()=>{})).status,'completed');plugin=null;
 assert.equal((await s.run('chat','other',messages,()=>{})).status,'completed');assert.equal(calls,3);
 const c=new AbortController();c.abort();const stopped=await s.run('chat','other',messages,()=>{},c.signal);assert.equal(stopped.status,'cancelled');assert.equal(calls,3);
});
test('ML03B1-06 invalid trusted runtime timeout rejected before credential and transport',async()=>{
 const s=createModelService({profiles:[p],adapters:new Map([['a',{async *stream(){assert.fail('transport');yield '';}}]]),allow:()=>true,credential:async()=>assert.fail('credential'),runConfiguration:()=>({parameters,timeoutMs:999})});
 const result=await s.run('chat','m',messages,()=>{});assert.equal(result.status,'failed');assert.equal(result.status==='failed'&&result.code,'configuration');
});
