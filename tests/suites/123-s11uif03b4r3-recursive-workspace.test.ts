/**
 * UI-F03-B4-R3：LayoutTree 递归渲染与多窗格工作区的行为契约。
 *
 * 这一轮把 `LayoutTree → PaneNode → ViewGroup → ViewInstance → DocTab` 真正接到
 * 生产界面上，因此这里要钉住的不是"某个组件长什么样"，而是三条状态权威的边界：
 *
 * 1. **树是结构的唯一权威**：分割 / 收起 / 恢复都只能长在 `layoutTree` 上，
 *    旧投影（`layout` / `splitRatio` / `panes` / `focusedPane`）一律是派生值；
 * 2. **组是内容的唯一权威**：窗格里的文档必须经 `viewGroups[groupId] →
 *    activeViewInstanceId → viewInstances → tabs` 取到，不允许读 `panes.primary`；
 * 3. **身份由外部注入**：新节点 / 新组的 id 随 action 传入，reducer 内不做任何
 *    非确定性生成；非法操作**整体拒绝**，不留"有组没窗格"的半更新。
 *
 * 自我约束：
 * - 用生产 `planSplitLayout` / `workspaceReducer` / `createViewInstanceActions`，
 *   不复制简化逻辑；
 * - 需要真实 Host 的地方（H08 / H11 / H15）用临时工作区 + 真实 LocalProvider，
 *   迟到响应用可控 Promise 卡住，不靠 sleep 抢时序；
 * - 断言落在状态、结论与真的发出去的请求上，不靠提示文案。
 */
import { withHeldStart, withFixtureCleanup } from '../helpers/bounded-waits.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import { createDocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import {
  MAX_LAYOUT_DEPTH,
  MAX_LAYOUT_PANES,
  findPaneByGroup,
  listPanes,
  validateLayoutTree,
  type LayoutOrientation,
  type LayoutNode,
  type LayoutTree,
  type SplitNode,
} from '../../apps/shell/src/state/layout-tree.ts';
import {
  dormantGroupIds,
  isV1ExpressibleRatio,
  legacyExpressible,
  planLegacySlots,
  planShowGroup,
  planSplitLayout,
  v1SplitPercent,
  type SplitPosition,
} from '../../apps/shell/src/state/layout-operations.ts';
import { createEditEpochs } from '../../apps/shell/src/state/open-document.ts';
import {
  createViewInstanceActions,
  type ViewInstanceActions,
} from '../../apps/shell/src/state/view-instance-actions.ts';
import {
  createWorkspaceAutosave,
  createWorkspaceStore,
  encodeSnapshot,
  serializeWorkspace,
  storageKeyFor,
  validateSnapshot,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import {
  activeInstanceIdInGroup,
  visibleGroupIds,
  type ViewGroupState,
} from '../../apps/shell/src/state/workspace-view-groups.ts';
import { shouldActivateOnBind } from '../../apps/shell/src/state/group-activation.ts';
import {
  instanceFor,
  instanceOf,
  instancesOfDoc,
  viewInstanceIdOf,
} from '../../apps/shell/src/state/workspace-view-instances.ts';
import type {
  DocTab,
  ViewMode,
  WorkspaceAction,
  WorkspaceState,
} from '../../apps/shell/src/state/types.ts';
import {
  MemoryStorage,
  makeHarness,
  makeRoots,
  nodeOf,
  startHost,
} from '../helpers/s11c-harness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL_SRC = join(HERE, '../../apps/shell/src');

const PRIMARY = 'legacy-group:primary';
const SECONDARY = 'legacy-group:secondary';
/** 初始单窗格的 PaneNode 身份（模型里唯一的字面量来源之外，测试需要它做断言）。 */
const PRIMARY_NODE = 'legacy-pane:primary';

/* ================================================================== */
/* 夹具                                                                */
/* ================================================================== */

function tab(overrides: Partial<DocTab> & Pick<DocTab, 'docId' | 'path'>): DocTab {
  return {
    projectId: null,
    title: overrides.path,
    extension: '.md',
    buffer: `# ${overrides.path}\n`,
    dirty: false,
    mode: 'demo',
    sessionId: null,
    viewId: null,
    baseVersion: null,
    revision: 0,
    documentState: 'DEMO',
    saving: false,
    lastStatus: null,
    errorCode: null,
    ...overrides,
  };
}

const apply = (state: WorkspaceState, action: WorkspaceAction): WorkspaceState =>
  workspaceReducer(state, action);

/** 在某一组里打开一份文档（走生产 action：既登记记录，也建实例并激活）。 */
function openIn(state: WorkspaceState, groupId: string, docId: string, hostViewId: string | null = null): WorkspaceState {
  return apply(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: tab({ docId, path: `${docId}.md` }),
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId,
  });
}

/** 在某一组里打开一份**真实文件**文档（持久化只记录 live 标签）。 */
function openInLive(
  state: WorkspaceState,
  groupId: string,
  docId: string,
  hostViewId: string = `view-${docId}`,
): WorkspaceState {
  return apply(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: tab({
      docId,
      path: `${docId}.md`,
      mode: 'live',
      sessionId: `session-${docId}`,
      viewId: hostViewId,
      baseVersion: 'sha256:aaa',
      documentState: 'CLEAN',
    }),
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId,
  });
}

function planSplit(
  state: WorkspaceState,
  groupId: string,
  orientation: LayoutOrientation,
  position: SplitPosition = 'second',
) {
  const plan = planSplitLayout(state, { groupId, orientation, position });
  if (!plan.ok) assert.fail(`分割计划不成立（${groupId}/${orientation}）：${plan.code}`);
  return plan.action;
}

function splitState(
  state: WorkspaceState,
  groupId: string,
  orientation: LayoutOrientation,
  position: SplitPosition = 'second',
): WorkspaceState {
  return apply(state, planSplit(state, groupId, orientation, position));
}

function groupIdsOf(state: WorkspaceState): string[] {
  return listPanes(state.layoutTree).map((pane) => pane.groupId);
}

function liveState(workspaceKey = 'ws-b4r3-fixture-key'): WorkspaceState {
  return apply(apply(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' }), {
    type: 'SET_WORKSPACE_KEY',
    workspaceKey,
  });
}

/** 单窗格 + 一份文档：后面大部分用例的起点。 */
function oneDoc(hostViewId: string | null = 'view-a'): WorkspaceState {
  return openIn(INITIAL_STATE, PRIMARY, 'a', hostViewId);
}

/** 左右两窗格（新组默认展示源窗格的文档，实例先 pending）。 */
function twoPanes(): { state: WorkspaceState; rightGroupId: string } {
  const action = planSplit(INITIAL_STATE, PRIMARY, 'horizontal');
  const state = apply(openIn(INITIAL_STATE, PRIMARY, 'a'), action);
  return { state, rightGroupId: action.newGroupId };
}

/** 三窗格：根左右，左列再上下 → [A, split(B, C)]。 */
function threePanes(): { state: WorkspaceState; leftGroupId: string; topGroupId: string; bottomGroupId: string } {
  const first = planSplit(INITIAL_STATE, PRIMARY, 'horizontal');
  const second = planSplit(apply(INITIAL_STATE, first), PRIMARY, 'vertical');
  const state = apply(apply(openIn(INITIAL_STATE, PRIMARY, 'a'), first), second);
  return {
    state,
    leftGroupId: PRIMARY,
    topGroupId: second.newGroupId,
    bottomGroupId: first.newGroupId,
  };
}

/* ================================================================== */
/* H01 单窗格 → 双窗格                                                  */
/* ================================================================== */

test('H01 单窗格分割为双窗格：原窗格身份不变，新组与新 PaneNode 同时出现', () => {
  const before = oneDoc();
  const action = planSplit(before, PRIMARY, 'horizontal');
  const after = apply(before, action);

  const panes = listPanes(after.layoutTree);
  assert.equal(panes.length, 2, '必须真的变成两个窗格');
  assert.equal(panes[0].nodeId, PRIMARY_NODE, '原 PaneNode 身份保持不变');
  assert.equal(panes[0].groupId, PRIMARY, '原分组身份保持不变');
  assert.equal(panes[1].groupId, action.newGroupId);
  assert.notEqual(panes[1].nodeId, panes[0].nodeId, '新 PaneNode 必须有独立身份');
  assert.equal(validateLayoutTree(after.layoutTree), null, '结果树必须合法');

  const right = after.viewGroups[action.newGroupId];
  assert.ok(right, '新窗格必须同时有一个真实存在的视图组');
  assert.equal(right.groupId, action.newGroupId);

  // 新窗格默认展示源窗格当前文档（C 项）：实例先 pending，等生产动作绑定 Host View
  const instance = instanceFor(after.viewInstances, action.newGroupId, 'a');
  assert.ok(instance, '新组默认显示源窗格的文档');
  assert.equal(instance.hostViewId, null, '新组的 Host View 必须等真实绑定，不能伪造');
  assert.equal(right.activeViewInstanceId, instance.viewInstanceId);

  // 原窗格的活动文档不受影响
  assert.equal(activeInstanceIdInGroup(after.viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'a'));

  // 旧投影是派生值：树长成 split 之后它必须跟着走
  assert.equal(after.layout, 'vertical');
});

/* ================================================================== */
/* H02 嵌套：左右 + 上下 = 三、四窗格                                    */
/* ================================================================== */

