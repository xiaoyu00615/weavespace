/**
 * UI-F03-B3-R2：生产接线与生命周期事务闭环。
 *
 * 这一组用例的共同前提：**真实调用链**。
 * - 生产装配（`workspace-wiring.ts`）而不是夹具里的临时转发；
 * - 真实 Provider 同款的事务编排（`doc-operations.ts`）；
 * - 真实 Host（`makeHarness` + `startHost`）或可控客户端，不直接调用内部私有函数。
 *
 * 覆盖 A–D 四项：
 * - A：装配不得丢选项；激活资格在响应回来时重新判断；
 * - B：关闭事务从第一个 await 之前开始，编辑/保存/绑定都要被仲裁；
 * - C：关闭结论必须与"View 已释放 + 实例已摘除 + 记录已删除"一致；
 * - D：模式代次、生命周期代次、恢复 token 在 A→B→A 往返后仍然有效。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import type { EditQueue } from '../../apps/shell/src/client/edit-queue.ts';
import { createDocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { closeDocumentInTransaction } from '../../apps/shell/src/state/doc-operations.ts';
import { createEditEpochs } from '../../apps/shell/src/state/open-document.ts';
import { createViewInstanceActions } from '../../apps/shell/src/state/view-instance-actions.ts';
import { createWorkspaceWiring } from '../../apps/shell/src/state/workspace-wiring.ts';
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

function snapshotDocument(overrides: { sessionId: string; viewId: string; content?: string }) {
  return {
    sessionId: overrides.sessionId,
    viewId: overrides.viewId,
    resourceId: 'res-a',
    path: 'a.md',
    content: overrides.content ?? '# a.md\n',
    baseVersion: 'sha256:aaa',
    revision: 0,
    dirty: false,
    documentState: 'CLEAN',
  };
}

/** 只实现被测动作需要的部分；未预期的调用一律抛错，避免"悄悄走错路径"。 */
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
  const arbiter = createDocArbiter();
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => mode,
    dispatch: (action: WorkspaceAction) => {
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
    set: (next: WorkspaceState) => {
      state = next;
    },
  };
}

/**
 * 事务编排的最小依赖：与 Provider 的装配同构（不多不少）。
 *
 * R3：`queueOf` 交的是**真实** `EditQueue`（有 `schedule/pending/lastSynced/flush`），
 * `draftOf` 交的是当前缓冲——两者一起才满足"队列同步的确实是用户最后看到的那份"。
 */
function closeOver(input: {
  state: () => WorkspaceState;
  arbiter: ReturnType<typeof createDocArbiter>;
  actions: ReturnType<typeof createViewInstanceActions>;
  queue?: EditQueue | null;
  editEpochOf?: (docId: string) => number;
  closed?: string[];
}) {
  return (docId: string) =>
    closeDocumentInTransaction(
      {
        arbiter: input.arbiter,
        hasTab: (id) => input.state().tabs.some((item) => item.docId === id),
        editEpochOf: input.editEpochOf ?? (() => 0),
        queueOf: () => input.queue ?? null,
        draftOf: (id) => input.state().tabs.find((item) => item.docId === id)?.buffer ?? '',
        closeDoc: (id, options) => input.actions.closeDoc(id, options),
        onClosed: (id) => input.closed?.push(id),
      },
      docId,
    );
}

/** 一个"永远认为已经同步"的队列桩：只用于不考察队列结论的用例。 */
function syncedQueue(draft: () => string): EditQueue {
  return {
    schedule: () => undefined,
    pending: () => false,
    flush: async () => ({ ok: true, lastSynced: draft() }),
    lastError: () => null,
    lastSynced: () => draft(),
  };
}

/* ================================================================== */
/* E01 生产装配必须原样转发选项                                          */
/* ================================================================== */

