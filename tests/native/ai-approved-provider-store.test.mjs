import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {providerCredentialTarget} from '../../packages/ai/provider-model-config.ts';
import {loadBootstrapVault} from '../../tools/dev/v01-ai-bootstrap.mjs';
const repo=fileURLToPath(new URL('../../',import.meta.url));
test('CFG03-W01 real Windows vault, V1 migration and V2 fresh process recovery',()=>{
 assert.equal(process.platform,'win32','Windows native gate must not silently skip');
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-ai-provider-native-'));
 const native=loadBootstrapVault(repo),owned=new Set();
 const vault={read:k=>native.read(k),write(k,v){if(!owned.has(k)){assert.equal(native.read(k),null);owned.add(k);}return native.write(k,v);},remove:k=>native.remove(k)};
 const id=randomUUID(),legacy={id,label:'Fixture provider',model:'fixture-model',endpoint:'https://example.test/v1/chat/completions'};
 const legacyTarget=createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',id,legacy.endpoint])).digest('hex');
 const fixtureKey='fixture-'+randomUUID();
 try{
  createApprovedCatalogStore(root,vault).save([legacy]);
  assert.equal(vault.write(legacyTarget,fixtureKey),true);
  const store=createApprovedProviderStore(root,vault);
  assert.equal(store.migrateLegacy(()=>true).status,'ready');
  const snap=store.snapshot();
  assert.equal(snap.catalog.providers[0].models[0].id,id);
  assert.equal(snap.vault.read(providerCredentialTarget(snap.storeScope,snap.catalog.providers[0])),fixtureKey);
  assert.equal(native.read(legacyTarget),fixtureKey);
  for(const name of readdirSync(root))assert.ok(!readFileSync(join(root,name),'utf8').includes(fixtureKey));
  // A fresh process uses the actual native vault and same store; no key is logged or passed on argv.
  const source="import {loadBootstrapVault} from './tools/dev/v01-ai-bootstrap.mjs';import {createApprovedProviderStore} from './apps/server/src/ai-approved-provider-store.ts';import {providerCredentialTarget} from './packages/ai/provider-model-config.ts';import {createHash} from 'node:crypto';const s=createApprovedProviderStore(process.argv[1],loadBootstrapVault(process.cwd())).snapshot();const p=s.catalog.providers[0];const k=s.vault.read(providerCredentialTarget(s.storeScope,p));if(p.models[0].id!==process.argv[2]||!k||createHash('sha256').update(k).digest('hex')!==process.argv[3])process.exit(1);console.log('verified');";
  assert.match(execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',source,root,id,createHash('sha256').update(fixtureKey).digest('hex')],{cwd:repo,encoding:'utf8',timeout:15000}),/^verified\s*$/);
  const next={version:2,providers:[{...snap.catalog.providers[0],parameterDefaults:{maxOutputTokens:8192},models:[...snap.catalog.providers[0].models,{id:randomUUID(),modelId:'other-model',displayName:'Other',enabled:true,parameters:{maxOutputTokens:null,temperature:0}}]}]};
  assert.equal(store.save(next,[],snap.revision,()=>true).status,'ready');
  const reopened=createApprovedProviderStore(root,loadBootstrapVault(repo)).snapshot();
  assert.equal(reopened.catalog.providers[0].models.length,2);
  assert.deepEqual(reopened.catalog.providers[0].parameterDefaults,{maxOutputTokens:8192});
  assert.deepEqual(reopened.catalog.providers[0].models[1].parameters,{maxOutputTokens:null,temperature:0});
  const verifyParams="import {loadBootstrapVault} from './tools/dev/v01-ai-bootstrap.mjs';import {createApprovedProviderStore} from './apps/server/src/ai-approved-provider-store.ts';const p=createApprovedProviderStore(process.argv[1],loadBootstrapVault(process.cwd())).snapshot().catalog.providers[0];if(p.parameterDefaults?.maxOutputTokens!==8192||p.models[1].parameters?.maxOutputTokens!==null||p.models[1].parameters?.temperature!==0)process.exit(1);console.log('verified parameters');";
  assert.match(execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',verifyParams,root],{cwd:repo,encoding:'utf8',timeout:15000}),/^verified parameters\\s*$/);
  assert.equal(reopened.vault.read(providerCredentialTarget(reopened.storeScope,reopened.catalog.providers[0])),fixtureKey);
 }finally{
  for(const k of owned)assert.equal(native.remove(k),true,'owned native fixture cleanup failed');
  rmSync(root,{recursive:true,force:true});
 }
});
