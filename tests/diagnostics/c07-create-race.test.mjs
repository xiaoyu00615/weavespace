// C07 deterministic Provider contract. Separate process; real owned NTFS fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realpathSync, lstatSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalProvider } from '../../packages/storage/index.ts';
const native=realpathSync.native;
async function fixture(fn){
 const base=mkdtempSync(join(native(tmpdir()),'ws-c07-contract-'));
 const root=join(base,'root'),outside=join(base,'outside');
 mkdirSync(root);mkdirSync(outside);
 const provider=createLocalProvider({rootDir:root,providerId:'local:c07'});
 try {await fn({root:native(root),outside:native(outside),provider});}
 finally {realpathSync.native=native;rmSync(base,{recursive:true,force:true});}
}
async function interleave(path,at,inject,operation){
 let missing=0,insertions=0;
 realpathSync.native=function(value,...args){
  try{return native(value,...args);}
  catch(error){
   if(value===path&&error.code==='ENOENT'&&++missing===at){
    inject();insertions++;
    console.log(JSON.stringify({event:'actual-ENOENT-before-injection',at,existsAfter:!!lstatSync(path)}));
   }
   throw error;
  }
 };
 let result;
 try{result=await operation();}
 finally{realpathSync.native=native;}
 assert.equal(insertions,1,'must actually inject at requested native ENOENT');
 return result;
}
for(const at of [1,2]){
 test('C07-R'+at+' ordinary file appears at native ENOENT '+at,async()=>{
  await fixture(async({root,provider})=>{
   const path=join(root,'race.md'),bytes=Buffer.from('external-owner-sentinel');
   const result=await interleave(path,at,()=>writeFileSync(path,bytes,{flag:'wx'}),()=>provider.createEntry('','race.md','file'));
   assert.deepEqual(readFileSync(path),bytes,'no overwrite even on RED');
   assert.deepEqual(readdirSync(root),['race.md']);
   assert.deepEqual(result,{status:'REJECTED',errorCode:'ERR_ENTRY_EXISTS'});
  });
 });
}
test('C07-R3 ordinary directory appears at target check',async()=>{
 await fixture(async({root,provider})=>{
  const path=join(root,'race-dir');
  const result=await interleave(path,1,()=>mkdirSync(path),()=>provider.createEntry('','race-dir','directory'));
  assert.equal(lstatSync(path).isDirectory(),true);
  assert.deepEqual(readdirSync(path),[]);
  assert.deepEqual(result,{status:'REJECTED',errorCode:'ERR_ENTRY_EXISTS'});
 });
});
test('C07-R4 actual outside junction appearing at target remains rejected',async()=>{
 await fixture(async({root,outside,provider})=>{
  const path=join(root,'race-dir');
  writeFileSync(join(outside,'sentinel.txt'),'outside');
  const result=await interleave(path,1,()=>symlinkSync(outside,path,'junction'),()=>provider.createEntry('','race-dir','directory'));
  assert.deepEqual(result,{status:'REJECTED',errorCode:'ERR_PATH_OUTSIDE_ROOT'});
  assert.equal(native(path),outside);
  assert.deepEqual(readdirSync(outside),['sentinel.txt']);
  assert.equal(readFileSync(join(outside,'sentinel.txt'),'utf8'),'outside');
 });
});
test('C07-R5 dangling junction appearing at target remains rejected',async()=>{
 await fixture(async({root,outside,provider})=>{
  const path=join(root,'race-dir'),missing=join(outside,'missing');
  const result=await interleave(path,1,()=>symlinkSync(missing,path,'junction'),()=>provider.createEntry('','race-dir','directory'));
  assert.deepEqual(result,{status:'REJECTED',errorCode:'ERR_PATH_OUTSIDE_ROOT'});
  assert.throws(()=>native(path),{code:'ENOENT'});
  assert.deepEqual(readdirSync(outside),[]);
 });
});
test('C07-R6 existing ordinary file retains exclusive-create semantics',async()=>{
 await fixture(async({root,provider})=>{
  const path=join(root,'existing.md');
  writeFileSync(path,'original');
  assert.deepEqual(await provider.createEntry('','existing.md','file'),{status:'REJECTED',errorCode:'ERR_ENTRY_EXISTS'});
  assert.equal(readFileSync(path,'utf8'),'original');
 });
});
test('C07-R7 absent ordinary file retains creation semantics',async()=>{
 await fixture(async({root,provider})=>{
  assert.deepEqual(await provider.createEntry('','new.md','file'),{status:'CREATED',kind:'file',relativePath:'new.md'});
  assert.equal(lstatSync(join(root,'new.md')).size,0);
 });
});
test('C07-R8 unverified non-ENOENT native resolution fails closed',async()=>{
 await fixture(async({root,provider})=>{
  const path=join(root,'blocked.md');let seen=0;
  realpathSync.native=function(value,...args){
   if(value===path){seen++;throw Object.assign(new Error('test-only EACCES'),{code:'EACCES'});}
   return native(value,...args);
  };
  let result;try{result=await provider.createEntry('','blocked.md','file');}finally{realpathSync.native=native;}
  assert.ok(seen>0);
  assert.deepEqual(result,{status:'REJECTED',errorCode:'ERR_PATH_OUTSIDE_ROOT'});
  assert.deepEqual(readdirSync(root),[]);
 });
});