test('H02 嵌套分割：三窗格与四窗格都是同一种递归结构，不是固定模板', () => {
  const three = threePanes();
  assert.equal(listPanes(three.state.layoutTree).length, 3);
  assert.deepEqual(groupIdsOf(three.state), [PRIMARY, three.topGroupId, three.bottomGroupId]);

  const root = three.state.layoutTree.root;
  assert.equal(root.type, 'split');
  if (root.type !== 'split') return;
  assert.equal(root.orientation, 'horizontal', '外层是左右');
  assert.equal(root.children[0].type, 'split', '左列本身是上下分屏');
  if (root.children[0].type === 'split') {
    assert.equal(root.children[0].orientation, 'vertical');
  }

  const four = splitState(three.state, three.bottomGroupId, 'horizontal');
  assert.equal(listPanes(four.layoutTree).length, 4);
  assert.equal(validateLayoutTree(four.layoutTree), null);
  // 四次分割之后仍然是同一棵树（没有另建第二棵）
  assert.equal(listPanes(four.layoutTree).filter((pane) => pane.groupId === PRIMARY).length, 1);
});

/* ================================================================== */
/* H03 原子创建与身份唯一                                               */
/* ================================================================== */

test('H03 新组与 PaneNode 原子创建：身份重复时整体拒绝，不留半更新', () => {
  const before = oneDoc();

  // 新组身份与已有组冲突
  const clashGroup = apply(before, {
    type: 'SPLIT_GROUP',
    groupId: PRIMARY,
    orientation: 'horizontal',
    position: 'second',
    newPaneNodeId: 'pane:dup-group',
    newSplitNodeId: 'split:dup-group',
    newGroupId: PRIMARY,
  });
  assert.equal(clashGroup, before, '组身份冲突必须整体拒绝（同一个 state 引用）');
  assert.equal(listPanes(clashGroup.layoutTree).length, 1, '不能留下只有窗格没有组的半更新');

  // 新 PaneNode 身份与已有节点冲突
  const clashNode = apply(before, {
    type: 'SPLIT_GROUP',
    groupId: PRIMARY,
    orientation: 'horizontal',
    position: 'second',
    newPaneNodeId: PRIMARY_NODE,
    newSplitNodeId: 'split:dup-node',
    newGroupId: 'group:dup-node',
  });
  assert.equal(clashNode, before, '节点身份冲突必须整体拒绝');
  assert.equal(clashNode.viewGroups['group:dup-node'], undefined, '不能凭空留下一个空组');

  // 正常分割：两个身份都必须是全新的
  const ok = planSplit(before, PRIMARY, 'horizontal');
  const after = apply(before, ok);
  assert.notEqual(ok.newGroupId, PRIMARY);
  assert.notEqual(ok.newPaneNodeId, PRIMARY_NODE);
  assert.ok(after.viewGroups[ok.newGroupId]);
  assert.ok(findPaneByGroup(after.layoutTree, ok.newGroupId));

  // 同一个计划重复派发：第二次必须被拒（身份已被占用），结构不能变成三格
  const replay = apply(after, ok);
  assert.equal(listPanes(replay.layoutTree).length, 2);
});

/* ================================================================== */
/* H04 调整内层比例不影响外层与兄弟                                     */
/* ================================================================== */

test('H04 调整内层比例：外层与兄弟节点保持原引用，比例互不串动', () => {
  const three = threePanes();
  const root = three.state.layoutTree.root;
  assert.equal(root.type, 'split');
  if (root.type !== 'split') return;
  const inner = root.children[0];
  assert.equal(inner.type, 'split');
  if (inner.type !== 'split') return;

  const resized = apply(three.state, { type: 'RESIZE_SPLIT', splitNodeId: inner.nodeId, ratio: 0.7 });
  const rootAfter = resized.layoutTree.root as SplitNode;
  assert.equal(rootAfter.ratio, root.ratio, '外层比例不能被子层拖动改写');
  assert.equal(rootAfter.children[1], root.children[1], '外层另一侧必须保持原引用（不重挂载）');
  const innerAfter = rootAfter.children[0] as SplitNode;
  assert.equal(innerAfter.ratio, 0.7);
  assert.equal(innerAfter.children[0], inner.children[0], '内层子节点保持原引用');

  // UI 拖动区间是 25%~75%：越界值在这里收敛，而不是写进模型
  const clamped = apply(three.state, { type: 'RESIZE_SPLIT', splitNodeId: inner.nodeId, ratio: 0.99 });
  const clampedInner = (clamped.layoutTree.root as SplitNode).children[0] as SplitNode;
  assert.equal(clampedInner.ratio, 0.75);

  // 不存在的 splitNodeId：整体不动
  const missing = apply(three.state, { type: 'RESIZE_SPLIT', splitNodeId: 'split:nope', ratio: 0.6 });
  assert.equal(missing, three.state, '非法目标必须整体拒绝');
});

/* ================================================================== */
/* H05 收起窗格：兄弟提升 + 组变休眠                                     */
/* ================================================================== */

test('H05 收起指定窗格：兄弟提升到父位置，被收起的组变成休眠组（内容全部保留）', () => {
  // B（top）里放两份文档、活动的是第二份，模式切成预览
  let state = threePanes().state;
  const { topGroupId, bottomGroupId } = threePanes();
  state = openIn(state, topGroupId, 'b');
  state = openIn(state, topGroupId, 'c');
  state = apply(state, { type: 'SET_GROUP_MODE', groupId: topGroupId, mode: 'preview' });
  const groupBefore = state.viewGroups[topGroupId];
  assert.equal(groupBefore.mode, 'preview');
  // a（分割时带过来的）+ b + c：分割不复用源组的实例，但确实为它建了一个 pending 实例
  assert.equal(groupBefore.viewInstanceIds.length, 3);
  assert.equal(
    instanceOf(state.viewInstances, groupBefore.activeViewInstanceId as string)?.docId,
    'c',
    '前提：活动的是最后打开的那一份',
  );

  const collapsed = apply(state, { type: 'COLLAPSE_GROUP', groupId: topGroupId });
  const panes = listPanes(collapsed.layoutTree);
  assert.equal(panes.length, 2, '收起一格之后剩两格');
  assert.deepEqual(
    panes.map((pane) => pane.groupId),
    [PRIMARY, bottomGroupId],
    '兄弟必须提升到父位置',
  );
  assert.equal(panes[1].nodeId, findPaneByGroup(state.layoutTree, bottomGroupId)?.nodeId, '兄弟身份不变');
  assert.equal(validateLayoutTree(collapsed.layoutTree), null);

  // 休眠组：实例、活动实例、展示模式全部原样保留
  assert.deepEqual(collapsed.viewGroups[topGroupId], groupBefore, '休眠组的内容必须一字不差');
  assert.ok(!visibleGroupIds(collapsed.layoutTree).includes(topGroupId), '休眠组不在可见组里');
  assert.ok(dormantGroupIds(collapsed).includes(topGroupId));

  // 文档记录与实例都还在（收起窗格不是关闭文档）
  assert.equal(collapsed.viewInstances, state.viewInstances, '收起不得改动实例表');
  assert.equal(collapsed.tabs.length, state.tabs.length, '收起不得删除任何文档记录');
});

/* ================================================================== */
/* H06 最后窗格不能收起                                                 */
/* ================================================================== */

test('H06 最后一个窗格不能收起：模型拒绝，状态原样不动', () => {
  const single = oneDoc();
  const same = apply(single, { type: 'COLLAPSE_GROUP', groupId: PRIMARY });
  assert.equal(same, single, '最后一格收起必须整体拒绝');
  assert.equal(listPanes(same.layoutTree).length, 1);
  assert.equal(activeInstanceIdInGroup(same.viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'a'));

  // 两格时收起任意一格是允许的（不误判成"最后一格"）
  const two = twoPanes();
  const collapsed = apply(two.state, { type: 'COLLAPSE_GROUP', groupId: PRIMARY });
  assert.equal(listPanes(collapsed.layoutTree).length, 1);
  assert.deepEqual(groupIdsOf(collapsed), [two.rightGroupId]);
});

/* ================================================================== */
/* H07 休眠组恢复：原实例与模式不变                                     */
/* ================================================================== */

test('H07 休眠组恢复：组身份与实例原样回来，不复制实例、不重复打开', () => {
  let state = threePanes().state;
  const { topGroupId, bottomGroupId } = threePanes();
  state = openIn(state, topGroupId, 'b');
  state = apply(state, { type: 'SET_GROUP_MODE', groupId: topGroupId, mode: 'preview' });
  const groupBefore = state.viewGroups[topGroupId];
  const instancesBefore = state.viewInstances;

  const collapsed = apply(state, { type: 'COLLAPSE_GROUP', groupId: topGroupId });
  const plan = planShowGroup(collapsed, { groupId: topGroupId, targetGroupId: bottomGroupId });
  if (!plan.ok) assert.fail(`恢复计划不成立：${plan.code}`);
  const shown = apply(collapsed, plan.action);

  assert.ok(visibleGroupIds(shown.layoutTree).includes(topGroupId), '休眠组必须真的回到布局里');
  assert.deepEqual(shown.viewGroups[topGroupId], groupBefore, '组身份 / 实例集 / 活动实例 / 模式一律不变');
  assert.equal(shown.viewInstances, instancesBefore, '恢复不得复制或重建实例');
  assert.equal(findPaneByGroup(shown.layoutTree, topGroupId)?.nodeId, plan.action.newPaneNodeId);
  assert.equal(listPanes(shown.layoutTree).length, 3);

  // 目标格的身份不变（恢复是在它上面再分割）
  assert.ok(findPaneByGroup(shown.layoutTree, bottomGroupId), '被分割的组必须还在');
  // 焦点不被恢复动作抢走
  assert.equal(shown.focusedGroupId, collapsed.focusedGroupId);
});

