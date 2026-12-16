/**
 * UI-F03-B4-R4-01：独立视图组标签栏与单实例操作的行为契约。
 *
 * 这一轮把"一个全局标签栏"换成"每个 ViewGroup 自己的标签栏"，因此要钉住的不是
 * 组件长什么样，而是三条**权威边界**：
 *
 * 1. **组内标签只有一个来源**：`ViewGroup.viewInstanceIds → ViewInstance → DocTab`。
 *    任何"再读一次 `state.tabs` 当标签列表"的实现都会让所有窗格显示同一份全局列表；
 * 2. **活动标签只有一个来源**：`ViewGroup.activeViewInstanceId`，组与组之间互不影响，
 *    而工作区的逻辑焦点仍然只有 `focusedGroupId` 一个；
 * 3. **关闭标签 = 关闭一个视图**（`closeView(viewInstanceId)`），整份文档的关闭是
 *    另一个可辨识的入口（`closeTab`）。两个入口混用会"关一格死两格"。
 *
 * 自我约束：
 * - 用生产 `workspaceReducer` / `planSplitLayout` / `createViewInstanceActions` /
 *   `closeViewInOrder` / `serializeWorkspace`，不复制简化逻辑；
 * - 需要真实 Host 的地方（H04 / H05 / H08 / H10 / H12 / H13 / H15）用临时工作区 +
 *   真实 LocalProvider；迟到响应用可控 Promise 卡住，不靠 sleep 抢时序；
 * - 断言落在状态、结论与真的发出去的请求上，绝不靠提示文案。
 */
import { withHeldStart, withFixtureCleanup } from '../helpers/bounded-waits.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { clampProjectWidth, DEFAULT_PROJECT_WIDTH, projectSidebarBounds } from '../../apps/shell/src/layout/project-sidebar-size.ts';
import { createDocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { closeViewInOrder, type CloseViewOutcome } from '../../apps/shell/src/state/close-view.ts';
import {
  activateDocumentInGroup,
  activateInstanceInGroup,
  describeOpenedDoc,
  groupTabRows,
  openedDocuments,
  quickOpenedDocumentView,
  type ActivateDeps,
} from '../../apps/shell/src/state/group-tabs.ts';
import { listPanes } from '../../apps/shell/src/state/layout-tree.ts';
import {
  legacyExpressible,
  legacySnapshotGaps,
  legacyTabMembershipExpressible,
  planSplitLayout,
} from '../../apps/shell/src/state/layout-operations.ts';
import {
  createViewInstanceActions,
  type ViewInstanceActions,
} from '../../apps/shell/src/state/view-instance-actions.ts';
import {
  createWorkspaceAutosave,
  createWorkspaceStore,
  decodeSnapshot,
  encodeSnapshot,
  isLegacySnapshotWritable,
  serializeWorkspace,
  serializeWorkspaceForWrite,
  storageKeyFor,
  LAST_KEY,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import {
  activeInstanceIdInGroup,
  visibleGroupIds,
} from '../../apps/shell/src/state/workspace-view-groups.ts';
import {
  instanceFor,
  instanceOf,
  instancesOfDoc,
  viewInstanceIdOf,
} from '../../apps/shell/src/state/workspace-view-instances.ts';
import type { ClientMode, DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import {
  MemoryStorage,
  makeHarness,
  makeRoots,
  nodeOf,
  startHost,
  type Harness,
  type Host,
} from '../helpers/s11c-harness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL_SRC = join(HERE, '../../apps/shell/src');

const PRIMARY = 'legacy-group:primary';
const SECONDARY = 'legacy-group:secondary';
const KEY = 'ws-b4r401-fixture-key';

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

/** 在某一组里打开一份文档（生产 action：登记记录 + 建实例 + 激活）。 */
function openIn(
  state: WorkspaceState,
  groupId: string,
  docId: string,
  options: { hostViewId?: string | null; dirty?: boolean } = {},
): WorkspaceState {
  const hostViewId = options.hostViewId ?? null;
  return apply(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: tab({ docId, path: `${docId}.md`, dirty: options.dirty === true }),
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
  options: { hostViewId?: string; dirty?: boolean } = {},
): WorkspaceState {
  const hostViewId = options.hostViewId ?? `view-${groupId}-${docId}`;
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
      dirty: options.dirty === true,
    }),
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId,
  });
}

/** 只登记实例、不改活动实例（构造"组里有多个标签但焦点还停在别处"的中间态）。 */
function linkIn(
  state: WorkspaceState,
  groupId: string,
  docId: string,
  hostViewId: string | null = null,
): WorkspaceState {
  return apply(state, {
    type: 'REGISTER_VIEW_INSTANCE',
    docId,
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId,
    activate: false,
  });
}

function liveState(workspaceKey = KEY): WorkspaceState {
  return apply(apply(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' }), {
    type: 'SET_WORKSPACE_KEY',
    workspaceKey,
  });
}

function planSplit(state: WorkspaceState, groupId: string) {
  const plan = planSplitLayout(state, { groupId, orientation: 'horizontal' });
  if (!plan.ok) assert.fail(`分割计划不成立（${groupId}）：${plan.code}`);
  return plan.action;
}

/** 两个窗格、各自一份不同文档（先在空窗格上分屏，避免新组复制文档）。 */
function twoEmptyGroups(): { state: WorkspaceState; left: string; right: string } {
  const split = planSplit(liveState(), PRIMARY);
  const state = apply(liveState(), split);
  return { state, left: PRIMARY, right: split.newGroupId };
}

const rowsOf = (state: WorkspaceState, groupId: string) =>
  groupTabRows(state.viewGroups[groupId], state.viewInstances, state.tabs, state.projects);

/* ------------------------------------------------------------------ */
/* 纯状态夹具：生产 reducer + 生产实例动作 + 注入的传输层               */
/* ------------------------------------------------------------------ */

interface Rig {
  getState(): WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  readonly actions: ViewInstanceActions;
  readonly activateDeps: ActivateDeps;
  /** 真的发出去的关闭请求（`close:<viewId>`）。 */
  readonly closes: string[];
  /** 绑定请求次数（纯状态夹具里没有 Host，读写都走这个计数）。 */
  readonly opens: string[];
  closeView(viewInstanceId: string): Promise<CloseViewOutcome>;
}

