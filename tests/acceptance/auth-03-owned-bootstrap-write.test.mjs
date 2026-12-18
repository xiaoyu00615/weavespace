import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdtempSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {createFileProjectStore} from '../../apps/server/src/store/file-store.ts';

const adapterPath=new URL('../../apps/server/src/ai-owned-bootstrap-persistence.ts',import.meta.url);
const adapter=existsSync(fileURLToPath(adapterPath))?
 (await import(adapterPath.href)).createOwnedAiBootstrapPersistence:undefined;
const A={projectId:'project-a',rootToken:'1:2:3'},B={projectId:'project-b',rootToken:'4:5:6'};
const config={version:1,projects:[A],catalog:[]};
const admit=()=>true;
function fixture(run,{seed=true,optIn=true}={}){
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-write-')),receipts=new Map();
 let owner,writes=0,onWrite;
 const vault={read:k=>receipts.get(k)??null,write:(k,v)=>{
  writes++;
  const hook=onWrite;onWrite=undefined;
  if(hook)return hook(k,v);
  receipts.set(k,v);return true;
 }};
 const bootstrap=createBootstrapStore(dir,vault);
 try{
  if(seed)bootstrap.save(config);
  owner=createFileProjectStore({dir,enableOwnedReadAuthority:optIn});
  return run({vault,owner,bootstrap,receipts,dir,writes:()=>writes,onWrite:fn=>{onWrite=fn;},
   bind:()=>adapter(owner.readWithOwnedStore,vault)});
 }finally{try{owner?.close();}finally{rmSync(dir,{recursive:true,force:true});}}
}

test('AUTH03-W01 owner writes and verifies a receipt; legacy reader sees the result after reopen',()=>fixture(f=>{
 const held=f.bind(),before=held.read();
 assert.equal(before.status,'ready');assert.deepEqual(before.config,config);
 assert.equal(held.commit({revision:before.revision,next:[A,B]},admit),'verified');
 assert.notEqual(held.read().revision,before.revision);
 f.owner.close();
 assert.deepEqual(JSON.parse(f.bootstrap.load()),{...config,projects:[A,B]});
 assert.equal(f.writes(),2);
}));

test('AUTH03-W02 old revision cannot overwrite the first committed result',()=>fixture(f=>{
 const held=f.bind(),old=held.read().revision;
 assert.equal(held.commit({revision:old,next:[B]},admit),'verified');
 assert.equal(held.commit({revision:old,next:[A]},admit),'not-committed');
 assert.deepEqual(held.read().config.projects,[B]);assert.equal(f.writes(),2);
}));

test('AUTH03-W03 lock lost at commit admission leaves the prior receipt unchanged',()=>fixture(f=>{
 const held=f.bind(),old=held.read().revision;
 assert.equal(held.commit({revision:old,next:[B]},()=>{
  const lock=join(f.dir,'workspace.lock');
  if(existsSync(lock))renameSync(lock,join(f.dir,'old-lock'));
  return true;
 }),'not-committed');
 assert.equal(f.writes(),1);assert.deepEqual(JSON.parse(f.bootstrap.load()),config);
}));

test('AUTH03-W04 receipt write with uncertain outcome returns unknown and never retries',()=>fixture(f=>{
 const held=f.bind(),old=held.read().revision;
 f.onWrite((key,value)=>{f.receipts.set(key,value);return false;});
 assert.equal(held.commit({revision:old,next:[B]},admit),'unknown');
 assert.equal(f.writes(),2);
 assert.deepEqual(JSON.parse(f.bootstrap.load()).projects,[B],'a failed acknowledgement need not mean nothing committed');
}));

test('AUTH03-W05 acknowledgement without the new receipt must not return verified',()=>fixture(f=>{
 const held=f.bind(),old=held.read().revision;
 f.onWrite(()=>true);
 assert.equal(held.commit({revision:old,next:[B]},admit),'unknown');
 assert.equal(f.writes(),2);
 assert.deepEqual(JSON.parse(f.bootstrap.load()),config);
}));

test('AUTH03-W06 uninitialized or non-opt-in Store has no owner-side write path',()=>{
 for(const options of [{seed:false},{optIn:false}])fixture(f=>{
  const held=f.bind(),baseline=f.writes();
  assert.deepEqual(held.read(),{status:'unavailable'});
  assert.equal(held.commit({revision:'a'.repeat(64),next:[B]},admit),'not-committed');
  assert.equal(f.writes(),baseline);
 },options);
});

test('AUTH03-W07 false commit admission leaves the prior receipt unchanged',()=>fixture(f=>{
 const held=f.bind(),old=held.read().revision;
 assert.equal(held.commit({revision:old,next:[B]},()=>false),'not-committed');
 assert.equal(f.writes(),1);assert.deepEqual(JSON.parse(f.bootstrap.load()),config);
}));