/* ================================================================== */
/* H08 收起 / 恢复不产生多余 Host close / open（真实 Host）              */
/* ================================================================== */

test('H08 收起与恢复窗格不产生多余的 Host close/open（真实 Host）', async () => {
  const roots = await makeRoots('ws-b4r3-h08-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = h.state.tabs[0].docId;
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 1, '前提：单窗格一个实例');

    const action = planSplit(h.state, PRIMARY, 'horizontal');
    h.dispatch(action);
    const rightGroupId = action.newGroupId;
    const bound = await h.viewActions.openInGroup(docId, rightGroupId);
    assert.equal(bound.status, 'created', '第二格必须真的建了 Host View');
    const rightInstance = instanceFor(h.state.viewInstances, rightGroupId, docId);
    assert.ok(rightInstance?.hostViewId, '第二格必须有自己绑定的 Host View');
    const rightViewId = rightInstance.hostViewId;

    const opensBefore = h.views.length;
    const closesBefore = h.calls.filter((call) => call.name === 'closeDocument').length;

    // 收起含文档的窗格：既不关 Host View，也不开新的
    h.dispatch({ type: 'COLLAPSE_GROUP', groupId: rightGroupId });
    assert.equal(h.views.length, opensBefore, '收起窗格不得打开 Host View');
    assert.equal(
      h.calls.filter((call) => call.name === 'closeDocument').length,
      closesBefore,
      '收起窗格不是关闭文档：不得释放 Host View',
    );
    assert.equal(h.state.tabs.length, 1, '文档记录必须还在');

    // 恢复：原实例继续持有原来的 Host View，不重新打开
    const show = planShowGroup(h.state, { groupId: rightGroupId, targetGroupId: PRIMARY });
    if (!show.ok) assert.fail(`恢复计划不成立：${show.code}`);
    h.dispatch(show.action);
    assert.equal(h.views.length, opensBefore, '恢复窗格不得重新打开文档');
    assert.equal(
      h.calls.filter((call) => call.name === 'closeDocument').length,
      closesBefore,
      '恢复窗格不得释放任何 Host View',
    );
    assert.equal(
      instanceFor(h.state.viewInstances, rightGroupId, docId)?.hostViewId,
      rightViewId,
      '恢复后必须还是原来那个 Host View',
    );
  } finally {
    await host.close();
  }
});

/* ================================================================== */
/* H09 焦点始终指向真实可见组                                           */
/* ================================================================== */

test('H09 焦点始终指向真实可见组：休眠组拿不到焦点，收起焦点组后自动收敛', () => {
  const three = threePanes();
  // 休眠组（初始 secondary）不可被聚焦
  const toDormant = apply(three.state, { type: 'FOCUS_GROUP', groupId: SECONDARY });
  assert.equal(toDormant.focusedGroupId, three.state.focusedGroupId, '休眠组不能被聚焦');

  // 聚焦到真实可见组
  const focused = apply(three.state, { type: 'FOCUS_GROUP', groupId: three.bottomGroupId });
  assert.equal(focused.focusedGroupId, three.bottomGroupId);

  // 收起当前聚焦组：焦点必须自动落到一个仍然可见的组
  const collapsed = apply(focused, { type: 'COLLAPSE_GROUP', groupId: three.bottomGroupId });
  const visible = visibleGroupIds(collapsed.layoutTree);
  assert.ok(visible.includes(collapsed.focusedGroupId), '焦点必须落在可见组上');
  assert.notEqual(collapsed.focusedGroupId, three.bottomGroupId);

  // 分割不抢焦点（用户可能正在原窗格里打字）
  const afterSplit = splitState(focused, PRIMARY, 'horizontal');
  assert.equal(afterSplit.focusedGroupId, focused.focusedGroupId, '分割不得抢走焦点');

  // 恢复休眠组同样不抢焦点
  const show = planShowGroup(collapsed, { groupId: SECONDARY, targetGroupId: PRIMARY });
  if (!show.ok) assert.fail(`恢复计划不成立：${show.code}`);
  const shown = apply(collapsed, show.action);
  assert.equal(shown.focusedGroupId, collapsed.focusedGroupId, '恢复不得抢走焦点');
});

/* ================================================================== */
/* H10 第三 / 第四组的活动文档选择                                      */
/* ================================================================== */

test('H10 第三、第四组的活动文档各自独立：每格只认自己的活动实例', () => {
  const three = threePanes();
  const { topGroupId, bottomGroupId } = three;
  const four = splitState(three.state, bottomGroupId, 'horizontal');
  const fourthGroupId = groupIdsOf(four).find(
    (groupId) => groupId !== PRIMARY && groupId !== topGroupId && groupId !== bottomGroupId,
  );
  assert.ok(fourthGroupId, '必须有第四个组');

  let state = openIn(four, topGroupId, 'b');
  state = openIn(state, fourthGroupId, 'c');
  state = openIn(state, PRIMARY, 'a');

  const activeOf = (groupId: string): string | null => {
    const instanceId = activeInstanceIdInGroup(state.viewGroups, groupId);
    if (instanceId === null) return null;
    return instanceOf(state.viewInstances, instanceId)?.docId ?? null;
  };
  assert.equal(activeOf(PRIMARY), 'a');
  assert.equal(activeOf(topGroupId), 'b');
  assert.equal(activeOf(fourthGroupId), 'c');

  // 在第三组里换文档：只有它自己变
  state = openIn(state, topGroupId, 'd');
  assert.equal(activeOf(PRIMARY), 'a');
  assert.equal(activeOf(topGroupId), 'd');
  assert.equal(activeOf(fourthGroupId), 'c');
  // 同一份文档可以出现在多个组，但文档记录只有一条
  state = openIn(state, fourthGroupId, 'd');
  assert.equal(state.tabs.filter((item) => item.docId === 'd').length, 1, '共享唯一一条文档记录');
  assert.equal(instancesOfDoc(state.viewInstances, 'd').length, 2, '两个组各一个实例');
});

/* ================================================================== */
/* H11 同一文档多组：Host View 独立、会话共享（真实 Host）               */
/* ================================================================== */

test('H11 同一文档在多个窗格：Host View 各自独立，DocumentSession 共享唯一一份', async () => {
  const roots = await makeRoots('ws-b4r3-h11-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = h.state.tabs[0].docId;
    const sessionId = h.state.tabs[0].sessionId as string;

    const action = planSplit(h.state, PRIMARY, 'horizontal');
    h.dispatch(action);
    const rightGroupId = action.newGroupId;

    // 分割只造出 pending 实例：生产动作负责真的开出第二个 Host View
    const pending = instanceFor(h.state.viewInstances, rightGroupId, docId);
    assert.ok(pending);
    assert.equal(pending.hostViewId, null, 'reducer 不得伪造 Host View 绑定');

    const outcome = await h.viewActions.openInGroup(docId, rightGroupId);
    assert.equal(outcome.status, 'created', `第二格必须真正绑定：${outcome.errorCode ?? ''}`);

    const leftInstance = instanceFor(h.state.viewInstances, PRIMARY, docId);
    const rightInstance = instanceFor(h.state.viewInstances, rightGroupId, docId);
    assert.ok(leftInstance?.hostViewId && rightInstance?.hostViewId);
    assert.notEqual(leftInstance.hostViewId, rightInstance.hostViewId, '两个 Live 实例的 Host View 身份必须不同');

    // 共享：一条文档记录、一个 session
    assert.equal(h.state.tabs.length, 1, '同一文档只有一条 DocTab');
    assert.equal(h.state.tabs[0].sessionId, sessionId);
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 2);

    // 重复打开同组同文档不重复建实例
    const viewsBefore = h.views.length;
    const again = await h.viewActions.openInGroup(docId, rightGroupId);
    assert.equal(again.status, 'activated');
    assert.equal(h.views.length, viewsBefore, '重复绑定必须零请求');
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 2);

    // 两格请求用的是各自的 View，但落在同一个会话上
    const edit = await h.inner.applyEdit(sessionId, '# a.md\n\n改一行\n', h.state.tabs[0].baseVersion, rightInstance.hostViewId);
    assert.equal(edit.status, 'APPLIED', `右格的 Host View 必须能发编辑：${edit.errorCode ?? ''}`);
  } finally {
    await host.close();
  }
});

/* ================================================================== */
/* H12 超限 / 重复身份 / 非法目标整体拒绝                                */
/* ================================================================== */