/**
 * 关闭与激活的**生产同构**装配。
 *
 * 刻意只替换"传输层"（`clientFor`），判定与执行全部是生产代码：
 * `closeViewInOrder` → `closeInstance` / `closeDoc`；`activateInstanceInGroup` →
 * `openInGroup`。这样 H06 / H07 / H09 / H11 可以在没有磁盘的情况下确定性地跑，
 * 而它们要验的正是"哪一格被摘掉、活动标签落到谁身上"这类纯状态语义。
 */
function rig(initial: WorkspaceState): Rig {
  let state = initial;
  const closes: string[] = [];
  const opens: string[] = [];
  const arbiter = createDocArbiter();

  const client = {
    async closeDocument(_sessionId: string, viewId: string) {
      closes.push(`close:${viewId}`);
      return { status: 'APPLIED' as const };
    },
    async openDocument(path: string) {
      opens.push(`open:${path}`);
      return {
        status: 'APPLIED' as const,
        document: {
          sessionId: `session-${path}`,
          viewId: `view-${path}`,
          content: `# ${path}\n`,
          baseVersion: 'sha256:aaa',
          revision: 1,
          dirty: false,
          documentState: 'CLEAN',
        },
      };
    },
  };

  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => state.mode,
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client as never,
    arbiter,
  });

  const activateDeps: ActivateDeps = {
    getState: () => state,
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    openInGroup: (docId, groupId, options) => actions.openInGroup(docId, groupId, options),
  };

  return {
    getState: () => state,
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    actions,
    activateDeps,
    closes,
    opens,
    closeView: (viewInstanceId) =>
      closeViewInOrder(
        {
          getState: () => state,
          gates: arbiter,
          confirmDiscard: () => true,
          closeInstance: (id) => actions.closeInstance(id),
          closeDocument: (docId) => actions.closeDoc(docId),
        },
        viewInstanceId,
      ),
  };
}

/** 真实 Host 上的关闭入口（与 Provider 的 `closeView` 同构，只省掉队列刷新那一步）。 */
function closeInHarness(harness: Harness, viewInstanceId: string): Promise<CloseViewOutcome> {
  return closeViewInOrder(
    {
      getState: () => harness.state,
      gates: harness.arbiter,
      confirmDiscard: () => true,
      closeInstance: (id) => harness.viewActions.closeInstance(id),
      closeDocument: (docId) => harness.viewActions.closeDoc(docId),
    },
    viewInstanceId,
  );
}

function activateDepsOf(harness: Harness): ActivateDeps {
  return {
    getState: () => harness.state,
    dispatch: (action) => harness.dispatch(action),
    openInGroup: (docId, groupId, options) => harness.wiring.openInGroup(docId, groupId, options),
  };
}

function docIdOf(harness: Harness, path: string): string {
  const found = harness.state.tabs.find((item) => item.path === path);
  assert.ok(found, `前提：${path} 已经打开`);
  return found.docId;
}

/* ================================================================== */
/* H01 组内标签集合与顺序                                               */
/* ================================================================== */

test('H01 组内标签集合与顺序只来自 viewInstanceIds：两个组互不共享', () => {
  const split = planSplit(liveState(), PRIMARY);
  let state = apply(liveState(), split);
  state = openInLive(state, PRIMARY, 'a');
  state = openInLive(state, PRIMARY, 'b');
  state = openInLive(state, PRIMARY, 'c');
  state = openIn(state, split.newGroupId, 'z', { hostViewId: 'view-z' });

  const left = rowsOf(state, PRIMARY);
  assert.deepEqual(
    left.map((row) => row.docId),
    ['a', 'b', 'c'],
    '顺序必须严格等于 viewInstanceIds（打开先后），不排序、不按文档表顺序',
  );
  assert.deepEqual(
    left.map((row) => row.viewInstanceId),
    [viewInstanceIdOf(PRIMARY, 'a'), viewInstanceIdOf(PRIMARY, 'b'), viewInstanceIdOf(PRIMARY, 'c')],
    '每个标签的身份是 viewInstanceId',
  );
  assert.deepEqual(left.map((row) => row.active), [false, false, true], '活动标签来自 activeViewInstanceId');
  assert.equal(new Set(left.map((row) => row.viewInstanceId)).size, 3, '组内身份唯一');

  const right = rowsOf(state, split.newGroupId);
  assert.deepEqual(right.map((row) => row.docId), ['z'], '另一组只有自己的标签');
  assert.equal(right[0].active, true);

  /*
   * 同一份文档可以同时出现在两个组（各是独立实例），但**组内不重复**：
   * 这里把 a 也放进右组，左边不会因此多出一行。
   */
  const shared = linkIn(state, split.newGroupId, 'a', 'view-shared');
  assert.deepEqual(rowsOf(shared, split.newGroupId).map((row) => row.docId), ['z', 'a']);
  assert.deepEqual(rowsOf(shared, PRIMARY).map((row) => row.docId), ['a', 'b', 'c']);
  assert.equal(
    instancesOfDoc(shared.viewInstances, 'a').length,
    2,
    '一份文档两个视图：记录只有一条，实例有两条（H13 验它们共享缓冲）',
  );
  assert.equal(shared.tabs.filter((item) => item.docId === 'a').length, 1, '文档记录仍然只有一条');
});

/* ================================================================== */
/* H02 第三组 / 第四组的活动标签                                        */
/* ================================================================== */

