import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {loadBootstrapVault} from '../../tools/dev/v01-ai-bootstrap.mjs';
const repo=fileURLToPath(new URL('../../',import.meta.url));
const baseline='53d9f49897172e1fc88f42ead444ea9df3b2d955';
test('ML06-W01 actual old reader rejects advanced receipt then recovers reset catalog and unchanged native credential',()=>{
 assert.equal(process.platform,'win32');
 assert.equal(execFileSync('git',['rev-parse',baseline],{cwd:repo,encoding:'utf8'}).trim(),baseline);
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-ml06-'));
 const checkout=join(root,'old'),storeRoot=mkdtempSync(join(root,'store-'));
 const native=loadBootstrapVault(repo),owned=new Set();
 const vault={read:k=>native.read(k),write(k,v){if(!owned.has(k)){assert.equal(native.read(k),null);owned.add(k);}return native.write(k,v);},remove:k=>native.remove(k)};
 const key='fixture-'+randomUUID(),hash=v=>createHash('sha256').update(v).digest('hex');
 let added=false;
 try{
  execFileSync('git',['worktree','add','--detach','--quiet',checkout,baseline],{cwd:repo,timeout:120000});added=true;
  const original={version:2,providers:[{id:randomUUID(),name:'Fixture',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[{id:randomUUID(),modelId:'wire',displayName:'M',enabled:true,supportsImages:false}]}]};
  const p=original.providers[0],store=createApprovedProviderStore(storeRoot,vault);
  assert.equal(store.save(original,[{providerId:p.id,operation:'set',secret:key}],null,()=>true).status,'ready');
  const before=store.snapshot(),advanced={version:2,providers:[{...p,parameterDefaults:{maxOutputTokens:8192},models:[{...p.models[0],parameters:{maxOutputTokens:null,temperature:0}}]}]};
  assert.equal(store.save(advanced,[],before.revision,()=>true).status,'ready');
  const live=store.snapshot();assert.deepEqual(live.catalog,advanced);
  const oldStore=pathToFileURL(join(checkout,'apps/server/src/ai-approved-provider-store.ts')).href,oldTarget=pathToFileURL(join(checkout,'packages/ai/provider-model-config.ts')).href,bootstrap=pathToFileURL(join(repo,'tools/dev/v01-ai-bootstrap.mjs')).href;
  const source="import {createApprovedProviderStore} from "+JSON.stringify(oldStore)+";import {providerCredentialTarget} from "+JSON.stringify(oldTarget)+";import {loadBootstrapVault} from "+JSON.stringify(bootstrap)+";import {createHash} from 'node:crypto';const [root,repo,mode,catalogHash,keyHash]=process.argv.slice(1);const s=createApprovedProviderStore(root,loadBootstrapVault(repo));if(mode==='blocked'){if(s.inspect().state!=='unavailable')process.exit(2);console.log('blocked');}else{const v=s.snapshot();const p=v.catalog.providers[0];const key=v.vault.read(providerCredentialTarget(v.storeScope,p));const h=x=>createHash('sha256').update(x).digest('hex');if(!key||h(JSON.stringify(v.catalog))!==catalogHash||h(key)!==keyHash)process.exit(3);console.log('verified old readback');}";
  const old=mode=>execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',source,storeRoot,repo,mode,hash(JSON.stringify(before.catalog)),hash(key)],{cwd:repo,encoding:'utf8',timeout:30000}).trim();
  assert.equal(old('blocked'),'blocked');
  assert.equal(store.save({version:2,providers:[{...p,parameterDefaults:{},models:[{...p.models[0],parameters:{}}]}]},[],live.revision,()=>true).status,'ready');
  assert.deepEqual(store.snapshot().catalog,before.catalog);
  assert.equal(old('verify'),'verified old readback');
 }finally{
  for(const k of owned)assert.equal(native.remove(k),true,'owned native cleanup');
  if(added)execFileSync('git',['worktree','remove','--force',checkout],{cwd:repo,timeout:120000});
  rmSync(root,{recursive:true,force:true});
 }
});
