/** FIX-03-A. Physical save transaction RED tests; no synthetic identities. */
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync, renameSync, realpathSync, mkdirSync, writeFileSync, linkSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createLocalProvider, contentVersionOf, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';

const oldA = 'original A\n', oldB = 'original B\n';
const newA = 'new A distinct\n', newB = 'new B other\n', foreignText = 'foreign sentinel\n';
function snapshot(path: string): { identity: string; bytes: string } | null {
  try {
    const s = lstatSync(path, { bigint: true });
    assert.ok(s.isFile() && !s.isSymbolicLink(), 'fixture snapshot must be plain file');
    return { identity: encodeExactIdentity({ dev: s.dev, ino: s.ino }), bytes: readFileSync(path).toString('hex') };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
const hex = (s: string) => Buffer.from(s).toString('hex');
const evidence = (label: string, data: unknown) => console.log('FIX03_EVIDENCE ' + JSON.stringify({ label, data }));
function latch() {
  let release!: () => void;
  const promise = new Promise<void>(r => { release = r; });
  return { promise, release };
}
async function bounded<T>(p: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('FIX03_FIXTURE_TIMEOUT ' + label)), 10000);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
async function fixture(fn: (root: string, outside: string) => Promise<void>) {
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-fix03-red-'));
  const root = join(base, 'root'), outside = join(base, 'outside');
  try {
    await mkdir(root); await mkdir(outside);
    await writeFile(join(root, 'a.md'), oldA);
    await writeFile(join(root, 'b.md'), oldB);
    await fn(root, outside);
  } finally { await rm(base, { recursive: true, force: true }); }
}

test('F03-A00 positive independent sequential saves preserve bytes and commit identity', async () => {
  await fixture(async root => {
    const provider = createLocalProvider({ rootDir: root });
    for (const [path, old, next] of [['a.md', oldA, newA], ['b.md', oldB, newB]]) {
      const result = await provider.writeConditional(path, next, contentVersionOf(old));
      const actual = snapshot(join(root, path));
      evidence('A00', { path, result, actual });
      assert.equal(result.status, 'COMMITTED');
      assert.equal(result.contentVersion, contentVersionOf(next));
      assert.equal(actual?.bytes, hex(next));
      assert.equal(result.identity, actual?.identity);
    }
  });
});

test('F03-A01 concurrent distinct saves never share or commit wrong temporary bytes', { timeout: 45000 }, async () => {
  await fixture(async root => {
    const arrivedA = latch(), arrivedB = latch(), releaseA = latch(), releaseB = latch();
    const paths: Record<string, string> = {};
    const hits: Record<string, number> = {};
    const faults: StorageFaultHooks = {
      saveTempTimestampForTest: () => 1796550000000,
      async afterSaveTempWriteForTest({ relativePath, tempPath }) {
        hits[relativePath] = (hits[relativePath] ?? 0) + 1;
        paths[relativePath] = tempPath;
        if (relativePath === 'a.md') { arrivedA.release(); await bounded(releaseA.promise, 'release A'); }
        else if (relativePath === 'b.md') { arrivedB.release(); await bounded(releaseB.promise, 'release B'); }
        else throw new Error('unexpected save path');
      },
    };
    const provider = createLocalProvider({ rootDir: root, faults });
    const first = provider.writeConditional('a.md', newA, contentVersionOf(oldA));
    let second: ReturnType<typeof provider.writeConditional> | undefined;
    // Attach rejection observers immediately; all outcomes are inspected below or in finally.
    void first.catch(() => undefined);
    try {
      await bounded(arrivedA.promise, 'arrival A');
      const firstBeforeB = snapshot(paths['a.md']);
      assert.equal(firstBeforeB?.bytes, hex(newA), 'A write reached actual disk');
      second = provider.writeConditional('b.md', newB, contentVersionOf(oldB));
      void second.catch(() => undefined);
      await bounded(arrivedB.promise, 'arrival B');
      const beforeRelease = { a: snapshot(paths['a.md']), b: snapshot(paths['b.md']) };
      assert.equal(beforeRelease.b?.bytes, hex(newB), 'B write reached actual disk');
      assert.deepEqual(hits, { 'a.md': 1, 'b.md': 1 });
      releaseA.release();
      const resultA = await bounded(first, 'settle A');
      releaseB.release();
      const resultB = await bounded(second, 'settle B');
      const disk = { a: snapshot(join(root, 'a.md')), b: snapshot(join(root, 'b.md')) };
      evidence('A01', { paths, hits, sameTemp: paths['a.md'] === paths['b.md'], firstBeforeB, beforeRelease, resultA, resultB, disk });
      assert.equal(disk.a?.bytes, hex(newA), 'A must not commit B bytes');
      assert.equal(disk.b?.bytes, hex(newB), 'independent B save must succeed');
      assert.equal(resultA.status, 'COMMITTED'); assert.equal(resultB.status, 'COMMITTED');
      assert.equal(resultA.contentVersion, contentVersionOf(newA)); assert.equal(resultB.contentVersion, contentVersionOf(newB));
      assert.equal(resultA.identity, disk.a?.identity); assert.equal(resultB.identity, disk.b?.identity);
      assert.notEqual(paths['a.md'], paths['b.md'], 'independent saves must not share temp path');
    } finally {
      releaseA.release(); releaseB.release();
      await Promise.allSettled(second ? [first, second] : [first]);
    }
  });
});

async function replacementCase(failAfterReplace: boolean) {
  await fixture(async (root, outside) => {
    const target = join(root, 'a.md'), foreign = join(outside, 'foreign.md'), parked = join(outside, 'parked.md');
    await writeFile(foreign, foreignText);
    const original = snapshot(target), foreignOriginal = snapshot(foreign);
    let temp = '', hits = 0, originalTemp: ReturnType<typeof snapshot> = null;
    const provider = createLocalProvider({ rootDir: root, faults: {
      atCheckpoint(id) {
        if (id !== 'C3') return;
        hits++;
        const names = readdirSync(root).filter(n => n.startsWith('.ws-tmp-'));
        assert.equal(names.length, 1, 'exactly one fixture temp at C3');
        temp = join(root, names[0]); originalTemp = snapshot(temp);
        assert.equal(originalTemp?.bytes, hex(newA));
        assert.notEqual(originalTemp?.identity, foreignOriginal?.identity);
        renameSync(temp, parked);
        renameSync(foreign, temp);
        if (failAfterReplace) throw Object.assign(new Error('intentional C3 failure after real replacement'), { code: 'EIO' });
      },
    } });
    const result = await provider.writeConditional('a.md', newA, contentVersionOf(oldA));
    assert.equal(hits, 1, 'C3 injection reached exactly once');
    assert.ok(temp && originalTemp, 'replacement fixture completed');
    const actual = { target: snapshot(target), temp: snapshot(temp), parked: snapshot(parked), foreign: snapshot(foreign) };
    evidence(failAfterReplace ? 'A03' : 'A02', { hits, result, original, foreignOriginal, originalTemp, actual });
    assert.deepEqual(actual.parked, originalTemp, 'parked actual original must remain intact');
    assert.deepEqual(actual.target, original, 'original document must not be overwritten by foreign temp');
    assert.deepEqual(actual.temp, foreignOriginal, 'foreign object must not be moved or deleted');
    assert.notEqual(result.status, 'COMMITTED', 'must not claim a foreign object as committed');
    assert.notEqual(result.identity, foreignOriginal?.identity, 'must not issue foreign commit evidence');
  });
}
test('F03-A02 actual foreign temp replacement must not commit or overwrite target', async () => replacementCase(false));
test('F03-A03 actual foreign temp replacement followed by failure must not delete foreign file', async () => replacementCase(true));

test('F03-A04-control own temporary file is cleaned on ordinary C3 failure', async () => {
  await fixture(async root => {
    const original = snapshot(join(root, 'a.md'));
    let hits = 0;
    const provider = createLocalProvider({ rootDir: root, faults: {
      atCheckpoint(id) { if (id === 'C3') { hits++; throw Object.assign(new Error('C3 own temp failure'), { code: 'EIO' }); } },
    } });
    const result = await provider.writeConditional('a.md', newA, contentVersionOf(oldA));
    const residuals = readdirSync(root).filter(n => n.startsWith('.ws-tmp-'));
    evidence('own-temp-control', { result, hits, residuals });
    assert.equal(hits, 1);
    assert.equal(result.status, 'FAILED');
    assert.deepEqual(snapshot(join(root, 'a.md')), original);
    assert.deepEqual(residuals, [], 'owned temp must still be cleaned');
  });
});

/** FIX-03-B: additional controls; the five original RED/positive cases above remain unchanged. */
const nonceA = '11111111-1111-4111-8111-111111111111';
const nonceB = '22222222-2222-4222-8222-222222222222';
const timestampB = 1796550000000;
for (const exhaust of [false, true]) {
  test('F03-B01 exclusive creation preserves existing candidate (' + (exhaust ? 'exhausted' : 'retry') + ')', async () => {
    await fixture(async root => {
      const occupied = join(root, `.ws-tmp-${process.pid}-${timestampB}-${nonceA}`);
      await writeFile(occupied, foreignText);
      const foreign = snapshot(occupied), original = snapshot(join(root, 'a.md'));
      const attempts: number[] = [];
      const provider = createLocalProvider({rootDir: root, faults: {
        saveTempTimestampForTest: () => timestampB,
        saveTempNonceForTest(attempt) { attempts.push(attempt); return exhaust || attempt === 0 ? nonceA : nonceB; },
      }});
      const result = await provider.writeConditional('a.md', newA, contentVersionOf(oldA));
      const target = snapshot(join(root, 'a.md'));
      evidence('B01', {exhaust, attempts, foreign, occupiedAfter:snapshot(occupied), result, target});
      assert.deepEqual(snapshot(occupied), foreign, 'occupied name must never be truncated or removed');
      if (exhaust) {
        assert.deepEqual(attempts, [0,1,2,3]); assert.equal(result.status, 'FAILED');
        assert.deepEqual(target, original); assert.equal(result.identity, undefined);
      } else {
        assert.deepEqual(attempts, [0,1]); assert.equal(result.status, 'COMMITTED');
        assert.equal(target?.bytes, hex(newA)); assert.equal(result.identity, target?.identity);
      }
      assert.deepEqual(readdirSync(root).filter(n=>n.startsWith('.ws-tmp-')), [occupied.split(/[\\/]/).at(-1)]);
    });
  });
}
for (const checkpoint of ['C2','C3'] as const) {
  test('F03-B02 parent replacement at ' + checkpoint + ' must not write or clean foreign directory', async () => {
    await fixture(async (root, outside) => {
      const parent = join(root,'sub'), parked = join(outside,'old-sub');
      await mkdir(parent); await writeFile(join(parent,'a.md'), oldA);
      const original = snapshot(join(parent,'a.md'));
      let hits=0, tempName:string|undefined, foreign:ReturnType<typeof snapshot> = null;
      const provider=createLocalProvider({rootDir:root,faults:{atCheckpoint(id) {
        if (id!==checkpoint) return;
        hits++;
        tempName=readdirSync(parent).find(n=>n.startsWith('.ws-tmp-'));
        renameSync(parent,parked);mkdirSync(parent);
        writeFileSync(join(parent,'a.md'),foreignText);
        if(tempName) {writeFileSync(join(parent,tempName),'foreign temp');foreign=snapshot(join(parent,tempName));}
      }}});
      const result=await provider.writeConditional('sub/a.md',newA,contentVersionOf(oldA));
      const actual={target:snapshot(join(parent,'a.md')),parked:snapshot(join(parked,'a.md')),newTemp:tempName?snapshot(join(parent,tempName)):null,oldTemp:tempName?snapshot(join(parked,tempName)):null};
      evidence('B02',{checkpoint,hits,tempName,result,foreign,actual});
      assert.equal(hits,1);assert.equal(result.status,'FAILED');assert.equal(result.identity,undefined);
      assert.equal(actual.target?.bytes,hex(foreignText));assert.deepEqual(actual.parked,original);
      if(checkpoint==='C3'){assert.ok(tempName && foreign);assert.deepEqual(actual.newTemp,foreign);assert.equal(actual.oldTemp?.bytes,hex(newA));}
      else assert.deepEqual(readdirSync(parent),['a.md']);
    });
  });
}
test('F03-B03 hard-linked temporary file must not be published or cleaned as exclusively owned', async () => {
  await fixture(async (root,outside)=>{
    const linked=join(outside,'linked'),original=snapshot(join(root,'a.md'));
    let temp='',hits=0;
    const provider=createLocalProvider({rootDir:root,faults:{atCheckpoint(id) {
      if(id!=='C3')return;hits++;
      const names=readdirSync(root).filter(n=>n.startsWith('.ws-tmp-'));assert.equal(names.length,1);
      temp=join(root,names[0]);linkSync(temp,linked);
    }}});
    const result=await provider.writeConditional('a.md',newA,contentVersionOf(oldA));
    const actual={target:snapshot(join(root,'a.md')),temp:snapshot(temp),linked:snapshot(linked)};
    evidence('B03',{result,hits,actual});
    assert.equal(hits,1);assert.equal(result.status,'FAILED');assert.deepEqual(actual.target,original);
    assert.ok(actual.temp && actual.linked);assert.deepEqual(actual.temp,actual.linked);
    assert.equal(actual.linked.bytes,hex(newA));assert.equal(result.identity,undefined);
  });
});

test('F03-E01 stale target replacement after initial version read must conflict and preserve external object', async () => {
  await fixture(async (root, outside) => {
    const target = join(root, 'a.md'), foreign = join(outside, 'foreign.md'), parked = join(outside, 'parked.md');
    await writeFile(foreign, foreignText);
    const original = snapshot(target), foreignOriginal = snapshot(foreign);
    let hits = 0;
    const provider = createLocalProvider({ rootDir: root, faults: {
      afterSaveTempWriteForTest() {
        hits++;
        renameSync(target, parked);
        renameSync(foreign, target);
      },
    } });
    const result = await provider.writeConditional('a.md', newA, contentVersionOf(oldA));
    const actual = { target: snapshot(target), parked: snapshot(parked), foreign: snapshot(foreign) };
    evidence('E01', { hits, original, foreignOriginal, result, actual });
    assert.equal(hits, 1);
    assert.deepEqual(actual.target, foreignOriginal, 'external replacement must remain intact');
    assert.deepEqual(actual.parked, original, 'original target object must remain intact');
    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.errorCode, 'ERR_DOCUMENT_VERSION_CONFLICT');
    assert.equal(result.contentVersion, contentVersionOf(foreignText));
    assert.equal(actual.foreign, null);
    assert.equal(result.identity, undefined);
    assert.deepEqual(readdirSync(root).filter(n => n.startsWith('.ws-tmp-')), [], 'owned temp must be cleaned');
  });
});

