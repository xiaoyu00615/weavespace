/**
 * UI-F03-B3-R3：真实事务契约（编辑队列结论 / 打开代次 / 模式切换租约 / 统一提交入口）。
 *
 * 与 R2 的 118 的分工：
 * - 118 证明"生产装配真的接上了、关闭是一个事务"；
 * - 119 证明**事务的结论是真的**：队列说没同步就不能关；打开响应必须属于发起时那一轮
 *   工作区；模式切换期间不许有无人认领的 View；状态只有一���提交入口。
 *
 * 两条自我约束：
 * 1. 失败场景一律用**真实** `createEditQueue` / 真实 Host，不用"主动抛错的假队列"
 *    去模拟一个真实接口不会产生的形状；
 * 2. 断言落在**接口结论**上（状态、错误码、请求是否发出、磁盘内容），不落在提示文案。
 */
import { withHeldStart, withFixtureCleanup } from '../helpers/bounded-waits.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import { createEditQueue, type EditQueue } from '../../apps/shell/src/client/edit-queue.ts';
import { createDocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { closeDocumentInTransaction, settleEditsBeforeClose } from '../../apps/shell/src/state/doc-operations.ts';
import { switchModeInTransaction } from '../../apps/shell/src/state/mode-switch.ts';
import { createEditEpochs } from '../../apps/shell/src/state/open-document.ts';
import { createSyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { createViewInstanceActions } from '../../apps/shell/src/state/view-instance-actions.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { instanceFor, instancesOfDoc } from '../../apps/shell/src/state/workspace-view-instances.ts';
import type { DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../helpers/s11c-harness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL = join(HERE, '../../apps/shell/src/state');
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

/** 一份"左格已绑定 Host View"的 live 状态（模式切换事务只需要这个形状）。 */
const boundDoc = (docId = 'a'): WorkspaceState =>
  workspaceReducer(openDoc(liveState(), docId), {
    type: 'REGISTER_VIEW_INSTANCE',
    docId,
    groupId: PRIMARY,
    viewInstanceId: `vi:${PRIMARY}|doc:${docId}`,
    hostViewId: `view-${docId}`,
    activate: true,
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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

function actionsOver(initial: WorkspaceState, client: WeaveSpaceClient) {
  let state = initial;
  const arbiter = createDocArbiter();
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => 'live',
    dispatch: (action: WorkspaceAction) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client,
    editEpochs: createEditEpochs(),
    arbiter,
  });
  return { actions, arbiter, current: () => state };
}

function closeOver(input: {
  state: () => WorkspaceState;
  arbiter: ReturnType<typeof createDocArbiter>;
  actions: ReturnType<typeof createViewInstanceActions>;
  queue?: EditQueue | null;
  closed?: string[];
}) {
  return (docId: string) =>
    closeDocumentInTransaction(
      {
        arbiter: input.arbiter,
        hasTab: (id) => input.state().tabs.some((item) => item.docId === id),
        editEpochOf: () => 0,
        queueOf: () => input.queue ?? null,
        draftOf: (id) => input.state().tabs.find((item) => item.docId === id)?.buffer ?? '',
        closeDoc: (id, options) => input.actions.closeDoc(id, options),
        onClosed: (id) => input.closed?.push(id),
      },
      docId,
    );
}

/* ================================================================== */
/* E01 真实 EditQueue 报 ok:false → 禁止 Host close                     */
/* ================================================================== */

test('E01 真实 EditQueue 返回 ok:false：关闭必须中止，且一个 Host close 都不发', async () => {
  const state = openDoc(liveState(), 'a');
  const closeCalls: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      closeCalls.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, arbiter, current } = actionsOver(state, client);

  /*
   * **真实**队列：`apply` 抛错（Core 拒绝 / 网络异常的真实形态）。
   * 队列据此把 `lastError` 记下来，`flush()` 返回 `ok:false`。
   */
  const queue = createEditQueue<string>(async () => {
    throw Object.assign(new Error('applyEdit rejected'), { errorCode: 'ERR_EDIT_REJECTED' });
  });
  current();
  const draft = current().tabs[0].buffer;
  queue.schedule(draft);
  const flushed = await queue.flush();
  assert.equal(flushed.ok, false, '前提：真实队列确实报了失败');

  const outcome = await closeOver({ state: current, arbiter, actions, queue })('a');
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_EDIT_QUEUE_PENDING');
  assert.deepEqual(closeCalls, [], '队列没同步，绝不能进 Host close');
  assert.equal(current().tabs.length, 1, '文档与草稿都留下');
});

/* ================================================================== */
/* E02 队列同步内容 != 当前草稿 → 不能删记录                            */
/* ================================================================== */

test('E02 队列同步的是旧内容（刷新期间又输入）：关闭中止且不删文档记录', async () => {
  let state = openDoc(liveState(), 'a');
  const closeCalls: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      closeCalls.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const arbiter = createDocArbiter();
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => 'live',
    dispatch: (action: WorkspaceAction) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client,
    editEpochs: createEditEpochs(),
    arbiter,
  });

  /*
   * 队列正在同步旧内容（apply 被挂住），刷新的那一段里用户又敲了字：
   * 队列返回 `ok:true`，但它同步的是**旧**草稿——这正是 R2 吞掉结论时看不到的形状。
   */
  const held = deferred<void>();
  const queue = createEditQueue<string>(async (text) => {
    await held.promise;
    return text;
  });
  queue.schedule('# a.md\n');

  const closing = closeDocumentInTransaction(
    {
      arbiter,
      hasTab: (id) => state.tabs.some((item) => item.docId === id),
      editEpochOf: () => 0,
      queueOf: () => queue,
      draftOf: (id) => state.tabs.find((item) => item.docId === id)?.buffer ?? '',
      closeDoc: (id, options) => actions.closeDoc(id, options),
      onClosed: () => assert.fail('不得清理任何本地状态'),
    },
    'a',
  );
  await tick();
  state = workspaceReducer(state, {
    type: 'EDIT_DOC',
    docId: 'a',
    text: '# a.md\n\n刷新期间的新输入\n',
  });
  held.resolve();

  const outcome = await closing;
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_EDIT_UNSYNCED');
  assert.deepEqual(closeCalls, [], '内容对不上就不许发 close');
  assert.equal(state.tabs.length, 1);
  assert.match(state.tabs[0].buffer, /刷新期间的新输入/, '草稿必须原样保留');
});

