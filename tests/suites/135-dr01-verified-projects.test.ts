/**
 * DR01 · TASK-3E-3：Verified Projects 可信成员集合状态机（Suite 135）。
 *
 * 三条主线：
 * 1. **状态机本身**（A–I、K、L）：纯同步事件序列，无网络、无计时器、无 React；
 * 2. **与既有运行时的接线**（J）：真实 `aliveForWrite()`、真实 `partitionMarks()` /
 *    `planMarkSet()`、真实 `writeMarksIfAllowed()` + 内存 Storage —— 不复制任何实现；
 * 3. **安全契约**：可信度不足 ≠ 项目已不存在；证据失效不可逆；旧请求不改别人的状态。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  WorkspaceMode,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../../apps/shell/src/client/client-api.ts';
import { WorkspaceSnapshotError } from '../../apps/shell/src/client/client-api.ts';
import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import type { ProjectSummary } from '../../apps/shell/src/client/client-api.ts';
import {
  ALL_VERIFIED_UNKNOWN_REASONS,
  createVerifiedProjectsMachine,
  toVerifiedProjects,
  type ClientWorkspaceOwnership,
  type CurrentWorkspaceIdentity,
  type VerifiedProjectsHost,
  type VerifiedState,
  type VerifiedUnknownReason,
} from '../../apps/shell/src/state/verified-projects.ts';
import {
  aliveForWrite,
  type VerifiedProjects,
} from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import { partitionMarks, planMarkSet, type PlanTabLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import { writeMarksIfAllowed, type MarkWriterPort, type MarkWriterState } from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import {
  digestOf,
  unsavedMarkKey,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';

const K1 = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-03T00:00:00.000Z';

/* ------------------------------------------------------------------ *
 * 夹具：可控归属 + 快照构造
 * ------------------------------------------------------------------ */

const project = (projectId: string, status: 'READY' | 'UNAVAILABLE' = 'READY'): ProjectSummary => ({
  projectId,
  name: projectId,
  status,
});

const BASE_SNAPSHOT: WorkspaceSnapshot = {
  status: 'APPLIED',
  workspaceMode: 'multi',
  revision: 7,
  mutating: false,
  workspaceKey: K1,
  projects: [project('project-a')],
};

/** 允许构造"非法形状"的快照：状态机必须自己再查一遍，不能只信类型标注。 */
function snap(over: Record<string, unknown> = {}): WorkspaceSnapshot {
  return { ...BASE_SNAPSHOT, ...over } as unknown as WorkspaceSnapshot;
}

function ownership(over: Partial<ClientWorkspaceOwnership> = {}): ClientWorkspaceOwnership {
  return {
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: K1,
    loadEpoch: 1,
    identityRevision: 0,
    identityPending: false,
    projectIds: ['project-a'],
    ...over,
  };
}

/**
 * 可控宿主：测试直接改 `own`，状态机在结算时读"此刻"的归属。
 *
 * 这模拟的是 Provider 的真实行为（归属由 reducer / epoch / revision 决定），
 * 但把时序完全交给测试，避免真实延迟与竞态。
 */
class Harness implements VerifiedProjectsHost {
  own: ClientWorkspaceOwnership;
  readonly machine;

  constructor(over: Partial<ClientWorkspaceOwnership> = {}) {
    this.own = ownership(over);
    this.machine = createVerifiedProjectsMachine(this);
  }

  ownership(): ClientWorkspaceOwnership {
    return this.own;
  }

  set(over: Partial<ClientWorkspaceOwnership>): void {
    this.own = { ...this.own, ...over };
  }

  /** 发起核验并立即用一份合法快照结算（常用于"先建立一份可信证据"）。 */
  verifyNow(over: Record<string, unknown> = {}): VerifiedState {
    const ticket = this.machine.beginVerification();
    return this.machine.settleVerification(ticket, snap(over)).status === 'applied'
      ? this.machine.state()
      : this.machine.state();
  }
}

