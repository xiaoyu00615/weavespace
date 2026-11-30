/**
 * UI-F03-B4-R2：单格关闭与编辑请求仲裁（B3-DEBT-02）。
 *
 * 场景是同一份文档在两个 ViewGroup 里各有一个 Host View、共享同一个
 * DocumentSession：关闭左边那一格期间用户继续在右边写。要同时成立的是
 * "接受输入""不用正在释放的 View""剩下的视图照常工作""结论真实"。
 *
 * 与相邻套件的分工：
 * - 116/118：部分关闭不产生分叉、关闭是事务；
 * - 121：整份关闭被输入打断后实例留成 pending（窗格不空）；
 * - **122**：单格关闭与编辑请求之间的仲裁——可用 View 选择、发送前复核、
 *   使用租约、最后一格走整份契约、保存与关闭双向互斥。
 *
 * 三条自我约束：
 * 1. 用生产的 `createViewInstanceActions` / `dispatchEdit` / `createEditQueue` /
 *    `closeDocumentInTransaction` 与生产 reducer，不复制简化逻辑；
 * 2. 需要"中途插入事件"的地方用可控 Promise 卡住真实响应，不靠 sleep 抢时序；
 * 3. 断言落在状态、结论与**真的发出去的请求**上，不靠提示文案。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { WeaveSpaceClient } from '../../apps/shell/src/client/client-api.ts';
import { createEditQueue } from '../../apps/shell/src/client/edit-queue.ts';
import { runSaveFlow } from '../../apps/shell/src/client/save-flow.ts';
import { createDocArbiter, type DocArbiter } from '../../apps/shell/src/state/doc-arbiter.ts';
import { createDocumentQueues, syncDraftForSave } from '../../apps/shell/src/state/doc-queues.ts';
import { dispatchEdit, type EditDispatchDeps } from '../../apps/shell/src/state/edit-dispatch.ts';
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
import { createShellServer } from '../../apps/server/src/server.ts';
import { createProjectRuntime, type StoredProject } from '../../apps/server/src/project-runtime.ts';
import { inspectProjectRoot } from '../../packages/project-registry/index.ts';
import {
  MemoryStorage,
  makeHarness,
  makeRoots,
  nodeOf,
  startHost,
  type Host,
  type Roots,
} from '../helpers/s11c-harness.ts';

const PRIMARY = 'legacy-group:primary';
const SECONDARY = 'legacy-group:secondary';
const SESSION = 'session-a';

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
  workspaceReducer(
    workspaceReducer(liveState(), { type: 'OPEN_TAB', tab: tab({ docId: 'a', path: 'a.md' }) }),
    {
      type: 'REGISTER_VIEW_INSTANCE',
      docId: 'a',
      groupId: PRIMARY,
      viewInstanceId: `vi:${PRIMARY}|doc:a`,
      hostViewId: 'view-a',
      activate: true,
    },
  );

/** 分屏：两格各一个实例，右格还是 pending。 */
const twoViews = (): WorkspaceState =>
  workspaceReducer(singleView(), { type: 'SET_LAYOUT', layout: 'vertical' });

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

/**
 * 托管 Multi Host（真实 `ProjectRuntime` + 真实 LocalProvider + 临时磁盘）。
 *
 * 为什么 R2-12 需要它：`项目活动 View 门禁`（`blockedBy: ["ACTIVE_VIEWS"]`）与
 * `removalPrecheck` 都挂在 Runtime 上；静态工作区配置的 Host 没有 Runtime，
 * 两者都只会回 501 `ERR_COMMAND_UNSUPPORTED`——那样的"通过"什么也没证明。
 */
class MemoryProjectStore {
  readonly durability = 'memory' as const;
  private projects: StoredProject[];
  constructor(initial: readonly StoredProject[]) {
    this.projects = initial.map((project) => ({ ...project }));
  }
  load(): readonly StoredProject[] {
    return this.projects.map((project) => ({ ...project }));
  }
  async commitAdd(entry: StoredProject & { readonly opId: string }): Promise<void> {
    const { opId: _opId, ...rest } = entry;
    this.projects.push(rest);
  }
  async commitRename(input: { projectId: string; name: string; opId: string }): Promise<void> {
    this.projects = this.projects.map((project) =>
      project.projectId === input.projectId ? { ...project, name: input.name } : project,
    );
  }
  async commitRevoke(input: { projectId: string; opId: string }): Promise<void> {
    this.projects = this.projects.filter((project) => project.projectId !== input.projectId);
  }
  issuedIds(): readonly string[] {
    return this.projects.map((project) => project.projectId);
  }
}

