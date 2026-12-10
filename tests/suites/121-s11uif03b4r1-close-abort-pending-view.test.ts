/**
 * UI-F03-B4-R1：关闭中断后的 Pending ViewInstance 保留（B3-DEBT-01）。
 *
 * 与 116～120 的分工：
 * - 116/118 证明"部分关闭不产生分叉、关闭是事务"；
 * - 121 证明**中断之后用户还能直接继续**：Host 已经释放的那一格留成 pending
 *   （实例、组归属、活动实例、文档记录、草稿全在），窗格不空，保存按钮可用；
 *   而整份关闭**真正成功**时这些 pending 实例才被统一摘除。
 *
 * 三条自我约束：
 * 1. 一律用生产的 `createViewInstanceActions` / `closeDoc` / `closeInstance` 与生产
 *    reducer，不复制一份"简化版关闭逻辑"；
 * 2. 需要"中途注入输入"的地方用可控 Promise 卡住 Host 响应，不靠 sleep 抢时序；
 * 3. 断言落在**状态与结论**上（实例表、组引用、panes 投影、retiredViewIds、
 *    关闭结论），不看提示文案。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import { createEditQueue } from '../../apps/shell/src/client/edit-queue.ts';
import { runSaveFlow } from '../../apps/shell/src/client/save-flow.ts';
import { createDocArbiter, type DocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { createDocumentQueues, syncDraftForSave } from '../../apps/shell/src/state/doc-queues.ts';
import { closeDocumentInTransaction } from '../../apps/shell/src/state/doc-operations.ts';
import { createEditEpochs } from '../../apps/shell/src/state/open-document.ts';
import { viewLifecycleReport } from '../../apps/shell/src/state/view-lifecycle.ts';
import {
  createViewInstanceActions,
  type ViewInstanceActions,
} from '../../apps/shell/src/state/view-instance-actions.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { instanceFor, instancesOfDoc } from '../../apps/shell/src/state/workspace-view-instances.ts';
import type { DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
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

/** 一条文档 + 左格绑定 `view-a`。 */
const singleView = (): WorkspaceState =>
  workspaceReducer(workspaceReducer(liveState(), { type: 'OPEN_TAB', tab: tab({ docId: 'a', path: 'a.md' }) }), {
    type: 'REGISTER_VIEW_INSTANCE',
    docId: 'a',
    groupId: PRIMARY,
    viewInstanceId: `vi:${PRIMARY}|doc:a`,
    hostViewId: 'view-a',
    activate: true,
  });

/** 分屏：左右各一格同一份文档，各自一个 Host View。 */
const twoViews = (): WorkspaceState =>
  workspaceReducer(singleView(), {
    type: 'SET_LAYOUT',
    layout: 'vertical',
  });

function bindSecond(state: WorkspaceState): WorkspaceState {
  const second = instanceFor(state.viewInstances, SECONDARY, 'a');
  assert.ok(second, '前提：分屏后右格有同一份文档的实例');
  return workspaceReducer(state, {
    type: 'REGISTER_VIEW_INSTANCE',
    docId: 'a',
    groupId: SECONDARY,
    viewInstanceId: second.viewInstanceId,
    hostViewId: 'view-a--secondary',
    activate: true,
  });
}

const twoBound = (): WorkspaceState => bindSecond(twoViews());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function fakeClient(input: {
  closeDocument?: (sessionId: string, viewId: string) => Promise<{ status: string; errorCode?: string | null }>;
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

interface Rig {
  actions: ViewInstanceActions;
  arbiter: DocArbiter;
  current(): WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  /** 直接改状态：模拟"另一个入口"或"用户在编辑器里输入"。 */
  set(next: WorkspaceState): void;
}

function rigOver(initial: WorkspaceState, client: WeaveSpaceClient): Rig {
  let state = initial;
  const arbiter = createDocArbiter();
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => 'live',
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client,
    editEpochs: createEditEpochs(),
    arbiter,
  });
  return {
    actions,
    arbiter,
    current: () => state,
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    set: (next) => {
      state = next;
    },
  };
}

/** 状态自洽：没有重复 View、没有悬空引用、没有归属失败的待清理项。 */
function assertHealthy(state: WorkspaceState, label: string): void {
  const report = viewLifecycleReport(state);
  assert.deepEqual(report.problems, [], `${label}：生命周期必须自洽`);
  assert.deepEqual(report.pending, [], `${label}：不得留下没有 Host View 的 Live 实例`);
}