function reasonOf(state: VerifiedState): VerifiedUnknownReason | null {
  return state.kind === 'unknown' ? state.reason : null;
}

function identityOf(over: Partial<CurrentWorkspaceIdentity> = {}): CurrentWorkspaceIdentity {
  return {
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: K1,
    identityPending: false,
    projectIds: ['project-a'],
    ...over,
  };
}

/* ------------------------------------------------------------------ *
 * A. 基础状态
 * ------------------------------------------------------------------ */

test('T3E3-A1 初始状态是 absent（未核验），不是 unknown 也不是可信空集', () => {
  const h = new Harness();
  assert.deepEqual(h.machine.state(), { kind: 'absent' });
  assert.equal(toVerifiedProjects(h.machine.state(), identityOf()), null);
});

test('T3E3-A2 beginVerification 立即清掉旧 verified 并转 unknown/loading', () => {
  const h = new Harness();
  h.verifyNow();
  assert.equal(h.machine.state().kind, 'verified');

  const ticket = h.machine.beginVerification();
  assert.equal(ticket.id > 0, true);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'loading' });
});

test('T3E3-A3 合法快照登记 verified：key / ids / revision 全部来自同一次快照', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  const outcome = h.machine.settleVerification(
    ticket,
    snap({ revision: 12, projects: [project('project-a'), project('project-b', 'UNAVAILABLE')] }),
  );
  assert.equal(outcome.status, 'applied');
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind !== 'verified') return;
  assert.equal(state.workspaceKey, K1);
  assert.deepEqual([...state.ids].sort(), ['project-a', 'project-b']);
  assert.equal(state.revision, 12);
});

test('T3E3-A4 state() 每次返回新对象（不允许调用方持有内部状态）', () => {
  const h = new Harness();
  h.verifyNow();
  assert.notEqual(h.machine.state(), h.machine.state());
});

/* ------------------------------------------------------------------ *
 * B. 快照条件
 * ------------------------------------------------------------------ */

test('T3E3-B1 空工作区（key null + 空列表）→ identity-null，绝不登记可信空集', () => {
  const h = new Harness({ workspaceKey: null, projectIds: [] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: null, projects: [] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-null' });
  assert.equal(toVerifiedProjects(h.machine.state(), identityOf({ workspaceKey: null, projectIds: [] })), null);
});

test('T3E3-B2 key 为 null 但列表非空 → identity-null（两种都不能当证据）', () => {
  const h = new Harness({ workspaceKey: null, projectIds: [] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: null }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-null' });
});

test('T3E3-B3 有效摘要 + 空列表 → inconsistent-snapshot（Host 不可能给出这种组合）', () => {
  const h = new Harness({ projectIds: [] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: K1, projects: [] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'inconsistent-snapshot' });
});

test('T3E3-B4 mutating=true → unknown/mutating，并作废旧 verified', () => {
  const h = new Harness();
  h.verifyNow();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ mutating: true }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'mutating' });
});

test('T3E3-B5 非法 revision（负数 / 小数 / 字符串）→ invalid-shape', () => {
  for (const revision of [-1, 1.5, '3', null, 2 ** 53]) {
    const h = new Harness();
    const ticket = h.machine.beginVerification();
    h.machine.settleVerification(ticket, snap({ revision }));
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' }, `revision=${String(revision)}`);
  }
});

test('T3E3-B6 快照 key 与当前客户端 key 不同 → workspace-changed', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: K2 }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

/* ------------------------------------------------------------------ *
 * C. 成员集合
 * ------------------------------------------------------------------ */

test('T3E3-C1 成员集合比较忽略顺序', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-b'), project('project-a')] }),
  );
  assert.equal(h.machine.state().kind, 'verified');
});