test('H02 三格、四格里每组各有自己的活动标签，焦点仍只有 focusedGroupId 一个', () => {
  const first = planSplit(liveState(), PRIMARY);
  let state = apply(liveState(), first);
  const second = planSplit(state, PRIMARY);
  state = apply(state, second);
  const panes = listPanes(state.layoutTree).map((pane) => pane.groupId);
  assert.equal(panes.length, 3, '前提：三格');

  const [left, top, bottom] = panes;
  state = openInLive(state, left, 'a');
  state = openInLive(state, top, 'b');
  state = openInLive(state, bottom, 'c');

  assert.equal(activeInstanceIdInGroup(state.viewGroups, left), viewInstanceIdOf(left, 'a'));
  assert.equal(activeInstanceIdInGroup(state.viewGroups, top), viewInstanceIdOf(top, 'b'));
  assert.equal(activeInstanceIdInGroup(state.viewGroups, bottom), viewInstanceIdOf(bottom, 'c'));

  /* 第三格的活动标签不是第一格的翻版：这正是不许读全局活动文档的原因。 */
  assert.deepEqual(rowsOf(state, top).map((row) => [row.docId, row.active]), [['b', true]]);
  assert.deepEqual(rowsOf(state, bottom).map((row) => [row.docId, row.active]), [['c', true]]);

  /*
   * 一组里挂两个标签：`active` 必须跟着 `activeViewInstanceId`，未激活的那一行不得
   * 被误标。
   *
   * 注意**本段不能**判别"活动标记永远取第一行"这类错误：这里的 `b` 既是活动标签、
   * 又恰好排在第一位，变异与正确实现在本场景下输出完全相同（都是 `[b:true, e:false]`）。
   * 也就是说 H02 只钉住"活动标记不得等于最后一行 / 未激活标签不得误标"，不证明
   * "活动标签不是第一行"。真正咬住该变异（M9）的是 H01（活动标签是第三行）与
   * H15（迟到绑定后活动标签是第二个）。详见 docs/36 §18.8。
   */
  state = openInLive(state, top, 'e');
  state = apply(state, { type: 'ACTIVATE_VIEW_INSTANCE', viewInstanceId: viewInstanceIdOf(top, 'b') });
  assert.deepEqual(
    rowsOf(state, top).map((row) => [row.docId, row.active]),
    [
      ['b', true],
      ['e', false],
    ],
    '活动标签是 b（第一行）；排在后面的 e 不得被误标',
  );

  /* 第四格：继续分割最右一格，新组默认带一份 pending 的 c。 */
  const third = planSplit(state, bottom);
  state = apply(state, third);
  const four = listPanes(state.layoutTree).map((pane) => pane.groupId);
  assert.equal(four.length, 4, '前提：四格');
  const rowsFourth = rowsOf(state, third.newGroupId);
  assert.deepEqual(rowsFourth.map((row) => row.docId), ['c'], '新格继承源格当前文档，只有一份');
  assert.equal(rowsFourth[0].active, true);
  assert.equal(rowsFourth[0].pending, true, '新格的 Host View 还没绑，标签上必须能看出来');

  /* 逻辑焦点仍然只有一个，并且它一定在可见组里。 */
  assert.equal(visibleGroupIds(state.layoutTree).includes(state.focusedGroupId), true);
  assert.equal(
    Object.values(state.viewGroups).filter((group) => group.activeViewInstanceId !== null).length >= 3,
    true,
    '多个组可以同时有活动标签——"活动"不是全局唯一，只有逻辑焦点唯一',
  );
});

/* ================================================================== */
/* H03 切换标签不影响其他组                                             */
/* ================================================================== */

test('H03 切换标签只改本组活动实例；其他组的活动实例与实例集合一个字节都不动', async () => {
  const split = planSplit(liveState(), PRIMARY);
  let state = apply(liveState(), split);
  const right = split.newGroupId;
  state = openInLive(state, PRIMARY, 'a');
  state = openInLive(state, PRIMARY, 'b');
  state = openInLive(state, right, 'z');
  state = linkIn(state, PRIMARY, 'c', 'view-c');

  const rigged = rig(state);
  const before = rigged.getState();
  const rightGroupBefore = before.viewGroups[right];
  const rightInstancesBefore = before.viewInstances[rightGroupBefore.activeViewInstanceId as string];

  const outcome = await activateInstanceInGroup(rigged.activateDeps, viewInstanceIdOf(PRIMARY, 'a'));
  assert.equal(outcome.status, 'activated');
  assert.equal(outcome.errorCode, null);

  const after = rigged.getState();
  assert.equal(activeInstanceIdInGroup(after.viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'a'));
  assert.equal(
    activeInstanceIdInGroup(after.viewGroups, right),
    rightGroupBefore.activeViewInstanceId,
    '另一组的活动实例必须原样保留',
  );
  assert.equal(after.viewGroups[right], rightGroupBefore, '另一组的组状态必须是同一个引用（不可变更新）');
  assert.equal(
    after.viewInstances[rightGroupBefore.activeViewInstanceId as string],
    rightInstancesBefore,
    '另一组的实例记录不得被改写',
  );
  assert.equal(after.focusedGroupId, PRIMARY, '点标签 = 把逻辑焦点放到这一组');
  /* 本组的实例集合不变：激活只是换"哪一个在前面"。 */
  assert.deepEqual(after.viewGroups[PRIMARY].viewInstanceIds, before.viewGroups[PRIMARY].viewInstanceIds);
  /* 未绑定实例（demo / 无 Host）激活是零请求的。 */
  assert.deepEqual(rigged.opens, [], '激活已存在的实例不得发起任何绑定请求');
});

/* ================================================================== */
/* H04 已绑定标签零请求                                                */
/* ================================================================== */

test('H04 已绑定的标签重复激活不重复打开 Host View（真实 Host 计数）', async () => {
  const storage = new MemoryStorage();
  const host = await startHost(await makeRoots('ws-b4r401-h04-'), 'legacy');
  try {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docId = docIdOf(harness, 'a.md');
    const instance = instanceFor(harness.state.viewInstances, PRIMARY, docId);
    assert.ok(instance && instance.hostViewId !== null, '前提：这一格已经绑上真实 Host View');
    const opened = harness.callCount('openDocument');
    assert.equal(opened, 1);

    const deps = activateDepsOf(harness);
    const first = await activateInstanceInGroup(deps, instance.viewInstanceId);
    const second = await activateInstanceInGroup(deps, instance.viewInstanceId);
    assert.equal(first.status, 'activated');
    assert.equal(second.status, 'activated');
    assert.equal(harness.callCount('openDocument'), opened, '已绑定实例的激活必须零请求');
    assert.equal(
      instanceFor(harness.state.viewInstances, PRIMARY, docId)?.hostViewId,
      instance.hostViewId,
      'Host View 身份不得被换掉',
    );
    assert.equal(harness.state.viewInstances[instance.viewInstanceId], instance, '实例记录不得被重写');
  } finally {
    await host.close();
  }
});

/* ================================================================== */
/* H05 pending 标签经生产动作绑定                                       */
/* ================================================================== */

test('H05 pending 标签由生产动作补绑：恰好一次 open，绑定身份与另一格不同', async () => {
  const storage = new MemoryStorage();
  const host = await startHost(await makeRoots('ws-b4r401-h05-'), 'legacy');
  try {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docId = docIdOf(harness, 'a.md');
    const leftView = instanceFor(harness.state.viewInstances, PRIMARY, docId)?.hostViewId ?? null;
    assert.ok(leftView);

    const split = planSplit(harness.state, PRIMARY);
    harness.dispatch(split);
    const right = split.newGroupId;
    const pending = instanceFor(harness.state.viewInstances, right, docId);
    assert.ok(pending, '新格默认带一份源格文档');
    assert.equal(pending.hostViewId, null, '前提：它是 pending');
    const opened = harness.callCount('openDocument');

    const outcome = await activateInstanceInGroup(activateDepsOf(harness), pending.viewInstanceId);
    assert.equal(outcome.status, 'bound', '这次激活真的建了 Host View');
    assert.equal(harness.callCount('openDocument'), opened + 1, '只发一次 open');

    const bound = instanceFor(harness.state.viewInstances, right, docId);
    assert.ok(bound && bound.hostViewId !== null, '实例必须真的绑上');
    assert.notEqual(bound.hostViewId, leftView, '两个窗格不得共用同一个 Host View');
    assert.equal(activeInstanceIdInGroup(harness.state.viewGroups, right), bound.viewInstanceId);
    assert.equal(harness.state.focusedGroupId, right, '激活同时把逻辑焦点放到这一格');
  } finally {
    await host.close();
  }
});

