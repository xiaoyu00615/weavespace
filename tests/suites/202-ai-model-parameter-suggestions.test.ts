import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdapterPluginHost,createAdapterPluginPreference} from '../../apps/server/src/ai-adapter-plugins.ts';
import {AI_MODEL_ADAPTER_CAPABILITY} from '../../packages/ai/adapters/registry.ts';
import {resolveAdapterParameterSuggestion,resolveModelParameterCandidate} from '../../packages/ai/adapters/parameter-registry.ts';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {agnesContribution} from '../../plugins/agnes-adapter/host.ts';
import manifest from '../../plugins/agnes-adapter/manifest.json' with {type:'json'};
const endpoint=new URL('https://apihub.agnes-ai.cn/v1/chat/completions'),wire='agnes-3.0-flash';
const synthetic=Object.freeze({...agnesContribution,parameterSuggestions:Object.freeze({maxInputChars:32768,contextWindowTokens:131072,maxOutputTokens:8192,temperature:0.6})});
const entry=(id=manifest.id,contribution:unknown=synthetic)=>({manifest:{...manifest,id},module:{capabilities:{[AI_MODEL_ADAPTER_CAPABILITY]:contribution}},defaultEnabled:true});
const preference=()=>{const m=new Map<string,boolean>();return {read:(id:string)=>m.get(id),save:(id:string,v:boolean)=>{m.set(id,v);return true;}};};
const model=(id:string,modelId=wire,enabled=true)=>({id,modelId,displayName:'Model '+id,enabled});
const provider=(id:string,baseUrl:string,models:unknown[],enabled=true)=>({id,name:id,baseUrl,protocol:'openai-chat-completions',enabled,models});
const catalog={version:2,providers:[
 {...provider('match','https://apihub.agnes-ai.cn/v1',[{...model('exact'),parameters:{maxOutputTokens:null,temperature:0}},model('suffix',wire+'-other'),model('off',wire+'-off',false)]),parameterDefaults:{maxInputChars:65536}},
 provider('foreign','https://other.example/v1',[model('same-wire')]),
 provider('disabled','https://api.agnes-ai.cn/v1',[model('disabled-model')],false)
]};
function service(host:ReturnType<typeof createAdapterPluginHost>,allow:(actor:string,id:string)=>boolean=(actor)=>actor==='chat'){
 return createProviderModelConfig({catalog,storeScope:'parameter-fixture',vault:{read(){assert.fail('parameter projection cannot read credentials');},write(){assert.fail('no writes');},remove(){assert.fail('no deletes');}},
  canManageProvider:()=>false,canUseModel:allow,canMutateCredential:()=>false,fetcher:async()=>assert.fail('no network'),adapterResolver:host.resolve,parameterResolver:host.resolveParameters});
}
test('ML02B-01 exact endpoint and wire identity, no fabricated bundled model specification',async()=>{
 const h=createAdapterPluginHost(preference());await h.ready;
 assert.deepEqual(h.resolveParameters(endpoint,wire),{},'Agnes has no verified capacity suggestion yet');
 const s=createAdapterPluginHost(preference(),[entry()]);await s.ready;
 assert.deepEqual(s.resolveParameters(endpoint,wire).overrides,synthetic.parameterSuggestions);
 for(const u of ['https://other.example/v1/chat/completions','https://apihub.agnes-ai.cn/v2/chat/completions','https://apihub.agnes-ai.cn:8443/v1/chat/completions'])assert.deepEqual(s.resolveParameters(new URL(u),wire),{});
 assert.deepEqual(s.resolveParameters(endpoint,wire+'-extra'),{});
});
test('ML02B-02 actual lifecycle and cached snapshot: user wins, plugin toggle and restart restore fallback',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ws-param-pref-'));const values=new Map<string,string>();
 const vault={read:(k:string)=>values.get(k)??null,write:(k:string,v:string)=>{values.set(k,v);return true;},remove:(k:string)=>values.delete(k)};
 try{
  const h=createAdapterPluginHost(createAdapterPluginPreference(dir,vault),[entry()]);await h.ready;const s=service(h);
  const get=()=>s.listParameterCandidates('chat').find(p=>p.profileId==='exact')!;
  const a=get();assert.equal(a.values.maxInputChars,65536);assert.equal(a.sources.maxInputChars,'user-provider');assert.equal(a.values.maxOutputTokens,null);assert.equal(a.sources.maxOutputTokens,'user-model');assert.equal(a.values.temperature,0);assert.equal(a.sources.temperature,'user-model');assert.equal(a.values.contextWindowTokens,131072);assert.equal(a.sources.contextWindowTokens,'plugin');
  assert.equal((await h.setEnabled(manifest.id,false,true,()=>true)).status,'ready');
  const b=get();assert.equal(b.values.contextWindowTokens,null);assert.equal(b.sources.contextWindowTokens,'builtin');assert.equal(b.values.maxInputChars,65536);assert.equal(b.values.maxOutputTokens,null);assert.equal(b.values.temperature,0);
  const restarted=createAdapterPluginHost(createAdapterPluginPreference(dir,vault),[entry()]);await restarted.ready;
  assert.deepEqual(service(restarted).listParameterCandidates('chat').find(p=>p.profileId==='exact'),b);
  assert.equal((await restarted.setEnabled(manifest.id,true,false,()=>true)).status,'ready');
  assert.deepEqual(service(restarted).listParameterCandidates('chat').find(p=>p.profileId==='exact'),a);
  assert.ok(Object.isFrozen(a)&&Object.isFrozen(a.values)&&Object.isFrozen(a.sources));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('ML02B-03 strict suggestion boundary and conflicts do not choose by order',async()=>{
 const h=createAdapterPluginHost(preference(),[entry(),entry('weavespace.ai-adapter-other')]);await h.ready;
 assert.deepEqual(h.resolveParameters(endpoint,wire),{diagnostic:'conflict'});
 const result=service(h).listParameterCandidates('chat').find(p=>p.profileId==='exact')!;
 assert.equal(result.diagnostic,'conflict');assert.equal(result.values.maxInputChars,65536);assert.equal(result.values.contextWindowTokens,null);
 let calls=0;const getter=Object.defineProperty({...agnesContribution},'parameterSuggestions',{enumerable:true,get(){calls++;return {maxOutputTokens:1};}});
 for(const c of [getter,{...agnesContribution,parameterSuggestions:{apiKey:'fixture'}},{...agnesContribution,parameterSuggestions:{maxOutputTokens:Infinity}},{...agnesContribution,parameterSuggestions:{supportsImages:true}},{...agnesContribution,parameterSuggestions:undefined},{...agnesContribution,matches:()=>{throw Error('bad');}}]){
  assert.deepEqual(resolveAdapterParameterSuggestion(endpoint,wire,[c]),{diagnostic:'invalid'});
 }
 assert.equal(calls,0);
 assert.deepEqual(resolveAdapterParameterSuggestion(new URL('https://user:secret@apihub.agnes-ai.cn/v1/chat/completions'),wire,[synthetic]),{diagnostic:'invalid'});
});
test('ML02B-04 plugin cross-field incompatibility falls back without changing user values',()=>{
 const r=resolveModelParameterCandidate({contextWindowTokens:4096},{temperature:0},{overrides:{maxOutputTokens:8192,maxInputChars:32768}});
 assert.equal(r.diagnostic,'incompatible');assert.equal(r.values.contextWindowTokens,4096);assert.equal(r.values.temperature,0);assert.equal(r.values.maxOutputTokens,null);assert.equal(r.values.maxInputChars,16384);
 const override=resolveModelParameterCandidate({contextWindowTokens:4096},{maxOutputTokens:2048},{overrides:{maxOutputTokens:8192,maxInputChars:32768}});
 assert.equal(override.diagnostic,undefined);assert.equal(override.values.maxOutputTokens,2048);assert.equal(override.values.maxInputChars,32768);
});
test('ML02B-05 projection uses authorized approved profiles only; no endpoint or credential information',async()=>{
 const h=createAdapterPluginHost(preference(),[entry()]);await h.ready;let allow=true;
 const s=service(h,(a,id)=>allow&&a==='chat'&&id!=='same-wire');
 const list=s.listParameterCandidates('chat');
 assert.deepEqual(list.map(p=>p.profileId),['exact','suffix']);
 assert.equal(list[1].sources.contextWindowTokens,'builtin');
 assert.ok(list.every(p=>!Object.hasOwn(p,'endpoint')&&!Object.hasOwn(p,'credentialId')));
 assert.deepEqual(s.listParameterCandidates('denied'),[]);
 allow=false;assert.deepEqual(s.listParameterCandidates('chat'),[]);
});
