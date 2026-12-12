import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  LAYOUT_PRESETS_STORAGE_KEY,
  captureLayoutPresetShape,
  createLayoutPresetStore,
  instantiateLayoutPreset,
  type LayoutPresetShape,
  type LayoutPresetStorage,
} from '../../apps/shell/src/state/layout-presets.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { layoutPaneCount, validateLayoutTree } from '../../apps/shell/src/state/layout-tree.ts';
import type { WorkspaceState } from '../../apps/shell/src/state/types.ts';

class MemoryStorage implements LayoutPresetStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

const threePaneShape: LayoutPresetShape = {
  type: 'split', orientation: 'horizontal', ratio: 0.6,
  children: [
    { type: 'pane' },
    { type: 'split', orientation: 'vertical', ratio: 0.5, children: [{ type: 'pane' }, { type: 'pane' }] },
  ],
};

function stateWithDocument(): WorkspaceState {
  return workspaceReducer(INITIAL_STATE, {
    type: 'OPEN_TAB',
    tab: {
      docId: 'doc-a', projectId: null, path: 'private/a.md', title: 'a.md', extension: '.md',
      buffer: '# private draft', dirty: true, mode: 'demo', sessionId: 'session-private', viewId: 'view-a',
      baseVersion: null, revision: 1, documentState: 'DEMO', saving: false, lastStatus: null, errorCode: null,
    },
  });
}

test('WB-LAYOUT-01 capture stores only structure, not group/document/session identity', () => {
  const shape = captureLayoutPresetShape(INITIAL_STATE.layoutTree);
  assert.deepEqual(shape, { type: 'pane' });
  const serialized = JSON.stringify(shape);
  assert.doesNotMatch(serialized, /legacy-group|docId|sessionId|private|view-a/);
});

test('WB-LAYOUT-02 named presets survive store recreation and update by case-insensitive name', () => {
  const storage = new MemoryStorage();
  const first = createLayoutPresetStore(storage);
  assert.equal(first.save('工作布局', INITIAL_STATE.layoutTree).ok, true);
  assert.deepEqual(first.list(), [{ name: '工作布局', shape: { type: 'pane' } }]);
  const reloaded = createLayoutPresetStore(storage);
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.save('工作布局', { ...INITIAL_STATE.layoutTree, root: {
    type: 'split', nodeId: 'test-split', orientation: 'horizontal', ratio: 0.5,
    children: [
      { type: 'pane', nodeId: 'test-pane-1', groupId: 'test-group-1' },
      { type: 'pane', nodeId: 'test-pane-2', groupId: 'test-group-2' },
    ],
  } }).ok, true);
  assert.equal(createLayoutPresetStore(storage).list().length, 1);
  assert.equal(createLayoutPresetStore(storage).list()[0].shape.type, 'split');
});

test('WB-LAYOUT-03 invalid or corrupt storage fails closed and is never overwritten', () => {
  const storage = new MemoryStorage();
  const raw = JSON.stringify({ version: 2, presets: [] });
  storage.values.set(LAYOUT_PRESETS_STORAGE_KEY, raw);
  const store = createLayoutPresetStore(storage);
  assert.equal(store.available(), false);
  assert.deepEqual(store.list(), []);
  assert.equal(store.save('safe', INITIAL_STATE.layoutTree).ok, false);
  assert.equal(storage.getItem(LAYOUT_PRESETS_STORAGE_KEY), raw);
});

test('WB-LAYOUT-04 invalid names, excessive shapes and preset limits are rejected', () => {
  const storage = new MemoryStorage();
  const store = createLayoutPresetStore(storage);
  assert.equal(store.save('   ', INITIAL_STATE.layoutTree).ok, false);
  assert.equal(store.save('x'.repeat(33), INITIAL_STATE.layoutTree).ok, false);
  for (let i = 0; i < 12; i++) assert.equal(store.save('layout-' + i, INITIAL_STATE.layoutTree).ok, true);
  assert.deepEqual(store.save('layout-13', INITIAL_STATE.layoutTree), { ok: false, reason: 'limit' });
  assert.equal(store.remove('layout-0'), true);
  assert.equal(store.list().length, 11);
});

test('WB-LAYOUT-05 applying a shape reuses visible/dormant groups and creates only missing empty groups', () => {
  const state = stateWithDocument();
  const result = instantiateLayoutPreset(threePaneShape, state);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(layoutPaneCount(result.tree), 3);
  assert.equal(validateLayoutTree(result.tree), null);
  assert.equal(result.groupIds[0], 'legacy-group:primary');
  assert.equal(result.groupIds[1], 'legacy-group:secondary');
  assert.match(result.groupIds[2], /^group:[0-9]+$/);
});

test('WB-LAYOUT-06 reducer applies preset without changing tabs, instances or existing group membership', () => {
  const state = stateWithDocument();
  const result = instantiateLayoutPreset(threePaneShape, state);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const next = workspaceReducer(state, { type: 'APPLY_LAYOUT_PRESET', layoutTree: result.tree });
  assert.equal(layoutPaneCount(next.layoutTree), 3);
  assert.equal(next.tabs, state.tabs);
  assert.equal(next.viewInstances, state.viewInstances);
  assert.equal(next.viewGroups['legacy-group:primary'], state.viewGroups['legacy-group:primary']);
  assert.equal(next.viewGroups['legacy-group:secondary'], state.viewGroups['legacy-group:secondary']);
  assert.equal(next.tabs[0].buffer, '# private draft');
});

test('WB-LAYOUT-07 reducer rejects malformed trees without partially changing workspace state', () => {
  const state = stateWithDocument();
  const invalid = { version: 1, root: { type: 'pane', nodeId: 'x', groupId: 'g', docId: 'secret' } };
  const next = workspaceReducer(state, { type: 'APPLY_LAYOUT_PRESET', layoutTree: invalid as never });
  assert.equal(next, state);
});

test('WB-LAYOUT-08 toolbar exposes save/apply/delete named layout actions', () => {
  const source = readFileSync(new URL('../../apps/shell/src/components/DocumentToolbar.tsx', import.meta.url), 'utf8');
  assert.match(source, /保存当前布局方案/);
  assert.match(source, /applySavedLayoutPreset/);
  assert.match(source, /APPLY_LAYOUT_PRESET/);
  assert.match(source, /删除布局方案/);
  assert.match(source, /只保存窗格排列与分隔比例/);
});

test('WB-LAYOUT-09 resize separators have usable pointer hitboxes and visible hover indicators', () => {
  const shell = readFileSync(new URL('../../apps/shell/src/styles/shell.css', import.meta.url), 'utf8');
  const side = readFileSync(new URL('../../apps/shell/src/components/side-dock/side-dock.css', import.meta.url), 'utf8');
  const dock = readFileSync(new URL('../../apps/shell/src/components/dock/dock.css', import.meta.url), 'utf8');
  assert.match(shell, /\.side__resize[\s\S]*?width: 16px/);
  assert.match(side, /\.ws-side-dock__resize[\s\S]*?width:16px/);
  assert.match(dock, /\.ws-dock__resize[\s\S]*?flex: 0 0 10px/);
  assert.match(shell, /\.side__resize:hover::after/);
  assert.match(side, /\.ws-side-dock__resize:hover::after/);
  assert.match(dock, /\.ws-dock__resize:hover::after/);
});