/* ================================================================== */
/* H06 关闭非活动标签                                                   */
/* ================================================================== */

test('H06 关闭非活动标签：只摘掉那一格，本组活动标签与其他标签原样保留', async () => {
  const { state: base, left, right } = twoEmptyGroups();
  let state = openInLive(base, left, 'a');
  state = openInLive(state, left, 'b');
  state = openInLive(state, left, 'c');
  /* 另一格也看 a：于是 left 里的 a 不是"最后一份实例"，这次关闭才是纯单格语义。 */
  state = linkIn(state, right, 'a', 'view-right-a');

  const rigged = rig(state);
  const outcome = await rigged.closeView(viewInstanceIdOf(left, 'a'));
  assert.equal(outcome.status, 'closed');
  assert.equal(outcome.scope, 'instance', '还有别的格显示同一份文档 → 只能是单实例关闭');

  const after = rigged.getState();
  assert.deepEqual(after.viewGroups[left].viewInstanceIds, [
    viewInstanceIdOf(left, 'b'),
    viewInstanceIdOf(left, 'c'),
  ]);
  assert.equal(
    activeInstanceIdInGroup(after.viewGroups, left),
    viewInstanceIdOf(left, 'c'),
    '关闭非活动标签不得改变本组活动标签',
  );
  assert.equal(instanceOf(after.viewInstances, viewInstanceIdOf(left, 'a')), null, '那一格必须被摘掉');
  assert.equal(instanceFor(after.viewInstances, right, 'a')?.hostViewId, 'view-right-a', '另一格的视图原样保留');
  assert.equal(after.tabs.some((item) => item.docId === 'a'), true, '共享记录必须保留');
  assert.equal(after.tabs.some((item) => item.docId === 'b'), true);
});

/* ================================================================== */
/* H07 关闭活动标签选相邻                                               */
/* ================================================================== */

test('H07 关闭活动标签：按本组相邻顺序选下一个（先右邻、再左邻），越界才置空', async () => {
  let state = liveState();
  state = openInLive(state, PRIMARY, 'a');
  state = openInLive(state, PRIMARY, 'b');
  state = openInLive(state, PRIMARY, 'c');

  /*
   * 前提必须是"**中间的 b 是活动标签**"。
   *
   * 三次打开之后活动的是最后打开的 c，直接关 b 就成了"关非活动标签"，右邻规则根本
   * 没被触发——第一版就是这么写的，M5 变异（永远选第一个）因此存活。显式把 b 设为
   * 活动，这条用例才真的在测"关活动标签怎么选下一个"。
   */
  state = apply(state, { type: 'ACTIVATE_VIEW_INSTANCE', viewInstanceId: viewInstanceIdOf(PRIMARY, 'b') });
  assert.equal(activeInstanceIdInGroup(state.viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'b'), '前提：b 是活动标签');

  /* 关中间的 b（活动）：右邻 c 接手。 */
  const first = rig(state);
  const outcome = await first.closeView(viewInstanceIdOf(PRIMARY, 'b'));
  assert.equal(outcome.status, 'closed');
  assert.equal(activeInstanceIdInGroup(first.getState().viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'c'));

  /* 再关 c（活动、且在最右）：左邻 a 接手。 */
  const outcomeSecond = await first.closeView(viewInstanceIdOf(PRIMARY, 'c'));
  assert.equal(outcomeSecond.status, 'closed');
  assert.equal(activeInstanceIdInGroup(first.getState().viewGroups, PRIMARY), viewInstanceIdOf(PRIMARY, 'a'));

  /* 最后一份：整份关闭（记录一起收掉），组还在、活动实例为 null。 */
  const outcomeLast = await first.closeView(viewInstanceIdOf(PRIMARY, 'a'));
  assert.equal(outcomeLast.status, 'closed');
  assert.equal(outcomeLast.scope, 'document');
  const last = first.getState();
  assert.equal(activeInstanceIdInGroup(last.viewGroups, PRIMARY), null);
  assert.deepEqual(last.viewGroups[PRIMARY].viewInstanceIds, []);
  assert.equal(last.tabs.length, 0, '没有视图的文档记录按整份关闭收掉（keepRecord 只用于事务中间态）');
  assert.equal(listPanes(last.layoutTree).length, 1, '窗格本身必须还在（H11 单独验空状态）');
});

/* ================================================================== */
/* H08 同文档双实例只关一格                                             */
/* ================================================================== */

