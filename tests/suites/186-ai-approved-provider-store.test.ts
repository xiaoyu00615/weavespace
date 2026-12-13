import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {providerCredentialTarget} from '../../packages/ai/provider-model-config.ts';
const model=(id:string)=>({id,modelId:'wire-'+id,displayName:id,enabled:true});
const provider=(id='p',baseUrl='https://example.test/v1')=>({id,name:id,protocol:'openai-chat-completions',baseUrl,enabled:true,models:[model(id+'-a'),model(id+'-b')]});
const catalog=(...providers:unknown[])=>({version:2,providers});
const set=(secret:string,providerId='p')=>({providerId,operation:'set' as const,secret});
const permit=()=>true;
function fixture(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'ws-provider-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const keys=new Map<string,string>();
 let fault:'none'|'key'|'receipt'|'after-receipt'='none';
 const vault={
  read:(k:string)=>keys.get(k)??null,
  write(k:string,v:string){
   const receipt=v.startsWith('v2:');
   if((fault==='key'&&!receipt)||(fault==='receipt'&&receipt))return false;
   keys.set(k,v);
   if(fault==='after-receipt'&&receipt)return false;
   return true;
  },
  remove:(k:string)=>keys.delete(k),
 };
 const build=()=>createApprovedProviderStore(root,vault);
 return {root,keys,vault,build,fault:(v:typeof fault)=>{fault=v}};
}
function key(s:NonNullable<ReturnType<ReturnType<typeof createApprovedProviderStore>['snapshot']>>,p=0){
 return s.vault.read(providerCredentialTarget(s.storeScope,s.catalog.providers[p]));
}
test('CFG03-01 persisted metadata and credential generation survive reopening; no plaintext on disk',t=>{
 const f=fixture(t),s=f.build();
 assert.deepEqual(s.inspect(),{state:'absent'});
 assert.equal(s.save(catalog(provider()),[set('fixture-key-a')],null,permit).status,'ready');
 const loaded=f.build().snapshot()!;
 assert.equal(loaded.catalog.providers[0].models.length,2);
 assert.equal(key(loaded),'fixture-key-a');
 assert.equal(loaded.vault.write('anything','secret'),false);
 for(const name of readdirSync(f.root))assert.ok(!readFileSync(join(f.root,name),'utf8').includes('fixture-key-a'));
 assert.equal(s.save(catalog(provider()),[set('fixture-key-b')],loaded.revision,permit).status,'ready');
 assert.equal(key(loaded),'fixture-key-a','old snapshot retains old credential generation');
 assert.equal(key(f.build().snapshot()!),'fixture-key-b');
});
test('CFG03-02 stale revision and denied save preserve old generation',t=>{
 const f=fixture(t),s=f.build();
 assert.equal(s.save(catalog(provider()),[set('old-key')],null,permit).status,'ready');
 const old=s.snapshot()!,size=f.keys.size;
 assert.equal(s.save(catalog(provider()),[set('new-key')],null,permit).status,'conflict');
 assert.equal(s.save(catalog(provider()),[set('new-key')],old.revision,()=>false).status,'denied');
 assert.equal(f.keys.size,size);assert.equal(key(s.snapshot()!),'old-key');
});
test('CFG03-03 failed key or receipt write cannot replace old generation',t=>{
 const f=fixture(t),s=f.build();
 assert.equal(s.save(catalog(provider()),[set('old-key')],null,permit).status,'ready');
 const old=s.snapshot()!;
 for(const fault of ['key','receipt'] as const){
  f.fault(fault);
  assert.equal(s.save(catalog(provider()),[set('new-key')],old.revision,permit).status,'unavailable');
  assert.equal(s.snapshot()!.revision,old.revision);assert.equal(key(s.snapshot()!),'old-key');
 }
 f.fault('after-receipt');
 assert.equal(s.save(catalog(provider()),[set('confirmed-key')],old.revision,permit).status,'ready');
 assert.equal(key(f.build().snapshot()!),'confirmed-key');
});
test('CFG03-04 keep only same destination; change and revert cannot silently recover old key',t=>{
 const f=fixture(t),s=f.build();
 s.save(catalog(provider()),[set('old-key')],null,permit);
 let old=s.snapshot()!;
 assert.equal(s.save(catalog({...provider(),name:'Renamed'}),[],old.revision,permit).status,'ready');
 old=s.snapshot()!;assert.equal(key(old),'old-key');
 assert.equal(s.save(catalog(provider('p','https://other.test/v1')),[],old.revision,permit).status,'ready');
 old=s.snapshot()!;assert.equal(key(old),null);
 assert.equal(s.save(catalog(provider()),[],old.revision,permit).status,'ready');
 assert.equal(key(s.snapshot()!),null);
});
test('CFG03-05 modified file fails closed rather than treating catalog as empty',t=>{
 const f=fixture(t),s=f.build();
 s.save(catalog(provider()),[set('old-key')],null,permit);
 const old=s.snapshot()!;
 const file=readdirSync(f.root).find(n=>n.startsWith('ai-approved-provider-'))!;
 writeFileSync(join(f.root,file),'{}');
 assert.deepEqual(s.inspect(),{state:'unavailable'});
 assert.throws(()=>s.snapshot());
 assert.equal(s.save(catalog(provider()),[],old.revision,permit).status,'unavailable');
});
test('CFG03-06 migrate only verified V1 with independent keys and stable model identity',t=>{
 const f=fixture(t),s=f.build();
 const profiles=['a','b'].map(id=>({id,label:id,model:'wire-'+id,endpoint:'https://example.test/v1/chat/completions'}));
 assert.equal(s.migrateLegacy(permit).status,'unavailable');
 createApprovedCatalogStore(f.root,f.vault).save(profiles);
 const oldTargets=profiles.map(p=>createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',p.id,p.endpoint])).digest('hex'));
 oldTargets.forEach((k,i)=>f.vault.write(k,'old-'+i));
 assert.equal(s.migrateLegacy(()=>false).status,'denied');
 assert.equal(s.migrateLegacy(permit).status,'ready');
 const next=f.build().snapshot()!;
 assert.deepEqual(next.catalog.providers.map(p=>p.models[0].id),['a','b']);
 assert.equal(key(next,0),'old-0');assert.equal(key(next,1),'old-1');
 oldTargets.forEach((k,i)=>assert.equal(f.vault.read(k),'old-'+i));
 assert.equal(s.migrateLegacy(permit).status,'conflict');
});
test('CFG03-07 explicit clear retains old snapshot but removes credential from next generation',t=>{
 const f=fixture(t),s=f.build();
 s.save(catalog(provider()),[set('old-key')],null,permit);
 const old=s.snapshot()!;
 assert.equal(s.save(catalog(provider()),[{providerId:'p',operation:'clear'}],old.revision,permit).status,'ready');
 assert.equal(key(s.snapshot()!),null);
 assert.equal(key(old),'old-key');
});


test('ML02A-S01 approved parameter-only generations survive reopen, retain old key and reject stale/denied changes',t=>{
 const f=fixture(t),s=f.build();
 assert.equal(s.save(catalog(provider()),[set('old-key')],null,permit).status,'ready');
 const old=s.snapshot()!,p=old.catalog.providers[0],target=providerCredentialTarget(old.storeScope,p);
 const next={version:2,providers:[{...p,parameterDefaults:{maxInputChars:32768,maxOutputTokens:8192},models:p.models.map((m,i)=>i?m:{...m,parameters:{maxOutputTokens:null,temperature:0}})}]};
 assert.equal(s.save(next,[],old.revision,()=>false).status,'denied');assert.equal(s.snapshot()!.revision,old.revision);
 assert.equal(s.save(next,[],old.revision,permit).status,'ready');const loaded=f.build().snapshot()!;
 assert.notEqual(loaded.revision,old.revision);assert.deepEqual(loaded.catalog,next);assert.equal(key(loaded),'old-key');assert.equal(key(old),'old-key');
 assert.equal(providerCredentialTarget(loaded.storeScope,loaded.catalog.providers[0]),target);
 assert.equal(s.save(old.catalog,[],old.revision,permit).status,'conflict');
 assert.equal(s.save(old.catalog,[],loaded.revision,permit).status,'ready');assert.deepEqual(f.build().snapshot()!.catalog,old.catalog);assert.equal(key(f.build().snapshot()!),'old-key');
});
test('ML02A-S02 receipt failure and invalid parameters never replace the approved generation',t=>{
 const f=fixture(t),s=f.build();s.save(catalog(provider()),[set('old-key')],null,permit);const old=s.snapshot()!;
 const next={version:2,providers:[{...old.catalog.providers[0],parameterDefaults:{maxOutputTokens:4096}}]};
 f.fault('receipt');assert.equal(s.save(next,[],old.revision,permit).status,'unavailable');assert.equal(s.snapshot()!.revision,old.revision);
 f.fault('none');assert.equal(s.save({version:2,providers:[{...old.catalog.providers[0],parameterDefaults:{maxOutputTokens:-1}}]},[],old.revision,permit).status,'invalid');
 assert.equal(s.snapshot()!.revision,old.revision);assert.equal(key(s.snapshot()!),'old-key');
});
