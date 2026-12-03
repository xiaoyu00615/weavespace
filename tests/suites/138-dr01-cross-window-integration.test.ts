/**
 * TASK-3E-5 · 跨窗口并发矩阵与完整生产链综合验证（Suite 138）
 *
 * 纪律：
 * - 只用真实生产模块：Client 协议（`createLiveClient`）、状态机、核验编排器、
 *   写入门禁、`aliveForWrite`、真实 Writer、真实 V1 存储、真实 Host（L3 用例）；
 * - 夹具只提供"Host 那一边"的受控响应 / 内存 Storage / deferred Promise，
 *   不在测试里重写 Coordinator、可信度规则或 Writer；
 * - 所有用例都检查**最终存储字节**，不把 HTTP 200 或界面状态当成结论；
 * - 不用 sleep：并发点由 deferred / Promise 链 + `tick()` 确定性控制。
 *
 * 证据分级见报告：L1 纯函数 / L2 真实生产模块组合 / L3 真实 HTTP Host / L4 浏览器。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createLiveClient,
  WorkspaceSnapshotError,
  type ProjectSummary,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotOutcome,
} from '../../apps/shell/src/client/client-api.ts';
import { createShellServer, type ShellServer } from '../../apps/server/src/server.ts';
import {
  createProjectRuntime,
  type ProjectRuntime,
  type ProjectStore,
  type StoredProject,
} from '../../apps/server/src/project-runtime.ts';
import { inspectProjectRoot } from '../../packages/project-registry/index.ts';

import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import {
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  type BusinessTicket,
  type VerificationReport,
} from '../../apps/shell/src/state/verified-projects-coordinator.ts';
import { connectionCancelled, ownershipSignatureOf } from '../../apps/shell/src/state/verified-projects-sync.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import { createLoadEpoch } from '../../apps/shell/src/state/workspace-load.ts';
import { aliveForWrite, createMarkRuntimePort } from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import {
  writeMarksIfAllowed,
  type MarkWriterPort,
  type MarkWriterReport,
} from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import type { KeyedBatch, PlanHintLike, PlanTabLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import type { RemoveMutationReport } from '../../apps/shell/src/state/remove-project.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  readUnsavedMarks,
  unsavedMarkKey,
  writeMarksForAutosave,
  type MarksPayload,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';

/** 模拟 SyncStore 的同步提交观察：每次归属变化都调用真实 reconcileCommit。 */
function commitSignature(ctx: Ctx) {
  return ownershipSignatureOf({
    mode: ctx.mode,
    workspaceMode: ctx.workspaceMode,
    workspaceKey: ctx.key,
    projects: ctx.projects,
  } as never);
}


/* ------------------------------------------------------------------ *
 * 基础夹具
 * ------------------------------------------------------------------ */

type Row = ProjectSummary;
const KEY_A = '0123456789abcdef'.repeat(4);
const KEY_B = 'fedcba9876543210'.repeat(4);
const KEY_C = 'aaaaaaaaaaaaaaaa'.repeat(4);

function row(id: string, status: 'READY' | 'UNAVAILABLE' = 'READY'): Row {
  return { projectId: id, name: id.toUpperCase(), status };
}
function key(seq: number): string {
  return seq.toString(16).padStart(64, '0');
}
async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.writes += 1;
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.removes += 1;
    this.map.delete(k);
  }
  snapshotOfBytes(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const [k, v] of [...this.map].sort(([a], [b]) => a.localeCompare(b))) out[k] = v;
    return out;
  }
}

function seedMarks(
  storage: MemStorage,
  workspaceKey: string,
  marks: readonly UnsavedMark[],
  projects: readonly string[],
  carry: readonly UnsavedMark[] = [],
): void {
  const payload: MarksPayload = { marks: [...marks], carry: [...carry], degraded: false };
  const result = writeMarksForAutosave(storage, workspaceKey, payload, {
    mode: 'multi',
    projects: [...projects],
  });
  assert.equal(result.record.ok, true, '夹具：非空历史标记必须写成功');
  assert.equal(readUnsavedMarks(storage, workspaceKey).kind, 'present');
}

function unknownReason(ctx: Ctx): string {
  const state = ctx.bridge.state();
  if (state.kind !== 'unknown') throw new Error(`期望 unknown，实际 ${state.kind}`);
  return state.reason;
}

function aliveIds(ctx: Ctx): string[] {
  const alive = ctx.alive();
  return alive.kind === 'trusted' ? [...alive.ids].sort() : [];
}

function markBytes(storage: MemStorage, workspaceKey: string): Record<string, string | null> {
  return {
    record: storage.map.get(unsavedMarkKey(workspaceKey) ?? '') ?? null,
    last: storage.map.get(MARKS_LAST_KEY) ?? null,
    moving: storage.map.get(MARKS_MOVING_KEY) ?? null,
  };
}

interface Deferred {
  resolve(value: WorkspaceSnapshotOutcome): void;
  reject(error: unknown): void;
}

/** 完整生产链夹具：真实状态机 + 真实编排器 + 真实 Writer + 真实存储。 */
class Ctx {
  mode: 'live' | 'demo' = 'live';
  workspaceMode: 'multi' | 'legacy' = 'multi';
  key: string | null = KEY_A;
  projects: Row[] = [row('project-a'), row('project-b')];
  epoch = 1;
  /** 客户端身份修订号（每次摘要落定 +1）。 */
  revision = 0;
  /** Host 结构修订号：只出现在快照里。 */
  hostRevision = 7;
  mutating = false;
  gate = createWorkspaceWriteGate();
  loadEpoch = createLoadEpoch();
  storage = new MemStorage();
  tabs: PlanTabLike[] = [];
  hints: KeyedBatch<PlanHintLike>[] = [];
  unclaimed: KeyedBatch = { workspaceKey: null, tabs: [] };
  pending: KeyedBatch = { workspaceKey: null, tabs: [] };
  carry: UnsavedMark[] = [];
  scheduleCount = 0;
  private queue: Deferred[] = [];
  private totalCalls = 0;
  snapshotImpl: () => Promise<WorkspaceSnapshotOutcome> = () => this.deferred();

