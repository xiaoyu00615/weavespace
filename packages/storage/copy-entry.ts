/**
 * HF-06-03B: byte-preserving, no-clobber ordinary-file copy.
 * Stage on the destination volume, then publish using link (never rename over an
 * existing path). The new file is independent of the source inode.
 * Node path-based syscalls cannot eliminate the last external rename race.
 * Any unprovable post-write state is UNKNOWN; never delete a foreign path.
 */
import { createHash, randomUUID } from 'node:crypto';
import { link, open, unlink, type FileHandle } from 'node:fs/promises';
import type { ErrorCode } from '../contracts/errors.ts';
import { entryRelativePath, isReservedPath, sameEntryPath, validateEntryName, validateEntryPath, validateParentDir } from './entry-name.ts';
import { assertRootContinuity, isUntrustedResolution, mapStorageError, resolveInBoundary, type RootBoundary } from './path-safety.ts';
import { readHandleIdentity, readPathIdentity, sameExactIdentity, sizeAsNumber, type IdentityReadResult } from './exact-identity-reader.ts';
import { matchRecord, parseStoredIdentity, type ExactEntryIdentity } from './exact-identity.ts';

export type CopyEntryResult =
  | { status: 'COPIED'; sourcePath: string; targetPath: string; kind: 'file'; contentSha256: string }
  | { status: 'REJECTED'; errorCode: ErrorCode }
  | { status: 'UNKNOWN'; errorCode: 'ERR_OUTCOME_UNKNOWN' };

type Known = Extract<IdentityReadResult, { ok: true }>;
const reject = (errorCode: ErrorCode): CopyEntryResult => ({ status: 'REJECTED', errorCode });
const unknown = (): CopyEntryResult => ({ status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN' });
function fail(errorCode: ErrorCode): never { throw Object.assign(new Error(errorCode), { errorCode }); }
function codeOf(error: unknown): ErrorCode {
  const code = (error as { errorCode?: ErrorCode } | null)?.errorCode;
  if (code) return code;
  if ((error as { code?: string } | null)?.code === 'EEXIST') return 'ERR_ENTRY_EXISTS';
  return mapStorageError(error);
}
function known(read: IdentityReadResult): Known {
  if (read.ok) return read;
  fail(read.reason === 'not-found' ? 'ERR_RESOURCE_NOT_FOUND' :
    read.reason === 'permission' ? 'ERR_PERMISSION_DENIED' : 'ERR_ENTRY_IDENTITY_UNVERIFIED');
}
function matches(record: string, id: ExactEntryIdentity): boolean {
  return matchRecord(parseStoredIdentity(record), id).kind === 'match';
}
function unchanged(now: Known, before: Known): boolean {
  return now.stats.isFile() && !now.stats.isSymbolicLink() && now.stats.nlink === 1n &&
    sameExactIdentity(now.identity, before.identity) && now.stats.size === before.stats.size &&
    now.stats.mtimeNs === before.stats.mtimeNs && now.stats.ctimeNs === before.stats.ctimeNs;
}
const CHUNK = 1024 * 1024;
async function hashHandle(handle: FileHandle, size: number): Promise<string> {
  const hash = createHash('sha256');
  const buf = Buffer.alloc(CHUNK);
  for (let pos = 0; pos < size;) {
    const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - pos), pos);
    if (!bytesRead) fail('ERR_STORAGE_IO');
    hash.update(buf.subarray(0, bytesRead));
    pos += bytesRead;
  }
  return hash.digest('hex');
}

