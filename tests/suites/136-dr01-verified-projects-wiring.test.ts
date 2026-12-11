/**
 * TASK-3E-4 / 3E-4-R1 · Provider 可信成员集合真实接线（Suite 136）
 *
 * 这里驱动的是**生产代码本身**，不是测试专用的替身：
 * - 真实状态机 `createVerifiedProjectsMachine`；
 * - 真实核验编排 `createVerifiedProjectsCoordinator` + `createWorkspaceVerificationBridge`
 *   （`DocumentActionsContext.tsx` 调的就是这两个）；
 * - 真实业务编排 `createProjectAdder` / `createRemoveProjectAction` / `createResyncRunner`
 *   及其生命周期窄回调；
 * - 真实 `aliveForWrite`、真实 `writeMarksIfAllowed`、真实 `serializeWorkspaceForWrite`、
 *   真实 `createWorkspaceKeyApplier`（布局排程独立性的证据）。
 *
 * 测试替身只有"Host 那一边"：一个可编排的项目/钥匙/请求状态（`Harness`）与
 * 一个可控的 `workspaceSnapshot()` 延迟对象。那是端口，不是接线。
 *
 * 分组：A 连接 / B 添加 / C 移除 / D resync / E 模式切换 / F 写入链 / G 归属与并发
 * + H 连接归属（DR01）/ I 票据独立（DR02）/ J 代次收敛（DR03）/ K 模式切换（DR04）/
 * L 根层真实结果（DR05）/ M 同步失效与生命周期（DR06）/ S Provider 源码旁证。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import type {
  PickQueryOutcome,
  PickStartOutcome,
  ProjectSummary,
  RemovalOpOutcome,
  RemoveProjectOutcome,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../../apps/shell/src/client/client-api.ts';
import {
  createProjectAdder,
  createResyncRunner,
  rootLandingSucceeded,
  type AddMutationReport,
  type AddProjectHost,
  type ResyncHost,
  type ResyncMutationReport,
} from '../../apps/shell/src/state/add-project.ts';
import {
  createRemoveProjectAction,
  type RemoveMutationReport,
  type RemoveProjectActionHost,
} from '../../apps/shell/src/state/remove-project.ts';
import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import {
  addOutcomeUnconverged,
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  removeOutcomeUnconverged,
  shouldVerifyAfterAdd,
  shouldVerifyAfterRemove,
  shouldVerifyAfterResync,
  type BusinessTicket,
  type ModeSwitchLoad,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import {
  connectVerifiedProjectsSync,
  connectionCancelled,
  shouldResyncAfterTakeover,
  openModeSwitchStage,
  ownershipSignatureOf,
  scheduleAfterConnect,
  scheduleBootRestore,
  shouldInvalidateAfterRename,
} from '../../apps/shell/src/state/verified-projects-sync.ts';
import { createLoadEpoch } from '../../apps/shell/src/state/workspace-load.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import type { IdentitySyncOutcome } from '../../apps/shell/src/state/workspace-identity-sync.ts';
import {
  createWorkspaceKeyApplier,
  createWorkspaceKeyRevision,
} from '../../apps/shell/src/state/workspace-identity-sync.ts';
import { aliveForWrite } from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import { writeMarksIfAllowed, type MarkWriterPort } from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import type { KeyedBatch, PlanHintLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  readUnsavedMarks,
  unsavedMarkKey,
  writeMarksForAutosave,
  type MarksPayload,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  serializeWorkspaceForWrite,
  type StorageLike,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE } from '../../apps/shell/src/state/workspace-reducer.ts';
import type { TreeLoadOutcome } from '../../apps/shell/src/state/tree-load.ts';
import type { WorkspaceState } from '../../apps/shell/src/state/types.ts';

/* ------------------------------------------------------------------ *
 * 夹具：Host 侧的可编排状态（端口，不是接线）
 * ------------------------------------------------------------------ */

type ProjectRow = ProjectSummary;

interface Deferred {
  resolve(value: WorkspaceSnapshotOutcome): void;
  reject(error: unknown): void;
}

function project(projectId: string, status: 'READY' | 'UNAVAILABLE' = 'READY'): ProjectRow {
  return { projectId, name: projectId.toUpperCase(), status };
}

/** 64 位小写十六进制（状态机对新证据的唯一合法形状）。 */
function hexKey(seq: number): string {
  return seq.toString(16).padStart(64, '0');
}

class Harness {
  mode: 'live' | 'demo' = 'live';
  workspaceMode: 'multi' | 'legacy' = 'multi';
  workspaceKey: string | null = hexKey(1);
  projects: ProjectRow[] = [project('project-a')];
  /** 加载代次：切模式 / 重连 / 换工作区都会推进。 */
  epoch = 1;
  /** **客户端**身份修订号：每次摘要落定 +1（进状态机的 ownership）。 */
  revision = 0;
  /** **Host** 结构修订号：只出现在快照里，与客户端计数器是两件事。 */
  hostRevision = 7;
  readonly gate = createWorkspaceWriteGate();

  snapshotCalls = 0;
  scheduleCount = 0;
  private readonly snapshots: Deferred[] = [];
  private keySeq = 1;

  readonly addReports: AddMutationReport[] = [];

  readonly machine = createVerifiedProjectsMachine({
    ownership: () => this.ownership(),
  });

  readonly coordinator = createVerifiedProjectsCoordinator({
    machine: this.machine,
    ownership: () => this.business(),
    snapshot: () => this.snapshot(),
    schedule: () => {
      this.scheduleCount += 1;
    },
  });

  readonly bridge = createWorkspaceVerificationBridge(this.coordinator);

  /** 状态机看到的归属（含身份修订号与成员集合）。 */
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

  /** 业务层看到的归属（不含修订号与成员集合，见编排器的接口说明）。 */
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

  pendingSnapshots(): number {
    return this.snapshots.length;
  }

  snapshotOf(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
    return {
      status: 'APPLIED',
      workspaceMode: 'multi',
      revision: this.hostRevision,
      mutating: false,
      workspaceKey: this.workspaceKey,
      projects: this.projects.map((item) => ({ ...item })),
      ...over,
    };
  }

  /** 结算最早的一次在途快照（成功）。 */
  async respond(over: Partial<WorkspaceSnapshot> = {}): Promise<void> {
    await this.respondAt(0, over);
  }

  /** 结算最早的一次在途快照（失败）。 */
  async fail(error: unknown): Promise<void> {
    await this.failAt(0, error);
  }

  /** 按到达顺序结算第 `index` 次请求（0 = 最早）：并发用例需要指定"先结算谁"。 */
  async respondAt(index: number, over: Partial<WorkspaceSnapshot> = {}): Promise<void> {
    const next = this.snapshots.splice(index, 1)[0];
    assert.ok(next, '应当有一次在途快照请求');
    next.resolve(this.snapshotOf(over));
    await tick();
  }

  async failAt(index: number, error: unknown): Promise<void> {
    const next = this.snapshots.splice(index, 1)[0];
    assert.ok(next, '应当有一次在途快照请求');
    next.reject(error);
    await tick();
  }

  /** 一次成功的核验，作为后续用例的起点。 */
  async markVerified(over: Partial<WorkspaceSnapshot> = {}): Promise<void> {
    const ticket = this.bridge.beginConnect();
    const running = this.bridge.settleConnect(ticket, { workspaceMode: this.workspaceMode });
    await this.respond(over);
    const report = await running;
    assert.equal(report.status, 'verified', '夹具：核验应当成功');
  }

  /**
   * 模拟 Provider 的 `commit()` 阶段（R3-01）：推进一代，并让**本次票据**把这一代
   * 登记成自己的合法阶段——顺序与生产完全一致
   * （`openModeSwitchStage` 里 `start()` 之后立刻 `claimStage()`）。
   */
  commitMode(ticket: BusinessTicket): number {
    this.epoch += 1;
    assert.equal(
      this.bridge.claimModeStage(ticket, this.epoch),
      true,
      '夹具：租约 → 提交 是本次事务的合法阶段',
    );
    return this.epoch;
  }

  freshKey(): string {
    this.keySeq += 1;
    return hexKey(this.keySeq);
  }

  /** 摘要落地（与 Provider 的 `applyWorkspaceKey` 同向：先记落定、再写界面）。 */
  applyKey(key: string | null): void {
    this.revision += 1;
    this.workspaceKey = key;
  }

  alive() {
    return aliveForWrite({
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.workspaceKey,
      projects: this.projects,
      verified: this.bridge.verifiedForWrite(),
      identityPending: this.gate.identityPending(),
    });
  }

  marksState(): WorkspaceState {
    return {
      ...INITIAL_STATE,
      mode: 'live',
      workspaceMode: 'multi',
      workspaceKey: this.workspaceKey,
      tabs: [],
    };
  }
}

/** 让出一次宏任务：把已经排好的 promise 链跑完（不是"等一段时间"）。 */
async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/* ---------------- 添加链的宿主 ---------------- */

interface AdderOverrides {
  bootstrap?: () => Promise<{ token: string; intentId: string | null }>;
  startPick?: (input: unknown) => Promise<PickStartOutcome>;
  queryPick?: (input: unknown) => Promise<PickQueryOutcome>;
  listProjects?: () => Promise<ProjectSummary[]>;
  workspaceKey?: () => Promise<string | null>;
  loadRoot?: (projectId: string) => Promise<TreeLoadOutcome | void>;
}

function makeAdder(h: Harness, over: AdderOverrides = {}) {
  const host: AddProjectHost<BusinessTicket> = {
    port: {
      bootstrap: over.bootstrap ?? (async () => ({ token: 'tok', intentId: 'intent-1' })),
      startPick:
        over.startPick ?? (async () => ({ status: 'PENDING', requestId: 'req-1', httpStatus: 202 })),
      queryPick:
        over.queryPick ??
        (async () => ({
          status: 'APPLIED',
          requestId: 'req-1',
          project: project('project-b'),
          httpStatus: 200,
        })),
      listProjects: over.listProjects ?? (async () => h.projects.map((item) => ({ ...item }))),
      workspaceKey: over.workspaceKey ?? (async () => h.workspaceKey),
    },
    identity: () => ({ mode: h.mode, workspaceKey: h.workspaceKey, epoch: h.epoch }),
    onProjects: (projects) => {
      h.projects = projects.map((item) => ({ ...item }));
    },
    onWorkspaceKey: (key) => h.applyKey(key),
    loadRoot: over.loadRoot ?? (async () => 'applied'),
    beforeMutate: () => h.bridge.beginAdd(),
    afterMutate: (ticket, report) => {
      h.addReports.push(report);
      void h.bridge.afterAdd(ticket, report);
    },
    wait: async () => {},
  };
  return createProjectAdder<BusinessTicket>(host);
}

/* ---------------- 移除链的宿主 ---------------- */

interface RemoverOverrides {
  remove?: (projectId: string, opId: string) => Promise<RemoveProjectOutcome>;
  query?: (opId: string) => Promise<RemovalOpOutcome>;
  list?: () => Promise<ProjectSummary[]>;
  sync?: (epoch: number) => Promise<IdentitySyncOutcome>;
  localBlockers?: (projectId: string) => readonly ('ACTIVE_VIEWS' | 'DIRTY')[];
}

interface RemoverProbe {
  action: ReturnType<typeof createRemoveProjectAction>;
  stats: {
    before: number;
    after: number;
    reports: RemoveMutationReport[];
  };
}

function makeRemover(h: Harness, over: RemoverOverrides = {}): RemoverProbe {
  const stats: RemoverProbe['stats'] = { before: 0, after: 0, reports: [] };
  let opSeq = 0;
  const defaultSync = async (epoch: number): Promise<IdentitySyncOutcome> => {
    if (epoch !== h.epoch) return { status: 'stale' };
    const previous = h.workspaceKey;
    const next = h.freshKey();
    h.applyKey(next);
    h.gate.releaseIdentity();
    return { status: 'updated', workspaceKey: next, previousKey: previous };
  };
  const host: RemoveProjectActionHost<BusinessTicket> = {
    port: {
      removalPrecheck: async (projectId) => ({
        status: 'APPLIED',
        projectId,
        allowed: true,
        blockedBy: [],
        state: 'ACTIVE',
      }),
      removeProject:
        over.remove ??
        (async (projectId, opId) => ({
          status: 'APPLIED',
          projectId,
          opId,
          configPersisted: true,
        })),
      queryRemovalOp:
        over.query ??
        (async () => ({ status: 'REJECTED', errorCode: null, message: 'no evidence', httpStatus: 404 })),
      listProjects: over.list ?? (async () => h.projects.map((item) => ({ ...item }))),
    },
    newOpId: () => {
      opSeq += 1;
      return `op-test-${opSeq}`;
    },
    identity: () => ({ mode: h.mode, epoch: h.epoch }),
    isCurrent: (epoch) => epoch === h.epoch,
    localBlockers: over.localBlockers,
    onRemoved: (projectId) => {
      // 与 Provider 同序：先同步合上身份门禁（并复核证据），再从列表移除
      h.gate.holdIdentity();
      h.bridge.reconcileIdentity();
      h.projects = h.projects.filter((item) => item.projectId !== projectId);
    },
    onProjects: (projects) => {
      h.projects = projects.map((item) => ({ ...item }));
    },
    syncIdentity: over.sync ?? defaultSync,
    notify: () => {},
    beforeRemove: (pid) => {
      stats.before += 1;
      return h.bridge.beginRemove(pid);
    },
    afterRemove: (ticket, report) => {
      stats.after += 1;
      stats.reports.push(report);
      void h.bridge.afterRemove(ticket, report);
    },
  };
  return { action: createRemoveProjectAction<BusinessTicket>(host), stats };
}

/* ---------------- resync 宿主 ---------------- */

interface ResyncOverrides {
  listProjects?: () => Promise<ProjectSummary[]>;
  loadRoot?: (projectId: string) => Promise<TreeLoadOutcome | void>;
  workspaceKey?: () => Promise<string | null>;
  missingRoots?: (projects: ProjectSummary[]) => string[];
}

function makeResync(h: Harness, over: ResyncOverrides = {}) {
  const host: ResyncHost<BusinessTicket> = {
    port: {
      bootstrap: async () => ({ token: 'tok', intentId: null }),
      startPick: async () => ({ status: 'REJECTED', httpStatus: 501 }),
      queryPick: async () => ({ status: 'PENDING', httpStatus: 200 }),
      listProjects: over.listProjects ?? (async () => h.projects.map((item) => ({ ...item }))),
      workspaceKey: over.workspaceKey ?? (async () => h.workspaceKey),
    },
    identity: () => ({ mode: h.mode, workspaceKey: h.workspaceKey, epoch: h.epoch }),
    isCurrent: (epoch) => epoch === h.epoch,
    onProjects: (projects) => {
      h.projects = projects.map((item) => ({ ...item }));
    },
    onWorkspaceKey: (key) => h.applyKey(key),
    loadRoot: over.loadRoot ?? (async () => 'applied'),
    missingRoots: over.missingRoots ?? ((projects) => projects.map((item) => item.projectId)),
    beforeResync: () => h.bridge.beginResync(),
    afterResync: (ticket: BusinessTicket | undefined, report: ResyncMutationReport) => {
      void h.bridge.afterResync(ticket, report);
    },
  };
  return createResyncRunner<BusinessTicket>(host);
}

