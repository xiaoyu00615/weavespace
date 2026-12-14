import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createEditQueue, flushLatest } from '../../apps/shell/src/client/edit-queue.ts';
import { captureEditSource, admitsEditSource, hostViewForEditSource, type EditSource } from '../../apps/shell/src/state/edit-source.ts';
import { dispatchEdit } from '../../apps/shell/src/state/edit-dispatch.ts';
import { createDocumentQueues, syncDraftForSave } from '../../apps/shell/src/state/doc-queues.ts';
import { planSplitLayout } from '../../apps/shell/src/state/layout-operations.ts';
import { instanceFor } from '../../apps/shell/src/state/workspace-view-instances.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../helpers/s11c-harness.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DocTab } from '../../apps/shell/src/state/types.ts';

const readShell = (file: string) => readFileSync(new URL(`../../apps/shell/src/${file}`, import.meta.url), 'utf8');

test('R403-01 keyboard focus in a pane also activates the group used by the toolbar', () => {
  const split = readShell('components/SplitWorkspace.tsx');
  assert.match(split, /<section[^>]+onPointerDown=\{focus\}[^>]+onFocus=\{focus\}/);
});

test('R403-02 editor and Save carry the source instance into their respective actions', () => {
  const view = readShell('components/DocumentViews.tsx');
  const hook = readShell('document-tools/useNativeEditorInput.ts');
  const input = readShell('document-tools/native-editor-input.ts');
  assert.match(view, /useNativeEditorInput\(docId, viewInstanceId\)/);
  assert.match(view, /\{\.\.\.input\}/);
  assert.match(hook, /captureEditSource\(s,docId,viewInstanceId\)/);
  assert.match(hook, /admitsEditSource\(s,docId,source,'edit'\)/);
  assert.match(hook, /actionsRef\.current\.editDoc\(docId,text,source\)/);
  assert.match(input, /port\.edit\(text,origin\.source\)/);
  assert.match(readShell('components/DocumentToolbar.tsx'), /actions\.saveTab\(activeTab\.docId, saveSource\)/);
});

test('R403-03 one serial queue coalesces text and provenance together', async () => {
  const first = { hostViewId: 'host:1' };
  const second = { hostViewId: 'host:2' };
  const third = { hostViewId: 'host:3' };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: unknown[] = [];
  const queue = createEditQueue<void, { hostViewId: string }>(async (text, source) => {
    calls.push([text, source]);
    if (text === 'one') await gate;
  });
  queue.schedule('one', first);
  queue.schedule('two', second);
  queue.schedule('three', third);
  assert.equal(calls.length, 1);
  release();
  assert.deepEqual(await queue.flush(), {ok: true, lastSynced: 'three'});
  assert.deepEqual(calls, [['one', first], ['three', third]]);
});

test('R403-04 no silent fallback on retry, but explicit Save can use its own source', async () => {
  const gone = { hostViewId: 'gone' };
  const save = { hostViewId: 'visible' };
  const calls: unknown[] = [];
  const queue = createEditQueue<void, { hostViewId: string }>(async (text, source) => {
    calls.push([text, source]);
    if (source !== save) throw new Error('Source unavailable');
  });
  queue.schedule('draft', gone);
  assert.equal((await flushLatest(queue, 'draft')).ok, false);
  assert.deepEqual(calls, [['draft', gone], ['draft', gone]]);
  assert.deepEqual(await flushLatest(queue, 'draft', save), {ok: true, lastSynced: 'draft'});
  assert.deepEqual(calls[2], ['draft', save]);
});


test('R403-05 admitted input follows its moved instance, not a new focus or stale pane handler', () => {
  const left = INITIAL_STATE.focusedGroupId;
  let state = workspaceReducer(INITIAL_STATE, {type: 'SET_MODE', mode: 'live'});
  const plan = planSplitLayout(state, {groupId: left, orientation: 'horizontal'});
  assert.ok(plan.ok);
  state = workspaceReducer(state, plan.action);
  const right = plan.action.newGroupId;
  const tab: DocTab = {
    docId:'doc', projectId:null, path:'a.md', title:'a', extension:'.md', mode:'live',
    sessionId:'session', viewId:'view', buffer:'', dirty:false, documentState:'CLEAN',
    baseVersion:null, revision:0, saving:false, lastStatus:null, errorCode:null,
  };
  state = workspaceReducer(state, {type:'OPEN_VIEW_INSTANCE', tab, groupId:left, viewInstanceId:'vi:origin', hostViewId:'view'});
  state = workspaceReducer(state, {type:'SET_GROUP_MODE', groupId:left, mode:'editor'});
  const source = captureEditSource(state, 'doc', 'vi:origin');
  assert.ok(source);
  assert.ok(admitsEditSource(state, 'doc', source, 'edit'));
  state = workspaceReducer(state, {type:'MOVE_GROUP_TAB', source:{
    viewInstanceId:'vi:origin', docId:'doc', groupId:left, hostViewId:'view',
    workspaceKey:state.workspaceKey, mode:'live',
  }, toGroupId:right, beforeViewInstanceId:null});
  state = workspaceReducer(state, {type:'FOCUS_GROUP', groupId:left});
  assert.equal(state.viewInstances['vi:origin'].groupId, right);
  assert.equal(hostViewForEditSource(state, 'doc', source), 'view');
  assert.equal(admitsEditSource(state, 'doc', source, 'edit'), false);
  assert.equal(admitsEditSource(state, 'doc', source, 'save'), false);
  assert.equal(hostViewForEditSource({...state, workspaceKey:'another-workspace'}, 'doc', source), null);
  assert.equal(hostViewForEditSource({...state, docLifecycle:{doc:99}}, 'doc', source), null);
  const rebound = {...state, viewInstances:{...state.viewInstances,
    'vi:origin':{...state.viewInstances['vi:origin'], hostViewId:'different-host'}}};
  assert.equal(hostViewForEditSource(rebound, 'doc', source), null);
  assert.equal(hostViewForEditSource(state, 'other-doc', source), null);
  const hidden = workspaceReducer(state, {type:'COLLAPSE_GROUP', groupId:right});
  assert.equal(hostViewForEditSource(hidden, 'doc', source), null);
});

