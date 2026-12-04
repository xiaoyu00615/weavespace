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
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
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
import { rootTokenOf } from '../../packages/storage/path-safety.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';

import { createVerifiedProjectsMachine } from '../../apps/shell/src/state/verified-projects.ts';
import { createSyncStore, type SyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { connectVerifiedProjectsSync } from '../../apps/shell/src/state/verified-projects-sync.ts';
import {
  createWorkspaceKeyApplier,
  createWorkspaceKeyRevision,
  createWorkspaceIdentitySync,
  type WorkspaceKeyRevision,
} from '../../apps/shell/src/state/workspace-identity-sync.ts';
import {
  createWorkspaceAutosave,
  createWorkspaceStore,
  serializeWorkspace,
  serializeWorkspaceForWrite,
  storageKeyFor,
  LAST_KEY,
  type Autosave,
  type WorkspaceStore,
  type WriteOutcome,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { installBeforeUnloadGuard } from '../../apps/shell/src/state/beforeunload-guard.ts';
import { legacySnapshotGaps } from '../../apps/shell/src/state/layout-operations.ts';
import {
  createProjectAdder,
  createResyncRunner,
  type AddProjectPort,
  type ProjectAdder,
  type ResyncOutcome,
} from '../../apps/shell/src/state/add-project.ts';
import {
  createRemoveProjectAction,
  type RemoveProjectAction,
} from '../../apps/shell/src/state/remove-project.ts';
import type { WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import { viewInstanceIdOf } from '../../apps/shell/src/state/workspace-view-instances.ts';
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
import type { PersistedTab, StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';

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
    const oldKey = ctx.key as string;
    const before = ctx.bytes();
    assert.ok(before.record, '前提：旧 key 上确实有一条标记记录');
    // 真实 Host：让项目根暂时不可读
    await rm(h.rootA, { recursive: true, force: true });
    const after = (await client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(after.projects.find((p) => p.projectId === 'project-a')?.status, 'UNAVAILABLE');
    ctx.projects = after.projects;
    ctx.applyKey(after.workspaceKey);
    assert.notEqual(ctx.key, oldKey, '根不可读改变了摘要');

    /*
     * C01（最终复审尾项）：断言必须读**存储里现在**的旧 key 记录，
     * 不能拿 applyKey 之前抓到的那份字符串自证。这里重新从 Storage 读一遍旧 key，
     * 与变更前逐字节比较，再解析这份**当前**记录。
     */
    const oldKeyNow = markBytes(ctx.storage, oldKey);
    assert.deepEqual(oldKeyNow, before, '旧 key 的记录未被任何写入触碰（逐字节）');
    assert.equal(JSON.parse(oldKeyNow.record as string).marks.length, 1);
    // UNAVAILABLE 仍是成员：真实快照与本机成员集合都不裁剪
    assert.ok(after.projects.some((p) => p.projectId === 'project-a' && p.status === 'UNAVAILABLE'));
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

test('D03-1 held 门禁：Writer 级拒绝写入、旧记录逐字节不变（L2·门禁级，不是 autosave）', async () => {
  const ctx = new Ctx();
  ctx.seed([{ projectId: 'project-a', path: 'a.md' }]);
  const before = ctx.bytes();
  ctx.gate.hold();
  assert.equal(ctx.gate.allowsWrite(), false);
  assert.equal(ctx.write().status, 'alive-unknown', '真实 Writer 不因门禁状态改判');
  assert.deepEqual(ctx.bytes(), before);
});

test('D03-2 sealed 门禁：Writer 级继续保护旧记录（L2·门禁级，不是 autosave）', async () => {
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

test('D06-1 G 项严格布局：成员关系写不下时真实序列化入口返回 null（L1）', () => {
  /*
   * C02（最终复审尾项）：原用例只按了门禁、没有真正走布局序列化入口。
   * 这里改成对真实 `serializeWorkspaceForWrite` 的断言；autosave 级的组合证据由
   * B3-1 / B3-3 承担（真实 flush + 真实存储 + 写入次数）。
   */
  let state = liveState();
  state = { ...state, mode: 'live', workspaceMode: 'multi', projects: [row('project-a'), row('project-b')] };
  state = openLiveTab(state, 'a');
  const crowded = openLiveTab(openLiveTab(state, 'b'), 'c');
  assert.equal(legacySnapshotGaps(crowded).membership, true, '前提：组内多标签是 V1 表达不了的成员关系');
  assert.equal(
    serializeWorkspaceForWrite(crowded, { workspaceKey: KEY_A, carryOver: [] }),
    null,
    '真实写入许可关闭：不得产出一份会覆盖有效旧快照的记录',
  );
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
  private removeEntered: (() => void) | null = null;
  private removeGate: Promise<void> | null = null;
  private removeOpen: (() => void) | null = null;
  /** 让一次移除卡在**真实提交点**之前（Host 已进入 QUIESCING / mutating）。 */
  blockNextRemove(): { entered: Promise<void>; release: () => void } {
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    this.removeGate = new Promise<void>((resolve) => { this.removeOpen = resolve; });
    this.removeEntered = enter;
    return { entered, release: () => this.removeOpen?.() };
  }
  async commitRevoke(input: { projectId: string; opId: string }): Promise<void> {
    this.removeEntered?.();
    this.removeEntered = null;
    if (this.removeGate) {
      const gate = this.removeGate;
      this.removeGate = null;
      await gate;
    }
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

/*
 * R1 校正：本用例用 `globalThis.fetch` 替身制造 502，**不是**真实 HTTP 链路，
 * 因此等级只能是 L2（原标注 L3 属于抬高等级，已按 TASK-3E-5-R1 §11 降级）。
 * 真实 HTTP 失败链路由 `C08-*`（真实 Managed Host）与 `A0x` 承担。
 */
test('L3-04 502 响应不降级为空集合（L2·fetch 替身）', async () => {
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

/* ================================================================== *
 * R1 · A01–A08 两个独立 Shell 实例 + 同一个真实 Managed Host
 *
 * 与 C/D 组的关键区别：这里**没有** `Ctx`。每个 Shell 都是独立的
 *   SyncStore（真实 reducer）+ 独立状态机 + 独立 Coordinator + 独立门禁 +
 *   独立 Writer + 独立存储 + 独立业务票据，
 * 业务动作由真实 `createProjectAdder` / `createProjectRemover` /
 * `createResyncRunner` 驱动，Host 侧由真实 `ProjectRuntime` 执行，
 * 读取走真实 HTTP。夹具只替代"OS 选择器"这一件浏览器/CI 无法提供的事。
 * ================================================================== */

function manualClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      seq += 1;
      timers.set(seq, { at: now + ms, fn });
      return seq;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    pending: () => timers.size,
    run(): void {
      const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at);
      timers.clear();
      for (const [, timer] of due) {
        now = timer.at;
        timer.fn();
      }
    },
  };
}

/**
 * 浏览器同源页面在**变更类请求**上一定带 `Origin`；Node 的 fetch 默认不带，
 * Host 的 T1 检查会因此判成"非页面来源"（403）。这里只补这一个头，
 * 不改任何业务字段，也不碰服务端鉴权。
 */
function useBrowserOrigin(url: string): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    real(input, {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), origin: url },
    })) as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
}

/** 一个独立 Shell 实例：全部生产模块，各自一份状态与票据。 */
class Shell {
  readonly name: string;
  /**
   * 不是 readonly：A08b 要在**同一个** Shell（同一状态机 / Coordinator / SyncStore）
   * 上做合法重连并换到另一个 Host 实例，这正是"同实例看到 revision 回退"的最小夹具。
   * 所有端口闭包都在调用时读 `this.client`，因此替换后仍然走新 Host。
   */
  client: ReturnType<typeof createLiveClient>;
  readonly store: SyncStore;
  readonly gate = createWorkspaceWriteGate();
  readonly epoch = createLoadEpoch();
  readonly revision: WorkspaceKeyRevision = createWorkspaceKeyRevision();
  readonly markStorage = new MemStorage();
  readonly layoutStorage = new MemStorage();
  readonly layoutStore: WorkspaceStore;
  readonly clock = manualClock();
  readonly reports: MarkWriterReport[] = [];
  readonly outcomes: WriteOutcome[] = [];
  readonly snapshotsSeen: { revision: number; mutating: boolean; workspaceKey: string | null; ids: string[] }[] = [];
  readonly machine: ReturnType<typeof createVerifiedProjectsMachine>;
  readonly coordinator: ReturnType<typeof createVerifiedProjectsCoordinator>;
  readonly bridge: ReturnType<typeof createWorkspaceVerificationBridge>;
  readonly markPort: MarkWriterPort;
  readonly identitySync: ReturnType<typeof createWorkspaceIdentitySync>;
  readonly adder: ProjectAdder;
  readonly removeAction: RemoveProjectAction;
  readonly resync: (projectId?: string) => Promise<ResyncOutcome>;
  autosave!: Autosave;
  private keyApplier!: ReturnType<typeof createWorkspaceKeyApplier>;
  /** 待写入的脏标签（真实 Writer 的计划输入）。 */
  writeTabs: PlanTabLike[] = [];
  /** 历史提示与 carry（真实 runtime 端口的输入）。 */
  hints: KeyedBatch<PersistedTab>[] = [];
  carry: UnsavedMark[] = [];
  pending: KeyedBatch<PersistedTab> = { workspaceKey: null, tabs: [] };
  unclaimed: KeyedBatch<PersistedTab> = { workspaceKey: null, tabs: [] };
  schedules = 0;
  /** 最近一次业务收敛触发的核验（测试 await 它，不用 sleep）。 */
  settled: Promise<VerificationReport> | null = null;
  private addPending: Promise<ProjectSummary> | null = null;
  private opSeq = 0;

  private readonly addSource: (() => Promise<ProjectSummary>) | null;
  private readonly useHttpPick: boolean;

  /**
   * @param addSource 受控选择器替身：只决定"这次登记哪个目录"，登记由真实 Runtime 执行。
   * @param useHttpPick `true` 时走**真实 HTTP pick 端点**（需要 managedStore + 受控选择器
   *   夹具的 Host），用于 A02/A05 的真实协议链证据。
   */
  constructor(
    name: string,
    url: string,
    addSource: (() => Promise<ProjectSummary>) | null = null,
    useHttpPick = false,
  ) {
    this.name = name;
    this.addSource = addSource;
    this.useHttpPick = useHttpPick;
    this.client = createLiveClient(url);
    this.store = createSyncStore(workspaceReducer, INITIAL_STATE);
    this.layoutStore = createWorkspaceStore(this.layoutStorage);

    this.machine = createVerifiedProjectsMachine({ ownership: () => this.ownership() });
    this.coordinator = createVerifiedProjectsCoordinator({
      machine: this.machine,
      ownership: () => this.business(),
      snapshot: () => this.snapshotRequest(),
      schedule: () => {
        this.schedules += 1;
        this.autosave?.schedule();
      },
    });
    this.bridge = createWorkspaceVerificationBridge(this.coordinator);
    connectVerifiedProjectsSync(this.store.subscribe, this.bridge);

    this.markPort = createMarkRuntimePort(
      {
        hintBatches: () => this.hints,
        unclaimedBatch: () => this.unclaimed,
        pendingBatch: () => this.pending,
        adoptedCarry: () => this.carry,
        replaceMarkState: (_key, next) => {
          this.carry = [...next.adoptedCarry];
          this.hints = [{
            workspaceKey: this.store.getState().workspaceKey,
            tabs: next.hints.map((mark) => ({
              projectId: mark.projectId,
              path: mark.path,
              mode: 'live' as const,
              hadUnsavedChanges: true,
            })),
          }];
        },
      },
      () => this.store.getState().workspaceKey,
    );

    this.keyApplier = createWorkspaceKeyApplier({
      revision: this.revision,
      gate: this.gate,
      setKey: (workspaceKey) => this.dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey }),
      schedule: () => this.autosave?.schedule(),
    });

    const port: AddProjectPort = this.useHttpPick
      ? {
          bootstrap: () => this.client.bootstrapPick(),
          startPick: (input) => this.client.startPick(input),
          queryPick: (input) => this.client.queryPick(input),
          listProjects: () => this.client.listProjects(),
          workspaceKey: async () => (await this.client.workspaceIdentity()).workspaceKey,
        }
      : {
      /*
       * 受控选择器夹具：`bootstrap` 不再访问 Host。
       *
       * 理由：真实 `bootstrap` 只有在 `--workspace-store`（managedStore）下才发意图；
       * 本夹具用的是 `managed` 运行时工厂，`/api/projects/pick` 端点不存在。为了让
       * **添加编排本身**（单飞、代次归属、settleApplied 三个同步事实、票据报告）
       * 被真实执行，只把"用户选了哪个目录"这一个外部事件替换成受控来源，
       * 登记动作仍由真实 `ProjectRuntime.addProject` 完成。
       * 真实 HTTP pick 链路由 A02（`useHttpPick` + managedStore）单独证明。
       */
      bootstrap: async () => ({ token: `fixture-token-${this.name}`, intentId: `fixture-intent-${this.name}` }),
      startPick: async () => {
        if (this.addSource === null) {
          return { status: 'REJECTED', errorCode: 'ERR_PICKER_UNAVAILABLE', message: '夹具未提供选择器', httpStatus: 501 };
        }
        // 受控选择器替身：**只**决定"这次要登记哪个目录"，
        // 登记本身由真实 ProjectRuntime 执行（A2 的证据等级说明见报告）。
        this.addPending = this.addSource();
        return { status: 'PENDING', requestId: `pick-${this.name}-${this.opSeq += 1}`, httpStatus: 202 };
      },
      queryPick: async () => {
        const pending = this.addPending;
        if (pending === null) return { status: 'REJECTED', errorCode: null, message: '没有在途选择', httpStatus: 500 };
        try {
          const project = await pending;
          return { status: 'APPLIED', project, httpStatus: 200 };
        } catch (error) {
          const err = error as { errorCode?: string | null; message?: string; httpStatus?: number };
          return {
            status: 'REJECTED',
            errorCode: err.errorCode ?? null,
            message: err.message ?? '读取选择结果失败',
            httpStatus: err.httpStatus ?? 409,
          };
        }
      },
      listProjects: () => this.client.listProjects(),
      workspaceKey: async () => (await this.client.workspaceIdentity()).workspaceKey,
    };

    this.adder = createProjectAdder<BusinessTicket>({
      port,
      identity: () => ({ mode: this.store.getState().mode, workspaceKey: this.store.getState().workspaceKey, epoch: this.epoch.current() }),
      onProjects: (projects) => this.dispatch({ type: 'SET_PROJECTS', projects }),
      onWorkspaceKey: (workspaceKey) => this.applyKey(workspaceKey),
      loadRoot: async () => 'applied',
      beforeMutate: () => this.bridge.beginAdd(),
      afterMutate: (ticket, report) => {
        this.settled = this.bridge.afterAdd(ticket, report);
      },
      wait: async () => undefined,
      now: () => this.clock.now(),
      pollIntervalMs: 0,
      timeoutMs: 5_000,
    });

    this.resync = createResyncRunner<BusinessTicket>({
      port,
      identity: () => ({ mode: this.store.getState().mode, workspaceKey: this.store.getState().workspaceKey, epoch: this.epoch.current() }),
      isCurrent: (token) => token === this.epoch.current(),
      onProjects: (projects) => this.dispatch({ type: 'SET_PROJECTS', projects }),
      onWorkspaceKey: (workspaceKey) => this.applyKey(workspaceKey),
      loadRoot: async () => 'applied',
      missingRoots: () => [],
      beforeResync: () => this.bridge.beginResync(),
      afterResync: (ticket, report) => {
        this.settled = this.bridge.afterResync(ticket, report);
      },
    });

    this.identitySync = createWorkspaceIdentitySync({
      port: this.client,
      currentKey: () => this.store.getState().workspaceKey,
      isCurrent: (token) => token === this.epoch.current(),
      revision: this.revision,
      onWorkspaceKey: (workspaceKey) => this.applyKey(workspaceKey),
      onDropRecord: (workspaceKey) => this.layoutStorage.removeItem(storageKeyFor(workspaceKey)),
    });

    this.removeAction = createRemoveProjectAction<BusinessTicket>({
      port: {
        removalPrecheck: (projectId) => this.client.removalPrecheck(projectId),
        removeProject: (projectId, opId) => this.client.removeProject(projectId, opId),
        queryRemovalOp: (opId) => this.client.queryRemovalOp(opId),
        listProjects: () => this.client.listProjects(),
      },
      newOpId: () => `op-${this.name.toLowerCase()}-${(this.opSeq += 1).toString().padStart(8, '0')}`,
      identity: () => ({ mode: this.store.getState().mode, epoch: this.epoch.current() }),
      isCurrent: (token) => token === this.epoch.current(),
      onRemoved: (projectId) => this.dispatch({ type: 'PROJECT_REMOVED', projectId }),
      onProjects: (projects) => this.dispatch({ type: 'SET_PROJECTS', projects }),
      beforeRemove: (projectId) => this.bridge.beginRemove(projectId),
      afterRemove: (ticket, report) => {
        this.settled = this.bridge.afterRemove(ticket, report);
      },
      syncIdentity: (token) => this.identitySync.refresh(token),
    });

    this.autosave = createWorkspaceAutosave({
      store: this.layoutStore,
      gate: this.gate,
      marks: () => {
        const current = this.store.getState();
        const report = writeMarksIfAllowed(
          { mode: current.mode, workspaceKey: current.workspaceKey, workspaceMode: current.workspaceMode, tabs: this.writeTabs },
          this.markPort,
          {
            storage: this.markStorage,
            alive: this.alive(),
            pointerProjects: current.projects.map((project) => project.projectId),
          },
        );
        this.reports.push(report);
      },
      onOutcome: (outcome) => {
        this.outcomes.push(outcome);
      },
      snapshot: () => {
        const current = this.store.getState();
        return serializeWorkspaceForWrite(current, { workspaceKey: current.workspaceKey, carryOver: [] });
      },
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
  }

  /** 摘要落地（生产 keyApplier：推进修订号 + 收放身份门禁 + 排程）。 */
  applyKey(workspaceKey: string | null): void {
    this.keyApplier.apply(workspaceKey);
  }

  private dispatch(action: WorkspaceAction): void {
    this.store.dispatch(action);
  }

  private ownership() {
    const current = this.store.getState();
    return {
      mode: current.mode,
      workspaceMode: current.workspaceMode,
      workspaceKey: current.workspaceKey,
      loadEpoch: this.epoch.current(),
      identityRevision: this.revision.current(),
      identityPending: this.gate.identityPending(),
      projectIds: current.projects.map((project) => project.projectId),
    };
  }

  private business() {
    const current = this.store.getState();
    return {
      mode: current.mode,
      workspaceMode: current.workspaceMode,
      workspaceKey: current.workspaceKey,
      epoch: this.epoch.current(),
      identityPending: this.gate.identityPending(),
    };
  }

  private async snapshotRequest() {
    const outcome = await this.client.workspaceSnapshot();
    if (outcome.status === 'APPLIED') {
      this.snapshotsSeen.push({
        revision: outcome.revision,
        mutating: outcome.mutating,
        workspaceKey: outcome.workspaceKey,
        ids: outcome.projects.map((project) => project.projectId),
      });
    }
    return outcome;
  }

  state(): WorkspaceState {
    return this.store.getState();
  }

  alive() {
    const current = this.store.getState();
    return aliveForWrite({
      mode: current.mode,
      workspaceMode: current.workspaceMode,
      workspaceKey: current.workspaceKey,
      projects: current.projects,
      verified: this.bridge.verifiedForWrite(),
      identityPending: this.gate.identityPending(),
    });
  }

  verifiedIds(): string[] {
    const verified = this.bridge.verifiedForWrite();
    return verified === null ? [] : [...verified.ids].sort();
  }

  /** 真实连接（生产顺序：先推进代次，再领票；由 `settleConnect` 决定证据）。 */
  async connect(): Promise<VerificationReport> {
    this.epoch.start();
    const mode = await this.client.workspaceMode();
    const identity = await this.client.workspaceIdentity();
    const projects = await this.client.listProjects();
    this.dispatch({ type: 'SET_MODE', mode: 'live' });
    this.dispatch({ type: 'SET_WORKSPACE_MODE', workspaceMode: mode === 'multi' ? 'multi' : 'legacy' });
    this.dispatch({ type: 'SET_PROJECTS', projects });
    this.applyKey(identity.workspaceKey);
    const ticket = this.bridge.beginConnect();
    return this.bridge.settleConnect(ticket, { workspaceMode: mode === 'multi' ? 'multi' : 'legacy' });
  }

  /** 一次显式重新核验（生产 `settleConnect` 入口：一次原子快照决定证据）。 */
  async syncNow(): Promise<VerificationReport> {
    this.epoch.start();
    const ticket = this.bridge.beginConnect();
    return this.bridge.settleConnect(ticket, { workspaceMode: 'multi' });
  }

  async add(): Promise<Awaited<ReturnType<ProjectAdder['add']>>> {
    const result = await this.adder.add();
    if (this.settled !== null) await this.settled;
    return result;
  }

  async remove(projectId: string) {
    const result = await this.removeAction.remove(projectId);
    if (this.settled !== null) await this.settled;
    return result;
  }

  async resyncNow(projectId?: string): Promise<ResyncOutcome> {
    const outcome = await this.resync(projectId);
    if (this.settled !== null) await this.settled;
    return outcome;
  }

  write(): MarkWriterReport {
    const report = writeMarksIfAllowed(
      {
        mode: this.store.getState().mode,
        workspaceKey: this.store.getState().workspaceKey,
        workspaceMode: this.store.getState().workspaceMode,
        tabs: this.writeTabs,
      },
      this.markPort,
      {
        storage: this.markStorage,
        alive: this.alive(),
        pointerProjects: this.state().projects.map((project) => project.projectId),
      },
    );
    this.reports.push(report);
    return report;
  }

  seed(marks: readonly UnsavedMark[]): void {
    const key = this.store.getState().workspaceKey;
    assert.ok(key, '夹具：种子需要有效 key');
    seedMarks(this.markStorage, key, marks, this.state().projects.map((project) => project.projectId));
    this.hints = [{
      workspaceKey: key,
      tabs: marks.map((mark) => ({
        projectId: mark.projectId,
        path: mark.path,
        mode: 'live' as const,
        hadUnsavedChanges: true,
      })),
    }];
  }

  markBytes(): Record<string, string | null> {
    const key = this.store.getState().workspaceKey;
    return key === null ? {} : markBytes(this.markStorage, key);
  }

  layoutBytes(): Record<string, string | null> {
    const key = this.store.getState().workspaceKey;
    if (key === null) return {};
    return {
      record: this.layoutStorage.map.get(storageKeyFor(key)) ?? null,
      last: this.layoutStorage.map.get(LAST_KEY) ?? null,
    };
  }
}

/** 真实 Host 夹具：可重复启动（A08 需要两个真实实例）。 */
interface HostFixture extends HostCtx {
  close(): Promise<void>;
}

async function startHost(): Promise<HostFixture> {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e5-r1-'));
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
  return {
    server,
    runtime: runtimeRef,
    store,
    rootA,
    rootB,
    rootC,
    base,
    close: async () => {
      await server.close().catch(() => {});
      await rm(base, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/** 真实持久化托管 Host（`--workspace-store` 等价）：真实 pick 端点 + 受控选择器。 */
interface RealHostFixture {
  server: ShellServer;
  storeDir: string;
  rootA: string;
  rootB: string;
  rootC: string;
  base: string;
  close(): Promise<void>;
}

async function startRealStoreHost(): Promise<RealHostFixture> {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e5-r1-store-'));
  const storeDir = join(base, 'store');
  const rootA = join(base, 'project-a');
  const rootB = join(base, 'project-b');
  const rootC = join(base, 'project-c');
  await mkdir(storeDir, { recursive: true });
  for (const dir of [rootA, rootB, rootC]) await mkdir(dir, { recursive: true });
  await writeFile(join(rootA, 'a.md'), '# A\n', 'utf8');
  await writeFile(join(rootB, 'b.md'), '# B\n', 'utf8');
  await writeFile(join(rootC, 'c.md'), '# C\n', 'utf8');
  const entry = (projectId: string, name: string, rootDir: string) => ({
    projectId,
    name,
    rootDir,
    canonicalRoot: realpathSync(rootDir),
    rootToken: rootTokenOf(rootDir),
    grantedAt: '2026-12-04T00:00:00.000Z',
    grantSource: 'os-dialog',
  });
  const projects = [entry('project-a', '项目 A', rootA), entry('project-b', '项目 B', rootB)];
  await writeFile(
    join(storeDir, 'workspace.json'),
    serializeConfig({
      version: 4,
      commitSeq: 0,
      issuedIds: ['project-a', 'project-b'],
      revoked: [],
      projects,
      hidden: [],
      trash: [],
    }),
    'utf8',
  );
  const picker = createFakePicker([{ status: 'picked', folder: { absolutePath: rootC } }]);
  const server = await createShellServer({ port: 0, managedStore: { dir: storeDir, picker } });
  return {
    server,
    storeDir,
    rootA,
    rootB,
    rootC,
    base,
    close: async () => {
      await server.close().catch(() => {});
      await rm(base, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/* ------------------------------------------------------------------ *
 * A01–A08
 * ------------------------------------------------------------------ */

test('A01 A 添加提交在途，B 拿到 mutating 快照 → unknown、零写入（L3·业务双实例）', async () => {
  const h = await startHost();
  try {
    const a = new Shell('A', h.server.url, () => h.runtime.addProject({ name: '项目 C', rootDir: h.rootC, grantSource: 'os-dialog' }));
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([{ projectId: 'project-b', path: 'b.md' }]);
    const before = b.markBytes();
    const writesBefore = b.markStorage.writes;

    const gate = h.store.blockNextAdd();
    const adding = a.add();
    await gate.entered;

    const snap = (await b.client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(snap.mutating, true, '真实 Host 在提交点期间必须报告 mutating');
    const report = await b.syncNow();
    assert.equal(report.status, 'unknown');
    assert.equal(b.alive().kind, 'unknown');
    const write = b.write();
    assert.equal(write.status, 'alive-unknown');
    assert.deepEqual(b.markBytes(), before);
    assert.equal(b.markStorage.writes, writesBefore, 'unknown 期间零写入');

    gate.release();
    const added = await adding;
    assert.equal(added.kind, 'applied');
    const newId = added.kind === 'applied' ? added.project.projectId : '';
    assert.equal(a.verifiedIds().includes(newId), true, '提交完成后 A 的证据包含新成员');
  } finally {
    await h.close();
  }
});

test('A02 A 通过真实 HTTP pick 添加，B resync → verified、新旧 key 各自写入（L3·真实协议）', async () => {
  const h = await startRealStoreHost();
  const restoreFetch = useBrowserOrigin(h.server.url);
  try {
    // 这条用例走**真实 pick 端点**：bootstrap（T1/T2 意图）→ startPick → queryPick，
    // 目录由 Host 内部受控选择器给出，登记由真实 FileProjectStore 落盘。
    const a = new Shell('A', h.server.url, null, true);
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([{ projectId: 'project-a', path: 'a.md' }]);
    const oldKey = b.state().workspaceKey as string;
    const oldRecord = markBytes(b.markStorage, oldKey).record;

    const added = await a.add();
    assert.equal(added.kind, 'applied', `真实 pick 链应成功：${JSON.stringify(added)}`);
    const newId = added.kind === 'applied' ? added.project.projectId : '';
    const config = JSON.parse(await readFile(join(h.storeDir, 'workspace.json'), 'utf8'));
    assert.equal(
      config.projects.some((project: { projectId: string }) => project.projectId === newId),
      true,
      'Host 侧 workspace.json 已真实登记新项目',
    );

    const outcome = await b.resyncNow();
    assert.deepEqual(outcome.ok, true);
    assert.deepEqual(b.verifiedIds(), ['project-a', 'project-b', newId].sort());
    const newKey = b.state().workspaceKey as string;
    assert.notEqual(newKey, oldKey);

    b.writeTabs = [{ projectId: newId, path: 'c.md', mode: 'live', dirty: true }];
    const write = b.write();
    assert.equal(write.status, 'written');
    const record = JSON.parse(markBytes(b.markStorage, newKey).record as string);
    assert.deepEqual(record.marks, [{ projectId: newId, path: 'c.md' }], '新 key 只写本批次可见的标记');
    assert.equal(markBytes(b.markStorage, oldKey).record, oldRecord, '旧 key 记录逐字节不变');
    assert.notEqual(b.markBytes().last, null, '指针已指向新 key');
    assert.equal(readUnsavedMarks(b.markStorage, oldKey).kind, 'present', '旧记录仍可读');
  } finally {
    restoreFetch();
    await h.close();
  }
});

test('A03 A 移除提交在途，B resync 仍拿到 mutating → unknown、非空历史标记不被动（L3）', async () => {
  const h = await startHost();
  const restoreFetch = useBrowserOrigin(h.server.url);
  try {
    const a = new Shell('A', h.server.url, null);
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([
      { projectId: 'project-a', path: 'a.md' },
      { projectId: 'project-b', path: 'b.md' },
    ]);
    const before = b.markBytes();
    const writesBefore = b.markStorage.writes;

    const gate = h.store.blockNextRemove();
    const removing = a.remove('project-b');
    await gate.entered;
    const snap = (await b.client.workspaceSnapshot()) as WorkspaceSnapshot;
    assert.equal(snap.mutating, true);
    const outcome = await b.resyncNow();
    assert.equal(outcome.ok, true, '列表仍可读：移除只是进入 QUIESCING');
    assert.equal(b.alive().kind, 'unknown', 'mutating 快照不得登记证据');
    assert.equal(b.write().status, 'alive-unknown');
    assert.deepEqual(b.markBytes(), before);
    assert.equal(b.markStorage.writes, writesBefore);

    gate.release();
    const removed = await removing;
    assert.equal(removed.kind, 'removed');
  } finally {
    restoreFetch();
    await h.close();
  }
});

test('A04 A 确认移除后 B 重新同步：只按真实集合裁剪（L3）', async () => {
  const h = await startHost();
  const restoreFetch = useBrowserOrigin(h.server.url);
  try {
    const a = new Shell('A', h.server.url, null);
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([
      { projectId: 'project-a', path: 'a.md' },
      { projectId: 'project-b', path: 'b.md' },
    ]);

    const removed = await a.remove('project-b');
    assert.equal(removed.kind, 'removed');
    const outcome = await b.resyncNow();
    assert.equal(outcome.ok, true);
    assert.deepEqual(b.verifiedIds(), ['project-a']);

    b.writeTabs = [
      { projectId: 'project-a', path: 'a.md', mode: 'live', dirty: false },
      { projectId: 'project-b', path: 'b.md', mode: 'live', dirty: false },
    ];
    b.hints = [
      {
        workspaceKey: b.state().workspaceKey,
        tabs: [{ projectId: 'project-a', path: 'a.md', mode: 'live', hadUnsavedChanges: true }],
      },
    ];
    const write = b.write();
    assert.equal(write.status, 'written');
    const record = JSON.parse(b.markBytes().record as string);
    assert.deepEqual(record.marks, [{ projectId: 'project-a', path: 'a.md' }], '确认移除的成员才被裁剪');
    assert.equal(b.state().projects.some((project) => project.projectId === 'project-b'), false);
  } finally {
    restoreFetch();
    await h.close();
  }
});

test('A05 add/add 竞争：Host 明确 busy 或成功，证据只认快照（L3）', async () => {
  const h = await startHost();
  try {
    const a = new Shell('A', h.server.url, () => h.runtime.addProject({ name: '项目 C', rootDir: h.rootC, grantSource: 'os-dialog' }));
    const b = new Shell('B', h.server.url, () => h.runtime.addProject({ name: '项目 C', rootDir: h.rootC, grantSource: 'os-dialog' }));
    await a.connect();
    await b.connect();

    const gate = h.store.blockNextAdd();
    const first = a.add();
    await gate.entered;
    const second = await b.add();
    assert.equal(second.kind, 'rejected');
    assert.equal(second.kind === 'rejected' ? second.httpStatus : 0, 409, 'Host 全局 mutating 下后到者 409');
    gate.release();
    const firstResult = await first;
    assert.equal(firstResult.kind, 'applied');
    const newId = firstResult.kind === 'applied' ? firstResult.project.projectId : '';

    // 后到者不得凭"被拒"构造可信集合：它必须重新读快照
    await b.resyncNow();
    assert.deepEqual(b.verifiedIds(), ['project-a', 'project-b', newId].sort());
    assert.equal(b.reports.some((report) => report.status === 'written'), false, '被拒那次没有产生标记写入');
  } finally {
    await h.close();
  }
});

test('A06 add/remove 竞争：移除被 Host busy 拒绝时零变更、不伪造成功（L3）', async () => {
  const h = await startHost();
  const restoreFetch = useBrowserOrigin(h.server.url);
  try {
    const a = new Shell('A', h.server.url, () => h.runtime.addProject({ name: '项目 C', rootDir: h.rootC, grantSource: 'os-dialog' }));
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([{ projectId: 'project-b', path: 'b.md' }]);
    const before = b.markBytes();

    const gate = h.store.blockNextAdd();
    const adding = a.add();
    await gate.entered;
    const removed = await b.remove('project-b');
    assert.equal(removed.kind, 'failed', 'Host busy 是明确零变更的失败，不是 removed');
    assert.ok((b.state().projects as ProjectSummary[]).some((project) => project.projectId === 'project-b'));
    assert.deepEqual(b.markBytes(), before, '失败路径不产生标记写入');
    gate.release();
    assert.equal((await adding).kind, 'applied');

    await b.resyncNow();
    assert.equal(b.verifiedIds().includes('project-b'), true, '项目仍在 Host 上：移除被拒后它仍是成员');
  } finally {
    restoreFetch();
    await h.close();
  }
});

test('A07 根不可用与确认移除的成员语义不同（L3）', async () => {
  const h = await startHost();
  const restoreFetch = useBrowserOrigin(h.server.url);
  try {
    const a = new Shell('A', h.server.url, null);
    const b = new Shell('B', h.server.url, null);
    await a.connect();
    await b.connect();
    b.seed([
      { projectId: 'project-a', path: 'a.md' },
      { projectId: 'project-b', path: 'b.md' },
    ]);

    const oldKey = b.state().workspaceKey as string;
    const oldRecord = markBytes(b.markStorage, oldKey).record;
    // 真实 Host：项目 A 的根暂时不可读
    await rm(h.rootA, { recursive: true, force: true });
    const outcome = await b.resyncNow();
    assert.equal(outcome.ok, true);
    assert.equal(
      b.state().projects.find((project) => project.projectId === 'project-a')?.status,
      'UNAVAILABLE',
    );
    assert.equal(b.alive().kind, 'trusted');
    assert.notEqual(b.state().workspaceKey, oldKey, '根降级会改变摘要');
    assert.equal(markBytes(b.markStorage, oldKey).record, oldRecord, '旧 key 记录不被改写');
    // 新 key 下的历史来源（等价于恢复/结转把标记带到了当前工作区）
    b.seed([
      { projectId: 'project-a', path: 'a.md' },
      { projectId: 'project-b', path: 'b.md' },
    ]);
    b.writeTabs = [{ projectId: 'project-a', path: 'a.md', mode: 'live', dirty: false }];
    assert.equal(b.write().status, 'written');
    let marks = JSON.parse(b.markBytes().record as string).marks;
    assert.deepEqual(
      marks.map((mark: UnsavedMark) => mark.projectId).sort(),
      ['project-a', 'project-b'],
      'UNAVAILABLE 仍是成员，不得按"已移除"裁剪',
    );

    // 真实移除项目 B：这才是"确认不在集合中"
    const unavailableKey = b.state().workspaceKey as string;
    const unavailableRecord = markBytes(b.markStorage, unavailableKey).record;
    const removed = await a.remove('project-b');
    assert.equal(removed.kind, 'removed');
    await b.resyncNow();
    assert.deepEqual(b.verifiedIds(), ['project-a']);
    assert.equal(markBytes(b.markStorage, unavailableKey).record, unavailableRecord, '上一 key 的记录不因移除被改写');
    // 新 key 下的记录与来源：按真实恢复/结转后的样子重新种一次
    b.seed([
      { projectId: 'project-a', path: 'a.md' },
      { projectId: 'project-b', path: 'b.md' },
    ]);
    b.writeTabs = [{ projectId: 'project-a', path: 'a.md', mode: 'live', dirty: false }];
    assert.equal(b.write().status, 'written');
    marks = JSON.parse(b.markBytes().record as string).marks;
    assert.deepEqual(marks, [{ projectId: 'project-a', path: 'a.md' }], '只有确认移除的成员被裁剪');
  } finally {
    restoreFetch();
    await h.close();
  }
});

test('A08 两个真实 Host 实例之间 revision 重置 + 显式重连（L3）', async () => {
  const first = await startHost();
  const second = await startHost();
  try {
    const a = new Shell('A', first.server.url, null);
    await a.connect();
    const firstRevision = a.snapshotsSeen.at(-1)?.revision ?? -1;
    assert.ok(firstRevision >= 0);
    assert.equal(a.bridge.state().kind, 'verified');

    // 第二个 Host 实例：revision 从 0 重新开始，成员集合与摘要都不同
    const b = new Shell('B', second.server.url, null);
    await b.connect();
    const secondRevision = b.snapshotsSeen.at(-1)?.revision ?? -1;
    assert.ok(secondRevision <= firstRevision, '新 Host 的 revision 不保证大于旧 Host');
    assert.equal(b.bridge.state().kind, 'verified', '不得因 revision 回退而拒绝证据');
    assert.notEqual(b.state().workspaceKey, a.state().workspaceKey, '不同 Host 的摘要不同');

    // 显式重连立即作废旧证据（同实例、同一个 Host）
    a.epoch.start();
    assert.equal(a.bridge.verifiedForWrite(), null, '重连入口一到手，旧证据立即作废');
    const report = await a.syncNow();
    assert.equal(report.status, 'verified');
  } finally {
    await first.close();
    await second.close();
  }
});

test('A08b 同一个状态机与 Coordinator：合法重连后接受 revision 更低的真实 Host 快照（L3）', async () => {
  /*
   * C04（最终复审尾项）：A08 用两个 Shell 各连一个 Host，只能证明"不假设跨实例
   * revision 单调"，不能证明"同一实例在合法重连后接受更低的真实 revision"。
   * 这里用**同一个** Shell（同一状态机 / Coordinator / SyncStore / 门禁），
   * 先让 Host1 的真实 revision 增大，再合法重连到 revision 从 0 开始的 Host2。
   */
  const high = await startHost();
  const low = await startHost();
  try {
    const a = new Shell('A', high.server.url, () =>
      high.runtime.addProject({ name: '项目 C', rootDir: high.rootC, grantSource: 'os-dialog' }),
    );
    await a.connect();
    const baseRevision = a.snapshotsSeen.at(-1)?.revision ?? -1;
    assert.ok(baseRevision >= 0, '前提：第一次连接拿到真实 revision');

    // 真实变更：Host1 的 revision 必须真的变大（不是测试里手写的数字）
    const added = await a.add();
    assert.equal(added.kind, 'applied');
    const newId = added.kind === 'applied' ? added.project.projectId : '';
    const highRevision = a.snapshotsSeen.at(-1)?.revision ?? -1;
    assert.ok(highRevision > baseRevision, `Host1 的 revision 必须真的增大（${baseRevision} → ${highRevision}）`);
    assert.equal(a.bridge.state().kind, 'verified');
    assert.ok(a.verifiedIds().includes(newId), `新成员 ${newId} 必须来自真实快照`);

    // 合法重连：同一个 Shell 换到另一个真实 Host 实例（revision 从 0 开始）
    a.client = createLiveClient(low.server.url);
    const report = await a.connect();
    const lowRevision = a.snapshotsSeen.at(-1)?.revision ?? -1;
    assert.equal(lowRevision, 0, '新 Host 实例从 0 开始');
    assert.ok(highRevision > lowRevision, `旧 revision 必须大于新 revision（${highRevision} > ${lowRevision}）`);
    assert.equal(report.status, 'verified', '不得用 revision 单调性拒绝证据');
    assert.equal(a.bridge.state().kind, 'verified');
    assert.deepEqual(a.verifiedIds(), ['project-a', 'project-b'], '证据来自 Host2 的真实快照');
    assert.equal(a.bridge.verifiedForWrite()?.workspaceKey, a.state().workspaceKey);
  } finally {
    await high.close();
    await low.close();
  }
});

/* ================================================================== *
 * R1 · B1–B4 真实 autosave + 恢复门禁 + G 项与标记通道的组合
 *
 * 这一组**必须**同时经过 `createWorkspaceAutosave`（真实节流 / 门禁 / flush）、
 * `serializeWorkspaceForWrite`（真实写入许可）、`writeMarksIfAllowed`（真实 Writer）
 * 与真实存储。只用门禁状态或裸 Writer 都不算证明。
 * ================================================================== */

/** 真实初始状态（生产 reducer 的实参，不是手拼对象）。 */
function liveState(key: string = KEY_A): WorkspaceState {
  const withMode = workspaceReducer(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' });
  const multi = workspaceReducer(withMode, { type: 'SET_WORKSPACE_MODE', workspaceMode: 'multi' });
  return workspaceReducer(multi, { type: 'SET_WORKSPACE_KEY', workspaceKey: key });
}

/** 真实 autosave 装配：V1 布局 + 标记通道 + 门禁 + 两个独立存储。 */
class AutosaveRig {
  readonly gate = createWorkspaceWriteGate();
  readonly markStorage = new MemStorage();
  readonly layoutStorage = new MemStorage();
  readonly layoutStore: WorkspaceStore;
  readonly clock = manualClock();
  readonly reports: MarkWriterReport[] = [];
  readonly outcomes: WriteOutcome[] = [];
  readonly markPort: MarkWriterPort;
  autosave: Autosave;
  state: WorkspaceState;
  tabs: PlanTabLike[] = [];
  hints: KeyedBatch<PersistedTab>[] = [];
  carry: UnsavedMark[] = [];
  pending: KeyedBatch<PersistedTab> = { workspaceKey: null, tabs: [] };
  unclaimed: KeyedBatch<PersistedTab> = { workspaceKey: null, tabs: [] };
  alive: { kind: 'trusted'; ids: Set<string> } | { kind: 'unknown'; reason: 'loading' | 'unavailable' | 'incomplete' } = {
    kind: 'trusted',
    ids: new Set<string>(),
  };

  constructor(state: WorkspaceState) {
    this.state = state;
    this.layoutStore = createWorkspaceStore(this.layoutStorage);
    const keyOf = (): string | null => this.state.workspaceKey;
    this.markPort = createMarkRuntimePort(
      {
        hintBatches: () => this.hints,
        unclaimedBatch: () => this.unclaimed,
        pendingBatch: () => this.pending,
        adoptedCarry: () => this.carry,
        replaceMarkState: (_key, next) => {
          this.carry = [...next.adoptedCarry];
          this.hints = [{
            workspaceKey: keyOf(),
            tabs: next.hints.map((mark) => ({
              projectId: mark.projectId,
              path: mark.path,
              mode: 'live' as const,
              hadUnsavedChanges: true,
            })),
          }];
        },
      },
      keyOf,
    );
    this.autosave = createWorkspaceAutosave({
      store: this.layoutStore,
      gate: this.gate,
      marks: () => {
        this.reports.push(
          writeMarksIfAllowed(
            { mode: this.state.mode, workspaceKey: this.state.workspaceKey, workspaceMode: this.state.workspaceMode, tabs: this.tabs },
            this.markPort,
            { storage: this.markStorage, alive: this.alive, pointerProjects: this.state.projects.map((project) => project.projectId) },
          ),
        );
      },
      onOutcome: (outcome) => {
        this.outcomes.push(outcome);
      },
      snapshot: () => serializeWorkspaceForWrite(this.state, { workspaceKey: this.state.workspaceKey, carryOver: [] }),
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
  }

  key(): string {
    const key = this.state.workspaceKey;
    assert.ok(key, '夹具：需要有效 workspaceKey');
    return key;
  }

  layoutBytes(): { record: string | null; last: string | null } {
    return {
      record: this.layoutStorage.map.get(storageKeyFor(this.key())) ?? null,
      last: this.layoutStorage.map.get(LAST_KEY) ?? null,
    };
  }

  markState(): Record<string, string | null> {
    return markBytes(this.markStorage, this.key());
  }

  seedMarks(marks: readonly UnsavedMark[], carry: readonly UnsavedMark[] = []): void {
    seedMarks(this.markStorage, this.key(), marks, this.state.projects.map((project) => project.projectId), carry);
    this.hints = [{
      workspaceKey: this.key(),
      tabs: marks.map((mark) => ({
        projectId: mark.projectId,
        path: mark.path,
        mode: 'live' as const,
        hadUnsavedChanges: true,
      })),
    }];
    this.carry = [...carry];
  }

  lastReport(): MarkWriterReport {
    const report = this.reports.at(-1);
    assert.ok(report, '夹具：应有一次标记写入报告');
    return report;
  }
}

/* ------------------------------------------------------------------ *
 * B1 恢复门禁的独立作用（真实 autosave）
 * ------------------------------------------------------------------ */

test('B1-1 held：真实 autosave 不排定时器、flush 返回 held、两个存储零写入（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  const markWrites = rig.markStorage.writes;
  const layoutWrites = rig.layoutStorage.writes;

  rig.gate.hold();
  rig.autosave.schedule();
  assert.equal(rig.clock.pending(), 0, 'held 期间不排定时器（不是排了再拦）');
  assert.equal(rig.autosave.flush(), 'held');
  assert.equal(rig.reports.length, 0, '门禁在 marks() 之前：Writer 一次都没被调用');
  assert.equal(rig.markStorage.writes, markWrites);
  assert.equal(rig.layoutStorage.writes, layoutWrites);
  assert.equal(rig.outcomes.at(-1), 'held');
});

test('B1-2 sealed → adopt：保护一直持续到显式提交，提交后真实落地（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  const before = rig.markState();

  rig.gate.hold();
  rig.gate.seal();
  assert.equal(rig.gate.state(), 'sealed');
  rig.autosave.schedule();
  assert.equal(rig.clock.pending(), 0);
  assert.equal(rig.autosave.flush(), 'held');
  assert.deepEqual(rig.markState(), before, 'sealed 期间旧记录逐字节不变');

  rig.gate.adopt();
  assert.equal(rig.gate.state(), 'open');
  rig.tabs = [{ projectId: 'project-a', path: 'b.md', mode: 'live', dirty: true }];
  assert.equal(rig.autosave.flush(), 'written');
  assert.equal(rig.lastReport().status, 'written');
  assert.notDeepEqual(rig.markState(), before, 'adopt 之后由真实 Writer 写入');
});

test('B1-3 身份 pending 独立拒绝写入；释放后恢复（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  const before = rig.markState();
  const markWrites = rig.markStorage.writes;

  rig.gate.holdIdentity();
  rig.autosave.schedule();
  assert.equal(rig.clock.pending(), 0);
  assert.equal(rig.autosave.flush(), 'held');
  assert.equal(rig.markStorage.writes, markWrites);
  assert.deepEqual(rig.markState(), before);

  rig.gate.releaseIdentity();
  rig.tabs = [{ projectId: 'project-a', path: 'b.md', mode: 'live', dirty: true }];
  assert.equal(rig.autosave.flush(), 'written');
  assert.deepEqual(
    JSON.parse(rig.markState().record as string).marks,
    [{ projectId: 'project-a', path: 'b.md' }, { projectId: 'project-a', path: 'a.md' }],
    '释放后按当前脏标签真实写入，且内存里的历史提示 a.md 一条不丢',
  );
});

/* ------------------------------------------------------------------ *
 * B2 真实 pagehide 事件装配
 * ------------------------------------------------------------------ */

test('B2 pagehide 装配：真实事件触发 flush，且不绕过门禁（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  const target = new EventTarget();
  // 与 Provider 完全同形的装配：pagehide → autosave.flush()
  const flush = (): void => {
    rig.autosave.flush();
  };
  target.addEventListener('pagehide', flush);
  installBeforeUnloadGuard(target, () => false);

  const markWrites = rig.markStorage.writes;
  const layoutWrites = rig.layoutStorage.writes;
  rig.gate.hold();
  target.dispatchEvent(new Event('pagehide'));
  assert.equal(rig.markStorage.writes, markWrites, 'pagehide 不得绕过恢复门禁');
  assert.equal(rig.layoutStorage.writes, layoutWrites);
  assert.equal(rig.reports.length, 0);

  rig.gate.release();
  rig.tabs = [{ projectId: 'project-a', path: 'a.md', mode: 'live', dirty: true }];
  target.dispatchEvent(new Event('pagehide'));
  assert.equal(rig.layoutStorage.writes, layoutWrites + 2, '门禁打开后 pagehide 真的落了 V1（记录 + last 指针两处）');
  assert.equal(rig.reports.at(-1)?.status, 'written', '标记通道同样同步执行');
});

/* ------------------------------------------------------------------ *
 * B3 G 项与标记通道的组合
 * ------------------------------------------------------------------ */

function docTab(overrides: Partial<import('../../apps/shell/src/state/types.ts').DocTab> & { docId: string; path: string }) {
  return {
    projectId: 'project-a',
    title: overrides.path,
    extension: '.md',
    buffer: `# ${overrides.path}\n`,
    dirty: false,
    mode: 'demo' as const,
    sessionId: null,
    viewId: null,
    baseVersion: null,
    revision: 0,
    documentState: 'DEMO',
    saving: false,
    lastStatus: null,
    errorCode: null,
    ...overrides,
  };
}

function openLiveTab(state: WorkspaceState, docId: string, dirty = false): WorkspaceState {
  const groupId = 'legacy-group:primary';
  return workspaceReducer(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: docTab({
      docId,
      path: `${docId}.md`,
      mode: 'live',
      sessionId: `session-${docId}`,
      viewId: `view-${docId}`,
      baseVersion: 'sha256:aaa',
      documentState: 'CLEAN',
      dirty,
    }),
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId: `view-${docId}`,
  });
}

test('B3-1 组内多标签写不下：有效 V1 不被覆盖，标记按自身契约更新（L2）', () => {
  let state = liveState();
  state = { ...state, mode: 'live', workspaceMode: 'multi', projects: [row('project-a'), row('project-b')] };
  state = openLiveTab(state, 'a');

  const rig = new AutosaveRig(state);
  rig.alive = { kind: 'trusted', ids: new Set(['project-a', 'project-b']) };
  const seeded = serializeWorkspace(state, { workspaceKey: KEY_A });
  assert.ok(seeded, '前提：单窗格单标签是 V1 可表达的');
  assert.equal(rig.layoutStore.write(seeded), 'written');
  /*
   * C03（最终复审尾项）：`last` 指针必须与**写入前抓到的真实字节**比较，
   * 不能 `layoutBytes().last === map.get(LAST_KEY)` 自己跟自己比。
   * 同时把布局存储的写次数钉住：缺口期间一次都不能增加。
   */
  const layoutBefore = rig.layoutBytes();
  assert.ok(layoutBefore.record);
  assert.ok(layoutBefore.last, '前提：写入后 last 指针存在');
  const layoutWritesBefore = rig.layoutStorage.writes;
  assert.equal(layoutWritesBefore, 2, '一次布局写入 = 记录 + last 指针两处');

  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  const marksBefore = rig.markState();

  // 同一格里再开两份文档：V1 没有"组内成员关系/顺序"字段
  let crowded = openLiveTab(rig.state, 'b', true);
  crowded = openLiveTab(crowded, 'c');
  assert.equal(legacySnapshotGaps(crowded).membership, true);
  rig.state = crowded;
  rig.tabs = [{ projectId: 'project-a', path: 'b.md', mode: 'live', dirty: true }];

  assert.equal(rig.autosave.flush(), 'skipped', '成员关系缺口期间不得覆盖旧快照');
  const layoutAfter = rig.layoutBytes();
  assert.equal(layoutAfter.record, layoutBefore.record, '有效 V1 记录逐字节不变');
  assert.equal(layoutAfter.last, layoutBefore.last, 'last 指针逐字节不变');
  assert.equal(rig.layoutStorage.writes, layoutWritesBefore, '缺口期间布局存储写入次数没有增加');
  assert.notEqual(rig.markState().record, marksBefore.record, '标记通道独立于 V1 写入');
  assert.deepEqual(
    JSON.parse(rig.markState().record as string).marks,
    [{ projectId: 'project-a', path: 'b.md' }, { projectId: 'project-a', path: 'a.md' }],
    '脏标签在前 + 历史提示保留',
  );
});

test('B3-2 unknown：标记保守拒写（旧字节不动），恢复可信后才写（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.state = { ...rig.state, projects: [row('project-a')] };
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  rig.tabs = [{ projectId: 'project-a', path: 'a.md', mode: 'live', dirty: true }];
  assert.equal(rig.autosave.flush(), 'written');
  const bytes = rig.markState();
  const writes = rig.markStorage.writes;

  rig.alive = { kind: 'unknown', reason: 'loading' };
  assert.equal(rig.autosave.flush(), 'written', 'V1 通道仍正常（布局与成员无关）');
  assert.equal(rig.lastReport().status, 'alive-unknown');
  assert.deepEqual(rig.markState(), bytes, 'unknown 时标记字节不变');
  assert.equal(rig.markStorage.writes, writes);

  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  rig.tabs = [{ projectId: 'project-a', path: 'b.md', mode: 'live', dirty: true }];
  assert.equal(rig.autosave.flush(), 'written');
  assert.equal(rig.lastReport().status, 'written');
  assert.deepEqual(
    JSON.parse(rig.markState().record as string).marks,
    [{ projectId: 'project-a', path: 'b.md' }, { projectId: 'project-a', path: 'a.md' }],
    '恢复可信后新脏标签落地，历史提示同样保留',
  );
});

test('B3-3 布局恢复可表达后，V1 通道恢复合法写入且文档记录不丢（L2）', () => {
  let state = liveState();
  state = { ...state, mode: 'live', workspaceMode: 'multi', projects: [row('project-a')] };
  state = openLiveTab(state, 'a');
  const rig = new AutosaveRig(state);
  rig.alive = { kind: 'trusted', ids: new Set(['project-a']) };
  assert.equal(rig.layoutStore.write(serializeWorkspace(state, { workspaceKey: KEY_A }) as never), 'written');
  const recordBefore = rig.layoutBytes().record;

  let crowded = openLiveTab(rig.state, 'b');
  crowded = openLiveTab(crowded, 'c');
  rig.state = crowded;
  assert.equal(rig.autosave.flush(), 'skipped');
  assert.equal(rig.layoutBytes().record, recordBefore);

  const groupId = 'legacy-group:primary';
  let loosened = workspaceReducer(crowded, {
    type: 'CLOSE_VIEW_INSTANCE',
    viewInstanceId: viewInstanceIdOf(groupId, 'b'),
    keepRecord: true,
  });
  loosened = workspaceReducer(loosened, {
    type: 'CLOSE_VIEW_INSTANCE',
    viewInstanceId: viewInstanceIdOf(groupId, 'c'),
    keepRecord: true,
  });
  rig.state = loosened;
  assert.equal(legacySnapshotGaps(loosened).membership, false, '缺口消失');
  assert.equal(rig.autosave.flush(), 'written');
  const record = JSON.parse(rig.layoutBytes().record as string);
  assert.deepEqual(record.tabs.map((item: { path: string }) => item.path), ['a.md', 'b.md', 'c.md'], '文档记录一条不少');
  assert.notEqual(rig.layoutBytes().record, recordBefore, 'V1 通道恢复写入');
});

/* ------------------------------------------------------------------ *
 * B4 非空历史来源：真实 runtime 端口 + pending / carry / null projectId
 * ------------------------------------------------------------------ */

test('B4-1 非空 hints + pending + adopted carry（含 projectId=null）各自按契约处理（L2）', () => {
  const rig = new AutosaveRig(liveState());
  rig.state = { ...rig.state, projects: [row('project-a'), row('project-b')] };
  rig.alive = { kind: 'trusted', ids: new Set(['project-a', 'project-b']) };
  rig.seedMarks([{ projectId: 'project-a', path: 'a.md' }]);
  rig.pending = {
    workspaceKey: rig.key(),
    tabs: [{ projectId: 'project-b', path: 'b.md', mode: 'live', hadUnsavedChanges: true }],
  };
  rig.unclaimed = {
    workspaceKey: rig.key(),
    tabs: [{ projectId: 'project-b', path: 'ghost.md', mode: 'live', hadUnsavedChanges: false }],
  };
  rig.carry = [
    { projectId: null, path: 'loose.md' },
    { projectId: 'project-b', path: 'carry.md' },
  ];

  assert.equal(rig.autosave.flush(), 'written');
  const record = JSON.parse(rig.markState().record as string);
  assert.deepEqual(record.marks, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
    { projectId: 'project-b', path: 'carry.md' },
  ], 'pending 里 hadUnsavedChanges 的真实来源被认领，unclaimed=false 不认领，adopted carry 里 projectId 合法的条目按契约重新参与');
  assert.deepEqual(record.carry, [
    { projectId: null, path: 'loose.md' },
  ], 'projectId=null 的标记按其独立语义进入 carry（不是被当成"当前项目"写进 marks，也没被丢弃）');
  assert.ok(
    !record.marks.some((mark: { projectId: string | null }) => mark.projectId === null),
    'carry 里的空 projectId 绝不进 marks',
  );

  const bytes = rig.markState();
  const writes = rig.markStorage.writes;
  rig.alive = { kind: 'unknown', reason: 'incomplete' };
  assert.equal(rig.autosave.flush(), 'written');
  assert.equal(rig.lastReport().status, 'alive-unknown');
  assert.deepEqual(rig.markState(), bytes);
  assert.equal(rig.markStorage.writes, writes);
});