test('T3E3-C2 快照里 projectId 重复 → invalid-shape（重复不是"多一个成员"）', () => {
  const h = new Harness({ projectIds: ['project-a'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-a')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' });
});

test('T3E3-C3 快照缺项 → membership-mismatch（不是"项目已移除"）', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-C4 快照多项 → membership-mismatch', () => {
  const h = new Harness({ projectIds: ['project-a'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-C5 UNAVAILABLE 项目照收为成员（不按资源树可读性过滤）', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a', 'UNAVAILABLE'), project('project-b')] }),
  );
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind !== 'verified') return;
  assert.deepEqual([...state.ids].sort(), ['project-a', 'project-b']);
});

test('T3E3-C6 非法 projectId（大写 / 空串 / 非字符串）→ invalid-shape', () => {
  for (const bad of [{ projectId: 'Project-A', name: 'x', status: 'READY' }, { projectId: '', name: 'x', status: 'READY' }, { projectId: 7, name: 'x', status: 'READY' }]) {
    const h = new Harness({ projectIds: ['project-a'] });
    const ticket = h.machine.beginVerification();
    h.machine.settleVerification(ticket, snap({ projects: [bad] }));
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' }, JSON.stringify(bad));
  }
});

/* ------------------------------------------------------------------ *
 * D. 模式与归属
 * ------------------------------------------------------------------ */

test('T3E3-D1 Demo 结论（UNSUPPORTED）→ unknown/demo', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, { status: 'UNSUPPORTED', reason: 'demo' });
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'demo' });
});

test('T3E3-D2 Legacy 工作区 → unknown/legacy（成员集合在 Legacy 下没有意义）', () => {
  const h = new Harness({ workspaceMode: 'legacy', projectIds: [] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'legacy' });
});

test('T3E3-D3 身份待同步 → unknown/identity-pending（快照再漂亮也不算证据）', () => {
  const h = new Harness({ identityPending: true });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap());
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-pending' });
});

test('T3E3-D4 请求在途时 key 变了 → workspace-changed（不把旧工作区的成员集合登记给新工作区）', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.set({ workspaceKey: K2, projectIds: ['project-a', 'project-b'] });
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-b')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

test('T3E3-D5 请求在途时客户端项目列表变了 → membership-mismatch', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.set({ projectIds: ['project-a', 'project-b'] });
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

/* ------------------------------------------------------------------ *
 * E. 异步票据
 * ------------------------------------------------------------------ */

test('T3E3-E1 A 开始 → B 开始 → B 成功 → A 失败：最终保持 B 的 verified', () => {
  const h = new Harness();
  const a = h.machine.beginVerification();
  const b = h.machine.beginVerification();
  h.machine.settleVerification(b, snap({ revision: 9 }));
  assert.equal(h.machine.state().kind, 'verified');

  const late = h.machine.rejectVerification(a, new Error('network down'));
  assert.deepEqual(late, { status: 'ignored', why: 'stale-ticket' });
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 9);
});

test('T3E3-E2 A 迟到成功同样不得覆盖 B 的结果', () => {
  const h = new Harness();
  const a = h.machine.beginVerification();
  const b = h.machine.beginVerification();
  h.machine.settleVerification(b, snap({ revision: 3 }));
  const late = h.machine.settleVerification(a, snap({ revision: 99 }));
  assert.deepEqual(late, { status: 'ignored', why: 'stale-ticket' });
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 3);
});

test('T3E3-E3 票据只能结算一次：重复结算被忽略且不覆盖已产生状态', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ revision: 5 }));
  const again = h.machine.settleVerification(ticket, snap({ revision: 6 }));
  assert.deepEqual(again, { status: 'ignored', why: 'already-settled' });
  const state = h.machine.state();
  if (state.kind === 'verified') assert.equal(state.revision, 5);
});

test('T3E3-E4 当前请求失败 → unknown，并清掉旧 verified', () => {
  const h = new Harness();
  h.verifyNow();
  const ticket = h.machine.beginVerification();
  h.machine.rejectVerification(ticket, new Error('socket hang up'));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'request-failed' });
});

