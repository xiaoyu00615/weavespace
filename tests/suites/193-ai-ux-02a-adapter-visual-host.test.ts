import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAdapterPluginHost,createAdapterPluginPreference} from '../../apps/server/src/ai-adapter-plugins.ts';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {agnesContribution,createAgnesAdapterModule} from '../../plugins/agnes-adapter/host.ts';
import manifest from '../../plugins/agnes-adapter/manifest.json' with {type:'json'};
import {ChatProtocolError} from '../../packages/ai/adapters/chat-protocol-error.ts';
import {AI_MODEL_ADAPTER_CAPABILITY} from '../../packages/ai/adapters/registry.ts';
import {defaultAiAdapterVisual} from '../../packages/contracts/ai-adapter-visual.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const id=manifest.id;
const endpoint=new URL('https://apihub.agnes-ai.cn/v1/chat/completions');
const wire='agnes-3.0-flash';
function pref(){const values=new Map<string,boolean>();return {read:(id:string)=>values.get(id),save:(id:string,enabled:boolean)=>{values.set(id,enabled);return true;}};}
const m=(id:string,modelId:string,enabled=true)=>({id,modelId,displayName:'Label '+id,enabled});
const provider=(id:string,baseUrl:string,models:unknown[],enabled=true)=>({id,name:'Provider '+id,baseUrl,protocol:'openai-chat-completions',enabled,models});
const catalog={version:2,providers:[
 provider('agnes','https://apihub.agnes-ai.cn/v1',[m('exact',wire),m('suffix',wire+'-other'),m('hidden',wire+'-disabled',false)]),
 provider('foreign','https://other.example/v1',[m('same-wire',wire)]),
 provider('disabled','https://api.agnes-ai.cn/v1',[m('off',wire)],false)
]};
function service(host:ReturnType<typeof createAdapterPluginHost>,allow:(actor:string,id:string)=>boolean=(actor)=>actor==='chat'){
 return createProviderModelConfig({catalog,storeScope:'visual-test',vault:{read(){assert.fail('visual must not read credentials');},write(){assert.fail();},remove(){assert.fail();}},
  canManageProvider:()=>false,canUseModel:allow,canMutateCredential:()=>false,fetcher:async()=>assert.fail('visual must not fetch'),adapterResolver:host.resolve,visualResolver:host.resolveVisual});
}
test('AIUX02A-H01 real bundled plugin exact destination and wire model; no label guessing',async()=>{
 const h=createAdapterPluginHost(pref());await h.ready;
 assert.equal(h.resolveVisual(endpoint,wire).source,'plugin');
 assert.deepEqual(h.resolveVisual(endpoint,wire).visual,agnesContribution.visual);
 assert.equal(h.resolve(endpoint,wire).id,wire);
 for(const u of ['https://other.example/v1/chat/completions','https://apihub.agnes-ai.cn/v2/chat/completions','https://apihub.agnes-ai.cn:8443/v1/chat/completions'])assert.equal(h.resolveVisual(new URL(u),wire).source,'default');
 assert.equal(h.resolveVisual(endpoint,wire+'-extra').source,'default');
});
test('AIUX02A-H02 same cached model service reflects activation and saved preference across reconstruction',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ws-visual-pref-'));const values=new Map<string,string>();
 const vault={read:(k:string)=>values.get(k)??null,write:(k:string,v:string)=>{values.set(k,v);return true;},remove:(k:string)=>values.delete(k)};
 try{
  const h=createAdapterPluginHost(createAdapterPluginPreference(dir,vault));await h.ready;const s=service(h);
  const names=JSON.stringify(s.list('chat'));
  assert.equal(s.listVisuals('chat').find(p=>p.profileId==='exact')?.source,'plugin');
  assert.equal((await h.setEnabled(id,false,true,()=>true)).status,'ready');
  assert.equal(s.listVisuals('chat').find(p=>p.profileId==='exact')?.source,'default');
  assert.notEqual(h.resolve(endpoint,wire).id,wire);
  const restarted=createAdapterPluginHost(createAdapterPluginPreference(dir,vault));await restarted.ready;
  assert.equal(service(restarted).listVisuals('chat').find(p=>p.profileId==='exact')?.source,'default');
  assert.equal((await restarted.setEnabled(id,true,false,()=>true)).status,'ready');
  const restored=createAdapterPluginHost(createAdapterPluginPreference(dir,vault));await restored.ready;
  assert.equal(service(restored).listVisuals('chat').find(p=>p.profileId==='exact')?.source,'plugin');
  assert.equal(JSON.stringify(service(restored).list('chat')),names);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('AIUX02A-H03 approved catalog exact profile and wire, visibility and no credentials or endpoint projection',async()=>{
 const h=createAdapterPluginHost(pref());await h.ready;let allow=true;
 const s=service(h,(a,id)=>allow&&a==='chat'&&id!=='same-wire');
 assert.deepEqual(s.listVisuals('chat').map(x=>[x.profileId,x.wireModel,x.source]),[['exact',wire,'plugin'],['suffix',wire+'-other','default']]);
 assert.deepEqual(s.listVisuals('denied'),[]);
 assert.ok(s.listVisuals('chat').every(x=>!Object.hasOwn(x,'endpoint')&&!Object.hasOwn(x,'credentialId')));
 allow=false;assert.deepEqual(s.listVisuals('chat'),[]);
});
test('AIUX02A-H04 real runtime conflict preserves transport conflict; malformed visual cannot change parser',async()=>{
 const second={...manifest,id:'weavespace.ai-adapter-other'};
 const conflict=createAdapterPluginHost(pref(),[
  {manifest,module:createAgnesAdapterModule(),defaultEnabled:true},
  {manifest:second,module:{capabilities:{[AI_MODEL_ADAPTER_CAPABILITY]:agnesContribution}},defaultEnabled:true}
 ]);await conflict.ready;
 assert.equal(conflict.resolveVisual(endpoint,wire).diagnostic,'conflict');
 assert.throws(()=>conflict.resolve(endpoint,wire),(error:unknown)=>error instanceof ChatProtocolError&&error.protocolCode==='SSE_ADAPTER_CONFLICT');
 const invalid=createAdapterPluginHost(pref(),[{manifest,module:{capabilities:{[AI_MODEL_ADAPTER_CAPABILITY]:{...agnesContribution,visual:{icon:'<script/>'}}}},defaultEnabled:true}]);await invalid.ready;
 assert.equal(invalid.resolveVisual(endpoint,wire).diagnostic,'invalid');
 assert.deepEqual(invalid.resolveVisual(endpoint,wire).visual,defaultAiAdapterVisual());
 assert.equal(invalid.resolve(endpoint,wire).id,wire);
});