/* ================================================================== *
 * A. 连接与恢复
 * ================================================================== */

test('T3E4-A1 连接成功：一次真实快照 → verified → alive 为 trusted', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '只发一次快照');
  await h.respond();
  const report = await running;
  assert.equal(report.status, 'verified');
  assert.equal(h.scheduleCount, 1, '有效证据产生后必须重新排程自动保存');
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual([...(alive.kind === 'trusted' ? alive.ids : [])], ['project-a']);
});

test('T3E4-A2 只有健康检查 + 项目列表不足以产生可信集合（旧登记已删除）', async () => {
  const h = new Harness();
  // 模拟旧链路：列表已经成功返回、摘要也在，但**没有任何快照**
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.state().kind, 'absent');
  assert.equal(h.bridge.verifiedForWrite(), null);
  assert.equal(h.alive().kind, 'unknown', '没有快照证据就只能是 unknown');
});

test('T3E4-A3 快照失败：连接结论不变，证据停在 unknown/request-failed', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  await h.fail(new TypeError('fetch failed'));
  const report = await running;
  assert.equal(report.status, 'unknown');
  assert.equal(report.status === 'unknown' ? report.reason : '', 'request-failed');
  assert.equal(h.scheduleCount, 0, '没有证据就不该排程');
  assert.equal(h.alive().kind, 'unknown');
  // 连接结果本身由 connectOnce 决定，这里证明核验失败不影响它（settleConnect 从不抛）
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-A4 Legacy 连接：不发真实快照请求', async () => {
  const h = new Harness();
  h.workspaceMode = 'legacy';
  h.projects = [];
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'legacy' });
  // 先断言"没发请求"再结算：否则一次多余的请求会让下面这一行永远等下去
  assert.equal(h.snapshotCalls, 0, 'Legacy 没有项目集合，请求不该发出');
  const report = await running;
  assert.equal(report.status, 'skipped');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-A5 连接被取消：不发快照，票据照样结算', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, null);
  assert.equal(h.snapshotCalls, 0);
  const report = await running;
  assert.equal(report.status, 'skipped');
  assert.equal(h.bridge.pendingOperations(), 0, '取消路径也必须把业务计数还回去');
});

/* ================================================================== *
 * B. 添加项目
 * ================================================================== */

test('T3E4-B1 提交前失效：startPick 之前证据已经作废（不是等 APPLIED）', async () => {
  const h = new Harness();
  await h.markVerified();
  assert.notEqual(h.bridge.verifiedForWrite(), null);

  let releasePick: ((value: PickQueryOutcome) => void) | null = null;
  const adder = makeAdder(h, {
    queryPick: () => new Promise<PickQueryOutcome>((resolve) => {
      releasePick = resolve;
    }),
  });
  const running = adder.add();
  await tick();
  assert.equal(h.bridge.verifiedForWrite(), null, '真实请求发出前必须失效');
  assert.equal(h.snapshotCalls, 1, '此刻只作废，不核验');

  assert.ok(releasePick, '夹具：选择应当已经发出');
  (releasePick as (value: PickQueryOutcome) => void)({ status: 'CANCELLED', httpStatus: 200 });
  await running;
  await h.respond(); // 取消后的恢复性核验
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-B2 列表 / 根层 / 摘要全部成功：收敛后核验并登记', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => h.freshKey(),
  });
  const result = await adder.add();
  assert.equal(result.kind, 'applied');
  assert.equal(h.snapshotCalls, 1, '只在同步完整之后核验一次');
  await h.respond();
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual(
    [...(alive.kind === 'trusted' ? alive.ids : [])].sort(),
    ['project-a', 'project-b'],
  );
});

test('T3E4-B3 registered-unsynced（列表读取失败）：保持不可证', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => {
      throw new Error('list failed');
    },
  });
  const result = await adder.add();
  assert.equal(result.kind, 'registered-unsynced');
  assert.equal(h.snapshotCalls, 0, '同步不完整就不该建立证据');
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-B4 结果未知：不核验、不重发 pick', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    queryPick: async () => {
      throw new Error('connection lost');
    },
  });
  const result = await adder.add();
  assert.equal(result.kind, 'unknown');
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-B5 取消：一次核验恢复活性（不是重试添加）', async () => {
  const h = new Harness();
  await h.markVerified();
  const adder = makeAdder(h, {
    queryPick: async () => ({ status: 'CANCELLED', httpStatus: 200 }),
  });
  const result = await adder.add();
  assert.equal(result.kind, 'cancelled');
  assert.equal(h.snapshotCalls, 2, '一次连接核验 + 一次恢复性核验');
  await h.respond();
  assert.equal(h.alive().kind, 'trusted', '取消之后证据必须能恢复');
});

test('T3E4-B6 摘要读取失败但业务返回 applied：不得误登记', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => {
      throw new Error('health unavailable');
    },
  });
  const result = await adder.add();
  assert.equal(result.kind, 'applied', '业务结论仍是 applied（既有语义不变）');
  const report = h.addReports[h.addReports.length - 1];
  assert.ok(report);
  assert.equal(report.identitySynced, false, '摘要没读出来就不能算同步完整');
  assert.equal(shouldVerifyAfterAdd(report), false);
  assert.equal(h.snapshotCalls, 0, '隐藏失败条件不得被当作成功链');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-B7 添加返回 stale（工作区已切换）：不核验、也不污染当前批次', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginAdd();
  const report = await h.bridge.afterAdd(ticket, {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'stale' },
  });
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-requested');
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.tainted(), false, 'stale 属于别的代次，不能污染当前批次');
  assert.equal(h.bridge.pendingOperations(), 0);
});

/* ================================================================== *
 * C. 移除项目
 * ================================================================== */

test('T3E4-C1 真实 remove 之前失效（本地阻断路径不失效）', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();

  let releaseRemove: ((value: RemoveProjectOutcome) => void) | null = null;
  const probe = makeRemover(h, {
    remove: (projectId, opId) =>
      new Promise<RemoveProjectOutcome>((resolve) => {
        releaseRemove = resolve;
        void projectId;
        void opId;
      }),
  });
  const running = probe.action.remove('project-a');
  await tick();
  assert.equal(h.bridge.verifiedForWrite(), null, 'remove 请求发出前必须失效');
  assert.equal(probe.stats.before, 1);

  assert.ok(releaseRemove);
  (releaseRemove as (value: RemoveProjectOutcome) => void)({
    status: 'APPLIED',
    projectId: 'project-a',
    opId: 'op-x',
    configPersisted: true,
  });
  await running;
  await h.respond();
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual([...(alive.kind === 'trusted' ? alive.ids : [])], ['project-b']);

  // 对照：本地阻断（零提交）不领票、不失效
  await h.markVerified();
  const blocked = makeRemover(h, { localBlockers: () => ['DIRTY'] });
  const outcome = await blocked.action.remove('project-b');
  assert.equal(outcome.kind, 'blocked');
  assert.equal(blocked.stats.before, 0, '零提交路径不得触发失效');
  assert.notEqual(h.bridge.verifiedForWrite(), null, '证据应当原封不动');
});

test('T3E4-C2 已确认移除 + 身份同步：核验 Host 的真实剩余集合', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();
  const probe = makeRemover(h);
  const result = await probe.action.remove('project-a');
  assert.equal(result.kind, 'removed');
  assert.equal(h.snapshotCalls, 2);
  await h.respond();
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual([...(alive.kind === 'trusted' ? alive.ids : [])], ['project-b']);
  assert.deepEqual(probe.stats.reports[probe.stats.reports.length - 1]?.identitySynced, true);
});

test('T3E4-C3 结果未知：不伪造可信成员集合', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();
  const probe = makeRemover(h, {
    remove: async () => ({ status: 'REJECTED', errorCode: 'ERR_STORAGE_IO', message: 'timeout', httpStatus: 504 }),
    query: async () => ({ status: 'REJECTED', errorCode: null, message: 'none', httpStatus: 404 }),
  });
  const result = await probe.action.remove('project-a');
  assert.equal(result.kind, 'unknown');
  assert.equal(h.snapshotCalls, 1, '未知结果不得再发核验');
  assert.equal(h.bridge.state().kind, 'unknown');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-C4 同一项目的重复确认：一次提交、一次核验', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();
  let releaseRemove: ((value: RemoveProjectOutcome) => void) | null = null;
  const probe = makeRemover(h, {
    remove: (projectId, opId) =>
      new Promise<RemoveProjectOutcome>((resolve) => {
        releaseRemove = resolve;
        void projectId;
        void opId;
      }),
  });
  const first = probe.action.remove('project-a');
  const second = probe.action.remove('project-a');
  assert.equal(first, second, '单飞：两个等待者共享同一次提交');
  await tick();
  assert.ok(releaseRemove);
  (releaseRemove as (value: RemoveProjectOutcome) => void)({
    status: 'APPLIED',
    projectId: 'project-a',
    opId: 'op-1',
    configPersisted: true,
  });
  await Promise.all([first, second]);
  await h.respond();
  assert.equal(probe.stats.before, 1, '只领一次票');
  assert.equal(probe.stats.after, 1, '只结算一次');
  assert.equal(h.snapshotCalls, 2, '连接一次 + 移除后一次');
});

test('T3E4-C5 身份待同步（pending）：不产生有效证据', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();
  const probe = makeRemover(h, {
    sync: async (epoch) => {
      if (epoch !== h.epoch) return { status: 'stale' };
      h.gate.holdIdentity();
      h.applyKey(null);
      return { status: 'pending', reason: 'probe-failed' };
    },
  });
  const result = await probe.action.remove('project-a');
  assert.equal(result.kind, 'removed');
  assert.equal(probe.stats.reports[probe.stats.reports.length - 1]?.identitySynced, false);
  assert.equal(shouldVerifyAfterRemove(probe.stats.reports[probe.stats.reports.length - 1]!), false);
  assert.equal(h.snapshotCalls, 1, '身份没落定就不该核验');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-C6 Host 拒绝释放（blocked）：不核验、也不污染', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const probe = makeRemover(h, {
    remove: async (projectId) => ({
      status: 'ABORTED',
      projectId,
      blockedBy: ['ACTIVE_VIEWS'],
    }),
  });
  const result = await probe.action.remove('project-a');
  assert.equal(result.kind, 'blocked');
  assert.equal(probe.stats.before, 1, '请求确实发出去过（票据也领了）');
  assert.equal(h.snapshotCalls, 0, '明确零变更的拒绝不该触发核验');
  assert.equal(h.bridge.tainted(), false);
});

/* ================================================================== *
 * D. 只读 resync
 * ================================================================== */

test('T3E4-D1 resync 成功：恢复 verified 与写入活性', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const resync = makeResync(h, { workspaceKey: async () => h.freshKey() });
  const outcome = await resync();
  assert.equal(outcome.ok, true);
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-D2 resync 列表失败：保持 unknown', async () => {
  const h = new Harness();
  const resync = makeResync(h, {
    listProjects: async () => {
      throw new Error('list failed');
    },
  });
  const outcome = await resync();
  assert.equal(outcome.ok, false);
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-D3 resync 根层部分失败：不核验（同步不完整）', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const resync = makeResync(h, {
    loadRoot: async (projectId) => (projectId === 'project-b' ? 'failed' : 'applied'),
  });
  const outcome = await resync();
  assert.equal(outcome.ok, false);
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-D4 摘要读取异常但 ok:true：不核验（§10 的陷阱）', async () => {
  const h = new Harness();
  const resync = makeResync(h, {
    workspaceKey: async () => {
      throw new Error('health down');
    },
  });
  const outcome = await resync();
  assert.equal(outcome.ok, true, '既有语义：摘要失败不影响 ok');
  assert.equal(h.snapshotCalls, 0, '但绝不能据此建立证据');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-D5 旧 resync 迟到完成：不核验、不改新证据', async () => {
  const h = new Harness();
  await h.markVerified();
  const before = h.bridge.verifiedForWrite();
  assert.notEqual(before, null);

  let releaseList: ((value: ProjectSummary[]) => void) | null = null;
  const resync = makeResync(h, {
    listProjects: () =>
      new Promise<ProjectSummary[]>((resolve) => {
        releaseList = resolve;
      }),
  });
  const running = resync();
  await tick();
  // 期间工作区被换掉（重连）：代次推进
  h.epoch += 1;
  assert.ok(releaseList);
  (releaseList as (value: ProjectSummary[]) => void)([project('project-a')]);
  const outcome = await running;
  assert.equal(outcome.ok, false, '迟到的结果必须被丢弃');
  assert.equal(h.snapshotCalls, 1, '连接时那一次，不再新增');
});

/* ================================================================== *
 * E. 模式切换
 * ================================================================== */

test('T3E4-E1 租约阶段就作废旧证据（不等最终提交）', async () => {
  const h = new Harness();
  await h.markVerified();
  assert.notEqual(h.bridge.verifiedForWrite(), null);
  h.bridge.beginModeSwitch();
  assert.equal(h.bridge.verifiedForWrite(), null);
  assert.equal(h.bridge.state().kind, 'unknown');
  assert.equal(h.snapshotCalls, 1, '租约只作废，不发请求');
});

test('T3E4-E2 切到 Demo：零快照请求，理由为 demo', async () => {
  const h = new Harness();
  await h.markVerified();
  h.epoch += 1; // 租约：loadEpoch.cancel()
  const ticket = h.bridge.beginModeSwitch();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  const running = h.bridge.afterModeSwitch(ticket, 'demo', 'switched', {
    committed: true,
    epoch: null,
    loaded: false,
    cancelled: false,
  });
  assert.equal(h.snapshotCalls, 1, 'Demo 绝不打 /api/workspace/state');
  const report = await running;
  assert.equal(report, null);
  const afterDemo = h.bridge.state();
  assert.equal(afterDemo.kind, 'unknown');
  assert.equal(afterDemo.kind === 'unknown' ? afterDemo.reason : 'absent', 'demo');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E4-E3 切到 Live：加载完成后核验', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1; // 租约（`loadEpoch.cancel()` 会推进一代）
  const ticket = h.bridge.beginModeSwitch();
  // commit 的等价物：模式落定 → 代次推进并被本次事务**登记** → 加载完成（key 与成员就位）
  h.mode = 'live';
  const own = h.commitMode(ticket);
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const running = h.bridge.afterModeSwitch(ticket, 'live', 'switched', {
    committed: true,
    epoch: own,
    loaded: true,
    cancelled: false,
  });
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  await running;
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-E4 切换中止：旧证据不复活，但允许一次新核验', async () => {
  const h = new Harness();
  await h.markVerified();
  const old = h.bridge.verifiedForWrite();
  assert.notEqual(old, null);

  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch(); // 租约拿到 → 作废
  assert.equal(h.bridge.verifiedForWrite(), null, '中止前旧证据已经没了');

  const running = h.bridge.afterModeSwitch(ticket, 'live', 'aborted', {
    committed: false,
    epoch: null,
    loaded: false,
    cancelled: false,
  });
  assert.equal(h.snapshotCalls, 2, '中止终态允许一次新核验');
  await h.respond();
  await running;
  assert.notEqual(h.bridge.verifiedForWrite(), null, '重新核验之后可以恢复');
  assert.equal(h.snapshotCalls, 2, '恢复靠的是一次**新**快照，不是旧对象');
});

