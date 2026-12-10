// Supplemental negative controls; original C07 RED contract remains unchanged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realpathSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, symlinkSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalProvider } from '../../packages/storage/index.ts';
import { createRootBoundary, resolveInBoundary } from '../../packages/storage/path-safety.ts';
const native=realpathSync.native;
const outsideRoot={status:'REJECTED',errorCode:'ERR_PATH_OUTSIDE_ROOT'};
async function fixture(fn){
 const base=mkdtempSync(join(native(tmpdir()),'ws-c07-recheck-'));
 const root=join(base,'root'),outside=join(base,'outside');
 mkdirSync(root);mkdirSync(outside);
 const provider=createLocalProvider({rootDir:root,providerId:'local:c07'});
 try{await fn({root:native(root),outside:native(outside),provider});}
 finally{realpathSync.native=native;rmSync(base,{recursive:true,force:true});}
}
async function runProbe(path,afterAppear,action){
 let appeared=false,rechecks=0;
 realpathSync.native=function(value,...args){
  if(value!==path)return native(value,...args);
  if(appeared){rechecks++;afterAppear(rechecks);return native(value,...args);}
  try{return native(value,...args);}
  catch(e){assert.equal(e.code,'ENOENT');writeFileSync(path,'external',{flag:'wx'});appeared=true;throw e;}
 };
 try{const result=await action();assert.ok(appeared);return {result,rechecks};}
 finally{realpathSync.native=native;}
}
test('C07-S1 disappearing leaf must not become a new write path',async()=>{
 await fixture(async({root,provider})=>{
  const path=join(root,'race.md');
  const {result,rechecks}=await runProbe(path,n=>{if(n===1)unlinkSync(path)},()=>provider.createEntry('','race.md','file'));
  assert.ok(rechecks>=1,'create-only retry must be exercised');
  assert.deepEqual(result,outsideRoot);
  assert.deepEqual(readdirSync(root),[]);
 });
});
test('C07-S2 recheck EACCES remains rejected, existing bytes unchanged',async()=>{
 await fixture(async({root,provider})=>{
  const path=join(root,'race.md');
  const {result,rechecks}=await runProbe(path,()=>{throw Object.assign(new Error('injected recheck failure'),{code:'EACCES'})},()=>provider.createEntry('','race.md','file'));
  assert.ok(rechecks>=1);
  assert.deepEqual(result,outsideRoot);
  assert.equal(readFileSync(path,'utf8'),'external');
 });
});
test('C07-S3 ordinary leaf replaced by outside junction during recheck remains rejected',async()=>{
 await fixture(async({root,outside,provider})=>{
  const path=join(root,'race.md');
  writeFileSync(join(outside,'sentinel.txt'),'outside');
  const {result,rechecks}=await runProbe(path,n=>{if(n===1){unlinkSync(path);symlinkSync(outside,path,'junction')}},()=>provider.createEntry('','race.md','file'));
  assert.ok(rechecks>=1);
  assert.deepEqual(result,outsideRoot);
  assert.equal(native(path),outside);
  assert.deepEqual(readdirSync(outside),['sentinel.txt']);
  assert.equal(readFileSync(join(outside,'sentinel.txt'),'utf8'),'outside');
 });
});
test('C07-S4 non-create resolver retains original fail-closed behavior',async()=>{
 await fixture(async({root})=>{
  const path=join(root,'race.md'),boundary=createRootBoundary(root);
  const {result,rechecks}=await runProbe(path,()=>{},()=>resolveInBoundary(boundary,'race.md'));
  assert.equal(rechecks,0,'generic resolution must not run create recovery');
  assert.equal(result.ok,false);
  assert.equal(result.errorCode,'ERR_PATH_OUTSIDE_ROOT');
  assert.equal(readFileSync(path,'utf8'),'external');
 });
});
