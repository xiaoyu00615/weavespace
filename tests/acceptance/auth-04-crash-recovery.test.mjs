import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {fixtureVault,nativeFixtureVault,config,B} from './fixtures/auth-04-crash-owner.mjs';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {createFileProjectStore} from '../../apps/server/src/store/file-store.ts';
import {createOwnedAiBootstrapPersistence} from '../../apps/server/src/ai-owned-bootstrap-persistence.ts';

const childFile=fileURLToPath(new URL('./fixtures/auth-04-crash-owner.mjs',import.meta.url));
const next={...config,projects:[B]};
const native=process.env.WEAVESPACE_AUTH04_NATIVE_RECEIPT==='1';
if(native&&(process.platform!=='win32'||process.arch!=='x64'))throw Error('AUTH04 native receipt requires Windows x64');
const label=native?'AUTH04-NATIVE-CI':'AUTH04-REC';
function fixture(){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth04-crash-'));
 const dir=join(root,'store');mkdirSync(dir);
 const nonce=native?randomBytes(32).toString('hex'):null;
 let vault,claimed=false;
 const dispose=()=>{
  try{if(claimed)vault.remove();}
  finally{rmSync(root,{recursive:true,force:true});}
 };
 try{
  vault=native?nativeFixtureVault(nonce):fixtureVault(root);
  if(native){vault.assertEmpty();claimed=true;}
  const legacy=createBootstrapStore(dir,vault);
  legacy.save(config);
  return {root,dir,vault,legacy,nonce,dispose};
 }catch(error){dispose();throw error;}
}

async function terminateAt(f,point){
 const marker=join(f.root,'child-phase'),lock=join(f.dir,'workspace.lock');
 const child=spawn(process.execPath,['--experimental-strip-types',childFile,'--run-disposable-child',f.root,point,...(f.nonce?[f.nonce]:[])],{
  stdio:['ignore','ignore','pipe'],
 });
 const closed=once(child,'exit');
 let stderr='';
 child.stderr.setEncoding('utf8').on('data',s=>{if(stderr.length<3000)stderr+=s;});
 try{
  const until=Date.now()+8000;
  while(!existsSync(marker)&&child.exitCode===null&&child.signalCode===null&&Date.now()<until)await sleep(20);
  assert.ok(existsSync(marker),'isolated child phase not reached: '+stderr);
  assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),{phase:point,pid:child.pid});
  const ownerBefore=JSON.parse(readFileSync(lock,'utf8'));
  assert.equal(ownerBefore.pid,child.pid);
  assert.throws(()=>createFileProjectStore({dir:f.dir}),{errorCode:'ERR_STORE_LOCKED'});
  assert.equal(child.kill('SIGKILL'),true);
  const [exit,signal]=await closed;
  assert.ok(signal==='SIGKILL'||(process.platform==='win32'&&exit!==null&&exit!==0));
  assert.deepEqual(JSON.parse(readFileSync(lock,'utf8')),ownerBefore,'worker did not release lock normally');
  return ownerBefore;
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  await closed;
 }
}
function reopen(f,dead){
 const owner=createFileProjectStore({dir:f.dir,enableOwnedReadAuthority:true});
 try{
  const lock=JSON.parse(readFileSync(join(f.dir,'workspace.lock'),'utf8'));
  if(dead)assert.notEqual(lock.token,dead.token,'new owner must use a new lock');
  return createOwnedAiBootstrapPersistence(owner.readWithOwnedStore,f.vault).read();
 }finally{owner.close();}
}

for(const [point,expected] of [
 ['before-receipt',config],
 ['after-receipt',next],
 ['after-verified',next],
]){
 test(label+' '+point+' restores the receipt-selected state',async()=>{
  const f=fixture();
  try{
   const bootstrapFiles=()=>readdirSync(f.dir).filter(n=>n.startsWith('ai-dev-bootstrap-')).length;
   const oldFiles=bootstrapFiles();
   const dead=await terminateAt(f,point);
   assert.equal(bootstrapFiles(),oldFiles+1,'one candidate config was staged on the actual filesystem');
   const state=reopen(f,dead);
   assert.equal(state.status,'ready');
   assert.deepEqual(state.config,expected);
   assert.deepEqual(JSON.parse(f.legacy.load()),expected,'legacy reader agrees with restarted owner');
  }finally{f.dispose();}
 });
}

test(label+' unreadable authoritative receipt does not fall back to another config',async()=>{
 const f=fixture();try{
  const dead=await terminateAt(f,'after-receipt');
  if(native)f.vault.invalidate();
  else writeFileSync(f.vault.file,'unreadable synthetic fixture');
  assert.deepEqual(reopen(f,dead),{status:'unavailable'});
  assert.throws(()=>f.legacy.load());
 }finally{f.dispose();}
});

test(label+' missing authoritative receipt never selects a staged file',async()=>{
 const f=fixture();try{
  const dead=await terminateAt(f,'before-receipt');
  if(native)f.vault.remove();
  else rmSync(f.vault.file);
  assert.deepEqual(reopen(f,dead),{status:'unavailable'});
  assert.throws(()=>f.legacy.load());
 }finally{f.dispose();}
});