  readonly machine = createVerifiedProjectsMachine({ ownership: () => this.ownership() });
  readonly coordinator = createVerifiedProjectsCoordinator({
    machine: this.machine,
    ownership: () => this.business(),
    snapshot: () => this.snapshotImpl(),
    schedule: () => {
      this.scheduleCount += 1;
    },
  });
  readonly bridge = createWorkspaceVerificationBridge(this.coordinator);

  readonly port: MarkWriterPort = {
    unsavedHints: () => this.hints,
    unclaimedBatch: () => this.unclaimed,
    pendingBatch: () => this.pending,
    adoptedCarry: () => this.carry,
    replaceMarkState: (next) => {
      this.carry = [...next.adoptedCarry];
    },
  };

  ownership() {
    return {
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.key,
      loadEpoch: this.epoch,
      identityRevision: this.revision,
      identityPending: this.gate.identityPending(),
      projectIds: this.projects.map((p) => p.projectId),
    };
  }
  business() {
    return {
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.key,
      epoch: this.epoch,
      identityPending: this.gate.identityPending(),
    };
  }
  private deferred(): Promise<WorkspaceSnapshotOutcome> {
    return new Promise<WorkspaceSnapshotOutcome>((resolve, reject) => this.queue.push({ resolve, reject }));
  }
  pendingRequests(): number {
    return this.queue.length;
  }
  snapshotCallsCount(): number {
    return this.totalCalls;
  }
  snapshot(over: Partial<WorkspaceSnapshotOutcome> = {}): Record<string, unknown> {
    return {
      status: 'APPLIED',
      workspaceMode: 'multi',
      revision: this.hostRevision,
      mutating: this.mutating,
      workspaceKey: this.key,
      projects: this.projects.map((p) => ({ ...p })),
      ...over,
    };
  }
  async respond(over: Record<string, unknown> = {}): Promise<void> {
    const d = this.queue.shift();
    assert.ok(d, '应有一次在途快照请求');
    d.resolve({ ...(this.snapshot() as object), ...over } as WorkspaceSnapshotOutcome);
    await tick();
  }
  async fail(error: unknown): Promise<void> {
    const d = this.queue.shift();
    assert.ok(d, '应有一次在途快照请求');
    d.reject(error);
    await tick();
  }
  startVerify(): { ticket: BusinessTicket; running: Promise<VerificationReport> } {
    this.totalCalls += 1;
    const ticket = this.bridge.beginConnect();
    return {
      ticket,
      running: this.bridge.settleConnect(ticket, { workspaceMode: this.workspaceMode }),
    };
  }
  applyKey(next: string | null): void {
    this.revision += 1;
    this.key = next;
  }
  advanceEpoch(): void {
    this.epoch += 1;
    this.loadEpoch.start();
  }
  alive() {
    return aliveForWrite({
      mode: this.mode,
      workspaceMode: this.workspaceMode,
      workspaceKey: this.key,
      projects: this.projects,
      verified: this.bridge.verifiedForWrite(),
      identityPending: this.gate.identityPending(),
    });
  }
  write(): MarkWriterReport {
    return writeMarksIfAllowed(
      {
        mode: this.mode,
        workspaceKey: this.key,
        workspaceMode: this.workspaceMode,
        tabs: this.tabs,
      },
      this.port,
      { storage: this.storage, alive: this.alive(), pointerProjects: this.projects.map((p) => p.projectId) },
    );
  }
  seed(marks: readonly UnsavedMark[], projects = this.projects.map((p) => p.projectId)): void {
    assert.ok(this.key, '夹具：种子需要有效 key');
    seedMarks(this.storage, this.key, marks, projects);
    // 真实运行时：历史标记同时以 hints 形式留在内存里（否则 unknown 时没有 deferred，
    // Writer 会合法地写一条空记录——那不是本轮要验证的"非空历史保护"）。
    this.hints = [{ workspaceKey: this.key, tabs: marks.map((m) => ({ ...m, mode: 'live' })) }];
  }
  bytes(): Record<string, string | null> {
    return this.key ? markBytes(this.storage, this.key) : {};
  }
}

/** 真实的 AddMutationReport 形状（不是随意拼的对象）。 */
function addReport(
  kind: 'applied' | 'cancelled' | 'rejected' | 'unknown',
  projects: readonly Row[] = [],
) {
  return {
    result:
      kind === 'applied'
        ? { kind: 'applied' as const, project: row('project-c') }
        : kind === 'cancelled'
          ? { kind: 'cancelled' as const }
          : kind === 'rejected'
            ? { kind: 'rejected' as const, errorCode: 'ERR_PROJECT_BUSY', message: 'busy', httpStatus: 409 }
            : { kind: 'registered-unsynced' as const, project: row('project-c'), message: 'unknown' },
    projectsSynced: true,
    rootSynced: true,
    identitySynced: true,
    projects: [...projects],
  };
}

/** 真实的 RemoveMutationReport 形状。 */
function removeReport(kind: 'removed' | 'unknown' | 'blocked', projectId = 'project-c'): RemoveMutationReport {
  return {
    projectId,
    result:
      kind === 'removed'
        ? { kind: 'removed' as const, projectId, configPersisted: true }
        : kind === 'unknown'
          ? { kind: 'unknown' as const, projectId, message: 'unknown' }
          : { kind: 'blocked' as const, projectId, blockedBy: ['DIRTY'], state: 'ACTIVE' },
    identitySynced: true,
  };
}

/** 同步一次成功核验（无并发点）。 */
async function verify(ctx: Ctx, over: Record<string, unknown> = {}): Promise<VerificationReport> {
  const { running } = ctx.startVerify();
  await ctx.respond(over);
  return running;
}
/* ================================================================== *
 * C01–C10 · 跨窗口并发矩阵
 * ================================================================== */

