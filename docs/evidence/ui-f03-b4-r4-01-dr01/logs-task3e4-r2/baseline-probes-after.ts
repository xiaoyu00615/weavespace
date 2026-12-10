/**
 * TASK-3E-4-R2 · F01–F06 **修复前**基线行为探针。
 *
 * 不参与 `npm run test:p0`（只装载 `tests/suites/*.test.ts`），但会被
 * `npm run typecheck` 检查——它驱动的是**生产模块本身**，不是替身。
 *
 * 运行：`node tests/probes/baseline-3e4r2.ts`
 *
 * 判读：
 * - `[RED]`  = 缺陷复现（期望行为不成立）；
 * - `[GREEN]`= 期望行为成立。
 *
 * P1 / P2 修复前是"**接口缺失 + 行为红**"：当时没有任何"提交点观察"的接口，
 * 唯一存在的观察方式是批处理之后的那一次 effect —— 探针复刻的就是它。修复后这两条
 * 改用生产接线 `connectVerifiedProjectsSync`（与 Provider 同一个函数）。
 * P8 同样是接口缺失（旧 `afterRename()` 无法表达发起归属）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ProjectSummary, WorkspaceSnapshot, WorkspaceSnapshotOutcome } from '../../apps/shell/src/client/client-api.ts';
import type { AddMutationReport, ResyncMutationReport } from '../../apps/shell/src/state/add-project.ts';
import { createSyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { connectVerifiedProjectsSync } from '../../apps/shell/src/state/verified-projects-sync.ts';
import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import {
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  type BusinessTicket,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import type { WorkspaceState } from '../../apps/shell/src/state/types.ts';

const here = dirname(fileURLToPath(import.meta.url));

function project(projectId: string, status: 'READY' | 'UNAVAILABLE' = 'READY'): ProjectSummary {
  return { projectId, name: projectId.toUpperCase(), status };
}

function hexKey(seq: number): string {
  return seq.toString(16).padStart(64, '0');
}

interface Deferred {
  resolve(value: WorkspaceSnapshotOutcome): void;
  reject(error: unknown): void;
}

class Probe {
  mode: 'live' | 'demo' = 'live';
  workspaceMode: 'multi' | 'legacy' = 'multi';
  workspaceKey: string | null = hexKey(1);
  projects: ProjectSummary[] = [project('project-a')];
  epoch = 1;
  revision = 0;
  hostRevision = 7;
  readonly gate = createWorkspaceWriteGate();

  snapshotCalls = 0;
  scheduleCount = 0;
  private readonly snapshots: Deferred[] = [];
  private keySeq = 1;

  readonly machine = createVerifiedProjectsMachine({ ownership: () => this.ownership() });

  readonly coordinator = createVerifiedProjectsCoordinator({
    machine: this.machine,
    ownership: () => this.business(),
    snapshot: () => this.snapshot(),
    schedule: () => {
      this.scheduleCount += 1;
    },
  });

  readonly bridge = createWorkspaceVerificationBridge(this.coordinator);

  /**
   * 绑到真实 store 时，归属一律读它 —— 与 Provider 读 `stateRef`（即 `getState()`）同义。
   * 这样"订阅在提交点读到的是新状态"才是被真的演一遍的性质，而不是测试自己补的一拍。
   */
  storeState: (() => WorkspaceState) | null = null;

  private view(): WorkspaceState | null {
    return this.storeState === null ? null : this.storeState();
  }

  ownership() {
    const v = this.view();
    return {
      mode: v ? v.mode : this.mode,
      workspaceMode: v ? v.workspaceMode : this.workspaceMode,
      workspaceKey: v ? v.workspaceKey : this.workspaceKey,
      loadEpoch: this.epoch,
      identityRevision: this.revision,
      identityPending: this.gate.identityPending(),
      projectIds: (v ? v.projects : this.projects).map((item) => item.projectId),
    };
  }

  business() {
    const v = this.view();
    return {
      mode: v ? v.mode : this.mode,
      workspaceMode: v ? v.workspaceMode : this.workspaceMode,
      workspaceKey: v ? v.workspaceKey : this.workspaceKey,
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
    return {
      status: 'APPLIED',
      workspaceMode: 'multi',
      revision: this.hostRevision,
      mutating: false,
      workspaceKey: this.workspaceKey,
      projects: this.projects.map((item) => ({ ...item })),
    };
  }

  async respond(): Promise<void> {
    const next = this.snapshots.shift();
    assert.ok(next, '应当有一次在途快照请求');
    next.resolve(this.snapshotOf());
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  freshKey(): string {
    this.keySeq += 1;
    return hexKey(this.keySeq);
  }

  /** 让宿主字段跟随一次权威状态提交（等价于 Provider 读实时状态）。 */
  adopt(state: WorkspaceState): void {
    this.mode = state.mode;
    this.workspaceMode = state.workspaceMode;
    this.workspaceKey = state.workspaceKey;
    this.projects = state.projects.map((item) => ({ ...item }));
  }

  async markVerified(): Promise<void> {
    const ticket = this.bridge.beginConnect();
    const running = this.bridge.settleConnect(ticket, { workspaceMode: this.workspaceMode });
    await this.respond();
    const report = await running;
    assert.equal(report.status, 'verified', '夹具：核验应当成功');
  }
}

function appliedAdd(): AddMutationReport {
  return {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'applied', project: project('project-c') },
  };
}

