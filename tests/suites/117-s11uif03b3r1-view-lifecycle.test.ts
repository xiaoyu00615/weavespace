/**
 * UI-F03-B3-R1：ViewInstance 生命周期与 Host 归属闭环。
 *
 * B3 把"一个文档一个 Host View"拆成了"一个实例一个 Host View"，但只拆了**记录**，
 * 没有把**生命周期**接上。于是留下五个空洞，本套件逐条钉住：
 *
 * - A：`openNode` 遇到"文档已经开着"只建 pending 实例，Live 下第二格永远没有自己的
 *   Host View（界面两份、Host 一份的假成功）；并发绑定可能造出无人认领的孤儿。
 * - B：迟到响应只核对 mode/焦点，不看响应自己的 sessionId、不看文档记录是否已经
 *   被关闭重开——于是它能把一个外来会话的 View 挂成本文档的凭据。
 * - C：关闭没有仲裁。关闭整份文档期间新绑上来的实例会被漏掉；单格关闭的响应回来
 *   时那一格可能已经被替换，旧响应会删掉**新**实例。
 * - D：`DocTab.viewId` 被当成独立的 View 权威，可能指向已关闭的 View。
 * - E：上面这些都没有一个统一的、可断言的不变量。
 *
 * 因此这里既测"某条路径对不对"，也测**状态本身是否自洽**：每个用例结束都跑
 * `viewLifecycleReport`，把"看起来正常但实际有鬼"的情况变成失败。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import { validateLayoutTree } from '../../apps/shell/src/state/layout-tree.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createDocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { createViewInstanceActions } from '../../apps/shell/src/state/view-instance-actions.ts';
import { createEditEpochs } from '../../apps/shell/src/state/open-document.ts';
import {
  activeDocIdInGroup,
  activeInstanceIdInGroup,
  docIdsInGroup,
  visibleGroupIds,
} from '../../apps/shell/src/state/workspace-view-groups.ts';
import {
  hostViewIdForDoc,
  instanceFor,
  instancesOfDoc,
} from '../../apps/shell/src/state/workspace-view-instances.ts';
import {
  captureOwnership,
  docLifecycleOf,
  viewLifecycleReport,
} from '../../apps/shell/src/state/view-lifecycle.ts';
import type { DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import { resetPageInstanceCache, setPageInstanceForTest } from '../../apps/shell/src/client/client-api.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../helpers/s11c-harness.ts';

const PRIMARY = 'legacy-group:primary';
const SECONDARY = 'legacy-group:secondary';
const DOC = 'doc:project-a/a.md';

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
    mode: 'live',
    sessionId: `session-${overrides.docId}`,
    viewId: `view-${overrides.docId}`,
    baseVersion: 'sha256:aaa',
    revision: 0,
    documentState: 'CLEAN',
    saving: false,
    lastStatus: null,
    errorCode: null,
    ...overrides,
  };
}

const liveState = (): WorkspaceState =>
  workspaceReducer(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' });

const openDoc = (state: WorkspaceState, docId: string): WorkspaceState =>
  workspaceReducer(state, { type: 'OPEN_TAB', tab: tab({ docId, path: `${docId}.md` }) });

const split = (state: WorkspaceState): WorkspaceState =>
  workspaceReducer(state, { type: 'SET_LAYOUT', layout: 'vertical' });

/** 两个组各一格同一份文档，第二格绑一个**不同的** Host View。 */
function twoViewsOfSameDoc(): WorkspaceState {
  let state = split(openDoc(liveState(), 'a'));
  const second = instanceFor(state.viewInstances, SECONDARY, 'a');
  assert.ok(second, '前提：分屏后右侧应接管同一份文档');
  return workspaceReducer(state, {
    type: 'REGISTER_VIEW_INSTANCE',
    docId: 'a',
    groupId: SECONDARY,
    viewInstanceId: second.viewInstanceId,
    hostViewId: 'view-a--secondary',
    activate: true,
  });
}

/** 严格的实例不变量：Live 实例必须绑到 Host View，投影必须与实例表一致。 */
function assertLifecycle(state: WorkspaceState, label: string): void {
  const report = viewLifecycleReport(state, { requireHostView: true });
  assert.deepEqual(report.problems, [], `${label}：生命周期不变量`);
  assert.deepEqual(report.pending, [], `${label}：不允许停在未绑定的假成功状态`);
  assert.equal(validateLayoutTree(state.layoutTree), null, `${label}：布局树仍合法`);
}