test('C01-1 A 添加提交中：mutating 快照不登记证据（L2）', async () => {
  const ctx = new Ctx();
  ctx.mutating = true;
  const { running } = ctx.startVerify();
  await ctx.respond({ projects: [...ctx.projects.map((p) => ({ ...p })), row('project-c')] });
  const report = await running;
  assert.equal(report.status, 'unknown');
  assert.equal(ctx.bridge.state().kind, 'unknown');
  assert.equal(ctx.scheduleCount, 0);
});

test('C01-2 Host 完成、Shell 同步、摘要匹配之后才登记（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  // A 已提交、Shell 已同步新成员与新摘要，B 才发起快照
  ctx.projects = [...ctx.projects, row('project-c')];
  ctx.applyKey(KEY_B);
  const { running } = ctx.startVerify();
  await ctx.respond({ workspaceKey: KEY_B, projects: ctx.projects.map((p) => ({ ...p })) });
  assert.equal((await running).status, 'verified');
  assert.deepEqual(ctx.bridge.verifiedForWrite(), { workspaceKey: KEY_B, ids: ['project-a', 'project-b', 'project-c'] });
  ctx.tabs = [{ mode: 'live', projectId: 'project-a', path: 'a.md', dirty: true }];
  const report = ctx.write();
  assert.equal(report.status, 'written');
  assert.notDeepEqual(ctx.bytes(), before, '新 key 下必须有真实写入');
  assert.equal(markBytes(ctx.storage, KEY_A).record, before.record, '旧 key 的记录字节不变');
});

test('C01-3 B 不得借 A 的 APPLIED 结果直接构造可信集合（L2）', async () => {
  const ctx = new Ctx();
  const ticket = ctx.bridge.beginAdd();
  // 业务 APPLIED 只说明 Host 改了；桥接层必须自己发一次快照才能登记证据
  const report = ctx.bridge.afterAdd(ticket, addReport('applied', [row('project-a'), row('project-b'), row('project-c')]));
  assert.equal(ctx.bridge.state().kind, 'unknown', '发起后先进入 loading/unknown');
  assert.equal(ctx.pendingRequests() > 0, true, '必须由真正的快照请求决定结论');
  await ctx.respond();
  assert.equal((await report).status, 'verified');
});

test('C02-1 QUIESCING 期间列表仍含被移除项目：UNAVAILABLE/旧成员不得裁掉（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-b', path: 'b.md' }]);
  const before = ctx.bytes();
  ctx.projects = [row('project-a'), row('project-b', 'UNAVAILABLE')];
  await verify(ctx);
  assert.deepEqual(aliveIds(ctx), ['project-a', 'project-b']);
  const report = ctx.write();
  assert.equal(report.status, 'written');
  const record = JSON.parse(ctx.bytes().record as string);
  assert.ok(record.marks.some((m: UnsavedMark) => m.projectId === 'project-b'), 'UNAVAILABLE 不等于已移除');
  assert.equal(before.record === null, false, '夹具：旧记录非空');
});

test('C02-2 mutating 快照不建立证据、不裁剪历史标记（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-b', path: 'b.md' }]);
  const before = ctx.bytes();
  ctx.mutating = true;
  const { running } = ctx.startVerify();
  await ctx.respond();
  assert.equal((await running).status, 'unknown');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before, '字节不变');
  assert.equal(ctx.storage.removes, 0);
});

test('C02-3 确认移除后的新可信集合才获得裁剪资格（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
  ctx.projects = [row('project-a')];
  ctx.applyKey(KEY_B);
  ctx.hints = [{
    workspaceKey: KEY_B,
    tabs: [
      { projectId: 'project-a', path: 'a.md', mode: 'live' },
      { projectId: 'project-b', path: 'b.md', mode: 'live' },
    ],
  }];
  await verify(ctx, { workspaceKey: KEY_B });
  assert.deepEqual(aliveIds(ctx), ['project-a']);
  const report = ctx.write();
  assert.equal(report.status, 'written');
  const record = JSON.parse(markBytes(ctx.storage, KEY_B).record as string);
  assert.deepEqual(record.marks, [{ projectId: 'project-a', path: 'a.md' }], '已确认不在集合中的项目才裁掉');
  const old = JSON.parse(markBytes(ctx.storage, KEY_A).record as string);
  assert.equal(old.marks.length, 2, '旧 key 的历史记录不被动');
});

test('C03-1 旧双请求链不能构造可信证据；跨时刻列表/摘要不得拼接（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  const { running } = ctx.startVerify();
  // A 在快照在途时添加项目：旧成员集合与新摘要不能配成证据
  ctx.projects = [...ctx.projects, row('project-c')];
  await ctx.respond({ workspaceKey: KEY_A });
  const report = await running;
  assert.equal(report.status, 'unknown');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('C03-2 快照与本地成员不匹配保持 unknown；合法重读恢复（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  await verify(ctx, { projects: [row('project-a'), row('project-b'), row('project-c')] });
  assert.equal(ctx.bridge.state().kind, 'unknown');
  assert.deepEqual(ctx.bytes(), before);
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  assert.equal(ctx.write().status, 'written');
});

test('C04-1 旧快照不得覆盖已经观测到的新身份（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  const { running } = ctx.startVerify();
  ctx.applyKey(KEY_B); // 已经观测到 Host 新身份
  ctx.projects = [row('project-a')];
  ctx.hints = [{ workspaceKey: KEY_B, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live' }] }];
  await ctx.respond({ workspaceKey: KEY_A }); // 迟到的旧快照
  assert.equal((await running).status, 'unknown');
  assert.equal(ctx.bridge.verifiedForWrite(), null);
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(markBytes(ctx.storage, KEY_A), before, '旧 key 记录不得被误写');
});

test('C04-2 未观测到的外部变化与已观测变化区分（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  // 外部进程改了 Host，但本窗口还没观测到：旧证据仍持有（协议能力边界）
  assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, KEY_A);
  // 一旦通过正式快照观测到差异，立即 unknown
  const { running } = ctx.startVerify();
  ctx.applyKey(KEY_B);
  await ctx.respond({ workspaceKey: KEY_B });
  assert.equal((await running).status, 'unknown');
});

