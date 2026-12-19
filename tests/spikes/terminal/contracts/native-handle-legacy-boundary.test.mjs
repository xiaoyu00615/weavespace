// H02 boundary probe. Both production boundaries (Host->owner and owner->worker)
// use creation-time native Job binding and the private channel; the legacy
// fork + numeric-PID assign paths must be gone from production sources. Real
// owner and real Jobs; no simulated PID reuse.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWindowsOwnerAdapter} from '../../../../plugins/terminal/host/windows-owner.ts';

const workerEntry=fileURLToPath(new URL('../native-channel-worker-fixture.mjs',import.meta.url));
const outerSource=fileURLToPath(new URL('../../../../plugins/terminal/host/windows-owner.ts',import.meta.url));
const innerSource=fileURLToPath(new URL('../../../../plugins/terminal/host/windows-owner-process.ts',import.meta.url));
const ptyWorkerSource=fileURLToPath(new URL('../../../../plugins/terminal/host/windows-pty-worker.ts',import.meta.url));
async function observe(){
 assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
 const root=await mkdtemp(join(tmpdir(),'ws-handle-green-'));
 const controller=new AbortController();
 let owned;
 try{
  const acquire=createWindowsOwnerAdapter({
   workerEntry,workerArgs:['ready'],startupMs:10000,cleanupMs:8000
  });
  owned=await acquire(Object.freeze({sessionId:'handle-baseline',generation:1}),
   Object.freeze({signal:controller.signal,notify:()=>false}));
  assert.equal(owned.status,'owned','real owner must reach ready');
  const released=await owned.owner.release();
  assert.deepEqual(released,{status:'released'},'inner Job emptiness and owner exit must be proven');
  const outer=await readFile(outerSource,'utf8');
  const inner=await readFile(innerSource,'utf8');
  const ptyWorker=await readFile(ptyWorkerSource,'utf8');
  const outerLegacyPatterns=['attachWindowsLifetimeGuard','job.assign(','assign(pid','fork(','win-job','windows-lifetime-guard']
    .filter(p=>outer.includes(p));
  const innerLegacyPatterns=['fork(','child_process','job.assign(','assign(worker','win-job','@seydx','process.send']
    .filter(p=>inner.includes(p));
  const ptyWorkerLegacyPatterns=['process.send','process.on(\'message\'','process.once(\'disconnect\'','node:child_process']
    .filter(p=>ptyWorker.includes(p));
  const result={releaseStatus:released.status,outerLegacyPatterns,innerLegacyPatterns,ptyWorkerLegacyPatterns,
    outerUsesNativeLauncher:outer.includes('loadTerminalNativeLauncher'),
    innerUsesNativeLauncher:inner.includes('loadTerminalNativeLauncher')&&inner.includes('jobs: [job]'),
    ptyWorkerUsesPrivateChannel:ptyWorker.includes('connectChannel')};
  console.log(JSON.stringify({case:'H02-boundary',...result}));
  return result;
 }finally{
  controller.abort();
  try{if(owned?.status==='owned')await owned.owner.release();}
  finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
 }
}
test('HANDLE-P01 real nested owner reaches ready and proves inner Job empty on release',async()=>{
 const result=await observe();
 assert.equal(result.releaseStatus,'released');
});
test('HANDLE-H02a outer acquisition must not reopen a numeric PID',async()=>{
 const result=await observe();
 assert.deepEqual(result.outerLegacyPatterns,[],'outer owner source still contains legacy PID assignment path');
 assert.equal(result.outerUsesNativeLauncher,true);
});
test('HANDLE-H02b inner acquisition must not reopen a numeric PID',async()=>{
 const result=await observe();
 assert.deepEqual(result.innerLegacyPatterns,[],'inner owner source still contains legacy fork/PID path');
 assert.deepEqual(result.ptyWorkerLegacyPatterns,[],'pty worker still uses legacy process IPC');
 assert.equal(result.innerUsesNativeLauncher,true);
 assert.equal(result.ptyWorkerUsesPrivateChannel,true);
});