test('H08 同一份文档在两个组各有一个 Host View：关一格不影响另一格与共享记录', async () => {
  const storage = new MemoryStorage();
  const host = await startHost(await makeRoots('ws-b4r401-h08-'), 'legacy');
  try {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docId = docIdOf(harness, 'a.md');

    const split = planSplit(harness.state, PRIMARY);
    harness.dispatch(split);
    const right = split.newGroupId;
    const pending = instanceFor(harness.state.viewInstances, right, docId);
    assert.ok(pending);
    const bound = await activateInstanceInGroup(activateDepsOf(harness), pending.viewInstanceId);
    assert.equal(bound.status, 'bound');
    const rightInstance = instanceFor(harness.state.viewInstances, right, docId);
    const leftInstance = instanceFor(harness.state.viewInstances, PRIMARY, docId);
    assert.ok(rightInstance && leftInstance);
    assert.notEqual(rightInstance.hostViewId, leftInstance.hostViewId, '前提：两个窗格各有自己的 View');

    const closed = await closeInHarness(harness, rightInstance.viewInstanceId);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.scope, 'instance', '还有另一格 → 单实例关闭');
    assert.equal(harness.callCount('closeDocument'), 1, '只释放这一个 Host View');

    const after = harness.state;
    assert.equal(instanceFor(after.viewInstances, right, docId), null, '关掉的那一格必须消失');
    const survivor = instanceFor(after.viewInstances, PRIMARY, docId);
    assert.ok(survivor, '另一格必须保留');
    assert.equal(survivor.hostViewId, leftInstance.hostViewId, '另一格的 Host View 身份不得被换');
    assert.equal(after.tabs.filter((item) => item.docId === docId).length, 1, '共享记录只有一条');
    assert.equal(rowsOf(after, PRIMARY).length, 1, '另一格的标签栏里它还在');
    assert.equal(rowsOf(after, right).length, 0, '关掉的那一格标签栏变空，但窗格还在');
    assert.ok(listPanes(after.layoutTree).some((pane) => pane.groupId === right), '窗格不得被删掉');

    /* 剩下的那一格能正常编辑并保存到磁盘：关一格没有破坏共享会话的能力凭据。 */
    const liveTab = after.tabs.find((item) => item.docId === docId);
    assert.ok(liveTab?.sessionId);
    const edited = await harness.inner.applyEdit(
      liveTab.sessionId as string,
      '# A\nsecond pane survived\n',
      liveTab.baseVersion,
      survivor.hostViewId,
    );
    assert.equal(edited.status, 'APPLIED');
    const saved = await harness.inner.saveDocument(
      liveTab.sessionId as string,
      liveTab.baseVersion as string,
      survivor.hostViewId,
    );
    assert.equal(saved.status, 'COMMITTED');
  } finally {
    await host.close();
  }
});

/* ================================================================== */
/* H09 最后一个脏实例拒绝关闭                                           */
/* ================================================================== */

test('H09 最后一个实例有未保存草稿：明确拒绝，零请求，草稿与标签都在', async () => {
  let state = liveState();
  state = openInLive(state, PRIMARY, 'a', { dirty: true });
  const rigged = rig(state);

  const outcome = await rigged.closeView(viewInstanceIdOf(PRIMARY, 'a'));
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_DRAFT_UNSAVED');
  assert.equal(outcome.scope, 'none');
  assert.deepEqual(rigged.closes, [], '拒绝必须发生在任何请求之前');

  const after = rigged.getState();
  assert.equal(rowsOf(after, PRIMARY).length, 1, '标签必须还在');
  assert.equal(after.tabs.length, 1, '记录必须还在');
  assert.equal(after.tabs[0].dirty, true, '草稿必须还在（这就是拒绝的全部意义）');
  assert.equal(after.tabs[0].buffer.includes('# a.md'), true, '缓冲原样保留');
});

/* ================================================================== */
/* H10 关闭失败不移除标签                                               */
/* ================================================================== */

test('H10 Host 不可达时关闭失败：实例、绑定身份与标签全部原样保留', async () => {
  const storage = new MemoryStorage();
  const host = await startHost(await makeRoots('ws-b4r401-h10-'), 'legacy');
  const harness = makeHarness(host.url, storage);
  await harness.bootLive();
  await harness.opener.openNode(nodeOf('a.md', null), null);
  const docId = docIdOf(harness, 'a.md');
  const split = planSplit(harness.state, PRIMARY);
  harness.dispatch(split);
  const right = split.newGroupId;
  const pending = instanceFor(harness.state.viewInstances, right, docId);
  assert.ok(pending);
  await activateInstanceInGroup(activateDepsOf(harness), pending.viewInstanceId);
  const target = instanceFor(harness.state.viewInstances, right, docId);
  assert.ok(target && target.hostViewId !== null);
  const before = harness.state;

  /* 真实网络失败：把 Host 关掉再点关闭。 */
  await host.close();
  const outcome = await closeInHarness(harness, target.viewInstanceId);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.errorCode, 'ERR_STORAGE_IO');

  const after = harness.state;
  assert.equal(instanceOf(after.viewInstances, target.viewInstanceId), before.viewInstances[target.viewInstanceId], '实例必须原样保留');
  assert.equal(after.viewGroups[right].viewInstanceIds.length, 1, '标签必须还在');
  assert.equal(after.tabs.length, before.tabs.length, '文档记录不得消失');
  assert.equal(rowsOf(after, right).length, 1, '界面上那个标签还在');
});

/* ================================================================== */
/* H11 关掉最后一个组内标签后仍保留空窗格                               */
/* ================================================================== */

test('H11 关掉组内最后一个标签：窗格保留为空，不得把别的组的文档带进来', async () => {
  const { state: base, left, right } = twoEmptyGroups();
  let state = openInLive(base, left, 'a');
  state = openInLive(state, right, 'b');
  const rigged = rig(state);

  const outcome = await rigged.closeView(viewInstanceIdOf(left, 'a'));
  assert.equal(outcome.status, 'closed');

  const after = rigged.getState();
  assert.equal(listPanes(after.layoutTree).length, 2, '窗格数量不变：关标签不是收窗格');
  assert.equal(after.viewGroups[left].viewInstanceIds.length, 0, '这一格空了');
  assert.equal(activeInstanceIdInGroup(after.viewGroups, left), null);
  assert.deepEqual(rowsOf(after, left), [], '空组必须给出空列表，而不是显示别人的文档');
  assert.equal(
    instanceFor(after.viewInstances, left, 'b'),
    null,
    '现有的"空组收养还开着的文档"兼容行为不得把另一组的文档带进这一格',
  );
  /* 另一组完全不受影响。 */
  assert.equal(activeInstanceIdInGroup(after.viewGroups, right), viewInstanceIdOf(right, 'b'));
  assert.deepEqual(rowsOf(after, right).map((row) => row.docId), ['b']);
  assert.equal(after.tabs.some((item) => item.docId === 'b'), true);
  assert.equal(after.tabs.some((item) => item.docId === 'a'), false);
});

/* ================================================================== */
/* H12 无实例记录可重新激活并保存                                       */
/* ================================================================== */