/* ------------------------------------------------------------------ *
 * F. ABA
 * ------------------------------------------------------------------ */

test('T3E3-F1 Live K1 → Demo → Live K1：旧票据不得把结果写回', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  // 切到 Demo 再切回来：模式回到 live，key 也回到 K1，但代次已经推进
  h.set({ mode: 'demo', workspaceKey: null, loadEpoch: 2 });
  h.set({ mode: 'live', workspaceKey: K1, loadEpoch: 3 });
  const outcome = h.machine.settleVerification(ticket, snap());
  assert.equal(outcome.status, 'applied');
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'stale' });
});

test('T3E3-F2 K1 → K2 → K1：字符串相同但身份修订号已推进，旧票据失效', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.set({ workspaceKey: K2, identityRevision: 1 });
  h.set({ workspaceKey: K1, identityRevision: 2 });
  h.machine.settleVerification(ticket, snap());
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'stale' });
});

test('T3E3-F3 被新 begin 取代后，即使归属完全回到原值也不能写入', () => {
  const h = new Harness();
  const old = h.machine.beginVerification();
  h.machine.invalidate('workspace-changed');
  h.set({ loadEpoch: 2 });
  h.set({ loadEpoch: 1 });
  const outcome = h.machine.settleVerification(old, snap());
  assert.deepEqual(outcome, { status: 'ignored', why: 'stale-ticket' });
  assert.notEqual(h.machine.state().kind, 'verified');
});

/* ------------------------------------------------------------------ *
 * G. revision 语义
 * ------------------------------------------------------------------ */

test('T3E3-G1 Host revision 相同但 key 变了 → 不登记（key 才是身份）', () => {
  const h = new Harness();
  h.verifyNow({ revision: 7 });
  const ticket = h.machine.beginVerification();
  h.set({ workspaceKey: K2 });
  h.machine.settleVerification(ticket, snap({ revision: 7, workspaceKey: K2 }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

test('T3E3-G2 key 相同、revision 变了 → 新证据有效，并记录新 revision', () => {
  const h = new Harness();
  h.verifyNow({ revision: 7 });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ revision: 11 }));
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 11);
});

test('T3E3-G3 Host 重连后 revision 从更小的值开始：不把旧 revision 当永久下限', () => {
  const h = new Harness();
  h.verifyNow({ revision: 7 });
  h.set({ loadEpoch: 2 }); // 重连：代次推进，旧证据随之作废
  h.machine.invalidate('stale');
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ revision: 1 }));
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 1);
});

test('T3E3-G4 观察到 Host revision 变化时，旧证据必须显式作废（不会自己"续命"）', () => {
  const h = new Harness();
  h.verifyNow({ revision: 7 });
  // 客户端没有新快照，只是得知 Host 修订号变了：只能作废，不能猜
  h.machine.invalidate('stale');
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'stale' });
  assert.equal(toVerifiedProjects(h.machine.state(), identityOf()), null);
});

/* ------------------------------------------------------------------ *
 * H. 错误分类
 * ------------------------------------------------------------------ */

const snapshotError = (reason: string, httpStatus = 200): WorkspaceSnapshotError =>
  new WorkspaceSnapshotError(reason as never, httpStatus);

test('T3E3-H1 HTTP 404 → host-unsupported（不能据此断定 Host 是 Legacy）', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.rejectVerification(ticket, snapshotError('http-status', 404));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'host-unsupported' });
});

test('T3E3-H2 500 / 502 / 503 → request-failed', () => {
  for (const status of [500, 502, 503]) {
    const h = new Harness();
    const ticket = h.machine.beginVerification();
    h.machine.rejectVerification(ticket, snapshotError('http-status', status));
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'request-failed' }, String(status));
  }
});

