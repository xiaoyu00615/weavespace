/**
 * DR01 · TASK-3E-3：Verified Projects 可信成员集合状态机（Suite 135）。
 *
 * 三条主线：
 * 1. **状态机本身**（A–I、K、L、M、P–T）：纯同步事件序列，无网络、无计时器、无 React；
 * 2. **与既有运行时的接线**（J）：真实 `aliveForWrite()`、真实 `partitionMarks()` /
 *    `planMarkSet()`、真实 `writeMarksIfAllowed()` + 内存 Storage —— 不复制任何实现；
 * 3. **安全契约**：可信度不足 ≠ 项目已不存在；证据失效不可逆；旧请求不改别人的状态；
 *    票据身份是对象而不是编号（R1 / DR01）。
 *
 * 所有"能不能写"的判定都只经过一个正式出口 `verifiedForWrite()`，没有第二条转换通道。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  ProjectSummary,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../../apps/shell/src/client/client-api.ts';
import { WorkspaceSnapshotError } from '../../apps/shell/src/client/client-api.ts';
import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import { isWorkspaceKey } from '../../apps/shell/src/state/workspace-persistence.ts';
import * as verifiedModule from '../../apps/shell/src/state/verified-projects.ts';
import {
  ALL_VERIFIED_UNKNOWN_REASONS,
  createVerifiedProjectsMachine,
  hasVerifiedEvidence,
  type ClientWorkspaceOwnership,
  type VerificationTicket,
  type VerifiedProjectsHost,
  type VerifiedProjectsMachine,
  type VerifiedState,
  type VerifiedUnknownReason,
} from '../../apps/shell/src/state/verified-projects.ts';
import {
  aliveForWrite,
  type AliveInput,
  type VerifiedProjects,
} from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import {
  MARKS_LAST_KEY,
  digestOf,
  unsavedMarkKey,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  partitionMarks,
  planMarkSet,
  type AliveProjects,
  type PlanTabLike,
} from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import {
  writeMarksIfAllowed,
  type MarkWriterPort,
  type MarkWriterState,
} from '../../apps/shell/src/state/unsaved-mark-writer.ts';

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
 * 可控宿主：测试直接改 `own`，状态机在结算 / 正式出口读"此刻"的归属。
 *
 * `alive()` 刻意模仿 3E-4 的真实接线：读实时归属 → 只走 `verifiedForWrite()`
 * 这一个正式出口 → 交给 `aliveForWrite()`。**没有**第二条转换通道。
 */
class Harness implements VerifiedProjectsHost {
  own: ClientWorkspaceOwnership;
  readonly machine: VerifiedProjectsMachine;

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

  /** 发起核验并立即用一份合法快照结算。 */
  verifyNow(over: Record<string, unknown> = {}): VerifiedState {
    const ticket = this.machine.beginVerification();
    this.machine.settleVerification(ticket, snap(over));
    return this.machine.state();
  }

  /** Provider 视角的写入门禁。 */
  alive(): AliveProjects {
    const input: AliveInput = {
      mode: this.own.mode,
      workspaceMode: this.own.workspaceMode,
      workspaceKey: this.own.workspaceKey,
      projects: this.own.projectIds.map((projectId) => ({ projectId })),
      verified: this.machine.verifiedForWrite(),
      identityPending: this.own.identityPending,
    };
    return aliveForWrite(input);
  }
}

function reasonOf(state: VerifiedState): VerifiedUnknownReason | null {
  return state.kind === 'unknown' ? state.reason : null;
}

/** 写一个字段必须被运行时拒绝（冻结对象）。 */
function mutate(target: object, key: string, value: unknown): void {
  assert.throws(() => {
    (target as Record<string, unknown>)[key] = value;
  }, TypeError, `写 ${key} 必须被拒绝`);
}

/* ------------------------------------------------------------------ *
 * A. 基础状态
 * ------------------------------------------------------------------ */

test('T3E3-A1 初始状态是 absent（未核验），不是 unknown 也不是可信空集', () => {
  const h = new Harness();
  assert.deepEqual(h.machine.state(), { kind: 'absent' });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.alive(), { kind: 'unknown', reason: 'loading' });
});

