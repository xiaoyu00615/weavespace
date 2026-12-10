/**
 * TASK-3E-4-R2 / F01 / F02 · 权威状态的**同步提交订阅**与归属失效（Suite 137）
 *
 * 这个套件只证明一件事：**"状态提交"能不能被可靠地观察到**。
 *
 * 驱动的是生产代码本身：
 * - 真实 `createSyncStore` + 真实 `workspaceReducer`（不是手写状态容器）；
 * - 真实生产接线 `connectVerifiedProjectsSync`（`DocumentActionsProvider` 调的就是它）；
 * - 真实状态机 `createVerifiedProjectsMachine` 与真实编排
 *   `createVerifiedProjectsCoordinator` / `createWorkspaceVerificationBridge`。
 *
 * 唯一的替身是"Host 那一边"的 `workspaceSnapshot()` 延迟对象——那是端口，不是接线。
 *
 * 刻意**不**做的事：每改一次状态就手工调一次 `reconcile()`。那样证明的是测试自己会
 * 补拍，而不是生产接线能不能观察到提交。本套件里所有归属失效都由订阅触发。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  ProjectSummary,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../../apps/shell/src/client/client-api.ts';
import { createSyncStore, ReentrantDispatchError } from '../../apps/shell/src/state/sync-store.ts';
import type { SyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import type { VerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import {
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import type {
  VerifiedProjectsCoordinator,
  WorkspaceVerificationBridge,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import { connectVerifiedProjectsSync } from '../../apps/shell/src/state/verified-projects-sync.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import type { WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

function project(projectId: string, status: 'READY' | 'UNAVAILABLE' = 'READY'): ProjectSummary {
  return { projectId, name: projectId.toUpperCase(), status };
}

/** 64 位小写十六进制（状态机对新证据的唯一合法形状）。 */
function hexKey(seq: number): string {
  return seq.toString(16).padStart(64, '0');
}

interface Deferred {
  resolve(value: WorkspaceSnapshotOutcome): void;
  reject(error: unknown): void;
}

function liveState(over: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    ...INITIAL_STATE,
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: hexKey(1),
    projects: [project('project-a')],
    ...over,
  };
}

/**
 * 一个"和 Provider 同构"的最小世界：真实 store + 真实状态机 + 真实编排 + 真实接线。
 *
 * 归属读的是 `store.getState()`（与 Provider 读 `stateRef` 同义），因此"订阅在提交点
 * 读到新状态"是真的被演一遍，而不是测试自己补的一拍。
 */
class Setup {
  readonly gate = createWorkspaceWriteGate();
  epoch = 1;
  revision = 0;
  hostRevision = 7;
  snapshotCalls = 0;
  scheduleCount = 0;
  private readonly snapshots: Deferred[] = [];
  private readonly store: SyncStore;
  private readonly machine: VerifiedProjectsMachine;
  readonly coordinator: VerifiedProjectsCoordinator;
  readonly bridge: WorkspaceVerificationBridge;
  private unsubscribe: () => void = () => {};

  constructor(over: Partial<WorkspaceState> = {}, wire = true) {
    this.store = createSyncStore(workspaceReducer, liveState(over));
    this.machine = createVerifiedProjectsMachine({ ownership: () => this.ownership() });
    this.coordinator = createVerifiedProjectsCoordinator({
      machine: this.machine,
      ownership: () => this.business(),
      snapshot: () => this.snapshot(),
      schedule: () => {
        this.scheduleCount += 1;
      },
    });
    this.bridge = createWorkspaceVerificationBridge(this.coordinator);
    if (wire) this.unsubscribe = connectVerifiedProjectsSync(this.store.subscribe, this.bridge);
  }

  get state(): WorkspaceState {
    return this.store.getState();
  }

  dispatch(action: Parameters<SyncStore['dispatch']>[0]): void {
    this.store.dispatch(action);
  }

  /** 与 Provider 同构：状态机看到完整归属（含代次 / 修订号 / 身份窗口 / 成员集合）。 */
  ownership() {
    const current = this.store.getState();
    return {
      mode: current.mode,
      workspaceMode: current.workspaceMode,
      workspaceKey: current.workspaceKey,
      loadEpoch: this.epoch,
      identityRevision: this.revision,
      identityPending: this.gate.identityPending(),
      projectIds: current.projects.map((item) => item.projectId),
    };
  }