test('T3E3-H3 网络异常 / 超时 / 未知抛出 → request-failed', () => {
  for (const error of [new Error('network'), new TypeError('fetch failed'), 'boom', { weird: true }, null]) {
    const h = new Harness();
    const ticket = h.machine.beginVerification();
    h.machine.rejectVerification(ticket, error);
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'request-failed' }, String(error));
  }
});

test('T3E3-H4 200 但非 JSON → invalid-shape', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.rejectVerification(ticket, snapshotError('not-json'));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' });
});

test('T3E3-H5 200 但结构 / 字段非法 → invalid-shape', () => {
  for (const reason of ['body-shape', 'not-applied', 'workspace-mode', 'revision', 'workspace-key', 'projects', 'project-entry', 'duplicate-project-id']) {
    const h = new Harness();
    const ticket = h.machine.beginVerification();
    h.machine.rejectVerification(ticket, snapshotError(reason));
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' }, reason);
  }
});

test('T3E3-H6 当前有效核验的失败必须清掉旧 verified', () => {
  const h = new Harness();
  h.verifyNow();
  const ticket = h.machine.beginVerification();
  h.machine.rejectVerification(ticket, snapshotError('http-status', 500));
  assert.equal(h.machine.state().kind, 'unknown');
  assert.equal(toVerifiedProjects(h.machine.state(), identityOf()), null);
});

/* ------------------------------------------------------------------ *
 * I. 显式失效
 * ------------------------------------------------------------------ */

test('T3E3-I1 invalidate 清除 verified 并使在途票据无权结算', () => {
  const h = new Harness();
  h.verifyNow();
  const ticket = h.machine.beginVerification();
  h.machine.invalidate('workspace-changed');
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });

  const outcome = h.machine.settleVerification(ticket, snap());
  assert.deepEqual(outcome, { status: 'ignored', why: 'stale-ticket' });
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

test('T3E3-I2 失效后即使客户端回到完全相同的 key 与项目列表，旧证据也不复活', () => {
  const h = new Harness();
  h.verifyNow();
  h.machine.invalidate('identity-pending');
  // 归属"回到原样"（key / ids 都没变）
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-pending' });
  assert.equal(toVerifiedProjects(h.machine.state(), identityOf()), null);
  // 只有一次新的有效核验才能恢复
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap());
  assert.equal(h.machine.state().kind, 'verified');
});

test('T3E3-I3 失效理由原样保留（结构化，不做文案映射）', () => {
  for (const reason of ['workspace-changed', 'demo', 'legacy', 'identity-pending', 'stale', 'mutating'] as const) {
    const h = new Harness();
    h.machine.invalidate(reason);
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason });
  }
});

/* ------------------------------------------------------------------ *
 * J. 与 aliveForWrite / 计划层 / 写入层的真实接线
 * ------------------------------------------------------------------ */

function aliveFrom(state: VerifiedState, over: Partial<CurrentWorkspaceIdentity> = {}) {
  const current = identityOf(over);
  return aliveForWrite({
    mode: current.mode,
    workspaceMode: current.workspaceMode,
    workspaceKey: current.workspaceKey,
    projects: current.projectIds.map((projectId) => ({ projectId })),
    verified: toVerifiedProjects(state, current),
    identityPending: current.identityPending,
  });
}

const projectMark = (projectId: string, path: string): UnsavedMark => ({ projectId, path });

test('T3E3-J1 unknown 经适配后不能生成 trusted 成员集合', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ mutating: true }));
  assert.deepEqual(aliveFrom(h.machine.state()), { kind: 'unknown', reason: 'loading' });
});

test('T3E3-J2 合法 verified 经适配后得到 trusted，且 UNAVAILABLE 项目仍在 ids 里', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a', 'UNAVAILABLE'), project('project-b')] }),
  );
  const alive = aliveFrom(h.machine.state(), { projectIds: ['project-a', 'project-b'] });
  assert.equal(alive.kind, 'trusted');
  if (alive.kind !== 'trusted') return;
  assert.deepEqual([...alive.ids].sort(), ['project-a', 'project-b']);
});

