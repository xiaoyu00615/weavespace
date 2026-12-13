import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {createModelService,type ModelAdapter} from '../../packages/ai/model-service.ts';
import {createChatCompletionsAdapter} from '../../packages/ai/chat-completions-adapter.ts';
import {openAiChatRequestParameters} from '../../packages/ai/model-request-parameters.ts';
import type {AiModelParameterOverrides} from '../../packages/contracts/ai-model-parameters.ts';
import type {AdapterParameterSuggestion} from '../../packages/ai/adapters/parameter-registry.ts';

const endpoint='https://example.test/v1/chat/completions',messages=[{role:'user' as const,content:'你好'}];
const sse=(text:string,reason='stop')=>new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:reason}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
function fixture(provider?:AiModelParameterOverrides,model?:AiModelParameterOverrides){
 const calls:{url:string;body:Record<string,unknown>;auth:string|null;redirect:RequestInit['redirect']}[]=[];
 let suggestion:AdapterParameterSuggestion={},allowed=true,reads=0,reply:()=>Response=()=>sse('OK');
 const svc=createProviderModelConfig({
  catalog:{version:2,providers:[{id:'p',name:'P',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,...(provider?{parameterDefaults:provider}:{}),models:[
   {id:'m',displayName:'Model',modelId:'wire',enabled:true,...(model?{parameters:model}:{})},
   {id:'other',displayName:'Other',modelId:'wire-other',enabled:true}
  ]}]},storeScope:'ml03-fixture',
  vault:{read(){reads++;return 'fixture-key';},write(){assert.fail('no credential writes');},remove(){assert.fail('no credential deletes');}},
  canManageProvider:()=>false,canUseModel:(actor,id)=>allowed&&actor==='chat'&&['m','other'].includes(id),canMutateCredential:()=>false,
  parameterResolver:(u,m)=>{assert.equal(u.href,endpoint);return m==='wire'?suggestion:{};},
  fetcher:async(url,init)=>{calls.push({url:String(url),body:JSON.parse(String(init?.body)),auth:new Headers(init?.headers).get('authorization'),redirect:init?.redirect});return reply();}
 });
 const run=(id='m',actor='chat')=>svc.run(actor,id,messages,()=>{});
 return {run,calls,reads:()=>reads,deny:()=>{allowed=false;},suggest:(s:AdapterParameterSuggestion)=>{suggestion=s;},reply:(r:()=>Response)=>{reply=r;}};
}
const wireBody=(model='wire')=>({model,messages,stream:true,n:1});
test('ML03A-01 approved per-field settings reach actual JSON request, zero is not omitted',async()=>{
 const f=fixture({maxOutputTokens:8192,temperature:.7,topP:.9},{maxOutputTokens:4096,temperature:0});
 assert.equal((await f.run()).status,'completed');
 assert.deepEqual(f.calls[0],{url:endpoint,body:{...wireBody(),max_tokens:4096,temperature:0,top_p:.9},auth:'Bearer fixture-key',redirect:'error'});
 assert.equal((await f.run('other')).status,'completed');
 assert.deepEqual(f.calls[1].body,{...wireBody('wire-other'),max_tokens:8192,temperature:.7,top_p:.9});
});
test('ML03A-02 legacy request unchanged; explicit null omits inherited or suggested wire fields',async()=>{
 const f=fixture();assert.equal((await f.run()).status,'completed');assert.deepEqual(f.calls[0].body,wireBody());
 const g=fixture({maxOutputTokens:8192,temperature:.6,topP:.8},{maxOutputTokens:null,temperature:null,topP:null});
 g.suggest({overrides:{maxOutputTokens:1024,temperature:1,topP:.5}});
 assert.equal((await g.run()).status,'completed');assert.deepEqual(g.calls[0].body,wireBody());
});
test('ML03A-03 current adapter suggestion applies only to matching model, toggles on next run, user wins',async()=>{
 const f=fixture(undefined,{temperature:0});
 f.suggest({overrides:{maxOutputTokens:2048,temperature:.8,topP:.75,contextWindowTokens:65536}});
 assert.equal((await f.run()).status,'completed');assert.deepEqual(f.calls[0].body,{...wireBody(),max_tokens:2048,temperature:0,top_p:.75});
 assert.equal((await f.run('other')).status,'completed');assert.deepEqual(f.calls[1].body,wireBody('wire-other'));
 f.suggest({});assert.equal((await f.run()).status,'completed');assert.deepEqual(f.calls[2].body,{...wireBody(),temperature:0});
});
test('ML03A-04 unsupported provider response never retries with alternate fields or leaks response',async()=>{
 const f=fixture({maxOutputTokens:4096});f.reply(()=>new Response('private upstream rejection',{status:400}));
 const result=await f.run();assert.equal(result.status,'failed');assert.equal(result.status==='failed'&&result.code,'provider');
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].body.max_tokens,4096);assert.equal(Object.hasOwn(f.calls[0].body,'max_completion_tokens'),false);
 assert.ok(!JSON.stringify(result).includes('private upstream rejection'));
});
test('ML03A-05 permission and existing output limit remain unchanged; capped output is not falsely committed',async()=>{
 const f=fixture({maxOutputTokens:65536});
 await f.run('m','foreign');assert.equal(f.reads(),0);assert.equal(f.calls.length,0);
 f.reply(()=>sse('partial','length'));const capped=await f.run();assert.equal(capped.status,'failed');assert.equal(capped.status==='failed'&&capped.code,'limit');
 assert.equal(f.calls.length,1);
 f.reply(()=>sse('x'.repeat(65537)));const oversized=await f.run();assert.equal(oversized.status,'failed');assert.equal(oversized.status==='failed'&&oversized.code,'limit');
 f.deny();const n=f.reads();await f.run();assert.equal(f.reads(),n);assert.equal(f.calls.length,2);
});

 test('ML03A-06 fixed allowlist rejects malformed options and does not permit endpoint or message replacement',async()=>{
  for(const raw of [{maxOutputTokens:1,temperature:0,topP:1,model:'other'},{maxOutputTokens:0,temperature:null,topP:null},{maxOutputTokens:1,temperature:NaN,topP:null},{maxOutputTokens:1,temperature:0},{maxOutputTokens:1,temperature:0,topP:2}]){
   assert.throws(()=>openAiChatRequestParameters(raw as never));
  }
  const adapter=createChatCompletionsAdapter(endpoint,async()=>assert.fail('invalid parameters cannot reach upstream'));
  const svc=createModelService({profiles:[{id:'m',label:'M',model:'wire',adapterId:'a',credentialId:'c'}],adapters:new Map([['a',adapter]]),allow:()=>true,credential:async()=>assert.fail('invalid parameters cannot read credentials'),requestParameters:()=>({maxOutputTokens:1,temperature:0,topP:1,endpoint:'https://other.test'} as never)});
  const result=await svc.run('chat','m',messages,()=>{});assert.equal(result.status,'failed');assert.equal(result.status==='failed'&&result.code,'configuration');
 });
 test('ML03A-07 each admitted run resolves once; in-flight options are immutable and new runs resolve again',async()=>{
  let count=0,setting=4096;
  const observed:number[]=[];
  const adapter:ModelAdapter={async *stream(input){assert.ok(Object.isFrozen(input.parameters));observed.push(input.parameters!.maxOutputTokens!);setting=8192;yield 'one';assert.equal(input.parameters!.maxOutputTokens,observed.at(-1));}};
  const svc=createModelService({profiles:[{id:'m',label:'M',model:'wire',adapterId:'a',credentialId:'c'}],adapters:new Map([['a',adapter]]),allow:(actor)=>actor==='chat',credential:async()=> 'fixture',requestParameters:()=>{count++;return {maxOutputTokens:setting,temperature:null,topP:null};}});
  assert.equal((await svc.run('foreign','m',messages,()=>{})).status,'failed');assert.equal(count,0);
  assert.equal((await svc.run('chat','m',messages,()=>{})).status,'completed');assert.equal((await svc.run('chat','m',messages,()=>{})).status,'completed');
  assert.equal(count,2);assert.deepEqual(observed,[4096,8192]);
 });