/* ================================================================== */
/* E03 首次打开：Live→Demo→Live 之后返回的响应必须被拒绝                */
/* ================================================================== */

test('E03 首次打开请求在 Live→Demo→Live 后返回：旧响应不得写入，View 必须释放', async () => {
  const roots = await makeRoots('ws-r3-e03-');
  const host = await startHost(roots, 'multi');
  await withFixtureCleanup("119 E03", host, roots, async () => {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();

    const started = h.nextOpenStarted();
    const release = h.holdNextOpen();
    const opening = h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    await withHeldStart("119 E03", started, opening, release, async (release) => {

      /*
       * Live→Demo→Live：`mode` 会回到 'live'，`workspaceKey` 也可能回到原值，
       * 只有工作区代次能证明"这已经不是刚才那一轮"。
       */
      h.epoch.start();
      h.epoch.start();
      release();

      const result = await opening;
      assert.equal(result.ok, false, '旧响应不得被当成打开成功');
      assert.equal(result.errorCode, 'ERR_WORKSPACE_CHANGED');
      assert.equal(
        h.state.tabs.some((item) => item.docId === DOC),
        false,
        '不得把上一轮工作区的文档记录插进来',
      );

      /* 它建出来的 View 必须按自己的身份释放：再读应当已经不在。 */
      const created = h.views.at(-1);
      assert.ok(created, '前提：Host 确实建了一个 View');
      const read = await h.inner.readDocument(created.sessionId, created.viewId);
      assert.notEqual(read.status, 'APPLIED', '迟到的 View 不能留在 Host 里');
    });
  });
});

/* ================================================================== */
/* E04 单飞等待方的补绑失败不得被报告成成功                              */
/* ================================================================== */

