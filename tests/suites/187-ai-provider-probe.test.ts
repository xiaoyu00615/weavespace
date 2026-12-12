import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createProviderProbe,networkCode,type ProbeApprovalDetails} from '../../apps/server/src/ai-provider-probe.ts';
import {parseAiProviderProbeDiagnostic} from '../../packages/contracts/ai-provider-settings.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdapterPluginHost,createAdapterPluginPreference} from '../../apps/server/src/ai-adapter-plugins.ts';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {agnesContribution} from '../../plugins/agnes-adapter/host.ts';
import {resolveChatFrameAdapter} from '../../packages/ai/adapters/registry.ts';
import {createChatCompletionsAdapter} from '../../packages/ai/chat-completions-adapter.ts';
import {probeApprovalText} from '../../apps/server/src/ai-provider-probe-approval.ts';
import {parseAiProviderCatalogV2} from '../../packages/contracts/ai-provider-catalog.ts';
const provider={id:'p',name:'Provider',protocol:'openai-chat-completions' as const,baseUrl:'https://example.test/v1',enabled:true,models:[]};
const request={providerId:'p',protocol:provider.protocol,baseUrl:provider.baseUrl,expectedRevision:null,credential:{source:'draft',secret:'fixture-secret'},operation:'discover'};
const signal=()=>new AbortController().signal;
function fixture(){
 let allowed=true,approval=true,revision:string|null=null,readCount=0,status=200,mode:'normal'|'hang'|'echo'|'bad'|'network'='normal',afterApproval=()=>{};
 const approvals:ProbeApprovalDetails[]=[],calls:{url:string;method:string|undefined;auth:string|null;body:unknown;redirect:RequestInit['redirect']}[]=[];
 const catalog=parseAiProviderCatalogV2({version:2,providers:[provider]});
 const vault={read(){readCount++;return 'saved-fixture-secret';},write(){throw Error('probe must not write');},remove(){throw Error('probe must not remove');}};
 const store={snapshot:()=>revision===null?null:{catalog,revision,storeScope:'fixture',vault}};
 const fetcher:typeof fetch=async(input,init)=>{
  const body=init?.body?JSON.parse(String(init.body)):null;
  calls.push({url:String(input),method:init?.method,auth:new Headers(init?.headers).get('authorization'),body,redirect:init?.redirect});
  if(mode==='hang')return new Promise(()=>{});
  if(mode==='network')throw new TypeError('private remote details fixture-secret',{cause:Object.assign(Error('private hostname'),{code:'ENOTFOUND'})});
  if(status!==200)return new Response('private remote error fixture-secret',{status});
  if(init?.method==='POST')return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  return Response.json(mode==='bad'?{data:[{id:null}]}:{data:[{id:mode==='echo'?'fixture-secret':'wire-a'},{id:'wire-b'},{id:'wire-a'}]});
 };
 const probe=createProviderProbe({store,authorize:()=>allowed,approve:async d=>{approvals.push(d);afterApproval();return approval;},fetcher,timeoutMs:100});
 return {probe,calls,approvals,readCount:()=>readCount,deny:()=>{allowed=false},cancel:()=>{approval=false},revision:(r:string|null)=>{revision=r},status:(v:number)=>{status=v},mode:(v:typeof mode)=>{mode=v},afterApproval:(fn:()=>void)=>{afterApproval=fn}};
}
test('CFG05-01 discovery sends only to approved exact endpoint, returns distinct ids, no secret in approval',async()=>{
 const f=fixture();
 assert.deepEqual(await f.probe(request,signal()),{status:'ready',operation:'discover',models:['wire-a','wire-b']});
 assert.deepEqual(f.calls,[{url:'https://example.test/v1/models',method:'GET',auth:'Bearer fixture-secret',body:null,redirect:'error'}]);
 assert.ok(!probeApprovalText(f.approvals[0]).includes('fixture-secret'));
 assert.equal(f.readCount(),0);
});
test('CFG05-02 actual chat adapter tests selected model with no project data',async()=>{
 const f=fixture();
 assert.deepEqual(await f.probe({...request,operation:'test',modelId:'wire-b'},signal()),{status:'ready',operation:'test'});
 assert.equal(f.calls[0].url,'https://example.test/v1/chat/completions');
 assert.deepEqual(f.calls[0].body,{model:'wire-b',messages:[{role:'user',content:'Reply with OK.'}],stream:true,n:1});
});
test('CFG05-03 denied, cancelled, invalid destination, stale revision never sends network or reads keys',async()=>{
 const f=fixture();f.cancel();
 assert.equal((await f.probe(request,signal())).status,'cancelled');
 assert.equal((await f.probe({...request,baseUrl:'http://example.test'},signal())).status,'invalid');
 f.revision('r1');assert.equal((await f.probe(request,signal())).status,'conflict');
 f.deny();assert.equal((await f.probe(request,signal())).status,'denied');
 assert.equal(f.calls.length,0);assert.equal(f.readCount(),0);
});
test('CFG05-04 saved credentials cannot follow changed destination; revision checked after approval',async()=>{
 const f=fixture();f.revision('r1');
 const q={...request,expectedRevision:'r1',credential:{source:'saved'}};
 assert.equal((await f.probe({...q,baseUrl:'https://other.test/v1'},signal())).status,'missing-key');
 assert.equal(f.readCount(),0);
 assert.equal((await f.probe(q,signal())).status,'ready');
 assert.equal(f.calls[0].auth,'Bearer saved-fixture-secret');
 f.afterApproval(()=>f.revision('r2'));
 assert.equal((await f.probe(q,signal())).status,'conflict');
 assert.equal(f.calls.length,1);assert.equal(f.readCount(),1);
});
test('CFG05-05 HTTP errors redacted; no automatic redirect, timeout and protocol rejection',async()=>{
 const f=fixture();
 for(const [status,expected] of [[401,'auth'],[403,'forbidden'],[404,'not-found'],[429,'rate-limit'],[402,'payment'],[302,'provider'],[500,'provider'],[502,'provider'],[503,'provider']] as const){
  f.status(status);for(const q of [request,{...request,operation:'test',modelId:'wire-b'}]){
   const result=await f.probe(q,signal());assert.equal(result.status,expected);
   
   assert.equal(result.diagnostic?.httpStatus,status);assert.ok(Number.isInteger(result.diagnostic?.elapsedMs));assert.ok(!JSON.stringify(result).includes('fixture-secret'));
  }
 }
 f.status(200);f.mode('echo');assert.equal((await f.probe(request,signal())).status,'protocol');
 f.mode('bad');const malformed=await f.probe(request,signal());assert.equal(malformed.status,'protocol');assert.equal(malformed.diagnostic?.protocolCode,'MODELS_INVALID_ID');assert.equal(malformed.diagnostic?.httpStatus,200);
 f.mode('network');for(const q of [request,{...request,operation:'test',modelId:'wire-b'}]){const result=await f.probe(q,signal());assert.equal(result.status,'network');assert.equal(result.diagnostic?.networkCode,'ENOTFOUND');assert.equal(result.diagnostic?.httpStatus,undefined);assert.ok(!JSON.stringify(result).includes('private'));assert.ok(!JSON.stringify(result).includes('fixture-secret'));}
 f.mode('hang');assert.equal((await f.probe(request,signal())).status,'timeout');
 assert.ok(f.calls.every(c=>c.redirect==='error'));
});
test('CFG05-06 authorization revoked during native approval fails closed',async()=>{
 const f=fixture();f.afterApproval(f.deny);
 assert.equal((await f.probe(request,signal())).status,'denied');assert.equal(f.calls.length,0);
});

