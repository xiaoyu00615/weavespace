// H02 boundary probe. Outer owner now binds at native process creation; the
// inner owner->worker boundary still records its legacy numeric-PID assignment
// until the next increment. Real owner and Job; no simulated PID reuse.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWindowsOwnerAdapter} from '../../../../plugins/terminal/host/windows-owner.ts';

const require=createRequire(import.meta.url);
const nativeEntry=require.resolve('@seydx/win-job');
const workerEntry=fileURLToPath(new URL('../native-owner-fixture.cjs',import.meta.url));
const ownerSource=fileURLToPath(new URL('../../../../plugins/terminal/host/windows-owner.ts',import.meta.url));
async function observeLegacy(){
 assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
 const root=await mkdtemp(join(tmpdir(),'ws-handle-red-'));
 const controller=new AbortController();
 let owned;
 try{
  const entry=join(root,'inner.cjs'),log=join(root,'inner.jsonl');
  const q=JSON.stringify;
  await writeFile(entry,'const fs=require("node:fs");const {Job:Native,supported}=require('+q(nativeEntry)+');'+
    'const record=v=>fs.appendFileSync('+q(log)+',JSON.stringify(v)+"\\n");'+
    'class Job{constructor(o){this.j=new Native(o)}'+
    'assign(v){this.j.assign(v);record({kind:"assign",argumentType:typeof v})}'+
    'pids(){return this.j.pids()}terminate(c){this.j.terminate(c)}'+
    'close(){const empty=this.j.pids().length===0;this.j.close();record({kind:"close",empty})}}'+
    'module.exports={Job,supported};');
  const acquire=createWindowsOwnerAdapter({
   workerEntry,workerArgs:['ready'],jobModuleEntry:entry,startupMs:10000,cleanupMs:8000
  });
  owned=await acquire(Object.freeze({sessionId:'handle-baseline',generation:1}),
   Object.freeze({signal:controller.signal,notify:()=>false}));
  assert.equal(owned.status,'owned','real owner must reach ready');
  assert.deepEqual(await owned.owner.release(),{status:'released'},'close must actually settle');
  const rows=(await readFile(log,'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  const assigns=rows.filter(r=>r.kind==='assign');
  assert.equal(assigns.length,1);
  assert.deepEqual(rows.filter(r=>r.kind==='close'),[{kind:'close',empty:true}]);
  const source=await readFile(ownerSource,'utf8');
  const outerLegacyPatterns=['attachWindowsLifetimeGuard','job.assign(','fork(','win-job','windows-lifetime-guard']
    .filter(p=>source.includes(p));
  const result={innerArgumentType:assigns[0].argumentType,innerCloseEmpty:true,outerLegacyPatterns};
  console.log(JSON.stringify({case:'H02-boundary',...result}));
  return result;
 }finally{
  controller.abort();
  try{if(owned?.status==='owned')await owned.owner.release();}
  finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
 }
}
test('HANDLE-P01 real nested owner reaches ready and proves inner Job empty',async()=>{
 const result=await observeLegacy();
 assert.equal(result.innerCloseEmpty,true);
});
test('HANDLE-H02a outer acquisition must not reopen a numeric PID',async()=>{
 const result=await observeLegacy();
 assert.deepEqual(result.outerLegacyPatterns,[],'outer owner source still contains legacy PID assignment path');
});
test('HANDLE-H02b inner acquisition must not reopen a numeric PID',async()=>{
 const result=await observeLegacy();
 assert.notEqual(result.innerArgumentType,'number','H02b inner native binding receives numeric PID rather than original process identity');
});