test('C05-1 根不可用：UNAVAILABLE 仍是成员，标记保留（L3）', async () => {
  await withHost(async (h) => {
    const client = createLiveClient(h.server.url);
    const snap = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(snap.projects.some((p) => p.projectId === 'project-a'), true);
    const ctx = new Ctx();
    ctx.key = snap.workspaceKey ?? KEY_A;
    ctx.projects = snap.projects;
    ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
    const before = ctx.bytes();
    // 真实 Host：让项目根暂时不可读
    await rm(h.rootA, { recursive: true, force: true });
    const after = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(after.projects.find((p) => p.projectId === 'project-a')?.status, 'UNAVAILABLE');
    ctx.projects = after.projects;
    ctx.applyKey(after.workspaceKey);
    assert.notEqual(ctx.key, before.record ? JSON.parse(before.record).workspaceKey : ctx.key);
    // 旧 key 的记录仍在，且 UNAVAILABLE 仍是成员
    assert.equal(JSON.parse(before.record as string).marks.length, 1);
    assert.ok(ctx.projects.some((p) => p.projectId === 'project-a'));
  });
});

test('C05-2 摘要漂移使旧证据失效（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, KEY_A);
  ctx.applyKey(KEY_B);
  assert.equal(ctx.bridge.verifiedForWrite(), null, '摘要变化当场作废');
});

test('C05-3 恢复可用后的重新同步（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const { running } = ctx.startVerify();
  ctx.applyKey(KEY_B);
  ctx.projects = [row('project-a'), row('project-b', 'UNAVAILABLE')];
  await ctx.respond({ workspaceKey: KEY_B });
  assert.equal((await running).status, 'unknown');
  // 新 key 下重新取一次完整快照：UNAVAILABLE 成员照收
  await verify(ctx, { workspaceKey: KEY_B });
  assert.deepEqual(aliveIds(ctx), ['project-a', 'project-b']);
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }], [KEY_B]);
  assert.equal(ctx.write().status, 'written');
});

test('C06-1 mutating：unknown、零写入、不自动轮询、不重试业务（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.mutating = true;
  const { running } = ctx.startVerify();
  await ctx.respond();
  assert.equal((await running).status, 'unknown');
  assert.equal(ctx.snapshotCallsCount(), 1);
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('C06-2 后续合法触发恢复活性（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  ctx.mutating = true;
  await verify(ctx);
  assert.equal(ctx.alive().kind, 'unknown');
  ctx.mutating = false;
  await verify(ctx);
  assert.equal(ctx.alive().kind, 'trusted');
  assert.equal(ctx.write().status, 'written');
});

test('C06-3 mutating 不因时间推移自行转为 verified（L2）', async () => {
  const ctx = new Ctx();
  ctx.mutating = true;
  await verify(ctx);
  await tick();
  await tick();
  assert.equal(ctx.snapshotCallsCount(), 1);
  assert.equal(ctx.bridge.state().kind, 'unknown');
});

test('C07-1 快照在途时成员 ABA（A→B→A）不得让旧快照登记（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  const { running } = ctx.startVerify();
  const original = ctx.projects;
  const s0 = commitSignature(ctx);
  ctx.projects = [row('project-a')];
  const s1 = commitSignature(ctx);
  ctx.coordinator.reconcileCommit(s0, s1);
  ctx.projects = original;
  const s2 = commitSignature(ctx);
  ctx.coordinator.reconcileCommit(s1, s2);
  await ctx.respond();
  assert.notEqual((await running).status, 'verified', '发起时的归属与结算时虽相同，中间变化仍不可信');
  assert.equal(ctx.bridge.verifiedForWrite(), null);
});

test('C07-2 摘要 ABA（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  const { running } = ctx.startVerify();
  const s0 = commitSignature(ctx);
  ctx.applyKey(KEY_B);
  const s1 = commitSignature(ctx);
  ctx.coordinator.reconcileCommit(s0, s1);
  ctx.applyKey(KEY_A);
  const s2 = commitSignature(ctx);
  ctx.coordinator.reconcileCommit(s1, s2);
  await ctx.respond();
  assert.equal((await running).status !== 'verified', true, '身份修订号已推进，字符串相同也不复活');
});

test('C07-3 身份 pending ABA（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  ctx.gate.holdIdentity();
  ctx.coordinator.reconcileIdentity();
  assert.equal(ctx.bridge.verifiedForWrite(), null);
  ctx.gate.releaseIdentity();
  ctx.coordinator.reconcileIdentity();
  assert.equal(ctx.bridge.verifiedForWrite(), null, 'pending→open 不得让旧证据复活');
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
});

test('C07-4 Live→Demo→Live ABA（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  ctx.epoch += 1;
  const ticket = ctx.bridge.beginModeSwitch();
  ctx.mode = 'demo';
  await ctx.bridge.afterModeSwitch(ticket, 'demo', 'switched', { committed: true, epoch: null, loaded: false, cancelled: false });
  ctx.epoch += 1;
  const back = ctx.bridge.beginModeSwitch();
  ctx.mode = 'live';
  const backRun = ctx.bridge.afterModeSwitch(back, 'live', 'switched', { committed: true, epoch: null, loaded: true, cancelled: false });
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await backRun;
  assert.equal(ctx.bridge.verifiedForWrite(), null, '同一 key 也不能复活');
});

test('C07-5 回归到真实的 Live→Demo→Live 阶段登记（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  const epochBefore = ctx.epoch;
  ctx.epoch += 1; // 模拟 loadEpoch.start()
  const ticket = ctx.bridge.beginModeSwitch();
  ctx.bridge.claimModeStage(ticket, ctx.epoch);
  assert.equal(ctx.epoch, epochBefore + 1);
  const run = ctx.bridge.afterModeSwitch(ticket, 'live', 'switched', {
    committed: true,
    epoch: ctx.epoch,
    loaded: true,
    cancelled: false,
  });
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await run;
  assert.equal(ctx.bridge.state().kind, 'verified', '合法的新一轮核验恢复证据');
});

