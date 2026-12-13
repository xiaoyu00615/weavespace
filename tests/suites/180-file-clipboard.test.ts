import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureFileClipboard, planFileClipboardPaste, clipboardAfterPaste,
  type ClipboardOperation, type FileClipboardEntry,
} from '../../apps/shell/src/state/file-clipboard.ts';
import type { StructureWorld } from '../../apps/shell/src/state/structure-ownership.ts';

const world: StructureWorld = { mode: 'live', workspaceMode: 'multi', workspaceKey: 'ws-a', epoch: 3 };
const source = {
  projectId: 'project-a', sourcePath: 'docs/file.bin', entryKind: 'file' as const,
  anchor: 'source-anchor', verification: 'verified' as const, world, sessionId: 1,
};
const target = {
  world, currentSource: { anchor: 'source-anchor', verification: 'verified' as const },
  targetProjectId: 'project-a', targetParentDir: 'assets',
  targetIdentity: { anchor: 'target-anchor', verification: 'verified' as const }, sessionId: 2,
};
function captured(operation: ClipboardOperation, over: Partial<Parameters<typeof captureFileClipboard>[1]> = {}): FileClipboardEntry {
  const result = captureFileClipboard(operation, { ...source, ...over });
  if (!result.ok) throw Error(result.reason);
  return result.entry;
}

test('CL01 captures immutable source identity without reading bytes or mutating workspace', () => {
  const entry = captured('copy');
  assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.source) && Object.isFrozen(entry.source.world));
  assert.equal(entry.source.anchor, 'source-anchor');
  assert.equal(captureFileClipboard('copy', { ...source, sourcePath: '../escape' }).ok, false);
  assert.equal(captureFileClipboard('copy', { ...source, anchor: null }).ok, false);
  assert.equal(captureFileClipboard('cut', { ...source, world: { ...world, mode: 'demo' } }).ok, false);
  assert.equal(captureFileClipboard('copy', { ...source, entryKind: 'directory' }).ok, false);
});

test('CL02 rechecks exact source/world and freezes explicitly chosen target', () => {
  const entry = captured('cut');
  const result = planFileClipboardPaste({ entry, ...target });
  if (!result.ok) throw Error(result.reason);
  assert.equal(result.plan.source.anchor, 'source-anchor');
  assert.equal(result.plan.source.sessionId, 2);
  assert.equal(entry.source.sessionId, 1);
  assert.equal(result.plan.targetAnchor, 'target-anchor');
  assert.ok(Object.isFrozen(result.plan) && Object.isFrozen(result.plan.source));
  assert.equal(planFileClipboardPaste({ entry, ...target, world: { ...world, epoch: 4 } }).ok, false);
  assert.equal(planFileClipboardPaste({ entry, ...target, currentSource: { ...target.currentSource, anchor: 'new-anchor' } }).ok, false);
  assert.equal(planFileClipboardPaste({ entry, ...target, targetProjectId: 'project-b' }).ok, false);
  assert.equal(planFileClipboardPaste({ entry, ...target, targetIdentity: { anchor: null, verification: 'unverified' } }).ok, false);
});

test('CL03 rejects same location, unsafe names, own descendants; copy can explicitly name a sibling', () => {
  const cut = captured('cut');
  const copy = captured('copy');
  assert.equal(planFileClipboardPaste({ entry: cut, ...target, targetParentDir: 'docs' }).ok, false);
  assert.equal(planFileClipboardPaste({ entry: cut, ...target, targetName: 'other.bin' }).ok, false);
  assert.equal(planFileClipboardPaste({ entry: copy, ...target, targetParentDir: 'docs' }).ok, false);
  assert.equal(planFileClipboardPaste({ entry: copy, ...target, targetParentDir: 'docs', targetName: 'file-copy.bin' }).ok, true);
  assert.equal(planFileClipboardPaste({ entry: copy, ...target, targetName: 'CON.bin' }).ok, false);
  assert.equal(planFileClipboardPaste({ entry: copy, ...target, targetParentDir: '../escape' }).ok, false);
  const folder = captured('cut', { sourcePath: 'docs', entryKind: 'directory' });
  assert.equal(planFileClipboardPaste({ entry: folder, ...target, targetParentDir: 'docs/nested' }).ok, false);
});

