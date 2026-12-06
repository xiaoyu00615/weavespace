/** FIX-03-A supplemental characterization. Real fixture files only; not an acceptance of residual risks. */
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, readdirSync, renameSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createLocalProvider, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';
const id = (p:string) => { const s=lstatSync(p,{bigint:true}); return encodeExactIdentity({dev:s.dev,ino:s.ino}); };
function snap(p:string) {
  try { return {identity:id(p),bytes:readFileSync(p).toString('hex')}; }
  catch(e) { if ((e as NodeJS.ErrnoException).code==='ENOENT') return null; throw e; }
}
const log=(label:string,data:unknown)=>console.log('FIX03_SUPPLEMENT '+JSON.stringify({label,data}));
async function fixture(fn:(root:string,base:string)=>Promise<void>) {
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-fix03-supp-'));
  const root=join(base,'root');
  try { await mkdir(root); await fn(root,base); }
  finally { await rm(base,{recursive:true,force:true}); }
}
test('A04 characterization: rejected trash residual manifest and same-op retry',async()=>{
  await fixture(async(root,base)=>{
    const source=join(root,'a.md'), foreign=join(base,'foreign'), parked=join(base,'parked');
    const op='op-fix03-a04', opDir=join(root,'.weavespace','trash',op);
    const manifest=join(opDir,'manifest.json'),payload=join(opDir,'payload');
    await writeFile(source,'original source');await writeFile(foreign,'foreign sentinel');
    const before=snap(source), outside=snap(foreign);
    assert.ok(before && outside);assert.notEqual(before.identity,outside.identity);
    let calls=0;
    const faults:StorageFaultHooks={afterMoveReserve(){
      if (++calls!==1) return;
      renameSync(source,parked);renameSync(foreign,source);
    }};
    const provider=createLocalProvider({rootDir:root,faults});
    const result=await provider.trashEntry!(op,'a.md',before.identity);
    const first={source:snap(source),parked:snap(parked),manifest:snap(manifest),payload:snap(payload),entries:readdirSync(opDir),facts:await provider.trashPayloadFacts!(op)};
    log('A04-first',{result,calls,before,outside,first,manifestText:first.manifest?Buffer.from(first.manifest.bytes,'hex').toString('utf8'):null});
    assert.equal(calls,1);assert.equal(result.status,'REJECTED');assert.equal(result.errorCode,'ERR_ENTRY_SOURCE_CHANGED');
    assert.deepEqual(first.source,outside);assert.deepEqual(first.parked,before);assert.equal(first.payload,null);
    // Direct Provider retry only; Host opId replay is separately covered by Suite91.
    const retry=await provider.trashEntry!(op,'a.md',outside.identity);
    const second={source:snap(source),parked:snap(parked),manifest:snap(manifest),payload:snap(payload),entries:readdirSync(opDir),facts:await provider.trashPayloadFacts!(op)};
    log('A04-direct-retry',{retry,calls,second});
    assert.equal(retry.status,'REJECTED');assert.deepEqual(second.source,outside);assert.deepEqual(second.parked,before);
    assert.equal(second.payload,null);assert.deepEqual(second.manifest,first.manifest);
  });
});
test('A05 characterization: move destination parent replaced after reservation',async()=>{
  await fixture(async(root)=>{
    const source=join(root,'a.md'),dir=join(root,'target'),parked=join(root,'parked-dir'),dest=join(dir,'b.md');
    await mkdir(dir);await writeFile(source,'source bytes');
    const before=snap(source),parentBefore=id(dir);assert.ok(before);
    let calls=0,foreign:ReturnType<typeof snap>=null,placeholder:ReturnType<typeof snap>=null;
    const provider=createLocalProvider({rootDir:root,faults:{afterMoveReserve(){
      calls++;placeholder=snap(dest);assert.ok(placeholder);
      renameSync(dir,parked);mkdirSync(dir);writeFileSync(dest,'external destination');foreign=snap(dest);
    }}});
    const result=await provider.moveEntry!('a.md','target','b.md',before.identity,parentBefore);
    const actual={source:snap(source),dest:snap(dest),parked:snap(join(parked,'b.md')),parent:id(dir)};
    log('A05',{result,calls,before,parentBefore,placeholder,foreign,actual});
    assert.equal(calls,1);assert.notEqual(actual.parent,parentBefore);assert.equal(result.status,'UNKNOWN');
    assert.deepEqual(actual.source,before);assert.deepEqual(actual.dest,foreign);assert.deepEqual(actual.parked,placeholder);
  });
});
test('A06 platform: source-held and destination-held rename are different cases',async()=>{
  await fixture(async(root)=>{
    const a=join(root,'source'),b=join(root,'moved'),c=join(root,'replace-source'),d=join(root,'placeholder');
    await writeFile(a,'held source');const sourceBefore=snap(a);
    const sourceHandle=await open(a,'r');
    let sourceOutcome='MOVED';
    try{await rename(a,b)}catch(e){sourceOutcome=(e as NodeJS.ErrnoException).code??'UNKNOWN'}
    finally{await sourceHandle.close()}
    const sourceAfter={source:snap(a),target:snap(b)};
    await writeFile(c,'replacement content');const replacementBefore=snap(c);
    const destHandle=await open(d,'wx');const placeholderBefore=snap(d);
    let destOutcome='MOVED';
    try{await rename(c,d)}catch(e){destOutcome=(e as NodeJS.ErrnoException).code??'UNKNOWN'}
    finally{await destHandle.close()}
    const destAfter={source:snap(c),target:snap(d)};
    log('A06-handle',{platform:process.platform,sourceOutcome,sourceBefore,sourceAfter,destOutcome,replacementBefore,placeholderBefore,destAfter});
    if(sourceOutcome==='MOVED'){assert.equal(sourceAfter.source,null);assert.deepEqual(sourceAfter.target,sourceBefore)}
    else {assert.deepEqual(sourceAfter.source,sourceBefore);assert.equal(sourceAfter.target,null)}
    if(destOutcome==='MOVED'){assert.equal(destAfter.source,null);assert.deepEqual(destAfter.target,replacementBefore)}
    else{assert.deepEqual(destAfter.source,replacementBefore);assert.deepEqual(destAfter.target,placeholderBefore)}
    // Normal closed-handle replacement remains supported.
    if(destOutcome!=='MOVED'){await rename(c,d);assert.deepEqual(snap(d),replacementBefore)}
  });
});
test('A06 platform: bounded exact identity delete-recreate observation',async()=>{
  await fixture(async(root)=>{
    const p=join(root,'reuse.md');let equal=0,different=0;const samples:unknown[]=[];
    for(let i=0;i<256;i++){
      await writeFile(p,'before '+i,{flag:'wx'});const before=snap(p);
      await unlink(p);await writeFile(p,'after '+i,{flag:'wx'});const after=snap(p);
      assert.ok(before && after);assert.notEqual(before.bytes,after.bytes);
      if(before.identity===after.identity){equal++;if(samples.length<8)samples.push({i,before,after})}
      else different++;
      await unlink(p);
    }
    log('A06-reuse',{rounds:256,equal,different,samples,meaning:'bounded observation only; zero equals does not prove impossibility'});
    assert.equal(equal+different,256);
  });
});