function unknownAdd(): AddMutationReport {
  return {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'unknown', message: '结果未知' },
  };
}

function fullResync(): ResyncMutationReport {
  return {
    projectsSynced: true,
    rootsSynced: true,
    identitySynced: true,
    result: { ok: true, projects: [project('project-a')] },
  };
}

/** 列表读到、根层失败 —— 不构成一次完整重读。 */
function partialResync(): ResyncMutationReport {
  return {
    projectsSynced: true,
    rootsSynced: false,
    identitySynced: true,
    result: { ok: true, projects: [project('project-a')] },
  };
}

const results: Array<{ id: string; title: string; red: boolean; detail: string }> = [];

function record(id: string, title: string, red: boolean, detail: string): void {
  results.push({ id, title, red, detail });
}

/* ------------------------------------------------------------------ *
 * P1 / F01：React 批处理折叠掉中间提交 → 成员 A→B→A 的 ABA 观察不到
 * ------------------------------------------------------------------ */
async function p1(): Promise<void> {
  const h = new Probe();
  await h.markVerified();
  const store = createSyncStore(workspaceReducer, {
    ...INITIAL_STATE,
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: h.workspaceKey,
    projects: h.projects.map((item) => ({ ...item })),
  });

  h.storeState = store.getState;
  // 生产接线：每一次真实 reducer 提交都复核归属（不是等渲染之后的 effect）
  const unsubscribe = connectVerifiedProjectsSync(store.subscribe, h.bridge);

  // 两次同步提交，中间**没有渲染**（React 批处理把它们折叠成一次 effect）
  store.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  store.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a')] });

  const kept = h.bridge.verifiedForWrite() !== null;
  unsubscribe();
  record(
    'P1',
    'F01 批处理下的成员 ABA（A→B→A）必须让旧证据失效',
    kept,
    kept ? '证据仍然有效：中间那次提交从未被观察' : '证据已失效',
  );
}

/* ------------------------------------------------------------------ *
 * P2 / F02：loading 时 A→B→A，在途票据不被作废，旧快照随后登记成功
 * ------------------------------------------------------------------ */
async function p2(): Promise<void> {
  const h = new Probe();
  await h.markVerified();
  const store = createSyncStore(workspaceReducer, {
    ...INITIAL_STATE,
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: h.workspaceKey,
    projects: h.projects.map((item) => ({ ...item })),
  });

  const before = h.snapshotCalls;
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, before + 1, '夹具：核验已在途');

  h.storeState = store.getState;
  const unsubscribe = connectVerifiedProjectsSync(store.subscribe, h.bridge);
  store.dispatch({ type: 'SET_PROJECTS', projects: [project('project-b')] });
  store.dispatch({ type: 'SET_PROJECTS', projects: [project('project-a')] });

  await h.respond();
  unsubscribe();
  const report = await running;
  const registered = report.status === 'verified';
  record(
    'P2',
    'F02 loading 期间成员 ABA：旧快照不得登记',
    registered,
    registered ? '旧快照被登记成可信证据（在途票据没有被作废）' : '旧快照未登记',
  );
}

