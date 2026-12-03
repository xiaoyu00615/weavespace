/**
 * TASK-3E-4-R3 · R3-01–R3-04 **修复前**基线行为探针。
 *
 * 不参与 `npm run test:p0`（只装载 `tests/suites/*.test.ts`），但会被
 * `npm run typecheck` 检查——它驱动的是**生产模块本身**，不是替身。
 *
 * 运行：`node tests/probes/baseline-3e4r3.ts`
 *
 * 判读：
 * - `[RED]`  = 缺陷复现（期望行为不成立）；
 * - `[GREEN]`= 期望行为成立。
 *
 * 如实交代：P6 / P7 修复前是"**接口缺失 + 行为红**"——`scheduleAfterConnect` 根本没有
 * 生命周期资格参数，`SyncStore` 也没有任何重入拒绝机制；探针复刻的是旧实现能表达出来的
 * 那个行为。其余五条在旧接口下就是纯粹的行为红。
 */
import assert from 'node:assert/strict';

import type { ProjectSummary, WorkspaceSnapshot, WorkspaceSnapshotOutcome } from '../../apps/shell/src/client/client-api.ts';
import type { AddMutationReport } from '../../apps/shell/src/state/add-project.ts';
import { createSyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { scheduleAfterConnect } from '../../apps/shell/src/state/verified-projects-sync.ts';
import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import {
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  type ModeSwitchLoad,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import type { WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';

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
  releaseCount = 0;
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

  ownership() {
    return {
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.workspaceKey,
      loadEpoch: this.epoch,
      identityRevision: this.revision,
      identityPending: this.gate.identityPending(),
      projectIds: this.projects.map((item) => item.projectId),
    };
  }

  business() {
    return {
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.workspaceKey,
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

  async markVerified(): Promise<void> {
    const ticket = this.bridge.beginConnect();
    const running = this.bridge.settleConnect(ticket, { workspaceMode: this.workspaceMode });
    await this.respond();
    const report = await running;
    assert.equal(report.status, 'verified', '夹具：核验应当成功');
  }

  /** Provider 在 `connectOnce` 里对 `scheduleAfterConnect` 的真实调用形状。 */
  scheduleConnect(stillCurrent: () => boolean): void {
    scheduleAfterConnect({
      loaded: { workspaceKey: this.workspaceKey },
      stillCurrent,
      releaseIdentity: () => {
        this.releaseCount += 1;
      },
      schedule: () => {
        this.scheduleCount += 1;
      },
    });
  }
}

function unknownAdd(): AddMutationReport {
  return {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'unknown', message: '结果未知' },
  };
}

const idleLoad = (over: Partial<ModeSwitchLoad> = {}): ModeSwitchLoad => ({
  committed: true,
  epoch: null,
  loaded: false,
  cancelled: false,
  ...over,
});

const results: Array<{ id: string; title: string; red: boolean; detail: string }> = [];

function record(id: string, title: string, red: boolean, detail: string): void {
  results.push({ id, title, red, detail });
}

const green = (id: string, title: string, detail: string): void => record(id, title, false, detail);
const red = (id: string, title: string, detail: string): void => record(id, title, true, detail);

/* ------------------------------------------------------------------ *
 * P1 / R3-01：旧模式票据 E 与**新连接** E+1 混为一谈
 * ------------------------------------------------------------------ */
async function p1(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  const stale = h.bridge.beginModeSwitch(); // 旧模式事务（epoch 5，永远不结算）
  h.epoch = 6; // 外部：一条**新连接**推进了一代
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  const pending = h.bridge.pendingOperations();
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const requested = h.snapshotCalls > 0;
  const report = requested ? null : await run;
  if (requested) await h.respond();

  void stale;
  if (pending === 1 || !requested) {
    red(
      'P1',
      'R3-01 旧模式票据不得因"代次恰好相邻"继续占用当前活动集合',
      `pendingOperations=${pending}、新连接${requested ? '照常' : '被挡成'} ${report && report.status === 'skipped' ? report.why : 'verified'}`,
    );
    return;
  }
  green('P1', 'R3-01 旧模式票据不得因"代次恰好相邻"继续占用当前活动集合', '新连接照常核验');
}

/* ------------------------------------------------------------------ *
 * P2 / R3-01：未经阶段登记也凭 epoch+1 取得资格
 * ------------------------------------------------------------------ */
async function p2(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  const ticket = h.bridge.beginModeSwitch(); // 租约：epoch 5
  h.epoch = 6; // 外部推进（本次事务**没有**认领这一代）
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  const run = h.bridge.afterModeSwitch(ticket, 'live', 'switched', idleLoad({ epoch: 6, loaded: true }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  const report = await run;

  if (requested) {
    red(
      'P2',
      'R3-01 未经真实阶段登记的终态不得借 epoch+1 取得资格',
      `旧事务按 terminal.epoch=6 取得了核验资格（report=${report?.status}）`,
    );
    return;
  }
  green('P2', 'R3-01 未经真实阶段登记的终态不得借 epoch+1 取得资格', '不是当前归属，零请求');
}

/* ------------------------------------------------------------------ *
 * P3 / R3-02：代次一变，污染就被当成"已经收敛"
 * ------------------------------------------------------------------ */
async function p3(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  const add = h.bridge.beginAdd();
  await h.bridge.afterAdd(add, unknownAdd());
  assert.equal(h.bridge.tainted(), true, '夹具：本代次已被未知结果污染');

  h.epoch = 6; // 仅仅是客户端加载代次推进（没有任何一次完整重读）
  const stillBlocked = h.bridge.tainted();

  if (!stillBlocked) {
    red('P3', 'R3-02 代次推进本身不得解除未知结果保护', 'epoch 5→6 之后污染被隐式清除');
    return;
  }
  green('P3', 'R3-02 代次推进本身不得解除未知结果保护', '污染仍然生效');
}

/* ------------------------------------------------------------------ *
 * P4 / R3-02：模式租约建立后中止（仍在原工作区）解除了污染
 * ------------------------------------------------------------------ */
async function p4(): Promise<void> {
  const h = new Probe();
  h.epoch = 5;
  const add = h.bridge.beginAdd();
  await h.bridge.afterAdd(add, unknownAdd());

  const lease = h.bridge.beginModeSwitch(); // 租约
  h.epoch = 6; // `loadEpoch.cancel()` 会推进一代（真实 Provider 的 onLease 就会这么做）
  await h.bridge.afterModeSwitch(lease, 'live', 'aborted', idleLoad());

  const stillBlocked = h.bridge.tainted();
  if (!stillBlocked) {
    red('P4', 'R3-02 模式租约中止后仍处在原工作区，污染必须保留', '中止之后污染消失');
    return;
  }
  green('P4', 'R3-02 模式租约中止后仍处在原工作区，污染必须保留', '污染仍然生效');
}

/* ------------------------------------------------------------------ *
 * P5 / R3-03：重命名回调跨 dispose→attach 仍取得资格
 * ------------------------------------------------------------------ */
async function p5(): Promise<void> {
  const h = new Probe();
  await h.markVerified();
  // 生产形状：发起凭据带生命周期代数（Provider 用 captureOwnership）
  const origin = h.bridge.captureOwnership();
  h.bridge.dispose();
  h.bridge.attach(); // 上一生命周期的 APPLIED 现在才回来
  const before = h.snapshotCalls;
  const projection = (): string => {
    const s = h.bridge.state();
    return s.kind === 'unknown' ? `unknown:${s.reason}` : s.kind;
  };
  const stateBefore = projection();
  const run = h.bridge.afterRename(origin);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const requested = h.snapshotCalls > before;
  if (requested) await h.respond();
  const report = await run;

  // `dispose()` 本身就会作废证据（那是既有契约），这里只看"旧回调有没有产生副作用"
  const changed = projection() !== stateBefore;
  const touched = requested || changed;
  if (touched) {
    red(
      'P5',
      'R3-03 上一生命周期的重命名 APPLIED 不得作废当前证据、不得开启新快照',
      `旧回调取得了资格（snapshot=${requested ? '有' : '无'}，状态变化=${changed}，report=${report.status}）`,
    );
    return;
  }
  green('P5', 'R3-03 上一生命周期的重命名 APPLIED 不得作废当前证据、不得开启新快照', '零状态改动、零请求');
}

/* ------------------------------------------------------------------ *
 * P6 / R3-03：旧连接跨 dispose→attach 仍然替新实例排程
 * ------------------------------------------------------------------ */
function p6(): void {
  const h = new Probe();
  const token = h.bridge.lifecycleToken(); // 连接**发出时**的生命周期
  h.bridge.dispose();
  h.bridge.attach();
  // 旧连接的回调（上一生命周期）现在才落地
  h.scheduleConnect(() => h.bridge.ownsLifecycle(token));
  const scheduled = h.scheduleCount > 0 || h.releaseCount > 0;

  if (scheduled) {
    red(
      'P6',
      'R3-03 旧连接回调整不得放开身份门禁或替新实例排程',
      `旧回调照常执行（release=${h.releaseCount}、schedule=${h.scheduleCount}）`,
    );
    return;
  }
  green('P6', 'R3-03 旧连接回调整不得放开身份门禁或替新实例排程', '旧回调被拒绝');
}

/* ------------------------------------------------------------------ *
 * P7 / R3-04：观察者重入让权威提交与 React 应用顺序分叉
 * ------------------------------------------------------------------ */
function p7(): void {
  const store = createSyncStore(workspaceReducer, {
    ...INITIAL_STATE,
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: hexKey(1),
    projects: [project('project-a')],
  });
  /** 与 `WorkspaceProvider` 同构：先提交权威，再交给 React 应用。 */
  const react: string[] = [];
  let reentered = false;
  const dispatch = (action: WorkspaceAction): void => {
    store.dispatch(action);
    react.push(action.type);
  };

  const seen: string[] = [];
  store.subscribe((_previous, current) => {
    seen.push(`A:${current.workspaceKey === hexKey(3) ? 'second' : 'first'}`);
    if (reentered) return;
    reentered = true;
    try {
      dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(3) });
    } catch {
      // 新契约下这里应当被拒绝
    }
  });
  store.subscribe((_previous, current) => {
    seen.push(`B:${current.workspaceKey === hexKey(3) ? 'second' : 'first'}`);
  });

  dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey: hexKey(2) });

  const inverted = seen.join(',') !== 'A:first,B:first';
  const extra = store.applied() !== 1 || react.length !== 1;
  if (inverted || extra) {
    red(
      'P7',
      'R3-04 同步提交观察者不得在通知期间重新提交（否则顺序分叉）',
      `通知顺序=${seen.join(',')}；applied=${store.applied()}、React 应用=${react.length}`,
    );
    return;
  }
  green('P7', 'R3-04 同步提交观察者不得在通知期间重新提交（否则顺序分叉）', '重入被拒绝、顺序一致');
}

await p1();
await p2();
await p3();
await p4();
await p5();
p6();
p7();

let reds = 0;
for (const item of results) {
  if (item.red) reds += 1;
  process.stdout.write(`${item.red ? '[RED]  ' : '[GREEN]'} ${item.id} ${item.title}\n         ${item.detail}\n`);
}
process.stdout.write(`\n合计：${results.length} 条探针，${reds} 条 RED（缺陷复现），${results.length - reds} 条 GREEN\n`);
process.exitCode = reds > 0 ? 1 : 0;
