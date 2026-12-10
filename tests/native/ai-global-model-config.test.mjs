import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {createGlobalModelConfig} from '../../packages/ai/global-model-config.ts';
const vault=createRequire(import.meta.url)(resolve('packages/ai/native/windows/build/Release/ai_credential_vault.node'));
const secret='synthetic-test-key-'+randomUUID();
test('G01 native credential vault roundtrip, isolation, replacement and removal',()=>{
 const a=randomBytes(32).toString('hex'),b=randomBytes(32).toString('hex');
 try{
  assert.equal(vault.read(a),null);assert.equal(vault.write(a,secret),true);
  assert.equal(vault.read(a),secret);assert.equal(vault.read(b),null);
  assert.equal(vault.write(a,'replacement'),true);assert.equal(vault.read(a),'replacement');
  assert.throws(()=>vault.write(a,'bad\nkey'),{code:'EINVAL'});
  assert.equal(vault.read(a),'replacement');assert.throws(()=>vault.read('../other'),{code:'EINVAL'});
  assert.equal(vault.remove(a),true);assert.equal(vault.read(a),null);
 }finally{vault.remove(a);vault.remove(b);}
});
const profile={id:randomUUID(),label:'Test',model:'test-model',endpoint:'https://provider.example/v1/chat/completions'};
const sse=()=>new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
function fixture(fn){
 const values=new Map(),calls=[];
 const port={read:k=>values.get(k)??null,write:(k,v)=>{values.set(k,v);return true;},remove:k=>{values.delete(k);return true;}};
 const deps={catalog:[profile],vault:port,canUse:a=>a==='local',canManage:a=>a==='local',fetcher:async(u,i)=>{calls.push({u,auth:i.headers.Authorization});return sse();}};
 return fn({values,calls,deps,s:createGlobalModelConfig(deps)});
}
test('G02 configured key never appears in public config, connection result or events',()=>fixture(async f=>{
 assert.equal(f.s.credentialStatus('local',profile.id).configured,false);
 assert.equal(f.s.setCredential('local',profile.id,secret).status,'ready');
 assert.equal(f.s.credentialStatus('local',profile.id).configured,true);
 const events=[];const r=await f.s.run('local',profile.id,[{role:'user',content:'hi'}],e=>events.push(e));
 assert.equal(r.status,'completed');assert.equal(f.calls[0].auth,'Bearer '+secret);
 assert.ok(!JSON.stringify({list:f.s.list('local'),r,events}).includes(secret));
 assert.deepEqual(await f.s.testConnection('local',profile.id),{status:'ready'});
}));
test('G03 changed endpoint cannot read old credential; denied actors cannot manage or test',()=>fixture(async f=>{
 assert.equal(f.s.setCredential('local',profile.id,secret).status,'ready');
 const other=createGlobalModelConfig({...f.deps,catalog:[{...profile,endpoint:'https://other.example/v1/chat/completions'}]});
 assert.equal(other.credentialStatus('local',profile.id).configured,false);
 assert.equal((await other.testConnection('local',profile.id)).code,'configuration');
 assert.equal(f.calls.length,0);
 for(const r of [f.s.setCredential('foreign',profile.id,'bad'),f.s.clearCredential('foreign',profile.id),f.s.credentialStatus('foreign',profile.id),await f.s.testConnection('foreign',profile.id)])assert.equal(r.status,'denied');
 assert.equal(f.s.credentialStatus('local',profile.id).configured,true);
 assert.equal(f.s.clearCredential('local',profile.id).status,'ready');
 assert.equal(f.s.credentialStatus('local',profile.id).configured,false);
}));
test('G04 raw secrets in profile catalog, duplicate ID and invalid credentials are rejected',()=>fixture(f=>{
 assert.throws(()=>createGlobalModelConfig({...f.deps,catalog:[{...profile,key:secret}]}),{code:'configuration'});
 assert.throws(()=>createGlobalModelConfig({...f.deps,catalog:[profile,profile]}),{code:'configuration'});
 assert.equal(f.s.setCredential('local',profile.id,'x\ny').status,'invalid');
 assert.equal(f.values.size,0);
}));