  business() {
    const current = this.store.getState();
    return {
      mode: current.mode,
      workspaceMode: current.workspaceMode,
      workspaceKey: current.workspaceKey,
      epoch: this.epoch,
      identityPending: this.gate.identityPending(),
    };
  }

  snapshot(): Promise<WorkspaceSnapshotOutcome> {
    this.snapshotCalls += 1;
    return new Promise<WorkspaceSnapshotOutcome>((resolve, reject) => {
      this.snapshots.push({ resolve, reject });
    });
  }

  snapshotOf(): WorkspaceSnapshot {
    const current = this.store.getState();
    return {
      status: 'APPLIED',
      workspaceMode: 'multi',
      revision: this.hostRevision,
      mutating: false,
      workspaceKey: current.workspaceKey,
      projects: current.projects.map((item) => ({ ...item })),
    };
  }

  hasPendingSnapshot(): boolean {
    return this.snapshots.length > 0;
  }

  async respond(): Promise<void> {
    const next = this.snapshots.shift();
    assert.ok(next, '应当有一次在途快照请求');
    next.resolve(this.snapshotOf());
    await tick();
  }

  /** 结算**最新**那次请求（并发用例要指定"先回来的是谁"）。 */
  async respondLast(): Promise<void> {
    const next = this.snapshots.pop();
    assert.ok(next, '应当有一次在途快照请求');
    next.resolve(this.snapshotOf());
    await tick();
  }

  /** 让**最早**那次请求失败。 */
  async failOldest(error: unknown): Promise<void> {
    const next = this.snapshots.shift();
    assert.ok(next, '应当有一次在途快照请求');
    next.reject(error);
    await tick();
  }

  verifiedForWrite() {
    return this.bridge.verifiedForWrite();
  }

  stateOf() {
    return this.bridge.state();
  }

  /** 一次成功的核验（走真实连接链），作为后续用例的起点。 */
  async markVerified(): Promise<void> {
    const ticket = this.bridge.beginConnect();
    const running = this.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
    await this.respond();
    const report = await running;
    assert.equal(report.status, 'verified', '夹具：核验应当成功');
  }

  /** 取消生产接线（模拟 Provider 卸载 / effect cleanup）。 */
  disconnect(): void {
    this.unsubscribe();
  }
}

/** 让出一次宏任务：把已经排好的 promise 链跑完（不是"等一段时间"）。 */
async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/* ================================================================== *
 * S. SyncStore 的订阅纪律（通用能力本身）
 * ================================================================== */

test('DR137-S1 每次真实提交同步通知：dispatch 返回前已通知，且读到的是新状态', () => {
  const store = createSyncStore(workspaceReducer, liveState());
  const seen: Array<{ previous: WorkspaceState; current: WorkspaceState; action: string }> = [];

  store.subscribe((previous, current, action) => {
    seen.push({ previous, current, action: action.type });
    // 通知时 getState() 必须**已经**是本次提交后的状态
    assert.equal(current, store.getState(), '通知里的 current 就是权威状态');
  });

  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  assert.equal(seen.length, 1, 'dispatch 返回前必须已经通知');
  assert.equal(seen[0].action, 'SET_WORKSPACE_KEY');
  assert.equal(seen[0].previous.workspaceKey, hexKey(1));
  assert.equal(seen[0].current.workspaceKey, hexKey(2));
  assert.equal(store.getState().workspaceKey, hexKey(2), '提交先于通知');
});

test('DR137-S2 取消订阅后不再收到；取消函数幂等', () => {
  const store = createSyncStore(workspaceReducer, liveState());
  let count = 0;
  const unsubscribe = store.subscribe(() => {
    count += 1;
  });
  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  assert.equal(count, 1);
  unsubscribe();
  unsubscribe(); // 幂等：重复取消不得抛异常
  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(3) });
  assert.equal(count, 1, '取消之后不再回调');
  assert.equal(store.getState().workspaceKey, hexKey(3), '提交照常发生');
});

