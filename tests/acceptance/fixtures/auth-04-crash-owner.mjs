/** Disposable-process fixture, never a production launcher or credential backend. */
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {closeSync,fsyncSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createFileProjectStore} from '../../../apps/server/src/store/file-store.ts';
import {createOwnedAiBootstrapPersistence} from '../../../apps/server/src/ai-owned-bootstrap-persistence.ts';

export const A={projectId:'project-a',rootToken:'1:2:3'};
export const B={projectId:'project-b',rootToken:'4:5:6'};
export const config={version:1,projects:[A,B],catalog:[]};

export function fixtureVault(root,hooks={}){
 const file=join(root,'fixture-receipts.json');
 const readAll=()=>{
  try{return JSON.parse(readFileSync(file,'utf8'));}
  catch(error){if(error?.code==='ENOENT')return {};throw error;}
 };
 return {
  file,
  read:key=>readAll()[key]??null,
  write(key,value){
   hooks.before?.();
   const next={...readAll(),[key]:value},staging=join(root,'fixture-receipt-new');
   const fd=openSync(staging,'wx',0o600);
   try{writeFileSync(fd,JSON.stringify(next));fsyncSync(fd);}
   finally{closeSync(fd);}
   renameSync(staging,file);
   hooks.after?.();
   return true;
  },
 };
}

// Maps the codec's single logical receipt to an in-process test-only capability.
export function nativeFixtureVault(nonce,hooks={}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('native fixture requires Windows x64');
 if(!/^[0-9a-f]{64}$/.test(nonce??''))throw Error('invalid native fixture nonce');
 const target=createHash('sha256').update('weavespace-auth04-native-fixture:'+nonce).digest('hex');
 const native=createRequire(import.meta.url)('../../../packages/ai/native/windows/build/Release/ai_credential_vault.node');
 let logicalKey;
 const check=(key)=>{
  if(!/^[0-9a-f]{64}$/.test(key)||logicalKey&&key!==logicalKey)throw Error('unexpected logical receipt');
  logicalKey=key;
 };
 return {
  assertEmpty(){if(native.read(target)!==null)throw Error('native fixture target is already occupied');},
  read(key){check(key);return native.read(target);},
  write(key,value){check(key);hooks.before?.();const result=native.write(target,value);if(result)hooks.after?.();return result;},
  invalidate(){if(!native.write(target,'auth04-synthetic-invalid'))throw Error('native fixture invalidation failed');},
  remove(){if(!native.remove(target)||native.read(target)!==null)throw Error('native fixture cleanup failed');}
 };
}

if(process.argv[2]==='--run-disposable-child'){
 const [, , ,parent,point,nonce]=process.argv;
 if(!['before-receipt','after-receipt','after-verified'].includes(point))throw Error('invalid fixture phase');
 const pause=phase=>{
  if(phase!==point)return;
  const marker=join(parent,'child-phase-new');
  writeFileSync(marker,JSON.stringify({phase,pid:process.pid}),{flag:'wx'});
  renameSync(marker,join(parent,'child-phase'));
  // Parent terminates this one child without allowing close()/finally to run.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25000);
  throw Error('fixture parent did not terminate the child in time');
 };
 const owner=createFileProjectStore({dir:join(parent,'store'),enableOwnedReadAuthority:true});
 try{
  const hooks={before:()=>pause('before-receipt'),after:()=>pause('after-receipt')};
  const vault=nonce?nativeFixtureVault(nonce,hooks):fixtureVault(parent,hooks);
  const store=createOwnedAiBootstrapPersistence(owner.readWithOwnedStore,vault);
  const before=store.read();if(before.status!=='ready')throw Error('fixture startup unavailable');
  const result=store.commit({revision:before.revision,next:[B]},()=>true);
  if(result!=='verified')throw Error('fixture commit not verified: '+result);
  pause('after-verified');
 }finally{owner.close();}
}
