import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,lstatSync,renameSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createAiLineageConsumer} from '../../apps/server/src/ai-lineage-consumer.ts';
import {initializeLineageJournal,readLineageJournal} from '../../packages/storage/ai-lineage-journal.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
async function fixture(fn){
 const root=mkdtempSync(join(temp,'ws-ai-consumer-')),dir=join(root,'journal');
 const ref={projectId:'p-test',projectDataId:randomUUID(),sessionId:randomUUID(),lineageId:randomUUID(),rootToken:'1:2:123456789000'};
 const observe=async(_ref,path)=>{
  try{const s=lstatSync(join(root,path),{bigint:true});if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n)throw Error('unsafe file');
   return {path,identity:'wsid1:'+s.dev+':'+s.ino,birthtimeNs:String(s.birthtimeNs)};
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
 };
 const withJournal=async(r,op,work)=>{
  assert.deepEqual(r,ref);
  const parent=native.openDirectory(dir);
  try{return work({...r,parent,port:native,authorized:()=>true});}finally{native.close(parent);}
 };
 try{
  mkdirSync(dir);mkdirSync(join(root,'docs'));writeFileSync(join(root,'docs/a.md'),'old');
  const file=await observe(ref,'docs/a.md');
  const b={version:1,projectDataId:ref.projectDataId,lineageId:ref.lineageId,sessionId:ref.sessionId,rootToken:ref.rootToken,revision:0,state:'active',file};
  assert.equal((await withJournal(ref,'write',c=>initializeLineageJournal(c,b))).status,'ready');
  const deps={affected:async()=>[ref],withJournal,observe};
  await fn({root,ref,file,deps,service:createAiLineageConsumer(deps),read:()=>withJournal(ref,'read',readLineageJournal)});
 }finally{rmSync(root,{recursive:true,force:true});}
}
test('C01 real save replacement keeps session only with committed identity and fresh observation',async()=>fixture(async f=>{
 const e={projectId:f.ref.projectId,kind:'save',path:'docs/a.md'};
 assert.equal((await f.service.resolveContext(f.ref)).status,'ready');
 const result=await f.service.observer.run(e,async()=>{
  assert.equal((await f.service.resolveContext(f.ref)).status,'unavailable');
  assert.equal((await f.read()).status,'pending');
  writeFileSync(join(f.root,'replacement'),'new');unlinkSync(join(f.root,e.path));renameSync(join(f.root,'replacement'),join(f.root,e.path));
  return await f.deps.observe(f.ref,e.path);
 },r=>({status:'confirmed',committedIdentity:r.identity}));
 const resolved=await f.service.resolveContext(f.ref);
 assert.equal(resolved.status,'ready');assert.equal(resolved.binding.file.identity,result.identity);
 assert.equal(resolved.binding.sessionId,f.ref.sessionId);
 assert.equal((await createAiLineageConsumer(f.deps).resolveContext(f.ref)).status,'ready');
}));
test('C02 directory move maps descendants and preserves original session',async()=>fixture(async f=>{
 await f.service.observer.run({projectId:f.ref.projectId,kind:'move',path:'docs',targetPath:'renamed'},async()=>{
  assert.equal((await f.read()).status,'pending');renameSync(join(f.root,'docs'),join(f.root,'renamed'));return true;
 },()=>({status:'confirmed',targetPath:'renamed'}));
 const r=await f.service.resolveContext(f.ref);
 assert.equal(r.status,'ready');assert.equal(r.binding.file.path,'renamed/a.md');assert.equal(r.binding.file.identity,f.file.identity);
}));
test('C03 unknown result remains unresolved across consumer restart',async()=>fixture(async f=>{
 await f.service.observer.run({projectId:f.ref.projectId,kind:'save',path:'docs/a.md'},async()=>true,()=>({status:'unknown'}));
 assert.equal((await f.read()).binding.state,'unresolved');
 assert.equal((await createAiLineageConsumer(f.deps).resolveContext(f.ref)).status,'unavailable');
}));
test('C04 externally replaced file cannot recover its predecessor context',async()=>fixture(async f=>{
 writeFileSync(join(f.root,'replacement'),'new');unlinkSync(join(f.root,'docs/a.md'));renameSync(join(f.root,'replacement'),join(f.root,'docs/a.md'));
 assert.equal((await f.service.resolveContext(f.ref)).status,'unavailable');
}));
test('C05 confirmed removal detaches without deleting journal or session',async()=>fixture(async f=>{
 await f.service.observer.run({projectId:f.ref.projectId,kind:'detach',path:'docs/a.md',sourceIdentity:f.file.identity},async()=>{unlinkSync(join(f.root,'docs/a.md'));return true;},()=>({status:'confirmed'}));
 assert.equal((await f.read()).binding.state,'detached');assert.equal((await f.service.resolveContext(f.ref)).status,'unavailable');
}));
test('C06 denied journal intent preserves ordinary mutation but gates context',async()=>fixture(async f=>{
 const s=createAiLineageConsumer({...f.deps,withJournal:async(r,op,w)=>{if(op==='write')throw Error('denied');return f.deps.withJournal(r,op,w);}});
 assert.equal(await s.observer.run({projectId:f.ref.projectId,kind:'save',path:'docs/a.md'},async()=>true,()=>({status:'confirmed'})),true);
 assert.equal(s.observer.canUseContext(),false);assert.equal((await s.resolveContext(f.ref)).status,'unavailable');
}));