test('H12 超限与非法目标：深度与窗格上限生效，拒绝时不留半更新', () => {
  // 深度上限：反复分割同一个窗格
  let state = INITIAL_STATE;
  let depthRejected = false;
  for (let round = 0; round < MAX_LAYOUT_DEPTH + 4; round += 1) {
    const panes = listPanes(state.layoutTree);
    const target = panes[panes.length - 1];
    const attempt = apply(state, {
      type: 'SPLIT_GROUP',
      groupId: target.groupId,
      orientation: 'vertical',
      position: 'second',
      newPaneNodeId: `pane:deep-${round}`,
      newSplitNodeId: `split:deep-${round}`,
      newGroupId: `group:deep-${round}`,
    });
    if (attempt === state) {
      depthRejected = true;
      break;
    }
    state = attempt;
    assert.equal(validateLayoutTree(state.layoutTree), null, '每一次成功分割后树都必须合法');
  }
  assert.equal(depthRejected, true, `必须触发深度上限（${MAX_LAYOUT_DEPTH}）`);
  assert.ok(listPanes(state.layoutTree).length < MAX_LAYOUT_PANES);

  // 窗格上限：每轮把全部叶子各分割一次 → 1/2/4/8/16
  let wide = INITIAL_STATE;
  for (let round = 0; round < 4; round += 1) {
    const leaves = listPanes(wide.layoutTree).map((pane) => pane.groupId);
    for (const groupId of leaves) {
      wide = apply(wide, {
        type: 'SPLIT_GROUP',
        groupId,
        orientation: round % 2 === 0 ? 'horizontal' : 'vertical',
        position: 'second',
        newPaneNodeId: `pane:wide-${round}-${groupId}`,
        newSplitNodeId: `split:wide-${round}-${groupId}`,
        newGroupId: `group:wide-${round}-${groupId}`,
      });
    }
  }
  assert.equal(listPanes(wide.layoutTree).length, MAX_LAYOUT_PANES, `窗格数必须到上限 ${MAX_LAYOUT_PANES}`);
  const overLimit = apply(wide, {
    type: 'SPLIT_GROUP',
    groupId: PRIMARY,
    orientation: 'horizontal',
    position: 'second',
    newPaneNodeId: 'pane:over',
    newSplitNodeId: 'split:over',
    newGroupId: 'group:over',
  });
  assert.equal(overLimit, wide, '超出窗格上限必须整体拒绝');
  assert.equal(overLimit.viewGroups['group:over'], undefined, '拒绝时不得留下新组');

  // 非法目标：树上不存在的组
  const unknown = apply(INITIAL_STATE, {
    type: 'SPLIT_GROUP',
    groupId: 'group:unknown',
    orientation: 'horizontal',
    position: 'second',
    newPaneNodeId: 'pane:x',
    newSplitNodeId: 'split:x',
    newGroupId: 'group:x',
  });
  assert.equal(unknown, INITIAL_STATE, '不存在的目标组必须整体拒绝');

  // 收起草稿：休眠组恢复时目标组不存在 → 整体拒绝
  const showBad = planShowGroup(oneDoc(), { groupId: SECONDARY, targetGroupId: 'group:missing' });
  assert.equal(showBad.ok, false, '恢复目标不存在时必须拒绝');
});

/* ================================================================== */
/* H13 非 V1 可表达布局不得覆盖有效快照                                 */
/* ================================================================== */

test('H13 非 V1 可表达布局：拒绝写入有损快照，原有有效快照不被覆盖', () => {
  const legacyLive = liveState();
  const singlePane = openInLive(legacyLive, PRIMARY, 'a');
  const twoPane = splitState(singlePane, PRIMARY, 'horizontal');
  const nested = splitState(twoPane, PRIMARY, 'vertical');

  // 单窗格与旧版双窗格都是 V1 能完整表达的
  assert.equal(legacyExpressible(legacyLive), true, '单窗格是 V1 可表达的');
  assert.equal(legacyExpressible(twoPane), true, '旧版左右双窗格是 V1 可表达的');
  // 三窗格（嵌套）不是
  assert.equal(legacyExpressible(nested), false, '嵌套布局不可能被 V1 完整表达');

  const options = { workspaceKey: legacyLive.workspaceKey as string };
  const valid = serializeWorkspace(twoPane, options);
  assert.ok(valid, '可表达布局必须能序列化');
  assert.equal(valid.panes.primary.tabIndex !== null || valid.panes.secondary.tabIndex !== null, true);

  assert.equal(serializeWorkspace(nested, options), null, '非可表达布局必须返回 null（不写有损快照）');

  // 自动保存与主动 flush 走同一判据：都是 'skipped'，存储一个字节都不变
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);
  assert.equal(store.write(valid), 'written');
  // 用真实存储键（`ws:workspace:v1:record:<key>`）取原文；手拼前缀会取到 undefined，
  // 那样"逐字节不变"就退化成 undefined === undefined，等于没断言。
  const storeKey = storageKeyFor(legacyLive.workspaceKey as string);
  const before = storage.map.get(storeKey);
  assert.ok(before, '前提：写入确实落在这把键上');

  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspace(nested, options),
  });
  autosave.schedule();
  assert.equal(autosave.flush(), 'skipped', '非可表达布局的写入必须被跳过');
  autosave.dispose();
  assert.equal(storage.map.get(storeKey), before, '原有有效快照必须原样保留');

  // 组身份不可编码时同样不可表达（第四组存在且有内容）
  const three = threePanes();
  const withExtra = openIn(three.state, three.bottomGroupId, 'b');
  assert.equal(legacyExpressible(withExtra), false, 'V1 编码不了第三组的归属');
  assert.equal(serializeWorkspace(withExtra, options), null);
});

/* ================================================================== */
/* H14 无实例记录恢复：可重新激活、草稿不丢                             */
/* ================================================================== */

test('H14 无实例的文档记录：可重新激活并建立合法实例，草稿一字不丢', () => {
  let state = openIn(oneDoc('view-a').mode === 'demo' ? liveState() : liveState(), PRIMARY, 'a', 'view-a');
  state = apply(state, { type: 'EDIT_DOC', docId: 'a', text: '# a.md\n\n还没保存的草稿\n' });
  assert.equal(state.tabs[0].dirty, true);

  const instanceId = instanceFor(state.viewInstances, PRIMARY, 'a')?.viewInstanceId;
  assert.ok(instanceId);
  // 极端竞态：关闭这一格但保留记录（PRE 的 keepRecord）
  state = apply(state, { type: 'CLOSE_VIEW_INSTANCE', viewInstanceId: instanceId, keepRecord: true });
  assert.equal(state.tabs.length, 1, '记录必须保留（否则草稿就没了）');
  assert.equal(instanceFor(state.viewInstances, PRIMARY, 'a'), null, '实例确实已经摘掉');
  assert.ok(state.retiredViewIds.includes('view-a'), '旧 Host View 必须退役');

  // 用户从全局标签重新激活
  const reactivated = apply(state, { type: 'ACTIVATE_TAB', docId: 'a' });
  const fresh = instanceFor(reactivated.viewInstances, PRIMARY, 'a');
  assert.ok(fresh, '重新激活必须建立合法实例');
  assert.equal(fresh.hostViewId, null, '已退役的 viewId 不得被重新挂上');
  assert.equal(reactivated.tabs[0].buffer, '# a.md\n\n还没保存的草稿\n', '草稿必须一字不丢');
  assert.equal(reactivated.tabs[0].dirty, true);
});

/* ================================================================== */
/* H15 迟到绑定响应不抢焦点、不重新显示休眠组（真实 Host）               */
/* ================================================================== */

test('H15 迟到绑定响应：不抢焦点、不重新显示休眠组，落空时按自己身份释放', async () => {
  const roots = await makeRoots('ws-b4r3-h15-');
  const host = await startHost(roots, 'multi');
  await withFixtureCleanup("123 H15", host, roots, async () => {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = h.state.tabs[0].docId;

    const action = planSplit(h.state, PRIMARY, 'horizontal');
    h.dispatch(action);
    const rightGroupId = action.newGroupId;
    const pending = instanceFor(h.state.viewInstances, rightGroupId, docId);
    assert.ok(pending, '分屏后右格有一个 pending 实例');
    assert.equal(pending.hostViewId, null);

    // 卡住这次绑定的响应
    const originalOpen = h.inner.openDocument.bind(h.inner);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const openStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    h.inner.openDocument = (async (path: string, projectId?: string) => {
      started();
      await gate;
      return originalOpen(path, projectId);
    }) as typeof h.inner.openDocument;

    const binding = h.viewActions.openInGroup(docId, rightGroupId);
    await withHeldStart("123 H15", openStarted, binding, release, async (release) => {

      // 请求在途期间：用户把焦点挪回左格，并收起了右格那一格
      h.dispatch({ type: 'FOCUS_GROUP', groupId: PRIMARY });
      h.dispatch({ type: 'COLLAPSE_GROUP', groupId: rightGroupId });
      assert.equal(h.state.focusedGroupId, PRIMARY);
      assert.ok(!visibleGroupIds(h.state.layoutTree).includes(rightGroupId), '右格已成休眠组');
      // 顺手把那一格关掉：迟到响应落地就真的无所依附了
      await h.viewActions.closeInstance(pending.viewInstanceId);
      assert.equal(instanceFor(h.state.viewInstances, rightGroupId, docId), null);

      const closesBefore = h.calls.filter((call) => call.name === 'closeDocument').length;
      release();
      const outcome = await binding;

      assert.equal(outcome.status, 'rejected', `迟到响应必须被拒绝，实际 ${outcome.status}`);
      assert.equal(outcome.errorCode, 'ERR_CLOSE_IN_PROGRESS');
      // 焦点没有被抢回来
      assert.equal(h.state.focusedGroupId, PRIMARY);
      // 休眠组没有被重新显示
      assert.ok(!visibleGroupIds(h.state.layoutTree).includes(rightGroupId), '不得把休眠组重新塞回布局');
      assert.equal(listPanes(h.state.layoutTree).length, 1, '布局结构不得被迟到响应改动');
      // 那个多开出来的 Host View 必须按自己的身份释放，不能变成孤儿
      assert.equal(
        h.calls.filter((call) => call.name === 'closeDocument').length,
        closesBefore + 1,
        '落空的 Host View 必须被释放',
      );
    });
  });
});