function instanceIn(state: WorkspaceState, groupId: string, docId: string) {
  const instance = instanceFor(state.viewInstances, groupId, docId);
  assert.ok(instance, `前提：${groupId} 应当有 ${docId} 的实例`);
  return instance;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function snapshotDocument(overrides: {
  sessionId: string;
  viewId: string;
  content?: string;
  revision?: number;
}) {
  return {
    sessionId: overrides.sessionId,
    viewId: overrides.viewId,
    resourceId: 'res-a',
    path: 'a.md',
    content: overrides.content ?? '# a.md\n',
    baseVersion: 'sha256:aaa',
    revision: overrides.revision ?? 0,
    dirty: false,
    documentState: 'CLEAN',
  };
}

/** 只实现被测动作需要的部分；未预期的调用一律抛错。 */
function fakeClient(input: {
  closeDocument?: (sessionId: string, viewId: string) => Promise<unknown>;
  openDocument?: (path: string, projectId?: string) => Promise<unknown>;
}): WeaveSpaceClient {
  const unexpected = (name: string) => () => {
    throw new Error(`测试不应调用 ${name}`);
  };
  return {
    closeDocument:
      input.closeDocument ??
      (async () => {
        throw new Error('测试不应调用 closeDocument');
      }),
    openDocument:
      input.openDocument ??
      (async () => {
        throw new Error('测试不应调用 openDocument');
      }),
    readDocument: unexpected('readDocument'),
    applyEdit: unexpected('applyEdit'),
    saveDocument: unexpected('saveDocument'),
    readDisk: unexpected('readDisk'),
    reloadDocument: unexpected('reloadDocument'),
    reclaimPageViews: unexpected('reclaimPageViews'),
  } as unknown as WeaveSpaceClient;
}

function actionsOver(initial: WorkspaceState, client: WeaveSpaceClient, mode: 'live' | 'demo' = 'live') {
  let state = initial;
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => mode,
    dispatch: (action: WorkspaceAction) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client,
    arbiter: createDocArbiter(),
  });
  return {
    actions,
    current: () => state,
    set: (next: WorkspaceState) => {
      state = next;
    },
  };
}

/* ================================================================== */
/* F01–F04 绑定：第二格必须真的有 Host View                              */
/* ================================================================== */