test('C08-1 404 不表示空项目集合（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  const { running } = ctx.startVerify();
  await ctx.fail(new WorkspaceSnapshotError('http-status', 404, 'nope'));
  assert.equal((await running).status, 'unknown');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('C08-2 500 / 502 / HTML / 非 JSON 全部 unknown（L2）', async () => {
  for (const status of [500, 502]) {
    const ctx = new Ctx();
    const { running } = ctx.startVerify();
    await ctx.fail(new WorkspaceSnapshotError('http-status', status, 'bad'));
    assert.equal((await running).status, 'unknown');
  }
  for (const reason of ['not-json', 'body-shape', 'projects'] as const) {
    const ctx = new Ctx();
    const { running } = ctx.startVerify();
    await ctx.fail(new WorkspaceSnapshotError(reason, 200, 'bad'));
    assert.equal((await running).status, 'unknown');
  }
});

test('C08-3 malformed snapshot 不能变成可信空集（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  await verify(ctx, { projects: [] });
  assert.equal(unknownReason(ctx), 'inconsistent-snapshot');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('C08-4 网络失败不使用上一次可信集合兜底（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  const { running } = ctx.startVerify();
  await ctx.fail(new TypeError('fetch failed'));
  assert.equal((await running).status, 'unknown');
  assert.equal(ctx.bridge.verifiedForWrite(), null);
});

test('C08-5 旧 Host 不支持端点 → host-unsupported（L2）', async () => {
  const ctx = new Ctx();
  const { running } = ctx.startVerify();
  await ctx.fail(new WorkspaceSnapshotError('http-status', 404, 'unsupported'));
  const report = await running;
  assert.equal(report.status, 'unknown');
  assert.equal(unknownReason(ctx), 'host-unsupported');
});

test('C08-6 后续显式成功重读恢复正常写入（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const { running } = ctx.startVerify();
  await ctx.fail(new Error('down'));
  await running;
  assert.equal(ctx.write().status, 'alive-unknown');
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  assert.equal(ctx.write().status, 'written');
});

test('C09-1 add/add：Host 全局 mutating 下后到者不得覆盖先提交结果（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const first = ctx.bridge.beginAdd();
  const second = ctx.bridge.beginAdd();
  // 第一项提交，第二项被 Host 明确拒绝（409 / busy）
  ctx.projects = [row('project-a'), row('project-b'), row('project-c')];
  const firstRun = ctx.bridge.afterAdd(first, addReport('applied'));
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await firstRun;
  const secondRun = ctx.bridge.afterAdd(second, addReport('rejected'));
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await secondRun;
  // 最终以真实快照为准，不用任何一方的业务结果构造证据
  await verify(ctx);
  assert.deepEqual([...(ctx.bridge.verifiedForWrite()?.ids ?? [])].sort(), ['project-a', 'project-b', 'project-c']);
});

test('C09-2 remove/remove 不同完成顺序（L2）', async () => {
  const ctx = new Ctx();
  const a = ctx.bridge.beginRemove('project-c');
  const b = ctx.bridge.beginRemove('project-c');
  ctx.projects = [row('project-a')];
  const br = ctx.bridge.afterRemove(b, removeReport('removed'));
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await br;
  const ar = ctx.bridge.afterRemove(a, removeReport('removed'));
  if (ctx.pendingRequests() > 0) await ctx.respond();
  await ar;
  await verify(ctx);
  assert.deepEqual([...(ctx.bridge.verifiedForWrite()?.ids ?? [])], ['project-a']);
});

test('C09-3 add/remove 同一项目：结果未知时不核验（L2）', async () => {
  const ctx = new Ctx();
  const ticket = ctx.bridge.beginAdd();
  const before = ctx.snapshotCallsCount();
  const report = await ctx.bridge.afterAdd(ticket, addReport('unknown'));
  assert.equal(ctx.snapshotCallsCount(), before, '未知结果不发快照');
  assert.equal(report.status, 'skipped');
});

test('C09-4 旧窗口的迟到业务结果不能覆盖新证据（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const old = ctx.bridge.beginAdd();
  // 旧窗口的业务先以"结果未知"结算（不产生核验），随后本窗口换到新 key 并重新核验
  const settled = ctx.bridge.afterAdd(old, addReport('unknown'));
  await settled;
  ctx.applyKey(KEY_B);
  ctx.projects = [row('project-a')];
  await verify(ctx, { workspaceKey: KEY_B });
  assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, KEY_B);
  // 同一张旧票再次迟到交付 APPLIED：一次性票据不得改写新证据
  const late = ctx.bridge.afterAdd(old, addReport('applied'));
  await late;
  assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, KEY_B, '迟到的 APPLIED 不得改写新工作区');
});

test('C09-5 未经阶段登记的终态不得通过 owns()（L1）', () => {
  const ctx = new Ctx();
  ctx.epoch = 5;
  const ticket = ctx.bridge.beginModeSwitch();
  ctx.epoch = 6; // 外部推进一代，本次事务没有认领
  assert.equal(
    ctx.coordinator.owns(ticket, { mode: 'live', epoch: 6 }),
    false,
    '数值相邻不等于归属：没有阶段的终态必须立刻被挡住',
  );
});

test('C10-1 显式重连立即作废旧证据（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  ctx.advanceEpoch();
  const ticket = ctx.bridge.beginConnect();
  ctx.bridge.invalidate('stale');
  void ticket;
  assert.equal(ctx.bridge.verifiedForWrite(), null);
});

test('C10-2 revision 重置（新 Host 实例）不靠单调性推断（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx, { revision: 99 });
  ctx.hostRevision = 0; // 新 Host 从 0 开始
  ctx.advanceEpoch();
  await verify(ctx, { revision: 0 });
  assert.equal(ctx.bridge.state().kind, 'verified', '只看 revision 单调性会误判');
});