/* ================================================================== */
/* H16 组件层静态守卫：递归渲染与"活动文档只能来自焦点组"               */
/* ================================================================== */

/**
 * 为什么用**源码文本**守卫而不是渲染测试：本仓库的 `.tsx` 无法被 `node:test`
 * import（没有 JSX 变换），组件本身只能在真实浏览器里验证（E9~E12）。
 *
 * 但这一轮最容易被"改回去"的两件事恰好是**结构性**的：
 * 1. 递归渲染退回"两格模板"（按 PaneId 写死两个 `<Pane>`）；
 * 2. 活动文档退回 `state.panes.primary/secondary`（第三格保存成 primary 的文档）。
 *
 * 两者都能用源码形状钉住：它们不是"写法偏好"，而是"树是不是唯一权威"的直接体现。
 * 浏览器证据（E9 的 DOM 窗格数、E12 的保存目标）与这里是同一条断言的两侧。
 */
/**
 * 注释可以**解释**被禁止的形状（比如"刻意不读 `state.panes.primary`"），
 * 但那是散文不是代码。守卫必须先剥掉注释，否则守的是文档措辞而不是行为。
 * `[^:]` 保护 `http://` 这类字符串里的双斜杠。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('H16 组件层守卫：结构由 layoutTree 递归决定，活动文档只来自焦点组', () => {
  const workspace = stripComments(readFileSync(join(SHELL_SRC, 'components/SplitWorkspace.tsx'), 'utf8'));
  const toolbar = stripComments(readFileSync(join(SHELL_SRC, 'components/DocumentToolbar.tsx'), 'utf8'));
  /*
   * R4-01 把全局标签栏换成了每格一套的 `GroupTabStrip`，因此这里读的是新组件。
   * 契约本身没有变松：它照样不许读 `panes` 投影、不许用 `focusedPane` 二选一；
   * 只是"组内标签的集合与顺序"从"全局 tabs 列表"换成了 `viewInstanceIds`。
   */
  const tabs = stripComments(readFileSync(join(SHELL_SRC, 'components/GroupTabStrip.tsx'), 'utf8'));

  // 1. 递归：两个子节点都必须被渲染，且按 nodeId 决定 React 身份
  assert.match(workspace, /node\.children\[0\]/, '必须渲染 split 的第一个子节点');
  assert.match(workspace, /node\.children\[1\]/, '必须渲染 split 的第二个子节点');
  assert.match(workspace, /node\.type === 'pane'/, 'PaneNode 必须映射到窗格组件');
  assert.equal(
    /state\.layout === 'single'/.test(workspace),
    false,
    '不允许再按 layout 枚举写死"单视图/分屏"两套模板',
  );
  assert.equal(
    /state\.panes\./.test(workspace),
    false,
    '窗格内容不得读 panes 投影（那是两个固定槽，第三格没有对应值）',
  );

  /*
   * 1b. **React 身份必须是 nodeId**（FIX-02）。
   *
   * 只检查 `children[0] / children[1]` 不够：递归渲染本身没问题，但 React 默认按
   * 位置猜身份。收起左边那一格、右格提升到根位置时，同一个位置换了个节点，组件
   * 实例会被复用——只剩在组件里的状态（光标、选区）就错带到另一份文档上。
   *
   * 这里钉三件事：两个分支各自用 `node.nodeId` 做 key、没有任何下标 key、拖动
   * 监听的收尾绑在节点身份上。
   */
  const keyed = workspace.match(/key=\{node\.nodeId\}/g) ?? [];
  assert.ok(keyed.length >= 2, 'PaneNode 与 SplitNode 都必须用 nodeId 做 React key');
  assert.equal(/key=\{(index|i|idx)\}/.test(workspace), false, '不得用数组下标做 React 身份');
  assert.equal(/key=\{groupId\}/.test(workspace), false, '组身份不等于结构身份：分屏节点没有 groupId');
  assert.match(workspace, /\[node\.nodeId\]/, '拖动监听的收尾必须绑在节点身份上（身份一变就解绑）');
  assert.match(workspace, /stopRef\.current\?\.\(\)/, '旧的拖动监听必须真的被释放');

  // 2. 焦点：活动文档必须经 focusedGroupId → 活动实例 → 文档
  assert.match(toolbar, /focusedGroupId/, 'DocumentToolbar 必须按焦点组取活动文档');
  for (const [name, source] of [
    ['DocumentToolbar', toolbar],
    ['GroupTabStrip', tabs],
  ] as const) {
    assert.equal(
      /state\.focusedPane === 'secondary'/.test(source),
      false,
      `${name} 不得再用 focusedPane 二选一`,
    );
    assert.equal(
      /state\.panes\.(primary|secondary)\.docId/.test(source),
      false,
      `${name} 不得直接读 panes 的 docId`,
    );
  }

  /*
   * 2b. 组内标签栏的接线（R4-01）：集合与顺序只能来自 `viewInstanceIds`，
   * React 身份只能是 `viewInstanceId`，关闭按钮只能是**单实例**关闭。
   *
   * 判定本身在 `state/group-tabs.ts`（套件 124 逐个分支钉住）；这里只守组件层
   * 有没有把入口接错——"标签列表来自全局 tabs""× 调用了 closeTab"这两类错误
   * 都只在组件里能发生。
   */

  const paneTabs = stripComments(readFileSync(join(SHELL_SRC, 'resource-views/pane-subject.ts'), 'utf8'));
  assert.match(tabs, /useMixedPane\(groupId\)/, '标签栏必须读取当前组的混合标签投影');
  assert.match(tabs, /const \{rows\}\s*=\s*useMixedPane\(groupId\)/, '文档和只读资源必须共用同一组标签序列');
  assert.match(tabs, /ResourcePaneTab/, '只读资源标签必须交给独立组件渲染');
  assert.match(paneTabs, /mixedPaneTabs\(/, '混合标签投影必须集中在 pane-subject');
  assert.match(paneTabs, /groupTabRows\(group,\s*ws\.viewInstances,\s*ws\.tabs,\s*ws\.projects\)/, '文档标签仍由原 ViewGroup 投影产生');

  assert.equal(/state\.tabs\.(map|filter)/.test(tabs), false, '组件不得直接遍历全局 tabs');
  assert.match(tabs, /key=\{row\.viewInstanceId\}/, 'React 身份必须是 viewInstanceId');
  assert.match(tabs, /closeView\(row\.viewInstanceId\)/, '组内 × 必须走单实例关闭');
  assert.equal(/closeTab\(/.test(tabs), false, '组内 × 不得调用整份文档关闭');
  assert.match(tabs, /row\.kind==='readonly-resource'/, '只读资源必须作为独立标签类型处理');

  // 3. 工具栏的旧布局按钮必须能明确禁用（A5），而不是在多窗格布局里尽力而为
  assert.match(toolbar, /legacyExpressible/, '旧布局按钮的可用性必须由可表达性判据决定');
});

/* ================================================================== */
/* H17 绑定激活判定（纯函数，五个分支）                                 */
/* ================================================================== */

/**
 * 为什么这条判定必须住在纯模块里：它原本写在 `DocumentActionsContext.tsx` 的
 * `activateWhen` 闭包中，而 `.tsx` 无法被 `node:test` import —— 于是"迟到的响应
 * 不许抢前台"只能靠读源码守。变异 M8 把它改成恒 `true` 时**没有任何用例咬住**，
 * 这就是判据留在组件里的代价。抽到 `group-activation.ts` 之后逐分支可钉。
 */
test('H17 绑定响应回来时该不该激活：五个分支都按"响应回来那一刻"求值', () => {
  const groupOf = (activeViewInstanceId: string | null): ViewGroupState => ({
    groupId: 'g',
    viewInstanceIds: activeViewInstanceId === null ? [] : [activeViewInstanceId],
    activeViewInstanceId,
    mode: 'editor',
  });
  const expected = 'vi:g|doc:a';

  assert.equal(
    shouldActivateOnBind({ group: groupOf(null), expectedViewInstanceId: expected, visible: true }),
    true,
    '这一格是空的：激活，没人跟它抢',
  );
  assert.equal(
    shouldActivateOnBind({ group: groupOf(expected), expectedViewInstanceId: expected, visible: true }),
    true,
    '活动实例就是它自己：幂等激活（重复打开同格同文档不该被判失败）',
  );
  assert.equal(
    shouldActivateOnBind({ group: groupOf('vi:g|doc:b'), expectedViewInstanceId: expected, visible: true }),
    false,
    '用户在请求在途期间换过文档：绑定照做，但绝不能把前台顶回去',
  );
  assert.equal(
    shouldActivateOnBind({ group: groupOf(null), expectedViewInstanceId: expected, visible: false }),
    false,
    '组已被收起成休眠组：不许让它自己蹦回界面',
  );
  assert.equal(
    shouldActivateOnBind({ group: undefined, expectedViewInstanceId: expected, visible: true }),
    false,
    '组已经被并发删掉：不激活',
  );
});

/* ================================================================== */
/* H18 Live 分割：新实例必须 pending                                    */
/* ================================================================== */