test('T3E3-A2 beginVerification 立即清掉旧 verified 并转 unknown/loading', () => {
  const h = new Harness();
  h.verifyNow();
  assert.equal(h.machine.state().kind, 'verified');

  const ticket = h.machine.beginVerification();
  assert.equal(ticket.id > 0, true);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'loading' });
  assert.equal(h.machine.verifiedForWrite(), null);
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
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.alive(), { kind: 'unknown', reason: 'unavailable' });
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
  for (const bad of [
    { projectId: 'Project-A', name: 'x', status: 'READY' },
    { projectId: '', name: 'x', status: 'READY' },
    { projectId: 7, name: 'x', status: 'READY' },
  ]) {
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
  assert.equal(h.machine.verifiedForWrite(), null);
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
  assert.equal(h.machine.verifiedForWrite(), null);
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
  assert.equal(h.machine.verifiedForWrite(), null);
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
 *    —— 全部经**正式出口** `verifiedForWrite()`，不存在第二条通道
 * ------------------------------------------------------------------ */

const projectMark = (projectId: string, path: string): UnsavedMark => ({ projectId, path });

test('T3E3-J1 unknown 经正式出口不能生成 trusted 成员集合', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ mutating: true }));
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.alive(), { kind: 'unknown', reason: 'loading' });
});

test('T3E3-J2 合法 verified 经正式出口得到 trusted，且 UNAVAILABLE 项目仍在 ids 里', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a', 'UNAVAILABLE'), project('project-b')] }),
  );
  const alive = h.alive();
  assert.equal(alive.kind, 'trusted');
  if (alive.kind !== 'trusted') return;
  assert.deepEqual([...alive.ids].sort(), ['project-a', 'project-b']);
});

test('T3E3-J3 证据失效后正式出口不再导出 verified（alive 退回 unknown）', () => {
  const h = new Harness();
  h.verifyNow();
  assert.equal(h.alive().kind, 'trusted');
  h.machine.invalidate('workspace-changed');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E3-J4 正式出口的 null 条件逐个成立（每个条件一台独立实例）', () => {
  assert.equal(new Harness().machine.verifiedForWrite(), null, 'absent');

  const base = new Harness();
  base.verifyNow();
  assert.notEqual(base.machine.verifiedForWrite(), null, '有效证据必须能导出');

  const demo = new Harness();
  demo.verifyNow();
  demo.set({ mode: 'demo' });
  assert.equal(demo.machine.verifiedForWrite(), null, 'demo');

  const legacy = new Harness();
  legacy.verifyNow();
  legacy.set({ workspaceMode: 'legacy' });
  assert.equal(legacy.machine.verifiedForWrite(), null, 'legacy');

  const pending = new Harness();
  pending.verifyNow();
  pending.set({ identityPending: true });
  assert.equal(pending.machine.verifiedForWrite(), null, 'identity-pending');

  const key = new Harness();
  key.verifyNow();
  key.set({ workspaceKey: K2 });
  assert.equal(key.machine.verifiedForWrite(), null, 'key 不一致');

  const members = new Harness();
  members.verifyNow();
  members.set({ projectIds: ['project-a', 'project-b'] });
  assert.equal(members.machine.verifiedForWrite(), null, '成员集合不一致');
});