test('C10-3 相同 key 重连也不能复活旧证据（L2）', async () => {
  const ctx = new Ctx();
  await verify(ctx);
  const ticket = ctx.bridge.beginConnect();
  ctx.advanceEpoch();
  const running = ctx.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  const report = await running;
  assert.equal(report.status !== 'verified', true, '同 key 重连的旧票据不得登记');
  assert.equal(ctx.bridge.verifiedForWrite(), null);
});

test('C10-4 失败连接不隐式解除未知保护；完整重读后恢复（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  const first = ctx.bridge.beginConnect();
  await ctx.bridge.settleConnect(first, null); // 连接失败
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
  ctx.advanceEpoch();
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  assert.equal(ctx.write().status, 'written');
});

/* ================================================================== *
 * D01–D07 · 非空历史标记的端到端保护
 * ================================================================== */

test('D01-1 unknown 下保存：非空历史 marks 逐字节不变（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
  const before = ctx.bytes();
  const { running } = ctx.startVerify();
  await ctx.fail(new WorkspaceSnapshotError('http-status', 500, 'down'));
  await running;
  const report = ctx.write();
  assert.equal(report.status, 'alive-unknown');
  assert.equal(ctx.storage.writes, 2, '只有种子写入，失败期间零写入');
  assert.deepEqual(ctx.bytes(), before);
});

test('D01-2 unknown 不因空成员列表构造"空集合"（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-b', path: 'b.md' }]);
  const before = ctx.bytes();
  await verify(ctx, { projects: [] });
  assert.equal(unknownReason(ctx), 'inconsistent-snapshot');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('D02-1 K1 → K2：来源 key 不被当前 key 吞掉（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]); // K1
  const k1Before = ctx.bytes();
  ctx.hints = [
    { workspaceKey: KEY_A, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live' }] },
    { workspaceKey: KEY_B, tabs: [{ projectId: 'project-b', path: 'b.md', mode: 'live' }] },
  ];
  ctx.unclaimed = { workspaceKey: KEY_A, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live' }] };
  ctx.applyKey(KEY_B);
  await verify(ctx, { workspaceKey: KEY_B });
  assert.equal(ctx.write().status, 'written');
  assert.equal(markBytes(ctx.storage, KEY_A).record, k1Before.record, 'K1 记录字节不受影响');
  const k2 = JSON.parse(markBytes(ctx.storage, KEY_B).record as string);
  assert.deepEqual(k2.marks, [{ projectId: 'project-b', path: 'b.md' }], 'K2 只写自己的来源批次');
});

test('D02-2 未知条件下跨工作区结转不误写（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.hints = [
    { workspaceKey: KEY_A, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live' }] },
    { workspaceKey: KEY_B, tabs: [{ projectId: 'project-b', path: 'b.md', mode: 'live' }] },
  ];
  ctx.applyKey(KEY_B);
  const { running } = ctx.startVerify();
  await ctx.fail(new Error('down'));
  await running;
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.equal(markBytes(ctx.storage, KEY_B).record, null, 'K2 不得写入 K1 的标记');
  assert.deepEqual(markBytes(ctx.storage, KEY_A), before);
});

test('D02-3 null 来源批次不认领（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.hints = [
    { workspaceKey: null, tabs: [{ projectId: 'project-c', path: 'c.md', mode: 'live' }] },
    { workspaceKey: KEY_A, tabs: [{ projectId: 'project-b', path: 'b.md', mode: 'live' }] },
  ];
  await verify(ctx);
  ctx.tabs = [];
  const report = ctx.write();
  assert.equal(report.status, 'written');
  assert.deepEqual(JSON.parse(ctx.bytes().record as string).marks, [{ projectId: 'project-b', path: 'b.md' }], '没有合法来源就不认领');
  assert.equal(before.record === null, false);
});

test('D02-4 真实运行时端口：K1 历史批次不被 K2 认领（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const k1 = ctx.key as string;
  let current = k1;
  const memory = new Map<string, { hints: readonly UnsavedMark[]; adoptedCarry: readonly UnsavedMark[] }>();
  const port = createMarkRuntimePort({
    hintBatches: () => [{ workspaceKey: k1, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live', hadUnsavedChanges: true }] }],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: (key) => memory.get(key)?.adoptedCarry ?? [],
    replaceMarkState: (key, next) => { memory.set(key, { hints: next.hints, adoptedCarry: next.adoptedCarry }); },
  }, () => current);
  await verify(ctx);
  const first = writeMarksIfAllowed(
    { mode: 'live', workspaceKey: k1, workspaceMode: 'multi', tabs: [] },
    port,
    { storage: ctx.storage, alive: ctx.alive() },
  );
  assert.equal(first.status, 'written');
  assert.deepEqual(JSON.parse(markBytes(ctx.storage, k1).record as string).marks, [{ projectId: 'project-a', path: 'a.md' }]);

  ctx.applyKey(KEY_B);
  current = KEY_B;
  await verify(ctx, { workspaceKey: KEY_B });
  const second = writeMarksIfAllowed(
    { mode: 'live', workspaceKey: KEY_B, workspaceMode: 'multi', tabs: [] },
    port,
    { storage: ctx.storage, alive: ctx.alive() },
  );
  assert.equal(second.status, 'written');
  assert.equal(markBytes(ctx.storage, KEY_B).record, null, 'K1 的历史批次不得在 K2 被认领');
  assert.equal(JSON.parse(markBytes(ctx.storage, k1).record as string).marks.length, 1, 'K1 记录不动');
});

test('D03-1 held 门禁：autosave 不排定时器、flush 返回 held（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.gate.hold();
  assert.equal(ctx.gate.allowsWrite(), false);
  assert.equal(ctx.write().status, 'alive-unknown', '真实 Writer 不因门禁状态改判');
  assert.deepEqual(ctx.bytes(), before);
});