/**
 * 变异 M6（新实例直接抄源组的 `hostViewId`）一开始没有被咬住——因为 H05/H11 的
 * 夹具都是 demo 文档（`hostViewId` 本来就是 `null`，抄过去等于没抄）。这条用例
 * 换成真实 Live 会话 + 已绑定的源实例，把"抄 View"变成可观察的错。
 */
test('H18 Live 分割：新组的实例必须是 pending，绝不抄源组的 Host View', () => {
  const base = openInLive(liveState(), PRIMARY, 'a', 'view-a');
  const action = planSplit(base, PRIMARY, 'horizontal');
  const next = apply(base, action);

  const source = instanceOf(next.viewInstances, viewInstanceIdOf(PRIMARY, 'a'));
  const created = instanceOf(next.viewInstances, viewInstanceIdOf(action.newGroupId, 'a'));

  assert.ok(source !== null, '源实例必须还在');
  assert.ok(created !== null, '新组必须有一个待绑定的实例');
  assert.equal(source?.hostViewId, 'view-a', '源实例的绑定不受分割影响');
  assert.equal(
    created?.hostViewId,
    null,
    '新实例必须是 pending：真正的第二个 Host View 由 openInGroup 开（抄过来就是"关一格死两格"）',
  );
  assert.equal(created?.groupId, action.newGroupId);
  assert.equal(
    next.viewGroups[action.newGroupId]?.activeViewInstanceId,
    created?.viewInstanceId,
    '新组创建后立刻有这个活动实例（内容先显示出来）',
  );
  assert.equal(
    instancesOfDoc(next.viewInstances, 'a').length,
    2,
    '同一份文档两条实例，但只有一条 DocTab',
  );
  assert.equal(
    next.tabs.filter((item) => item.docId === 'a').length,
    1,
    '记录只有一份：缓冲/会话/revision 不复制',
  );
  const hostViews = instancesOfDoc(next.viewInstances, 'a')
    .map((item) => item.hostViewId)
    .filter((hostViewId): hostViewId is string => hostViewId !== null);
  assert.deepEqual(hostViews, ['view-a'], '真实 Host View 只有一个，且仍属于源实例');
});

/* ================================================================== */
/* H19 单窗格只剩 secondary：V1 两个槽必须是两个不同的组（FIX-01）        */
/* ================================================================== */

/**
 * 复审发现的真实缺陷。复现步骤只有五步，但第 5 步之后 V1 的映射就错了：
 *
 * 1. 单窗格；2. 左右分屏（primary 保持空白）；3. secondary 打开 Live 文档 A；
 * 4. 收起 primary；5. 只剩 secondary 那一格。
 *
 * 旧实现按"第一个 Pane → primary，没有第二个就退回兼容 secondary"取组，而此时
 * **唯一**的 Pane 就是 secondary，于是同一个组被写进两个槽：记录里 primary 与
 * secondary 都指向 A。恢复时两个组各建一条实例指向同一份文档、同一个 hostViewId
 * ——凭空多出一份"重复的 A"。
 *
 * 正确语义：V1 的两个槽是两个**逻辑槽位**，可见组统一进 primary 槽（V1 的单视图
 * 只显示 primary），第二个槽必须是一个独立的休眠组；找不到安全映射就返回 null，
 * 宁可这一次不写，也不能覆盖既有快照。
 */