/* ------------------------------------------------------------------ *
 * P3 / F04：dispose → attach 之后，旧生命周期票据重新取得资格
 * ------------------------------------------------------------------ */
async function p3(): Promise<void> {
  const h = new Probe();
  const ticket = h.bridge.beginAdd();
  h.bridge.dispose();
  h.bridge.attach();
  const running = h.bridge.afterAdd(ticket, appliedAdd());
  await new Promise<void>((resolve) => setImmediate(resolve));
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  const report = await running;
  const leaked = requested || report.status === 'verified';
  record(
    'P3',
    'F04 dispose→attach 之后旧业务票据必须永久失效',
    leaked,
    leaked ? `旧票据仍可发起核验（snapshotCalls=${h.snapshotCalls}）` : '旧票据已失效',
  );
}

/* ------------------------------------------------------------------ *
 * P4 / F03 §6.2：旧 Demo 事务的迟到终态改写了当前可信状态
 * ------------------------------------------------------------------ */
async function p4(): Promise<void> {
  const h = new Probe();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const stale = h.bridge.beginModeSwitch(); // 旧事务（Demo 下的租约）→ state=unknown('stale')
  const before = h.bridge.state();
  assert.equal(before.kind === 'unknown' ? before.reason : 'x', 'stale', '夹具：租约阶段已作废');

  // 随后用户用连接把它推进到 Live（新世界已经建立）
  h.mode = 'live';
  h.epoch += 1;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  // 旧 Demo 事务的加载结果现在才回来
  await h.bridge.afterModeSwitch(stale, 'demo', 'switched', {
    committed: true,
    epoch: null,
    loaded: false,
    cancelled: false,
  });

  const state = h.bridge.state();
  const rewritten = state.kind !== 'unknown' || state.reason !== 'stale';
  record(
    'P4',
    'F03 旧 Demo 终态不得改写当前可信状态（必须先判归属）',
    rewritten,
    rewritten ? `状态被旧事务改写（${state.kind}${state.kind === 'unknown' ? `/${state.reason}` : ''}）` : '状态保持',
  );
}

/* ------------------------------------------------------------------ *
 * P5 / F03 §6.1：终态 epoch 在 await 之后重读当前值 → 旧事务取得新代次资格
 * ------------------------------------------------------------------ */
async function p5(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  const stale = h.bridge.beginModeSwitch(); // 合法归属：5 或 6
  // 期间外部又推进了两代（新连接 / 另一次切换）
  h.epoch = 6;
  h.epoch = 7;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  // 旧写法的模式加载结果：await 之后读 current()，把别人的代次当成自己的
  const running = h.bridge.afterModeSwitch(stale, 'live', 'switched', {
    committed: true,
    epoch: h.epoch,
    loaded: true,
    cancelled: false,
  });
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  await running;
  record(
    'P5',
    'F03 终态 epoch 最多推进一代，不得跳到别人的代次',
    requested,
    requested ? '旧事务按"当前代次"取得了核验资格' : '旧事务被判过期',
  );
}

/* ------------------------------------------------------------------ *
 * P6 / F03 §6.3：旧 switch-mode 票据跨代阻塞新工作区核验
 * ------------------------------------------------------------------ */
async function p6(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  h.bridge.beginModeSwitch(); // 旧代次模式事务（永远不结算）
  h.epoch = 7;                 // 外部已推进两代
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  const before = h.snapshotCalls;
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const requested = h.snapshotCalls > before;
  if (requested) await h.respond();
  const report = await running;
  const blocked = !requested;
  record(
    'P6',
    'F03 旧 switch-mode 票据不得阻塞新代次核验',
    blocked,
    blocked
      ? `新代次被旧票据挡成 ${report.status === 'skipped' ? report.why : report.status}`
      : '新代次正常核验',
  );
}

