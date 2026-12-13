import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { saveBeforeClose } from '../../apps/shell/src/state/close-save-confirm.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import type { WorkspaceState } from '../../apps/shell/src/state/types.ts';

function liveDirtyState(): WorkspaceState {
  let state = workspaceReducer(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' });
  state = workspaceReducer(state, {
    type: 'OPEN_TAB',
    tab: {
      docId: 'doc-a', projectId: null, path: 'a.md', title: 'a.md', extension: '.md',
      buffer: '# draft', dirty: true, mode: 'live', sessionId: 'session-a', viewId: 'view-a',
      baseVersion: 'v1', revision: 1, documentState: 'EDITING_DIRTY', saving: false,
      lastStatus: null, errorCode: null,
    },
  });
  return state;
}

test('WB-CLOSE-01 cancel keeps the live draft and never invokes save', async () => {
  let state = liveDirtyState();
  let saves = 0;
  const outcome = await saveBeforeClose({
    docId: 'doc-a', expectedLifecycle: state.docLifecycle['doc-a'] ?? 0,
    getState: () => state, confirm: () => false,
    save: async () => { saves += 1; },
  });
  assert.equal(outcome, 'dismissed');
  assert.equal(saves, 0);
  assert.equal(state.tabs[0].dirty, true);
  assert.equal(state.tabs[0].buffer, '# draft');
});

test('WB-CLOSE-02 close may proceed only after an explicit committed save', async () => {
  let state = liveDirtyState();
  let confirms = 0;
  const outcome = await saveBeforeClose({
    docId: 'doc-a', expectedLifecycle: state.docLifecycle['doc-a'] ?? 0,
    getState: () => state, confirm: () => { confirms += 1; return true; },
    save: async () => {
      state = workspaceReducer(state, {
        type: 'SAVE_RESULT', docId: 'doc-a', status: 'COMMITTED', errorCode: null,
        dirty: false, documentState: 'CLEAN', baseVersion: 'v2', revision: 2, notice: 'saved',
      });
    },
  });
  assert.equal(confirms, 1);
  assert.equal(outcome, 'saved');
  assert.equal(state.tabs[0].dirty, false);
  assert.equal(state.tabs[0].lastStatus, 'COMMITTED');
});

test('WB-CLOSE-03 resolved save that leaves dirty content cannot authorize close', async () => {
  let state = liveDirtyState();
  const outcome = await saveBeforeClose({
    docId: 'doc-a', expectedLifecycle: state.docLifecycle['doc-a'] ?? 0,
    getState: () => state, confirm: () => true,
    save: async () => undefined,
  });
  assert.equal(outcome, 'blocked');
  assert.equal(state.tabs[0].dirty, true);
});

test('WB-CLOSE-04 lifecycle change during save is stale and cannot authorize closing a replacement', async () => {
  let state = liveDirtyState();
  const expectedLifecycle = state.docLifecycle['doc-a'] ?? 0;
  const outcome = await saveBeforeClose({
    docId: 'doc-a', expectedLifecycle,
    getState: () => state, confirm: () => true,
    save: async () => {
      state = { ...state, docLifecycle: { ...state.docLifecycle, 'doc-a': expectedLifecycle + 1 } };
    },
  });
  assert.equal(outcome, 'stale');
});

test('WB-CLOSE-05 save exceptions fail closed and preserve the draft', async () => {
  let state = liveDirtyState();
  const outcome = await saveBeforeClose({
    docId: 'doc-a', expectedLifecycle: state.docLifecycle['doc-a'] ?? 0,
    getState: () => state, confirm: () => true,
    save: async () => { throw new Error('save failed'); },
  });
  assert.equal(outcome, 'blocked');
  assert.equal(state.tabs[0].dirty, true);
});

test('WB-CLOSE-06 both document-close entry points require confirmed save before live dirty close', () => {
  const source = readFileSync(new URL('../../apps/shell/src/state/DocumentActionsContext.tsx', import.meta.url), 'utf8');
  assert.match(source, /async closeTab\(docId: string\)[\s\S]*?saveBeforeClose\([\s\S]*?save: \(\) => this\.saveTab\(docId\)/);
  assert.match(source, /async closeView\(viewInstanceId: string\)[\s\S]*?saveBeforeClose\([\s\S]*?save: \(\) => this\.saveTab\(target\.docId\)/);
  assert.match(source, /closeDocumentFlow\(docId, expectedLifecycle\)/);
  assert.match(source, /instancesOfDoc\(before\.viewInstances, target\.docId\)\.length === 1/);
  assert.match(source, /closeViewInOrder\(/);
});