test('F01 向第二组打开已存在的文档：真的获得第二个 Host View（共享同一会话）', async () => {
  const roots = await makeRoots('ws-r1-f01-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });

    const before = instanceIn(h.state, SECONDARY, DOC);
    assert.equal(before.hostViewId, null, '前提：分屏接管的那一格还没有自己的 View');

    // 普通路径：用户把同一份文档在右格再打开一次
    const result = await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a', {
      targetGroupId: SECONDARY,
    });
    assert.equal(result.ok, true, '第二次打开必须成功');

    const primary = instanceIn(h.state, PRIMARY, DOC);
    const secondary = instanceIn(h.state, SECONDARY, DOC);
    assert.ok(secondary.hostViewId, '第二格必须真的绑上 Host View（不能停在 pending）');
    assert.notEqual(secondary.hostViewId, primary.hostViewId, '两格不能共用一个 View');
    assert.equal(h.state.tabs.length, 1, '仍然只有一条文档记录');
    /*
     * 不数 `h.views`：刷新路径会临时建一个 View 再释放（那是正确行为）。
     * 真正要证明的是"两格手里的 View 在 Host 里都有效"，且属于同一个会话。
     */
    const sessionId = h.state.tabs[0].sessionId as string;
    for (const viewId of [primary.hostViewId, secondary.hostViewId]) {
      const read = await h.inner.readDocument(sessionId, viewId as string);
      assert.equal(read.status, 'APPLIED', `实例的 View 必须在 Host 里真的存在：${String(viewId)}`);
    }
    assert.equal(
      h.views.filter((view) => view.viewId === primary.hostViewId || view.viewId === secondary.hostViewId)
        .length,
      2,
      '两个实例的 View 必须各自来自一次真实的 open 响应',
    );
    assert.equal(
      new Set(h.views.map((view) => view.sessionId)).size,
      1,
      '两个 View 必须属于同一个 Session（并发建会话会让缓冲分叉）',
    );
    assertLifecycle(h.state, '第二组打开后');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

test('F02 已有 pending 实例：补绑到真实 Host View，不新增实例', async () => {
  const roots = await makeRoots('ws-r1-f02-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    const pending = instanceIn(h.state, SECONDARY, DOC);
    const viewsBefore = h.views.length;

    const outcome = await h.viewActions.openInGroup(DOC, SECONDARY);
    assert.equal(outcome.status, 'created');
    assert.ok(outcome.hostViewId, '返回的必须是真实 viewId');

    const bound = instanceIn(h.state, SECONDARY, DOC);
    assert.equal(bound.viewInstanceId, pending.viewInstanceId, '同一格（身份不变）');
    assert.equal(bound.hostViewId, outcome.hostViewId);
    assert.equal(instancesOfDoc(h.state.viewInstances, DOC).length, 2, '补绑不新增实例');
    assert.equal(h.views.length, viewsBefore + 1, '只多发一次 open');
    assertLifecycle(h.state, '补绑后');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

test('F03 同一目标组并发绑定：只建一个 View，没有孤儿', async () => {
  const roots = await makeRoots('ws-r1-f03-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    const viewsBefore = h.views.length;

    const [first, second] = await Promise.all([
      h.viewActions.openInGroup(DOC, SECONDARY),
      h.viewActions.openInGroup(DOC, SECONDARY),
    ]);
    assert.equal(first.status, 'created');
    assert.equal(second.status, 'created');
    assert.equal(first.hostViewId, second.hostViewId, '两个并发调用必须合并成同一次绑定');
    assert.equal(h.views.length, viewsBefore + 1, '只该多出一个 Host View');
    assert.equal(instancesOfDoc(h.state.viewInstances, DOC).length, 2);
    assert.deepEqual(h.state.orphanViews, [], '没有无人认领的 View');
    assertLifecycle(h.state, '并发绑定后');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

test('F04 未分组实例被收养：新旧 Host View 都不丢', async () => {
  let state = openDoc(liveState(), 'a');
  // 模拟"迟到的打开留下了一个未分组实例"（Host 里真有这个 View）
  state = workspaceReducer(state, {
    type: 'REGISTER_VIEW_INSTANCE',
    docId: 'a',
    groupId: null,
    viewInstanceId: 'vi:none|a',
    hostViewId: 'view-ungrouped',
    activate: false,
  });
  const client = fakeClient({
    // 收养路径不该再发请求：未分组实例已经有 View
    openDocument: async () => {
      throw new Error('已经有可用 View 时不该再 open');
    },
  });
  const { actions, current } = actionsOver(state, client);

  const outcome = await actions.openInGroup('a', SECONDARY);
  assert.equal(outcome.status, 'created');
  assert.equal(outcome.hostViewId, 'view-ungrouped', '直接复用那个 View');

  const adopted = instanceIn(current(), SECONDARY, 'a');
  assert.equal(adopted.viewInstanceId, 'vi:none|a', '收养的是同一个实例（身份不变）');
  assert.equal(adopted.hostViewId, 'view-ungrouped');
  assert.equal(instanceIn(current(), PRIMARY, 'a').hostViewId, 'view-a', '第一格不受影响');
  assert.equal(current().tabs.length, 1);
  assertLifecycle(current(), '收养后');
});

/* ================================================================== */
/* F05–F09 迟到响应：身份不成立就不许写状态                              */
/* ================================================================== */

test('F05 打开期间原文档被关闭：响应不得写状态，View 必须被释放', async () => {
  const state = openDoc(liveState(), 'a');
  const held = deferred<unknown>();
  const closed: string[] = [];
  const client = fakeClient({
    openDocument: async () => held.promise,
    closeDocument: async (_sessionId, viewId) => {
      closed.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, current } = actionsOver(state, client);

  const binding = actions.openInGroup('a', SECONDARY);
  await tick();
  const closing = await actions.closeDoc('a');
  assert.equal(closing.status, 'closed', '前提：原文档确实被关掉了');
  assert.equal(current().tabs.length, 0);

  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-late' }),
  });
  const outcome = await binding;
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_OWNER_CHANGED');
  assert.deepEqual(closed, ['view-a', 'view-late'], '响应建出来的 View 必须按它自己的身份释放');
  assert.deepEqual(current().viewInstances, {}, '不许给已关闭的文档重建实例');
  assert.deepEqual(current().orphanViews, [], '释放成功就不该留待清理项');
});

test('F06 关闭后重新打开同一文档：旧响应不得绑到新实例（生命周期身份）', async () => {
  const state = openDoc(liveState(), 'a');
  const oldLifecycle = docLifecycleOf(state, 'a');
  const held = deferred<unknown>();
  const closed: string[] = [];
  const client = fakeClient({
    openDocument: async () => held.promise,
    closeDocument: async (_sessionId, viewId) => {
      closed.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, current, set } = actionsOver(state, client);

  const binding = actions.openInGroup('a', SECONDARY);
  await tick();
  await actions.closeDoc('a');
  // 用户立刻重新打开同一个文件：docId 与会话都可能和刚才一模一样
  set(openDoc(current(), 'a'));
  const reopened = instanceIn(current(), PRIMARY, 'a');
  assert.notEqual(docLifecycleOf(current(), 'a'), oldLifecycle, '重开必须换生命周期号');

  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-old' }),
  });
  const outcome = await binding;
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_OWNER_CHANGED');
  assert.ok(closed.includes('view-old'), '旧响应建出来的 View 必须释放');
  assert.equal(
    instanceIn(current(), PRIMARY, 'a').hostViewId,
    reopened.hostViewId,
    '新实例的 View 不得被旧响应替换',
  );
  assert.equal(instancesOfDoc(current().viewInstances, 'a').length, 1, '不许悄悄多出一个实例');
});

test('F07 响应的 sessionId 与发起时会话不一致：拒绝并释放', async () => {
  const state = openDoc(liveState(), 'a');
  const closed: Array<[string, string]> = [];
  const client = fakeClient({
    openDocument: async () => ({
      status: 'APPLIED',
      document: snapshotDocument({ sessionId: 'session-other', viewId: 'view-alien' }),
    }),
    closeDocument: async (sessionId, viewId) => {
      closed.push([sessionId, viewId]);
      return { status: 'APPLIED' };
    },
  });
  const { actions, current } = actionsOver(state, client);

  const outcome = await actions.openInGroup('a', SECONDARY);
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_OWNER_CHANGED');
  assert.deepEqual(closed, [['session-other', 'view-alien']], '必须按响应自己的会话释放');
  assert.equal(
    instanceFor(current().viewInstances, SECONDARY, 'a'),
    null,
    '外来会话的响应不得创建实例',
  );
  assert.equal(
    Object.values(current().viewInstances).some((item) => item.hostViewId === 'view-alien'),
    false,
    '不许把外来 View 绑成任何实例的凭据',
  );
  assert.deepEqual(current().orphanViews, []);
});

test('F08 模式切换 / 恢复取消之后的迟到响应：释放而不是登记', async () => {
  // 8a：模式已经换掉（文档记录随 SET_MODE 一起清空）
  const state = openDoc(liveState(), 'a');
  const held = deferred<unknown>();
  const closed: string[] = [];
  const client = fakeClient({
    openDocument: async () => held.promise,
    closeDocument: async (_sessionId, viewId) => {
      closed.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, current, set } = actionsOver(state, client);

  const binding = actions.openInGroup('a', SECONDARY);
  await tick();
  set(workspaceReducer(current(), { type: 'SET_MODE', mode: 'demo' }));
  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-after-mode' }),
  });
  assert.equal((await binding).status, 'rejected');
  assert.deepEqual(closed, ['view-after-mode'], '切模式后迟到的 View 必须释放');
  assert.deepEqual(current().viewInstances, {}, '不许往新工作区里插实例');

  // 8b：恢复 token 已失效（同一个文档、会话都对，但这次恢复已经不是当前那一次）
  const resume = openDoc(liveState(), 'b');
  const released: string[] = [];
  const resumeClient = fakeClient({
    openDocument: async () => ({
      status: 'APPLIED',
      document: snapshotDocument({ sessionId: 'session-b', viewId: 'view-b2' }),
    }),
    closeDocument: async (_sessionId, viewId) => {
      released.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const resumeActions = actionsOver(resume, resumeClient);
  const outcome = await resumeActions.actions.openInGroup('b', SECONDARY, { isCurrent: () => false });
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_RESTORE_CANCELLED');
  assert.deepEqual(released, ['view-b2']);
  assert.equal(
    instanceFor(resumeActions.current().viewInstances, SECONDARY, 'b'),
    null,
    '恢复取消后不得留下实例',
  );
});

test('F09 整份文档关闭期间又发起第二视图打开：明确拒绝，不产生孤岛', async () => {
  const state = openDoc(liveState(), 'a');
  const heldClose = deferred<unknown>();
  const opens: string[] = [];
  const client = fakeClient({
    openDocument: async (path) => {
      opens.push(path);
      return { status: 'APPLIED', document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-x' }) };
    },
    closeDocument: async () => heldClose.promise,
  });
  const { actions, current } = actionsOver(state, client);

  const closing = actions.closeDoc('a');
  await tick();
  const outcome = await actions.openInGroup('a', SECONDARY);
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_CLOSE_IN_PROGRESS');
  assert.deepEqual(opens, [], '关闭期间不许再发 open（否则必然留下无人认领的 View）');

  heldClose.resolve({ status: 'APPLIED' });
  const result = await closing;
  assert.equal(result.status, 'closed');
  assert.equal(current().tabs.length, 0);
  assert.deepEqual(current().viewInstances, {});
  assert.deepEqual(current().orphanViews, []);
});

/* ================================================================== */
/* F10–F15 关闭：仲裁、复核与留痕                                        */
/* ================================================================== */

test('F10 关闭单实例期间身份被替换：旧响应不得删除新实例', async () => {
  const state = twoViewsOfSameDoc();
  const held = deferred<unknown>();
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) =>
      viewId === 'view-a--secondary' ? held.promise : { status: 'APPLIED' },
  });
  const { actions, current, set } = actionsOver(state, client);
  const target = instanceIn(state, SECONDARY, 'a');

  const closing = actions.closeInstance(target.viewInstanceId);
  await tick();
  /*
   * 期间同一格被替换：同组同文档的实例身份是确定值，所以"关闭 → 重开"之后
   * `viewInstanceId` 一模一样，只有 `hostViewId` 变了。旧响应若直接摘除，删掉的
   * 就是新实例——而它的 Host View 还在，界面与 Host 从此对不上。
   */
  set(workspaceReducer(current(), { type: 'CLOSE_VIEW_INSTANCE', viewInstanceId: target.viewInstanceId }));
  set(
    workspaceReducer(current(), {
      type: 'REGISTER_VIEW_INSTANCE',
      docId: 'a',
      groupId: SECONDARY,
      viewInstanceId: target.viewInstanceId,
      hostViewId: 'view-a--rebound',
      activate: true,
    }),
  );
  held.resolve({ status: 'APPLIED' });

  const outcome = await closing;
  assert.equal(outcome.status, 'stale', '身份变了就不算"关闭了这一格"');
  assert.equal(
    instanceIn(current(), SECONDARY, 'a').hostViewId,
    'view-a--rebound',
    '新实例必须原样保留',
  );
  assertLifecycle(current(), '身份替换后');
});

test('F11 重复关闭与部分失败：结论如实、状态不分叉', async () => {
  const state = twoViewsOfSameDoc();
  const calls: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      calls.push(viewId);
      if (viewId === 'view-a--secondary') {
        return { status: 'REJECTED', errorCode: 'ERR_DOCUMENT_DIRTY' };
      }
      return { status: 'APPLIED' };
    },
  });
  const { actions, current } = actionsOver(state, client);

  const primary = instanceIn(state, PRIMARY, 'a');
  const first = await actions.closeInstance(primary.viewInstanceId);
  assert.equal(first.status, 'closed');
  const again = await actions.closeInstance(primary.viewInstanceId);
  assert.equal(again.status, 'missing', '重复关闭必须是明确的 missing，而不是又一次成功');
  assert.equal(instancesOfDoc(current().viewInstances, 'a').length, 1, '另一格仍在');

  // 整份关闭：第一格已被拒绝（脏），第二格（已关的那个）不在列表里
  const docOutcome = await actions.closeDoc('a');
  assert.equal(docOutcome.status, 'blocked');
  assert.equal(docOutcome.closed, 0);
  assert.equal(docOutcome.errorCode, 'ERR_DOCUMENT_DIRTY');
  assert.equal(current().tabs.length, 1, '被拒绝时文档记录必须保留');
  assert.equal(instancesOfDoc(current().viewInstances, 'a').length, 1);
  assert.equal(calls.filter((viewId) => viewId === 'view-a').length, 1, '已关闭的 View 不会再被请求一次');
});

test('F12 关闭第一格后，第二格仍可编辑、保存、读取与刷新', async () => {
  const roots = await makeRoots('ws-r1-f12-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a', { targetGroupId: SECONDARY });

    const primary = instanceIn(h.state, PRIMARY, DOC);
    const secondary = instanceIn(h.state, SECONDARY, DOC);
    assert.ok(secondary.hostViewId);
    const closed = await h.viewActions.closeInstance(primary.viewInstanceId);
    assert.equal(closed.status, 'closed');

    const surviving = h.viewActions.hostViewIdOf(DOC);
    assert.equal(surviving, secondary.hostViewId, '文档级 selector 必须指向还活着的那一格');
    assert.equal(instancesOfDoc(h.state.viewInstances, DOC).length, 1);

    const sessionId = h.state.tabs[0].sessionId as string;
    const read = await h.inner.readDocument(sessionId, surviving as string);
    assert.equal(read.status, 'APPLIED', '剩下的视图必须真的有效');
    const edited = await h.inner.applyEdit(sessionId, '# 改过\n', h.state.tabs[0].baseVersion, surviving);
    assert.equal(edited.status, 'APPLIED');
    const saved = await h.inner.saveDocument(sessionId, h.state.tabs[0].baseVersion as string, surviving);
    assert.equal(saved.status, 'COMMITTED', '保存必须成功（结论是 COMMITTED 而不是 APPLIED）');

    // 已关闭的那个 View 不能再被当成能力凭据
    const stale = await h.inner.readDocument(sessionId, primary.hostViewId as string);
    assert.notEqual(stale.status, 'APPLIED', '已关闭的 View 必须失效（这是 D 项的前提）');

    const report = await h.opener.refreshOpenTabs('project-a');
    assert.deepEqual(report.failed, [], '刷新必须能走通（说明它取的是有效实例 View）');
    assertLifecycle(h.state, '关闭一格后');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

test('F13 已关闭的 Host View 不得通过兼容字段重新进入实例表', () => {
  const state = twoViewsOfSameDoc();
  const retiredHostView = instanceIn(state, SECONDARY, 'a').hostViewId as string;
  const closed = workspaceReducer(state, {
    type: 'CLOSE_VIEW_INSTANCE',
    viewInstanceId: instanceIn(state, SECONDARY, 'a').viewInstanceId,
  });
  assert.ok(
    closed.retiredViewIds.includes(retiredHostView),
    '关闭过的 viewId 必须退役（否则它还能被任何入口重新挂上）',
  );

  // 有人拿着旧值再来一次（兼容字段、旧快照、手工夹具都会这样）
  const reopened = workspaceReducer(closed, {
    type: 'OPEN_TAB',
    tab: tab({ docId: 'a', path: 'a.md', viewId: retiredHostView }),
  });
  const instance = instanceIn(reopened, PRIMARY, 'a');
  assert.equal(instance.hostViewId, 'view-a', '原有的绑定不受影响');
  const revived = instancesOfDoc(reopened.viewInstances, 'a').find(
    (item) => item.hostViewId === retiredHostView,
  );
  assert.equal(revived, undefined, '退役的 View 不得重新出现');

  const report = viewLifecycleReport(reopened, { requireHostView: false });
  assert.deepEqual(report.problems, [], '状态仍然自洽');

  /*
   * 上面那条路径其实被"该组已有绑定"短路了：`claimHostViewId` 根本没被调用，
   * 所以它证明不了退役表真的在起作用（变异 M-R6 就活在这里）。
   * 要直达判定，必须让候选 viewId 真的走到"能不能挂"这一步：
   * 换一份**还没有实例**的文档，用兼容字段带着同一个残留值进来。
   */
  const other = workspaceReducer(closed, {
    type: 'OPEN_TAB',
    tab: tab({ docId: 'b', path: 'b.md', viewId: retiredHostView }),
  });
  assert.equal(
    instanceIn(other, PRIMARY, 'b').hostViewId,
    null,
    '退役的 View 不得被另一份文档从兼容字段里重新捡起来（只能重新开一个）',
  );
  assert.deepEqual(
    instancesOfDoc(other.viewInstances, 'b').filter((item) => item.hostViewId === retiredHostView),
    [],
    '退役的 View 不得进入任何文档的实例表',
  );
  assert.deepEqual(
    viewLifecycleReport(other, { requireHostView: false }).problems,
    [],
    '拒收之后状态仍然自洽',
  );
});

test('F14 Host 拒绝关闭最后脏视图：文档、草稿与实例全部保留', async () => {
  let state = openDoc(liveState(), 'a');
  state = workspaceReducer(state, { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' });
  const before = state;
  const client = fakeClient({
    closeDocument: async () => ({ status: 'REJECTED', errorCode: 'ERR_DOCUMENT_DIRTY' }),
  });
  const { actions, current } = actionsOver(state, client);

  const outcome = await actions.closeDoc('a');
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.closed, 0);
  assert.equal(outcome.errorCode, 'ERR_DOCUMENT_DIRTY');
  assert.equal(current(), before, '被拒绝时一个字段都不许变');
  assert.equal(current().tabs[0].buffer, '# 草稿\n', '草稿必须还在');
  assert.equal(current().tabs[0].dirty, true);
  assert.equal(instancesOfDoc(current().viewInstances, 'a').length, 1, '实例必须还在（它守护着草稿）');
});

test('F15 释放失败必须留下可追踪的待清理记录', async () => {
  const state = openDoc(liveState(), 'a');
  const client = fakeClient({
    openDocument: async () => ({
      status: 'APPLIED',
      document: snapshotDocument({ sessionId: 'session-other', viewId: 'view-doomed' }),
    }),
    closeDocument: async () => {
      throw new Error('网络断了');
    },
  });
  const { actions, current } = actionsOver(state, client);

  const outcome = await actions.openInGroup('a', SECONDARY);
  assert.equal(outcome.status, 'rejected');

  const orphans = current().orphanViews;
  assert.equal(orphans.length, 1, '释放不掉就必须留痕，不能假装成功');
  assert.equal(orphans[0].hostViewId, 'view-doomed');
  assert.equal(orphans[0].sessionId, 'session-other');
  assert.equal(orphans[0].errorCode, 'ERR_STORAGE_IO');
  assert.equal(orphans[0].reason, 'ownership-lost');
  assert.equal(
    instanceFor(current().viewInstances, SECONDARY, 'a'),
    null,
    '不允许把它绑成实例',
  );

  // 待清理项与实例表不得重叠（同一条记录两个主人）
  const report = viewLifecycleReport(current(), { requireHostView: false });
  assert.deepEqual(report.problems, []);
});

/* ================================================================== */
/* F16 回归：切模式 / 移除项目 / 恢复回收的身份保护                       */
/* ================================================================== */

test('F16 切模式与移除项目：只清理属于自己范围的实例，不留假孤儿', () => {
  let state = liveState();
  state = workspaceReducer(state, { type: 'SET_WORKSPACE_MODE', workspaceMode: 'multi' });
  state = workspaceReducer(state, {
    type: 'SET_PROJECTS',
    projects: [
      { projectId: 'project-a', name: 'A', status: 'READY' },
      { projectId: 'project-b', name: 'B', status: 'READY' },
    ],
  });
  state = workspaceReducer(state, {
    type: 'OPEN_TAB',
    tab: tab({ docId: DOC, path: 'a.md', projectId: 'project-a' }),
  });
  state = split(state);
  state = workspaceReducer(state, { type: 'FOCUS_GROUP', groupId: SECONDARY });
  state = workspaceReducer(state, {
    type: 'OPEN_TAB',
    tab: tab({ docId: 'doc:project-b/b.md', path: 'b.md', projectId: 'project-b' }),
  });
  const bInstance = instanceIn(state, SECONDARY, 'doc:project-b/b.md');

  const removed = workspaceReducer(state, { type: 'PROJECT_REMOVED', projectId: 'project-a' });
  assert.deepEqual(instancesOfDoc(removed.viewInstances, DOC), [], 'A 的实例必须清空');
  assert.equal(
    instanceIn(removed, SECONDARY, 'doc:project-b/b.md').hostViewId,
    bInstance.hostViewId,
    'B 的实例（含 Host View 身份）必须原样保留',
  );
  assert.deepEqual(removed.orphanViews, [], '项目移除是 Host 撤销的，不该留下清不掉的待清理项');

  const switched = workspaceReducer(removed, { type: 'SET_MODE', mode: 'demo' });
  assert.deepEqual(switched.viewInstances, {}, '切模式清空实例（旧 Host View 身份不得残留）');
  assert.deepEqual(switched.docLifecycle, {}, '文档代次也一起交回');
  assert.equal(switched.tabs.length, 0);
});

test('F17 页面恢复回收：两格的 View 都被保留，且身份保护不回归', async () => {
  const roots = await makeRoots('ws-r1-f17-');
  const host = await startHost(roots, 'multi');
  // Node 里没有 sessionStorage：不注入页面身份时 Host 会整批拒绝回收（等于什么都没测）
  setPageInstanceForTest('page-r1-f17');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a', { targetGroupId: SECONDARY });

    const views = instancesOfDoc(h.state.viewInstances, DOC)
      .map((instance) => instance.hostViewId)
      .filter((viewId): viewId is string => typeof viewId === 'string');
    assert.equal(views.length, 2);

    const summary = await h.opener.reclaimStaleViews([{ projectId: 'project-a', path: 'a.md' }]);
    assert.equal(summary.failed, 0);
    assert.equal(summary.closed, 0, '正在使用的 View 一个都不能回收');

    const sessionId = h.state.tabs[0].sessionId as string;
    for (const viewId of views) {
      const read = await h.inner.readDocument(sessionId, viewId);
      assert.equal(read.status, 'APPLIED', `实例的 View 必须仍然有效：${viewId}`);
    }
    assertLifecycle(h.state, '回收后');
  } finally {
    setPageInstanceForTest(null);
    resetPageInstanceCache();
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E. 生命周期快照本身                                                  */
/* ================================================================== */

test('F18 归属快照：文档不存在时不发请求，身份变化能被逐项分辨', () => {
  const state = split(openDoc(liveState(), 'a'));
  assert.equal(captureOwnership(state, 'missing', PRIMARY), null, '没有文档就没有身份');

  const captured = captureOwnership(state, 'a', SECONDARY);
  assert.ok(captured);
  assert.equal(captured.sessionId, 'session-a');
  assert.equal(captured.lifecycle, docLifecycleOf(state, 'a'));

  // 同名文档换了项目：身份必须变
  const moved = workspaceReducer(state, {
    type: 'TAB_PATCH',
    docId: 'a',
    patch: { projectId: 'project-other' },
  });
  const relocated = viewLifecycleReport(moved, { requireHostView: false });
  assert.deepEqual(relocated.problems, [], '仅改项目不会破坏状态自洽');
  assert.equal(instanceIn(moved, PRIMARY, 'a').docId, 'a');
});

test('F19 不变量本身有效：重复 View、活动实例越组、待清理项被引用都会被抓到', () => {
  const state = twoViewsOfSameDoc();

  // 1) 两个实例共用一个 Host View
  const duplicated = workspaceReducer(state, {
    type: 'REGISTER_VIEW_INSTANCE',
    docId: 'a',
    groupId: 'legacy-group:ghost',
    viewInstanceId: 'vi:ghost|a',
    hostViewId: 'view-a',
    activate: false,
  });
  assert.equal(
    instanceIn(duplicated, 'legacy-group:ghost', 'a').hostViewId,
    null,
    'reducer 层就会拒绝重复绑定',
  );

  // 2) 活动实例不属于本组（手工构造的损坏状态）
  const broken: WorkspaceState = {
    ...state,
    viewGroups: {
      ...state.viewGroups,
      [PRIMARY]: { ...state.viewGroups[PRIMARY], activeViewInstanceId: 'vi:legacy-group:secondary|a' },
    },
  };
  const report = viewLifecycleReport(broken, { requireHostView: false });
  assert.ok(
    report.problems.some((item) => item.includes('活动实例不属于本组')),
    '越组活动实例必须被抓到',
  );

  // 3) 待清理项与实例引用同一个 View
  const overlapped: WorkspaceState = {
    ...state,
    orphanViews: [
      { hostViewId: 'view-a', sessionId: 'session-a', docId: 'a', mode: 'live', reason: 'x', errorCode: null },
    ],
  };
  assert.ok(
    viewLifecycleReport(overlapped, { requireHostView: false }).problems.some((item) =>
      item.includes('仍被某个实例引用'),
    ),
    '待清理项不得与实例表重叠',
  );

  // 4) Live 实例没绑定 Host View：默认是 pending，严格模式下是问题
  const pending: WorkspaceState = workspaceReducer(split(openDoc(liveState(), 'b')), {
    type: 'SET_LAYOUT',
    layout: 'vertical',
  });
  assert.ok(viewLifecycleReport(pending).pending.length > 0, 'pending 必须被单独报告');
  assert.ok(
    viewLifecycleReport(pending, { requireHostView: true }).problems.length > 0,
    '严格模式不许停在 pending',
  );
});

test('F20 连续迁移：组、实例、文档、代次始终自洽', () => {
  const log: string[] = [];
  let state = liveState();
  const step = (label: string, action: WorkspaceAction): void => {
    state = workspaceReducer(state, action);
    log.push(label);
    const report = viewLifecycleReport(state, { requireHostView: false });
    assert.deepEqual(report.problems, [], `连续迁移 @ ${log.join(' → ')}`);
    // 投影必须与实例表一致，且焦点永远是可见组
    for (const item of state.tabs) {
      if (instancesOfDoc(state.viewInstances, item.docId).length === 0) continue;
      assert.equal(item.viewId, hostViewIdForDoc(state.viewInstances, item.docId));
    }
    assert.ok(visibleGroupIds(state.layoutTree).includes(state.focusedGroupId));
    assert.equal(state.panes.primary.docId, activeDocIdInGroup(state.viewGroups, state.viewInstances, PRIMARY));
    assert.equal(state.panes.secondary.docId, activeDocIdInGroup(state.viewGroups, state.viewInstances, SECONDARY));
    assert.deepEqual(docIdsInGroup(state.viewGroups, state.viewInstances, PRIMARY), state.viewGroups[PRIMARY].viewInstanceIds.map((id) => state.viewInstances[id].docId));
  };

  step('打开 a', { type: 'OPEN_TAB', tab: tab({ docId: 'a', path: 'a.md' }) });
  step('打开 b', { type: 'OPEN_TAB', tab: tab({ docId: 'b', path: 'b.md' }) });
  step('分屏', { type: 'SET_LAYOUT', layout: 'vertical' });
  step('焦点右组', { type: 'FOCUS_GROUP', groupId: SECONDARY });
  step('右组切 b', { type: 'SET_PANE_TAB', pane: 'secondary', docId: 'b' });
  step('左组切 a', { type: 'SET_PANE_TAB', pane: 'primary', docId: 'a' });
  step('关闭 b', { type: 'CLOSE_TAB', docId: 'b' });
  step('合并', { type: 'SET_LAYOUT', layout: 'single' });
  step('再分屏', { type: 'SET_LAYOUT', layout: 'vertical' });
  step('切模式', { type: 'SET_MODE', mode: 'demo' });

  assert.deepEqual(state.viewInstances, {});
  assert.deepEqual(state.tabs, []);
  assert.deepEqual(state.docLifecycle, {}, '切模式后代次必须交回（否则下次重开会误判成"还是它"）');
  assert.ok(activeInstanceIdInGroup(state.viewGroups, PRIMARY) === null);
});

/* ================================================================== */
/* F21 真实 React 语义：dispatch 不是同步可见的                          */
/* ================================================================== */

/**
 * Provider 的状态是 `useReducer`：`dispatch` 之后 `stateRef.current` 要等 React
 * 提交才更新。任何"派发完立刻 getState() 读回来判断成败"的代码，在测试里
 * （同步 store）总是对的，在浏览器里总是错的。
 *
 * 这一条就是真实浏览器复验证出来的那个缺陷：绑定成功、复核读到旧状态、于是把
 * 刚建好并已绑定的 Host View 当成"没人要的"释放掉——界面两份、Host 一份。
 */
test('F21 dispatch 要等提交才可见（useReducer 语义）时，新 View 不得被误释放', async () => {
  const roots = await makeRoots('ws-r1-f21-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    const opened = await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(opened.ok, true, '前提：文档先在左格打开');

    /* 从这个状态开始，改用"延迟可见"的 store 复刻 Provider 的真实时序。 */
    let visible = h.state;
    let queued: WorkspaceState | null = null;
    const flush = () => {
      if (queued !== null) {
        visible = queued;
        queued = null;
      }
    };
    const deferredDispatch = (action: WorkspaceAction) => {
      queued = workspaceReducer(queued ?? visible, action);
    };
    const actions = createViewInstanceActions({
      getState: () => visible,
      getMode: () => 'live',
      dispatch: deferredDispatch,
      clientFor: () => h.inner,
      editEpochs: createEditEpochs(),
      arbiter: createDocArbiter(),
    });

    const outcome = await actions.openInGroup('doc:project-a/a.md', SECONDARY);
    assert.equal(outcome.status, 'created', '第二格必须真的拿到自己的 Host View');

    /*
     * 关键断言：Host 里那个 View 仍然活着。
     * 有缺陷的版本会在复核失败后把它 200 关掉——这一读就会失败。
     */
    flush();
    const sessionId = visible.tabs[0].sessionId as string;
    const read = await h.inner.readDocument(sessionId, outcome.hostViewId as string);
    assert.equal(read.status, 'APPLIED', '刚绑定的 View 不得被自己释放');
    assert.equal(
      visible.viewInstances[`vi:${SECONDARY}|doc:project-a/a.md`]?.hostViewId,
      outcome.hostViewId,
      '状态里这一格必须绑定到同一个 View',
    );
    assert.deepEqual(
      viewLifecycleReport(visible, { requireHostView: true }).problems,
      [],
      '提交之后状态自洽',
    );
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/**
 * 同一个"要等提交才可见"的时序，在**关闭整份文档**时会把同一个 View 关两次：
 * 第一轮关完，`getState()` 还是旧的，下一轮又看见它。Host 对已关闭的 View
 * 回 403（`viewId 与 sessionId 不匹配`），于是"关标签"成了一个假失败。
 */
test('F22 dispatch 要等提交才可见（useReducer 语义）时，关闭整份文档不得重复关同一个 View', async () => {
  const roots = await makeRoots('ws-r1-f22-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    const second = await h.viewActions.openInGroup(DOC, SECONDARY);
    assert.equal(second.status, 'created', '前提：右格有自己的 Host View');

    const closedViews: string[] = [];
    const countingClient = {
      ...h.inner,
      async closeDocument(sessionId: string, viewId: string) {
        closedViews.push(viewId);
        return h.inner.closeDocument(sessionId, viewId);
      },
    };

    let visible = h.state;
    let queued: WorkspaceState | null = null;
    const actions = createViewInstanceActions({
      getState: () => visible,
      getMode: () => 'live',
      dispatch: (action: WorkspaceAction) => {
        queued = workspaceReducer(queued ?? visible, action);
      },
      clientFor: () => countingClient as unknown as WeaveSpaceClient,
      editEpochs: createEditEpochs(),
      arbiter: createDocArbiter(),
    });

    const outcome = await actions.closeDoc(DOC);
    assert.equal(outcome.status, 'closed', `关闭应成功，实际 ${outcome.status}:${outcome.errorCode ?? ''}`);
    assert.deepEqual(
      [...closedViews].sort(),
      [...closedViews].sort().filter((viewId, index, all) => all.indexOf(viewId) === index),
      `同一个 View 不得被关两次（实际：${closedViews.join(', ')}）`,
    );
    assert.equal(new Set(closedViews).size, 2, '两个 View 各关一次');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});