test('H12 没有视图的文档记录：保留在「已打开文档」里，可重新激活并真的保存到磁盘', async () => {
  const storage = new MemoryStorage();
  const roots = await makeRoots('ws-b4r401-h12-');
  const host = await startHost(roots, 'legacy');
  try {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docId = docIdOf(harness, 'a.md');
    const instance = instanceFor(harness.state.viewInstances, PRIMARY, docId);
    assert.ok(instance);

    /*
     * 构造"只剩记录"的状态：走生产 reducer 的 `CLOSE_VIEW_INSTANCE` + `keepRecord`。
     * 这是关闭事务在确认"真的关完"之前用的形态（PRE-03）：记录里可能还有草稿，
     * 因此它绝不能被自动删掉。
     */
    harness.dispatch({
      type: 'CLOSE_VIEW_INSTANCE',
      viewInstanceId: instance.viewInstanceId,
      keepRecord: true,
    });
    const stripped = harness.state;
    assert.equal(instancesOfDoc(stripped.viewInstances, docId).length, 0, '前提：真的没有视图了');
    const record = openedDocuments(stripped).find((row) => row.docId === docId);
    assert.ok(record, '记录必须留在「已打开文档」里');
    assert.equal(record.hasInstance, false);
    assert.equal(describeOpenedDoc(record), '没有视图（记录与草稿仍保留）');
    assert.deepEqual(rowsOf(stripped, PRIMARY), [], '组内标签栏里当然没有它');
    assert.equal(
      stripped.tabs.some((item) => item.docId === docId),
      true,
      '无实例记录绝不能被自动删除',
    );

    /* 重新激活：走生产绑定动作，真的为这一格开一个 Host View。 */
    const opened = harness.callCount('openDocument');
    const outcome = await activateDocumentInGroup(activateDepsOf(harness), docId, PRIMARY);
    assert.equal(outcome.status, 'bound', '没有实例 → 必须真的建一个');
    assert.equal(harness.callCount('openDocument'), opened + 1);
    const revived = instanceFor(harness.state.viewInstances, PRIMARY, docId);
    assert.ok(revived && revived.hostViewId !== null);
    assert.deepEqual(rowsOf(harness.state, PRIMARY).map((row) => row.docId), [docId]);

    /* 能编辑、能写盘：重新激活不是"看起来有标签"。 */
    const liveTab = harness.state.tabs.find((item) => item.docId === docId);
    assert.ok(liveTab?.sessionId);
    const buffer = '# A\nrevived and saved\n';
    const edited = await harness.inner.applyEdit(
      liveTab.sessionId as string,
      buffer,
      liveTab.baseVersion,
      revived.hostViewId,
    );
    assert.equal(edited.status, 'APPLIED');
    const saved = await harness.inner.saveDocument(
      liveTab.sessionId as string,
      liveTab.baseVersion as string,
      revived.hostViewId,
    );
    assert.equal(saved.status, 'COMMITTED');
    assert.equal(readFileSync(join(roots.rootA, 'a.md'), 'utf8'), buffer, '真的写进了磁盘');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* H13 共享会话                                                         */
/* ================================================================== */

test('H13 同一份文档的两个标签共享 buffer / dirty / 会话：一组只剩一条记录', () => {
  const split = planSplit(liveState(), PRIMARY);
  let state = apply(liveState(), split);
  const right = split.newGroupId;
  state = openInLive(state, PRIMARY, 'a');
  /* 第二个窗格看同一份文档：实例由 reducer 建（pending），共享同一条记录。 */
  state = linkIn(state, right, 'a', null);

  const before = state.tabs.find((item) => item.docId === 'a');
  assert.ok(before);
  assert.equal(before.dirty, false);

  const edited = '# A\n用户在这一格敲了一个字\n';
  state = apply(state, { type: 'EDIT_DOC', docId: 'a', text: edited });

  const record = state.tabs.find((item) => item.docId === 'a');
  assert.ok(record);
  assert.equal(state.tabs.length, 1, '一份文档只有一条记录');
  assert.equal(record.buffer, edited, '两个标签看到的是同一份缓冲');
  assert.equal(record.dirty, true);
  assert.equal(record.sessionId, before.sessionId, '会话只有一条');

  const leftRow = rowsOf(state, PRIMARY)[0];
  const rightRow = rowsOf(state, right)[0];
  assert.equal(leftRow.dirty, true);
  assert.equal(rightRow.dirty, true, '另一格的标签也必须显示未保存');
  assert.equal(leftRow.docId, rightRow.docId);
  assert.notEqual(leftRow.viewInstanceId, rightRow.viewInstanceId, '两个标签是两个视图实例');
  assert.equal(
    instancesOfDoc(state.viewInstances, 'a').every(
      (instance) => instance.hostViewId === null || instance.hostViewId !== '',
    ),
    true,
  );
});

/* ================================================================== */
/* H14 V1 快照保护                                                      */
/* ================================================================== */

test('H14 组内多个标签：序列化仍合法，但成员关系缺口期间不得覆盖旧快照', () => {
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);

  /* 1) 先写一份**合法**快照：单窗格、一份文档。 */
  const valid = openInLive(liveState(), PRIMARY, 'a');
  const snapshot = serializeWorkspace(valid, { workspaceKey: KEY });
  assert.ok(snapshot, '前提：单窗格单标签是 V1 可表达的');
  assert.equal(legacyTabMembershipExpressible(valid), true);
  assert.equal(store.write(snapshot), 'written');
  const recordBefore = storage.getItem(storageKeyFor(KEY));
  const pointerBefore = storage.getItem(LAST_KEY);
  assert.ok(recordBefore && pointerBefore);

  /* 2) 同一格里再开两份文档 → 组内成员关系与顺序写不进 V1（必须被**识别**）。 */
  let crowded = openInLive(valid, PRIMARY, 'b');
  crowded = openInLive(crowded, PRIMARY, 'c');
  assert.equal(legacyTabMembershipExpressible(crowded), false, '组内三个标签不可表达');
  assert.equal(
    legacySnapshotGaps(crowded).membership,
    true,
    '披露判据必须报出"组内标签写不下"',
  );
  assert.equal(legacySnapshotGaps(crowded).shape, false, '形状仍然合法：单窗格');

  /*
   * 3) **识别 ≠ 序列化失败 ≠ 允许落盘**（三个层次必须分开）。
   *
   * - A 序列化能力：`serializeWorkspace` 仍然能产出一份**合法** V1 记录（本段验证）；
   * - B 可恢复性：组内成员关系写不进 V1（`legacySnapshotGaps().membership`）；
   * - C 写入许可：G 项严格方案 A（产品负责人已批准）——只要 B 不成立，就**不得覆盖**
   *   存储里的有效旧快照，`isLegacySnapshotWritable` 为 false，写入得 `'skipped'`。
   *
   * 前两轮的错误是把 B 当成"要不要写"的唯一理由：要么照常覆盖（旧行为），要么把
   * 判定塞进序列化器（会连序列化契约一起改掉）。现在序列化器只管 A，写入许可在
   * 持久化层单独回答 C。
   */
  assert.equal(isLegacySnapshotWritable(crowded), false, '成员关系写不下 → 不允许覆盖旧快照');
  const written = serializeWorkspace(crowded, { workspaceKey: KEY });
  assert.ok(written, 'A 不受影响：形状可表达时序列化器仍要产出合法 V1');

  /* 3a) 三份文档一条不少地进入记录（这才是"文档不丢"的硬契约）。 */
  assert.deepEqual(
    written.tabs.map((item) => item.path),
    ['a.md', 'b.md', 'c.md'],
    '三个标签对应三份文档，一条都不能少',
  );
  /* 3b) 槽只记"这一格在看哪份"：活动标签是 c → 下标 2。 */
  assert.equal(written.panes.primary.tabIndex, 2, '槽必须指向活动标签');
  assert.equal(written.panes.secondary.tabIndex, null);

  /*
   * 3c) **结构没有被偷偷扩成 V2**：槽仍然只有 `tabIndex` + `mode`，整份记录仍然是
   * 那 8 个白名单字段。组内成员关系与顺序在 V1 里没有任何字段可写——这就是要披露的
   * 那个缺口本身，不是可以临时补一个数组进去的地方（那属于下一轮的 V1+）。
   */
  assert.deepEqual(Object.keys(written.panes.primary).sort(), ['mode', 'tabIndex']);
  assert.deepEqual(
    Object.keys(written).sort(),
    ['activeProjectId', 'expandedByProject', 'panes', 'savedAt', 'tabs', 'ui', 'version', 'workspaceKey'],
  );
  assert.equal(
    JSON.stringify(written).includes('viewInstance'),
    false,
    '运行期实例身份一律不得进入存储（否则就成了另一种格式）',
  );

  /* 4) 写进去的记录仍然是**合法 V1**：能被原样解码，三份文档都在，可恢复。 */
  assert.deepEqual(decodeSnapshot(encodeSnapshot(written)), written);
  assert.deepEqual(
    decodeSnapshot(encodeSnapshot(written))?.tabs.map((item) => item.path),
    ['a.md', 'b.md', 'c.md'],
  );

  /*
   * 5) **持久化写入许可**：C 不成立 → `'skipped'`，存储里的旧记录**逐字节不变**
   *    （形状、比例、焦点与旧文档都保住了；本会话新开的 b/c 不进入旧版快照，
   *    这是严格方案 A 的已知代价，界面必须如实披露）。
   */
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(crowded, { workspaceKey: KEY }),
  });
  assert.equal(autosave.flush(), 'skipped', '成员关系缺口期间不得写入');
  assert.equal(storage.getItem(storageKeyFor(KEY)), recordBefore, '旧快照必须逐字节保持原样');
  assert.equal(storage.getItem(LAST_KEY), pointerBefore, '工作区指针也不得被动');

  /* 6) 形状判据与披露判据必须分开：格里有多个标签**不**等于布局不可操作。 */
  assert.equal(legacyExpressible(crowded), true, '组内多标签不影响"布局可表达"，按钮不该变灰');
  assert.equal(listPanes(crowded.layoutTree).length, 1);

  /* 7) 关掉多出来的标签之后披露消失——证明判据按状态求值，不是永久钉住。 */
  const loosened = apply(crowded, {
    type: 'CLOSE_VIEW_INSTANCE',
    viewInstanceId: viewInstanceIdOf(PRIMARY, 'c'),
    keepRecord: true,
  });
  const loosened2 = apply(loosened, {
    type: 'CLOSE_VIEW_INSTANCE',
    viewInstanceId: viewInstanceIdOf(PRIMARY, 'b'),
    keepRecord: true,
  });
  assert.equal(legacyTabMembershipExpressible(loosened2), true);
  assert.equal(legacySnapshotGaps(loosened2).membership, false);
  assert.equal(isLegacySnapshotWritable(loosened2), true, '缺口消失后写入许可恢复');
  /*
   * 记录还在：`keepRecord` 让 b / c 变成"没有视图的记录"，它们**不会**被自动删除
   * （PRE 的脏草稿就靠这条活下来），所以下一次写入仍要把它们带上。
   */
  assert.equal(loosened2.tabs.length, 3, '无实例的记录不得被顺手删掉');
  const fresh = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(loosened2, { workspaceKey: KEY }),
  });
  assert.equal(fresh.flush(), 'written', '缺口消失后恢复正常写入');
  const finalRecord = storage.getItem(storageKeyFor(KEY));
  assert.ok(finalRecord && finalRecord !== recordBefore);
  assert.equal(decodeSnapshot(finalRecord)?.tabs.length, 3, '关掉视图不等于关掉文档记录');
});

