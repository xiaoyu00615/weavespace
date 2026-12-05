import assert from 'node:assert/strict';
import { lstatSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rootTokenOf, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { type ExactEntryIdentity } from '../../packages/storage/exact-identity.ts';
import { legacyIdentityText } from '../../packages/storage/exact-identity-reader.ts';
import { createShellServer } from '../../apps/server/src/server.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { CONFIG_FILE } from '../../apps/server/src/store/index.ts';
import { parseConfig, serializeConfig, type ConfigMetadataEntry } from '../../apps/server/src/store/config.ts';

const synthetic = { dev: 42n, ino: 12345n };
const legacy = legacyIdentityText(synthetic);
const stamp = '2026-12-05T00:00:00.000Z';
const key = (value: ExactEntryIdentity) => `${value.dev}:${value.ino}`;
const actual = (path: string): ExactEntryIdentity => {
  const stat = lstatSync(path, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
};

test('Host structure move migrates a legacy-safe metadata key against exact Provider identity', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ws-02b-c-migration-'));
  const root = join(base, 'root');
  const storeDir = join(base, 'store');
  await mkdir(root);
  await mkdir(storeDir);
  await writeFile(join(root, 'a.md'), 'AAAA');
  await writeFile(join(root, 'b.md'), 'BBBB');
  const rootToken = rootTokenOf(root);
  const mapping = new Map<string, ExactEntryIdentity>();
  mapping.set(key(actual(join(root, 'a.md'))), synthetic);
  const faults: StorageFaultHooks = {
    identityReadForTest(_path, observed) {
      return mapping.get(key(observed)) ?? observed;
    },
  };
  const record: ConfigMetadataEntry = {
    projectId: 'proj', rootToken, path: 'a.md', identity: legacy,
    alias: 'legacy-alias', tags: ['kept'], updatedAt: stamp,
  };
  await writeFile(join(storeDir, CONFIG_FILE), serializeConfig({
    version: 5, commitSeq: 0, issuedIds: ['proj'], revoked: [],
    projects: [{ projectId: 'proj', name: 'proj', rootDir: root, canonicalRoot: root,
      rootToken, grantedAt: stamp, grantSource: 'os-dialog' }],
    hidden: [], trash: [], metadata: [record],
  }));

  const server = await createShellServer({
    port: 0,
    managedStore: { dir: storeDir, picker: createFakePicker([]) },
    managedProviderFaults: faults,
  });
  try {
    const auth = await fetch(server.url + '/api/session-token', { signal: AbortSignal.timeout(5000) });
    assert.equal(auth.status, 200);
    const { token } = await auth.json() as { token: string };
    assert.ok(token);
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(server.url + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-ws-token': token, origin: server.url, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(5000),
      });
      return { status: response.status, body: await response.json() as any };
    };
    const tree = await request('/api/tree?projectId=proj');
    assert.equal(tree.status, 200);
    const anchor = tree.body.anchors['a.md'];
    assert.match(anchor, /^[0-9a-f]{32}$/);
    const moved = await request('/api/files/rename', {
      projectId: 'proj', sourcePath: 'a.md', name: 'moved.md', sourceAnchor: anchor,
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.status, 'APPLIED');
    assert.equal(moved.body.metadataMigration, 'moved');
    assert.equal(existsSync(join(root, 'moved.md')), true);
    assert.equal(existsSync(join(root, 'a.md')), false);
    const parsed = parseConfig(await readFile(join(storeDir, CONFIG_FILE), 'utf8'));
    assert.ok(parsed);
    const rows = parsed.state.metadata.filter((entry) => entry.projectId === 'proj');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.path, 'moved.md');
    assert.equal(rows[0]?.identity, legacy, 'raw historical Store key must remain byte-for-byte unchanged');
    assert.equal(rows[0]?.alias, 'legacy-alias');
    assert.deepEqual(rows[0]?.tags, ['kept']);
  } finally {
    await server.close();
    await rm(base, { recursive: true, force: true });
  }
});