test('DR137-S3 观察者异常不打断提交，也不影响其他观察者', () => {
  const errors: unknown[] = [];
  const store = createSyncStore(workspaceReducer, liveState(), {
    onListenerError: (error) => errors.push(error),
  });
  let second = 0;
  store.subscribe(() => {
    throw new Error('观察者炸了');
  });
  store.subscribe(() => {
    second += 1;
  });

  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  assert.equal(store.getState().workspaceKey, hexKey(2), '提交必须已经落地');
  assert.equal(store.applied(), 1);
  assert.equal(second, 1, '后面的观察者照常收到');
  assert.equal(errors.length, 1, '异常交给 onListenerError，不重新抛给调用方');
});

test('DR137-S4 通知期间取消订阅：尚未被调用的观察者不再执行', () => {
  const store = createSyncStore(workspaceReducer, liveState());
  const calls: string[] = [];
  let unsubscribeB: () => void = () => {};
  store.subscribe(() => {
    calls.push('A');
    unsubscribeB(); // 在通知过程中退订 B
  });
  unsubscribeB = store.subscribe(() => {
    calls.push('B');
  });

  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  assert.deepEqual(calls, ['A'], '已退订的观察者不会"再被叫一次"');
});

test('DR137-S5 观察者不得在通知期间重新提交：重入被拒绝、外层提交完整（R3-04 契约反转）', () => {
  /*
   * 旧契约（R2）：允许重入，通知按深度优先立即进行，旧断言是
   * `['A1','A:2','B:2','B:1']`——B 先看到更晚的提交、再看到本次提交。
   * 新契约（R3-04）明确禁止：观察者拿到的是 `(previous, current)` 参数，但 `getState()`
   * 已经是更深那次提交之后的状态，两者会分叉。因此重入在 reducer 执行**之前**被拒绝。
   */
  const errors: unknown[] = [];
  const store = createSyncStore(workspaceReducer, liveState(), {
    onListenerError: (error) => errors.push(error),
  });
  const order: string[] = [];
  let thrown: unknown = null;
  store.subscribe((_previous, current) => {
    order.push(`A:${current.workspaceKey === hexKey(3) ? 2 : 1}`);
    if (current.workspaceKey !== hexKey(2)) return;
    try {
      store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(3) });
    } catch (error) {
      thrown = error;
    }
  });
  store.subscribe((_previous, current) => {
    order.push(`B:${current.workspaceKey === hexKey(3) ? 2 : 1}`);
  });

  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });

  assert.ok(thrown instanceof ReentrantDispatchError, '重入必须被拒绝');
  assert.deepEqual(order, ['A:1', 'B:1'], '外层提交的每一次通知都按原顺序跑完');
  assert.equal(store.applied(), 1, '重入 action 没有执行 reducer');
  assert.equal(store.getState().workspaceKey, hexKey(2), '重入 action 一个字段都没写进权威');
  assert.equal(errors.length, 0, '观察者自己接住了异常：不影响通知流程');
});

test('DR137-S7 未捕获的重入拒绝不影响其他观察者与外层提交', () => {
  const errors: unknown[] = [];
  const store = createSyncStore(workspaceReducer, liveState(), {
    onListenerError: (error) => errors.push(error),
  });
  let second = 0;
  store.subscribe(() => {
    // 不接住：由通知循环捕获并交给 onListenerError
    store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(3) });
  });
  store.subscribe(() => {
    second += 1;
  });

  store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  assert.equal(store.getState().workspaceKey, hexKey(2), '外层提交保持完整');
  assert.equal(store.applied(), 1);
  assert.equal(second, 1, '后面的观察者照常收到外层提交');
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof ReentrantDispatchError);
});

test('DR137-S8 错误报告钩子自己抛异常也不中断已提交状态的通知流程', () => {
  const store = createSyncStore(workspaceReducer, liveState(), {
    onListenerError: () => {
      throw new Error('钩子也炸了');
    },
  });
  let second = 0;
  store.subscribe(() => {
    throw new Error('观察者炸了');
  });
  store.subscribe(() => {
    second += 1;
  });

  assert.doesNotThrow(() => store.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) }));
  assert.equal(store.getState().workspaceKey, hexKey(2), '提交必须已经落地');
  assert.equal(store.applied(), 1);
  assert.equal(second, 1, '钩子异常不能吞掉后面的观察者');
});