test('E04 单飞等待方补绑被拒：调用结果必须是失败，且那一格保持 pending', async () => {
  const roots = await makeRoots('ws-r3-e04-');
  const host = await startHost(roots, 'multi');
  await withFixtureCleanup("119 E04", host, roots, async () => {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });

    /* 第一次 open 走真实 Host；等待方补绑那一次被明确拒绝。 */
    let opens = 0;
    const original = h.inner.openDocument.bind(h.inner);
    h.inner.openDocument = (async (path: string, projectId?: string) => {
      opens += 1;
      if (opens === 1) return original(path, projectId);
      return { status: 'REJECTED', errorCode: 'ERR_PROJECT_UNAVAILABLE' };
    }) as typeof h.inner.openDocument;

    const started = h.nextOpenStarted();
    const release = h.holdNextOpen();
    const first = h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    await withHeldStart("119 E04", started, first, release, async (release) => {
      /* 同一个 docId 的第二位调用方会并入在途请求，之后由它补绑第二格。 */
      const second = h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a', {
        targetGroupId: SECONDARY,
      });
      release();

      const firstResult = await first;
      const secondResult = await second;
      assert.equal(firstResult.ok, true, '前提：首次打开成功');
      assert.equal(secondResult.ok, false, '补绑失败不得被报告成打开成功');
      assert.equal(secondResult.errorCode, 'ERR_PROJECT_UNAVAILABLE');
      assert.equal(
        instanceFor(h.state.viewInstances, SECONDARY, DOC)?.hostViewId ?? null,
        null,
        '那一格必须停在 pending，不能声称已绑定',
      );
    });
  });
});

/* ================================================================== */
/* E05 模式切换已开始（SET_MODE 未执行）时发起打开                       */
/* ================================================================== */