test('T3E4-E5 模式 ABA（Live→Demo→Live 同一 key）：旧证据不得复活', async () => {
  const h = new Harness();
  await h.markVerified();
  const key = h.workspaceKey;

  h.epoch += 1;
  const toDemo = h.bridge.beginModeSwitch();
  h.mode = 'demo';
  await h.bridge.afterModeSwitch(toDemo, 'demo', 'switched', {
    committed: true,
    epoch: null,
    loaded: false,
    cancelled: false,
  });
  assert.equal(h.bridge.verifiedForWrite(), null);

  // 回到同一个 key 的 Live：只有**新的**核验才能恢复
  h.epoch += 1;
  const toLive = h.bridge.beginModeSwitch();
  h.mode = 'live';
  const ownEpoch = h.commitMode(toLive);
  h.workspaceKey = key;
  h.projects = [project('project-a')];
  assert.equal(h.bridge.verifiedForWrite(), null, 'key 相同也不得复活');
  const running = h.bridge.afterModeSwitch(toLive, 'live', 'switched', {
    committed: true,
    epoch: ownEpoch,
    loaded: true,
    cancelled: false,
  });
  assert.equal(h.snapshotCalls, 2);
  await h.respond();
  await running;
  assert.equal(h.bridge.state().kind, 'verified');
});

/* ================================================================== *
 * F. 写入链（真实 aliveForWrite / writer / V1 序列化）
 * ================================================================== */

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removes += 1;
    this.map.delete(key);
  }
}

function hint(projectId: string | null, path: string): PlanHintLike {
  return { projectId, path, mode: 'live' };
}

function hintPort(batches: readonly KeyedBatch<PlanHintLike>[]): MarkWriterPort {
  let carry: readonly UnsavedMark[] = [];
  return {
    unsavedHints: () => batches,
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => carry,
    replaceMarkState: (next) => {
      carry = next.adoptedCarry;
    },
  };
}

function seedMarks(storage: MemStorage, key: string, marks: UnsavedMark[], projects: string[]): void {
  const payload: MarksPayload = { marks, carry: [], degraded: false };
  const result = writeMarksForAutosave(storage, key, payload, { mode: 'multi', projects });
  assert.equal(result.record.ok, true, '夹具：种子记录必须写成功');
  assert.equal(readUnsavedMarks(storage, key).kind, 'present');
}

function bytesOf(storage: MemStorage, key: string): Record<string, string | null> {
  return {
    record: storage.map.get(unsavedMarkKey(key) ?? '') ?? null,
    last: storage.map.get(MARKS_LAST_KEY) ?? null,
    moving: storage.map.get(MARKS_MOVING_KEY) ?? null,
  };
}

test('T3E4-F1 正式 verified 进入 aliveForWrite：UNAVAILABLE 成员照收', async () => {
  const h = new Harness();
  h.projects = [project('project-a', 'READY'), project('project-b', 'UNAVAILABLE')];
  await h.markVerified();
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual(
    [...(alive.kind === 'trusted' ? alive.ids : [])].sort(),
    ['project-a', 'project-b'],
    'UNAVAILABLE 不等于已移除',
  );
});

test('T3E4-F2 unknown：真实 writer 拒绝写入，记录与指针逐字节不变', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const key = h.workspaceKey as string;
  const storage = new MemStorage();
  seedMarks(storage, key, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ], ['project-a', 'project-b']);
  const before = bytesOf(storage, key);
  const writesBefore = storage.writes;
  const removesBefore = storage.removes;

  const alive = h.alive();
  assert.equal(alive.kind, 'unknown');
  const report = writeMarksIfAllowed(
    { mode: 'live', workspaceKey: key, workspaceMode: 'multi', tabs: [] },
    hintPort([
      {
        workspaceKey: key,
        tabs: [hint('project-a', 'a.md'), hint('project-b', 'b.md')],
      },
    ]),
    { storage, alive },
  );
  assert.equal(report.status, 'alive-unknown');
  assert.equal(storage.writes, writesBefore, '零 setItem');
  assert.equal(storage.removes, removesBefore, '零 removeItem');
  assert.deepEqual(bytesOf(storage, key), before, '旧记录与指针必须逐字节不变');
});

test('T3E4-F3 快照失败后：标记记录与指针仍不被误删', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const key = h.workspaceKey as string;
  const storage = new MemStorage();
  seedMarks(storage, key, [
    { projectId: 'project-a', path: 'a.md' },
  ], ['project-a', 'project-b']);
  const before = bytesOf(storage, key);

  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  await h.fail(new Error('network down'));
  await running;

  const alive = h.alive();
  assert.equal(alive.kind, 'unknown');
  const report = writeMarksIfAllowed(
    { mode: 'live', workspaceKey: key, workspaceMode: 'multi', tabs: [] },
    hintPort([{ workspaceKey: key, tabs: [hint('project-a', 'a.md'), hint('project-b', 'b.md')] }]),
    { storage, alive },
  );
  assert.equal(report.status, 'alive-unknown');
  assert.deepEqual(bytesOf(storage, key), before);
});

test('T3E4-F4 V1 布局保存不被扩大拦截：证据为 null 仍可序列化', async () => {
  const h = new Harness();
  assert.equal(h.bridge.verifiedForWrite(), null, '前提：没有成员证据');
  const snapshot = serializeWorkspaceForWrite(h.marksState(), {
    workspaceKey: h.workspaceKey,
    carryOver: [],
  });
  assert.notEqual(snapshot, null, 'V1 布局与成员证据是两条独立的通道');
});

test('T3E4-F5 状态刷新（READY↔UNAVAILABLE，成员不变）不使证据失效；成员真变了才失效', async () => {
  const h = new Harness();
  await h.markVerified();
  h.projects = [project('project-a', 'UNAVAILABLE')];
  // 与 Provider 的 dispatch 适配器同向：状态落地之后同步复核
  h.bridge.reconcile();
  assert.notEqual(h.bridge.verifiedForWrite(), null, '可用性变化不等于成员集合变化');

  h.projects = [project('project-a', 'UNAVAILABLE'), project('project-b', 'UNAVAILABLE')];
  h.bridge.reconcile();
  assert.equal(h.bridge.verifiedForWrite(), null, '真正多出成员时必须当场作废');
});

test('T3E4-F6 重命名（Host 结构修订变化）：旧证据作废，随后用新 revision 重新登记', async () => {
  const h = new Harness();
  await h.markVerified();
  const before = h.bridge.state();
  assert.equal(before.kind, 'verified');

  // 改名：id 集合与 workspaceKey 都不变，但 Host 的 `revision` 推进了
  h.projects = [{ projectId: 'project-a', name: '改名之后', status: 'READY' }];
  h.hostRevision += 1;
  // 适配器 reconcile **不会**因为"只改名字"而作废（它不是成员变更）
  h.bridge.reconcile();
  assert.notEqual(h.bridge.verifiedForWrite(), null, '只改名字本身不是成员变更');

  // 但真实 Host 契约变了 revision：`afterRename()` 必须作废旧证据并重验
  const running = h.bridge.afterRename();
  assert.equal(h.bridge.state().kind, 'unknown', '旧证据必须当场作废（revision 已不是最新）');
  assert.equal(h.snapshotCalls, 2, '作废之后立刻做一次新核验，避免永久停在 unknown');
  await h.respond();
  const report = await running;
  assert.equal(report.status, 'verified');
  const after = h.bridge.state();
  assert.equal(after.kind === 'verified' ? after.revision : -1, 8, '新证据带新的 Host revision');
  assert.equal(h.alive().kind, 'trusted', '重命名之后写入资格必须恢复');
});

/* ================================================================== *
 * G. 归属与并发
 * ================================================================== */

test('T3E4-G1 旧业务迟到完成（代次已推进）：不得为新工作区核验', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginAdd();
  h.epoch += 1; // 期间重连 / 换工作区
  const running = h.bridge.afterAdd(ticket, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'applied', project: project('project-a') },
  });
  // 旧业务的完成结果不得发请求：先断言这一点，再等结算（否则多余请求会让它挂住）
  assert.equal(h.snapshotCalls, 0);
  const report = await running;
  assert.equal(report.status, 'skipped');
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.bridge.pendingOperations(), 0);
});

test('T3E4-G2 旧快照成功不得覆盖新证据', async () => {
  const h = new Harness();
  const first = h.bridge.beginConnect();
  const firstRun = h.bridge.settleConnect(first, { workspaceMode: 'multi' }); // 快照 #1（在途）
  assert.equal(h.snapshotCalls, 1);

  h.epoch += 1; // 切换 → 作废
  h.bridge.invalidate('stale');
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a'), project('project-b')];
  const second = h.bridge.beginConnect();
  const secondRun = h.bridge.settleConnect(second, { workspaceMode: 'multi' }); // 快照 #2
  assert.equal(h.snapshotCalls, 2);

  await h.respondAt(1); // 先结算 #2（新）
  await secondRun;
  const fresh = h.bridge.verifiedForWrite();
  assert.notEqual(fresh, null);

  await h.respondAt(0, { workspaceKey: hexKey(1), projects: [project('project-a')] }); // #1 迟到（旧）
  const late = await firstRun;
  assert.equal(late.status, 'skipped', '被取代的快照一个字段都不改');
  assert.deepEqual(
    [...(h.bridge.verifiedForWrite()?.ids ?? [])].sort(),
    ['project-a', 'project-b'],
    '新证据必须原样保留',
  );
});

test('T3E4-G3 两项成员操作重叠：先结束的那个不核验', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const addTicket = h.bridge.beginAdd();
  const removeTicket = h.bridge.beginRemove('project-a');

  const firstRun = h.bridge.afterAdd(addTicket, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'applied', project: project('project-c') },
  });
  assert.equal(h.snapshotCalls, 0, '还有成员操作在途，不许提前建立证据');
  const first = await firstRun;
  assert.equal(first.status, 'skipped');
  assert.equal(first.status === 'skipped' ? first.why : '', 'operation-pending');

  h.projects = [project('project-b')];
  const second = h.bridge.afterRemove(removeTicket, {
    projectId: 'project-a',
    result: { kind: 'removed', projectId: 'project-a', configPersisted: true },
    identitySynced: true,
  });
  assert.equal(h.snapshotCalls, 1, '最后一个结束的操作才核验');
  await h.respond();
  await second;
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-G4 同一业务操作的重复等待者：不重复核验', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const probe = makeRemover(h);
  const [a, b] = await Promise.all([probe.action.remove('project-a'), probe.action.remove('project-a')]);
  assert.equal(a.kind, 'removed');
  assert.equal(b.kind, 'removed');
  await h.respond();
  assert.equal(probe.stats.before, 1);
  assert.equal(h.snapshotCalls, 1, '只有一次核验');
});

test('T3E4-G5 显式失效后没有缓存回退；新核验可以恢复', async () => {
  const h = new Harness();
  await h.markVerified();
  const evidence = h.bridge.verifiedForWrite();
  assert.notEqual(evidence, null);

  h.bridge.invalidate('identity-pending');
  assert.equal(h.bridge.verifiedForWrite(), null);
  // 即使此刻 key / 成员集合 / 代次全都回到原值，也不得复活
  assert.equal(h.bridge.verifiedForWrite(), null);
  assert.equal(h.bridge.state().kind, 'unknown');

  const running = h.coordinator.verifyNow();
  await h.respond();
  await running;
  assert.equal(h.bridge.state().kind, 'verified');
});

test('T3E4-G6 旧快照失败也不得影响新证据', async () => {
  const h = new Harness();
  const first = h.bridge.beginConnect();
  const firstRun = h.bridge.settleConnect(first, { workspaceMode: 'multi' });

  h.epoch += 1;
  h.workspaceKey = h.freshKey();
  const second = h.bridge.beginConnect();
  const secondRun = h.bridge.settleConnect(second, { workspaceMode: 'multi' });
  await h.respondAt(1);
  await secondRun;
  assert.equal(h.bridge.state().kind, 'verified');

  await h.failAt(0, new Error('old request failed'));
  const late = await firstRun;
  assert.equal(late.status, 'skipped');
  assert.equal(h.bridge.state().kind, 'verified', '迟到的失败不能把新证据打回 unknown');
});

/* ================================================================== *
 * H. DR01 · 连接操作自身合法的模式变化
 * ================================================================== */

test('T3E4-H1 真实 Demo 初始状态发起连接，成功进入 Live/Multi：可以核验一次', async () => {
  const h = new Harness();
  // 真实 Demo 初始状态：没有 Host、没有摘要、没有成员
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];

  // Provider 的真实顺序：loadEpoch.start() → beginConnect() → connectOnce()
  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  assert.equal(ticket.mode, 'demo', '票据确实是在 Demo 下领的');

  // connectOnce 的等价物：探测成功 → 合法地把模式推进到 live → 加载完成
  h.mode = 'live';
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '连接自身的 Demo→Live 不算过期，必须核验');
  await h.respond();
  const report = await running;
  assert.equal(report.status, 'verified', 'Demo 发起的连接不得因为模式变了就被判 not-current');
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-H2 Live 重连：仍然正常核验', async () => {
  const h = new Harness();
  await h.markVerified();
  // 重连 = 换一代（不是换模式）
  h.epoch += 1;
  h.workspaceKey = h.freshKey();
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 2);
  await h.respond();
  assert.equal((await running).status, 'verified');
});

test('T3E4-H3 旧连接被新连接替代：不得核验', async () => {
  const h = new Harness();
  const stale = h.bridge.beginConnect();
  h.epoch += 1; // 新连接推进代次
  h.workspaceKey = h.freshKey();
  const fresh = h.bridge.beginConnect();
  const freshRun = h.bridge.settleConnect(fresh, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1);

  const staleRun = h.bridge.settleConnect(stale, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '旧连接一枚请求都不该发');
  const report = await staleRun;
  assert.equal(report.status, 'skipped');
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');

  await h.respond();
  assert.equal((await freshRun).status, 'verified');
});

test('T3E4-H4 外部切模式导致的过期：即使终态是 live 也不核验', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  // 连接还在途中，用户自己切走了（切模式会推进代次）
  h.epoch += 1;
  h.mode = 'live';
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 0, '代次已经换了，这次连接不再归属当前工作区');
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');
});

test('T3E4-H5 连接失败：不得借旁路快照伪造成功', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, null); // 连不上 / 列表读取失败
  assert.equal(h.snapshotCalls, 0);
  const report = await running;
  assert.equal(report.status, 'skipped');
  assert.equal(h.bridge.state().kind === 'absent' || h.bridge.state().kind === 'unknown', true);
});

test('T3E4-H6 外部取消条件在最终开启核验前再次核对', async () => {
  const h = new Harness();
  // 连接已经结束时外部取消条件已经成立：一个请求都不该发
  const cancelledTicket = h.bridge.beginConnect();
  const skipped = await h.bridge.settleConnect(cancelledTicket, { workspaceMode: 'multi' }, {
    cancelled: () => true,
  });
  assert.equal(h.snapshotCalls, 0, '被取消的连接不得发请求');
  assert.equal(skipped.status === 'skipped' ? skipped.why : '', 'not-current');

  // 对照：没有被取消时照常核验
  const live = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(live, { workspaceMode: 'multi' }, {
    cancelled: () => false,
  });
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await running).status, 'verified');
});