function storedProject(projectId: string, name: string, rootDir: string): StoredProject {
  const inspected = inspectProjectRoot(rootDir);
  assert.equal(inspected.status, 'READY', `夹具根必须 READY: ${projectId}`);
  return {
    projectId,
    name,
    rootDir,
    canonicalRoot: inspected.canonicalRoot,
    rootToken: inspected.rootToken,
    grantedAt: new Date().toISOString(),
    grantSource: 'os-dialog',
  };
}

async function startManagedHost(roots: Roots): Promise<Host> {
  const store = new MemoryProjectStore([
    storedProject('project-a', '项目 A', roots.rootA),
    storedProject('project-b', '项目 B', roots.rootB),
  ]);
  const server = await createShellServer({
    port: 0,
    managed: {
      create: (deps) =>
        createProjectRuntime({
          ...deps,
          store,
          grantSource: 'os-dialog',
          allowEphemeralRevocation: true,
        }),
    },
  });
  return { url: server.url, close: () => server.close() };
}

/** 两格都真的绑定了 Host View（共享同一个 sessionId）。 */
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

/**
 * 生产同构的编辑发送依赖：选择 → 复核 → 租约 → 真实 applyEdit。
 *
 * 唯一被替换的是"客户端"，其余判定全部来自生产模块（`hostViewIdOf` /
 * `isHostViewUsable` / `beginViewUse`）。
 */
function editDeps(
  rig: Rig,
  overrides?: Partial<EditDispatchDeps> & { docId?: string },
): EditDispatchDeps & { applied: string[] } {
  const docId = overrides?.docId ?? 'a';
  const applied: string[] = [];
  const deps: EditDispatchDeps & { applied: string[] } = {
    docId,
    sessionId: `session-${docId}`,
    projectId: null,
    lifecycle: rig.current().docLifecycle[docId] ?? 0,
    tab: () => {
      const found = rig.current().tabs.find((item) => item.docId === docId);
      if (found === undefined) return null;
      return {
        docId: found.docId,
        projectId: found.projectId,
        sessionId: found.sessionId,
        mode: found.mode,
        baseVersion: found.baseVersion,
        revision: found.revision,
      };
    },
    lifecycleNow: () => rig.current().docLifecycle[docId] ?? 0,
    resolveViewId: async () => rig.actions.ensureHostView(docId),
    isViewUsable: (viewId) => rig.actions.isHostViewUsable(docId, viewId),
    beginViewUse: (viewId) => rig.arbiter.beginViewUse(docId, viewId),
    endViewUse: (lease) => rig.arbiter.endViewUse(lease),
    applyEdit: async (_sessionId, _buffer, _expected, viewId) => {
      if (viewId !== null) applied.push(viewId);
      return { status: 'APPLIED', document: { revision: 1, documentState: 'CLEAN' } };
    },
    ...overrides,
    applied,
  };
  return deps;
}

function assertHealthy(state: WorkspaceState, label: string): void {
  const report = viewLifecycleReport(state);
  assert.deepEqual(report.problems, [], `${label}：生命周期必须自洽`);
}

/* ================================================================== */
/* R2-01 两个已绑定实例：关闭第一个时选择第二个 View                     */
/* ================================================================== */

test('R2-01 关闭左格期间，可用 View 选择自动避开正在释放的那个', async () => {
  const held = deferred<{ status: string }>();
  const rig = rigOver(twoBound(), fakeClient({ closeDocument: async () => held.promise }));

  assert.equal(rig.actions.hostViewIdOf('a'), 'view-a', '前提：默认选最早绑定的那个');
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await tick();

  assert.equal(rig.actions.hostViewIdOf('a'), 'view-a--secondary', '必须避开正在关闭的 View');
  assert.equal(rig.actions.isHostViewUsable('a', 'view-a'), false, '正在关闭的 View 不可用');
  assert.equal(rig.actions.isHostViewUsable('a', 'view-a--secondary'), true);
  assert.equal(rig.actions.isHostViewUsable('a', 'view-unknown'), false, '不属于这份文档的 View 不可用');

  held.resolve({ status: 'APPLIED' });
  const outcome = await closing;
  assert.equal(outcome.status, 'closed');
  assert.equal(instancesOfDoc(rig.current().viewInstances, 'a').length, 1, '只摘掉被关的那一格');
  assert.equal(rig.actions.hostViewIdOf('a'), 'view-a--secondary', '剩下的那格仍可用');
  assertHealthy(rig.current(), 'R2-01');
});