/* ------------------------------------------------------------------ *
 * P7 / F05：部分 resync（列表成功、根层失败）清除了未知污染
 * ------------------------------------------------------------------ */
async function p7(): Promise<void> {
  const h = new Probe();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  assert.equal(h.bridge.tainted(), true, '夹具：本代次已被未知结果污染');

  const resync = h.bridge.beginResync();
  await h.bridge.afterResync(resync, partialResync());
  const cleared = h.bridge.tainted() === false;
  record(
    'P7',
    'F05 部分成功的 resync 不得解除污染',
    cleared,
    cleared ? '列表读到就算完整重读：污染被错误清除' : '污染仍在',
  );
}

/* ------------------------------------------------------------------ *
 * P8 / F06：旧工作区 APPLIED 的迟到重命名作废了当前证据
 * ------------------------------------------------------------------ */
async function p8(): Promise<void> {
  const h = new Probe();
  await h.markVerified();
  const origin = { mode: h.mode, workspaceKey: h.workspaceKey, epoch: h.epoch };
  // 旧工作区：请求发出之后工作区又换了一代（本次结果已不属于当前世界）
  h.epoch += 1;
  h.workspaceKey = h.freshKey();
  await h.markVerified();

  // 旧写法的调用：只凭 APPLIED 就 afterRename()，没有任何归属参数
  const before = h.snapshotCalls;
  const running = (h.bridge as unknown as {
    afterRename(origin?: typeof origin): Promise<{ status: string }>;
  }).afterRename(origin);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const state = h.bridge.state();
  const wiped = state.kind !== 'verified';
  const requested = h.snapshotCalls > before;
  if (requested) await h.respond();
  const result = await running;
  record(
    'P8',
    'F06 旧工作区的 APPLIED 迟到结果不得作废当前证据',
    wiped,
    wiped ? `当前证据被清除（report=${result.status}）` : '当前证据保持',
  );
}

/* ------------------------------------------------------------------ *
 * P9 / F05：取消检查之前就解除了污染
 * ------------------------------------------------------------------ */
async function p9(): Promise<void> {
  const h = new Probe();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  assert.equal(h.bridge.tainted(), true, '夹具：本代次已被未知结果污染');

  const ticket = h.bridge.beginConnect();
  // 一次"完整重读"，但外部取消条件在最终检查时才成立
  await h.coordinator.settleOperation(ticket as BusinessTicket, {
    verify: false,
    rebuild: true,
    cancelled: () => true,
  });
  const cleared = h.bridge.tainted() === false;
  record(
    'P9',
    'F05 被取消的重读不得解除污染',
    cleared,
    cleared ? '取消检查之前就清除了污染' : '污染仍在',
  );
}

/* ------------------------------------------------------------------ *
 * P10 / F10：连接成功后的独立布局排程在真实代码里是否存在
 * ------------------------------------------------------------------ */
function p10(): void {
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');
  const start = source.indexOf('const connectOnce = useCallback');
  const end = source.indexOf('const connectWorkspace = useCallback');
  const body = start >= 0 && end > start ? source.slice(start, end) : '';
  const scheduled = body.includes('autosaveRef.current?.schedule()');
  record(
    'P10',
    'F10 连接成功后必须存在独立的布局保存排程',
    !scheduled,
    scheduled ? '连接路径里有排程' : '连接路径里没有任何 autosave 排程（布局保存只能靠 React effect）',
  );
}

await p1();
await p2();
await p3();
await p4();
await p5();
await p6();
await p7();
await p8();
await p9();
p10();

let reds = 0;
for (const item of results) {
  if (item.red) reds += 1;
  process.stdout.write(`${item.red ? '[RED]  ' : '[GREEN]'} ${item.id} ${item.title}\n         ${item.detail}\n`);
}
process.stdout.write(`\n合计：${results.length} 条探针，${reds} 条 RED（缺陷复现），${results.length - reds} 条 GREEN\n`);
process.exitCode = reds > 0 ? 1 : 0;