test('CL04 outcome ownership and unknown response do not permit implicit replay', () => {
  const cut = captured('cut');
  const copy = captured('copy');
  const newer = captured('cut');
  assert.equal(clipboardAfterPaste(cut, cut, 'APPLIED'), null);
  assert.equal(clipboardAfterPaste(cut, cut, 'REJECTED'), cut);
  assert.equal(clipboardAfterPaste(copy, copy, 'APPLIED'), copy);
  assert.equal(clipboardAfterPaste(copy, copy, 'UNKNOWN'), null);
  assert.equal(clipboardAfterPaste(newer, cut, 'APPLIED'), newer);
  assert.equal(clipboardAfterPaste(null, cut, 'UNKNOWN'), null);
});

import { treeCommandMatrix, treeKeyIntentOf, menuOrderOf } from '../../apps/shell/src/state/tree-commands.ts';

test('CL06 cut and paste share menu gating and tree-scoped keyboard intent', () => {
  const env = { supported: true, supportedExtensionCount: 1, cutPasteEnabled: true, clipboardProjectId: 'project-a' };
  const file = { origin: 'file' as const, projectId: 'project-a', nodePath: 'x.bin', entryKind: 'file' as const };
  const root = { origin: 'project-root' as const, projectId: 'project-a' };
  assert.deepEqual(treeCommandMatrix(file, env).cut, { visible: true, disabled: false });
  assert.deepEqual(treeCommandMatrix(root, env).paste, { visible: true, disabled: false });
  assert.equal(treeCommandMatrix(root, env).cut.visible, false);
  assert.equal(treeCommandMatrix({ ...root, projectId: 'project-b' }, env).paste.disabled, true);
  assert.equal(treeCommandMatrix(root, { ...env, clipboardProjectId: null }).paste.disabled, true);
  assert.equal(treeCommandMatrix(root, { ...env, supported: false }).paste.disabled, true);
  assert.equal(treeCommandMatrix({ ...file, origin: 'link', entryKind: 'link' }, env).paste.visible, false);
  assert.ok(menuOrderOf('project-root').includes('paste'));
  assert.ok(menuOrderOf('file').includes('cut'));
  const key = { hasTarget: true, inEditable: false, clipboardEnabled: true };
  assert.equal(treeKeyIntentOf({ ...key, key: 'x', ctrlKey: true }), 'cut');
  assert.equal(treeKeyIntentOf({ ...key, key: 'v', metaKey: true }), 'paste');
  assert.equal(treeKeyIntentOf({ ...key, key: 'v', ctrlKey: true, inEditable: true }), null);
  assert.equal(treeKeyIntentOf({ ...key, key: 'v', ctrlKey: true, altKey: true }), null);
  assert.equal(treeKeyIntentOf({ ...key, key: 'c', ctrlKey: true }), null);
  assert.equal(treeKeyIntentOf({ ...key, key: 'x' }), null);
});

import { createStructureRunner, type StructureSubmitInput } from '../../apps/shell/src/state/structure-change.ts';
import { applyCopyChangeWithOwnership, type StructureRefreshHost } from '../../apps/shell/src/state/structure-refresh.ts';
import type { StructureChangeOutcome } from '../../apps/shell/src/client/client-api.ts';