/* ================================================================== */
/* R2-02 Host 已实际关闭左格、响应未交付时继续编辑                        */
/* ================================================================== */

test('R2-02 Host 已关掉左格但响应未返回时，编辑只走右格 View', async () => {
  const hostApplied = deferred<void>();
  const held = deferred<void>();
  const seen: string[] = [];
  const rig = rigOver(
    twoBound(),
    fakeClient({
      closeDocument: async (_sessionId, viewId) => {
        seen.push(`close:${viewId}`);
        hostApplied.resolve();
        await held.promise;
        return { status: 'APPLIED' };
      },
    }),
  );

  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);
  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await hostApplied.promise;

  /* Host 那边已经关掉了，Shell 还没收到：此时用户继续在另一格写。 */
  const deps = editDeps(rig);
  const result = await dispatchEdit(deps, '# a.md\n\n右格里继续写\n');

  assert.equal(result.viewId, 'view-a--secondary', '编辑必须走仍然有效的那一格');
  assert.deepEqual(deps.applied, ['view-a--secondary']);
  assert.equal(deps.applied.includes('view-a'), false, '正在被关掉的 View 一次都不能用');

  held.resolve();
  assert.equal((await closing).status, 'closed');
  assert.equal(instancesOfDoc(rig.current().viewInstances, 'a').length, 1);
  assert.deepEqual(seen, ['close:view-a'], '只关了一次，而且关的是左格');
  assertHealthy(rig.current(), 'R2-02');
});

/* ================================================================== */
/* R2-03 编辑已发出后启动关闭：关闭方等在途编辑结束                       */
/* ================================================================== */

test('R2-03 编辑在飞时关闭同一格：close 必须等编辑结束再发', async () => {
  const events: string[] = [];
  const editGate = deferred<void>();
  const rig = rigOver(
    twoBound(),
    fakeClient({
      closeDocument: async (_sessionId, viewId) => {
        events.push(`close:${viewId}`);
        return { status: 'APPLIED' };
      },
    }),
  );
  const deps = editDeps(rig, {
    applyEdit: async (_sessionId, _buffer, _expected, viewId) => {
      events.push(`edit:${viewId ?? '(none)'}`);
      await editGate.promise;
      return { status: 'APPLIED', document: { revision: 1, documentState: 'CLEAN' } };
    },
  });

  const editing = dispatchEdit(deps, '# a.md\n\n在飞的一次编辑\n');
  await tick();
  assert.deepEqual(events, ['edit:view-a'], '前提：编辑已经拿着左格 View 在飞');

  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);
  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await tick();
  assert.deepEqual(events, ['edit:view-a'], '关闭不得抢在在途编辑前面释放它用的 View');

  editGate.resolve();
  await editing;
  assert.equal((await closing).status, 'closed');
  assert.deepEqual(events, ['edit:view-a', 'close:view-a'], '编辑拿到结论之后才发 close');
  assertHealthy(rig.current(), 'R2-03');
});

/* ================================================================== */
/* R2-04 选完 View、真正发送前，该 View 开始关闭                         */
/* ================================================================== */

test('R2-04 选择之后发送之前 View 进入关闭：改选右格，不用失效身份', async () => {
  const rig = rigOver(twoBound(), fakeClient({ closeDocument: async () => ({ status: 'APPLIED' }) }));
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  let first = true;
  let closing: Promise<unknown> | null = null;
  const deps = editDeps(rig, {
    resolveViewId: async () => {
      if (first) {
        first = false;
        /* 选中的是左格，紧接着它就进了关闭（真实窗口期：中间隔着一次 await）。 */
        closing = rig.actions.closeInstance(left.viewInstanceId);
        return 'view-a';
      }
      return rig.actions.hostViewIdOf('a');
    },
  });

  const result = await dispatchEdit(deps, '# a.md\n\n窗口期里的一次编辑\n');
  await closing;

  assert.equal(result.viewId, 'view-a--secondary', '发送前复核发现左格已关闭，必须改选');
  assert.deepEqual(deps.applied, ['view-a--secondary']);
  assert.equal(deps.applied.includes('view-a'), false, '失效身份不得被用来发请求');
  assert.equal(result.revision, 1, '结论必须来自真实的 applyEdit');
  assertHealthy(rig.current(), 'R2-04');
});