test('T3E3-J3 证据失效后适配不再导出 verified（alive 退回 unknown）', () => {
  const h = new Harness();
  h.verifyNow();
  assert.equal(aliveFrom(h.machine.state()).kind, 'trusted');
  h.machine.invalidate('workspace-changed');
  assert.equal(aliveFrom(h.machine.state()).kind, 'unknown');
});

test('T3E3-J4 适配的六个 null 条件逐个成立', () => {
  const h = new Harness();
  h.verifyNow();
  const good = h.machine.state();
  assert.notEqual(toVerifiedProjects(good, identityOf()), null);
  assert.equal(toVerifiedProjects(good, identityOf({ mode: 'demo' })), null);
  assert.equal(toVerifiedProjects(good, identityOf({ workspaceMode: 'legacy' })), null);
  assert.equal(toVerifiedProjects(good, identityOf({ identityPending: true })), null);
  assert.equal(toVerifiedProjects(good, identityOf({ workspaceKey: K2 })), null);
  assert.equal(toVerifiedProjects(good, identityOf({ projectIds: ['project-a', 'project-b'] })), null);
});

test('T3E3-J5 计划层：trusted 下成员标记 eligible，unknown 下进 deferred（不是 drop）', () => {
  const marks = [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md')];

  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  const trusted = aliveFrom(h.machine.state(), { projectIds: ['project-a', 'project-b'] });
  const okSplit = partitionMarks(marks, 'multi', trusted);
  assert.equal(okSplit.eligible.length, 2);
  assert.equal(okSplit.drop.length, 0);
  assert.equal(okSplit.deferred.length, 0);

  const empty = new Harness({ projectIds: ['project-a', 'project-b'] });
  const unknownSplit = partitionMarks(marks, 'multi', aliveFrom(empty.machine.state(), { projectIds: ['project-a', 'project-b'] }));
  assert.equal(unknownSplit.eligible.length, 0);
  assert.equal(unknownSplit.deferred.length, 2);
  assert.equal(unknownSplit.drop.length, 0, '可信度不足绝不能被判成"项目已移除"');
});

test('T3E3-J6 破坏性空集合防护：有效 key + 空列表被拒，计划层不会生成可执行空计划', () => {
  const marks = [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md')];
  const h = new Harness({ projectIds: [] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: K1, projects: [] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'inconsistent-snapshot' });

  const alive = aliveFrom(h.machine.state(), { projectIds: [] });
  assert.equal(alive.kind, 'unknown');
  const plan = planMarkSet({
    dirty: marks,
    historical: [],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'multi',
    alive,
  });
  assert.equal(plan.refused, 'alive-unknown');
  assert.equal(plan.marks.length, 0);
  assert.equal(plan.carry.length, 0);
  assert.ok(!plan.retentionInput.droppedByPolicy.some((item) => item.projectId !== null), '不得按"已移除"丢弃任何项目标记');
});

/* ---- 写入层：不可证成员集合 → 零破坏性副作用（真实 Storage） ---- */

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;

  constructor(seed: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(seed)) this.map.set(key, value);
  }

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

function recordRaw(key: string, marks: UnsavedMark[], carry: UnsavedMark[] = []): string {
  const digest = digestOf(marks, carry, false);
  return JSON.stringify({
    version: 1,
    workspaceKey: key,
    savedAt: NOW,
    marks,
    carry,
    degraded: false,
    commit: { txn: null, digest },
  });
}

function tab(path: string, projectId: string | null, dirty = true): PlanTabLike {
  return {
    mode: 'live',
    projectId,
    path,
    dirty,
    saving: false,
    documentState: 'CLEAN',
  };
}

const port: MarkWriterPort = {
  unsavedHints: () => [],
  unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
  pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
  adoptedCarry: () => [],
  replaceMarkState: () => {
    throw new Error('不可证成员集合时不得收敛内存');
  },
};

test('T3E3-J7 不可证成员集合：真实 writer 拒绝规划，旧记录逐字节不变、零删除', () => {
  const key = unsavedMarkKey(K1);
  assert.ok(key);
  const stored = recordRaw(K1, [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md')]);
  const storage = new MemoryStorage({ [key]: stored });

  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ mutating: true })); // → unknown
  const alive = aliveFrom(h.machine.state(), { projectIds: ['project-a', 'project-b'] });

  const state: MarkWriterState = {
    mode: 'live',
    workspaceKey: K1,
    workspaceMode: 'multi',
    tabs: [tab('a.md', 'project-a')],
  };
  const report = writeMarksIfAllowed(state, port, { storage, alive });

  assert.equal(report.status, 'alive-unknown');
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
  assert.equal(storage.map.get(key), stored, '旧记录必须保持原字节');
});