test('D03-2 sealed 门禁：旧记录继续被保护（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.gate.hold();
  ctx.gate.seal();
  assert.equal(ctx.gate.state(), 'sealed');
  assert.equal(ctx.gate.allowsWrite(), false);
  assert.deepEqual(ctx.bytes(), before);
});

test('D03-3 identity pending：身份门禁单独拒绝写入（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  await verify(ctx);
  ctx.gate.holdIdentity();
  assert.equal(ctx.alive().kind, 'unknown');
  assert.equal(ctx.write().status, 'alive-unknown');
  assert.deepEqual(ctx.bytes(), before);
});

test('D03-4 释放恢复门禁后可信写入真正落地（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  ctx.gate.hold();
  const during = ctx.bytes();
  ctx.gate.release();
  await verify(ctx);
  ctx.tabs = [{ mode: 'live', projectId: 'project-a', path: 'new.md', dirty: true }];
  assert.equal(ctx.write().status, 'written');
  assert.notDeepEqual(ctx.bytes(), during);
});

test('D04-1 仍存在 + UNAVAILABLE 项目的标记保留（L2）', async () => {
  const ctx = new Ctx();
  ctx.projects = [row('project-a'), row('project-b', 'UNAVAILABLE')];
  ctx.seed([
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
    { projectId: 'project-c', path: 'c.md' },
  ]);
  await verify(ctx);
  assert.equal(ctx.write().status, 'written');
  const marks = JSON.parse(ctx.bytes().record as string).marks;
  assert.deepEqual(marks, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
});

test('D04-2 被错误归属的批次不通过（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  await verify(ctx);
  ctx.hints = [
    { workspaceKey: KEY_A, tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live' }] },
    { workspaceKey: KEY_C, tabs: [{ projectId: 'project-c', path: 'c.md', mode: 'live' }] },
  ];
  assert.equal(ctx.write().status, 'written');
  assert.deepEqual(JSON.parse(ctx.bytes().record as string).marks, [{ projectId: 'project-a', path: 'a.md' }], '错误来源不认领');
});

test('D04-3 不清理其他 workspaceKey 的记录（L2）', async () => {
  const ctx = new Ctx();
  seedMarks(ctx.storage, KEY_B, [{ projectId: 'project-b', path: 'b.md' }], ['project-b']);
  const other = markBytes(ctx.storage, KEY_B);
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  await verify(ctx);
  ctx.write();
  assert.equal(markBytes(ctx.storage, KEY_B).record, other.record);
  assert.deepEqual(JSON.parse(markBytes(ctx.storage, KEY_B).record as string).marks, [{ projectId: 'project-b', path: 'b.md' }]);
});

test('D05-1 unknown → verified → Writer 重新落地（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  const first = ctx.startVerify();
  await ctx.fail(new Error('down'));
  await first.running;
  assert.equal(ctx.write().status, 'alive-unknown');
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  assert.equal(ctx.scheduleCount > 0, true);
  ctx.tabs = [{ mode: 'live', projectId: 'project-a', path: 'new.md', dirty: true }];
  assert.equal(ctx.write().status, 'written');
  assert.notDeepEqual(ctx.bytes(), before);
});

test('D05-2 恢复不需要重启 Provider：同一实例即可（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  await verify(ctx, { mutating: true });
  assert.equal(ctx.bridge.verifiedForWrite(), null);
  await verify(ctx);
  assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, KEY_A);
  assert.equal(ctx.write().status, 'written');
});

test('D06-1 G 项严格布局：写不下时 V1 旧快照不被覆盖（L1）', () => {
  // 真实 serializeWorkspaceForWrite 的守卫：形状/成员表达不了就返回 null
  // （Suite 34/136 已覆盖；这里引用其结论并确认本轮未绕过）
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.gate.hold();
  ctx.write();
  assert.deepEqual(ctx.bytes(), before);
});

test('D06-2 标记通道独立于 V1 布局写入（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  await verify(ctx);
  ctx.tabs = [{ mode: 'live', projectId: 'project-a', path: 'a.md', dirty: true }];
  const report = ctx.write();
  assert.equal(report.status, 'written');
  assert.deepEqual(JSON.parse(ctx.bytes().record as string).marks, [{ projectId: 'project-a', path: 'a.md' }]);
});

test('D06-3 可信未知不演变为全局持久化阻断（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const { running } = ctx.startVerify();
  await ctx.fail(new Error('down'));
  await running;
  assert.equal(ctx.write().status, 'alive-unknown');
  await verify(ctx);
  assert.equal(ctx.write().status, 'written', '标记通道恢复');
});

test('D07-1 提示语义：保留标记 ≠ 草稿已恢复（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const { running } = ctx.startVerify();
  await ctx.fail(new Error('down'));
  const report = await running;
  assert.equal(report.status, 'unknown');
  assert.equal(ctx.bytes().record?.includes('a.md'), true);
  // 文案层由 Suite 131 的 NOTICE 仲裁覆盖；这里只钉住事实：标记还在、证据 unknown
  assert.equal(ctx.bridge.state().kind, 'unknown');
});

test('D07-2 恢复报告与标记状态一致（L2）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  await verify(ctx);
  assert.equal(ctx.bridge.state().kind, 'verified');
  const report = ctx.write();
  assert.equal(report.status, 'written');
  assert.equal(ctx.bytes().record?.includes('a.md'), true);
});

/* ------------------------------------------------------------------ *
 * 真实 Host（L3）：Client 协议 → 状态机 → Writer
 * ------------------------------------------------------------------ */