/* ================================================================== */
/* H15 迟到绑定不抢占                                                   */
/* ================================================================== */

test('H15 迟到的绑定响应不得抢占用户后选的标签：活动标签仍是后选那一个', async () => {
  const storage = new MemoryStorage();
  const roots = await makeRoots('ws-b4r401-h15-');
  const host = await startHost(roots, 'legacy');
  await withFixtureCleanup("124 H15", host, roots, async () => {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docA = docIdOf(harness, 'a.md');

    const split = planSplit(harness.state, PRIMARY);
    harness.dispatch(split);
    const right = split.newGroupId;
    /* 新格里 a 是 pending；再往这一格打开 n1.md，它会真的绑上 Host View。 */
    await harness.opener.openNode(nodeOf('n1.md', null), null, { targetGroupId: right });
    const docB = docIdOf(harness, 'n1.md');
    const instanceA = instanceFor(harness.state.viewInstances, right, docA);
    const instanceB = instanceFor(harness.state.viewInstances, right, docB);
    assert.ok(instanceA && instanceB, '前提：这一格有两个标签');
    assert.equal(instanceA.hostViewId, null, '前提：a 还是 pending');
    assert.ok(instanceB.hostViewId !== null, '前提：b 已经绑定');
    /* 向非焦点组打开不会抢显示，所以先把 b 显式切成活动标签，作为"用户当前选择"。 */
    await activateInstanceInGroup(activateDepsOf(harness), instanceB.viewInstanceId);
    assert.equal(activeInstanceIdInGroup(harness.state.viewGroups, right), instanceB.viewInstanceId);

    /*
     * 用户点 a —— 这一格是 pending，绑定请求会卡在网络上；紧接着用户点了 b。
     * 放行之后迟到的响应**不得**把活动标签从 b 顶回 a。
     */
    const release = harness.holdOpenAt(harness.callCount('openDocument') + 1);
    const started = harness.nextOpenStarted();
    const pendingBind = activateInstanceInGroup(activateDepsOf(harness), instanceA.viewInstanceId);
    await withHeldStart("124 H15", started, pendingBind, release, async (release) => {
      assert.equal(
        activeInstanceIdInGroup(harness.state.viewGroups, right),
        instanceA.viewInstanceId,
        '点下去的那一刻先切到 a（内容本地就有）',
      );
      const switchBack = await activateInstanceInGroup(activateDepsOf(harness), instanceB.viewInstanceId);
      assert.equal(switchBack.status, 'activated');

      /* 放行迟到的绑定响应。 */
      release();
      const late = await pendingBind;
      assert.equal(late.status, 'bound');

      const after = harness.state;
      assert.equal(
        activeInstanceIdInGroup(after.viewGroups, right),
        instanceB.viewInstanceId,
        '迟到的响应不得把活动标签从 b 顶回 a',
      );
      const lateInstance = instanceFor(after.viewInstances, right, docA);
      assert.ok(lateInstance && lateInstance.hostViewId !== null, 'View 必须有主人（不能变成孤儿）');
      assert.equal(rowsOf(after, right).length, 2, '两个标签都在');
      assert.equal(rowsOf(after, right).find((row) => row.active)?.docId, docB);
    });
  });
});