test('T3E4-H7 Legacy 连接（真实连线）：不发快照', async () => {
  const h = new Harness();
  h.workspaceMode = 'legacy';
  h.projects = [];
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'legacy' });
  assert.equal(h.snapshotCalls, 0);
  assert.equal((await running).status, 'skipped');
});

/* ================================================================== *
 * I. DR02 · 每次业务操作独立持有归属票据
 * ================================================================== */

test('T3E4-I1 两条真实 createResyncRunner 并发：各持各票，不串报告', async () => {
  const h = new Harness();
  h.projects = [project('project-a')];

  /** 两条 resync 各自的列表请求：用独立 deferred 精确控制完成顺序。 */
  const gates: Array<{ resolve: (v: ProjectSummary[]) => void }> = [];
  let call = 0;
  const resync = makeResync(h, {
    listProjects: () =>
      new Promise<ProjectSummary[]>((resolve) => {
        gates.push({ resolve });
        call += 1;
      }),
  });

  const first = resync();
  await tick();
  const second = resync();
  await tick();
  assert.equal(call, 2, '两次真实读取都发出了');
  assert.equal(h.bridge.pendingOperations(), 2, '两张票各自在途');

  // 先完成**第二条**（后发起、先收敛）
  gates[1].resolve([project('project-a')]);
  const secondOutcome = await second;
  assert.equal(secondOutcome.ok, true);
  assert.equal(h.snapshotCalls, 0, '第一条仍在途，不许提前建立证据');

  gates[0].resolve([project('project-a')]);
  const firstOutcome = await first;
  assert.equal(firstOutcome.ok, true);
  assert.equal(h.snapshotCalls, 1, '最后收敛的那条核验一次');

  await h.respond();
  assert.equal(h.bridge.pendingOperations(), 0, '两张票都结算了，没有泄漏');
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-I2 复制票据（结构拷贝）不能取得结算资格', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginAdd();
  const forged = { ...ticket } as BusinessTicket;
  const report = await h.coordinator.settleOperation(forged, { verify: true });
  assert.equal(report.status === 'skipped' ? report.why : '', 'unknown-ticket');
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.pendingOperations(), 1, '伪造票据不得改动真正的在途集合');

  // 真票据仍然有效
  const ok = await h.coordinator.settleOperation(ticket, { verify: false });
  assert.equal(ok.status === 'skipped' ? ok.why : '', 'not-requested');
  assert.equal(h.bridge.pendingOperations(), 0);
});

test('T3E4-I3 跨实例票据不能结算本实例的操作', async () => {
  const a = new Harness();
  const b = new Harness();
  const ticket = a.bridge.beginAdd();
  const report = await b.coordinator.settleOperation(ticket, { verify: true });
  assert.equal(report.status === 'skipped' ? report.why : '', 'unknown-ticket');
  assert.equal(a.bridge.pendingOperations(), 1);
  assert.equal(b.snapshotCalls, 0);
});

test('T3E4-I4 旧操作完成不消费新操作票据', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const older = h.bridge.beginAdd();
  const newer = h.bridge.beginRemove('project-a');

  // 旧操作（add）先结算：它只能处理自己的票
  const olderReport = await h.bridge.afterAdd(older, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'cancelled' },
  });
  assert.equal(olderReport.status === 'skipped' ? olderReport.why : '', 'operation-pending');

  // 新操作仍然持有自己的票，可以正常收敛并核验
  h.projects = [project('project-b')];
  const newerRun = h.bridge.afterRemove(newer, {
    projectId: 'project-a',
    result: { kind: 'removed', projectId: 'project-a', configPersisted: true },
    identitySynced: true,
  });
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await newerRun).status, 'verified');
});

test('T3E4-I5 重复结算：同一张票第二次无效，且不影响别人', async () => {
  const h = new Harness();
  const one = h.bridge.beginAdd();
  const two = h.bridge.beginAdd();
  const first = await h.coordinator.settleOperation(one, { verify: false });
  assert.equal(first.status === 'skipped' ? first.why : '', 'not-requested');
  const again = await h.coordinator.settleOperation(one, { verify: true });
  assert.equal(again.status === 'skipped' ? again.why : '', 'duplicate');
  assert.equal(h.snapshotCalls, 0, '重复结算不得发请求');
  assert.equal(h.bridge.pendingOperations(), 1, '另一张票仍在途');
  await h.coordinator.settleOperation(two, { verify: false });
  assert.equal(h.bridge.pendingOperations(), 0);
});

test('T3E4-I6 零提交路径（没领票）不得误消费别人的票据', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const inFlight = h.bridge.beginRemove('project-b');

  // 本地阻断：根本没领票 → afterAdd(undefined) 必须安全返回
  const report = await h.bridge.afterAdd(undefined, {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'unsupported', support: 'demo' },
  });
  assert.equal(report.status === 'skipped' ? report.why : '', 'no-operation');
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.pendingOperations(), 1, '别人的票原封不动');

  // 明确零变更 → 一次恢复性核验
  const run = h.bridge.afterRemove(inFlight, {
    projectId: 'project-b',
    result: { kind: 'failed', message: 'zero change' },
    identitySynced: false,
  });
  assert.equal(h.snapshotCalls, 1, '最后收敛的那个操作拿回核验资格');
  await h.respond();
  await run;
  assert.equal(h.bridge.pendingOperations(), 0);
});

test('T3E4-I7 remove 单飞的多个等待者：只领一张票、只结算一次', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const probe = makeRemover(h);
  const [x, y, z] = await Promise.all([
    probe.action.remove('project-a'),
    probe.action.remove('project-a'),
    probe.action.remove('project-a'),
  ]);
  assert.equal(x.kind, 'removed');
  assert.equal(y.kind, 'removed');
  assert.equal(z.kind, 'removed');
  assert.equal(probe.stats.before, 1, '三个等待者共用一次提交，只领一张票');
  assert.equal(probe.stats.after, 1);
  await h.respond();
  assert.equal(h.snapshotCalls, 1);
  assert.equal(h.bridge.pendingOperations(), 0);
});

/* ================================================================== *
 * J. DR03 · 按代次收敛（含未知结果保护）
 * ================================================================== */

function appliedAdd(projectId = 'project-c'): AddMutationReport {
  return {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'applied', project: project(projectId) },
  };
}

test('T3E4-J1 A 先开始、B 后开始、A 先结束：最后由 B 核验', async () => {
  const h = new Harness();
  const a = h.bridge.beginAdd();
  const b = h.bridge.beginAdd();
  const aReport = await h.bridge.afterAdd(a, appliedAdd());
  assert.equal(aReport.status === 'skipped' ? aReport.why : '', 'operation-pending');
  assert.equal(h.snapshotCalls, 0, '还有同代次的操作在途，谁都不许提前建立证据');

  const bRun = h.bridge.afterAdd(b, appliedAdd());
  assert.equal(h.snapshotCalls, 1, '最后收敛的 B 拿到核验资格');
  await h.respond();
  assert.equal((await bRun).status, 'verified');
});

test('T3E4-J2 A 先开始、B 后开始、B 先结束：不因启动序号丢掉 A', async () => {
  const h = new Harness();
  const a = h.bridge.beginAdd();
  const b = h.bridge.beginAdd();
  // 后发起的 B 先完成
  const bReport = await h.bridge.afterAdd(b, appliedAdd());
  assert.equal(bReport.status === 'skipped' ? bReport.why : '', 'operation-pending');
  assert.equal(h.snapshotCalls, 0);

  // 先发起、后完成的 A 必须仍能核验（DR03 不变量 5）
  const aRun = h.bridge.afterAdd(a, appliedAdd());
  assert.equal(h.snapshotCalls, 1, '不能因为 A 启动更早就机械拒绝它');
  await h.respond();
  const aReport = await aRun;
  assert.equal(aReport.status, 'verified', '逆向完成顺序也必须能恢复核验活性');
});

test('T3E4-J3 A 成功、B 失败：收敛之后仍可核验', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const a = h.bridge.beginRemove('project-a');
  const b = h.bridge.beginRemove('project-b');

  const aReport = await h.bridge.afterRemove(a, {
    projectId: 'project-a',
    result: { kind: 'removed', projectId: 'project-a', configPersisted: true },
    identitySynced: true,
  });
  assert.equal(aReport.status === 'skipped' ? aReport.why : '', 'operation-pending');

  h.projects = [project('project-b')];
  const bRun = h.bridge.afterRemove(b, {
    projectId: 'project-b',
    result: { kind: 'failed', message: 'opId conflict' },
    identitySynced: false,
  });
  assert.equal(h.snapshotCalls, 1, '零变更的失败也能恢复活性');
  await h.respond();
  assert.equal((await bRun).status, 'verified');
});

test('T3E4-J4 A 失败、B 成功：同样收敛', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const a = h.bridge.beginRemove('project-a');
  const b = h.bridge.beginRemove('project-b');

  const aReport = await h.bridge.afterRemove(a, {
    projectId: 'project-a',
    result: { kind: 'failed', message: 'zero change' },
    identitySynced: false,
  });
  assert.equal(aReport.status === 'skipped' ? aReport.why : '', 'operation-pending');

  h.projects = [project('project-b')];
  const bRun = h.bridge.afterRemove(b, {
    projectId: 'project-b',
    result: { kind: 'removed', projectId: 'project-b', configPersisted: true },
    identitySynced: true,
  });
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await bRun).status, 'verified');
});

test('T3E4-J5 A 结果未知、B 取消：B 不得建立证据（未知结果保护）', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const a = h.bridge.beginAdd();
  const b = h.bridge.beginAdd();

  const aReport = await h.bridge.afterAdd(a, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'unknown', message: '连接中断' },
  });
  assert.equal(aReport.status === 'skipped' ? aReport.why : '', 'unconverged');
  assert.equal(addOutcomeUnconverged({
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'unknown', message: 'x' },
  }), true);

  const bRun = h.bridge.afterAdd(b, {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'cancelled' },
  });
  assert.equal(h.snapshotCalls, 0, 'A 的不确定性不能被 B 的"正常恢复资格"掩盖');
  const bReport = await bRun;
  assert.equal(bReport.status === 'skipped' ? bReport.why : '', 'unconverged');
  assert.equal(h.bridge.tainted(), true, '并发批次中未收敛的事实必须被明确记录');
});

test('T3E4-J6 之后新发起的显式 resync：可以清除污染并取得证据', async () => {
  const h = new Harness();
  h.projects = [project('project-a')];
  const a = h.bridge.beginAdd();
  await h.bridge.afterAdd(a, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'unknown', message: 'x' },
  });
  assert.equal(h.bridge.tainted(), true);

  const resync = makeResync(h);
  const outcome = await resync();
  assert.equal(outcome.ok, true);
  assert.equal(h.snapshotCalls, 1, '污染清除之后才允许核验');
  await h.respond();
  assert.equal(h.bridge.tainted(), false);
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-J7 在旧操作尚未收敛时就开始的 resync：不能清除污染', async () => {
  const h = new Harness();
  h.projects = [project('project-a')];
  const older = h.bridge.beginAdd(); // 旧操作（此刻还在途）
  let releaseList: ((v: ProjectSummary[]) => void) | null = null;
  const gated = makeResync(h, {
    listProjects: () => new Promise<ProjectSummary[]>((resolve) => {
      releaseList = resolve;
    }),
  });

  const running = gated(); // 这次 resync 在旧操作收敛**之前**就发起了
  await tick();
  // 旧操作此刻才收敛，且结果未知
  await h.bridge.afterAdd(older, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'unknown', message: 'x' },
  });
  assert.ok(releaseList);
  (releaseList as (v: ProjectSummary[]) => void)([project('project-a')]);
  await running;

  assert.equal(h.snapshotCalls, 0, '开始得太早的重读不能当作消除不确定性的证据');
  assert.equal(h.bridge.tainted(), true);

  // 真正"在污染之后"新发起的 resync 才可以
  const later = makeResync(h);
  assert.equal((await later()).ok, true);
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-J8 当前代次最后一个操作异常退出：不泄漏在途票据', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    bootstrap: async () => {
      throw new Error('host down');
    },
  });
  const result = await adder.add();
  assert.equal(result.kind, 'failed');
  assert.equal(h.bridge.pendingOperations(), 0, '异常路径必须把在途票据还回去');
  assert.equal(h.bridge.tainted(), false, 'bootstrap 失败一个请求都没发，不该污染批次');

  // 之后仍然可以正常核验（没有被"永远在途"卡死）
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '活性没有被破坏');
  await h.respond();
  assert.equal((await running).status, 'verified');
});

test('T3E4-J9 旧代次在途不得阻塞当前代次的正常连接', async () => {
  const h = new Harness();
  const stale = h.bridge.beginAdd();       // 旧代次的操作，永远挂在 Old World 里
  h.epoch += 1;                             // 重连 / 换工作区
  h.workspaceKey = h.freshKey();

  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '旧代次的在途操作不参与当前代次的收敛判定');
  await h.respond();
  assert.equal((await running).status, 'verified');

  // 旧操作迟到收敛：既不核验，也不破坏当前证据
  const late = await h.bridge.afterAdd(stale, appliedAdd());
  assert.equal(late.status === 'skipped' ? late.why : '', 'not-current');
  assert.equal(h.alive().kind, 'trusted');
});

test('T3E4-J10 旧代次完成不得修改当前代次的活动集合', async () => {
  const h = new Harness();
  const old = h.bridge.beginAdd();
  h.epoch += 1;
  const current = h.bridge.beginAdd();
  assert.equal(h.bridge.pendingOperations(), 1, '只统计当前代次');

  await h.bridge.afterAdd(old, appliedAdd());
  assert.equal(h.bridge.pendingOperations(), 1, '旧代次结算不动当前代次的在途集合');
  assert.equal(h.snapshotCalls, 0);

  const run = h.bridge.afterAdd(current, appliedAdd());
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run).status, 'verified');
});

test('T3E4-J11 同类型并发（两个真实 add）：互不消费票据', async () => {
  const h = new Harness();
  h.projects = [project('project-a')];
  const gates: Array<{ resolve: (v: PickQueryOutcome) => void }> = [];
  const adderA = makeAdder(h, {
    queryPick: () => new Promise<PickQueryOutcome>((resolve) => void gates.push({ resolve })),
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => h.freshKey(),
  });
  // 同一个 adder 有单飞，因此用两个实例模拟"两个真实并发调用"
  const adderB = makeAdder(h, {
    queryPick: () => new Promise<PickQueryOutcome>((resolve) => void gates.push({ resolve })),
    listProjects: async () => [project('project-a'), project('project-b'), project('project-c')],
    workspaceKey: async () => h.freshKey(),
  });
  const runA = adderA.add();
  await tick();
  const runB = adderB.add();
  await tick();
  assert.equal(gates.length, 2);
  assert.equal(h.bridge.pendingOperations(), 2);

  gates[0].resolve({ status: 'CANCELLED', httpStatus: 200 });
  await runA;
  assert.equal(h.snapshotCalls, 0, 'B 仍在途');

  gates[1].resolve({ status: 'CANCELLED', httpStatus: 200 });
  await runB;
  assert.equal(h.snapshotCalls, 1, '只有最后收敛的那次核验');
  await h.respond();
  assert.equal(h.bridge.pendingOperations(), 0);
});