test('E01 生产装配完整转发 isCurrent / activateWhen / activate', async () => {
  const seen: Array<{ entry: string; docId: string; groupId: string; options: unknown }> = [];
  const wiring = createWorkspaceWiring({
    instanceActions: {
      async openInGroup(docId, groupId, options) {
        seen.push({ entry: 'raw', docId, groupId, options });
        return { status: 'created', hostViewId: 'view-1', errorCode: null };
      },
    },
  });

  const isCurrent = () => true;
  const activateWhen = () => true;
  await wiring.openInGroup('doc:a', PRIMARY, { isCurrent, activateWhen, activate: false });
  const opened = await wiring.openViewInGroup('doc:a', SECONDARY, { isCurrent });

  assert.equal(seen.length, 2, '两个入口都必须真的调到动作层');
  const first = seen[0].options as { isCurrent?: unknown; activateWhen?: unknown; activate?: unknown };
  assert.equal(first.isCurrent, isCurrent, 'isCurrent 必须原样转发（不能只传 docId/groupId）');
  assert.equal(first.activateWhen, activateWhen, 'activateWhen 必须原样转发');
  assert.equal(first.activate, false, 'activate 必须原样转发');
  const second = seen[1].options as { isCurrent?: unknown };
  assert.equal(second.isCurrent, isCurrent, '恢复入口同样要转发 isCurrent');
  assert.equal(opened, true, 'created 应折算为 true');

  /*
   * 静态守卫（R2 / A 项）：R1 的缺陷是**生产文件里内联丢了选项**，
   * 而夹具传得好好的。这里直接看源头，防止下次又在 Provider 里写回简版。
   */
  const source = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
  assert.match(
    source,
    /openInGroup: \(docId, groupId, options\) => wiring\.openInGroup\(docId, groupId, options\)/,
    '打开入口必须走共享装配并转发 options',
  );
  assert.match(
    source,
    /openViewInGroup: \(docId, groupId, options\) => wiring\.openViewInGroup\(docId, groupId, options\)/,
    '恢复入口必须走共享装配并转发 options',
  );
  assert.equal(
    /instanceActions\.openInGroup\(docId, groupId\)/.test(source),
    false,
    '不允许再出现"只传两个参数"的内联转发',
  );
});

/* ================================================================== */
/* E02 恢复第二视图在途 → 用户接管，迟到结果不得改窗格                    */
/* ================================================================== */