/* ------------------------------------------------------------------ *
 * K. 引用隔离
 * ------------------------------------------------------------------ */

test('T3E3-K1 导出的 ids 是冻结副本：改不动，也污染不到内部证据', () => {
  const h = new Harness();
  h.verifyNow();
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind !== 'verified') return;
  // 冻结比"改了也没用"更硬：调用方连"改一下试试"都做不到
  assert.throws(() => (state.ids as string[]).push('project-z'), TypeError);
  const again = h.machine.state();
  assert.deepEqual([...(again.kind === 'verified' ? again.ids : [])], ['project-a']);
});

test('T3E3-K2 票据按值捕获归属：宿主原地改数组不会改写已发出的票据', () => {
  const h = new Harness({ projectIds: ['project-a'] });
  const ticket = h.machine.beginVerification();
  // 原地改宿主那份数组（不是替换引用）——票据里的副本必须不受影响
  (h.own.projectIds as string[]).push('project-b');
  assert.deepEqual([...ticket.ownership.projectIds], ['project-a']);

  // 而结算时机器看的是"此刻"的归属：列表真的变了 → 拒绝登记，而不是拿旧集合冒充
  h.machine.settleVerification(ticket, snap());
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-K3 toVerifiedProjects 返回的 ids 是副本，改它不影响下一次导出', () => {
  const h = new Harness();
  h.verifyNow();
  const first = toVerifiedProjects(h.machine.state(), identityOf());
  assert.ok(first);
  (first.ids as string[]).push('project-z');
  const second = toVerifiedProjects(h.machine.state(), identityOf());
  assert.deepEqual([...(second?.ids ?? [])], ['project-a']);
});

/* ------------------------------------------------------------------ *
 * L. 活性恢复
 * ------------------------------------------------------------------ */

test('T3E3-L1 unknown 之后的新一次合法核验可以恢复 verified', () => {
  const h = new Harness();
  const failed = h.machine.beginVerification();
  h.machine.rejectVerification(failed, snapshotError('http-status', 503));
  assert.equal(h.machine.state().kind, 'unknown');

  const ok = h.machine.beginVerification();
  h.machine.settleVerification(ok, snap({ revision: 8 }));
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 8);
});

test('T3E3-L2 恢复后的证据是新证据：旧票据仍然无权写回', () => {
  const h = new Harness();
  const first = h.machine.beginVerification();
  h.machine.rejectVerification(first, snapshotError('http-status', 404));
  const second = h.machine.beginVerification();
  h.machine.settleVerification(second, snap({ revision: 4 }));
  assert.deepEqual(h.machine.settleVerification(first, snap({ revision: 4 })), {
    status: 'ignored',
    why: 'already-settled',
  });
  const state = h.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 4);
});

/* ------------------------------------------------------------------ *
 * M. 理由覆盖（全部 13 种都必须真实可达）
 * ------------------------------------------------------------------ */