test('T3E3-J5 计划层：trusted 下成员标记 eligible，unknown 下进 deferred（不是 drop）', () => {
  const marks = [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md')];

  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  const okSplit = partitionMarks(marks, 'multi', h.alive());
  assert.equal(okSplit.eligible.length, 2);
  assert.equal(okSplit.drop.length, 0);
  assert.equal(okSplit.deferred.length, 0);

  const empty = new Harness({ projectIds: ['project-a', 'project-b'] });
  const unknownSplit = partitionMarks(marks, 'multi', empty.alive());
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

  const alive = h.alive();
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

/* ---- 写入层：不可证成员集合 → 零破坏性副作用（真实 Storage + 真实指针协议） ---- */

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

function writerState(): MarkWriterState {
  return {
    mode: 'live',
    workspaceKey: K1,
    workspaceMode: 'multi',
    tabs: [tab('a.md', 'project-a')],
  };
}

/** 端口：来源为空；内存收敛在"拒绝计划"时不该被调用。 */
function makePort(onReplace: () => void = () => {
  throw new Error('不可证成员集合时不得收敛内存');
}): MarkWriterPort {
  return {
    unsavedHints: () => [],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => [],
    replaceMarkState: onReplace,
  };
}

test('T3E3-J7 不可证成员集合：真实 writer 拒绝规划，记录与指针逐字节不变、零删除', () => {
  const recordKey = unsavedMarkKey(K1);
  assert.ok(recordKey);

  // ① 先用**真实** writer 建立一份合法现场：记录 + 指针（不手写存储协议）
  const storage = new MemoryStorage();
  const seed = new Harness();
  seed.verifyNow();
  const first = writeMarksIfAllowed(writerState(), makePort(() => {}), { storage, alive: seed.alive() });
  assert.equal(first.status, 'written', `首写应成功，实际 ${first.status}`);
  assert.ok(storage.map.has(recordKey), '必须存在真实记录');
  assert.ok(storage.map.has(MARKS_LAST_KEY), '必须存在真实指针');
  const pointer = JSON.parse(storage.map.get(MARKS_LAST_KEY)!) as { workspaceKey: string; digest: string };
  assert.equal(pointer.workspaceKey, K1);
  assert.ok(typeof pointer.digest === 'string' && pointer.digest.length > 0);

  const before = new Map(storage.map);
  const writesBefore = storage.writes;
  const removesBefore = storage.removes;

  // ② 证据失效（身份进入待同步）→ 正式出口只能给出"不可证"
  seed.set({ identityPending: true });
  assert.deepEqual(seed.alive(), { kind: 'unknown', reason: 'unavailable' });

  // ③ 真实 writer 再来一次
  const second = writeMarksIfAllowed(writerState(), makePort(), { storage, alive: seed.alive() });

  assert.equal(second.status, 'alive-unknown');
  assert.equal(storage.writes, writesBefore, '写入次数必须为 0');
  assert.equal(storage.removes, removesBefore, '删除次数必须为 0');
  assert.deepEqual([...storage.map.keys()].sort(), [...before.keys()].sort(), '不得新增 / 删除任何存储键');
  for (const [key, value] of before) {
    assert.equal(storage.map.get(key), value, `${key} 的字节必须保持不变`);
  }
  assert.equal(storage.map.get(recordKey), before.get(recordKey), '历史记录（含 carry 来源）保持原字节');
  assert.equal(storage.map.get(MARKS_LAST_KEY), before.get(MARKS_LAST_KEY), '已有指针保持原字节');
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
  // 票据对外那份是冻结的（连嵌套数组都冻结）
  assert.throws(() => (ticket.ownership.projectIds as string[]).push('project-b'), TypeError);
  // 原地改宿主那份数组（不是替换引用）
  (h.own.projectIds as string[]).push('project-b');
  assert.deepEqual([...ticket.ownership.projectIds], ['project-a']);

  // 而结算时机器看的是"此刻"的归属：列表真的变了 → 拒绝登记，而不是拿旧集合冒充
  h.machine.settleVerification(ticket, snap());
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-K3 正式出口返回冻结副本：改它不影响下一次导出', () => {
  const h = new Harness();
  h.verifyNow();
  const first = h.machine.verifiedForWrite();
  assert.ok(first);
  assert.throws(() => (first.ids as string[]).push('project-z'), TypeError);
  const second = h.machine.verifiedForWrite();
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
  assert.notEqual(h.machine.verifiedForWrite(), null, '恢复后必须能重新进入写入链');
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
 * N. 历史项目与 UNAVAILABLE 的标记安全
 * ------------------------------------------------------------------ */

test('T3E3-N1 可信集合包含历史项目：它们的标记不得被判成 removed', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(
    ticket,
    snap({ projects: [project('project-a'), project('project-b')] }),
  );
  const split = partitionMarks(
    [projectMark('project-a', 'a.md'), projectMark('project-b', 'b.md'), projectMark('project-z', 'z.md')],
    'multi',
    h.alive(),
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
  const split = partitionMarks([projectMark('project-a', 'a.md')], 'multi', h.alive());
  assert.equal(split.eligible.length, 1);
  assert.equal(split.drop.length, 0);
});

/* ------------------------------------------------------------------ *
 * O. 单一通道 / 类型对齐
 * ------------------------------------------------------------------ */

test('T3E3-O1 legacy 工作区在任何状态下都不导出 VerifiedProjects', () => {
  const h = new Harness({ workspaceMode: 'legacy', projectIds: [] });
  h.machine.invalidate('legacy');
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.alive(), { kind: 'unknown', reason: 'incomplete' });
});

test('T3E3-O2 正式出口的产物只含 workspaceKey 与 ids（不泄漏其它字段）', () => {
  const h = new Harness();
  h.verifyNow();
  const out: VerifiedProjects | null = h.machine.verifiedForWrite();
  assert.ok(out);
  assert.deepEqual(Object.keys(out).sort(), ['ids', 'workspaceKey']);
});

test('T3E3-O3 模块不再导出纯转换函数（没有第二条可信通道）', () => {
  assert.ok(!('toVerifiedProjects' in verifiedModule), '不得保留可绕过生命周期的转换入口');
  assert.ok('createVerifiedProjectsMachine' in verifiedModule);
  assert.ok('hasVerifiedEvidence' in verifiedModule);
});

/* ------------------------------------------------------------------ *
 * P. DR01：票据实例身份隔离
 * ------------------------------------------------------------------ */

test('T3E3-P1 跨实例：A 的票据在 B 上无效，B 保持 loading，B 自己的票据可正常结算', () => {
  const a = new Harness();
  const b = new Harness();
  const ticketA = a.machine.beginVerification();
  const ticketB = b.machine.beginVerification();
  // 两个实例的编号天然相同（各自从 1 开始）
  assert.equal(ticketA.id, ticketB.id);

  const outcome = b.machine.settleVerification(ticketA, snap({ revision: 42 }));
  assert.deepEqual(outcome, { status: 'ignored', why: 'stale-ticket' });
  assert.deepEqual(b.machine.state(), { kind: 'unknown', reason: 'loading' }, 'B 不得被 A 的票据改动');

  const own = b.machine.settleVerification(ticketB, snap({ revision: 5 }));
  assert.equal(own.status, 'applied');
  const state = b.machine.state();
  assert.equal(state.kind, 'verified');
  if (state.kind === 'verified') assert.equal(state.revision, 5);

  // A 自己的票据仍然有效（B 的调用没有消耗它）
  assert.equal(a.machine.settleVerification(ticketA, snap({ revision: 42 })).status, 'applied');
});

test('T3E3-P2 跨实例迟到失败：A 的失败票据不得改动 B 的状态', () => {
  const a = new Harness();
  const b = new Harness();
  const ticketA = a.machine.beginVerification();
  b.verifyNow({ revision: 3 });

  const outcome = b.machine.rejectVerification(ticketA, snapshotError('http-status', 500));
  assert.deepEqual(outcome, { status: 'ignored', why: 'stale-ticket' });
  const state = b.machine.state();
  assert.equal(state.kind, 'verified', 'B 自己的成功证据不得被 A 的失败覆盖');
  assert.notEqual(b.machine.verifiedForWrite(), null);
});

test('T3E3-P3 复制票据字段得到的新对象无效（身份是对象，不是字段）', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  const copy = { id: ticket.id, ownership: ticket.ownership } as VerificationTicket;
  const outcome = h.machine.settleVerification(copy, snap());
  assert.deepEqual(outcome, { status: 'ignored', why: 'stale-ticket' });
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'loading' });
  // 真票据仍可结算
  assert.equal(h.machine.settleVerification(ticket, snap()).status, 'applied');
});

test('T3E3-P4 伪造编号无效；篡改票据字段被运行时拒绝', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  // 冻结：连"改一下编号再试"都做不到
  mutate(ticket, 'id', 99);
  mutate(ticket, 'ownership', ownership());
  assert.equal(ticket.id, 1);

  // 伪造一个编号"看起来是当前票据"的对象，仍然无效
  const forged = { id: 1, ownership: ownership() } as VerificationTicket;
  assert.deepEqual(h.machine.settleVerification(forged, snap()), {
    status: 'ignored',
    why: 'stale-ticket',
  });
  assert.equal(h.machine.state().kind, 'unknown');
});

