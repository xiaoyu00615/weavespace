/** FIX-02B-B: real Provider, independently observed physical objects, mixed historical records. */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalProvider, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { encodeExactIdentity, type ExactEntryIdentity } from '../../packages/storage/exact-identity.ts';

const OP='op-b-matrix-0001', NEXT='op-b-matrix-0002';
const OWNER={dev:42n,ino:1000n}, A={dev:42n,ino:12345n}, B={dev:42n,ino:12346n};
const HIGH_A={dev:42n,ino:9007199254740992n}, HIGH_B={dev:42n,ino:9007199254740993n};
const legacy=(x:ExactEntryIdentity)=>`${x.dev}:${x.ino}`;
const exact=(x:ExactEntryIdentity)=>encodeExactIdentity(x);
const actual=(path:string)=>{const s=lstatSync(path,{bigint:true});return {dev:s.dev,ino:s.ino};};
const snapshot=(p:string)=>existsSync(p)?{id:exact(actual(p)),bytes:readFileSync(p).toString('hex')}:null;
function log(label:string,details:unknown){console.log('STORAGE_EVIDENCE '+JSON.stringify({label,details}));}
async function fixture(fn:(h:{root:string; owner:string; marker:string; payload:string; manifest:string; a:string; b:string; parked:string; provider:ReturnType<typeof createLocalProvider>; faults:StorageFaultHooks; map(p:string,id:ExactEntryIdentity):void})=>Promise<void>, projected=true){
  const base=await mkdtemp(join(tmpdir(),'ws-b-compat-'));
  try {
    const root=join(base,'root'),owner=join(root,'.weavespace'),a=join(root,'a.md'),b=join(root,'b.md');
    await mkdir(root);await writeFile(a,'AAAA');await writeFile(b,'BBBB');
    const mapping=new Map<string,ExactEntryIdentity>();
    function map(p:string,id:ExactEntryIdentity){mapping.set(exact(actual(p)),id);}
    const faults:StorageFaultHooks={};
    if(projected){await mkdir(owner);map(owner,OWNER);map(a,A);map(b,B);faults.identityReadForTest=(_p,id)=>mapping.get(exact(id))??id;}
    const provider=createLocalProvider({rootDir:root,faults});
    await fn({root,owner,a,b,marker:join(owner,'.ws-internal'),payload:join(owner,'trash',OP,'payload'),manifest:join(owner,'trash',OP,'manifest.json'),parked:join(base,'parked'),provider,faults,map});
  } finally {await rm(base,{recursive:true,force:true});}
}
async function patch(path:string,identity:string){const old=JSON.parse(readFileSync(path,'utf8'));await writeFile(path,JSON.stringify({...old,identity}));}
function snap(h:{marker:string;manifest:string;payload:string;a:string;b:string}){return {marker:snapshot(h.marker),manifest:snapshot(h.manifest),payload:snapshot(h.payload),a:snapshot(h.a),b:snapshot(h.b)};}
test('B01 new marker manifest payload and result use independently observed actual exact IDs',async()=>{
  await fixture(async h=>{
    const source=exact(actual(h.a)),before=snapshot(h.a);
    assert.equal(await h.provider.identityOf!('a.md'),source);
    const moved=await h.provider.trashEntry!(OP,'a.md',source);
    assert.equal(moved.status,'MOVED');assert.equal(moved.identity,source);
    assert.equal(JSON.parse(readFileSync(h.marker,'utf8')).identity,exact(actual(h.owner)));
    assert.equal(JSON.parse(readFileSync(h.manifest,'utf8')).identity,source);
    assert.deepEqual(snapshot(h.payload),before);
    assert.deepEqual(await h.provider.trashPayloadFacts!(OP),{status:'present',identity:source,size:4});
    const prior=snap(h);const restored=await h.provider.restoreEntry!(OP,'a.md',source,4);
    assert.equal(restored.status,'MOVED');assert.equal(restored.identity,source);
    assert.deepEqual(snapshot(h.a),before);assert.deepEqual(snapshot(h.marker),prior.marker);assert.deepEqual(snapshot(h.manifest),prior.manifest);
    assert.deepEqual(await h.provider.trashPayloadFacts!(OP),{status:'missing'});
    log('B01',{moved,restored,before,after:snap(h)});
  },false);
});
for(const [i,record,manifest] of [
  ['B02',exact(A),legacy(A)],['B03',legacy(A),exact(A)],['B04',legacy(A),legacy(A)],['B05',exact(A),exact(A)],
] as const){
  test(i+' mixed provable record/manifest restore preserves raw history and returns exact result',async()=>{
    await fixture(async h=>{
      const original=snapshot(h.a);assert.equal((await h.provider.trashEntry!(OP,'a.md',exact(A))).status,'MOVED');
      await patch(h.marker,legacy(OWNER));await patch(h.manifest,manifest);
      const before=snap(h);const result=await h.provider.restoreEntry!(OP,'a.md',record,4);
      log(i,{record,manifest,result,before,after:snap(h)});
      assert.equal(result.status,'MOVED');assert.equal(result.identity,exact(A));
      assert.deepEqual(snapshot(h.a),original);assert.deepEqual(snapshot(h.marker),before.marker);assert.deepEqual(snapshot(h.manifest),before.manifest);
    });
  });
}
for(const [i,value] of [
  ['B06',legacy(HIGH_A)],['B07','wsid2:42:1000'],['B08',exact(B)],['B09',null],
] as const){
  test(i+' unprovable mismatching or absent historical owner rejects both trash and restore without rewriting',async()=>{
    await fixture(async h=>{
      assert.equal((await h.provider.trashEntry!(OP,'a.md',exact(A))).status,'MOVED');
      if(value===null)unlinkSync(h.marker);else await patch(h.marker,value);
      const before=snap(h);
      const deletion=await h.provider.trashEntry!(NEXT,'b.md',exact(B));
      const restoration=await h.provider.restoreEntry!(OP,'a.md',exact(A),4);
      log(i,{value,deletion,restoration,before,after:snap(h)});
      for(const result of [deletion,restoration]){assert.equal(result.status,'REJECTED');assert.equal(result.errorCode,'ERR_TRASH_UNAVAILABLE');}
      assert.deepEqual(snap(h),before);
      assert.equal(existsSync(join(h.owner,'trash',NEXT)),false);
    });
  });
}
for(const [i,record,manifest] of [
  ['B10',exact(A),'wsid2:42:12345'],['B11',legacy(HIGH_A),legacy(HIGH_A)],['B12',exact(A),exact(B)],
] as const){
  test(i+' unprovable or mismatching record/manifest refuses restore before modifying files',async()=>{
    await fixture(async h=>{
      assert.equal((await h.provider.trashEntry!(OP,'a.md',exact(A))).status,'MOVED');
      await patch(h.manifest,manifest);const before=snap(h);const result=await h.provider.restoreEntry!(OP,'a.md',record,4);
      log(i,{record,manifest,result,before,after:snap(h)});
      assert.equal(result.status,'REJECTED');assert.equal(result.errorCode,'ERR_TRASH_STATE_CONFLICT');assert.deepEqual(snap(h),before);
    });
  });
}
test('B13 trash final source check rejects actual colliding replacement and preserves external object',async()=>{
  await fixture(async h=>{
    assert.notEqual(exact(actual(h.a)),exact(actual(h.b)));h.map(h.a,HIGH_A);h.map(h.b,HIGH_B);
    assert.equal(Number(HIGH_A.ino),Number(HIGH_B.ino));
    const original=snapshot(h.a),replacement=snapshot(h.b);let fired=0;
    h.faults.afterMoveReserve=()=>{fired++;renameSync(h.a,h.parked);renameSync(h.b,h.a);};
    const result=await h.provider.trashEntry!(OP,'a.md',exact(HIGH_A));
    log('B13',{result,fired,source:snapshot(h.a),parked:snapshot(h.parked),payload:snapshot(h.payload)});
    assert.equal(fired,1);assert.equal(result.status,'REJECTED');assert.equal(result.errorCode,'ERR_ENTRY_SOURCE_CHANGED');
    assert.deepEqual(snapshot(h.a),replacement);assert.deepEqual(snapshot(h.parked),original);assert.equal(existsSync(h.payload),false);
  });
});
test('B14 missing vs non-directory parent never fabricates present identity',async()=>{
  await fixture(async h=>{
    assert.equal(await h.provider.identityOf!('not-found.md'),null);
    assert.deepEqual(await h.provider.trashPayloadFacts!(OP),{status:'missing'});
    await assert.rejects(h.provider.entryFacts!('a.md/child.md'));
    // The owner is present but a non-directory; it must not authorize initialization.
    await rm(h.owner,{recursive:true});await writeFile(h.owner,'foreign');
    const before=snapshot(h.owner);const source=snapshot(h.a);
    const result=await h.provider.trashEntry!(OP,'a.md',exact(A));
    assert.equal(result.status,'REJECTED');assert.deepEqual(snapshot(h.owner),before);assert.deepEqual(snapshot(h.a),source);
    log('B14',{result,before,after:snapshot(h.owner)});
  });
});