test('E02 恢复第二视图请求在途时用户接管：迟到响应不能改变窗格', async () => {
  const roots = await makeRoots('ws-r2-e02-');
  const host = await startHost(roots, 'multi');
  try {
    const storage = new MemoryStorage();
    const first = makeHarness(host.url, storage);
    await first.bootLive();
    await first.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    first.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    assert.equal(first.state.panes.primary.docId, first.state.panes.secondary.docId);
    first.saveSnapshot();

    const second = makeHarness(host.url, storage);
    await second.bootLive();
    /*
     * 只按住"第二格那次 open"：恢复的第一格照常完成，这样才测得到"第二格迟到"。
     */
    const held = deferred<unknown>();
    let openCalls = 0;
    const originalOpen = second.inner.openDocument.bind(second.inner);
    second.inner.openDocument = (async (path: string, projectId?: string) => {
      openCalls += 1;
      if (openCalls === 2) return held.promise;
      return originalOpen(path, projectId);
    }) as typeof second.inner.openDocument;

    const restoring = second.restore();
    for (let i = 0; i < 200 && openCalls < 2; i += 1) await tick();
    assert.equal(openCalls, 2, '前提：恢复已经发出第二格的 open');

    // 用户接管：此后恢复不得再改窗格
    second.restorer.noteInteraction();
    second.dispatch({ type: 'SET_LAYOUT', layout: 'single' });

    held.resolve({ status: 'APPLIED', document: snapshotDocument({ sessionId: 'session-x', viewId: 'view-late' }) });
    await restoring;

    assert.equal(
      second.state.layoutTree.root.type === 'pane',
      true,
      '用户切成单视图后，恢复不得把它改回分屏',
    );
    assert.equal(
      instancesOfDoc(second.state.viewInstances, DOC).length,
      1,
      '迟到的那一格不应留下第二个实例',
    );
    assert.equal(
      second.state.tabs.length,
      1,
      '标签仍然只有一条（迟到响应不能新建文档记录）',
    );
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E03 普通第二视图打开期间切焦点：不抢占                                   */
/* ================================================================== */

test('E03 第二视图请求在途时用户切走：绑定但不抢显示', async () => {
  /*
   * 右格原本看着 b；用户点了 a 要让 a 进右格。请求在途期间用户又切回左格去看 a，
   * 右格显示的仍然是 b。响回来时**不能再**把右格切成 a。
   */
  let state = split(openDoc(liveState(), 'a'));
  state = workspaceReducer(state, { type: 'OPEN_TAB', tab: tab({ docId: 'b', path: 'b.md' }) });
  state = workspaceReducer(state, { type: 'FOCUS_GROUP', groupId: SECONDARY });
  state = workspaceReducer(state, { type: 'SET_PANE_TAB', pane: 'secondary', docId: 'b' });
  state = workspaceReducer(state, { type: 'FOCUS_GROUP', groupId: PRIMARY });
  const held = deferred<unknown>();
  const client = fakeClient({ openDocument: async () => held.promise });
  const { actions, current, set } = actionsOver(state, client);

  const opening = actions.openInGroup('a', SECONDARY, {
    activateWhen: () => current().focusedGroupId === SECONDARY,
  });
  await tick();
  set(workspaceReducer(current(), { type: 'FOCUS_GROUP', groupId: PRIMARY }));

  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-second' }),
  });
  const outcome = await opening;

  assert.equal(outcome.status, 'created');
  const instance = instanceFor(current().viewInstances, SECONDARY, 'a');
  assert.equal(instance?.hostViewId, 'view-second', 'View 必须有主人（绑定不受焦点影响）');
  assert.equal(
    current().focusedGroupId,
    PRIMARY,
    '迟到响应不得把焦点抢回右格',
  );
  assert.equal(
    current().panes.secondary.docId,
    'b',
    '右格仍显示用户选的那份文档（绑定 ≠ 激活）',
  );
});

/* ================================================================== */
/* E04 关闭在途继续编辑：草稿不丢，关闭中止                                */
/* ================================================================== */

test('E04 关闭请求在途时继续编辑：草稿不丢，关闭结论为 blocked', async () => {
  const roots = await makeRoots('ws-r2-e04-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = DOC;

    /* 只按住 close：Host 真的收到请求，但在我们放行前不返回。 */
    const held = deferred<unknown>();
    const originalClose = h.inner.closeDocument.bind(h.inner);
    let closeCalls = 0;
    h.inner.closeDocument = (async (sessionId: string, viewId: string) => {
      closeCalls += 1;
      return held.promise as never;
    }) as typeof h.inner.closeDocument;
    void originalClose;

    const closing = closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
      queue: syncedQueue(() => h.state.tabs.find((item) => item.docId === DOC)?.buffer ?? ''),
    })(docId);
    await tick();
    assert.equal(closeCalls, 1, '前提：关闭请求已经发出');

    // 关闭在途，用户继续敲字：必须被接受（草稿优先），并让事务知道被打断
    h.arbiter.noteEdit(docId);
    h.dispatch({ type: 'EDIT_DOC', docId, text: '# a.md\n\n关闭途中敲进去的一行\n' });

    held.resolve({ status: 'APPLIED' });
    const outcome = await closing;

    assert.equal(outcome.status, 'blocked', '被编辑打断的关闭不能宣告成功');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');
    const tab = h.state.tabs.find((item) => item.docId === docId);
    assert.ok(tab, '文档记录必须保留');
    assert.match(tab.buffer, /关闭途中敲进去的一行/, '用户的输入不能因为关闭而消失');
    assert.deepEqual(
      h.state.orphanViews.filter((item) => item.docId === docId),
      [],
      'Host 已确认释放，不该留下待清理项',
    );
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E05 保存与关闭并发：互斥，结论一致                                     */
/* ================================================================== */

test('E05 保存与关闭并发：先保存则关闭被拒；先关闭则保存被拒', async () => {
  let state = openDoc(liveState(), 'a');
  const client = fakeClient({ closeDocument: async () => ({ status: 'APPLIED' }) });
  const { actions, arbiter, current } = actionsOver(state, client);
  const close = closeOver({ state: current, arbiter, actions });

  // 1) 保存先开始
  assert.equal(arbiter.beginSave('a'), true, '前提：保存锁到手');
  const blocked = await close('a');
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.errorCode, 'ERR_SAVE_IN_PROGRESS', '保存未结束时不得宣告关闭');
  assert.equal(current().tabs.length, 1, '文档与草稿都还在');
  arbiter.endSave('a');

  // 2) 关闭先开始（同步立事务），保存必须被拒
  const held = deferred<unknown>();
  const slow = fakeClient({ closeDocument: async () => held.promise });
  const second = actionsOver(split(openDoc(liveState(), 'a')), slow);
  const closing = closeOver({ state: second.current, arbiter: second.arbiter, actions: second.actions })('a');
  await tick();
  assert.equal(second.arbiter.beginSave('a'), false, '关闭进行中不得开始保存');
  held.resolve({ status: 'APPLIED' });
  const outcome = await closing;
  assert.equal(outcome.status, 'closed');
  assert.equal(second.current().tabs.length, 0);
  void state;
});

/* ================================================================== */
/* E06 先发绑定、再关整份：绑定必须被处理                                 */
/* ================================================================== */

test('E06 绑定请求先发出、随后关闭整份文档：事务内落地必须被当场拒绝', async () => {
  /*
   * 左格已绑定，右格还是 pending。用户点了"右格也打开 a"，请求在途；
   * 紧接着关掉整份文档——此时左格的关闭被按住，**事务保持活动**。
   * 让绑定响应在这个窗口落地：必须当场拒绝并释放，而不是先绑上、等下一轮再关。
   */
  const state = split(openDoc(liveState(), 'a'));
  const heldBind = deferred<unknown>();
  const heldClose = deferred<unknown>();
  const closedViews: string[] = [];
  const client = fakeClient({
    openDocument: async () => heldBind.promise,
    closeDocument: async (_sessionId, viewId) => {
      closedViews.push(viewId);
      /* 只按住左格那个 View；迟到的 view-late 必须能立刻释放。 */
      if (viewId === 'view-a') return heldClose.promise;
      return { status: 'APPLIED' };
    },
  });
  const { actions, arbiter, current } = actionsOver(state, client);

  /* 1) 先发出绑定（事务还没开始）。 */
  const binding = actions.openInGroup('a', SECONDARY);
  await tick();

  /* 2) 再关整份：左格的 close 被按住 → 事务保持活动。 */
  const closing = closeOver({ state: current, arbiter, actions })('a');
  await tick();
  assert.equal(arbiter.isDocClosing('a'), true, '前提：事务仍在进行');

  /* 3) 在这个窗口里让绑定响应落地。 */
  heldBind.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-late' }),
  });
  const late = await binding;
  assert.equal(late.status, 'rejected', '事务期间落地的绑定必须被明确拒绝');
  assert.equal(late.errorCode, 'ERR_CLOSE_IN_PROGRESS');
  assert.ok(closedViews.includes('view-late'), '它建出来的 View 必须按自己的身份释放');
  assert.equal(
    instancesOfDoc(current().viewInstances, 'a').some((item) => item.hostViewId === 'view-late'),
    false,
    '不得先绑上再等着被下一轮关掉',
  );

  /* 4) 放行被按住的关闭，收尾。 */
  heldClose.resolve({ status: 'APPLIED' });
  const outcome = await closing;
  assert.equal(outcome.status, 'closed', '收尾后应当真的关掉');
  assert.equal(current().tabs.length, 0);
  assert.deepEqual(current().orphanViews, []);
});