/* ------------------------------------------------------------------ *
 * Q. DR02：票据归属不可变
 * ------------------------------------------------------------------ */

test('T3E3-Q1 篡改票据归属的每个字段都被拒绝，且不影响结算使用的历史归属', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  mutate(ticket.ownership, 'workspaceKey', K2);
  mutate(ticket.ownership, 'identityRevision', 99);
  mutate(ticket.ownership, 'loadEpoch', 99);
  mutate(ticket.ownership, 'projectIds', ['project-z']);
  mutate(ticket.ownership, 'identityPending', true);
  mutate(ticket.ownership, 'mode', 'demo');
  assert.throws(() => (ticket.ownership.projectIds as string[]).push('project-z'), TypeError);

  // 机器仍按发起时的归属判定：K2 的快照属于别的工作区
  h.set({ workspaceKey: K2 });
  h.machine.settleVerification(ticket, snap({ workspaceKey: K2 }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

test('T3E3-Q2 用"改过归属的外部副本"不能把过期请求重新变成有效请求', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  // 归属真的变了（K1 → K2）
  h.set({ workspaceKey: K2 });

  // 伪造一个"归属看起来是 K2"的票据副本 —— 它没有私有记录，直接无效
  const forged = {
    id: ticket.id,
    ownership: { ...ownership({ workspaceKey: K2 }) },
  } as VerificationTicket;
  assert.deepEqual(h.machine.settleVerification(forged, snap({ workspaceKey: K2 })), {
    status: 'ignored',
    why: 'stale-ticket',
  });
  assert.equal(h.machine.state().kind, 'unknown');

  // 真票据结算时按 K1 判定 → 漂移，不登记
  h.machine.settleVerification(ticket, snap({ workspaceKey: K2 }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });
});

test('T3E3-Q3 票据归属是独立副本：替换宿主对象不影响已发出的票据', () => {
  const h = new Harness();
  const ticket = h.machine.beginVerification();
  h.own = ownership({ workspaceKey: K2, loadEpoch: 7 });
  assert.equal(ticket.ownership.workspaceKey, K1);
  assert.equal(ticket.ownership.loadEpoch, 1);
});

/* ------------------------------------------------------------------ *
 * R. DR03：已登记证据的完整生命周期（正式出口）
 * ------------------------------------------------------------------ */

test('T3E3-R1 verified 后 loadEpoch 变化 → 出口返回 null 并当场作废；回到旧代次也不复活', () => {
  const h = new Harness();
  h.verifyNow();
  assert.notEqual(h.machine.verifiedForWrite(), null);

  h.set({ loadEpoch: 2 });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'stale' }, '必须同步作废，而不是只回 null');

  h.set({ loadEpoch: 1 });
  assert.equal(h.machine.verifiedForWrite(), null, '不可复活');
  assert.equal(h.machine.state().kind, 'unknown');
});

