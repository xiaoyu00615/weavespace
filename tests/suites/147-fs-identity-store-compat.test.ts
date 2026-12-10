import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';
import { legacyIdentityText } from '../../packages/storage/exact-identity-reader.ts';
import { createFileProjectStore, CONFIG_FILE } from '../../apps/server/src/store/index.ts';
import { parseConfig, serializeConfig, type ConfigHiddenEntry, type ConfigMetadataEntry } from '../../apps/server/src/store/config.ts';

const S = { dev: 42n, ino: 12345n };
const T = { dev: 42n, ino: 12346n };
const A = { dev: 42n, ino: 9007199254740992n };
const safeS = legacyIdentityText(S);
const safeT = legacyIdentityText(T);
const unsafeA = legacyIdentityText(A);
const exactS = encodeExactIdentity(S);
const exactT = encodeExactIdentity(T);
const stamp = '2026-12-05T00:00:00.000Z';

const meta = (identity: string, path = 'a.md', alias = 'history'): ConfigMetadataEntry => ({
  projectId: 'proj', rootToken: 'root-1', path, identity, alias, tags: ['old'], updatedAt: stamp,
});
const hidden = (identity: string): ConfigHiddenEntry => ({
  projectId: 'proj', rootToken: 'root-1', path: 'a.md', identity, hiddenAt: stamp,
});
function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'errorCode' in error
    ? String((error as { errorCode: unknown }).errorCode)
    : undefined;
}