/* ================================================================== *
 * K. DR04 · 模式切换归属与统一核验资格
 * ================================================================== */

function modeLoad(over: Partial<ModeSwitchLoad> = {}): ModeSwitchLoad {
  return { committed: true, epoch: null, loaded: false, cancelled: false, ...over };
}

test('T3E4-K1 Demo→Live 加载成功：核验一次', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  h.mode = 'live';
  const own = h.commitMode(ticket);
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const running = h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({ epoch: own, loaded: true }));
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await running)?.status, 'verified');
});

test('T3E4-K2 Demo→Live 列表读取失败（loadWorkspace 返回 null）：不发快照', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  h.mode = 'live';
  // 提交真的发生了（代次已推进并登记），但列表读取失败
  const own = h.commitMode(ticket);
  // 列表读取失败：界面还停在"没有任何成员"的旧结构上
  const running = h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({ epoch: own, loaded: false }));
  assert.equal(h.snapshotCalls, 0, 'status===switched 不等于加载成功');
  const report = await running;
  assert.equal(report?.status === 'skipped' ? report.why : '', 'not-requested');
  assert.equal(h.bridge.tainted(), true, 'Host 已切 live 但我们没看见新结构：本代次不可证');
});

test('T3E4-K3 加载被取消：不发快照', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  h.mode = 'live';
  const own = h.commitMode(ticket);
  h.epoch = own + 1; // 加载期间外部又推进了一次（本代令牌因此被取消）
  const running = h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({
    epoch: own,
    loaded: false,
    cancelled: true,
  }));
  assert.equal(h.snapshotCalls, 0);
  assert.equal((await running)?.status === 'skipped' ? 'skipped' : 'other', 'skipped');
});

test('T3E4-K4 模式切换过程中发生新的工作区代次：旧事务不得核验', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  h.mode = 'live';
  /** 本次事务**合法提交**会推进到这一代（它自己真实登记过的终态归属）。 */
  const ownEpoch = h.commitMode(ticket);
  h.epoch = ownEpoch + 1; // 提交之后又被别的连接推进了一代（迟到完成）
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const running = h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({
    epoch: ownEpoch,
    loaded: true,
  }));
  assert.equal(h.snapshotCalls, 0, '迟到的模式事务不归属当前代次');
  assert.equal((await running)?.status === 'skipped' ? 'skipped' : 'other', 'skipped');
});

test('T3E4-K5 模式中止时有其他当前业务在途：不核验', async () => {
  const h = new Harness();
  await h.markVerified();
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  const addTicket = h.bridge.beginAdd(); // 中止收尾期间又有业务在途

  const running = h.bridge.afterModeSwitch(ticket, 'live', 'aborted', modeLoad());
  assert.equal(h.snapshotCalls, 1, '有在途业务时不许建立证据');
  const report = await running;
  assert.equal(report?.status === 'skipped' ? report.why : '', 'operation-pending');

  // 在途业务收敛之后，活性恢复
  const addRun = h.bridge.afterAdd(addTicket, {
    projectsSynced: false,
    rootSynced: false,
    identitySynced: false,
    result: { kind: 'cancelled' },
  });
  assert.equal(h.snapshotCalls, 2, '最后一个收敛的操作核验');
  await h.respond();
  assert.equal((await addRun).status, 'verified');
});

test('T3E4-K6 模式中止后重新核验恢复活性（且不恢复旧 verified）', async () => {
  const h = new Harness();
  await h.markVerified();
  h.epoch += 1;
  const ticket = h.bridge.beginModeSwitch();
  assert.equal(h.bridge.verifiedForWrite(), null, '中止之前旧证据已经作废');

  const running = h.bridge.afterModeSwitch(ticket, 'live', 'aborted', modeLoad());
  assert.equal(h.snapshotCalls, 2);
  await h.respond();
  assert.equal((await running)?.status, 'verified');
  assert.notEqual(h.bridge.verifiedForWrite(), null);
});

test('T3E4-K7 verifyNow 不得绕开在途业务限制', async () => {
  const h = new Harness();
  await h.markVerified();
  const ticket = h.bridge.beginAdd();
  const report = await h.coordinator.verifyNow();
  assert.equal(report.status === 'skipped' ? report.why : '', 'operation-pending');
  assert.equal(h.snapshotCalls, 1, 'verifyNow 也不能提前建立证据');
  await h.coordinator.settleOperation(ticket, { verify: false });
});

test('T3E4-K8 被拒绝的模式切换（blocked）：零失效、零请求', async () => {
  const h = new Harness();
  await h.markVerified();
  assert.notEqual(h.bridge.verifiedForWrite(), null);
  const report = await h.bridge.afterModeSwitch(null, 'demo', 'blocked', modeLoad({ committed: false }));
  assert.equal(report, null);
  assert.equal(h.snapshotCalls, 1, 'blocked 路径一条请求都不发');
  assert.notEqual(h.bridge.verifiedForWrite(), null, 'blocked 也不制造失效');
});

test('T3E4-K9 Live→Demo→Live ABA：旧证据不复活', async () => {
  const h = new Harness();
  await h.markVerified();
  const key = h.workspaceKey;

  h.epoch += 1;
  const down = h.bridge.beginModeSwitch();
  h.mode = 'demo';
  await h.bridge.afterModeSwitch(down, 'demo', 'switched', modeLoad());

  h.epoch += 1;
  const up = h.bridge.beginModeSwitch();
  h.mode = 'live';
  const ownEpoch = h.commitMode(up);
  h.workspaceKey = key;
  h.projects = [project('project-a')];
  assert.equal(h.bridge.verifiedForWrite(), null, '同一个 key 也不得复活');
  const running = h.bridge.afterModeSwitch(up, 'live', 'switched', modeLoad({
    epoch: ownEpoch,
    loaded: true,
  }));
  assert.equal(h.snapshotCalls, 2);
  await h.respond();
  assert.equal((await running)?.status, 'verified');
});

test('T3E4-K10 旧模式事务迟到完成：不得用当前归属顶替原操作归属', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch += 1;
  const oldTicket = h.bridge.beginModeSwitch(); // 旧的模式事务
  /** 旧事务**合法提交**会推进到这一代。 */
  const ownEpoch = h.epoch + 1;
  h.epoch = ownEpoch + 1;                        // 期间又发生了新的代次推进
  h.mode = 'live';
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  // 旧事务迟到完成，声称自己加载到了**它自己**那一代（而不是当前这一代）
  const report = await h.bridge.afterModeSwitch(oldTicket, 'live', 'switched', modeLoad({
    epoch: ownEpoch,
    loaded: true,
  }));
  assert.equal(report?.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.snapshotCalls, 0, '不能借"当前归属"给旧事务重新发资格');
});

/* ================================================================== *
 * L. DR05 · 真实根层同步结果
 * ================================================================== */

test('T3E4-L1 根层返回 failed（不抛异常）：rootSynced 必须为 false', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => h.freshKey(),
    loadRoot: async () => 'failed',
  });
  const result = await adder.add();
  assert.equal(result.kind, 'applied', '既有用户可见语义不变');
  const report = h.addReports[h.addReports.length - 1];
  assert.ok(report);
  assert.equal(report.rootSynced, false, '没抛异常不等于根层已落地');
  assert.equal(shouldVerifyAfterAdd(report), false);
  assert.equal(h.snapshotCalls, 0, '同步不完整不得建立证据');
  assert.equal(addOutcomeUnconverged(report), true, '结构变了而我们没看全 → 记未收敛');
});

test('T3E4-L2 rejected / changed / stale 都不算根层同步成功', async () => {
  for (const outcome of ['rejected', 'changed', 'stale', 'skipped-inflight'] as const) {
    const h = new Harness();
    const adder = makeAdder(h, {
      listProjects: async () => [project('project-a'), project('project-b')],
      workspaceKey: async () => h.freshKey(),
      loadRoot: async () => outcome,
    });
    await adder.add();
    const report = h.addReports[h.addReports.length - 1];
    assert.ok(report);
    assert.equal(report.rootSynced, false, `${outcome} 不是"根层已落到界面"`);
    assert.equal(h.snapshotCalls, 0);
    assert.equal(rootLandingSucceeded(outcome), false);
  }
});

test('T3E4-L3 根层返回 applied：三事实齐备才核验', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => h.freshKey(),
    loadRoot: async () => 'applied',
  });
  await adder.add();
  const report = h.addReports[h.addReports.length - 1];
  assert.ok(report);
  assert.equal(report.rootSynced, true);
  assert.equal(shouldVerifyAfterAdd(report), true);
  assert.equal(h.snapshotCalls, 1);
});

test('T3E4-L4 兼容端口返回 void：按既有语义视为成功', async () => {
  const h = new Harness();
  const adder = makeAdder(h, {
    listProjects: async () => [project('project-a'), project('project-b')],
    workspaceKey: async () => h.freshKey(),
    loadRoot: async () => {},
  });
  await adder.add();
  const report = h.addReports[h.addReports.length - 1];
  assert.ok(report);
  assert.equal(report.rootSynced, true);
  assert.equal(rootLandingSucceeded(undefined), true);
});

test('T3E4-L5 先加载根层、后更新摘要的顺序不变', async () => {
  const h = new Harness();
  const order: string[] = [];
  const adder = makeAdder(h, {
    listProjects: async () => {
      order.push('list');
      return [project('project-a'), project('project-b')];
    },
    loadRoot: async () => {
      order.push('root');
      return 'applied';
    },
    workspaceKey: async () => {
      order.push('key');
      return h.freshKey();
    },
  });
  await adder.add();
  assert.deepEqual(order, ['list', 'root', 'key'], '顺序不可交换（否则根层票据会过期）');
});

/* ================================================================== *
 * M. DR06 · 关键失效点、ABA、写入活性与生命周期
 * ================================================================== */

test('T3E4-M1 SET_PROJECTS 成员变化：落地时同步作废（不等下一次写入）', async () => {
  const h = new Harness();
  await h.markVerified();
  assert.notEqual(h.bridge.verifiedForWrite(), null);
  // 适配器：状态落地之后按新归属复核
  h.projects = [project('project-a'), project('project-b')];
  h.bridge.reconcile();
  assert.equal(h.bridge.verifiedForWrite(), null, '成员集合真变了就必须当场作废');
});

test('T3E4-M2 成员 A→B→A（中间没有写入）：旧证据不得自行复活', async () => {
  const h = new Harness();
  await h.markVerified();
  h.projects = [project('project-b')];
  h.bridge.reconcile(); // 中间态：A 被换成 B
  h.projects = [project('project-a')];
  h.bridge.reconcile(); // 又换回 A
  assert.equal(h.bridge.verifiedForWrite(), null, 'ABA 之后不得复活');
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-M3 摘要 K1→K2→K1（中间没有写入）：旧证据不得复活', async () => {
  const h = new Harness();
  const k1 = h.workspaceKey as string;
  await h.markVerified();
  h.applyKey(h.freshKey());
  h.bridge.reconcile();
  h.applyKey(k1);
  h.bridge.reconcile();
  assert.equal(h.bridge.verifiedForWrite(), null, 'key 回到原值也不得复活');
});

test('T3E4-M4 identityPending true→false：旧证据不得复活', async () => {
  const h = new Harness();
  await h.markVerified();
  h.gate.holdIdentity();
  h.bridge.reconcileIdentity(); // Provider 在 holdIdentity 之后同步复核
  h.gate.releaseIdentity();
  assert.equal(h.bridge.verifiedForWrite(), null, '身份窗口开合一次就足以作废旧证据');
});

test('T3E4-M5 排序与 READY↔UNAVAILABLE 不作废证据', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  await h.markVerified();
  h.projects = [project('project-b', 'UNAVAILABLE'), project('project-a', 'READY')]; // 顺序 + 状态变化
  h.bridge.reconcile();
  assert.notEqual(h.bridge.verifiedForWrite(), null, '顺序与可用性都不是成员变更');
});

test('T3E4-M6 布局排程与标记证据相互独立（快照失败不取消合法布局保存）', async () => {
  const h = new Harness();
  const revision = createWorkspaceKeyRevision();
  let layoutSchedules = 0;
  const gate = h.gate;
  const applier = createWorkspaceKeyApplier({
    revision,
    gate,
    setKey: (key) => {
      h.workspaceKey = key;
    },
    schedule: () => {
      layoutSchedules += 1;
    },
  });

  // 连接：快照失败 → 没有任何成员证据
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  await h.fail(new Error('network down'));
  await running;
  assert.equal(h.snapshotCalls, 1);
  assert.equal(h.bridge.verifiedForWrite(), null, '前提：证据为 unknown');

  // 摘要落地是**独立**的合法状态转移：布局保存照样要被排程
  const settled = applier.apply(h.freshKey());
  assert.equal(settled, 'released');
  assert.equal(layoutSchedules, 1, '布局排程不得依赖可信成员核验成功');
  assert.equal(h.scheduleCount, 0, '这里只有布局通道：核验通道一次都没排程');

  // V1 布局仍然可以序列化（G 项严格布局保护不因为证据缺失而扩大拦截）
  assert.notEqual(
    serializeWorkspaceForWrite(h.marksState(), { workspaceKey: h.workspaceKey, carryOver: [] }),
    null,
  );
});

test('T3E4-M7 证据成功登记后：项目级标记恢复写入资格', async () => {
  const h = new Harness();
  h.projects = [project('project-a'), project('project-b')];
  const key = h.workspaceKey as string;
  const storage = new MemStorage();
  seedMarks(storage, key, [
    { projectId: 'project-a', path: 'a.md' },
  ], ['project-a', 'project-b']);

  assert.equal(h.alive().kind, 'unknown', '登记之前：标记不写');
  await h.markVerified();
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  const report = writeMarksIfAllowed(
    { mode: 'live', workspaceKey: key, workspaceMode: 'multi', tabs: [] },
    hintPort([{ workspaceKey: key, tabs: [hint('project-a', 'a.md')] }]),
    { storage, alive },
  );
  assert.notEqual(report.status, 'alive-unknown', '证据登记之后必须恢复写入资格');
});

test('T3E4-M8 Provider 卸载后：旧结果不产生证据、不排程；重新挂载后恢复', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const running = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1);

  h.bridge.dispose();
  await h.respond();
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.bridge.state().kind, 'unknown', '卸载之后登记不出证据');
  assert.equal(h.scheduleCount, 0, '也不得为已经死掉的自动保存实例排程');

  // StrictMode 的"卸载 → 挂载"：attach 之后恢复活性
  h.bridge.attach();
  const again = h.bridge.beginConnect();
  const againRun = h.bridge.settleConnect(again, { workspaceMode: 'multi' });
  await h.respond();
  assert.equal((await againRun).status, 'verified');
});

test('T3E4-M9 dispose 之后的在途业务票据不得再生效', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginAdd();
  h.bridge.dispose();
  const report = await h.bridge.afterAdd(ticket, appliedAdd());
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.snapshotCalls, 0);
  assert.equal(h.bridge.pendingOperations(), 0, 'dispose 清空在途集合');

  h.bridge.attach();
  const fresh = h.bridge.beginAdd();
  const run = h.bridge.afterAdd(fresh, appliedAdd());
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run).status, 'verified');
});