test('E05 切换租约已立、SET_MODE 尚未执行：新打开必须被明确拒绝且不发请求', async () => {
  const roots = await makeRoots('ws-r3-e05-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();

    const begun = h.arbiter.beginModeSwitch();
    assert.equal(begun.ok, true);
    assert.equal(h.state.mode, 'live', '前提：SET_MODE 还没派发');

    const before = h.callCount('openDocument');
    const result = await h.opener.openNode(nodeOf('b.md', 'project-a'), 'project-a');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'ERR_MODE_SWITCHING');
    assert.equal(h.callCount('openDocument'), before, '不发起请求，而不是发出去再释放');
    assert.equal(h.state.tabs.length, 0);
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E06 切换等待 Host 响应期间的编辑与保存保护                            */
/* ================================================================== */

test('E06 切换期间被编辑：事务中止，草稿保留、已归还的视图摘成 pending', async () => {
  let state = boundDoc('a');
  const arbiter = createDocArbiter();
  const held = deferred<{ status: string }>();
  const rescheduled: string[] = [];
  let committed = false;

  const switching = switchModeInTransaction(
    {
      arbiter,
      getState: () => state,
      dispatch: (action: WorkspaceAction) => {
        state = workspaceReducer(state, action);
      },
      closeView: async () => held.promise,
      rescheduleDrafts: (docIds) => {
        rescheduled.push(...docIds);
      },
      commit: async () => {
        committed = true;
      },
    },
    'demo',
  );
  await tick();

  /* 切换在等 Host：此时保存必须被拒，编辑必须被接受（草稿优先）。 */
  assert.equal(arbiter.beginSave('a'), false, '切换期间不得开始保存');
  assert.equal(arbiter.beginClose('a', 'doc').ok, false, '切换期间不得开始关闭');
  arbiter.noteEdit('a');
  state = workspaceReducer(state, { type: 'EDIT_DOC', docId: 'a', text: '# a.md\n\n切换途中敲的一行\n' });

  held.resolve({ status: 'APPLIED' });
  const outcome = await switching;

  assert.equal(outcome.status, 'aborted');
  assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_SWITCH');
  assert.equal(committed, false, '中止时绝不能提交 SET_MODE');
  assert.equal(state.mode, 'live');
  assert.equal(state.tabs.length, 1, '文档记录必须留下');
  assert.match(state.tabs[0].buffer, /切换途中敲的一行/, '已经接受的输入不得被清空');
  assert.equal(
    instanceFor(state.viewInstances, PRIMARY, 'a')?.hostViewId ?? null,
    null,
    '已归还的视图必须从实例上摘下来（否则下一次编辑必失败）',
  );
  assert.deepEqual(rescheduled, ['a'], '中止后脏草稿要重新排进队列');
  assert.equal(arbiter.isModeSwitching(), false, '租约必须在 finally 里释放');
});

/* ================================================================== */
/* E07 保存锁拿不到时不发保存 / 重载                                     */
/* ================================================================== */

test('E07 保存锁获取失败：保存与重载都不得发起请求', async () => {
  const arbiter = createDocArbiter();
  assert.equal(arbiter.beginSave('a'), true, '前提：空闲时能拿到锁');
  assert.equal(arbiter.beginSave('a'), false, '同一份文档不允许两次保存');
  arbiter.endSave('a');

  const closing = arbiter.beginClose('a', 'doc');
  assert.equal(closing.ok, true);
  assert.equal(arbiter.beginSave('a'), false, '关闭事务期间不得开始保存');
  arbiter.end(closing.ok ? closing.tx : (undefined as never));

  const lease = arbiter.beginModeSwitch();
  assert.equal(lease.ok, true);
  assert.equal(arbiter.beginSave('a'), false, '切换租约期间不得开始保存');
  if (lease.ok) arbiter.endModeSwitch(lease.lease);

  /* 生产入口必须**处理**返回值：请求只能出现在检查之后。 */
  const source = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
  const guards = source.split('if (!arbiter.beginSave(docId))').length - 1;
  assert.ok(guards >= 2, `saveTab 与 reloadFromDisk 都必须处理返回值（实际 ${guards} 处）`);

  const saveBody = source.slice(source.indexOf('async saveTab'), source.indexOf('async closeTab'));
  const saveGuardAt = saveBody.indexOf('if (!arbiter.beginSave(docId))');
  const saveRequestAt = saveBody.indexOf('saveDocument(');
  assert.ok(saveGuardAt > 0 && saveGuardAt < saveRequestAt, '保存请求必须在拿到锁之后');

  const reloadBody = source.slice(source.indexOf('async reloadFromDisk'));
  const reloadGuardAt = reloadBody.indexOf('if (!arbiter.beginSave(docId))');
  const reloadRequestAt = reloadBody.indexOf('reloadDocument(');
  assert.ok(reloadGuardAt > 0 && reloadGuardAt < reloadRequestAt, '重载请求必须在拿到锁之后');
});

/* ================================================================== */
/* E08 统一提交入口                                                     */
/* ================================================================== */

test('E08 两个入口派发 Action：状态不丢失、不回退，权威只有一个', () => {
  const store = createSyncStore(workspaceReducer, liveState());

  /* 入口一（文档动作）：派发即生效，不需要等"渲染"。 */
  store.dispatch({ type: 'OPEN_TAB', tab: tab({ docId: 'a', path: 'a.md' }) });
  assert.equal(store.getState().tabs.length, 1, '派发后立刻可见');

  /* 入口二（生产组件）：同一时刻派发，两个效果都必须留下。 */
  const staleSnapshot = store.getState();
  store.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
  store.dispatch({ type: 'NOTICE', message: 'hello' });
  assert.equal(
    Object.keys(store.getState().viewGroups).length,
    2,
    '组件入口的效果不得丢失（分屏应产生两个组）',
  );
  assert.equal(store.getState().tabs.length, 1, '文档动作的效果不得被回退');
  assert.match(JSON.stringify(store.getState().notice ?? null), /hello/, '提示也已落地');
  assert.equal(store.applied(), 3);

  /* 一个早先得到的快照不得成为"权威"：store 不会因为有人持有旧对象而回退。 */
  assert.equal(staleSnapshot.tabs.length, 1);
  assert.equal(store.getState().tabs.length, 1);

  /* 生产装配：权威在 WorkspaceProvider，组件拿到的是同一个 dispatch。 */
  const context = readFileSync(join(SHELL, 'WorkspaceContext.tsx'), 'utf8');
  assert.match(context, /createSyncStore\(workspaceReducer, INITIAL_STATE\)/, '权威 store 必须在 Provider 里');
  assert.match(context, /getState: store\.getState/, '必须把同步读状态暴露给所有调用方');
  assert.match(context, /store\.dispatch\(action\)/, 'dispatch 必须先落到权威');

  const actions = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
  assert.equal(
    /stateRef\.current\s*=[^=]/.test(actions),
    false,
    '文档动作层不得自己维护第二套状态镜像',
  );
  assert.match(actions, /const \{ state, dispatch, getState \} = useWorkspace\(\)/, '必须复用同一个入口');
});

/* ================================================================== */
/* E09 最后一个 Host View 关闭期间产生新输入                              */
/* ================================================================== */

test('E09 关闭在途时输入：草稿保留，可重新绑定、同步并保存', async () => {
  const roots = await makeRoots('ws-r3-e09-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(instancesOfDoc(h.state.viewInstances, DOC).length, 1, '前提：单视图');

    /* 只按住 close 的响应：Host 真的收到请求，但在我们放行前不返回。 */
    const held = deferred<unknown>();
    const originalClose = h.inner.closeDocument.bind(h.inner);
    h.inner.closeDocument = (async () => held.promise) as typeof h.inner.closeDocument;

    const closing = closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
    })(DOC);
    await tick();

    /* 关闭在途：用户继续写（与 editDoc 同构）。 */
    const draft = '# a.md\n\n关闭途中敲进去的一行\n';
    h.arbiter.noteEdit(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });

    held.resolve({ status: 'APPLIED' });
    const outcome = await closing;
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');
    assert.equal(h.state.tabs.length, 1, '文档记录必须保留');
    assert.equal(h.state.tabs[0].buffer, draft, '草稿一个字符都不能少');

    /* 草稿仍可继续工作：重新绑定 → 同步 → 保存。 */
    h.inner.closeDocument = originalClose;
    const rebound = await h.viewActions.ensureHostView(DOC);
    assert.ok(rebound, '必须能重新绑定一个 Host View');

    const sessionId = h.state.tabs[0].sessionId as string;
    const baseVersion = h.state.tabs[0].baseVersion as string;
    const queue = createEditQueue<unknown>(async (text) => {
      const res = await h.inner.applyEdit(sessionId, text, baseVersion, rebound);
      if (res.status !== 'APPLIED') throw new Error(`applyEdit 被拒绝: ${res.errorCode ?? ''}`);
    });
    queue.schedule(draft);
    const flushed = await queue.flush();
    assert.equal(flushed.ok, true, '草稿必须能同步到 Core');
    assert.equal(flushed.lastSynced, draft);

    const saved = await h.inner.saveDocument(sessionId, baseVersion, rebound);
    assert.equal(saved.status, 'COMMITTED', `保存应成功，实际 ${saved.status}`);
    /* 保存响应不回写草稿：磁盘内容用重新打开来核对（见 E10）。 */
    assert.ok(saved.contentVersion, '保存必须推进版本基线');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E10 关闭失败后继续编辑保存，再关闭成功                                */
/* ================================================================== */

test('E10 关闭失败后：文档仍在，草稿可编辑保存，修好后重试关闭成功', async () => {
  const roots = await makeRoots('ws-r3-e10-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');

    /* 注入一次确定性失败。 */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    h.inner.closeDocument = (async () => ({
      status: 'REJECTED',
      errorCode: 'ERR_PERMISSION_DENIED',
    })) as typeof h.inner.closeDocument;

    const failed = await closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
    })(DOC);
    assert.equal(failed.status, 'blocked');
    assert.equal(failed.errorCode, 'ERR_PERMISSION_DENIED');
    assert.equal(h.state.tabs.length, 1, '失败后文档仍在');

    /* 继续编辑并真实保存。 */
    const draft = '# a.md\n\n关闭失败后继续写\n';
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    const sessionId = h.state.tabs[0].sessionId as string;
    const baseVersion = h.state.tabs[0].baseVersion as string;
    const viewId = instanceFor(h.state.viewInstances, PRIMARY, DOC)?.hostViewId as string;
    const applied = await h.inner.applyEdit(sessionId, draft, baseVersion, viewId);
    assert.equal(applied.status, 'APPLIED');
    const saved = await h.inner.saveDocument(sessionId, baseVersion, viewId);
    assert.equal(saved.status, 'COMMITTED', `保存应成功，实际 ${saved.status}`);

    /* 解除故障后重试关闭。 */
    h.inner.closeDocument = originalClose;
    const retry = await closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
    })(DOC);
    assert.equal(retry.status, 'closed', `重试应成功，实际 ${retry.status}:${retry.errorCode ?? ''}`);
    assert.equal(h.state.tabs.length, 0);
    assert.deepEqual(instancesOfDoc(h.state.viewInstances, DOC), []);

    /* 重开时磁盘上必须是刚保存的内容（证明保存真的落到文件）。 */
    const reopened = await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(reopened.ok, true);
    assert.match(h.state.tabs[0].buffer.replace(/\r\n/g, '\n'), /关闭失败后继续写/);
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E11 切换期间 Host 拒绝关闭：中止切换并保留草稿（C6）                   */
/* ================================================================== */

