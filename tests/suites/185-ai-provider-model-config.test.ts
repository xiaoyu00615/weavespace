import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createProviderModelConfig,providerCredentialTarget} from '../../packages/ai/provider-model-config.ts';
import {parseAiProviderCatalogV2} from '../../packages/contracts/ai-provider-catalog.ts';
const model=(id:string,enabled=true)=>({id,modelId:'wire-'+id,displayName:'Label '+id,enabled});
const provider=(id:string,baseUrl='https://example.test/v1',enabled=true)=>({id,name:'Provider '+id,protocol:'openai-chat-completions',baseUrl,enabled,models:[model(id+'-a'),model(id+'-b'),model(id+'-off',false)]});
const catalog=parseAiProviderCatalogV2({version:2,providers:[provider('p'),provider('q'),provider('off','https://disabled.test/v1',false)]});
const messages=[{role:'user' as const,content:'hello'}];
function fixture(){
 const keys=new Map<string,string>();
 const calls:{url:string;auth:string|null;model:string;redirect:RequestInit['redirect']}[]=[];
 let manage=true,allow=true,mutate=true,broken=false,revokedOnFetch=false;
 const vault={read:(k:string)=>keys.get(k)??null,write:(k:string,v:string)=>{if(!broken)keys.set(k,v);return true;},remove:(k:string)=>{if(!broken)keys.delete(k);return true;}};
 const fetcher:typeof fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body));
  calls.push({url:String(input),auth:new Headers(init?.headers).get('authorization'),model:body.model,redirect:init?.redirect});
  if(revokedOnFetch)manage=false;
  return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 };
 const build=(c:unknown=catalog,storeScope='store-a')=>createProviderModelConfig({catalog:c,storeScope,vault,fetcher,
  canManageProvider:(a,p)=>manage&&a==='admin'&&p!=='q',
  canUseModel:(a,m)=>allow&&(a==='chat'||a==='admin')&&m.startsWith('p-'),
  canMutateCredential:(a,p,op)=>mutate&&a==='admin'&&p==='p'&&['set','clear'].includes(op)});
 return {keys,calls,build,stopManage:()=>{manage=false},stopUse:()=>{allow=false},stopMutation:()=>{mutate=false},breakVault:()=>{broken=true},revokeDuringTest:()=>{revokedOnFetch=true}};
}
test('CFG02-01 one provider key serves both enabled models and is not returned to callers',async()=>{
 const f=fixture(),s=f.build();
 assert.deepEqual(s.credentialStatus('admin','p'),{status:'ready',configured:false});
 assert.deepEqual(s.setCredential('admin','p','fixture-secret'),{status:'ready'});
 assert.equal(f.keys.size,1);
 assert.deepEqual(s.list('chat').map(m=>m.id),['p-a','p-b']);
 assert.equal((await s.run('chat','p-a',messages,()=>{})).status,'completed');
 assert.equal((await s.run('chat','p-b',messages,()=>{})).status,'completed');
 assert.deepEqual(f.calls.map(x=>[x.url,x.auth,x.model,x.redirect]),[
  ['https://example.test/v1/chat/completions','Bearer fixture-secret','wire-p-a','error'],
  ['https://example.test/v1/chat/completions','Bearer fixture-secret','wire-p-b','error']]);
 assert.ok(!JSON.stringify(s.catalogFor('admin')).includes('fixture-secret'));
 assert.deepEqual(s.credentialStatus('admin','p'),{status:'ready',configured:true});
});
test('CFG02-02 separate management, mutation and use permissions; unknown/disabled profiles denied',async()=>{
 const f=fixture(),s=f.build();
 assert.deepEqual(s.catalogFor('chat').providers,[]);
 assert.equal(s.setCredential('chat','p','fixture').status,'denied');
 assert.equal(s.setCredential('admin','q','fixture').status,'denied');
 assert.equal(s.setCredential('admin','unknown','fixture').status,'denied');
 assert.equal(s.credentialStatus('chat','p').status,'denied');
 assert.equal((await s.testConnection('chat','p-a')).status,'denied');
 f.stopMutation();assert.equal(s.setCredential('admin','p','fixture').status,'denied');
 assert.equal(s.clearCredential('admin','p').status,'denied');
 assert.equal((await s.run('chat','p-off',messages,()=>{})).status,'failed');
 assert.equal((await s.run('chat','off-a',messages,()=>{})).status,'failed');
 assert.equal(f.calls.length,0);assert.equal(f.keys.size,0);
});
test('CFG02-03 target bound to store, provider and destination; rename/model change does not rotate key',()=>{
 const p=catalog.providers[0],key=providerCredentialTarget('store-a',p);
 assert.equal(providerCredentialTarget('store-a',{...p,name:'Renamed',models:[]}),key);
 assert.notEqual(providerCredentialTarget('store-b',p),key);
 assert.notEqual(providerCredentialTarget('store-a',{...p,id:'different'}),key);
 assert.notEqual(providerCredentialTarget('store-a',{...p,baseUrl:'https://other.test/v1'}),key);
 assert.notEqual(providerCredentialTarget('store-a',catalog.providers[1]),key);
});
test('CFG02-04 old credential never follows a changed endpoint or a different store',async()=>{
 const f=fixture(),s=f.build();
 s.setCredential('admin','p','fixture-secret');
 const changed=f.build({version:2,providers:[provider('p','https://other.test/v1')]});
 assert.deepEqual(changed.credentialStatus('admin','p'),{status:'ready',configured:false});
 assert.equal((await changed.run('chat','p-a',messages,()=>{})).status,'failed');
 assert.equal((await f.build(catalog,'store-b').run('chat','p-a',messages,()=>{})).status,'failed');
 assert.equal(f.calls.length,0);assert.equal(f.keys.size,1);
});
test('CFG02-05 explicit clear affects both models; invalid key and unverified vault result never report ready',async()=>{
 const f=fixture(),s=f.build();
 assert.equal(s.setCredential('admin','p','invalid\nkey').status,'invalid');
 assert.equal(s.setCredential('admin','p','fixture-secret').status,'ready');
 assert.equal(s.clearCredential('admin','p').status,'ready');
 assert.equal((await s.run('chat','p-b',messages,()=>{})).status,'failed');
 f.breakVault();assert.equal(s.setCredential('admin','p','fixture-secret').status,'unavailable');
 assert.equal(f.calls.length,0);
});
test('CFG02-06 actual model test uses shared credential, rejects authorization revoked in flight',async()=>{
 const f=fixture(),s=f.build();
 s.setCredential('admin','p','fixture-secret');
 assert.equal((await s.testConnection('admin','p-b')).status,'ready');
 f.revokeDuringTest();
 assert.equal((await s.testConnection('admin','p-a')).status,'unavailable');
 assert.equal(s.credentialStatus('admin','p').status,'denied');
 assert.equal(f.calls.length,2);
});

test('CFG02-07 model image capability survives the trusted catalog snapshot without rotating provider credentials',()=>{
 const plain=parseAiProviderCatalogV2({version:2,providers:catalog.providers});
 const visual=parseAiProviderCatalogV2({version:2,providers:catalog.providers.map(p=>p.id==='p'?{...p,models:p.models.map((m,i)=>({...m,supportsImages:i===0}))}:p)});
 assert.deepEqual(visual.providers[0].models.map(m=>m.supportsImages),[true,false,false]);
 assert.deepEqual(visual.providers[1].models.map(m=>m.supportsImages),[false,false,false]);
 assert.equal(providerCredentialTarget('store-a',visual.providers[0]),providerCredentialTarget('store-a',plain.providers[0]));
 const s=fixture().build(visual);
 assert.deepEqual(s.catalogFor('admin').providers[0].models.map(m=>m.supportsImages),[true,false,false]);
});