test('AI-DIAG-01 fixed network allowlist, nested aggregate errors and renderer sanitization',()=>{
 assert.equal(networkCode(new TypeError('secret',{cause:new AggregateError([Object.assign(Error('secret'),{code:'ECONNREFUSED'})])})),'ECONNREFUSED');
 assert.equal(networkCode({code:'fixture-secret',message:'private'}),'UNKNOWN_NETWORK');
 const cycle={cause:null as unknown};cycle.cause=cycle;assert.equal(networkCode(cycle),'UNKNOWN_NETWORK');
 assert.deepEqual(parseAiProviderProbeDiagnostic({elapsedMs:25,httpStatus:502,networkCode:'fixture-secret',raw:'private'}),{elapsedMs:25,httpStatus:502});
 assert.equal(parseAiProviderProbeDiagnostic({elapsedMs:-1,httpStatus:999}),undefined);
});

test('AI-COMPAT-01 reasoning extensions do not enter assistant answer; tool and unknown deltas remain rejected',async()=>{
 const run=async(deltas:unknown[])=>{
  const wire=deltas.map(delta=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n').join('')+
   'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const adapter=createChatCompletionsAdapter('https://example.test/v1/chat/completions',async()=>new Response(wire,{headers:{'content-type':'text/event-stream'}}));
  let text='';
  for await(const part of adapter.stream({model:'wire-a',messages:[{role:'user',content:'hello'}],credential:'fixture-secret',signal:signal()}))text+=part;
  return text;
 };
 assert.equal(await run([{role:'assistant',reasoning_content:'private reasoning',content:null},{reasoning:'private other reasoning'},{reasoning_content:null,content:'OK'}]),'OK');
 for(const delta of [{tool_calls:[{id:'fixture'}]},{function_call:{name:'fixture'}},{reasoning_content:{text:'invalid'}},{unknown:'unsupported'}]){
  await assert.rejects(run([delta]),{code:'protocol'});
 }
});

test('AI-COMPAT-02 protocol failure identifies rule without response content or credentials',async()=>{
 const probe=createProviderProbe({store:{snapshot:()=>null},authorize:()=>true,approve:async()=>true,fetcher:async()=>new Response('data: {"choices":[{"index":0,"delta":{"unknown":"fixture-secret"},"finish_reason":null}]}\n\n',{headers:{'content-type':'text/event-stream'}})});
 const r=await probe({...request,operation:'test',modelId:'wire-b'},signal());
 assert.equal(r.status,'protocol');assert.equal(r.diagnostic?.httpStatus,200);assert.equal(r.diagnostic?.protocolCode,'SSE_DELTA_FIELDS');
 assert.ok(!JSON.stringify(r).includes('fixture-secret'));
 assert.deepEqual(parseAiProviderProbeDiagnostic({elapsedMs:1,protocolCode:'SSE_DELTA_FIELDS',body:'secret'}),{elapsedMs:1,protocolCode:'SSE_DELTA_FIELDS'});
 assert.deepEqual(parseAiProviderProbeDiagnostic({elapsedMs:1,protocolCode:'fixture-secret'}),{elapsedMs:1});
});

test('AI-DIAG-02 model-list parser rules retain status and do not expose response bodies',async()=>{
 for(const [response,code] of [
  [()=>new Response('private fixture-secret',{headers:{'content-type':'text/html'}}),'MODELS_CONTENT_TYPE'],
  [()=>new Response('fixture-secret',{headers:{'content-type':'application/json'}}),'MODELS_INVALID_JSON'],
  [()=>Response.json({message:'fixture-secret'}),'MODELS_INVALID_SHAPE'],
 ] as const){
  const probe=createProviderProbe({store:{snapshot:()=>null},authorize:()=>true,approve:async()=>true,fetcher:async()=>response()});
  const r=await probe(request,signal());assert.equal(r.status,'protocol');assert.equal(r.diagnostic?.httpStatus,200);assert.equal(r.diagnostic?.protocolCode,code);assert.ok(!JSON.stringify(r).includes('fixture-secret'));
 }
});

test('AI-ADAPTER-01 registry selects exact destination and model; unknown models retain generic adapter',()=>{
 for(const host of ['apihub.agnes-ai.com','apihub.agnes-ai.cn','api.agnes-ai.cn']){
  const url=new URL('https://'+host+'/v1/chat/completions');
  assert.equal(resolveChatFrameAdapter(url,'agnes-3.0-flash',[agnesContribution]).id,'agnes-3.0-flash');
  assert.equal(resolveChatFrameAdapter(url,'other-model',[agnesContribution]).id,'openai-compatible');
 }
 for(const url of ['https://apihub.agnes-ai.cn.evil.test/v1/chat/completions','https://apihub.agnes-ai.cn:8443/v1/chat/completions','https://apihub.agnes-ai.cn/other/chat/completions','https://example.test/v1/chat/completions']){
  assert.equal(resolveChatFrameAdapter(new URL(url),'agnes-3.0-flash',[agnesContribution]).id,'openai-compatible');
 }
});
test('AI-ADAPTER-02 standard usage tail after stop succeeds for both adapters; all invalid tails fail closed',async()=>{
 const stop={choices:[{index:0,delta:{content:'OK'},finish_reason:'stop'}]};
 const usage={choices:[],usage:{prompt_tokens:3,completion_tokens:1,total_tokens:4}};
 const wire=(frames:unknown[],done=true)=>frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+(done?'data: [DONE]\n\n':'');
 for(const [baseUrl,modelId] of [['https://example.test/v1','wire-a'],['https://apihub.agnes-ai.cn/v1','agnes-3.0-flash']]){
  const run=async(frames:unknown[],done=true)=>{
   let calls=0;
   const probe=createProviderProbe({store:{snapshot:()=>null},authorize:()=>true,approve:async()=>true,adapterResolver:(url,model)=>resolveChatFrameAdapter(url,model,[agnesContribution]),fetcher:async(url,init)=>{
    calls++;assert.equal(String(url),baseUrl+'/chat/completions');assert.equal(init?.redirect,'error');assert.equal(JSON.parse(String(init?.body)).model,modelId);
    return new Response(wire(frames,done),{headers:{'content-type':'text/event-stream'}});
   }});
   const result=await probe({...request,baseUrl,operation:'test',modelId},signal());assert.equal(calls,1);return result;
  };
  const expected={status:'ready',operation:'test',adapterId:modelId==='agnes-3.0-flash'?'agnes-3.0-flash':'openai-compatible'};
  assert.deepEqual(await run([stop,usage]),expected);
  assert.deepEqual(await run([stop]),expected);
  for(const frames of [[stop,usage,usage],[stop,stop],[stop,{choices:[],usage:{prompt_tokens:-1,completion_tokens:1,total_tokens:0}}],[stop,{choices:[],usage:null}],[stop,{choices:[{index:0,delta:{tool_calls:[{id:'fixture'}]},finish_reason:null}],usage:usage.usage}]]){
   const r=await run(frames);assert.equal(r.status,'protocol');assert.equal(r.diagnostic?.protocolCode,'SSE_FRAME_AFTER_STOP');
  }
  const missing=await run([stop,usage],false);assert.equal(missing.status,'protocol');assert.equal(missing.diagnostic?.protocolCode,'SSE_MISSING_DONE');
  const remote=await run([stop,{error:{message:'fixture-secret'},...usage}]);assert.equal(remote.status,'protocol');assert.equal(remote.diagnostic?.protocolCode,'SSE_REMOTE_ERROR');assert.ok(!JSON.stringify(remote).includes('fixture-secret'));
 }
});

test('AI-ADAPTER-PLUGIN-01 actual Host lifecycle persists independently; cached model service and probe use same active override',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ws-adapter-plugin-'));
 const keys=new Map<string,string>(),vault={read:(k:string)=>keys.get(k)??null,write:(k:string,v:string)=>{keys.set(k,v);return true;},remove:(k:string)=>keys.delete(k)};
 try{
  const pref=createAdapterPluginPreference(dir,vault);
  const id='weavespace.ai-adapter-agnes',baseUrl='https://apihub.agnes-ai.cn/v1',modelId='agnes-3.0-flash',endpoint=new URL(baseUrl+'/chat/completions');
  let host=createAdapterPluginHost(pref);await host.ready;
  assert.equal((await host.list())[0].status,'ACTIVE');assert.equal(host.resolve(endpoint,modelId).id,modelId);
  const selected:string[]=[];
  const resolve=(url:URL,model:string)=>{const a=host.resolve(url,model);selected.push(a.id);return a;};
  const fetcher:typeof fetch=async(url,init)=>{
   assert.equal(String(url),endpoint.href);assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture-secret');
   return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  };
  const models=createProviderModelConfig({catalog:{version:2,providers:[{...provider,baseUrl,models:[{id:'m',modelId,displayName:'Agnes',enabled:true}]}]},storeScope:'scope',vault,canManageProvider:()=>true,canUseModel:()=>true,canMutateCredential:()=>true,fetcher,adapterResolver:resolve});
  assert.deepEqual(models.setCredential('actor','p','fixture-secret'),{status:'ready'});
  const probe=createProviderProbe({store:{snapshot:()=>null},authorize:()=>true,approve:async()=>true,fetcher,adapterResolver:resolve});
  const q={...request,baseUrl,operation:'test',modelId};
  assert.deepEqual(await probe(q,signal()),{status:'ready',operation:'test',adapterId:modelId});
  assert.equal((await models.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
  assert.equal((await host.setEnabled(id,false,false,()=>true)).status,'conflict');
  assert.equal((await host.setEnabled(id,false,true,()=>false)).status,'denied');
  assert.equal((await host.setEnabled(id,false,true,()=>true)).status,'ready');
  assert.equal(host.resolve(endpoint,modelId).id,'openai-compatible');
  assert.deepEqual(await probe(q,signal()),{status:'ready',operation:'test',adapterId:'openai-compatible'});
  assert.equal((await models.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
  host=createAdapterPluginHost(createAdapterPluginPreference(dir,vault));await host.ready;
  assert.equal(host.resolve(endpoint,modelId).id,'openai-compatible');
  assert.notEqual((await host.list())[0].status,'ACTIVE');
  assert.equal((await host.setEnabled(id,true,false,()=>true)).status,'ready');
  assert.equal(host.resolve(endpoint,modelId).id,modelId);
  assert.deepEqual(selected,[modelId,modelId,'openai-compatible','openai-compatible']);
  assert.deepEqual(models.credentialStatus('actor','p'),{status:'ready',configured:true});
  assert.equal([...keys.values()].filter(v=>v==='fixture-secret').length,1);
  assert.throws(()=>resolveChatFrameAdapter(endpoint,modelId,[agnesContribution,agnesContribution]),{protocolCode:'SSE_ADAPTER_CONFLICT'});
  assert.equal(resolveChatFrameAdapter(endpoint,modelId).id,'openai-compatible');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

/** Reconstructed fixture from the user's redacted 2026-12-12 Agnes response.
 * Numeric values, metadata strings and names of the two usage extensions are synthetic.
 * The observed singleton choice, empty delta and absent finish_reason are preserved. */
test('AI-AGNES-TAIL-01 observed singleton usage tail succeeds only through Agnes plugin',async()=>{
 const baseUrl='https://apihub.agnes-ai.cn/v1',modelId='agnes-3.0-flash',endpoint=new URL(baseUrl+'/chat/completions');
 const meta={id:'fixture-id',object:'chat.completion.chunk',created:1,model:modelId};
 const answer={...meta,choices:[{index:0,delta:{content:'OK'},finish_reason:null}]};
 const stop={...meta,choices:[{index:0,delta:{},finish_reason:'stop'}]};
 const usage={prompt_tokens:3,completion_tokens:1,total_tokens:4,fixture_extra_a:1,fixture_extra_b:2};
 const tail={...meta,choices:[{index:0,delta:{}}],usage};
 const resolve=(enabled:boolean)=>(u:URL,m:string)=>resolveChatFrameAdapter(u,m,enabled?[agnesContribution]:[]);
 const wire=(frames:unknown[],done=true)=>frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+(done?'data: [DONE]\n\n':'');
 const run=async(enabled:boolean,frames:unknown[],done=true)=>{
  let calls=0;
  const probe=createProviderProbe({store:{snapshot:()=>null},authorize:()=>true,approve:async()=>true,adapterResolver:resolve(enabled),fetcher:async(url,init)=>{
   calls++;assert.equal(String(url),endpoint.href);assert.equal(init?.redirect,'error');
   return new Response(wire(frames,done),{headers:{'content-type':'text/event-stream'}});
  }});
  const result=await probe({...request,baseUrl,operation:'test',modelId},signal());assert.equal(calls,1);return result;
 };
 const red=await run(false,[answer,stop,tail]);
 assert.equal(red.status,'protocol');assert.equal(red.diagnostic?.protocolCode,'SSE_FRAME_AFTER_STOP');assert.equal(red.diagnostic?.adapterId,'openai-compatible');
 assert.deepEqual(await run(true,[answer,stop,tail]),{status:'ready',operation:'test',adapterId:modelId});
 const adapter=createChatCompletionsAdapter(endpoint.href,async()=>new Response(wire([answer,stop,tail]),{headers:{'content-type':'text/event-stream'}}),resolve(true));
 let output='';
 for await(const part of adapter.stream({model:modelId,messages:[{role:'user',content:'hello'}],credential:'fixture-secret',signal:signal()}))output+=part;
 assert.equal(output,'OK');
 for(const bad of [
  {...tail,choices:[{index:1,delta:{}}]},
  {...tail,choices:[{index:0,delta:{},finish_reason:null}]},
  {...tail,choices:[{index:0,delta:{content:'extra'}}]},
  {...tail,choices:[{index:0,delta:{reasoning_content:'extra'}}]},
  {...tail,choices:[{index:0,delta:{tool_calls:[{}]}}]},
  {...tail,choices:[{index:0,delta:{},function_call:{name:'fixture'}}]},
  {...tail,choices:[{index:0,delta:[]}]},
  {...tail,choices:[{index:0,delta:{}},{index:0,delta:{}}]},
  {...tail,usage:{...usage,total_tokens:-1}},
  {...tail,usage:{...usage,prompt_tokens:'3'}},
  {...tail,usage:null},
  {...tail,tool_calls:[{}]},
 ]){
  const r=await run(true,[answer,stop,bad]);assert.equal(r.status,'protocol');assert.equal(r.diagnostic?.protocolCode,'SSE_FRAME_AFTER_STOP');
 }
 const repeated=await run(true,[answer,stop,tail,tail]);assert.equal(repeated.status,'protocol');assert.equal(repeated.diagnostic?.protocolCode,'SSE_FRAME_AFTER_STOP');
 const missing=await run(true,[answer,stop,tail],false);assert.equal(missing.status,'protocol');assert.equal(missing.diagnostic?.protocolCode,'SSE_MISSING_DONE');
});