async function storeFixture<T>(
  metadata: readonly ConfigMetadataEntry[],
  hiddenRows: readonly ConfigHiddenEntry[],
  fn: (store: ReturnType<typeof createFileProjectStore>, configPath: string) => Promise<T>,
): Promise<T> {
  const base = await mkdtemp(join(tmpdir(), 'ws-02b-d-store-'));
  const storeDir = join(base, 'store');
  const projectRoot = join(base, 'project-root');
  await mkdir(projectRoot, { recursive: true });
  try {
    const seed = createFileProjectStore({ dir: storeDir });
    try {
      await seed.commitAdd({
        projectId: 'proj', name: 'proj', rootDir: projectRoot, canonicalRoot: projectRoot,
        rootToken: 'root-1', opId: 'op-seed-0001',
      });
    } finally { seed.close(); }
    const configPath = join(storeDir, CONFIG_FILE);
    const parsed = parseConfig(await readFile(configPath, 'utf8'));
    assert.ok(parsed);
    await writeFile(configPath, serializeConfig({ ...parsed.state, metadata, hidden: hiddenRows }));
    const store = createFileProjectStore({ dir: storeDir });
    try {
      assert.equal(store.loadState().integrity, 'OK');
      return await fn(store, configPath);
    } finally { store.close(); }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('D01 explicit object clear uses logical match and preserves unrelated raw history', async () => {
  await storeFixture([meta(safeS), meta(unsafeA), meta(safeT)], [], async (store) => {
    const result = await store.commitMetadataClear({ projectId: 'proj', rootToken: 'root-1', path: 'a.md', identity: exactS });
    assert.deepEqual(result, { changed: true });
    assert.deepEqual(store.metadataOf('proj').map((row) => row.identity).sort(), [safeT, unsafeA].sort());
  });
});

test('D02 confirmed missing stale-clear removes usable history but preserves unsafe and invalid keys', async () => {
  await storeFixture([meta(safeS), meta(exactT), meta(unsafeA), meta('opaque-provider-token')], [], async (store) => {
    const result = await store.commitMetadataClearStale({ projectId: 'proj', rootToken: 'root-1', path: 'a.md', currentIdentity: null });
    assert.deepEqual(result, { changed: true, removed: 2 });
    assert.deepEqual(store.metadataOf('proj').map((row) => row.identity).sort(), ['opaque-provider-token', unsafeA].sort());
  });
});

test('D03 unprovable current identity cannot trigger stale cleanup', async () => {
  await storeFixture([meta(safeS), meta(unsafeA)], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitMetadataClearStale({ projectId: 'proj', rootToken: 'root-1', path: 'a.md', currentIdentity: 'opaque-provider-token' });
    assert.deepEqual(result, { changed: false, removed: 0 });
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D04 ambiguous safe and exact metadata candidates are not selected or merged', async () => {
  await storeFixture([meta(safeS), meta(exactS, 'a.md', 'second')], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    await assert.rejects(
      store.commitMetadata({ projectId: 'proj', rootToken: 'root-1', path: 'a.md', identity: exactS, alias: 'new' }),
      (error) => errorCode(error) === 'ERR_METADATA_TARGET_CHANGED',
    );
    assert.equal(await readFile(configPath, 'utf8'), before);
    assert.equal(store.metadataOf('proj').length, 2);
  });
});

test('D05 relocation blocks a logical destination collision across legacy and exact encodings', async () => {
  await storeFixture([meta(safeS, 'a.md', 'source'), meta(exactS, 'b.md', 'target')], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const rowsBefore = store.metadataOf('proj');
    const result = await store.commitMetadataRelocate({
      projectId: 'proj', rootToken: 'root-1', moves: [{ from: 'a.md', to: 'b.md', identity: safeS }],
    });
    assert.deepEqual(result, { changed: false, moved: 0 });
    assert.deepEqual(store.metadataOf('proj'), rowsBefore);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D06 metadata save rebind refuses an unprovable destination row', async () => {
  await storeFixture([meta(safeT), meta(unsafeA)], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitMetadataUpdateIdentity({
      projectId: 'proj', rootToken: 'root-1', path: 'a.md', expectIdentity: safeT, identity: exactS,
    });
    assert.deepEqual(result, { changed: false, outcome: 'skipped-conflict' });
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D07 hidden upsert cannot overwrite an unprovable historical identity', async () => {
  await storeFixture([], [hidden(unsafeA)], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    await assert.rejects(
      store.commitHidden({ projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, hidden: true }),
      (error) => errorCode(error) === 'ERR_ENTRY_IDENTITY_UNVERIFIED',
    );
    assert.equal(await readFile(configPath, 'utf8'), before);
    assert.equal(store.hiddenOf('proj')[0]?.identity, unsafeA);
  });
});

test('D08 matching safe hidden history keeps its original raw key on repeated hide', async () => {
  await storeFixture([], [hidden(safeS)], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitHidden({ projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, hidden: true });
    assert.deepEqual(result, { changed: false });
    assert.equal(store.hiddenOf('proj')[0]?.identity, safeS);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D09 explicit unhide remains available for an unprovable historical record', async () => {
  await storeFixture([], [hidden(unsafeA)], async (store) => {
    const result = await store.commitHidden({ projectId: 'proj', path: 'a.md', hidden: false });
    assert.deepEqual(result, { changed: true });
    assert.equal(store.hiddenOf('proj').length, 0);
  });
});

test('D10 hidden refresh cannot rebind an unprovable historical source key', async () => {
  await storeFixture([], [hidden(unsafeA)], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitHiddenUpdate({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, expectIdentity: unsafeA,
    });
    assert.deepEqual(result, { changed: false, outcome: 'skipped-conflict' });
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});
test('D11 hidden refresh does not rewrite a matching legacy raw key to wsid1', async () => {
  await storeFixture([], [hidden(safeS)], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitHiddenUpdate({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, expectIdentity: safeS,
    });
    assert.deepEqual(result, { changed: false, outcome: 'unchanged' });
    assert.equal(store.hiddenOf('proj')[0]?.identity, safeS);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D12 metadata refresh does not rewrite a matching legacy raw key to wsid1', async () => {
  await storeFixture([meta(safeS)], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitMetadataUpdateIdentity({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, expectIdentity: safeS,
    });
    assert.deepEqual(result, { changed: false, outcome: 'unchanged' });
    assert.equal(store.metadataOf('proj')[0]?.identity, safeS);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});
test('D13 metadata refresh keeps raw-key CAS strict even when another encoding is logically equivalent', async () => {
  await storeFixture([meta(safeS)], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitMetadataUpdateIdentity({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactT, expectIdentity: exactS,
    });
    assert.deepEqual(result, { changed: false, outcome: 'skipped-missing' });
    assert.equal(store.metadataOf('proj')[0]?.identity, safeS);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D14 hidden refresh keeps raw-key CAS strict even when another encoding is logically equivalent', async () => {
  await storeFixture([], [hidden(safeS)], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const result = await store.commitHiddenUpdate({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactT, expectIdentity: exactS,
    });
    assert.deepEqual(result, { changed: false, outcome: 'skipped-conflict' });
    assert.equal(store.hiddenOf('proj')[0]?.identity, safeS);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D15 new metadata writes reject opaque current Provider identity', async () => {
  await storeFixture([], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    await assert.rejects(
      store.commitMetadata({ projectId: 'proj', rootToken: 'root-1', path: 'a.md', identity: 'opaque-provider-token', alias: 'x' }),
      (error) => errorCode(error) === 'ERR_ENTRY_IDENTITY_UNVERIFIED',
    );
    assert.equal(store.metadataOf('proj').length, 0);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});
test('D16 root stale-clear never treats an opaque or malformed identity as a mismatch', async () => {
  await storeFixture([meta('root-1', '', 'root-valid'), meta('opaque-root-record', '', 'root-unprovable')], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const opaque = await store.commitMetadataClearStale({
      projectId: 'proj', rootToken: 'root-1', path: '', currentIdentity: 'opaque-current-token',
    });
    assert.deepEqual(opaque, { changed: false, removed: 0 });
    const root = await store.commitMetadataClearStale({
      projectId: 'proj', rootToken: 'root-1', path: '', currentIdentity: 'root-1',
    });
    assert.deepEqual(root, { changed: false, removed: 0 });
    assert.deepEqual(store.metadataOf('proj').map((row) => row.identity).sort(), ['opaque-root-record', 'root-1']);
    assert.equal(await readFile(configPath, 'utf8'), before);
  });
});

test('D17 root object clear accepts only the rootToken namespace and preserves malformed history', async () => {
  await storeFixture([meta('root-1', '', 'root-valid'), meta('opaque-root-record', '', 'root-unprovable')], [], async (store, configPath) => {
    const before = await readFile(configPath, 'utf8');
    const wrongNamespace = await store.commitMetadataClear({
      projectId: 'proj', rootToken: 'root-1', path: '', identity: 'opaque-root-record',
    });
    assert.deepEqual(wrongNamespace, { changed: false });
    assert.equal(await readFile(configPath, 'utf8'), before);
    const exactRoot = await store.commitMetadataClear({
      projectId: 'proj', rootToken: 'root-1', path: '', identity: 'root-1',
    });
    assert.deepEqual(exactRoot, { changed: true });
    assert.deepEqual(store.metadataOf('proj').map((row) => row.identity), ['opaque-root-record']);
  });
});
test('D18 hidden refresh rebinds a proven different object after successful save', async () => {
  await storeFixture([], [hidden(safeT)], async (store) => {
    const result = await store.commitHiddenUpdate({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, expectIdentity: safeT,
    });
    assert.deepEqual(result, { changed: true, outcome: 'updated' });
    assert.equal(store.hiddenOf('proj')[0]?.identity, exactS);
  });
});

test('D19 metadata refresh rebinds a proven different object and preserves the existing record fields', async () => {
  await storeFixture([meta(safeT)], [], async (store) => {
    const result = await store.commitMetadataUpdateIdentity({
      projectId: 'proj', path: 'a.md', rootToken: 'root-1', identity: exactS, expectIdentity: safeT,
    });
    assert.deepEqual(result, { changed: true, outcome: 'updated' });
    const rows = store.metadataOf('proj');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.identity, exactS);
    assert.equal(rows[0]?.alias, 'history');
    assert.deepEqual(rows[0]?.tags, ['old']);
  });
});

test('D20 metadata edit for a proven different object creates a separate row without inheriting old fields', async () => {
  await storeFixture([meta(safeT)], [], async (store) => {
    const result = await store.commitMetadata({
      projectId: 'proj', rootToken: 'root-1', path: 'a.md', identity: exactS, alias: 'new-object',
    });
    assert.equal(result.changed, true);
    const rows = store.metadataOf('proj');
    assert.equal(rows.length, 2);
    const old = rows.find((row) => row.identity === safeT);
    const fresh = rows.find((row) => row.identity === exactS);
    assert.equal(old?.alias, 'history');
    assert.deepEqual(old?.tags, ['old']);
    assert.equal(fresh?.alias, 'new-object');
    assert.deepEqual(fresh?.tags, []);
  });
});