test('快选复用可见视图：优先当前窗格，其次既有分屏；不复制或切回休眠窗格', () => {
  const { state: empty, left, right } = twoEmptyGroups();
  let state = openInLive(empty, right, 'fast');
  state = apply(state, { type: 'FOCUS_GROUP', groupId: left });
  assert.equal(quickOpenedDocumentView(state, openedDocuments(state)[0]!), viewInstanceIdOf(right, 'fast'));
  state = openInLive(state, left, 'fast');
  assert.equal(quickOpenedDocumentView(state, openedDocuments(state)[0]!), viewInstanceIdOf(left, 'fast'));
  state = apply(state, { type: 'FOCUS_GROUP', groupId: right });
  assert.equal(quickOpenedDocumentView(state, openedDocuments(state)[0]!), viewInstanceIdOf(right, 'fast'));

  const dormant = apply(openInLive(empty, right, 'onlyDormant'), { type: 'COLLAPSE_GROUP', groupId: right });
  const row = openedDocuments(dormant)[0]!;
  assert.deepEqual(row.dormantGroups, [right]);
  assert.equal(quickOpenedDocumentView(dormant, row), null, '没有可见视图才走既有打开动作');
});

/* ================================================================== */
/* H16 组件层接线守卫（静态）                                           */
/* ================================================================== */

test('H16 组件层：组内标签栏不读全局 tabs，× 走单实例关闭，外壳不再渲染全局标签栏', () => {
  const stripComments = (source: string): string =>
    source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const groupTabs = stripComments(readFileSync(join(SHELL_SRC, 'components/GroupTabStrip.tsx'), 'utf8'));
  const workspace = stripComments(readFileSync(join(SHELL_SRC, 'components/SplitWorkspace.tsx'), 'utf8'));
  const shell = stripComments(readFileSync(join(SHELL_SRC, 'layout/ShellLayout.tsx'), 'utf8'));
  const page = stripComments(readFileSync(join(SHELL_SRC, 'layout/ProjectWorkbenchPage.tsx'), 'utf8'));
  const docBar = stripComments(readFileSync(join(SHELL_SRC, 'components/OpenedDocumentsBar.tsx'), 'utf8'));
  const paneTabs = stripComments(readFileSync(join(SHELL_SRC, 'resource-views/pane-subject.ts'), 'utf8'));

  /* 文档仍由 groupTabRows 投影；资源加入后由 mixedPaneTabs 合并，组件不读全局 tabs。 */
  assert.match(groupTabs, /useMixedPane\(groupId\)/, '每个组必须读取自己的混合标签投影');
  assert.match(groupTabs, /const \{rows\}\s*=\s*useMixedPane\(groupId\)/);
  assert.match(groupTabs, /ResourcePaneTab/, '只读资源走独立标签组件');
  assert.match(paneTabs, /mixedPaneTabs\(/);
  assert.match(paneTabs, /groupTabRows\(group,\s*ws\.viewInstances,\s*ws\.tabs,\s*ws\.projects\)/, '文档标签保留原投影及顺序权威');
  assert.equal(/state\.tabs\.(map|filter|slice)/.test(groupTabs), false, '不得自己遍历 / 过滤全局 tabs');
  assert.match(groupTabs, /key=\{row\.viewInstanceId\}/, 'React 身份必须是 viewInstanceId');
  assert.match(groupTabs, /closeView\(row\.viewInstanceId\)/, '× 必须是单实例关闭');
  assert.equal(/closeTab\(/.test(groupTabs), false, '× 不得调用整份文档关闭');

  /* 每一格都渲染自己的标签栏，并且用的是 groupId（不是全局下标）。 */
  assert.match(workspace, /<GroupTabStrip groupId=\{groupId\} \/>/, 'GroupPane 必须渲染自己的标签栏');

  /* 全局编辑标签栏不再存在；取而代之的是文档管理入口。 */
  assert.equal(/TabStrip\b(?![\s\S]*GroupTabStrip)/.test((shell + page).replace(/GroupTabStrip/g, '')), false);
  assert.match(page, /OpenedDocumentsBar/, '外壳必须提供「已打开文档」入口');
  assert.match(docBar, /openedDocuments/, '「已打开文档」必须读文档管理投影');
  assert.match(docBar, /closeTab\(row\.docId\)/, '整份文档关闭必须走 closeTab，且与组内 × 分开');
  assert.equal(/closeView\(/.test(docBar), false, '文档管理入口不得混用单实例关闭');
});


test('项目区宽度保持默认 260；窄屏与右侧面板共存时受限，小屏回到宽屏可恢复首选宽度', () => {
  const wide = projectSidebarBounds(1360, 120, 36);
  assert.deepEqual(wide, { min: 180, max: 560 });
  assert.equal(clampProjectWidth(DEFAULT_PROJECT_WIDTH, wide), 260);
  assert.equal(clampProjectWidth(30, wide), 180);
  assert.equal(clampProjectWidth(880, wide), 560);

  const docked = projectSidebarBounds(920, 120, 300);
  assert.deepEqual(docked, { min: 180, max: 220 });
  assert.equal(clampProjectWidth(430, docked), 220);
  assert.equal(clampProjectWidth(430, wide), 430);

  const narrow = projectSidebarBounds(720, 120, 300);
  assert.deepEqual(narrow, { min: 135, max: 135 });
  assert.equal(720 - 120 - 300 - clampProjectWidth(430, narrow), 165);
});
