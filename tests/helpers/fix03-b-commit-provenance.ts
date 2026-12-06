/** Independent actual save publication provenance test. No synthetic identity. */
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createLocalProvider, contentVersionOf } from '../../packages/storage/index.ts';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';
const id=(p:string)=>{const s=lstatSync(p,{bigint:true});return encodeExactIdentity({dev:s.dev,ino:s.ino});};
test('F03-B04 committed identity remains the actual published object after target replacement',async()=>{
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-fix03-proof-'));
  const root=join(base,'root'),target=join(root,'a.md'),foreign=join(base,'foreign'),parked=join(base,'published');
  try {
    await mkdir(root);await writeFile(target,'old');await writeFile(foreign,'outside bytes');
    const foreignId=id(foreign);let hits=0;
    const provider=createLocalProvider({rootDir:root,faults:{afterCommit(){
      hits++;renameSync(target,parked);renameSync(foreign,target);
    }}});
    const result=await provider.writeConditional('a.md','new body',contentVersionOf('old'));
    const actual={parkedId:id(parked),targetId:id(target),parked:readFileSync(parked,'utf8'),target:readFileSync(target,'utf8')};
    console.log('FIX03_PROVENANCE '+JSON.stringify({result,hits,foreignId,actual}));
    assert.equal(hits,1);
    assert.equal(actual.parked,'new body');assert.equal(actual.target,'outside bytes');
    assert.equal(actual.targetId,foreignId);assert.notEqual(actual.parkedId,actual.targetId);
    assert.equal(result.status,'COMMITTED');assert.equal(result.contentVersion,contentVersionOf('new body'));
    assert.equal(result.identity,actual.parkedId,'commit evidence must name published object, not replacement');
  } finally {await rm(base,{recursive:true,force:true});}
});