test('F03-E02 same-object concurrent content update after initial version read must conflict and preserve bytes', async () => {
  await fixture(async root => {
    const target = join(root, 'a.md');
    const original = snapshot(target);
    let hits = 0;
    const concurrentSnapshots: Array<NonNullable<ReturnType<typeof snapshot>>> = [];
    const provider = createLocalProvider({ rootDir: root, faults: {
      afterSaveTempWriteForTest() {
        hits++;
        writeFileSync(target, foreignText);
        const captured = snapshot(target); if (captured) concurrentSnapshots.push(captured);
      },
    } });
    const result = await provider.writeConditional('a.md', newA, contentVersionOf(oldA));
    const concurrent = concurrentSnapshots[0];
    const actual = snapshot(target);
    evidence('E02', { hits, original, concurrent, result, actual });
    assert.equal(hits, 1);
    assert.ok(concurrent);
    assert.equal(concurrent.identity, original?.identity, 'concurrent writer must mutate the same file object');
    assert.deepEqual(actual, concurrent, 'same-object concurrent content update must remain intact');
    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.errorCode, 'ERR_DOCUMENT_VERSION_CONFLICT');
    assert.equal(result.contentVersion, contentVersionOf(foreignText));
    assert.equal(result.identity, undefined);
    assert.deepEqual(readdirSync(root).filter(n => n.startsWith('.ws-tmp-')), [], 'owned temp must be cleaned');
  });
});
