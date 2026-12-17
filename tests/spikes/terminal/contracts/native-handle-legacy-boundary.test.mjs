// H02 baseline-only probe. Real legacy owner and Job; record the binding
// boundary, not process IDs, handles or user content. No simulated PID reuse.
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
async function observeLegacy(){
 assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
 const root=await mkdtemp(join(tmpdir(),'ws-handle-red-'));
 const controller=new AbortController();
 let owned;
 try{
  const entries={};
  for(const role of ['outer','inner']){
   const entry=join(root,role+'.cjs'),log=join(root,role+'.jsonl');
   entries[role]={entry,log};
   // The existing trusted fixture injection delegates every actual native call.
   const q=JSON.stringify;
   await writeFile(entry,'const fs=require("node:fs");const {Job:Native,supported}=require('+q(nativeEntry)+');'+
    'const record=v=>fs.appendFileSync('+q(log)+',JSON.stringify(v)+"\\n");'+
    'class Job{constructor(o){this.j=new Native(o)}'+
    'assign(v){this.j.assign(v);record({kind:"assign",argumentType:typeof v})}'+
    'pids(){return this.j.pids()}terminate(c){this.j.terminate(c)}'+
    'close(){const empty=this.j.pids().length===0;this.j.close();record({kind:"close",empty})}}'+
    'module.exports={Job,supported};');
  }
  const acquire=createWindowsOwnerAdapter({
   workerEntry,workerArgs:['ready'],jobModuleEntry:entries.inner.entry,startupMs:10000,cleanupMs:8000
  },{jobModuleEntry:entries.outer.entry,deadlineMs:5000});
  owned=await acquire(Object.freeze({sessionId:'handle-baseline',generation:1}),
   Object.freeze({signal:controller.signal,notify:()=>false}));
  assert.equal(owned.status,'owned','legacy positive control must reach ready');
  assert.deepEqual(await owned.owner.release(),{status:'released'},'legacy close must actually settle');
  const result={};
  for(const role of ['outer','inner']){
   const rows=(await readFile(entries[role].log,'utf8')).trim().split(/\r?\n/).map(JSON.parse);
   assert.equal(rows.filter(r=>r.kind==='assign').length,1);
   assert.deepEqual(rows.filter(r=>r.kind==='close'),[{kind:'close',empty:true}]);
   result[role]=rows.find(r=>r.kind==='assign').argumentType;
  }
  console.log(JSON.stringify({case:'H02-legacy-boundary',outer:result.outer,inner:result.inner,release:'released',bothJobsEmpty:true}));
  return result;
 }finally{
  controller.abort();
  try{if(owned?.status==='owned')await owned.owner.release();}
  finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
 }
}
test('HANDLE-P01 real legacy nested owner reaches ready and proves both Jobs empty',async()=>{
 const result=await observeLegacy();
 assert.deepEqual(Object.keys(result).sort(),['inner','outer']);
});
test('HANDLE-H02a outer acquisition must not reopen a numeric PID',async()=>{
 const result=await observeLegacy();
 assert.notEqual(result.outer,'number','H02a outer native binding receives numeric PID rather than original process identity');
});
test('HANDLE-H02b inner acquisition must not reopen a numeric PID',async()=>{
 const result=await observeLegacy();
 assert.notEqual(result.inner,'number','H02b inner native binding receives numeric PID rather than original process identity');
});