test('H19 单窗格只剩 secondary：两个槽不得是同一个组，恢复后不产生重复实例', async () => {
  /* ---------------- 5. 状态与序列化：A 只被记录一次 ---------------- */
  const split = splitState(liveState(), PRIMARY, 'horizontal');
  const rightGroupId = groupIdsOf(split)[1];
  assert.equal(
    split.viewGroups[PRIMARY].viewInstanceIds.length,
    0,
    '前提：分屏后 primary 保持空白',
  );
  const withDoc = apply(openInLive(split, rightGroupId, 'a'), {
    type: 'SET_GROUP_MODE',
    groupId: rightGroupId,
    mode: 'preview',
  });
  const collapsed = apply(withDoc, { type: 'COLLAPSE_GROUP', groupId: PRIMARY });

  assert.equal(listPanes(collapsed.layoutTree).length, 1, '只剩一格');
  assert.deepEqual(groupIdsOf(collapsed), [rightGroupId], '可见的就是原来的 secondary 组');
  assert.equal(collapsed.focusedGroupId, rightGroupId, '焦点必须自动收敛到唯一可见组');
  assert.ok(dormantGroupIds(collapsed).includes(PRIMARY), 'primary 成为休眠组');

  const plan = planLegacySlots(collapsed);
  assert.ok(plan, '单窗格 + 空休眠组是可表达的');
  assert.equal(plan.primaryGroupId, rightGroupId, '可见组映射到 primary 槽');
  assert.notEqual(plan.secondaryGroupId, rightGroupId, '两个槽不能是同一个组');
  assert.notEqual(plan.secondaryGroupId, null, '另一个槽必须落到一个独立休眠组');
  assert.ok(
    dormantGroupIds(collapsed).includes(plan.secondaryGroupId as string),
    '第二个槽只能指向休眠组',
  );
  assert.ok(
    plan.secondaryGroupId !== null &&
      collapsed.viewGroups[plan.secondaryGroupId].viewInstanceIds.length === 0,
    '那个休眠组是空的：写下去不丢任何内容',
  );
  assert.equal(plan.layout, 'single');
  assert.equal(legacyExpressible(collapsed), true);

  const snapshot = serializeWorkspace(collapsed, { workspaceKey: collapsed.workspaceKey });
  assert.ok(snapshot, '可表达布局必须能写入');
  assert.equal(snapshot.tabs.length, 1, '只有一份文档记录');
  assert.equal(snapshot.panes.primary.tabIndex, 0, '可见那一格（A）进 primary 槽');
  assert.equal(snapshot.panes.secondary.tabIndex, null, '另一个槽必须是空的，不是同一份 A');
  assert.equal(snapshot.panes.primary.mode, 'preview', '展示模式必须跟着走');
  assert.equal(snapshot.ui.layout, 'single');
  assert.equal(snapshot.ui.focusedPane, 'primary');

  // 收起与序列化都不碰文档：缓冲、草稿、记录一个字都没变
  const docTab = collapsed.tabs.find((item) => item.docId === 'a');
  assert.equal(docTab?.buffer, '# a.md\n', '缓冲不得因为收起/写入而改变');
  assert.equal(collapsed.viewGroups[rightGroupId]?.mode, 'preview');

  /* ---------------- 反向：primary 唯一可见，secondary 休眠且有内容 ---------------- */
  const reverse = openInLive(openInLive(liveState(), PRIMARY, 'a'), SECONDARY, 'b');
  const reversePlan = planLegacySlots(reverse);
  assert.ok(reversePlan, '单窗格 + 一个带内容的休眠组仍是可表达的（V1 用它记住下次分屏显示什么）');
  assert.equal(reversePlan.primaryGroupId, PRIMARY);
  assert.equal(reversePlan.secondaryGroupId, SECONDARY);
  const reverseSnapshot = serializeWorkspace(reverse, { workspaceKey: reverse.workspaceKey });
  assert.ok(reverseSnapshot);
  assert.equal(reverseSnapshot.panes.primary.tabIndex, 0, 'A 在 primary 槽');
  assert.equal(reverseSnapshot.panes.secondary.tabIndex, 1, 'B 在 secondary 槽（休眠组的内容不丢）');
  assert.notEqual(
    reverseSnapshot.panes.primary.tabIndex,
    reverseSnapshot.panes.secondary.tabIndex,
    '两个槽指向两份不同的文档',
  );

  /*
   * 两个休眠组都带内容：V1 只有一个 secondary 槽，两个都写就是丢掉一个的归属。
   *
   * 构造方式与真实操作一致：先分屏再收起（组留着、Pane 没了），然后往那个休眠组里
   * 开一份文档——于是"看不见但确实有内容"的组有两个。
   */
  const withExtraGroup = apply(openInLive(openInLive(liveState(), PRIMARY, 'a'), SECONDARY, 'b'), {
    type: 'SPLIT_GROUP',
    groupId: PRIMARY,
    orientation: 'horizontal',
    position: 'second',
    newPaneNodeId: 'pane:x',
    newSplitNodeId: 'split:x',
    newGroupId: 'group:x',
  });
  const dormantExtra = apply(withExtraGroup, { type: 'COLLAPSE_GROUP', groupId: 'group:x' });
  const twoDormantWithExtra = apply(dormantExtra, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: tab({
      docId: 'c',
      path: 'c.md',
      mode: 'live',
      sessionId: 'session-c',
      viewId: 'view-c',
      baseVersion: 'sha256:aaa',
      documentState: 'CLEAN',
    }),
    groupId: 'group:x',
    viewInstanceId: viewInstanceIdOf('group:x', 'c'),
    hostViewId: null,
  });
  assert.equal(listPanes(twoDormantWithExtra.layoutTree).length, 1, '前提：单窗格 + 两个休眠组');
  assert.deepEqual(
    [...dormantGroupIds(twoDormantWithExtra)].sort(),
    [SECONDARY, 'group:x'].sort(),
    '前提：两个休眠组都还在',
  );
  assert.equal(planLegacySlots(twoDormantWithExtra), null, '两个带内容的休眠组 → 写不下');
  assert.equal(serializeWorkspace(twoDormantWithExtra, { workspaceKey: twoDormantWithExtra.workspaceKey }), null);

  /* ---------------- 真机：写下的记录重新恢复 ---------------- */
  const roots = await makeRoots('ws-b4r3-h19-');
  const host = await startHost(roots, 'multi');
  try {
    const storage = new MemoryStorage();
    const first = makeHarness(host.url, storage);
    await first.bootLive();
    assert.equal(first.state.tabs.length, 0, '前提：单窗格、一个文件都没开');

    const action = planSplit(first.state, PRIMARY, 'horizontal');
    first.dispatch(action);
    first.dispatch({ type: 'FOCUS_GROUP', groupId: action.newGroupId });
    // 文件树打开默认进焦点组：这一份落在右格，LEFT 保持空白
    const opened = await first.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(opened.ok, true);
    const docId = first.state.tabs[0].docId;
    assert.equal(
      instanceFor(first.state.viewInstances, PRIMARY, docId),
      null,
      '前提：primary 那一格是空的',
    );
    first.dispatch({ type: 'SET_GROUP_MODE', groupId: action.newGroupId, mode: 'preview' });
    first.dispatch({ type: 'COLLAPSE_GROUP', groupId: PRIMARY });
    assert.equal(listPanes(first.state.layoutTree).length, 1);

    const record = first.saveSnapshot();
    assert.equal(record.tabs.length, 1);
    assert.equal(record.panes.primary.tabIndex, 0);
    assert.equal(record.panes.secondary.tabIndex, null, '记录里绝不能出现第二份 A');

    // 刷新：丢掉状态、保留存储，重新走启动恢复
    const second = makeHarness(host.url, storage);
    const report = await second.restore();
    assert.equal(report.status, 'restored');
    assert.equal(report.tabsRestored, 1);

    const panes = listPanes(second.state.layoutTree);
    assert.equal(panes.length, 1, '单窗格必须原样恢复成单窗格');
    const restoredDocId = second.state.tabs[0]?.docId;
    assert.equal(restoredDocId, docId, '文档必须回来');
    assert.ok(
      instanceFor(second.state.viewInstances, panes[0].groupId, docId),
      '唯一可见组里必须有 A 的实例（primary 槽显示 A）',
    );
    assert.equal(
      second.state.viewGroups[panes[0].groupId]?.mode,
      'preview',
      '展示模式不能丢',
    );
    assert.equal(
      second.state.viewGroups[SECONDARY]?.viewInstanceIds.length,
      0,
      'secondary 恢复成原来的空休眠状态',
    );

    const instances = instancesOfDoc(second.state.viewInstances, docId);
    assert.equal(instances.length, 1, '不得凭空多出一条重复实例');
    const views = instances
      .map((item) => item.hostViewId)
      .filter((hostViewId): hostViewId is string => hostViewId !== null);
    assert.equal(views.length, 1, '真实 Host View 只有一个');
    assert.equal(second.callCount('openDocument'), 1, '恢复只该为这一份文档打开一次');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* H20 V1 比例精度：1% 量化，规则唯一且幂等（FIX-03）                    */
/* ================================================================== */

/**
 * 上一轮把"比例能不能被 V1 表达"写成"`Math.round(ratio*100)` 落在 25~75"，
 * 但从没说过这是**量化**而不是无损——契约是模糊的。这里把它钉死：
 *
 * - 规则只有一个：`round(ratio * 100)`，恢复时 `percent / 100`；
 * - 量化幂等 → "保存 → 恢复 → 再保存"写出来的字节完全一致（不漂移）；
 * - 量化结果越界（0.9 → 90）仍然拒绝，不会因为"先夹紧再写"而把布局写成另一个形状。
 *
 * 为什么不做严格无损：拖动产生的是任意浮点（`offset / span`）。要求精确可表达，
 * 等于用户拖过一次分隔条之后布局就再也存不下来。
 */
test('H20 V1 比例精度：1% 量化规则唯一、幂等，越界仍然拒绝', () => {
  assert.equal(v1SplitPercent(0.5), 50);
  assert.equal(v1SplitPercent(0.3333), 33);
  assert.equal(v1SplitPercent(0.75), 75);
  assert.equal(v1SplitPercent(0.755), 76);
  assert.equal(v1SplitPercent(Number.NaN), 25, '非有限值退到区间下界，不产生 NaN 比例');

  assert.equal(isV1ExpressibleRatio(0.1), false, '0.1 → 10，超出 V1 的 25~75');
  assert.equal(isV1ExpressibleRatio(0.2449), false, '量化成 24，写下去就变成另一个比例');
  assert.equal(isV1ExpressibleRatio(0.245), true, '量化成 25，落在区间内');
  assert.equal(isV1ExpressibleRatio(0.7549), true, '量化成 75');
  assert.equal(isV1ExpressibleRatio(0.9), false, '量化成 90');

  // 拖动到 0.3333：写 33，恢复成 0.33，再写还是 33（幂等，不漂移）
  const base = openInLive(liveState(), PRIMARY, 'a');
  const action = planSplit(base, PRIMARY, 'horizontal');
  const split = apply(base, action);
  const root = split.layoutTree.root;
  assert.equal(root.type, 'split');
  if (root.type !== 'split') return;
  const dragged = apply(split, { type: 'RESIZE_SPLIT', splitNodeId: root.nodeId, ratio: 0.3333 });
  const draggedRoot = dragged.layoutTree.root;
  assert.equal(draggedRoot.type === 'split' && Math.abs(draggedRoot.ratio - 0.3333) < 1e-9, true);

  const at = { workspaceKey: dragged.workspaceKey, now: () => new Date(0) };
  const first = serializeWorkspace(dragged, at);
  assert.ok(first);
  assert.equal(first.ui.splitRatio, 33, '写入的是量化后的整数百分比');

  const restored = apply(dragged, { type: 'SET_SPLIT_RATIO', ratio: first.ui.splitRatio });
  const restoredRoot = restored.layoutTree.root;
  assert.equal(
    restoredRoot.type === 'split' && Math.abs(restoredRoot.ratio - 0.33) < 1e-9,
    true,
    '恢复用的是 percent / 100（量化误差 ≤ 0.5 个百分点）',
  );
  const second = serializeWorkspace(restored, at);
  assert.ok(second);
  assert.equal(second.ui.splitRatio, 33);
  assert.equal(
    encodeSnapshot(first),
    encodeSnapshot(second),
    '量化必须幂等：同一时刻的两次往返必须写出完全相同的字节',
  );

  // 读取侧同样只接受整数百分比：33.5 属于"模糊比例"，不是这份协议的值
  const tampered = JSON.parse(encodeSnapshot(first)) as Record<string, unknown>;
  (tampered.ui as Record<string, unknown>).splitRatio = 33.5;
  assert.equal(validateSnapshot(tampered), null, '非整数比例必须整体丢弃');
  (tampered.ui as Record<string, unknown>).splitRatio = 76;
  assert.equal(validateSnapshot(tampered), null, '超出 25~75 的比例必须整体丢弃');
});

/* ================================================================== */
/* H21 单视图 + 同文档休眠组：两个槽指向同一份文档是合法状态            */
/* ================================================================== */

/**
 * **契约调整（REVIEW-FIX2 / FIX2-02）**：上一版把"单视图下两个槽指向同一份文档"
 * 一律当成修复前的重复记录丢弃。这个推断是错的：
 *
 * - 两个**不同**的组本来就可以同时打开同一份 Live 文档（E10 已经证明这是正常能力：
 *   一条 DocTab、各自独立的 Host View）；
 * - 用户把第二格收起之后那个组变成休眠组，`panes.secondary` 记的就是它：文档与第一格
 *   相同，但**组、实例、展示模式**都不同；
 * - V1 记录里只有 `tabIndex` 与 `mode`，**没有任何字段**能区分"历史错误映射"与
 *   "合法的同文档休眠组"。判断不了就不能丢——丢掉第二槽等于把用户的两格状态压成一格。
 *
 * 因此恢复侧不再做推断式过滤：第二槽照字面恢复成休眠组，实例在状态上允许 pending，
 * 真正需要显示/编辑时由现有的生产绑定动作（`openInGroup`）去拿 Host View。
 *
 * 旧断言（"重复的 secondary 槽不产生第二条实例"）之所以能通过，是因为它只检查
 * "实例少了不少"，拿不到"这个槽本来该有内容"的证据——它区分不了合法快照与历史错误
 * 记录，守着的其实是一个会丢数据的实现。
 */
test('H21 单视图 + 同文档休眠组：关联与展示模式必须保住，真实 View 不得复用', async () => {
  const roots = await makeRoots('ws-b4r3-h21-');
  const host = await startHost(roots, 'multi');
  try {
    const storage = new MemoryStorage();
    const first = makeHarness(host.url, storage);
    await first.bootLive();

    /* 1. 唯一那一格打开 a.md（Live / editor） */
    const opened = await first.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(opened.ok, true);
    const docId = first.state.tabs[0].docId;
    const primaryViewId = instanceFor(first.state.viewInstances, PRIMARY, docId)?.hostViewId ?? null;
    assert.ok(primaryViewId, '前提：第一格拿到真实 Host View');

    /* 2. 向右分屏 → 第二格打开**同一份**文档，并切成预览 */
    const splitAction = planSplit(first.state, PRIMARY, 'horizontal');
    first.dispatch(splitAction);
    const secondGroupId = splitAction.newGroupId;
    const rebound = await first.viewActions.openInGroup(docId, secondGroupId);
    assert.equal(rebound.status === 'created' || rebound.status === 'activated', true);
    first.dispatch({ type: 'SET_GROUP_MODE', groupId: secondGroupId, mode: 'preview' });

    assert.equal(first.state.tabs.length, 1, '前提：两个组共用同一条文档记录');
    assert.equal(first.state.viewGroups[secondGroupId]?.mode, 'preview');
    const secondViewId = instanceFor(first.state.viewInstances, secondGroupId, docId)?.hostViewId ?? null;
    assert.ok(secondViewId, '前提：第二格也有自己的真实 Host View');
    assert.notEqual(secondViewId, primaryViewId, '前提：两个 View 身份不同');

    /* 3. 收起第二组：组还在、Pane 没了 */
    first.dispatch({ type: 'COLLAPSE_GROUP', groupId: secondGroupId });
    assert.equal(listPanes(first.state.layoutTree).length, 1, '前提：只剩一格');
    assert.equal(
      instanceFor(first.state.viewInstances, secondGroupId, docId)?.hostViewId,
      secondViewId,
      '前提：收起不释放 Host View',
    );

    /* 4. 写 V1：两个槽指向同一个 tabIndex，模式各自不同 */
    const record = first.saveSnapshot();
    assert.equal(record.ui.layout, 'single');
    assert.equal(record.tabs.length, 1, '共享文档只有一份记录');
    assert.equal(record.panes.primary.tabIndex, 0);
    assert.equal(record.panes.secondary.tabIndex, 0, '第二槽记的是休眠组里那份同文档');
    assert.equal(record.panes.primary.mode, 'editor');
    assert.equal(record.panes.secondary.mode, 'preview');

    /* 5. 重新恢复：两个槽都要落地 */
    const second = makeHarness(host.url, storage);
    const report = await second.restore();
    assert.equal(report.status, 'restored');
    assert.equal(report.tabsRestored, 1);
    assert.equal(second.state.tabs.length, 1, '共享文档仍然只有一份记录');

    const panes = listPanes(second.state.layoutTree);
    assert.equal(panes.length, 1, '布局仍是单窗格');
    const visibleGroupId = panes[0].groupId;
    const visibleInstance = instanceFor(second.state.viewInstances, visibleGroupId, docId);
    assert.ok(visibleInstance, '可见组必须有这份文档的实例');
    assert.equal(second.state.viewGroups[visibleGroupId]?.mode, 'editor', '可见组的展示模式是 editor');

    const dormantInstance = instanceFor(second.state.viewInstances, SECONDARY, docId);
    assert.ok(dormantInstance, '休眠组的文档关联必须保住（不许当成重复记录丢掉）');
    assert.equal(
      dormantInstance.hostViewId,
      null,
      '休眠实例允许 pending：不抢可见组已经用着的那个 Host View',
    );
    assert.equal(second.state.viewGroups[SECONDARY]?.mode, 'preview', '休眠组的展示模式是 preview');

    const instances = instancesOfDoc(second.state.viewInstances, docId);
    assert.equal(instances.length, 2, '两个组各一条实例');
    const realViews = instances
      .map((item) => item.hostViewId)
      .filter((hostViewId): hostViewId is string => hostViewId !== null);
    assert.equal(realViews.length, 1, '只有一个真实 Host View：不得复用身份给第二条实例');
    assert.equal(new Set(realViews).size, 1);
    assert.equal(second.callCount('openDocument'), 1, '同一条文档记录只打开一次');

    /* 6. 恢复休眠组 → 生产绑定动作 → 正常编辑与保存 */
    const showPlan = planShowGroup(second.state, { groupId: SECONDARY });
    assert.equal(showPlan.ok, true, '休眠组必须能被放回树里');
    if (!showPlan.ok) return;
    second.dispatch(showPlan.action);
    assert.equal(listPanes(second.state.layoutTree).length, 2, '恢复后是两格');

    const bound = await second.viewActions.openInGroup(docId, SECONDARY);
    assert.equal(bound.status === 'created' || bound.status === 'activated', true);
    const dormantViewId = instanceFor(second.state.viewInstances, SECONDARY, docId)?.hostViewId ?? null;
    assert.ok(dormantViewId, '生产绑定动作给休眠组拿到一个真实 Host View');
    const visibleViewId = instanceFor(second.state.viewInstances, visibleGroupId, docId)?.hostViewId ?? null;
    assert.notEqual(dormantViewId, visibleViewId, '两个窗格各有自己的 View，身份不共用');

    const liveTab = second.state.tabs[0];
    const buffer = '# A\n\nH21 在恢复出来的休眠组里编辑并保存\n';
    const edited = await second.inner.applyEdit(
      liveTab.sessionId as string,
      buffer,
      liveTab.baseVersion,
      dormantViewId,
    );
    assert.equal(edited.status, 'APPLIED');
    const saved = await second.inner.saveDocument(
      liveTab.sessionId as string,
      liveTab.baseVersion as string,
      dormantViewId,
    );
    assert.equal(saved.status, 'COMMITTED');
    assert.equal(readFileSync(join(roots.rootA, 'a.md'), 'utf8'), buffer, '恢复出来的休眠组能正常保存到磁盘');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* H22 窗格数量守卫：三个以上窗格绝不可能是 V1 能表达的形状（FIX2-01）  */
/* ================================================================== */

/**
 * `planLegacySlots` 只有两个分支：两格（左右并排）与单格。上一版写完两格分支之后直接
 * 落到"单格"，**没有先把窗格数量挡住**——于是三个、四个窗格（尤其全是空窗格，或只有
 * 第一格有文档）会掉进单格分支：可见的第一格被写成 primary 槽，某个休眠组被写成
 * secondary 槽，剩下两格的归属静默消失。这类快照还会**覆盖**存储里原本有效的记录。
 *
 * 判据必须显式：`panes.length` 只能是 1 或 2。
 */
test('H22 三个以上窗格（含空窗格）必须判不可表达，绝不按单窗格写出有损快照', () => {
  const options = { workspaceKey: liveState().workspaceKey as string };

  /* ---------------- 三个空窗格，焦点在第一格 ---------------- */
  const twoEmpty = splitState(liveState(), PRIMARY, 'horizontal');
  const threeEmpty = splitState(twoEmpty, PRIMARY, 'vertical');
  const threeFocused = apply(threeEmpty, { type: 'FOCUS_GROUP', groupId: PRIMARY });
  assert.equal(listPanes(threeFocused.layoutTree).length, 3, '前提：三个窗格');
  assert.equal(threeFocused.focusedGroupId, PRIMARY, '前提：焦点在第一格');
  assert.equal(
    Object.values(threeFocused.viewGroups).every((group) => group.viewInstanceIds.length === 0),
    true,
    '前提：三个窗格全是空的',
  );
  assert.equal(planLegacySlots(threeFocused), null, '三个空窗格不可能被 V1 表达');
  assert.equal(legacyExpressible(threeFocused), false);
  assert.equal(serializeWorkspace(threeFocused, options), null);

  /* ---------------- 四个空窗格，焦点在第一格 ---------------- */
  const fourEmpty = apply(splitState(threeFocused, PRIMARY, 'horizontal'), {
    type: 'FOCUS_GROUP',
    groupId: PRIMARY,
  });
  assert.equal(listPanes(fourEmpty.layoutTree).length, 4, '前提：四个窗格');
  assert.equal(fourEmpty.focusedGroupId, PRIMARY);
  assert.equal(planLegacySlots(fourEmpty), null, '四个空窗格同样不可表达');
  assert.equal(serializeWorkspace(fourEmpty, options), null);

  /* ---------------- 多窗格里只有第一格有文档 ---------------- */
  const onlyFirstHasDoc = openInLive(threeFocused, PRIMARY, 'a');
  assert.equal(listPanes(onlyFirstHasDoc.layoutTree).length, 3);
  assert.equal(planLegacySlots(onlyFirstHasDoc), null, '剩下两格的归属没有地方写，不能只写第一格');
  assert.equal(serializeWorkspace(onlyFirstHasDoc, options), null);

  /* ---------------- 自动保存与主动 flush 都不得覆盖原快照 ---------------- */
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);
  const valid = serializeWorkspace(openInLive(liveState(), PRIMARY, 'a'), options);
  assert.ok(valid, '前提：单窗格是 V1 可表达的，先写一份有效快照');
  assert.equal(store.write(valid), 'written');
  const key = storageKeyFor(liveState().workspaceKey as string);
  const before = storage.map.get(key);
  assert.ok(before, '前提：刚写下的那把键里确实有内容');

  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspace(onlyFirstHasDoc, options),
  });
  autosave.schedule();
  assert.equal(autosave.flush(), 'skipped', '多窗格布局的写入必须被跳过');
  autosave.dispose();
  assert.equal(storage.map.get(key), before, '原有有效快照必须逐字节保留');

  /* ---------------- 单窗格与合法的左右双窗格仍然可表达 ---------------- */
  const single = openInLive(liveState(), PRIMARY, 'a');
  assert.equal(legacyExpressible(single), true);
  assert.ok(serializeWorkspace(single, options));

  const legalTwo = splitState(single, PRIMARY, 'horizontal');
  assert.equal(legacyExpressible(legalTwo), true, '左右两格仍是 V1 的原生形状');
  const twoSnapshot = serializeWorkspace(legalTwo, options);
  assert.ok(twoSnapshot);
  assert.equal(twoSnapshot.ui.layout, 'vertical');
  assert.notEqual(twoSnapshot.panes.primary.tabIndex, null);
  assert.notEqual(twoSnapshot.panes.secondary.tabIndex, null);
});