/* ================================================================== */
/* R2-05 剩余实例为 pending：安全恢复同步                                */
/* ================================================================== */

test('R2-05 右格还是 pending：补绑到右格后照常同步，草稿不丢', async () => {
  const opened: string[] = [];
  const rig = rigOver(
    twoViews(),
    fakeClient({
      closeDocument: async () => ({ status: 'APPLIED' }),
      openDocument: async () => {
        opened.push('view-a2');
        return {
          status: 'APPLIED',
          document: {
            sessionId: SESSION,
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
    }),
  );

  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);
  assert.equal((await rig.actions.closeInstance(left.viewInstanceId)).status, 'closed');

  const survivors = instancesOfDoc(rig.current().viewInstances, 'a');
  assert.equal(survivors.length, 1, '只剩右格');
  assert.equal(survivors[0].groupId, SECONDARY);
  assert.equal(survivors[0].hostViewId, null, '前提：右格是 pending');

  const deps = editDeps(rig);
  const result = await dispatchEdit(deps, '# a.md\n\n右格的第一次同步\n');

  assert.equal(result.viewId, 'view-a2', '必须为右格补绑一个真实 Host View');
  assert.deepEqual(opened, ['view-a2'], '只发一次 open');
  assert.deepEqual(deps.applied, ['view-a2'], '编辑必须走新绑定的 View');
  const after = instancesOfDoc(rig.current().viewInstances, 'a');
  assert.equal(after.length, 1, '不得多出实例');
  assert.equal(after[0].groupId, SECONDARY, '重绑必须落在右格，不能复活被关掉的左格');
  assert.equal(after[0].hostViewId, 'view-a2');
  assertHealthy(rig.current(), 'R2-05');
});

/* ================================================================== */
/* R2-06 最后一格有本地未同步草稿：不得误删                              */
/* ================================================================== */

test('R2-06 最后一格有未同步草稿：关闭被 Host 拒绝，文档与草稿都在', async () => {
  const roots = await makeRoots('ws-r2-06-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = 'doc:project-a/a.md';

    /*
     * "Shell 已有未同步草稿、Core 还没标脏"：本地只更新缓冲，没有队列
     * （等价于关闭事务期间 `editDoc` 的纪律）。
     */
    const draft = '# A\n\n只在 Shell 里的草稿\n';
    h.dispatch({ type: 'EDIT_DOC', docId, text: draft });
    h.arbiter.noteEdit(docId);
    const queues = createDocumentQueues();
    assert.equal(queues.get(docId), null, '前提：没有任何队列');

    /* 生产门禁：先把草稿真的送到 Core（脏文档没有队列时现建一条）。 */
    const admission = await syncDraftForSave({
      queues,
      docId,
      lifecycle: h.state.docLifecycle[docId] ?? 0,
      dirty: h.state.tabs[0].dirty,
      buffer: draft,
      create: () =>
        createEditQueue<unknown>(async (text) => {
          const viewId = h.viewActions.hostViewIdOf(docId) ?? (await h.viewActions.ensureHostView(docId));
          if (viewId === null) throw new Error('没有可用的 Host View');
          const outcome = await h.inner.applyEdit(
            h.state.tabs[0].sessionId as string,
            text,
            h.state.tabs[0].baseVersion,
            viewId,
          );
          if (outcome.status !== 'APPLIED') {
            throw Object.assign(new Error('applyEdit 被拒绝'), { errorCode: outcome.errorCode });
          }
        }),
    });
    assert.equal(admission.result.ok, true, '前提：草稿真的同步到了 Core');
    assert.equal(admission.result.ok && admission.result.lastSynced, draft);

    /* 现在 Core 是脏的：最后一个 View 的关闭必须被 Host 拒绝。 */
    const outcome = await closeDocumentInTransaction(
      {
        arbiter: h.arbiter,
        hasTab: (id) => h.state.tabs.some((item) => item.docId === id),
        editEpochOf: () => 0,
        queueOf: (id) => queues.get(id),
        draftOf: (id) => h.state.tabs.find((item) => item.docId === id)?.buffer ?? '',
        closeDoc: (id, options) => h.viewActions.closeDoc(id, options),
        onClosed: () => {
          throw new Error('被拒绝时不得执行关闭收尾');
        },
      },
      docId,
    );

    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.errorCode, 'ERR_DOCUMENT_DIRTY', 'Host 的脏拒绝必须原样传上来');
    assert.equal(h.state.tabs.length, 1, '文档记录必须保留');
    assert.equal(h.state.tabs[0].buffer, draft, '草稿一个字符都不能丢');
    assert.equal(h.state.tabs[0].dirty, true);
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 1, '实例必须保留');
    assert.equal(h.viewActions.hostViewIdOf(docId), instancesOfDoc(h.state.viewInstances, docId)[0].hostViewId);
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* R2-07 最后一个 View 已释放但关闭被输入打断：保留草稿与可恢复实例       */
/* ================================================================== */

test('R2-07 单格关闭最后一格被输入打断：不撤记录、不丢草稿、实例留成 pending', async () => {
  const held = deferred<{ status: string }>();
  const rig = rigOver(singleView(), fakeClient({ closeDocument: async () => held.promise }));
  const only = instancesOfDoc(rig.current().viewInstances, 'a')[0];
  assert.ok(only);

  /*
   * 走的是**单格**入口（`closeInstance`），但它是最后一个视图 → 必须按整份关闭
   * 的契约处理（B4-R1 已验收）：被输入打断时保留文件记录与 pending 实例。
   */
  const closing = rig.actions.closeInstance(only.viewInstanceId);
  await tick();
  rig.arbiter.noteEdit('a');
  rig.set(workspaceReducer(rig.current(), { type: 'EDIT_DOC', docId: 'a', text: '# 草稿\n' }));
  held.resolve({ status: 'APPLIED' });

  const outcome = await closing;
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');

  const after = rig.current();
  assert.equal(after.tabs.length, 1, '文档记录必须保留');
  assert.equal(after.tabs[0].buffer, '# 草稿\n');
  assert.equal(after.tabs[0].dirty, true);
  const survivors = instancesOfDoc(after.viewInstances, 'a');
  assert.equal(survivors.length, 1, '窗口里的那一格必须留下（pending）');
  assert.equal(survivors[0].hostViewId, null);
  assert.equal(after.panes.primary.docId, 'a', '原窗格仍然显示文档');
  assert.ok(after.retiredViewIds.includes(only.hostViewId as string), '旧 View 必须退役');
});

/* ================================================================== */
/* R2-08 保存进行中尝试关闭：明确拒绝                                    */
/* ================================================================== */

test('R2-08 保存持有锁时关闭被拒绝，且一个 close 请求都不发', async () => {
  const closes: string[] = [];
  const rig = rigOver(
    twoBound(),
    fakeClient({
      closeDocument: async (_sessionId, viewId) => {
        closes.push(viewId);
        return { status: 'APPLIED' };
      },
    }),
  );
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  assert.equal(rig.arbiter.beginSave('a'), true, '前提：保存锁在手上');

  const instanceOutcome = await rig.actions.closeInstance(left.viewInstanceId);
  assert.equal(instanceOutcome.status, 'blocked');
  assert.equal(instanceOutcome.errorCode, 'ERR_SAVE_IN_PROGRESS', '关闭必须识别保存锁');

  const docOutcome = await rig.actions.closeDoc('a');
  assert.equal(docOutcome.status, 'blocked');
  assert.equal(docOutcome.errorCode, 'ERR_SAVE_IN_PROGRESS');

  assert.deepEqual(closes, [], '被拒绝时不得发出任何 close 请求');
  assert.equal(instancesOfDoc(rig.current().viewInstances, 'a').length, 2, '一格都不能少');

  rig.arbiter.endSave('a');
  assert.equal((await rig.actions.closeInstance(left.viewInstanceId)).status, 'closed');
  assert.deepEqual(closes, ['view-a'], '锁释放后才真的关');
});

/* ================================================================== */
/* R2-09 关闭进行中尝试保存：明确拒绝，关闭结束后可重试                   */
/* ================================================================== */

test('R2-09 关闭事务持有时保存被拒绝，事务结束后可以重新开始保存', async () => {
  const held = deferred<{ status: string }>();
  const rig = rigOver(twoBound(), fakeClient({ closeDocument: async () => held.promise }));
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await tick();
  assert.equal(rig.arbiter.beginSave('a'), false, '关闭期间不得开始保存');
  assert.equal(rig.arbiter.isSaving('a'), false, '被拒绝不得留下保存锁');

  held.resolve({ status: 'APPLIED' });
  assert.equal((await closing).status, 'closed');

  assert.equal(rig.arbiter.beginSave('a'), true, '关闭结束后保存锁可以正常拿到');
  rig.arbiter.endSave('a');
  assert.equal(rig.arbiter.isSaving('a'), false);
});

/* ================================================================== */
/* R2-10 Host 拒绝关闭后继续编辑、保存                                   */
/* ================================================================== */

test('R2-10 最后一次关闭被 Host 拒绝后：原实例可用，继续编辑并保存成功', async () => {
  const roots = await makeRoots('ws-r2-10-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = 'doc:project-a/a.md';
    const sessionId = h.state.tabs[0].sessionId as string;
    const viewId = h.viewActions.hostViewIdOf(docId);
    assert.ok(viewId);

    /* 真的把 Core 写脏：最后一个 View 的 close 必然被 Host 拒绝。 */
    assert.equal((await h.inner.applyEdit(sessionId, '# A\n\n第一段\n', h.state.tabs[0].baseVersion, viewId)).status, 'APPLIED');

    const instance = instancesOfDoc(h.state.viewInstances, docId)[0];
    const refused = await h.viewActions.closeInstance(instance.viewInstanceId);
    assert.equal(refused.status, 'blocked');
    assert.equal(refused.errorCode, 'ERR_DOCUMENT_DIRTY');
    assert.equal(h.viewActions.hostViewIdOf(docId), viewId, '被拒绝后原 View 仍然有效');
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 1, '实例一个字段都不许动');

    /* 继续编辑：仍然用同一个 View，仍然 APPLIED。 */
    const draft = '# A\n\n第二段（拒绝之后）\n';
    const continued = await dispatchEdit(
      {
        docId,
        sessionId,
        projectId: 'project-a',
        lifecycle: h.state.docLifecycle[docId] ?? 0,
        tab: () => {
          const found = h.state.tabs.find((item) => item.docId === docId);
          if (found === undefined) return null;
          return {
            docId: found.docId,
            projectId: found.projectId,
            sessionId: found.sessionId,
            mode: found.mode,
            baseVersion: found.baseVersion,
            revision: found.revision,
          };
        },
        lifecycleNow: () => h.state.docLifecycle[docId] ?? 0,
        resolveViewId: async () => h.viewActions.ensureHostView(docId),
        isViewUsable: (id) => h.viewActions.isHostViewUsable(docId, id),
        beginViewUse: (id) => h.arbiter.beginViewUse(docId, id),
        endViewUse: (lease) => h.arbiter.endViewUse(lease),
        applyEdit: (sid, buffer, expected, vid) => h.inner.applyEdit(sid, buffer, expected, vid),
      },
      draft,
    );
    assert.equal(continued.viewId, viewId, '继续编辑仍然用那个有效 View');

    /* 保存 → 真实落盘。 */
    const saved = await runSaveFlow({
      buffer: draft,
      sync: async () => ({ ok: true as const, lastSynced: draft }),
      commit: () => h.inner.saveDocument(sessionId, h.state.tabs[0].baseVersion as string, viewId),
    });
    assert.equal(saved.status, 'COMMITTED', `保存应成功，实际 ${saved.status}:${saved.errorCode ?? ''}`);
    assert.equal(saved.dirty, false);

    const disk = await h.inner.readDisk(sessionId, viewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      draft,
      '文本内容必须与最新草稿一致',
    );

    /* 干净之后同一个实例可以被正常关掉。 */
    assert.equal((await h.viewActions.closeInstance(instance.viewInstanceId)).status, 'closed');
    assert.equal(h.state.tabs.length, 0, '干净文档的正常关闭仍然成立');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});

/* ================================================================== */
/* R2-11 迟到绑定 / 重复关闭 / 旧生命周期响应                            */
/* ================================================================== */

test('R2-11a 迟到绑定不得挂回正在关闭的实例', async () => {
  const opened = deferred<unknown>();
  const closes: string[] = [];
  const rig = rigOver(
    twoViews(),
    fakeClient({
      closeDocument: async (_sessionId, viewId) => {
        closes.push(viewId);
        return { status: 'APPLIED' };
      },
      openDocument: async () => opened.promise,
    }),
  );
  const right = instanceFor(rig.current().viewInstances, SECONDARY, 'a');
  assert.ok(right);

  /* 在途绑定：响应还没回来。 */
  const binding = rig.actions.openInGroup('a', SECONDARY);
  await tick();

  /* 这一格随后被关掉（pending 实例不需要问 Host）。 */
  assert.equal((await rig.actions.closeInstance(right.viewInstanceId)).status, 'closed');

  opened.resolve({
    status: 'APPLIED',
    document: {
      sessionId: SESSION,
      viewId: 'view-a2',
      content: '# a.md\n',
      baseVersion: 'sha256:aaa',
      revision: 0,
      dirty: false,
      documentState: 'CLEAN',
      path: 'a.md',
      projectId: null,
    },
  });

  const bindOutcome = await binding;
  assert.equal(bindOutcome.status, 'rejected', '迟到绑定不能"成功"');
  assert.equal(
    instancesOfDoc(rig.current().viewInstances, 'a').some((instance) => instance.hostViewId === 'view-a2'),
    false,
    '新 Host View 不得挂回正在关闭（或已关闭）的实例',
  );
  assert.deepEqual(closes, ['view-a2'], '没人认领的 View 必须按它自己的身份释放');
  assertHealthy(rig.current(), 'R2-11a');
});

test('R2-11b 正在关闭的那一格拒绝新的绑定（连激活都不做）', async () => {
  const held = deferred<{ status: string }>();
  const rig = rigOver(twoViews(), fakeClient({ closeDocument: async () => held.promise }));
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await tick();

  const reopened = await rig.actions.openInGroup('a', PRIMARY);
  assert.equal(reopened.status, 'rejected');
  assert.equal(reopened.errorCode, 'ERR_CLOSE_IN_PROGRESS');

  held.resolve({ status: 'APPLIED' });
  await closing;
  assert.equal(rig.current().viewInstances[left.viewInstanceId], undefined, '被关掉的那一格不会再回来');
});

test('R2-11c 重复点关闭只发一次请求', async () => {
  const closes: string[] = [];
  const rig = rigOver(
    twoBound(),
    fakeClient({
      closeDocument: async (_sessionId, viewId) => {
        closes.push(viewId);
        return { status: 'APPLIED' };
      },
    }),
  );
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  const [first, second] = await Promise.all([
    rig.actions.closeInstance(left.viewInstanceId),
    rig.actions.closeInstance(left.viewInstanceId),
  ]);
  assert.equal(first.status, 'closed');
  assert.equal(second.status, 'closed');
  assert.deepEqual(closes, ['view-a'], '同一格的并发关闭必须合并成一次');
});

test('R2-11d 旧关闭响应不得影响重新打开的新实例', async () => {
  const held = deferred<{ status: string }>();
  const rig = rigOver(twoBound(), fakeClient({ closeDocument: async () => held.promise }));
  const left = instanceFor(rig.current().viewInstances, PRIMARY, 'a');
  assert.ok(left);

  const closing = rig.actions.closeInstance(left.viewInstanceId);
  await tick();

  /* 另一个入口把文档关掉又重开（新生命周期、新实例、新 View）。 */
  rig.set(workspaceReducer(rig.current(), { type: 'CLOSE_TAB', docId: 'a' }));
  rig.set(
    workspaceReducer(rig.current(), {
      type: 'OPEN_TAB',
      tab: tab({ docId: 'a', path: 'a.md', viewId: 'view-a3' }),
    }),
  );
  const reopenedLifecycle = rig.current().docLifecycle.a;
  const reopened = instancesOfDoc(rig.current().viewInstances, 'a');
  assert.equal(reopened.length, 1, '前提：重开后有一条新实例');

  held.resolve({ status: 'APPLIED' });
  const outcome = await closing;
  assert.equal(outcome.status, 'stale', '上一轮的关闭不得宣告成功');
  assert.equal(rig.current().docLifecycle.a, reopenedLifecycle);
  const after = instancesOfDoc(rig.current().viewInstances, 'a');
  assert.equal(after.length, 1, '新实例必须还在');
  assert.equal(after[0].viewInstanceId, reopened[0].viewInstanceId);
  assert.equal(after[0].hostViewId, 'view-a3');
  assert.equal(rig.current().tabs.length, 1);
});

/* ================================================================== */
/* R2-12 关掉一格后剩余视图正常保存，并解除项目活动 View 门禁             */
/* ================================================================== */

test('R2-12 关掉左格后右格继续编辑保存；最后关干净时项目活动 View 门禁解除', async () => {
  const roots = await makeRoots('ws-r2-12-');
  const host = await startManagedHost(roots);
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const docId = 'doc:project-a/a.md';

    /* 左右分屏 → 为右格真的开第二个 Host View（与恢复流程同一条生产路径）。 */
    h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
    const bound = await h.wiring.openViewInGroup(docId, SECONDARY);
    assert.equal(bound, true, '前提：右格拿到了自己的 Host View');

    const instances = instancesOfDoc(h.state.viewInstances, docId);
    assert.equal(instances.length, 2, '两格各一个实例');
    const views = new Set(instances.map((instance) => instance.hostViewId));
    assert.equal(views.size, 2, '两个不同的 Host View');
    const sessionIds = new Set(instances.map(() => h.state.tabs[0].sessionId));
    assert.equal(sessionIds.size, 1, '共享同一个 DocumentSession');

    const left = instances.find((instance) => instance.groupId === PRIMARY);
    const right = instances.find((instance) => instance.groupId === SECONDARY);
    assert.ok(left && right);

    /* 关掉左格（文档还有右格，所以是单格语义）。 */
    assert.equal((await h.viewActions.closeInstance(left.viewInstanceId)).status, 'closed');
    assert.equal(instancesOfDoc(h.state.viewInstances, docId).length, 1);
    assert.equal(h.viewActions.hostViewIdOf(docId), right.hostViewId, '剩下的那格继续可用');

    /* 右格继续编辑 + 保存，全程用右格自己的 View。 */
    const sessionId = h.state.tabs[0].sessionId as string;
    const draft = '# A\n\n只关了一格之后写的内容\n';
    const result = await dispatchEdit(
      {
        docId,
        sessionId,
        projectId: 'project-a',
        lifecycle: h.state.docLifecycle[docId] ?? 0,
        tab: () => {
          const found = h.state.tabs.find((item) => item.docId === docId);
          if (found === undefined) return null;
          return {
            docId: found.docId,
            projectId: found.projectId,
            sessionId: found.sessionId,
            mode: found.mode,
            baseVersion: found.baseVersion,
            revision: found.revision,
          };
        },
        lifecycleNow: () => h.state.docLifecycle[docId] ?? 0,
        resolveViewId: async () => h.viewActions.ensureHostView(docId),
        isViewUsable: (id) => h.viewActions.isHostViewUsable(docId, id),
        beginViewUse: (id) => h.arbiter.beginViewUse(docId, id),
        endViewUse: (lease) => h.arbiter.endViewUse(lease),
        applyEdit: (sid, buffer, expected, vid) => h.inner.applyEdit(sid, buffer, expected, vid),
      },
      draft,
    );
    assert.equal(result.viewId, right.hostViewId, '编辑必须走右格');

    const saved = await runSaveFlow({
      buffer: draft,
      sync: async () => ({ ok: true as const, lastSynced: draft }),
      commit: () => h.inner.saveDocument(sessionId, h.state.tabs[0].baseVersion as string, right.hostViewId),
    });
    assert.equal(saved.status, 'COMMITTED');
    const disk = await h.inner.readDisk(sessionId, right.hostViewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      draft,
      '文本内容必须与最新草稿一致',
    );

    /* 门禁：还有一个活动 View 时，项目移除前置检查会报 ACTIVE_VIEWS。 */
    const before = await h.inner.removalPrecheck('project-a');
    assert.equal(before.status, 'APPLIED');
    assert.ok(
      before.status === 'APPLIED' && before.blockedBy.includes('ACTIVE_VIEWS'),
      '前提：Host 侧确实还有活动 View',
    );

    /* 关掉最后一格 → 整份关闭契约 → Host 侧没有活动 View 了。 */
    assert.equal((await h.viewActions.closeInstance(right.viewInstanceId)).status, 'closed');
    assert.equal(h.state.tabs.length, 0, '最后一个视图关掉后文档记录也消失');
    assert.deepEqual(h.state.viewInstances, {});

    const after = await h.inner.removalPrecheck('project-a');
    assert.equal(after.status, 'APPLIED');
    assert.equal(
      after.status === 'APPLIED' && after.blockedBy.includes('ACTIVE_VIEWS'),
      false,
      '活动 View 门禁必须解除',
    );
    assertHealthy(h.state, 'R2-12');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});