test('T3E4-M10 代次推进不解除污染：只有完整重读能清除（R3-02 契约）', async () => {
  const h = new Harness();
  const a = h.bridge.beginAdd();
  await h.bridge.afterAdd(a, {
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    result: { kind: 'unknown', message: 'x' },
  });
  assert.equal(h.bridge.tainted(), true);
  h.epoch += 1; // 只是一次加载代次推进，**没有**任何一次完整重读
  assert.equal(
    h.bridge.tainted(),
    true,
    '代次推进本身不是"Host 未知操作已经收敛"的证据（R3-02；旧契约为 false，本轮反转）',
  );

  const ticket = h.bridge.beginResync();
  const run = h.bridge.afterResync(ticket, resyncReport());
  assert.equal(h.bridge.tainted(), false, '完整重读才解除');
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run).status, 'verified');
});

/* ================================================================== *
 * N. 模式切换的真实归属（R2 / F03）
 * ================================================================== */

function resyncReport(over: Partial<ResyncMutationReport> = {}): ResyncMutationReport {
  return {
    projectsSynced: true,
    rootsSynced: true,
    identitySynced: true,
    result: { ok: true, projects: [project('project-a')] },
    ...over,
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

test('T3E4-N1 阶段代次在 start 之后立即固定，外部推进会取消本次加载', () => {
  const load = createLoadEpoch();
  load.start(); // 1
  const stage = openModeSwitchStage(load); // start → 2
  assert.equal(stage.epoch, 2, '必须是 start 之后那一代');
  load.start(); // 3 —— 加载期间外部又推进一代
  assert.equal(stage.cancelled(), true, '本代令牌已经过期');
  const finished = stage.finish(true);
  assert.equal(finished.epoch, 2, '不得跟着当前代次走');
  assert.equal(finished.cancelled, true);
  assert.equal(finished.committed, true);
});

test('T3E4-N2 合法阶段推进（租约 → 提交）仍然可以核验一次', async () => {
  const h = new Harness();
  h.epoch = 2;
  const ticket = h.bridge.beginModeSwitch(); // 租约：epoch 2
  // 提交：`loadEpoch.start()` → 3，并在同一拍登记成本次事务的合法阶段
  assert.equal(h.commitMode(ticket), 3);
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const run = h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({ epoch: 3, loaded: true }));
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run)?.status, 'verified');
});

test('T3E4-N3 加载期间外部推进代次：不发快照、也不污染新代次', async () => {
  const load = createLoadEpoch();
  load.start(); // 1
  const h = new Harness();
  h.epoch = load.current();
  const ticket = h.bridge.beginModeSwitch(); // 租约 epoch 1
  const stage = openModeSwitchStage(load);   // start → 2（本次提交的代次）
  h.epoch = stage.epoch;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  load.start(); // 3 —— 外部（新连接 / 另一次切换）在加载期间推进
  h.epoch = load.current();
  const finished = stage.finish(true);
  assert.equal(finished.cancelled, true);

  const report = await h.bridge.afterModeSwitch(ticket, 'live', 'switched', finished);
  assert.equal(h.snapshotCalls, 0, '过期事务不得发快照');
  assert.equal(report?.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.bridge.tainted(), false, '过期事务也不得污染新代次');
  assert.equal(h.bridge.pendingOperations(), 0);
});

test('T3E4-N4 旧 Demo 终态不得清除新 Live 证据', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch = 2;
  const stale = h.bridge.beginModeSwitch(); // 旧事务（Demo 租约，epoch 2）
  // 外部把它推进到第 4 代并建立了真实证据
  h.mode = 'live';
  h.epoch = 4;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  await h.markVerified();
  const before = h.snapshotCalls;

  await h.bridge.afterModeSwitch(stale, 'demo', 'switched', modeLoad());
  assert.equal(h.bridge.state().kind, 'verified', '新证据必须保持');
  assert.equal(h.snapshotCalls, before, '旧终态不得发请求');
  assert.equal(h.bridge.pendingOperations(), 0, '旧票据被摘掉');
});

test('T3E4-N5 旧 Demo 终态不得改写当前可信状态', async () => {
  const h = new Harness();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  h.epoch = 2;
  const stale = h.bridge.beginModeSwitch(); // 租约阶段已作废 → unknown/stale
  const before = h.bridge.state();
  assert.equal(before.kind === 'unknown' ? before.reason : '', 'stale');

  h.mode = 'live';
  h.epoch = 3;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  await h.bridge.afterModeSwitch(stale, 'demo', 'switched', modeLoad());
  const after = h.bridge.state();
  assert.equal(after.kind, 'unknown');
  assert.equal(after.kind === 'unknown' ? after.reason : '', 'stale', '迟到的旧终态一个字段都不许改');
});

test('T3E4-N6 旧 switch-mode 票据不阻塞新代次核验', async () => {
  const h = new Harness();
  h.epoch = 5;
  const stale = h.bridge.beginModeSwitch(); // 永远不结算的旧模式事务
  h.epoch = 7;                               // 外部已推进两代
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  assert.equal(h.bridge.pendingOperations(), 0, '超出合法阶段范围的模式票据不再计入在途');

  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '新代次照常核验');
  await h.respond();
  assert.equal((await run).status, 'verified');
  void stale;
});

test('T3E4-N7 事务异常必须释放本次业务票据', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginModeSwitch();
  assert.equal(h.bridge.pendingOperations(), 1);
  const report = await h.bridge.afterModeSwitch(ticket, h.mode, 'failed', modeLoad());
  assert.equal(report?.status === 'skipped' ? report.why : '', 'not-requested');
  assert.equal(h.bridge.pendingOperations(), 0, '异常终态不得留下永久在途票据');
  assert.equal(h.snapshotCalls, 0, '异常终态下不核验');
});

test('T3E4-N8 旧模式票据 E 与只推进一代的新连接 E+1 不混淆（R3-01）', async () => {
  const h = new Harness();
  h.epoch = 5;
  const stale = h.bridge.beginModeSwitch(); // 从未登记任何阶段
  h.epoch = 6;                               // 一条**新连接**推进了一代
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  assert.equal(h.bridge.pendingOperations(), 0, 'E+1 不相邻即归属：旧事务从未登记第 6 代');

  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '新代次照常核验');
  await h.respond();
  assert.equal((await run).status, 'verified');
  void stale;
});

test('T3E4-N9 合法提交之后、加载期间仍被视为在途（R3-01）', async () => {
  const h = new Harness();
  h.epoch = 5;
  const ticket = h.bridge.beginModeSwitch();
  h.epoch = 6;
  assert.equal(h.bridge.claimModeStage(ticket, 6), true, '本次事务真实领取了第 6 代');
  assert.equal(h.bridge.pendingOperations(), 1, '登记过的代次照旧算在途');

  const other = h.bridge.beginConnect();
  const report = await h.bridge.settleConnect(other, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 0, '模式加载尚未收敛，不得提前建立证据');
  assert.equal(report.status === 'skipped' ? report.why : '', 'operation-pending');
});

test('T3E4-N10 未经阶段登记的终态不能凭 epoch+1 取得资格（R3-01）', async () => {
  const h = new Harness();
  h.epoch = 5;
  const ticket = h.bridge.beginModeSwitch();
  h.epoch = 6; // 外部推进：本次事务**没有**认领这一代
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];

  const report = await h.bridge.afterModeSwitch(
    ticket,
    'live',
    'switched',
    modeLoad({ epoch: 6, loaded: true }),
  );
  assert.equal(report?.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.snapshotCalls, 0, '不是当前归属：一个请求都不发');
  assert.equal(h.bridge.state().kind, 'unknown', '也不得改写当前可信状态');
});

test('T3E4-N12 openModeSwitchStage 的 claim 钩子：把真实领取的代次交给本次事务', () => {
  const load = createLoadEpoch();
  load.start(); // 1（租约）
  const claimed: number[] = [];
  const stage = openModeSwitchStage(load, {
    claim: (epoch) => {
      claimed.push(epoch);
      return true;
    },
  });
  assert.equal(stage.epoch, 2);
  assert.deepEqual(claimed, [2], 'claim 必须收到 start() 之后立刻读到的那一代');
  assert.equal(stage.owned, true);

  const rejected = openModeSwitchStage(load, { claim: () => false });
  assert.equal(rejected.owned, false, '登记被拒时如实反映（结算侧仍会判 not-current）');
});

test('T3E4-N11 claimStage 只接受"模式切换 · 发起代次 + 1 · 当前代次"', () => {
  const h = new Harness();
  h.epoch = 5;
  const add = h.bridge.beginAdd();
  assert.equal(h.bridge.claimModeStage(add, 6), false, '普通业务不推进代次');
  const mode = h.bridge.beginModeSwitch();
  assert.equal(h.bridge.claimModeStage(mode, 7), false, '一次切换最多推进一代');
  assert.equal(h.bridge.claimModeStage(mode, 6), false, '还没推进就不算领取（当前仍是第 5 代）');
  h.epoch = 6;
  assert.equal(h.bridge.claimModeStage(mode, 6), true);
  assert.equal(h.bridge.claimModeStage(null, 6), false, '没有票据就没有阶段');
});

/* ================================================================== *
 * O. 生命周期代数隔离（R2 / F04）
 * ================================================================== */

test('T3E4-O1 dispose→attach 之后上一生命周期的业务票据永久失效', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginAdd();
  h.bridge.dispose();
  h.bridge.attach();
  const running = h.bridge.afterAdd(ticket, appliedAdd());
  // 先断言"到底有没有发请求"，再等结论：否则旧实现会把用例挂住而不是判错
  await tick();
  assert.equal(h.snapshotCalls, 0, '不得发快照');
  assert.equal(h.bridge.pendingOperations(), 0, '不得污染当前在途集合');
  const report = await running;
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.bridge.verifiedForWrite(), null, '不得建立证据');
  assert.equal(h.scheduleCount, 0, '不得为重新激活的实例排程');
});

test('T3E4-O2 attach 之后才回来的旧快照不得登记', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1);
  h.bridge.dispose();
  h.bridge.attach(); // StrictMode 的重新挂载
  await h.respond();
  const report = await run;
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.bridge.verifiedForWrite(), null, '旧响应一个字段都不许登记');
  assert.equal(h.scheduleCount, 0);
});

test('T3E4-O3 attach 之后旧快照失败也不得改写状态', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  h.bridge.dispose();
  h.bridge.attach();
  await h.fail(new Error('snapshot down'));
  const report = await run;
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.bridge.state().kind, 'unknown');
});

test('T3E4-O4 attach 之后的新业务可以正常建立证据', async () => {
  const h = new Harness();
  h.bridge.dispose();
  h.bridge.attach();
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1, '新生命周期的业务照常核验');
  await h.respond();
  assert.equal((await run).status, 'verified');
  assert.equal(h.bridge.verifiedForWrite() !== null, true);
});

test('T3E4-O5 已销毁的实例不接收新的有效业务操作', async () => {
  const h = new Harness();
  h.bridge.dispose();
  const ticket = h.bridge.beginAdd(); // 票据照样返回（调用方 finally 有东西可交）
  assert.equal(h.bridge.pendingOperations(), 0, '不进入活动集合');
  const report = await h.bridge.afterAdd(ticket, appliedAdd());
  assert.equal(report.status === 'skipped' ? report.why : '', 'disposed');
  assert.equal(h.snapshotCalls, 0);
});

/* ================================================================== *
 * P. 未知污染的保守边界（R2 / F05）
 * ================================================================== */

test('T3E4-P1 unknown 之后一次完整 resync 可以恢复活性', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  assert.equal(h.bridge.tainted(), true);

  const ticket = h.bridge.beginResync();
  const run = h.bridge.afterResync(ticket, resyncReport());
  assert.equal(h.bridge.tainted(), false, '完整成功才解除');
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run).status, 'verified');
});

test('T3E4-P2 列表成功、根层失败不解除污染', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  const ticket = h.bridge.beginResync();
  const running = h.bridge.afterResync(ticket, resyncReport({ rootsSynced: false }));
  // 先看"有没有解除保护 / 有没有发请求"，再等结论：旧实现会把用例挂住而不是判错
  await tick();
  assert.equal(h.bridge.tainted(), true, '没补齐根层就没有看见完整结构');
  assert.equal(h.snapshotCalls, 0, '不得核验');
  await running;
});

test('T3E4-P3 列表成功、摘要失败不解除污染', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  const ticket = h.bridge.beginResync();
  await h.bridge.afterResync(ticket, resyncReport({ identitySynced: false }));
  assert.equal(h.bridge.tainted(), true);
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-P4 被取消的重读不解除污染', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());

  const ticket = h.coordinator.beginOperation('resync');
  const report = await h.coordinator.settleOperation(ticket, {
    verify: true,
    rebuild: true,
    cancelled: () => true,
  });
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.bridge.tainted(), true, '取消检查之前不得清除污染');
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-P5 重读发起之后才产生的未知结果不解除污染', async () => {
  const h = new Harness();
  const first = h.bridge.beginAdd();
  await h.bridge.afterAdd(first, unknownAdd());
  const resync = h.bridge.beginResync(); // 在污染之后发起，但读的期间又出了新的未知
  const second = h.bridge.beginAdd();
  await h.bridge.afterAdd(second, unknownAdd());
  await h.bridge.afterResync(resync, resyncReport());
  assert.equal(h.bridge.tainted(), true, '更晚的不确定性不让这次重读"追溯生效"');
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-P6 失败重读之后，另一个零变更操作不得掩盖原污染', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  const bad = h.bridge.beginResync();
  await h.bridge.afterResync(bad, resyncReport({ projectsSynced: false, rootsSynced: false, identitySynced: false, result: { ok: false, message: '读不动' } }));
  assert.equal(h.bridge.tainted(), true);

  const noop = h.bridge.beginResync();
  await h.bridge.afterResync(noop, resyncReport({ result: { ok: false, message: '零变更' } }));
  assert.equal(h.bridge.tainted(), true, '零变更不是完整重读');
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-P7 两个完整成功操作反向结束仍保留正常活性', async () => {
  const h = new Harness();
  const a = h.bridge.beginResync();
  const b = h.bridge.beginResync();
  const aRun = h.bridge.afterResync(a, resyncReport());
  assert.equal(h.snapshotCalls, 0, '还有同代次在途');
  assert.equal((await aRun).status === 'skipped' ? 'skipped' : 'other', 'skipped');
  const bRun = h.bridge.afterResync(b, resyncReport());
  assert.equal(h.snapshotCalls, 1, '最后收敛的那个核验');
  await h.respond();
  assert.equal((await bRun).status, 'verified');
});

test('T3E4-P8 Legacy 连接不清除污染（它没有读过成员集合）', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  h.workspaceMode = 'legacy';
  const ticket = h.bridge.beginConnect();
  const report = await h.bridge.settleConnect(ticket, { workspaceMode: 'legacy' });
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-requested');
  assert.equal(h.bridge.tainted(), true, 'Legacy 没有读过成员集合，不能清除污染');
  assert.equal(h.snapshotCalls, 0);
});

test('T3E4-P9 身份待同步时不清除污染', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  h.gate.holdIdentity();
  const ticket = h.bridge.beginResync();
  const report = await h.bridge.afterResync(ticket, resyncReport());
  assert.equal(report.status === 'skipped' ? report.why : '', 'identity-pending');
  assert.equal(h.bridge.tainted(), true);
  assert.equal(h.snapshotCalls, 0);
  h.gate.releaseIdentity();
});