test('DR137-S9 重入被拒绝后权威状态与"React 应用"两侧一致（绝不只写一侧）', () => {
  const store = createSyncStore(workspaceReducer, liveState());
  const applied: string[] = [];
  /** 与 `WorkspaceProvider` 同构：先提交权威，再交给 React。 */
  const dispatch = (action: WorkspaceAction): void => {
    store.dispatch(action);
    applied.push(action.type);
  };

  store.subscribe(() => {
    dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(3) });
  });

  dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  assert.deepEqual(applied, ['SET_PROJECTS'], '重入的那次既没进权威、也没进 React');
  assert.equal(store.getState().workspaceKey, hexKey(1), '权威仍是外层提交后的值');
  assert.equal(store.applied(), 1);
});

test('DR137-S6 订阅不改变 reducer 行为：同一串 action 得到同一份状态', () => {
  const actions: WorkspaceAction[] = [
    { type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(4) },
    { type: 'SET_PROJECTS', projects: [project('project-a'), project('project-b')] },
    { type: 'SET_ACTIVE_PROJECT', projectId: 'project-b' },
    { type: 'SET_PROJECTS', projects: [project('project-b', 'UNAVAILABLE')] },
  ];

  const watched = createSyncStore(workspaceReducer, liveState());
  watched.subscribe(() => {});
  const plain = createSyncStore(workspaceReducer, liveState());
  for (const action of actions) {
    watched.dispatch(action);
    plain.dispatch(action);
  }
  assert.deepEqual(watched.getState(), plain.getState());
  assert.equal(watched.applied(), plain.applied());
});

/* ================================================================== *
 * T. 生产接线的归属失效（F01 / F02）
 * ================================================================== */

test('DR137-T1 verified 之后成员 A→B→A（中间无渲染、无写入）必须让证据失效', async () => {
  const s = new Setup();
  await s.markVerified();
  assert.equal(s.stateOf().kind, 'verified');

  // 两次连续提交：React 一次渲染都不会发生（批处理），中间那一拍只有提交点能看到
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a')] });

  assert.equal(s.verifiedForWrite(), null, 'ABA 之后旧证据不得复活');
  const state = s.stateOf();
  assert.equal(state.kind, 'unknown');
  assert.equal(state.kind === 'unknown' ? state.reason : '', 'membership-mismatch');
});

test('DR137-T2 verified 之后 K1→K2→K1 必须让证据失效', async () => {
  const s = new Setup();
  await s.markVerified();
  s.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  s.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(1) });

  assert.equal(s.verifiedForWrite(), null, '摘要回到原值不代表世界没换过');
  const state = s.stateOf();
  assert.equal(state.kind === 'unknown' ? state.reason : '', 'workspace-changed');
});

test('DR137-T3 loading 期间成员 A→B→A：旧快照成功返回也不得登记', async () => {
  const s = new Setup();
  await s.markVerified();
  const before = s.snapshotCalls;

  const ticket = s.bridge.beginConnect();
  const running = s.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(s.snapshotCalls, before + 1, '夹具：核验已在途');

  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a')] });

  await s.respond();
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'replaced', '在途票据必须一起作废');
  assert.equal(s.verifiedForWrite(), null);
  assert.equal(s.stateOf().kind, 'unknown', '旧快照一个字段都不许登记');
});

test('DR137-T4 loading 期间 K1→K2→K1：旧快照成功返回也不得登记', async () => {
  const s = new Setup();
  await s.markVerified();
  const ticket = s.bridge.beginConnect();
  const running = s.bridge.settleConnect(ticket, { workspaceMode: 'multi' });

  s.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  s.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(1) });

  await s.respond();
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'replaced');
  assert.equal(s.verifiedForWrite(), null);
});