/* ================================================================== */
/* E07 关闭期间实例被替换：不得误报整份已关闭                             */
/* ================================================================== */

test('E07 关闭期间文档被关掉又重开：不得误报新文档已关闭', async () => {
  let state = split(openDoc(liveState(), 'a'));
  const held = deferred<unknown>();
  const closedViews: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      /* 第一次按住（旧记录那次），之后立即成功（重开后的清理不该发生，但要能防死锁）。 */
      if (closedViews.length === 0) {
        closedViews.push(viewId);
        return held.promise;
      }
      closedViews.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, arbiter, current, set } = actionsOver(state, client);

  const closing = closeOver({ state: current, arbiter, actions })('a');
  await tick();
  assert.equal(closedViews.length, 1, '前提：旧记录的关闭请求已经发出');

  /*
   * 关闭在途：用户从别处把这份文档关掉又重开（新会话、新记录、新实例）。
   * 这就是"同一实例被替换"的真实形态——生命周期换了号。
   */
  const oldInstance = instanceFor(current().viewInstances, PRIMARY, 'a');
  assert.ok(oldInstance);
  /*
   * 模拟"另一个入口把这条记录整份关掉"：两格都摘掉、记录删除，代次交回；
   * 随后重开同一路径 → 新代次、新会话、新实例。
   */
  set(workspaceReducer(current(), { type: 'CLOSE_TAB', docId: 'a' }));
  set(
    workspaceReducer(current(), {
      type: 'OPEN_TAB',
      tab: tab({ docId: 'a', path: 'a.md', sessionId: 'session-b', viewId: 'view-reopened' }),
    }),
  );
  set(
    workspaceReducer(current(), {
      type: 'REGISTER_VIEW_INSTANCE',
      docId: 'a',
      groupId: PRIMARY,
      viewInstanceId: 'vi:reopened',
      hostViewId: 'view-reopened',
      activate: true,
    }),
  );

  assert.equal(current().docLifecycle.a, 2, '自检：重开必须换代次');
  assert.equal(instanceFor(current().viewInstances, PRIMARY, 'a')?.hostViewId, 'view-reopened', '自检：新实例已在');

  held.resolve({ status: 'APPLIED' });
  const outcome = await closing;

  assert.notEqual(outcome.status, 'closed', '重开的文档还在，不能报"已关闭"');
  assert.equal(outcome.errorCode, 'ERR_DOC_REOPENED');
  const reopened = instanceFor(current().viewInstances, PRIMARY, 'a');
  assert.equal(reopened?.hostViewId, 'view-reopened', '重开后的实例必须原样保留');
  assert.equal(current().tabs.find((item) => item.docId === 'a')?.sessionId, 'session-b');
  assert.equal(
    closedViews.filter((viewId) => viewId === 'view-reopened').length,
    0,
    '重开后的 View 一次都不许被这次关闭碰到',
  );
});

