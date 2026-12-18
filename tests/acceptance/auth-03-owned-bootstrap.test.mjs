import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,renameSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {createFileProjectStore} from '../../apps/server/src/store/file-store.ts';
const A={version:1,projects:[{projectId:'project-a',rootToken:'1:2:3'}],catalog:[]};
const B={...A,projects:[{projectId:'project-b',rootToken:'4:5:6'}]};
const unavailable={status:'unavailable'};

function fixture(run){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-owned-'));
 const dir=join(base,'store');mkdirSync(dir);
 const receipts=new Map();
 const vault={read:k=>receipts.get(k)??null,write:(k,v)=>{receipts.set(k,v);return true;},remove:k=>receipts.delete(k)};
 const bootstrap=createBootstrapStore(dir,vault);
 let owner;
 const lease=(enabled=true)=>(owner=createFileProjectStore({dir,enableOwnedReadAuthority:enabled}));
 const reader=path=>createBootstrapStore(path,vault).load();
 try{return run({base,dir,bootstrap,receipts,lease,reader});}
 finally{try{owner?.close();}finally{rmSync(base,{recursive:true,force:true});}}
}

test('AUTH03-S01 held Store reads the confirmed on-disk receipt, not the previous startup snapshot',()=>fixture(f=>{
 f.bootstrap.save(A);
 const startup=JSON.parse(f.bootstrap.load());
 f.bootstrap.save(B);
 const owner=f.lease();
 const snapshot=owner.readWithOwnedStore(f.reader);
 assert.equal(snapshot.status,'ready');
 assert.deepEqual(startup,A);
 assert.deepEqual(JSON.parse(snapshot.value),B);
 assert.throws(()=>f.bootstrap.save(A),/Close Host/);
}));

test('AUTH03-S02 a missing receipt is not an empty authorization list',()=>fixture(f=>{
 const owner=f.lease();
 assert.deepEqual(owner.readWithOwnedStore(f.reader),unavailable);
}));

test('AUTH03-S03 corrupt receipt returns unavailable; no replacement is written',()=>fixture(f=>{
 f.bootstrap.save(A);const owner=f.lease();
 const [key]=f.receipts.keys();f.receipts.set(key,'invalid-fixture-receipt');
 const before=readdirSync(f.dir).sort();
 assert.deepEqual(owner.readWithOwnedStore(f.reader),unavailable);
 assert.deepEqual(readdirSync(f.dir).sort(),before);
 assert.equal(f.receipts.get(key),'invalid-fixture-receipt');
}));

test('AUTH03-S04 closed owner does not call the reader',()=>fixture(f=>{
 f.bootstrap.save(A);const owner=f.lease();
 owner.close();let called=false;
 assert.deepEqual(owner.readWithOwnedStore(()=>{called=true;return f.reader(f.dir);}),unavailable);
 assert.equal(called,false);
}));

test('AUTH03-S05 losing the original workspace lock during read discards the result',()=>fixture(f=>{
 f.bootstrap.save(A);const owner=f.lease();
 assert.deepEqual(owner.readWithOwnedStore(dir=>{
  const value=f.reader(dir);
  renameSync(join(dir,'workspace.lock'),join(f.base,'old-lock'));
  return value;
 }),unavailable);
}));

test('AUTH03-S06 opt-out owner exposes no read authority and does not call reader',()=>fixture(f=>{
 f.bootstrap.save(A);const owner=f.lease(false);
 assert.equal(owner.readWithOwnedStore,undefined);
}));

test('AUTH03-S07 original owner recognizes a replacement Store directory as unavailable',()=>fixture(f=>{
 f.bootstrap.save(A);const owner=f.lease();
 renameSync(f.dir,join(f.base,'old-store'));
 mkdirSync(f.dir);
 let called=false;
 assert.deepEqual(owner.readWithOwnedStore(()=>{called=true;return f.reader(f.dir);}),unavailable);
 assert.equal(called,false);
}));