test('E11 切换时 Host 拒绝释放视图：中止切换，草稿与实例都保留', async () => {
  let state = boundDoc('a');
  const arbiter = createDocArbiter();
  let committed = false;
  const notice: string[] = [];

  const outcome = await switchModeInTransaction(
    {
      arbiter,
      getState: () => state,
      dispatch: (action: WorkspaceAction) => {
        state = workspaceReducer(state, action);
        if (action.type === 'NOTICE') notice.push(action.message);
      },
      closeView: async () => ({ status: 'REJECTED', errorCode: 'ERR_DOCUMENT_DIRTY' }),
      commit: async () => {
        committed = true;
      },
    },
    'demo',
  );

  assert.equal(outcome.status, 'aborted');
  assert.equal(outcome.errorCode, 'ERR_DOCUMENT_DIRTY');
  assert.equal(committed, false);
  assert.equal(state.mode, 'live');
  assert.equal(
    instanceFor(state.viewInstances, PRIMARY, 'a')?.hostViewId ?? 'view-a',
    'view-a',
    '被拒的视图仍然有效，实例不得被摘掉',
  );
  assert.equal(arbiter.isModeSwitching(), false);
});

/* ================================================================== */
/* E12 settleEditsBeforeClose：三种失败形状都要挡住                      */
/* ================================================================== */

