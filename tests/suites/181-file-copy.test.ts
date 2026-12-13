import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, rename, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copyOrdinaryFile } from '../../packages/storage/copy-entry.ts';
import { createRootBoundary, rootTokenOf } from '../../packages/storage/path-safety.ts';
import { createLocalProvider } from '../../packages/storage/index.ts';

async function fixture(fn: (ctx: {
  root: string;
  bytes: Buffer;
  input: Parameters<typeof copyOrdinaryFile>[0];
}) => Promise<void>) {
  const root = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-copy-'));
  try {
    await mkdir(join(root, 'dest'));
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 9);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    await writeFile(join(root, 'source.bin'), bytes);
    const provider = createLocalProvider({ rootDir: root, providerId: 'local:copy-test' });
    const source = await provider.identityOf!('source.bin');
    const target = await provider.identityOf!('dest');
    assert.ok(source && target);
    await fn({ root, bytes, input: {
      boundary: createRootBoundary(root), rootToken: rootTokenOf(root),
      sourcePath: 'source.bin', targetParentDir: 'dest', targetName: 'target.bin',
      expectedIdentity: source, expectedTargetIdentity: target,
    } });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('CP04 chunked storage copy preserves exact bytes and leaves no staging artifact', async () => {
  await fixture(async ({ root, input, bytes }) => {
    const result = await copyOrdinaryFile(input);
    assert.equal(result.status, 'COPIED', JSON.stringify(result));
    if (result.status !== 'COPIED') return;
    assert.equal(result.contentSha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(await readFile(join(root, 'dest/target.bin')), bytes);
    assert.deepEqual(await readFile(join(root, 'source.bin')), bytes);
    assert.deepEqual(await readdir(join(root, 'dest')), ['target.bin']);
  });
});

test('CP05 racing destination creation is never overwritten; owned staging is removed', async () => {
  await fixture(async ({ root, input, bytes }) => {
    const result = await copyOrdinaryFile({ ...input, beforePublish: () => writeFile(join(root, 'dest/target.bin'), 'foreign') });
    assert.deepEqual(result, { status: 'REJECTED', errorCode: 'ERR_ENTRY_EXISTS' });
    assert.equal(await readFile(join(root, 'dest/target.bin'), 'utf8'), 'foreign');
    assert.deepEqual(await readFile(join(root, 'source.bin')), bytes);
    assert.deepEqual(await readdir(join(root, 'dest')), ['target.bin']);
  });
});

test('CP06 changed source bytes before publication are rejected and staging is removed', async () => {
  await fixture(async ({ root, input }) => {
    const result = await copyOrdinaryFile({ ...input, beforePublish: () => writeFile(join(root, 'source.bin'), 'external edit') });
    assert.deepEqual(result, { status: 'REJECTED', errorCode: 'ERR_ENTRY_SOURCE_CHANGED' });
    assert.deepEqual(await readdir(join(root, 'dest')), []);
    assert.equal(await readFile(join(root, 'source.bin'), 'utf8'), 'external edit');
  });
});

test('CP07 uncertain post-publication fault is UNKNOWN and never rolls back target', async () => {
  await fixture(async ({ root, input, bytes }) => {
    const result = await copyOrdinaryFile({ ...input, afterPublish: () => { throw Error('injected uncertainty'); } });
    assert.deepEqual(result, { status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN' });
    assert.deepEqual(await readFile(join(root, 'source.bin')), bytes);
    assert.deepEqual(await readFile(join(root, 'dest/target.bin')), bytes);
    assert.equal((await readdir(join(root, 'dest'))).filter(n=>n.startsWith('.ws-copy-')).length, 1);
  });
});

test('CP08 replacement target directory is not used and uncertain staging is preserved', async () => {
  await fixture(async ({ root, input, bytes }) => {
    const result = await copyOrdinaryFile({ ...input, beforePublish: async () => {
      await rename(join(root, 'dest'), join(root, 'old-dest'));
      await mkdir(join(root, 'dest'));
      await writeFile(join(root, 'dest/target.bin'), 'new parent');
    }});
    assert.deepEqual(result, { status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN' });
    assert.equal(await readFile(join(root, 'dest/target.bin'), 'utf8'), 'new parent');
    assert.deepEqual(await readdir(join(root, 'dest')), ['target.bin']);
    assert.equal((await readdir(join(root, 'old-dest'))).filter(n=>n.startsWith('.ws-copy-')).length, 1);
    assert.deepEqual(await readFile(join(root, 'source.bin')), bytes);
  });
});

test('CP09 refuses junction targets and missing target identity without mutation', async () => {
  await fixture(async ({ root, input }) => {
    await symlink(join(root, 'dest'), join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
    const denied = await copyOrdinaryFile({ ...input, targetParentDir: 'redirect' });
    assert.equal(denied.status, 'REJECTED');
    assert.deepEqual(await copyOrdinaryFile({ ...input, expectedTargetIdentity: null }), { status: 'REJECTED', errorCode: 'ERR_ENTRY_IDENTITY_UNVERIFIED' });
    assert.deepEqual(await readdir(join(root, 'dest')), []);
  });
});