/* ================================================================== */
/* E08 多个 Action 尚未提交：投影与真实状态不一致时不重复关               */
/* ================================================================== */

test('E08 dispatch 尚未提交时重复关闭：不重复释放同一个 Host View', async () => {
  let visible = openDoc(liveState(), 'a');
  let queued: WorkspaceState | null = null;
  const closedViews: string[] = [];
  const client = fakeClient({
    closeDocument: async (_sessionId, viewId) => {
      closedViews.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const arbiter = createDocArbiter();
  const actions = createViewInstanceActions({
    getState: () => visible,
    getMode: () => 'live',
    dispatch: (action) => {
      queued = workspaceReducer(queued ?? visible, action);
    },
    clientFor: () => client,
    editEpochs: createEditEpochs(),
    arbiter,
  });

  const first = await closeOver({ state: () => visible, arbiter, actions })('a');
  assert.equal(first.status, 'closed');
  /* 提交还没发生：真实状态里记录与实例都在。 */
  assert.equal(visible.tabs.length, 1, '前提：这是"尚未提交"的状态');

  /* 同一个入口再点一次：不得再发一次 close（Host 对已关闭的 View 回 403）。 */
  const second = await closeOver({ state: () => visible, arbiter, actions })('a');
  assert.equal(second.status, 'closed', '第二次点击仍然应当把状态收干净');
  assert.equal(closedViews.length, 1, `同一个 View 只能被关一次（实际 ${closedViews.join(', ')}）`);

  /* 提交之后：记录与实例都应当消失。 */
  if (queued !== null) visible = queued;
  assert.equal(visible.tabs.length, 0);
  assert.deepEqual(visible.viewInstances, {});
});

/* ================================================================== */
/* E09 首次打开期间 Live→Demo→Live：旧响应不得归入新工作区               */
/* ================================================================== */

test('E09 Live→Demo→Live 期间迟到的绑定：旧响应不得归入新工作区', async () => {
  let state = split(openDoc(liveState(), 'a'));
  const held = deferred<unknown>();
  const released: string[] = [];
  const client = fakeClient({
    openDocument: async () => held.promise,
    closeDocument: async (_sessionId, viewId) => {
      released.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const arbiter = createDocArbiter();
  let mode: 'live' | 'demo' = 'live';
  const actions = createViewInstanceActions({
    getState: () => state,
    getMode: () => mode,
    dispatch: (action) => {
      state = workspaceReducer(state, action);
    },
    clientFor: () => client,
    editEpochs: createEditEpochs(),
    arbiter,
  });

  /*
   * 分屏后第二格是 pending：这里就是"普通第二视图打开"的真实入口。
   * A→B→A 期间 `getMode()` 会回到 'live'，只有代次能分辨出来。
   */
  const opening = actions.openInGroup('a', SECONDARY);
  await tick();

  // Live → Demo → Live：模式代次推进两次，`getMode()` 也会回到 'live'
  arbiter.beginModeSwitch();
  mode = 'demo';
  state = workspaceReducer(state, { type: 'SET_MODE', mode: 'demo' });
  arbiter.beginModeSwitch();
  mode = 'live';
  state = workspaceReducer(state, { type: 'SET_MODE', mode: 'live' });

  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-old', viewId: 'view-old' }),
  });
  const outcome = await opening;

  assert.equal(outcome.status, 'rejected', 'A→B→A 之后，旧响应仍然属于上一个工作区');
  assert.equal(outcome.errorCode, 'ERR_MODE_CHANGED');
  assert.deepEqual(released, ['view-old'], '旧响应建出来的 View 必须释放');
  assert.deepEqual(state.viewInstances, {}, '不得把旧 View 挂进新工作区');
});

/* ================================================================== */
/* E10 模式切换与新视图绑定并发                                          */
/* ================================================================== */

test('E10 模式切换与新视图绑定并发：绑定不得留下无人认领的 View', async () => {
  let state = split(openDoc(liveState(), 'a'));
  const held = deferred<unknown>();
  const released: string[] = [];
  const client = fakeClient({
    openDocument: async () => held.promise,
    closeDocument: async (_sessionId, viewId) => {
      released.push(viewId);
      return { status: 'APPLIED' };
    },
  });
  const { actions, arbiter, current } = actionsOver(state, client);

  const binding = actions.openInGroup('a', SECONDARY);
  await tick();

  // 用户在响应回来之前切了模式（同步推进代次，SET_MODE 还没提交）
  arbiter.beginModeSwitch();

  held.resolve({
    status: 'APPLIED',
    document: snapshotDocument({ sessionId: 'session-a', viewId: 'view-mode' }),
  });
  const outcome = await binding;

  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_MODE_CHANGED');
  assert.deepEqual(released, ['view-mode'], '切模式后到达的 View 必须释放');
  assert.equal(
    instanceFor(current().viewInstances, SECONDARY, 'a')?.hostViewId ?? null,
    null,
    '那一格仍然是 pending，不得指向已释放的 View',
  );
});

/* ================================================================== */
/* E11 失败的 pending 绑定不得虚假成功                                   */
/* ================================================================== */

test('E11 绑定失败：不得返回成功，也不得留下指向不存在 View 的实例', async () => {
  let state = split(openDoc(liveState(), 'a'));
  const client = fakeClient({
    openDocument: async () => ({ status: 'REJECTED', errorCode: 'ERR_PROJECT_UNAVAILABLE' }),
  });
  const { actions, current } = actionsOver(state, client);

  const outcome = await actions.openInGroup('a', SECONDARY);
  assert.notEqual(outcome.status, 'created', '失败不得伪装成成功');
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.errorCode, 'ERR_PROJECT_UNAVAILABLE');
  assert.equal(outcome.hostViewId, null);
  assert.equal(
    instanceFor(current().viewInstances, SECONDARY, 'a')?.hostViewId ?? null,
    null,
    '实例必须停在 pending，不得声称已绑定',
  );
  assert.equal(current().tabs.length, 1, '文档记录不动');
});

/* ================================================================== */
/* E12 部分关闭失败后：剩余文档仍可用，且可以重试关闭                     */
/* ================================================================== */

test('E12 部分关闭失败：剩余文档仍可编辑保存，重试关闭能成功', async () => {
  const roots = await makeRoots('ws-r2-e12-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    const second = await h.viewActions.openInGroup(DOC, SECONDARY);
    assert.equal(second.status, 'created', '前提：两格各有 Host View');

    /* 第一次：Host 拒绝（模拟最后一个脏视图/权限变化），结论必须是 blocked 且状态不动。 */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    h.inner.closeDocument = (async () => ({
      status: 'REJECTED',
      errorCode: 'ERR_PERMISSION_DENIED',
    })) as typeof h.inner.closeDocument;

    const outcome = await closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
    })(DOC);
    assert.equal(outcome.status, 'blocked');
    assert.equal(instancesOfDoc(h.state.viewInstances, DOC).length, 2, '被拒时一格都不许摘');
    assert.equal(h.state.tabs.length, 1, '文档记录仍在');

    /* 剩余文档仍然可用：还能保存（Host 侧 View 仍是有效的）。 */
    const sessionId = h.state.tabs[0].sessionId as string;
    const viewId = instanceFor(h.state.viewInstances, PRIMARY, DOC)?.hostViewId as string;
    const read = await h.inner.readDocument(sessionId, viewId);
    assert.equal(read.status, 'APPLIED', '被拒绝的是关闭，不是这个 View');

    /* 重试：Host 恢复后应当真的关掉。 */
    h.inner.closeDocument = originalClose;
    const retry = await closeOver({
      state: () => h.state,
      arbiter: h.arbiter,
      actions: h.viewActions,
    })(DOC);
    assert.equal(retry.status, 'closed', `重试应成功，实际 ${retry.status}:${retry.errorCode ?? ''}`);
    assert.equal(h.state.tabs.length, 0);
    assert.deepEqual(instancesOfDoc(h.state.viewInstances, DOC), []);
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* E13 编辑队列：未刷完不得宣告关闭；生产入口必须接线                    */
/* ================================================================== */

test('E13 编辑队列未刷完 / 生产入口漏接线：关闭必须被挡住', async () => {
  /* 1) 队列刷新失败 → 关闭中止，文档与草稿都留下。 */
  let state = openDoc(liveState(), 'a');
  const client = fakeClient({ closeDocument: async () => ({ status: 'APPLIED' }) });
  const { actions, arbiter, current } = actionsOver(state, client);
  const closed: string[] = [];
  const close = closeOver({
    state: current,
    arbiter,
    actions,
    queue: {
      ...syncedQueue(() => current().tabs[0]?.buffer ?? ''),
      flush: async () => {
        throw Object.assign(new Error('applyEdit rejected'), { errorCode: 'ERR_EDIT_REJECTED' });
      },
    },
    closed,
  });

  const outcome = await close('a');
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_EDIT_QUEUE_PENDING');
  assert.equal(current().tabs.length, 1, '队列没刷完，文档必须留下');
  assert.deepEqual(closed, [], 'onClosed 不得被调用（否则本地队列会被清掉）');
  assert.equal(arbiter.isDocClosing('a'), false, '事务必须已经解除');

  /*
   * 2) 生产入口的静态守卫（.tsx 无法在 node:test 里 import）：
   * 编辑必须通知事务、保存必须看关闭状态——这两处漏了，B 项就只剩空壳。
   */
  const source = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
  assert.match(source, /arbiter\.noteEdit\(docId\)/, 'editDoc 必须通知关闭事务"被打断"');
  assert.match(
    source,
    /if \(arbiter\.isDocClosing\(docId\)\) \{\s*\n\s*\/\/[^\n]*\n\s*dispatch\(\{ type: 'NOTICE', message: '正在关闭该文档/,
    'saveTab 必须在关闭事务期间明确拒绝保存',
  );
  assert.match(
    source,
    /const outcome = await closeDocumentInTransaction\(/,
    'closeTab 必须走事务编排，而不是自己拼一套',
  );
  const closeTabBody = source.split('async closeTab')[1]?.split('async switchMode')[0] ?? '';
  assert.equal(
    /CLOSE_TAB/.test(closeTabBody),
    false,
    'closeTab 不得用裸 CLOSE_TAB 绕过生命周期事务',
  );

  /* 事务必须**同步**立起：beginClose 必须出现在任何 await 之前。 */
  const ops = readFileSync(join(SHELL, 'doc-operations.ts'), 'utf8');
  const fnStart = ops.indexOf('export async function closeDocumentInTransaction');
  const beginAt = ops.indexOf("beginClose(docId, 'doc'", fnStart);
  assert.ok(fnStart > 0 && beginAt > fnStart, '编排函数必须自己立事务');
  assert.equal(
    /\n\s*await\s/.test(ops.slice(fnStart, beginAt)),
    false,
    '从进入编排函数到立事务之间不许有 await（否则窗口期里还能发起新绑定/编辑）',
  );
  void state;
});