test('T3E3-R2 verified 后 identityRevision 变化 → null 并作废；回到旧修订号不复活', () => {
  const h = new Harness();
  h.verifyNow();
  h.set({ identityRevision: 1 });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'stale' });

  h.set({ identityRevision: 0 });
  assert.equal(h.machine.verifiedForWrite(), null);
});

test('T3E3-R3 观察到 K1 → K2 → K1：回到 K1 仍是 unknown', () => {
  const h = new Harness();
  h.verifyNow();
  h.set({ workspaceKey: K2 });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'workspace-changed' });

  h.set({ workspaceKey: K1 });
  assert.equal(h.machine.verifiedForWrite(), null, 'ABA 不得让旧证据复活');
  assert.equal(h.alive().kind, 'unknown');
});

test('T3E3-R4 观察到成员集合变化后恢复原集合：仍是 unknown', () => {
  const h = new Harness();
  h.verifyNow();
  h.set({ projectIds: ['project-a', 'project-b'] });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });

  h.set({ projectIds: ['project-a'] });
  assert.equal(h.machine.verifiedForWrite(), null);
});

test('T3E3-R5 identityPending true→false：证据已作废，必须重新核验才能写', () => {
  const h = new Harness();
  h.verifyNow();
  h.set({ identityPending: true });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-pending' });

  h.set({ identityPending: false });
  assert.equal(h.machine.verifiedForWrite(), null, 'pending 解除不等于证据恢复');

  h.verifyNow();
  assert.notEqual(h.machine.verifiedForWrite(), null, '重新核验后可以恢复写入资格');
});

test('T3E3-R6 Demo / Legacy 切换后恢复 Live / Multi：仍是 unknown', () => {
  const demo = new Harness();
  demo.verifyNow();
  demo.set({ mode: 'demo' });
  assert.equal(demo.machine.verifiedForWrite(), null);
  assert.deepEqual(demo.machine.state(), { kind: 'unknown', reason: 'demo' });
  demo.set({ mode: 'live' });
  assert.equal(demo.machine.verifiedForWrite(), null);

  const legacy = new Harness();
  legacy.verifyNow();
  legacy.set({ workspaceMode: 'legacy' });
  assert.equal(legacy.machine.verifiedForWrite(), null);
  assert.deepEqual(legacy.machine.state(), { kind: 'unknown', reason: 'legacy' });
  legacy.set({ workspaceMode: 'multi' });
  assert.equal(legacy.machine.verifiedForWrite(), null);
});