test('DR137-T5 loading 期间身份 pending true→false：在途票据必须作废', async () => {
  const s = new Setup();
  await s.markVerified();
  const ticket = s.bridge.beginConnect();
  const running = s.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(s.hasPendingSnapshot(), true);

  // 移除项目会让身份窗口合上（Provider 在 `holdIdentity()` 之后立刻 reconcileIdentity）
  s.gate.holdIdentity();
  s.bridge.reconcileIdentity();
  s.gate.releaseIdentity(); // ABA：pending 又回到 false

  await s.respond();
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'replaced', '身份曾经不可信，旧票据不能存活');
  assert.equal(s.verifiedForWrite(), null);
  const state = s.stateOf();
  assert.equal(state.kind === 'unknown' ? state.reason : '', 'identity-pending');
});

test('DR137-T6 旧快照失败不得覆盖后来的新证据', async () => {
  const s = new Setup();
  const first = s.bridge.beginConnect();
  const firstRun = s.bridge.settleConnect(first, { workspaceMode: 'multi' });
  assert.equal(s.hasPendingSnapshot(), true, '第一个请求在途');

  // 在旧请求还挂着的时候，世界变了并且建立了新证据
  s.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });
  const second = s.bridge.beginConnect();
  const secondRun = s.bridge.settleConnect(second, { workspaceMode: 'multi' });
  await s.respondLast(); // 新请求先回来
  assert.equal((await secondRun).status, 'verified');
  const evidence = s.verifiedForWrite();
  assert.ok(evidence, '新证据已经建立');

  // 旧请求现在才失败
  await s.failOldest(new Error('late failure'));
  const report = await firstRun;
  assert.equal(report.status === 'skipped' ? report.why : '', 'replaced');
  assert.equal(s.verifiedForWrite()?.workspaceKey, evidence.workspaceKey, '旧结果不得覆盖新证据');
});

test('DR137-T7 排序 / 显示名 / 可用性 / 当前项目变化不误伤证据', async () => {
  const s = new Setup({ projects: [project('project-a'), project('project-b')] });
  await s.markVerified();

  // 顺序变化
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b'), project('project-a')] });
  assert.equal(s.stateOf().kind, 'verified', '排序不是成员变更');

  // 显示名 + 可用性
  s.dispatch({
    type: 'SET_PROJECTS',
    projects: [
      { projectId: 'project-b', name: '改过的名字', status: 'UNAVAILABLE' },
      { projectId: 'project-a', name: '另一个名字', status: 'READY' },
    ],
  });
  assert.equal(s.stateOf().kind, 'verified', '显示名 / READY↔UNAVAILABLE 都不作废证据');

  // 当前项目 / 折叠状态 / 标签焦点
  s.dispatch({ type: 'SET_ACTIVE_PROJECT', projectId: 'project-b' });
  s.dispatch({ type: 'TOGGLE_PROJECT_NODE', projectId: 'project-a', path: '' });
  s.dispatch({ type: 'NOTICE', message: '随手一条提示' });
  assert.equal(s.stateOf().kind, 'verified');
  assert.ok(s.verifiedForWrite(), '证据仍然可用');
});

test('DR137-T8 取消订阅之后不再执行旧回调', async () => {
  const s = new Setup();
  await s.markVerified();
  s.disconnect();
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  // 接线已经解除：状态机没有被通知，证据仍在（但仍会被正式出口的惰性复核兜住——
  // 所以这里只断言"订阅确实停了"，不断言证据仍可信）
  assert.equal(s.stateOf().kind, 'verified', '没有第二个入口在背后偷偷作废');
  s.coordinator.verifiedForWrite();
  assert.equal(s.verifiedForWrite(), null, '正式出口照样能发现不一致');
});

test('DR137-T9 非法 / 重复成员输入保守作废', async () => {
  const s = new Setup();
  await s.markVerified();
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a'), project('project-a')] });
  assert.equal(s.verifiedForWrite(), null, '重复成员一律判不等（不做去重修补）');
  const state = s.stateOf();
  assert.equal(state.kind === 'unknown' ? state.reason : '', 'membership-mismatch');
});

test('DR137-T10 未接线（模拟退回 React effect）时 ABA 观察不到', async () => {
  const s = new Setup({}, false);
  await s.markVerified();
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  s.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a')] });
  // 没有提交点观察：只有"下一次写入"才会发现——而首尾相同，什么也发现不了
  assert.equal(s.stateOf().kind, 'verified', '这正是 F01 的缺陷形态（M22 的判别点）');
});