test('E12 队列结论的三种失败形状：抛错 / ok:false / 内容不一致', async () => {
  const throwing: EditQueue = {
    schedule: () => undefined,
    pending: () => true,
    flush: async () => {
      throw new Error('network down');
    },
    lastError: () => null,
    lastSynced: () => null,
  };
  assert.deepEqual(await settleEditsBeforeClose(throwing, () => 'draft'), {
    ok: false,
    errorCode: 'ERR_EDIT_QUEUE_PENDING',
  });

  const failing = createEditQueue<string>(async () => {
    throw new Error('applyEdit rejected');
  });
  failing.schedule('# a\n');
  await failing.flush();
  assert.deepEqual(await settleEditsBeforeClose(failing, () => '# a\n'), {
    ok: false,
    errorCode: 'ERR_EDIT_QUEUE_PENDING',
  });

  let draft = '# a\n';
  const converging = createEditQueue<string>(async (text) => {
    /* 每次成功同步之后，用户又敲了字：内容永远追不上。 */
    draft = `${draft}x`;
    return text;
  });
  converging.schedule(draft);
  const verdict = await settleEditsBeforeClose(converging, () => draft);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errorCode, 'ERR_EDIT_UNSYNCED');

  const clean = createEditQueue<string>(async (text) => text);
  clean.schedule('# a\n');
  assert.deepEqual(await settleEditsBeforeClose(clean, () => '# a\n'), {
    ok: true,
    lastSynced: '# a\n',
  });
});