test('T3E3-R7 新核验成功后恢复正常写入资格，且旧状态副本进不了写入链', () => {
  const h = new Harness();
  h.verifyNow();
  const staleCopy = h.machine.state(); // 调用方私藏的"可信状态"副本
  assert.equal(hasVerifiedEvidence(staleCopy), true);

  h.set({ loadEpoch: 2 });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.equal(h.machine.state().kind, 'unknown');

  // 副本本身还在，但没有任何入口接受它 —— 写入资格只能来自正式出口
  assert.equal(hasVerifiedEvidence(staleCopy), true);
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.equal(h.alive().kind, 'unknown');

  h.verifyNow();
  assert.notEqual(h.machine.verifiedForWrite(), null);
  assert.equal(h.alive().kind, 'trusted');
});

/* ------------------------------------------------------------------ *
 * S. DR04：严格集合比较（经真实状态机路径）
 * ------------------------------------------------------------------ */

test('T3E3-S1 顺序无关：[A,B] vs [B,A] 成立', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-b'), project('project-a')] }));
  assert.equal(h.machine.state().kind, 'verified');
  assert.notEqual(h.machine.verifiedForWrite(), null);
});

test('T3E3-S2 客户端重复成员：[A,A] vs [A,B] 不成立', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-a'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-b')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-S3 快照重复成员：[A,B] vs [A,A] 不成立（重复不是"多一个"）', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-a')] }));
  assert.equal(h.machine.state().kind, 'unknown');
});

test('T3E3-S4 双侧都重复：[A,A] vs [A,A] 不成立（不做去重修补）', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-a'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-a')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-S5 集合不等：[A,B] vs [A,C] 不成立', () => {
  const h = new Harness({ projectIds: ['project-a', 'project-b'] });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ projects: [project('project-a'), project('project-c')] }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

test('T3E3-S6 正式出口也拒绝重复成员（不是只在结算时查）', () => {
  const h = new Harness();
  h.verifyNow();
  h.set({ projectIds: ['project-a', 'project-a'] });
  assert.equal(h.machine.verifiedForWrite(), null);
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'membership-mismatch' });
});

/* ------------------------------------------------------------------ *
 * T. DR05：关键输入守卫
 * ------------------------------------------------------------------ */

test('T3E3-T1 宽松旧式 key（16 位，isWorkspaceKey 通过）不得登记为新证据', () => {
  const legacyKey = 'abcdef0123456789';
  // 前提：V1 的宽松判据仍然接受它（历史记录兼容范围没有变化）
  assert.equal(isWorkspaceKey(legacyKey), true);

  const h = new Harness({ workspaceKey: legacyKey });
  const ticket = h.machine.beginVerification();
  h.machine.settleVerification(ticket, snap({ workspaceKey: legacyKey }));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' });
});

test('T3E3-T2 非十六进制 / 大写 / 非字符串摘要都不得登记', () => {
  const cases: Array<{ label: string; key: unknown }> = [
    { label: '非十六进制 64 位', key: 'z'.repeat(64) },
    { label: '大写十六进制', key: K1.toUpperCase() },
    { label: '非字符串', key: 1234567890123456 },
  ];
  for (const item of cases) {
    const h = new Harness({ workspaceKey: item.key as never });
    const ticket = h.machine.beginVerification();
    h.machine.settleVerification(ticket, snap({ workspaceKey: item.key }));
    assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'invalid-shape' }, item.label);
  }
});

test('T3E3-T3 发起时 identityPending=true，途中解除也不得成为证据', () => {
  const h = new Harness({ identityPending: true });
  const ticket = h.machine.beginVerification();
  // 途中 pending 解除，key / 代次 / 修订号都没变
  h.set({ identityPending: false });
  h.machine.settleVerification(ticket, snap());
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'identity-pending' });

  // 解除之后重新核验可以成功
  const next = h.machine.beginVerification();
  h.machine.settleVerification(next, snap());
  assert.equal(h.machine.state().kind, 'verified');
});

test('T3E3-T4 发起时 pending 且请求失败：仍是 unknown（不被当成"降级成功"）', () => {
  const h = new Harness({ identityPending: true });
  const ticket = h.machine.beginVerification();
  h.set({ identityPending: false });
  h.machine.rejectVerification(ticket, snapshotError('http-status', 500));
  assert.deepEqual(h.machine.state(), { kind: 'unknown', reason: 'request-failed' });
  assert.equal(h.machine.verifiedForWrite(), null);
});