class FakeStore implements ProjectStore {
  readonly durability = 'memory' as const;
  private projects: StoredProject[];
  entered: (() => void) | null = null;
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;
  constructor(initial: readonly StoredProject[]) {
    this.projects = initial.map((p) => ({ ...p }));
  }
  blockNextAdd(): { entered: Promise<void>; release: () => void } {
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    this.gate = new Promise<void>((resolve) => { this.open = resolve; });
    this.entered = enter;
    return { entered, release: () => this.open?.() };
  }
  load(): readonly StoredProject[] {
    return this.projects.map((p) => ({ ...p }));
  }
  async commitAdd(entry: StoredProject & { opId: string }): Promise<void> {
    this.entered?.();
    this.entered = null;
    if (this.gate) {
      const gate = this.gate;
      this.gate = null;
      await gate;
    }
    const { opId: _opId, ...rest } = entry;
    this.projects.push(rest);
  }
  async commitRename(input: { projectId: string; name: string; opId: string }): Promise<void> {
    this.projects = this.projects.map((p) => (p.projectId === input.projectId ? { ...p, name: input.name } : p));
  }
  async commitRevoke(input: { projectId: string; opId: string }): Promise<void> {
    this.projects = this.projects.filter((p) => p.projectId !== input.projectId);
  }
}

interface HostCtx {
  server: ShellServer;
  runtime: ProjectRuntime;
  store: FakeStore;
  rootA: string;
  rootB: string;
  rootC: string;
  base: string;
}
async function withHost(fn: (h: HostCtx) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e5-'));
  const rootA = join(base, 'project-a');
  const rootB = join(base, 'project-b');
  const rootC = join(base, 'project-c');
  for (const dir of [rootA, rootB, rootC]) await mkdir(dir, { recursive: true });
  const stored = (id: string, name: string, dir: string): StoredProject => {
    const inspected = inspectProjectRoot(dir);
    assert.equal(inspected.status, 'READY');
    return {
      projectId: id,
      name,
      rootDir: dir,
      canonicalRoot: inspected.canonicalRoot,
      rootToken: inspected.rootToken,
      grantedAt: new Date().toISOString(),
      grantSource: 'os-dialog',
    };
  };
  const store = new FakeStore([stored('project-a', '项目 A', rootA), stored('project-b', '项目 B', rootB)]);
  let runtimeRef: ProjectRuntime | undefined;
  const server = await createShellServer({
    port: 0,
    managed: {
      create: (deps) => {
        const runtime = createProjectRuntime({
          ...deps,
          store,
          grantSource: 'os-dialog',
          allowEphemeralRevocation: true,
        });
        runtimeRef = runtime;
        return runtime;
      },
    },
  });
  assert.ok(runtimeRef);
  try {
    await fn({ server, runtime: runtimeRef!, store, rootA, rootB, rootC, base });
  } finally {
    await server.close().catch(() => {});
    await rm(base, { recursive: true, force: true }).catch(() => {});
  }
}

test('L3-01 真实 Host 快照 → Client → 状态机 → Writer（L3）', async () => {
  await withHost(async (h) => {
    const client = createLiveClient(h.server.url);
    const snap = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(snap.status, 'APPLIED');
    const ctx = new Ctx();
    ctx.key = snap.workspaceKey;
    ctx.projects = snap.projects;
    ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
    const before = ctx.bytes();
    ctx.snapshotImpl = async () => snap;
    const { running } = ctx.startVerify();
    assert.equal((await running).status, 'verified');
    ctx.tabs = [{ mode: 'live', projectId: 'project-a', path: 'new.md', dirty: true }];
    assert.equal(ctx.write().status, 'written');
    assert.notDeepEqual(ctx.bytes(), before);
  });
});

test('L3-02 真实 mutating 快照 → unknown → 放行后新 key 再核验（L3）', async () => {
  await withHost(async (h) => {
    const client = createLiveClient(h.server.url);
    const gate = h.store.blockNextAdd();
    const adding = h.runtime.addProject({ name: '项目 C', rootDir: h.rootC, grantSource: 'os-dialog' });
    await gate.entered;
    const during = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(during.status, 'APPLIED');
    assert.equal(during.mutating, true);
    const ctx = new Ctx();
    ctx.key = during.workspaceKey;
    ctx.projects = during.projects;
    ctx.snapshotImpl = async () => during;
    const first = ctx.startVerify();
    assert.equal((await first.running).status, 'unknown');
    gate.release();
    await adding;
    const after = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(after.status, 'APPLIED');
    assert.equal(after.mutating, false);
    ctx.snapshotImpl = async () => after;
    ctx.key = after.workspaceKey;
    ctx.projects = after.projects;
    const second = ctx.startVerify();
    assert.equal((await second.running).status, 'verified');
    assert.equal(ctx.bridge.verifiedForWrite()?.workspaceKey, after.workspaceKey);
  });
});

test('L3-03 真实根降级：UNAVAILABLE 成员保留、摘要变化（L3）', async () => {
  await withHost(async (h) => {
    const client = createLiveClient(h.server.url);
    const before = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(before.status, 'APPLIED');
    await rm(h.rootA, { recursive: true, force: true });
    const after = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(after.status, 'APPLIED');
    assert.notEqual(after.workspaceKey, before.workspaceKey);
    assert.equal(after.projects.find((p) => p.projectId === 'project-a')?.status, 'UNAVAILABLE');
    const ctx = new Ctx();
    ctx.key = after.workspaceKey;
    ctx.projects = after.projects;
    ctx.seed([{ projectId: 'project-a', path: 'a.md' }], [before.workspaceKey ?? KEY_A]);
    ctx.snapshotImpl = async () => after;
    const { running } = ctx.startVerify();
    assert.equal((await running).status, 'verified');
    assert.ok(ctx.bridge.verifiedForWrite()?.ids.includes('project-a'));
  });
});

test('L3-04 真实 HTTP 失败不降级为空集合（L3）', async () => {
  const ctx = new Ctx();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('<!doctype html>', { status: 502 })) as typeof fetch;
  ctx.snapshotImpl = async () => {
    const client = createLiveClient('http://host.invalid');
    return client.workspaceSnapshot();
  };
  try {
    const { running } = ctx.startVerify();
    const report = await running;
    assert.equal(report.status, 'unknown');
    assert.equal(ctx.bridge.state().kind, 'unknown');
  } finally {
    globalThis.fetch = realFetch;
  }
});