export async function copyOrdinaryFile(input: {
  boundary: RootBoundary; rootToken: string | null;
  sourcePath: string; targetParentDir: string; targetName: string;
  expectedIdentity: string; expectedTargetIdentity: string | null;
  /** Deterministic fault seams, not exposed in HTTP. */
  beforePublish?: () => void | Promise<void>;
  afterPublish?: () => void | Promise<void>;
}): Promise<CopyEntryResult> {
  const { boundary, rootToken } = input;
  const src = validateEntryPath(input.sourcePath);
  const dir = validateParentDir(input.targetParentDir);
  const name = validateEntryName(input.targetName);
  if (!src.ok) return reject(src.errorCode);
  if (!dir.ok) return reject(dir.errorCode);
  if (!name.ok) return reject(name.errorCode);
  const target = entryRelativePath(dir.value, name.value);
  if (isReservedPath(src.value) || isReservedPath(target)) return reject('ERR_PATH_RESERVED');
  if (sameEntryPath(src.value, target)) return reject('ERR_ENTRY_EXISTS');
  if (!rootToken || !input.expectedIdentity || (dir.value !== '' && !input.expectedTargetIdentity)) return reject('ERR_ENTRY_IDENTITY_UNVERIFIED');

  const parentRel = dir.value || '.';
  const stageRel = entryRelativePath(dir.value, '.ws-copy-' + randomUUID() + '.tmp');
  const checked = (rel: string): string => {
    assertRootContinuity(boundary, rootToken);
    const p = resolveInBoundary(boundary, rel);
    if (!p.ok) fail(p.errorCode);
    return p.absolutePath;
  };
  let sourceHandle: FileHandle | undefined;
  let stageHandle: FileHandle | undefined;
  let targetHandle: FileHandle | undefined;
  let stageIdentity: ExactEntryIdentity | undefined;
  let stageCreated = false;
  let published = false;
  let parent: Known | undefined;
  let stageAbs = '';
  let targetAbs = '';
  let result: CopyEntryResult = unknown();

  const verifyParent = async () => {
    const abs = checked(parentRel);
    const now = known(await readPathIdentity(abs));
    if (!parent || !now.stats.isDirectory() || now.stats.isSymbolicLink() ||
        isUntrustedResolution(abs) || !sameExactIdentity(parent.identity, now.identity)) fail('ERR_ENTRY_TARGET_CHANGED');
    checked(parentRel);
  };
  const verifyStage = async (nlink: bigint): Promise<Known> => {
    await verifyParent();
    const abs = checked(stageRel);
    const read = known(await readPathIdentity(abs));
    if (!stageIdentity || abs !== stageAbs || !read.stats.isFile() || read.stats.isSymbolicLink() ||
        read.stats.nlink !== nlink || !sameExactIdentity(stageIdentity, read.identity)) fail('ERR_ENTRY_TARGET_CHANGED');
    return read;
  };
  const cleanup = async (nlink: bigint): Promise<boolean> => {
    try {
      await verifyStage(nlink);
      await unlink(stageAbs);
      await verifyParent();
      const absent = await readPathIdentity(stageAbs);
      return !absent.ok && absent.reason === 'not-found';
    } catch { return false; }
  };
  try {
    const sourceAbs = checked(src.value);
    const first = known(await readPathIdentity(sourceAbs));
    if (!first.stats.isFile() || first.stats.isSymbolicLink() || first.stats.nlink !== 1n ||
        isUntrustedResolution(sourceAbs)) fail('ERR_ENTRY_SOURCE_INVALID');
    if (!matches(input.expectedIdentity, first.identity)) fail('ERR_ENTRY_SOURCE_CHANGED');
    const size = sizeAsNumber(first.stats);
    if (size === null) fail('ERR_STORAGE_IO');
    const parentAbs = checked(parentRel);
    parent = known(await readPathIdentity(parentAbs));
    if (!parent.stats.isDirectory() || parent.stats.isSymbolicLink() || isUntrustedResolution(parentAbs)) fail('ERR_ENTRY_PARENT_INVALID');
    if (input.expectedTargetIdentity !== null && !matches(input.expectedTargetIdentity, parent.identity)) fail('ERR_ENTRY_TARGET_CHANGED');
    targetAbs = checked(target);
    const collision = await readPathIdentity(targetAbs);
    if (collision.ok) fail('ERR_ENTRY_EXISTS');
    if (collision.reason !== 'not-found') known(collision);
    sourceHandle = await open(sourceAbs, 'r');
    const verifySource = async () => {
      checked(src.value);
      const path = known(await readPathIdentity(sourceAbs));
      const held = known(await readHandleIdentity(sourceHandle!));
      if (!unchanged(path, first) || !unchanged(held, first) || isUntrustedResolution(sourceAbs)) fail('ERR_ENTRY_SOURCE_CHANGED');
      checked(src.value);
    };
    await verifySource();
    await verifyParent();
    stageAbs = checked(stageRel);
    stageHandle = await open(stageAbs, 'wx+', 0o600);
    stageCreated = true;
    const staged = known(await readHandleIdentity(stageHandle));
    stageIdentity = staged.identity;
    await verifyStage(1n);
    const hash = createHash('sha256');
    const buf = Buffer.alloc(CHUNK);
    for (let pos = 0; pos < size;) {
      const { bytesRead } = await sourceHandle.read(buf, 0, Math.min(buf.length, size - pos), pos);
      if (!bytesRead) fail('ERR_ENTRY_SOURCE_CHANGED');
      hash.update(buf.subarray(0, bytesRead));
      for (let written = 0; written < bytesRead;) {
        const out = await stageHandle.write(buf, written, bytesRead - written, pos + written);
        if (!out.bytesWritten) fail('ERR_STORAGE_IO');
        written += out.bytesWritten;
      }
      pos += bytesRead;
    }
    await stageHandle.sync();
    const digest = hash.digest('hex');
    const complete = known(await readHandleIdentity(stageHandle));
    if (complete.stats.size !== first.stats.size || await hashHandle(stageHandle, size) !== digest) fail('ERR_STORAGE_IO');
    const verifiedStage = await verifyStage(1n);
    if (!unchanged(verifiedStage, complete)) fail('ERR_ENTRY_TARGET_CHANGED');
    await stageHandle.close(); stageHandle = undefined;
    await input.beforePublish?.();
    await verifySource();
    const ready = await verifyStage(1n);
    if (!unchanged(ready, complete)) fail('ERR_ENTRY_TARGET_CHANGED');
    checked(target);
    // Atomic no-replace publication; no fallback to copyFile/rename/delete on unsupported filesystems.
    await link(stageAbs, targetAbs);
    published = true;
    await input.afterPublish?.();
    await verifyStage(2n);
    targetHandle = await open(checked(target), 'r');
    const copied = known(await readHandleIdentity(targetHandle));
    if (!sameExactIdentity(copied.identity, stageIdentity) || copied.stats.size !== first.stats.size ||
        await hashHandle(targetHandle, size) !== digest) fail('ERR_STORAGE_IO');
    await targetHandle.close(); targetHandle = undefined;
    await verifySource();
    if (!await cleanup(2n)) fail('ERR_STORAGE_IO');
    stageCreated = false;
    await verifyParent();
    const final = known(await readPathIdentity(checked(target)));
    if (!final.stats.isFile() || final.stats.nlink !== 1n || !sameExactIdentity(final.identity, stageIdentity) ||
        final.stats.size !== first.stats.size || final.stats.mtimeNs !== copied.stats.mtimeNs) fail('ERR_ENTRY_TARGET_CHANGED');
    await verifySource();
    result = { status: 'COPIED', sourcePath: src.value, targetPath: target, kind: 'file', contentSha256: digest };
  } catch (error) {
    result = published ? unknown() : reject(codeOf(error));
  } finally {
    for (const handle of [stageHandle, targetHandle, sourceHandle]) {
      if (handle) try { await handle.close(); } catch { result = stageCreated || published ? unknown() : reject('ERR_STORAGE_IO'); }
    }
    if (stageCreated && !published) {
      if (!await cleanup(1n)) result = unknown();
    }
    // After publication, retain uncertain artifacts for explicit inspection; never auto-delete the destination.
  }
  return result;
}