test('T3E4-P10 unknown → 模式租约 → 中止：仍不可证（R3-02）', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());

  h.epoch += 1; // 租约（`loadEpoch.cancel()` 会推进一代）
  const lease = h.bridge.beginModeSwitch();
  const aborted = h.bridge.afterModeSwitch(lease, 'live', 'aborted', modeLoad());
  // 先看"中止有没有开核验"，再等结论：否则变异会把这个用例挂住而不是判错
  await tick();
  const requestedByAbort = h.snapshotCalls > 0;
  if (requestedByAbort) await h.respond();
  await aborted;
  assert.equal(requestedByAbort, false, '中止终态在污染未消除时不得建立证据');
  assert.equal(h.bridge.tainted(), true, '中止之后仍在原工作区：不确定性没有消除');

  const run = h.coordinator.verifyNow();
  // 先看"到底有没有发请求"，再等结论：否则变异会把这个用例挂住而不是判错
  await tick();
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  const report = await run;
  assert.equal(requested, false, '污染仍在：不得核验');
  assert.equal(report.status === 'skipped' ? report.why : '', 'unconverged');
});

test('T3E4-P11 unknown → 连接失败：仍不可证（R3-02）', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());

  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  const connectReport = await h.bridge.settleConnect(ticket, null);
  assert.equal(connectReport.status === 'skipped' ? connectReport.why : '', 'not-requested');
  assert.equal(h.bridge.tainted(), true, '连不上什么都没读到');

  const run = h.coordinator.verifyNow();
  await tick();
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  const report = await run;
  assert.equal(requested, false, '污染仍在：不得核验');
  assert.equal(report.status === 'skipped' ? report.why : '', 'unconverged');
});

test('T3E4-P12 unknown → Live 加载失败：仍不可证（R3-02）', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());

  h.epoch = 5;
  const ticket = h.bridge.beginModeSwitch();
  h.epoch = 6;
  assert.equal(h.bridge.claimModeStage(ticket, 6), true);
  await h.bridge.afterModeSwitch(ticket, 'live', 'switched', modeLoad({ epoch: 6, loaded: false }));

  assert.equal(h.bridge.tainted(), true, 'Host 已经切到 live 但我们没看见新结构');
  const run = h.coordinator.verifyNow();
  await tick();
  const requested = h.snapshotCalls > 0;
  if (requested) await h.respond();
  const report = await run;
  assert.equal(requested, false, '污染仍在：不得核验');
  assert.equal(report.status === 'skipped' ? report.why : '', 'unconverged');
});

test('T3E4-P13 unknown → 完整连接成功：可以重新核验（R3-02）', async () => {
  const h = new Harness();
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());

  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.bridge.tainted(), false, '完整重读才解除');
  assert.equal(h.snapshotCalls, 1);
  await h.respond();
  assert.equal((await run).status, 'verified');
});

test('T3E4-P14 完整重读之后，旧代次操作迟到不得再污染新工作区（R3-02）', async () => {
  const h = new Harness();
  const stale = h.bridge.beginAdd(); // 旧代次的操作，一直没收敛
  const unknown = h.bridge.beginAdd();
  await h.bridge.afterAdd(unknown, unknownAdd());
  assert.equal(h.bridge.tainted(), true);

  h.epoch += 1;
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.bridge.tainted(), false);
  await h.respond();
  assert.equal((await run).status, 'verified');

  // 旧代次的完成结果现在才回来：不得覆盖新证据，也不得重新污染
  const late = await h.bridge.afterAdd(stale, unknownAdd());
  assert.equal(late.status === 'skipped' ? late.why : '', 'not-current');
  assert.equal(h.bridge.tainted(), false, '旧代次结果无权改动新工作区的不确定性记录');
  assert.equal(h.bridge.state().kind, 'verified', '新证据保持');
});

/* ================================================================== *
 * Q. 重命名的归属（R2 / F06）
 * ================================================================== */

test('T3E4-Q1 同名重命名没有真实请求：不失效、不核验', () => {
  const origin = { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 3 };
  assert.equal(
    shouldInvalidateAfterRename({
      outcome: { status: 'APPLIED', project: project('project-a') },
      origin: null, // 根本没调用端口
      current: origin,
    }),
    false,
  );
});

test('T3E4-Q2 当前工作区真实 APPLIED：失效并重新核验', () => {
  const origin = { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 3 };
  assert.equal(
    shouldInvalidateAfterRename({
      outcome: { status: 'APPLIED', project: project('project-a') },
      origin,
      current: origin,
    }),
    true,
  );
});

test('T3E4-Q3 旧工作区的 APPLIED 不得作废当前证据', () => {
  const origin = { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 3 };
  for (const current of [
    { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 4 },
    { mode: 'live' as const, workspaceKey: hexKey(2), epoch: 3 },
    { mode: 'demo' as const, workspaceKey: null, epoch: 3 },
  ]) {
    assert.equal(
      shouldInvalidateAfterRename({
        outcome: { status: 'APPLIED', project: project('project-a') },
        origin,
        current,
      }),
      false,
    );
  }
});

test('T3E4-Q4 回填 stale 但 Host 已应用：仍然失效（不能丢掉所有 stale）', () => {
  const origin = { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 3 };
  const result = {
    outcome: { status: 'APPLIED' as const, project: project('project-a') },
    backfill: 'stale' as const,
    backfillProblem: '该项目的名称已被其他操作修改，本次结果没有覆盖它',
  };
  assert.equal(
    shouldInvalidateAfterRename({ outcome: result.outcome, origin, current: origin }),
    true,
    'Host 的结构修订号确实涨了：不失效会让标记停在 unknown',
  );
});

test('T3E4-Q5 被拒绝的重命名不失效', () => {
  const origin = { mode: 'live' as const, workspaceKey: hexKey(1), epoch: 3 };
  assert.equal(
    shouldInvalidateAfterRename({
      outcome: {
        status: 'REJECTED',
        errorCode: 'ERR_COMMAND_INVALID',
        message: '名称不合法',
        httpStatus: 400,
      },
      origin,
      current: origin,
    }),
    false,
  );
});

test('T3E4-Q6 桥接层收到过期发起归属：一个字段都不改', async () => {
  const h = new Harness();
  await h.markVerified();
  const before = h.snapshotCalls;
  const report = await h.bridge.afterRename({
    mode: 'live',
    workspaceKey: h.workspaceKey,
    epoch: h.epoch + 1, // 迟到结果：发起时代次不是现在这一代
  });
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.bridge.state().kind, 'verified', '当前证据必须保持');
  assert.equal(h.snapshotCalls, before, '也不得发请求');
});

test('T3E4-Q7 当前归属的重命名：作废旧证据并立刻重验', async () => {
  const h = new Harness();
  await h.markVerified();
  const before = h.snapshotCalls;
  const run = h.bridge.afterRename({
    mode: 'live',
    workspaceKey: h.workspaceKey,
    epoch: h.epoch,
  });
  assert.equal(h.snapshotCalls, before + 1, '立刻做一次新核验');
  assert.equal(h.bridge.state().kind, 'unknown', '旧证据已经在发起时作废');
  await h.respond();
  assert.equal((await run).status, 'verified');
});

test('T3E4-Q8 重命名跨 dispose→attach：不失效、不核验（R3-03）', async () => {
  const h = new Harness();
  await h.markVerified();
  const origin = h.bridge.captureOwnership();
  h.bridge.dispose();
  h.bridge.attach();

  const before = h.snapshotCalls;
  const schedulesBefore = h.scheduleCount;
  const stateBefore = h.bridge.state();
  const run = h.bridge.afterRename(origin);
  // 先断言"有没有开新快照"，再等结论：否则旧实现会把用例挂住而不是判错
  await tick();
  const requested = h.snapshotCalls > before;
  if (requested) await h.respond();
  const report = await run;
  assert.equal(requested, false, '上一生命周期的 APPLIED 不得开启新快照');
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-current');
  assert.equal(h.bridge.state().kind, stateBefore.kind, '也不得再改一次当前状态');
  assert.equal(h.scheduleCount, schedulesBefore, '更不得替新实例排程');
});

test('T3E4-Q9 新生命周期的重命名照常失效并重验（R3-03）', async () => {
  const h = new Harness();
  await h.markVerified();
  h.bridge.dispose();
  h.bridge.attach();
  await h.markVerified(); // 新生命周期自己的证据

  const before = h.snapshotCalls;
  const run = h.bridge.afterRename(h.bridge.captureOwnership());
  assert.equal(h.snapshotCalls, before + 1, '当前生命周期的 APPLIED 照常重验');
  await h.respond();
  assert.equal((await run).status, 'verified');
});

/* ================================================================== *
 * R. 连接成功后的独立布局排程（R2 / F10）
 * ================================================================== */

test('T3E4-R1 连接成功：先放开身份门禁，再排程', () => {
  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: hexKey(1) },
    stillCurrent: () => true,
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, ['release', 'schedule']);
});

test('T3E4-R2 没有拿到摘要：既不放开身份，也不排程', () => {
  for (const loaded of [null, { workspaceKey: null }]) {
    const order: string[] = [];
    scheduleAfterConnect({
      loaded,
      stillCurrent: () => true,
      releaseIdentity: () => order.push('release'),
      schedule: () => order.push('schedule'),
    });
    assert.deepEqual(order, [], '认不出工作区时排程只会写下一条错记录');
  }
});

test('T3E4-R3 连接失败 / 被取消（loaded=null）不排程', () => {
  const order: string[] = [];
  scheduleAfterConnect({
    loaded: null,
    stillCurrent: () => true,
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, []);
});

test('T3E4-R4 快照失败时布局排程照常（与成员证据无关）', async () => {
  const h = new Harness();
  const ticket = h.bridge.beginConnect();
  const run = h.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  assert.equal(h.snapshotCalls, 1);
  await h.fail(new Error('snapshot down'));
  assert.equal((await run).status, 'unknown', '快照失败只让证据停在 unknown');
  assert.equal(h.bridge.verifiedForWrite(), null);

  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: h.workspaceKey },
    stillCurrent: () => true,
    releaseIdentity: () => {
      order.push('release');
      h.gate.releaseIdentity();
    },
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, ['release', 'schedule'], '证据为 null 也不取消这次布局排程');
  assert.equal(h.alive().kind, 'unknown', '标记通道仍然保守（它只认证据）');
});

test('T3E4-R5 Legacy 连接：不发快照，但布局排程照常', async () => {
  const h = new Harness();
  h.workspaceMode = 'legacy';
  const ticket = h.bridge.beginConnect();
  const report = await h.bridge.settleConnect(ticket, { workspaceMode: 'legacy' });
  assert.equal(report.status === 'skipped' ? report.why : '', 'not-requested');
  assert.equal(h.snapshotCalls, 0);

  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: h.workspaceKey },
    stillCurrent: () => true,
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, ['release', 'schedule']);
});

test('T3E4-R6 旧连接跨 dispose→attach：不放开身份门禁、不排程（R3-03）', () => {
  const h = new Harness();
  const runLifecycle = h.bridge.lifecycleToken(); // 连接发出时的生命周期
  h.bridge.dispose();
  h.bridge.attach();
  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: h.workspaceKey },
    stillCurrent: () => h.bridge.ownsLifecycle(runLifecycle),
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, [], '旧实例既不放开身份门禁，也不替新实例排程');
});

test('T3E4-R7 新生命周期的合法连接可以独立排程', () => {
  const h = new Harness();
  h.bridge.dispose();
  h.bridge.attach();
  const token = h.bridge.lifecycleToken();
  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: h.workspaceKey },
    stillCurrent: () => h.bridge.ownsLifecycle(token),
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, ['release', 'schedule']);
});

/* ================================================================== *
 * S. Provider 源码的辅助断言（只作旁证）
 * ================================================================== */

test('T3E4-S1 Provider 不再有旧登记链，只走桥接层与正式出口', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');

  assert.equal(source.includes('verifiedProjects.current'), false, '旧 ref 必须彻底删除');
  assert.equal(source.includes('ids: loaded.projects.map'), false, '不得用列表构造证据');
  assert.equal(source.includes('createVerifiedProjectsMachine'), true, '状态机必须在 Provider 装配');
  assert.equal(source.includes('createWorkspaceVerificationBridge'), true);
  assert.equal(source.includes('verificationBridge.verifiedForWrite()'), true, 'autosave 必须走正式出口');
  assert.equal(source.includes("beginOperation('connect')"), false, '票据必须经桥接层领取');
  assert.equal(source.includes('verificationBridge.beginConnect()'), true);
  assert.equal(source.includes('beforeAdd()'), false, '旧的无票据入口必须删除');
  assert.equal(source.includes('resyncTicket'), false, '桥接层不得再有单槽位');
});

test('T3E4-S2 Provider 的票据由局部作用域持有（add / remove / resync / switch-mode）', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');
  assert.equal(source.includes('afterMutate: (ticket, report)'), true);
  assert.equal(source.includes('afterResync: (ticket, report)'), true);
  assert.equal(source.includes('afterRemove: (ticket, report)'), true);
  assert.equal(source.includes('let modeTicket: BusinessTicket | null = null;'), true);
  assert.equal(source.includes('modeTicket = verificationBridge.beginModeSwitch();'), true);
  assert.equal(source.includes('afterModeSwitch(modeTicket, mode, outcome.status, modeLoad)'), true);
});

test('T3E4-S3 Provider 真实读取 loadWorkspace 的返回值与阶段代次', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');
  assert.equal(source.includes('const loaded = await loadWorkspace({'), true, 'commit 必须接住返回值');
  assert.equal(source.includes('const stage = openModeSwitchStage(loadEpoch.current, {'), true);
  // 阶段必须被**登记**（不是"数值相邻即归属"）
  assert.equal(source.includes('claim: (epoch) => verificationBridge.claimModeStage(modeTicket, epoch),'), true);
  assert.equal(source.includes('modeLoad = stage.finish(loaded !== null);'), true);
  assert.equal(source.includes('isCancelled: stage.cancelled,'), true);
  // 旧写法（await 之后重新读当前代次）必须彻底消失
  assert.equal(
    /modeLoad = \{\s*committed: true,\s*epoch: loadEpoch\.current\.current\(\)/.test(source),
    false,
    '不得在加载回来之后重新读取当前代次当作本次归属',
  );
  assert.equal(source.includes('loadRoot: (projectId) => treeLoader.current.load(projectId, \'\', false)'), true);
});

test('T3E4-S4 Provider 的归属复核接在同步提交上（不是 React effect）', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');
  assert.equal(source.includes('connectVerifiedProjectsSync(subscribeWorkspace, verificationBridge)'), true);
  assert.equal(source.includes('useWorkspaceSubscription()'), true);
  assert.equal(source.includes('projectIdsSignature'), false, '旧的签名 + useEffect 方案必须删除');
  // 安装/释放订阅的 effect 不得再以"归属维度"为依赖（那等于用渲染观察提交）
  assert.equal(
    /\}, \[verificationBridge, state\.mode, state\.workspaceMode, state\.workspaceKey, projectIdsSignature\]\)/.test(source),
    false,
  );
  // 连接路径必须保留独立的布局排程（F10）
  assert.equal(source.includes('scheduleAfterConnect({'), true);
  // 重命名必须带发起归属（F06），并且带**生命周期代数**（R3-03）
  assert.equal(source.includes('shouldInvalidateAfterRename({'), true);
  assert.equal(source.includes('verificationBridge.afterRename(origin)'), true);
  assert.equal(source.includes('verificationBridge.captureOwnership()'), true);
  // 连接排程必须带生命周期资格（R3-03）
  assert.equal(source.includes('stillCurrent: () => verificationBridge.ownsLifecycle(runLifecycle),'), true);
  // R3A：StrictMode 的启动恢复由"可取消的启动安排"保证活性，
  // 不再靠第二条裸 connect 掩盖原恢复被取消的事实。
  assert.equal(source.includes('scheduleBootRestore('), true);
  assert.equal(source.includes('bootConnectLifecycle'), false);
  assert.equal(source.includes('ownsLifecycle(previous)'), false);
});

