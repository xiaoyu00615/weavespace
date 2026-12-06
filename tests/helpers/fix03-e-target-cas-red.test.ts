/** FIX-03-E independent characterization: expectedVersion must not be lost during temp preparation. */
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createLocalProvider, contentVersionOf, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';

const oldBody='user version A\n';
const foreignBody='external concurrent version B\n';
const saveBody='editor draft C\n';
function snapshot(path:string) {
  try {
    const s=lstatSync(path,{bigint:true});
    return {identity:encodeExactIdentity({dev:s.dev,ino:s.ino}),bytes:readFileSync(path).toString('hex')};
  } catch(e) {
    if((e as NodeJS.ErrnoException).code==='ENOENT') return null;
    throw e;
  }
}

test('E01 stale expectedVersion must preserve a target replaced after the initial version read',async()=>{
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-fix03-e-'));
  const root=join(base,'root'),target=join(root,'a.md');
  const foreign=join(base,'foreign.md'),parked=join(base,'parked-original.md');
  try {
    await mkdir(root);
    await writeFile(target,oldBody);
    await writeFile(foreign,foreignBody);
    const original=snapshot(target),foreignBefore=snapshot(foreign);
    assert.ok(original&&foreignBefore);
    assert.notEqual(original.identity,foreignBefore.identity);
    let hookCalls=0;
    const faults:StorageFaultHooks={
      afterSaveTempWriteForTest(){
        hookCalls++;
        // This is after expectedVersion was checked and after the new temp bytes
        // have been written, but before the provider's final C3 checks/rename.
        renameSync(target,parked);
        renameSync(foreign,target);
      }
    };
    const provider=createLocalProvider({rootDir:root,faults});
    const result=await provider.writeConditional('a.md',saveBody,contentVersionOf(oldBody));
    const actual={target:snapshot(target),parked:snapshot(parked),foreign:snapshot(foreign)};
    console.log('FIX03_EVIDENCE '+JSON.stringify({hookCalls,original,foreignBefore,result,actual}));
    assert.equal(hookCalls,1,'race injection must run once');
    // A conditional save must not destroy a different version installed after
    // the expectedVersion read. Current implementation is expected to fail here.
    assert.deepEqual(actual.target,foreignBefore,'external replacement must remain intact');
    assert.deepEqual(actual.parked,original,'original target object must remain intact');
    assert.equal(result.status,'CONFLICT','stale expectedVersion must be rejected');
  } finally {
    await rm(base,{recursive:true,force:true});
  }
});

test('E02 stale expectedVersion must preserve same-object concurrent content changes',async()=>{
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-fix03-e-'));
  const root=join(base,'root'),target=join(root,'a.md');
  try {
    await mkdir(root);
    await writeFile(target,oldBody);
    const original=snapshot(target);
    assert.ok(original);
    let hookCalls=0;
    const concurrentSnapshots: Array<NonNullable<ReturnType<typeof snapshot>>> = [];
    const faults:StorageFaultHooks={
      afterSaveTempWriteForTest(){
        hookCalls++;
        writeFileSync(target,foreignBody);
        const captured=snapshot(target);if(captured)concurrentSnapshots.push(captured);
      }
    };
    const provider=createLocalProvider({rootDir:root,faults});
    const result=await provider.writeConditional('a.md',saveBody,contentVersionOf(oldBody));
    const concurrent=concurrentSnapshots[0];
    const actual=snapshot(target);
    console.log('FIX03_EVIDENCE '+JSON.stringify({label:'E02',hookCalls,original,concurrent,result,actual}));
    assert.equal(hookCalls,1,'same-object race injection must run once');
    assert.ok(concurrent);
    assert.equal(concurrent.identity,original.identity,'the external writer must mutate the same object');
    assert.deepEqual(actual,concurrent,'same-object concurrent content update must remain intact');
    assert.equal(result.status,'CONFLICT','stale expectedVersion must be rejected');
  } finally {
    await rm(base,{recursive:true,force:true});
  }
});