test('R403-06 real Host: collapsed origin does not borrow a sibling; explicit save writes only the chosen file', async () => {
  const roots = await makeRoots('ws-r403-');
  const host = await startHost(roots, 'legacy');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    const left = h.state.focusedGroupId;
    const plan = planSplitLayout(h.state, {groupId:left, orientation:'horizontal'});
    assert.ok(plan.ok);
    const right = plan.action.newGroupId;
    h.dispatch(plan.action);
    h.dispatch({type:'FOCUS_GROUP', groupId:left});
    assert.ok((await h.opener.openNode(nodeOf('n1.md', null), null)).ok);
    assert.ok((await h.opener.openNode(nodeOf('a.md', null), null)).ok);
    const target = h.state.tabs.find(t => t.path === 'a.md');
    assert.ok(target?.sessionId && target.baseVersion);
    await h.wiring.openInGroup(target.docId, right);
    h.dispatch({type:'SET_GROUP_MODE', groupId:right, mode:'editor'});
    const leftView = instanceFor(h.state.viewInstances, left, target.docId);
    const rightView = instanceFor(h.state.viewInstances, right, target.docId);
    assert.ok(leftView?.hostViewId && rightView?.hostViewId);
    const fromRight = captureEditSource(h.state, target.docId, rightView.viewInstanceId);
    assert.ok(fromRight && admitsEditSource(h.state, target.docId, fromRight, 'edit'));
    const docId = target.docId;
    const sessionId = target.sessionId;
    const lifecycle = h.state.docLifecycle[docId];
    const beforeB = await readFile(join(roots.rootA, 'n1.md'));
    const calls: Array<{text:string; view:string | null}> = [];
    const queues = createDocumentQueues<EditSource>();
    let pauseFirst = true;
    const create = () => createEditQueue<void, EditSource>(async (text, source) => {
      assert.ok(source);
      const exact = () => hostViewForEditSource(h.state, docId, source);
      await dispatchEdit({
        docId, sessionId, projectId:null, lifecycle,
        tab:() => h.state.tabs.find(t => t.docId === docId) ?? null,
        lifecycleNow:() => h.state.docLifecycle[docId],
        resolveViewId: async () => {
          const selected = exact();
          if (pauseFirst) {
            pauseFirst = false;
            h.dispatch({type:'COLLAPSE_GROUP', groupId:right});
          }
          return selected;
        },
        isViewUsable: view => exact() === view && h.viewActions.isHostViewUsable(docId, view),
        beginViewUse: view => h.arbiter.beginViewUse(docId, view),
        endViewUse: lease => h.arbiter.endViewUse(lease),
        applyEdit: (session, body, expected, view) => {
          calls.push({text:body, view});
          return h.inner.applyEdit(session, body, expected, view);
        },
      }, text);
    });
    const draft = 'R403 synthetic newest draft\n';
    const queue = queues.ensure(docId, lifecycle, create);
    h.dispatch({type:'EDIT_DOC', docId, text:draft});
    queue.schedule(draft, fromRight);
    assert.equal((await queue.flush()).ok, false);
    assert.deepEqual(calls, []);
    assert.equal(h.state.tabs.find(t => t.docId === docId)?.buffer, draft);
    h.dispatch({type:'FOCUS_GROUP', groupId:left});
    const saveFromLeft = captureEditSource(h.state, docId, leftView.viewInstanceId);
    assert.ok(saveFromLeft && admitsEditSource(h.state, docId, saveFromLeft, 'save'));
    const synced = await syncDraftForSave({queues, docId, lifecycle, dirty:true, buffer:draft, create, source:saveFromLeft});
    assert.deepEqual(synced.result, {ok:true, lastSynced:draft});
    assert.equal(queues.size(), 1);
    assert.deepEqual(calls, [{text:draft, view:leftView.hostViewId}]);
    const result = await h.inner.saveDocument(sessionId, target.baseVersion, leftView.hostViewId);
    assert.equal(result.status, 'COMMITTED');
    assert.equal(await readFile(join(roots.rootA, 'a.md'), 'utf8'), draft);
    assert.deepEqual(await readFile(join(roots.rootA, 'n1.md')), beforeB);
  } finally {
    await host.close();
  }
});