/* ================================================================== *
 * T. StrictMode 启动恢复的单一所有者（R3A）
 * ================================================================== */

/** 等微任务队列排空（启动安排用的是 microtask，不是计时器）。 */
async function drainMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test('T3E4-T1 StrictMode 顺序：第一次模拟挂载的启动安排被取消，只有第二次有效挂载启动恢复', async () => {
  const starts: string[] = [];
  const cancelFirst = scheduleBootRestore(() => starts.push('first'));
  // React 18 StrictMode：mount → effect → cleanup → effect（状态与 ref 保留）
  cancelFirst();
  const cancelSecond = scheduleBootRestore(() => starts.push('second'));
  await drainMicrotasks();
  assert.deepEqual(starts, ['second'], '被清理的挂载世代不得启动任何恢复');
  cancelSecond();
  assert.deepEqual(starts, ['second'], '已经开始的恢复不因后来的 cleanup 被撤销');
});

test('T3E4-T2 取消发生在微任务执行之前：零启动（没有第二个裸连接的前提）', async () => {
  let starts = 0;
  const cancel = scheduleBootRestore(() => {
    starts += 1;
  });
  cancel();
  cancel(); // 幂等
  await drainMicrotasks();
  assert.equal(starts, 0, '取消必须让尚未开始的启动彻底失效，而不是稍后照跑');
});

test('T3E4-T3 启动安排不使用毫秒延时：同一拍内即可执行', async () => {
  let started = false;
  scheduleBootRestore(() => {
    started = true;
  });
  assert.equal(started, false, '安排本身不得同步执行（要留给 cleanup 取消第一次模拟挂载）');
  await drainMicrotasks();
  assert.equal(started, true);
});

test('T3E4-T4 Provider 只有一条完整恢复路径：没有裸 connect 补连接', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');

  // 生命周期 effect 仍然只负责 attach / dispose + 启动安排
  assert.equal(source.includes('verificationBridge.attach();'), true);
  assert.equal(source.includes('verificationBridge.dispose();'), true);
  assert.equal(source.includes('scheduleBootRestore('), true);
  // 启动安排里必须有"有记录才恢复"与真实 restorer.restore()
  assert.equal(/scheduleBootRestore\(\(\) => \{[\s\S]{0,260}store\.readLast\(\)/.test(source), true);
  assert.equal(/scheduleBootRestore\(\(\) => \{[\s\S]{0,400}restorer\.restore\(\)/.test(source), true);
  // 旧的绕过路径彻底删除（否则真实浏览器里第二个连接会取消第一个恢复）
  assert.equal(source.includes('bootConnectLifecycle'), false);
  assert.equal(source.includes('void connectWorkspace();'), false);
  // 恢复仍由 restorer 独占：连接只是 connectLive 阶段
  assert.equal(source.includes('connectLive: connectWorkspace,'), true);
});

test('T3E4-T5 启动恢复仍保护门禁、历史标签与旁路快照语义', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const provider = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');
  const restore = readFileSync(join(here, '../../apps/shell/src/state/workspace-restore.ts'), 'utf8');

  // 恢复流程的内部契约未被本轮改动（冻结文件）
  assert.equal(restore.includes('deps.gate?.hold();'), true, '第一次异步加载前必须合上恢复门禁');
  assert.equal(restore.includes('status: \'ui-only\''), true);
  assert.equal(restore.includes('deps.gate?.release()'), true);
  assert.equal(restore.includes('deps.gate?.seal()'), true);
  assert.equal(restore.includes('await deps.connectLive('), true, '连接只是恢复中的一个阶段');
  // Provider 不因为成员核验活性提前放开恢复门禁
  assert.equal(provider.includes('gate.releaseIdentity()'), true);
  assert.equal(provider.includes('gate.release()'), false, '身份门禁不等于恢复门禁');
  assert.equal(provider.includes('restorer.restore()'), true);
});

/* ================================================================== *
 * U. 连接取消的生命周期资格（R3A §5 尾项 / TASK-3E-5 阶段 A）
 * ================================================================== */

test('T3E4-U1 连接取消三条件：外部取消 / 代次过期 / 生命周期不再归属', async () => {
  const h = new Harness();
  const token = h.bridge.lifecycleToken();
  const live = () => h.bridge.ownsLifecycle(token);
  assert.equal(live(), true);

  // 当前有效生命周期：正常连接不能中途取消
  assert.equal(
    connectionCancelled({ externallyCancelled: false, epochCancelled: false, lifecycleCurrent: live() }),
    false,
  );
  // 恢复自己的取消条件 / 加载代次过期，各自独立成立
  assert.equal(
    connectionCancelled({ externallyCancelled: true, epochCancelled: false, lifecycleCurrent: live() }),
    true,
  );
  assert.equal(
    connectionCancelled({ externallyCancelled: false, epochCancelled: true, lifecycleCurrent: live() }),
    true,
  );

  // 真正 dispose：旧连接即使外部没取消、代次也没推进，仍必须判为取消
  h.bridge.dispose();
  assert.equal(live(), false);
  assert.equal(
    connectionCancelled({ externallyCancelled: false, epochCancelled: false, lifecycleCurrent: live() }),
    true,
  );

  // dispose → attach 不会复活旧生命周期
  h.bridge.attach();
  assert.equal(live(), false, 'attach 只恢复活性，不恢复旧代');
  assert.equal(
    connectionCancelled({ externallyCancelled: false, epochCancelled: false, lifecycleCurrent: live() }),
    true,
  );
});

test('T3E4-U2 旧生命周期连接不回填归属、不放开身份门禁、不登记证据、不排程', async () => {
  const h = new Harness();
  const runLifecycle = h.bridge.lifecycleToken();
  const ticket = h.bridge.beginConnect();
  h.bridge.dispose();
  h.bridge.attach();

  const cancelled = () =>
    connectionCancelled({
      externallyCancelled: false,
      epochCancelled: false,
      lifecycleCurrent: h.bridge.ownsLifecycle(runLifecycle),
    });
  assert.equal(cancelled(), true, '取消条件必须包含生命周期资格');

  const order: string[] = [];
  scheduleAfterConnect({
    loaded: { workspaceKey: h.workspaceKey },
    stillCurrent: () => h.bridge.ownsLifecycle(runLifecycle),
    releaseIdentity: () => order.push('release'),
    schedule: () => order.push('schedule'),
  });
  assert.deepEqual(order, [], '旧连接不得放开身份门禁、不得替当前实例排程');
  assert.equal(h.snapshotCalls, 0, '取消后不发起核验请求');
  const report = await h.bridge.settleConnect(ticket, { workspaceMode: 'multi' }, { cancelled });
  // 票据在 dispose 之前领取：结算先被生命周期判定挡下（disposed）。
  // 无论具体理由是 disposed 还是 not-current，都不发快照、不改归属。
  assert.equal(report.status, 'skipped');
  assert.equal(['disposed', 'not-current'].includes(report.status === 'skipped' ? report.why : ''), true);
  assert.equal(h.snapshotCalls, 0, '旧票据结算不得登记可信证据');
  assert.equal(h.bridge.verifiedForWrite(), null);
});

test('T3E4-U3 Provider 在取消判据里读取本次连接的生命周期，Hook 依赖完整', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../apps/shell/src/state/DocumentActionsContext.tsx'), 'utf8');

  assert.equal(
    /const cancelled = \(\) =>\s*connectionCancelled\(\{[\s\S]{0,260}lifecycleCurrent: verificationBridge\.ownsLifecycle\(runLifecycle\)/.test(source),
    true,
    '取消必须核对本次连接发出时的生命周期代数',
  );
  assert.equal(source.includes('externallyCancelled: isCancelled()'), true);
  assert.equal(source.includes('epochCancelled: cancelledByEpoch()'), true);
  assert.equal(
    source.includes('[connectOnce, verificationBridge, addProject, gate, keyRevision]'),
    true,
    'useCallback 依赖必须包含实际使用的 verificationBridge',
  );
  // StrictMode 的单一所有者机制未被动过
  assert.equal(source.includes('scheduleBootRestore('), true);
  assert.equal(source.includes('bootConnectLifecycle'), false);
});

/** MR3 startup takeover: no old connection ticket is allowed to certify membership. */
test('MR3T01 takeover resync is only eligible after real Multi publication and cancelled connection in the same world',()=>{
 const ok={connected:false,published:true,externallyCancelled:true,sameWorld:true,identityPending:false,pendingOperations:0,tainted:false};
 assert.equal(shouldResyncAfterTakeover(ok),true);
 for(const bad of [{connected:true},{published:false},{externallyCancelled:false},{sameWorld:false},{identityPending:true},{pendingOperations:1},{tainted:true}]){
   assert.equal(shouldResyncAfterTakeover({...ok,...bad}),false,JSON.stringify(bad));
 }
});

test('MR3T02 cancelled Demo-to-Live ticket cannot verify, independent resync reads and verifies once',async()=>{
 const h=new Harness();h.mode='demo';
 const old=h.bridge.beginConnect();h.mode='live';h.projects=[project('project-a'),project('project-b')];
 h.bridge.invalidate('membership-mismatch');
 const retired=await h.bridge.settleConnect(old,null,{cancelled:()=>true});
 assert.deepEqual(retired,{status:'skipped',why:'not-current'});
 assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
 const reads:string[]=[];
 const resync=makeResync(h,{listProjects:async()=>{reads.push('list');return h.projects;},loadRoot:async pid=>{reads.push(pid);return 'applied';},workspaceKey:async()=>{reads.push('key');return h.workspaceKey;}});
 const r=await resync(undefined,{current:()=>true,acceptsProjects:p=>p.map(x=>x.projectId).join(',')==='project-a,project-b'});
 assert.equal(r.ok,true);assert.deepEqual(reads,['list','project-a','project-b','key']);
 assert.equal(h.snapshotCalls,1);await h.respond();
 assert.equal(h.bridge.state().kind,'verified');assert.equal(h.bridge.pendingOperations(),0);
});

test('MR3T03 takeover read must not overwrite projects if returned membership differs',async()=>{
 const h=new Harness();const old=h.projects;
 const r=await makeResync(h,{listProjects:async()=>[project('foreign')]})(undefined,{current:()=>true,acceptsProjects:p=>p.every(x=>x.projectId==='project-a')});
 assert.equal(r.ok,false);assert.equal(h.projects,old);assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
});

test('MR3T04 takeover read loses ownership while fetching project list: no backfill, root, key or snapshot',async()=>{
 const h=new Harness();let current=true,roots=0,keys=0;
 const old=h.projects;
 const r=await makeResync(h,{listProjects:async()=>{current=false;return [project('foreign')];},loadRoot:async()=>{roots++;return 'applied';},workspaceKey:async()=>{keys++;return h.workspaceKey;}})(undefined,{current:()=>current,acceptsProjects:()=>true});
 assert.equal(r.ok,false);assert.equal(h.projects,old);assert.equal(roots,0);assert.equal(keys,0);assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
});

test('MR3T05-key takeover rejects different workspace key after confirmed roots',async()=>{
 const h=new Harness();const key=h.workspaceKey;let rootReads=0,keyReads=0;
 const r=await makeResync(h,{loadRoot:async()=>{rootReads++;return 'applied';},workspaceKey:async()=>{keyReads++;return hexKey(99);}})(undefined,{current:()=>true,acceptsProjects:()=>true});
 assert.equal(rootReads,1);assert.equal(keyReads,1);
 assert.equal(r.ok,false);assert.equal(h.workspaceKey,key);assert.equal(h.revision,0);assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
 assert.equal(h.bridge.verifiedForWrite(),null);assert.notEqual(h.alive().kind,'trusted');
});

const unconfirmedRootOutcomes: readonly (TreeLoadOutcome | 'throw' | undefined)[] = [
 'failed','rejected','changed','stale','skipped-mode','skipped-inflight','skipped-no-cursor',undefined,'throw',
];
for(const failure of unconfirmedRootOutcomes){
 test('MR3T05-root independent refusal: '+String(failure),async()=>{
   const h=new Harness();const key=h.workspaceKey;let rootReads=0,keyReads=0;
   const r=await makeResync(h,{
     loadRoot:async()=>{rootReads++;if(failure==='throw')throw Error('root read failed');return failure;},
     // Correct key: a missing root guard cannot hide behind the key guard.
     workspaceKey:async()=>{keyReads++;return key;},
   })(undefined,{current:()=>true,acceptsProjects:()=>true});
   assert.equal(rootReads,1);assert.equal(r.ok,false);assert.equal(keyReads,0);
   assert.equal(h.workspaceKey,key);assert.equal(h.revision,0);assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
   assert.equal(h.bridge.verifiedForWrite(),null);assert.notEqual(h.alive().kind,'trusted');
 });
}

test('MR3T06 takeover must independently re-read READY roots even if cached levels already exist',async()=>{
 const h=new Harness();h.projects=[project('project-a'),project('project-b'),project('offline','UNAVAILABLE')];
 const key=h.workspaceKey;const roots:string[]=[];let keyReads=0;
 const r=await makeResync(h,{missingRoots:()=>[],loadRoot:async pid=>{roots.push(pid);return pid==='project-b'?'failed':'applied';},workspaceKey:async()=>{keyReads++;return key;}})(undefined,{current:()=>true,acceptsProjects:()=>true});
 assert.deepEqual(roots,['project-a','project-b']);assert.equal(r.ok,false);assert.equal(keyReads,0);
 assert.equal(h.revision,0);assert.equal(h.snapshotCalls,0);assert.equal(h.bridge.pendingOperations(),0);
 assert.equal(h.bridge.verifiedForWrite(),null);assert.notEqual(h.alive().kind,'trusted');
});

test('MR3T07 takeover re-reads cached READY roots and verifies once when all succeed',async()=>{
 const h=new Harness();h.projects=[project('project-a'),project('project-b')];
 const roots:string[]=[];let keyReads=0;
 const r=await makeResync(h,{missingRoots:()=>[],loadRoot:async pid=>{roots.push(pid);return 'applied';},workspaceKey:async()=>{keyReads++;return h.workspaceKey;}})(undefined,{current:()=>true,acceptsProjects:()=>true});
 assert.deepEqual(roots,['project-a','project-b']);assert.equal(keyReads,1);assert.equal(r.ok,true);
 assert.equal(h.snapshotCalls,1);await h.respond();
 assert.equal(h.bridge.state().kind,'verified');assert.equal(h.bridge.pendingOperations(),0);assert.equal(h.alive().kind,'trusted');
});
