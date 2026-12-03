/**
 * TASK-3E-4 · Provider 可信成员集合真实接线（Suite 136）
 *
 * 这里驱动的是**生产代码本身**，不是测试专用的替身：
 * - 真实状态机 `createVerifiedProjectsMachine`；
 * - 真实核验编排 `createVerifiedProjectsCoordinator` + `createWorkspaceVerificationBridge`
 *   （`DocumentActionsContext.tsx` 调的就是这两个）；
 * - 真实业务编排 `createProjectAdder` / `createRemoveProjectAction` / `createResyncRunner`
 *   及其本轮新增的生命周期窄回调；
 * - 真实 `aliveForWrite`、真实 `writeMarksIfAllowed`、真实 `serializeWorkspaceForWrite`。
 *
 * 测试替身只有"Host 那一边"：一个可编排的项目/钥匙/请求状态（`Harness`）与
 * 一个可控的 `workspaceSnapshot()` 延迟对象。那是端口，不是接线。
 *
 * 分组：A 连接 / B 添加 / C 移除 / D resync / E 模式切换 / F 写入链 / G 归属与并发，
 * 外加 S 组对 Provider 源码的**辅助**结构断言（只作旁证，不单独证明运行期正确）。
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
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  shouldVerifyAfterAdd,
  shouldVerifyAfterRemove,
  shouldVerifyAfterResync,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import type { IdentitySyncOutcome } from '../../apps/shell/src/state/workspace-identity-sync.ts';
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
  loadRoot?: (projectId: string) => Promise<void>;
}

function makeAdder(h: Harness, over: AdderOverrides = {}) {
  const host: AddProjectHost = {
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
    loadRoot: over.loadRoot ?? (async () => {}),
    beforeMutate: () => h.bridge.beforeAdd(),
    afterMutate: (report) => {
      h.addReports.push(report);
      void h.bridge.afterAdd(report);
    },
    wait: async () => {},
  };
  return createProjectAdder(host);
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
  const host: RemoveProjectActionHost = {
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
      // 与 Provider 同序：先同步合上身份门禁，再从列表移除
      h.gate.holdIdentity();
      h.projects = h.projects.filter((item) => item.projectId !== projectId);
    },
    onProjects: (projects) => {
      h.projects = projects.map((item) => ({ ...item }));
    },
    syncIdentity: over.sync ?? defaultSync,
    notify: () => {},
    beforeRemove: (pid) => {
      stats.before += 1;
      h.bridge.beforeRemove(pid);
    },
    afterRemove: (report) => {
      stats.after += 1;
      stats.reports.push(report);
      void h.bridge.afterRemove(report);
    },
  };
  return { action: createRemoveProjectAction(host), stats };
}

/* ---------------- resync 宿主 ---------------- */

interface ResyncOverrides {
  listProjects?: () => Promise<ProjectSummary[]>;
  loadRoot?: (projectId: string) => Promise<'applied' | 'failed' | 'rejected' | 'changed' | 'stale' | void>;
  workspaceKey?: () => Promise<string | null>;
  missingRoots?: (projects: ProjectSummary[]) => string[];
}

function makeResync(h: Harness, over: ResyncOverrides = {}) {
  const host: ResyncHost = {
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
    beforeResync: () => h.bridge.beforeResync(),
    afterResync: (report: ResyncMutationReport) => {
      void h.bridge.afterResync(report);
    },
  };
  return createResyncRunner(host);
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
  h.bridge.onModeLease();
  assert.equal(h.bridge.verifiedForWrite(), null);
  assert.equal(h.bridge.state().kind, 'unknown');
  assert.equal(h.snapshotCalls, 1, '租约只作废，不发请求');
});

test('T3E4-E2 切到 Demo：零快照请求，理由为 demo', async () => {
  const h = new Harness();
  await h.markVerified();
  h.bridge.onModeLease();
  h.mode = 'demo';
  h.workspaceKey = null;
  h.projects = [];
  const running = h.bridge.afterModeSwitch('demo', 'switched');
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
  h.bridge.onModeLease();
  // commit 的等价物：模式落定、代次推进、加载完成（key 与成员集合就位）
  h.mode = 'live';
  h.epoch += 1;
  h.workspaceKey = h.freshKey();
  h.projects = [project('project-a')];
  const running = h.bridge.afterModeSwitch('live', 'switched');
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

  h.bridge.onModeLease(); // 租约拿到 → 作废
  assert.equal(h.bridge.verifiedForWrite(), null, '中止前旧证据已经没了');

  const running = h.bridge.afterModeSwitch('live', 'aborted');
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

  h.bridge.onModeLease();
  h.mode = 'demo';
  await h.bridge.afterModeSwitch('demo', 'switched');
  assert.equal(h.bridge.verifiedForWrite(), null);

  // 回到同一个 key 的 Live：只有**新的**核验才能恢复
  h.mode = 'live';
  h.epoch += 1;
  h.workspaceKey = key;
  h.projects = [project('project-a')];
  assert.equal(h.bridge.verifiedForWrite(), null, 'key 相同也不得复活');
  const running = h.bridge.afterModeSwitch('live', 'switched');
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
  assert.notEqual(h.bridge.verifiedForWrite(), null, '可用性变化不等于成员集合变化');

  h.projects = [project('project-a', 'UNAVAILABLE'), project('project-b', 'UNAVAILABLE')];
  assert.equal(h.bridge.verifiedForWrite(), null, '真正多出成员时必须当场作废');
});

test('T3E4-F6 重命名（只改显示名）：证据继续有效，下一次核验替换 revision', async () => {
  const h = new Harness();
  await h.markVerified();
  const before = h.bridge.state();
  assert.equal(before.kind, 'verified');

  // 改名：id 集合与 workspaceKey 都不变，只有 **Host** revision 推进
  // （客户端身份修订号不动——那是"身份落定次数"，改名不是一次身份落定）
  h.projects = [{ projectId: 'project-a', name: '改名之后', status: 'READY' }];
  h.hostRevision += 1;
  assert.notEqual(h.bridge.verifiedForWrite(), null, '只改名字不是成员变更');

  const running = h.coordinator.verifyNow();
  await h.respond({ revision: 8 });
  const report = await running;
  assert.equal(report.status, 'verified');
  const after = h.bridge.state();
  assert.equal(after.kind === 'verified' ? after.revision : -1, 8, '新证据带新的 revision');
});

/* ================================================================== *
 * G. 归属与并发
 * ================================================================== */

test('T3E4-G1 旧业务迟到完成（代次已推进）：不得为新工作区核验', async () => {
  const h = new Harness();
  h.bridge.beforeAdd();
  h.epoch += 1; // 期间重连 / 换工作区
  const running = h.bridge.afterAdd({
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

  h.bridge.onModeLease(); // 切换 → 作废
  h.epoch += 1;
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
  h.bridge.beforeAdd();
  h.bridge.beforeRemove('project-a');

  const firstRun = h.bridge.afterAdd({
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
  const second = h.bridge.afterRemove({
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
});
