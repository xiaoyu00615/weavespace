import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activateDocumentInGroup } from '../../apps/shell/src/state/group-tabs.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../helpers/s11c-harness.ts';
import { groupTabAfterAnchor, planGroupTabKeyMove } from '../../apps/shell/src/state/group-tab-move.ts';
import { planSplitLayout } from '../../apps/shell/src/state/layout-operations.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { allocateViewInstanceId, instanceFor, viewInstanceIdOf, viewInstanceProblems } from '../../apps/shell/src/state/workspace-view-instances.ts';
import { isLegacySnapshotWritable } from '../../apps/shell/src/state/workspace-persistence.ts';
import type { DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';

const left = INITIAL_STATE.focusedGroupId;
const tab = (docId: string, hostViewId: string | null = `host:${docId}`): DocTab => ({
  docId, path: docId + '.md', title: docId, projectId: null, extension: '.md', mode: 'live',
  sessionId: `session:${docId}`, viewId: hostViewId, buffer: `edited ${docId}`, dirty: true,
  documentState: 'EDITING_DIRTY', baseVersion: 'sha256:original', revision: 7,
  saving: false, lastStatus: null, errorCode: null,
});
function open(state: WorkspaceState, groupId: string, docId: string, hostViewId?: string | null) {
  const t = tab(docId, hostViewId);
  return workspaceReducer(state, {type:'OPEN_VIEW_INSTANCE', tab:t, groupId, viewInstanceId:allocateViewInstanceId(state.viewInstances,groupId,docId), hostViewId:t.viewId});
}
function fixture() {
  const initial = workspaceReducer(INITIAL_STATE, {type:'SET_MODE',mode:'live'});
  const plan = planSplitLayout(initial, {groupId:left,orientation:'horizontal'});
  assert.ok(plan.ok);
  const right = plan.action.newGroupId;
  const grid = workspaceReducer(initial, plan.action);
  const state = open(open(open(grid, left, 'first'), left, 'second'), right, 'third');
  return {state, grid, right};
}
function move(state: WorkspaceState, docId: string, from: string, to: string, before: string | null = null) {
  const source = instanceFor(state.viewInstances, from, docId)!;
  const target = before === null ? null : instanceFor(state.viewInstances, to, before)!;
  return {
    type:'MOVE_GROUP_TAB',
    source:{viewInstanceId:source.viewInstanceId, docId, groupId:from, hostViewId:source.hostViewId, workspaceKey:state.workspaceKey, mode:state.mode},
    toGroupId:to, beforeViewInstanceId:target?.viewInstanceId ?? null,
  } as const;
}
const reduceMove = (s: WorkspaceState, m: ReturnType<typeof move>) => workspaceReducer(s, m as WorkspaceAction);
const ids = (s: WorkspaceState, g: string) => s.viewGroups[g].viewInstanceIds.map(i => s.viewInstances[i].docId);

test('R402-01 same group reorders instances without activation, binding, or document rewrites', () => {
  const {state,right}=fixture();
  const after=reduceMove(state,move(state,'second',left,left,'first'));
  assert.deepEqual(ids(after,left),['second','first']);
  assert.equal(after.viewGroups[left].activeViewInstanceId,state.viewGroups[left].activeViewInstanceId);
  assert.equal(after.viewGroups[right],state.viewGroups[right]);
  assert.equal(after.focusedGroupId,state.focusedGroupId);
  assert.equal(after.tabs,state.tabs);
  assert.equal(after.viewInstances,state.viewInstances);
});

test('R402-02 cross group retains the actual instance and dirty document, and activates destination', () => {
  const {state,right}=fixture();
  const installed=instanceFor(state.viewInstances,left,'second')!;
  const after=reduceMove(state,move(state,'second',left,right,'third'));
  assert.deepEqual(ids(after,left),['first']);
  assert.deepEqual(ids(after,right),['second','third']);
  assert.equal(after.viewGroups[right].activeViewInstanceId,installed.viewInstanceId);
  assert.equal(after.focusedGroupId,right);
  assert.equal(after.viewGroups[left].activeViewInstanceId,instanceFor(after.viewInstances,left,'first')!.viewInstanceId);
  assert.deepEqual(after.viewInstances[installed.viewInstanceId],{...installed,groupId:right});
  assert.equal(after.tabs,state.tabs);
  assert.equal(after.retiredViewIds,state.retiredViewIds);
  assert.equal(after.layoutTree,state.layoutTree);
  assert.equal(isLegacySnapshotWritable(after),false);
  assert.deepEqual(viewInstanceProblems(after.viewInstances),[]);
});

test('R402-03 empty pane works and reopening the origin never aliases the moved instance', () => {
  const {grid,right}=fixture();
  const state=open(grid,left,'first');
  const moved=reduceMove(state,move(state,'first',left,right));
  assert.deepEqual(ids(moved,left),[]);
  assert.equal(moved.viewGroups[left].activeViewInstanceId,null);
  assert.deepEqual(ids(moved,right),['first']);
  const reopened=open(moved,left,'first','other-view');
  assert.equal(instanceFor(reopened.viewInstances,right,'first')?.viewInstanceId,viewInstanceIdOf(left,'first'));
  assert.equal(instanceFor(reopened.viewInstances,right,'first')?.hostViewId,'host:first');
  assert.equal(instanceFor(reopened.viewInstances,left,'first')?.hostViewId,'other-view');
  assert.notEqual(instanceFor(reopened.viewInstances,left,'first')?.viewInstanceId,viewInstanceIdOf(left,'first'));
});

test('R402-04 stale source, removed target, stale anchor, duplicate doc and pending Live transfer are no-ops', () => {
  const {state,right}=fixture();
  const start=move(state,'first',left,right,'third');
  const hidden=workspaceReducer(state,{type:'COLLAPSE_GROUP',groupId:right});
  const changedKey=workspaceReducer(state,{type:'SET_WORKSPACE_KEY',workspaceKey:'different'});
  const duplicate=open(state,right,'first','other-view');
  const pending=open(state,left,'pending',null);
  for (const [original,action] of [
    [state,{...start,beforeViewInstanceId:'stale'}],
    [state,{...start,source:{...start.source,hostViewId:'stale'}}],
    [hidden,start],[changedKey,start],[duplicate,start],
    [pending,move(pending,'pending',left,right)],
    [state,move(state,'first',left,left,'first')],
  ] as const) assert.equal(reduceMove(original,action),original);
});


test('R402-05 real Host: move a dirty view with zero rebinding and reopen original group safely', async () => {
  const host=await startHost(await makeRoots('ws-r402-h05-'),'legacy');
  try {
    const h=makeHarness(host.url,new MemoryStorage());
    await h.bootLive();
    const split=planSplitLayout(h.state,{groupId:left,orientation:'horizontal'});
    assert.ok(split.ok);
    const right=split.action.newGroupId;
    h.dispatch(split.action);
    h.dispatch({type:'FOCUS_GROUP',groupId:left});
    assert.equal((await h.opener.openNode(nodeOf('a.md',null),null)).ok,true);
    const doc=h.state.tabs.find(t=>t.path==='a.md')!;
    const original=instanceFor(h.state.viewInstances,left,doc.docId)!;
    assert.ok(original.hostViewId);
    h.dispatch({type:'EDIT_DOC',docId:doc.docId,text:'unsaved in the editor'});
    const before=h.state;
    const count=h.calls.length;
    h.dispatch(move(before,doc.docId,left,right));
    assert.equal(h.calls.length,count);
    assert.equal(h.state.tabs,before.tabs);
    assert.equal(instanceFor(h.state.viewInstances,right,doc.docId)?.hostViewId,original.hostViewId);
    const reopened=await activateDocumentInGroup({
      getState:()=>h.state,
      dispatch:a=>h.dispatch(a),
      openInGroup:(docId,groupId,options)=>h.wiring.openInGroup(docId,groupId,options),
    },doc.docId,left);
    assert.deepEqual(reopened,{status:'bound',errorCode:null});
    const extra=instanceFor(h.state.viewInstances,left,doc.docId)!;
    assert.ok(extra.hostViewId);
    assert.notEqual(extra.hostViewId,original.hostViewId);
    assert.notEqual(extra.viewInstanceId,original.viewInstanceId);
    assert.equal(h.state.tabs.find(t=>t.docId===doc.docId)?.buffer,'unsaved in the editor');
    assert.equal(h.state.tabs.find(t=>t.docId===doc.docId)?.dirty,true);
    assert.equal(h.callCount('openDocument'),2);
    assert.equal(h.callCount('closeDocument'),0);
  } finally {
    await host.close();
  }
});


test('R402-06 keyboard commands use group order and stop at pane and tab edges', () => {
  const {state,right}=fixture();
  const leftFirst=move(state,'first',left,right).source;
  const leftSecond=move(state,'second',left,right).source;
  assert.equal(planGroupTabKeyMove(state,leftFirst,'ArrowLeft'),null);
  assert.equal(planGroupTabKeyMove(state,leftSecond,'ArrowRight'),null);
  assert.equal(planGroupTabKeyMove(state,leftFirst,'ArrowUp'),null);
  const shift=planGroupTabKeyMove(state,leftFirst,'ArrowRight');
  assert.deepEqual(shift,{source:leftFirst,toGroupId:left,beforeViewInstanceId:null});
  assert.deepEqual(ids(workspaceReducer(state,{type:'MOVE_GROUP_TAB',...shift!}),left),['second','first']);
  const transfer=planGroupTabKeyMove(state,leftFirst,'ArrowDown');
  assert.deepEqual(transfer,{source:leftFirst,toGroupId:right,beforeViewInstanceId:null});
  const after=workspaceReducer(state,{type:'MOVE_GROUP_TAB',...transfer!});
  assert.deepEqual(ids(after,right),['third','first']);
  assert.equal(after.tabs,state.tabs);
});

test('R402-07 trailing edge uses next group member, not global tab order or a stale anchor', () => {
  const {state,right}=fixture();
  const first=instanceFor(state.viewInstances,left,'first')!.viewInstanceId;
  const second=instanceFor(state.viewInstances,left,'second')!.viewInstanceId;
  const third=instanceFor(state.viewInstances,right,'third')!.viewInstanceId;
  assert.equal(groupTabAfterAnchor(state,left,first),second);
  assert.equal(groupTabAfterAnchor(state,left,second),null);
  assert.equal(groupTabAfterAnchor(state,left,third),undefined);
  assert.equal(groupTabAfterAnchor(state,'not-a-group',third),undefined);
});