test('T3E3-M1 全部 unknown 理由都可达，且没有多余分类', () => {
  const seen = new Set<VerifiedUnknownReason>();

  const record = (fn: (h: Harness) => void): void => {
    const h = new Harness();
    fn(h);
    const reason = reasonOf(h.machine.state());
    assert.ok(reason, '这个场景必须落成 unknown');
    seen.add(reason);
  };

  record((h) => h.machine.beginVerification());
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, { status: 'UNSUPPORTED', reason: 'demo' });
  });
  record((h) => {
    h.set({ workspaceMode: 'legacy', projectIds: [] });
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap({ projects: [] }));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.rejectVerification(t, snapshotError('http-status', 404));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.rejectVerification(t, new Error('offline'));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap({ revision: 'x' }));
  });
  record((h) => {
    h.set({ workspaceKey: null, projectIds: [] });
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap({ workspaceKey: null, projects: [] }));
  });
  record((h) => {
    h.set({ identityPending: true });
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap());
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap({ mutating: true }));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.set({ loadEpoch: 2 });
    h.machine.settleVerification(t, snap());
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.set({ workspaceKey: K2 });
    h.machine.settleVerification(t, snap({ workspaceKey: K2 }));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.set({ projectIds: ['project-a', 'project-b'] });
    h.machine.settleVerification(t, snap({ projects: [project('project-a'), project('project-b')] }));
  });
  record((h) => {
    const t = h.machine.beginVerification();
    h.machine.settleVerification(t, snap({ projects: [] }));
  });

  assert.deepEqual([...seen].sort(), [...ALL_VERIFIED_UNKNOWN_REASONS].sort());
});

/* ------------------------------------------------------------------ *
 * N. 历史项目与 UNAVAILABLE 的标记安全（§12 A / B）
 * ------------------------------------------------------------------ */

test('T3E3-N1 可信集合包含历史项目：它们的标记不得被判成 removed', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  const alive = aliveFrom(h.machine.state(), { projectIds: ['project-a', 'project-b'] });
  const split = partitionMarks(
    [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md'), projectMark('project-z', 'z.md')],
    'multi',
    alive,
  );
  assert.deepEqual(split.eligible.map((m) => m.projectId), ['project-a', 'project-b']);
  // 只有"可信集合里确实没有"的项目才允许 drop
  assert.deepEqual(split.drop.map((m) => m.projectId), ['project-z']);
});

test('T3E3-N2 项目为 UNAVAILABLE 时，它的历史标记仍按存在处理', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a', 'UNAVAILABLE'), project('project-b')] }),
  );
  const alive = aliveFrom(h.machine.state(), { projectIds: ['project-a', 'project-b'] });
  const split = partitionMarks([projectMark('project-a', 'a.md')], 'multi', alive);
  assert.equal(split.eligible.length, 1);
  assert.equal(split.drop.length, 0);
});

/* ------------------------------------------------------------------ *
 * O. 与 WorkspaceMode 的类型对齐（防止未来把 'legacy' 当成员集合）
 * ------------------------------------------------------------------ */

test('T3E3-O1 legacy 工作区在任何状态下都不导出 VerifiedProjects', () => {
  const h = new Harness({ workspaceMode: 'legacy' as WorkspaceMode, projectIds: [] });
  h.machine.invalidate('legacy');
  const current = identityOf({ workspaceMode: 'legacy', projectIds: [] });
  assert.equal(toVerifiedProjects(h.machine.state(), current), null);
  const verifiedLike = { kind: 'verified' as const, workspaceKey: K1, ids: ['project-a'], revision: 1 };
  assert.equal(toVerifiedProjects(verifiedLike, { ...current, workspaceMode: 'legacy' }), null);
});

test('T3E3-O2 VerifiedProjects 的产物只含 workspaceKey 与 ids（不泄漏其它字段）', () => {
  const h = new Harness();
  h.verifyNow();
  const out: VerifiedProjects | null = toVerifiedProjects(h.machine.state(), identityOf());
  assert.ok(out);
  assert.deepEqual(Object.keys(out).sort(), ['ids', 'workspaceKey']);
});