test('CL07 copy menu and keys explicitly enabled, directory copy remains unavailable', () => {
  const env = { supported: true, supportedExtensionCount: 1, cutPasteEnabled: true, copyEnabled: true, clipboardProjectId: 'project-a' };
  const file = { origin: 'file' as const, projectId: 'project-a', nodePath: 'x.bin', entryKind: 'file' as const };
  assert.deepEqual(treeCommandMatrix(file, env).copy, { visible: true, disabled: false });
  assert.equal(treeCommandMatrix({ ...file, origin: 'folder', entryKind: 'directory' }, env).copy.disabled, true);
  assert.equal(treeCommandMatrix({ ...file, origin: 'link', entryKind: 'link' }, env).copy.visible, false);
  assert.ok(menuOrderOf('file').includes('copy'));
  const key = { hasTarget: true, inEditable: false, clipboardEnabled: true, copyEnabled: true };
  assert.equal(treeKeyIntentOf({ ...key, key: 'c', ctrlKey: true }), 'copy');
  assert.equal(treeKeyIntentOf({ ...key, key: 'c', metaKey: true }), 'copy');
  assert.equal(treeKeyIntentOf({ ...key, key: 'c', ctrlKey: true, inEditable: true }), null);
});

const copyApplied = {
  status: 'APPLIED', projectId: 'project-a', sourcePath: 'docs/file.bin', targetPath: 'assets/file.bin',
  targetParentDir: 'assets', targetName: 'file.bin', entryKind: 'file', contentSha256: 'a'.repeat(64),
} as const;

test('CL08 copy runner never invokes move or relocation and uncertain results only check once', async () => {
  const calls: string[] = [];
  let outcome: StructureChangeOutcome = copyApplied;
  const runner = createStructureRunner({
    rename: async () => { throw Error('rename must not execute'); },
    move: async () => { throw Error('move must not execute'); },
    copy: async () => { calls.push('copy'); return outcome; },
    localBlockers: () => [],
    verifyIntent: () => null,
    checkLocations: async () => { calls.push('check'); return 'applied'; },
    onApplied: () => { calls.push('relocate'); },
    onCopied: () => { calls.push('copied'); },
    onNotice: () => { calls.push('notice'); },
  });
  const input: StructureSubmitInput = {
    kind: 'copy', projectId: 'project-a', sourcePath: 'docs/file.bin', targetParentDir: 'assets',
    targetName: 'file.bin', entryKind: 'file', intent: captured('copy').source, targetAnchor: 'a'.repeat(32),
  };
  assert.equal(await runner.submit(input), 'applied');
  assert.deepEqual(calls, ['copy','copied']);
  calls.length = 0;
  outcome = { status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN', message: 'unknown', httpStatus: 202,
    projectId: input.projectId, sourcePath: input.sourcePath, targetParentDir: input.targetParentDir, targetName: input.targetName };
  assert.equal(await runner.submit(input), 'unknown');
  assert.deepEqual(calls, ['copy','check','notice']);
  calls.length = 0;
  assert.equal(await runner.submit({ ...input, targetParentDir: 'docs' }), 'rejected');
  assert.deepEqual(calls, ['notice']);
});

test('CL09 copy refresh only touches target layer and discards stale workspace completion', async () => {
  const calls: string[] = [];
  let current = world;
  const host: StructureRefreshHost = {
    world: () => current, levels: () => ({}),
    invalidateLevel: (_project, dir) => { calls.push('invalidate:' + dir); },
    markStructureChanged: () => { calls.push('relocate'); },
    expandFolder: () => { calls.push('expand'); },
    load: async (_project, dir) => { calls.push('load:' + dir); return 'applied'; },
    notice: () => { calls.push('notice'); },
  };
  assert.equal(await applyCopyChangeWithOwnership({ start: world, outcome: copyApplied, host }), 'applied');
  assert.deepEqual(calls, ['invalidate:assets','load:assets','notice']);
  calls.length = 0; current = { ...world, epoch: 4 };
  assert.equal(await applyCopyChangeWithOwnership({ start: world, outcome: copyApplied, host }), 'stale');
  assert.deepEqual(calls, []);
});