/* ================================================================== */
/* R1-01 Host APPLIED 之后实例转为 pending（编辑打断）                  */
/* ================================================================== */

test('R1-01 整份关闭中 Host 已 APPLIED 后被编辑打断：实例留成 pending，窗格不空', async () => {
  const getState = singleView();
  const held = deferred<{ status: string }>();
  const client = fakeClient({ closeDocument: async () => held.promise });
  const rig = rigOver(getState, client);
  const before = rig.current();

  const closing = rig.actions.closeDoc('a');
  await tick();
  /* 关闭在途：用户继续输入（与 editDoc 同构）。 */
  rig.arbiter.noteEdit('a');
  rig.set(workspaceReducer(rig.current(), { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' }));
  held.resolve({ status: 'APPLIED' });

  const outcome = await closing;
  const after = rig.current();

  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');
  assert.equal(outcome.closed, 1, 'Host 释放成功的那一格要如实计数');

  const survivors = instancesOfDoc(after.viewInstances, 'a');
  assert.equal(survivors.length, 1, '实例必须留下来（pending），不能从实例表摘掉');
  assert.equal(survivors[0].viewInstanceId, instancesOfDoc(before.viewInstances, 'a')[0].viewInstanceId);
  assert.equal(survivors[0].groupId, PRIMARY, '组归属不变');
  assert.equal(survivors[0].hostViewId, null, 'Host 已释放，实例必须摘成 pending');
  assert.ok(after.retiredViewIds.includes('view-a'), '旧 Host View 必须退役');

  assert.equal(after.tabs.length, 1, '文档记录必须保留');
  assert.equal(after.tabs[0].buffer, '# 草稿\n', '草稿一个字符都不能少');
  assert.equal(after.tabs[0].dirty, true, '草稿仍是未保存状态');

  /* 组引用与活动实例原样：这正是不需要"点回标签"的原因。 */
  const group = after.viewGroups[PRIMARY];
  assert.deepEqual(group.viewInstanceIds, [survivors[0].viewInstanceId], '组内引用必须保留');
  assert.equal(group.activeViewInstanceId, survivors[0].viewInstanceId, '活动实例不得被清空');
  assert.equal(after.panes.primary.docId, 'a', '原窗格仍然显示这份文档');
});

/* ================================================================== */
/* R1-02 中止不碰队列、不删记录                                          */
/* ================================================================== */

test('R1-02 关闭被编辑打断：不得清理编辑队列，也不得宣告关闭成功', async () => {
  const state = singleView();
  const held = deferred<{ status: string }>();
  const client = fakeClient({ closeDocument: async () => held.promise });
  const rig = rigOver(state, client);

  const queues = createDocumentQueues();
  const queue = queues.ensure('a', rig.current().docLifecycle.a ?? 0, () => createEditQueue<unknown>(async () => undefined));
  queue.schedule('# 草稿\n');
  await queue.flush();

  let cleaned = 0;
  const closing = closeDocumentInTransaction(
    {
      arbiter: rig.arbiter,
      hasTab: (id) => rig.current().tabs.some((item) => item.docId === id),
      editEpochOf: () => 0,
      queueOf: (id) => queues.get(id),
      draftOf: (id) => rig.current().tabs.find((item) => item.docId === id)?.buffer ?? '',
      closeDoc: (id, options) => rig.actions.closeDoc(id, options),
      onClosed: () => {
        cleaned += 1;
      },
    },
    'a',
  );

  await tick();
  rig.arbiter.noteEdit('a');
  rig.set(workspaceReducer(rig.current(), { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' }));
  held.resolve({ status: 'APPLIED' });

  const outcome = await closing;
  assert.equal(outcome.status, 'blocked');
  assert.equal(cleaned, 0, '中止时不得执行"关闭成功"的本地收尾');
  assert.equal(queues.get('a'), queue, '队列必须原样保留（下一次保存/关闭还要用它）');
  assert.equal(rig.current().tabs.length, 1, '文档记录必须保留');
});

/* ================================================================== */
/* R1-03 部分释放、部分仍绑定：中止后两组状态各自正确                     */
/* ================================================================== */

test('R1-03 两格中一格已释放、另一格被拒：前者 pending，后者原样绑定', async () => {
  const state = twoBound();
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      if (viewId === 'view-a--secondary') {
        return { status: 'REJECTED', errorCode: 'ERR_DOCUMENT_DIRTY' };
      }
      return { status: 'APPLIED' };
    },
  });
  const rig = rigOver(state, client);

  const outcome = await rig.actions.closeDoc('a');
  const after = rig.current();

  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_DOCUMENT_DIRTY');
  assert.equal(outcome.closed, 1);

  const left = instancesOfDoc(after.viewInstances, 'a');
  assert.equal(left.length, 2, '两格都还在');
  const released = left.find((instance) => instance.groupId === PRIMARY);
  const refused = left.find((instance) => instance.groupId === SECONDARY);
  assert.equal(released?.hostViewId, null, '已释放的那格留成 pending');
  assert.equal(refused?.hostViewId, 'view-a--secondary', '被拒的那格原样绑定');
  assert.equal(after.panes.primary.docId, 'a', '左格仍显示文档');
  assert.equal(after.panes.secondary.docId, 'a', '右格仍显示文档');
  assert.equal(after.tabs.length, 1, '文档记录必须保留');
});

/* ================================================================== */
/* R1-04 Host 拒绝（单格）：一个字段都不动                               */
/* ================================================================== */

test('R1-04 Host 拒绝关闭时：实例、组、文档全部原样（绝不误删记录）', async () => {
  const state = singleView();
  const before = state;
  const client = fakeClient({
    closeDocument: async () => ({ status: 'REJECTED', errorCode: 'ERR_DOCUMENT_DIRTY' }),
  });
  const rig = rigOver(state, client);

  const outcome = await rig.actions.closeDoc('a');
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_DOCUMENT_DIRTY');
  assert.equal(outcome.closed, 0);
  assert.equal(rig.current(), before, '被拒绝时不得产生任何半更新');
  assert.equal(rig.current().tabs.length, 1);
  assert.equal(instancesOfDoc(rig.current().viewInstances, 'a')[0].hostViewId, 'view-a');
});

/* ================================================================== */
/* R1-05 整份关闭真正成功：pending 实例最终统一清除                       */
/* ================================================================== */

test('R1-05 全部 View 释放成功：实例、组引用与文档记录最终全部清空', async () => {
  const state = twoBound();
  const closedViews: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      closedViews.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const rig = rigOver(state, client);

  const outcome = await rig.actions.closeDoc('a');
  const after = rig.current();

  assert.equal(outcome.status, 'closed', `关闭应成功，实际 ${outcome.status}:${outcome.errorCode ?? ''}`);
  assert.equal(outcome.closed, 2);
  assert.deepEqual([...closedViews].sort(), ['view-a', 'view-a--secondary'], '两个 View 各关一次');
  assert.deepEqual(after.viewInstances, {}, '实例必须全部清除');
  assert.equal(after.tabs.length, 0, '文档记录必须删除');
  for (const group of [PRIMARY, SECONDARY]) {
    assert.deepEqual(after.viewGroups[group].viewInstanceIds, [], `组 ${group} 不得留下引用`);
    assert.equal(after.viewGroups[group].activeViewInstanceId, null, `组 ${group} 的活动实例必须清空`);
  }
  assert.equal(after.panes.primary.docId, null);
  assert.equal(after.panes.secondary.docId, null);
});

/* ================================================================== */
/* R1-06 旧 Host View 退役：不得重新绑定到任何实例                       */
/* ================================================================== */

test('R1-06 中止后旧 Host View 退役：reducer 拒绝把它重新挂回实例', async () => {
  const state = singleView();
  const held = deferred<{ status: string }>();
  const client = fakeClient({ closeDocument: async () => held.promise });
  const rig = rigOver(state, client);

  const closing = rig.actions.closeDoc('a');
  await tick();
  rig.arbiter.noteEdit('a');
  rig.set(workspaceReducer(rig.current(), { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' }));
  held.resolve({ status: 'APPLIED' });
  await closing;

  const instance = instancesOfDoc(rig.current().viewInstances, 'a')[0];
  assert.ok(rig.current().retiredViewIds.includes('view-a'), '前提：旧 View 已退役');

  /* 哪怕有人拿着旧 viewId 来绑定，reducer 也必须拒绝（实例保持 pending）。 */
  rig.set(
    workspaceReducer(rig.current(), {
      type: 'REGISTER_VIEW_INSTANCE',
      docId: 'a',
      groupId: PRIMARY,
      viewInstanceId: instance.viewInstanceId,
      hostViewId: 'view-a',
      activate: true,
    }),
  );
  assert.equal(
    instancesOfDoc(rig.current().viewInstances, 'a')[0].hostViewId,
    null,
    '退役的 View 不得被重新绑定',
  );
});

/* ================================================================== */
/* R1-07 新 Host View 可以重新绑定到**原实例**                           */
/* ================================================================== */

test('R1-07 中止后重新绑定：新 View 挂回同一个 viewInstanceId', async () => {
  const state = singleView();
  const held = deferred<{ status: string }>();
  const opened: string[] = [];
  const client = fakeClient({
    closeDocument: async () => held.promise,
    openDocument: async () => {
      opened.push('view-a2');
      return {
        status: 'APPLIED',
        document: {
          sessionId: 'session-a',
          viewId: 'view-a2',
          content: '# a.md\n',
          baseVersion: 'sha256:aaa',
          revision: 0,
          dirty: false,
          documentState: 'CLEAN',
          path: 'a.md',
          projectId: null,
        },
      };
    },
  });
  const rig = rigOver(state, client);

  const closing = rig.actions.closeDoc('a');
  await tick();
  rig.arbiter.noteEdit('a');
  rig.set(workspaceReducer(rig.current(), { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' }));
  held.resolve({ status: 'APPLIED' });
  await closing;

  const before = instancesOfDoc(rig.current().viewInstances, 'a')[0];
  assert.equal(before.hostViewId, null, '前提：实例是 pending');

  const rebound = await rig.actions.ensureHostView('a');
  assert.equal(rebound, 'view-a2', '必须真的重新绑定一个新的 Host View');
  assert.deepEqual(opened, ['view-a2'], '只发一次 open');

  const after = instancesOfDoc(rig.current().viewInstances, 'a');
  assert.equal(after.length, 1, '不得多出实例');
  assert.equal(after[0].viewInstanceId, before.viewInstanceId, '必须挂回原实例');
  assert.equal(after[0].groupId, PRIMARY);
  assert.equal(after[0].hostViewId, 'view-a2');
  assert.equal(rig.current().panes.primary.docId, 'a');
});

/* ================================================================== */
/* R1-08 中止后直接保存：不需要第二次输入（真实 Host + 真实队列）          */
/* ================================================================== */

test('R1-08 中止后直接保存：生产队列与真实 Host 完成同步 + 写盘', async () => {
  const roots = await makeRoots('ws-r1-08-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = 'doc:project-a/a.md';
    assert.deepEqual(instancesOfDoc(h.state.viewInstances, docId).length, 1, '前提：单视图');

    const oldViewId = h.viewActions.hostViewIdOf(docId);
    assert.ok(oldViewId);

    /* Host 真的执行 close，但响应被延迟。 */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    const applied = deferred<void>();
    const held = deferred<void>();
    h.inner.closeDocument = (async (sessionId: string, viewId: string) => {
      const outcome = await originalClose(sessionId, viewId);
      applied.resolve();
      await held.promise;
      return outcome;
    }) as typeof h.inner.closeDocument;

    const closing = h.viewActions.closeDoc(docId);
    await applied.promise;

    const draft = '# a.md\n\n关闭途中写的内容\n';
    h.arbiter.noteEdit(docId);
    h.dispatch({ type: 'EDIT_DOC', docId, text: draft });
    held.resolve();

    const outcome = await closing;
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');

    const survivors = instancesOfDoc(h.state.viewInstances, docId);
    assert.equal(survivors.length, 1, '实例必须留下来（pending），不能摘掉');
    assert.equal(survivors[0].hostViewId, null, '实例必须留成 pending');
    assert.equal(h.state.panes.primary.docId, docId, '原窗格仍显示文档');

    /* 直接保存（生产同步门禁 + 真实 Host）。 */
    const sessionId = h.state.tabs[0].sessionId as string;
    const admission = await syncDraftForSave({
      queues: createDocumentQueues(),
      docId,
      lifecycle: h.state.docLifecycle[docId] ?? 0,
      dirty: h.state.tabs[0].dirty,
      buffer: draft,
      create: () =>
        createEditQueue<unknown>(async (text) => {
          const viewId = h.viewActions.hostViewIdOf(docId) ?? (await h.viewActions.ensureHostView(docId));
          if (viewId === null) throw new Error('没有可用的 Host View');
          const res = await h.inner.applyEdit(sessionId, text, h.state.tabs[0].baseVersion, viewId);
          if (res.status !== 'APPLIED') throw new Error('applyEdit 被拒绝');
        }),
    });
    assert.equal(admission.created, true);
    assert.equal(admission.result.ok, true);

    const viewId = h.viewActions.hostViewIdOf(docId);
    assert.ok(viewId && viewId !== oldViewId, '必须换了一个新的 Host View');
    const saved = await runSaveFlow({
      buffer: draft,
      sync: async () => admission.result,
      commit: () => h.inner.saveDocument(sessionId, h.state.tabs[0].baseVersion as string, viewId as string),
    });
    assert.equal(saved.status, 'COMMITTED', `保存应成功，实际 ${saved.status}:${saved.errorCode ?? ''}`);
    assert.equal(saved.dirty, false);

    const disk = await h.inner.readDisk(sessionId, viewId as string);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      draft,
      '磁盘内容必须等于最新草稿',
    );
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* R1-09 单格关闭保持原语义                                             */
/* ================================================================== */

test('R1-09 单格关闭仍然摘掉那一格：另一格与文档记录不受影响', async () => {
  const state = twoBound();
  const client = fakeClient({ closeDocument: async () => ({ status: 'APPLIED' }) });
  const rig = rigOver(state, client);

  const target = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(target);
  const outcome = await rig.actions.closeInstance(target.viewInstanceId);
  assert.equal(outcome.status, 'closed');

  const after = rig.current();
  assert.equal(instancesOfDoc(after.viewInstances, 'a').length, 1, '只摘掉被关的那一格');
  assert.equal(instancesOfDoc(after.viewInstances, 'a')[0].groupId, SECONDARY, '另一格原样保留');
  assert.equal(after.tabs.length, 1, '共享的文档记录不受影响');
  assert.deepEqual(after.viewGroups[PRIMARY].viewInstanceIds, [], '被关的那组不得留下引用');
  assert.equal(after.viewGroups[PRIMARY].activeViewInstanceId, null);
  assert.equal(after.panes.primary.docId, null, '被关的窗格空出来');
  assert.equal(after.panes.secondary.docId, 'a', '另一格仍然显示文档');
  assert.ok(after.retiredViewIds.includes('view-a'), '被关的 View 必须退役');
});

/* ================================================================== */
/* R1-10 迟到响应不得删除新生命周期的实例                                */
/* ================================================================== */

test('R1-10 关闭响应迟到、文档已关掉又重开：新实例不得被上一轮关闭误删', async () => {
  const state = singleView();
  const held = deferred<{ status: string }>();
  const client = fakeClient({ closeDocument: async () => held.promise });
  const rig = rigOver(state, client);

  const closing = rig.actions.closeDoc('a');
  await tick();

  /* 另一个入口把这份文档关掉并重开（生命周期换号、新实例、新 Host View）。 */
  rig.set(workspaceReducer(rig.current(), { type: 'CLOSE_TAB', docId: 'a' }));
  rig.set(
    workspaceReducer(rig.current(), { type: 'OPEN_TAB', tab: tab({ docId: 'a', path: 'a.md', viewId: 'view-a2' }) }),
  );
  /*
   * `OPEN_TAB` 自己会给这条新记录建一个 pending 实例（并接上 `tab.viewId`），
   * 所以这里已经有"新生命周期的实例 + 新 Host View"。
   */
  const reopenedLifecycle = rig.current().docLifecycle.a;
  const reopenedInstanceId = instancesOfDoc(rig.current().viewInstances, 'a')[0]?.viewInstanceId;
  assert.ok(reopenedInstanceId, '前提：重开后有一条新实例');

  held.resolve({ status: 'APPLIED' });
  const outcome = await closing;

  assert.equal(outcome.status, 'blocked', '上一轮关闭不得宣告成功');
  const after = rig.current();
  assert.equal(after.docLifecycle.a, reopenedLifecycle, '新记录的生命周期不得被改写');
  const instances = instancesOfDoc(after.viewInstances, 'a');
  assert.equal(instances.length, 1, '新实例必须还在');
  assert.equal(instances[0].viewInstanceId, reopenedInstanceId, '上一轮的关闭不得删除新实例');
  assert.equal(instances[0].hostViewId, 'view-a2', '新 Host View 不得被摘掉');
  assert.equal(after.tabs.length, 1, '新文档记录必须保留');
  assert.equal(after.panes.primary.docId, 'a');
});
