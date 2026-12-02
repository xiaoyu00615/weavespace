/**
 * DR01 / TASK-3B：未保存标记写入编排（纯 TS，零运行时接入）。
 *
 * 真实使用 TASK-1 的存储写入接口与 TASK-2 的规划函数；测试只注入
 * StorageLike 与纯数据端口，不复制任何写入/规划实现。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import type { WorkspaceMode } from '../../apps/shell/src/client/client-api.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_CORRUPT_KEY,
  MARKS_MOVING_KEY,
  digestOf,
  readUnsavedMarks,
  unsavedMarkKey,
  type MarksPayload,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import type {
  AliveProjects,
  KeyedBatch,
  PlanHintLike,
  PlanTabLike,
} from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import {
  writeMarksIfAllowed,
  type MarkStateSnapshot,
  type MarkWriterPort,
  type MarkWriterState,
} from '../../apps/shell/src/state/unsaved-mark-writer.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';
const D = digestOf([], [], false);

const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });
const trusted = (...ids: string[]): AliveProjects => ({ kind: 'trusted', ids: new Set(ids) });
const unknownAlive: AliveProjects = { kind: 'unknown', reason: 'loading' };

class WriteStorage implements StorageLike {
  readonly map = new Map<string, string>();
  reads = 0;
  writes = 0;
  removes = 0;
  readonly throwGet = new Set<string>();
  readonly throwSet = new Set<string>();
  readonly throwSetQuota = new Set<string>();
  readonly silentSet = new Set<string>();
  readonly silentRemove = new Set<string>();

  constructor(seed: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(seed)) this.map.set(key, value);
  }

  getItem(key: string): string | null {
    this.reads += 1;
    if (this.throwGet.has(key)) throw new Error(`get ${key}`);
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    if (this.throwSetQuota.has(key)) {
      const err = new Error(`quota ${key}`);
      err.name = 'QuotaExceededError';
      throw err;
    }
    if (this.throwSet.has(key)) throw new Error(`set ${key}`);
    if (this.silentSet.has(key)) return;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removes += 1;
    if (this.silentRemove.has(key)) return;
    this.map.delete(key);
  }
}

function tab(
  path: string,
  over: {
    projectId?: string | null; dirty?: boolean; mode?: 'live' | 'demo';
    saving?: boolean; documentState?: string; hadUnsavedChanges?: boolean;
  } = {},
): PlanTabLike {
  return {
    mode: over.mode ?? 'live',
    projectId: over.projectId ?? null,
    path,
    dirty: over.dirty ?? false,
    saving: over.saving ?? false,
    documentState: over.documentState ?? 'CLEAN',
    hadUnsavedChanges: over.hadUnsavedChanges,
  };
}

function many(count: number, prefix: string): UnsavedMark[] {
  return Array.from({ length: count }, (_, index) => m(null, `${prefix}-${String(index).padStart(3, '0')}.md`));
}

function tabsOf(marks: readonly UnsavedMark[], dirty = true): PlanTabLike[] {
  return marks.map((mark) => tab(mark.path, { projectId: mark.projectId, dirty }));
}

function stateOf(
  tabs: readonly PlanTabLike[],
  over: { mode?: 'live' | 'demo'; workspaceKey?: string | null; workspaceMode?: WorkspaceMode } = {},
): MarkWriterState {
  return {
    mode: over.mode ?? 'live',
    workspaceKey: over.workspaceKey === undefined ? K : over.workspaceKey,
    workspaceMode: over.workspaceMode ?? 'legacy',
    tabs,
  };
}

function recordRaw(
  key: string,
  marks: UnsavedMark[],
  carry: UnsavedMark[] = [],
): string {
  const digest = digestOf(marks, carry, false);
  return JSON.stringify({
    version: 1, workspaceKey: key, savedAt: NOW, marks, carry, degraded: false,
    commit: { txn: null, digest },
  });
}

function movingJson(from: string, to: string): string {
  return JSON.stringify({
    version: 1, savedAt: NOW,
    entries: [{
      txn: 'tx1', kind: 'move', from, to, ts: NOW, digest: D,
      attempts: 0, phase: 'planned', degraded: false,
    }],
  });
}

interface PortOptions {
  hintBatches?: readonly KeyedBatch<PlanHintLike>[];
  unclaimed?: KeyedBatch;
  pending?: KeyedBatch;
  carry?: readonly UnsavedMark[];
  /** 让指定端口方法抛异常（TASK-3B-R1 端口异常安全）。 */
  throwOn?: 'hints' | 'unclaimed' | 'pending' | 'adopted-carry';
  /** 让原子收敛抛异常（TASK-3B-R1 收敛失败）。 */
  failReplace?: boolean;
}

interface PortLog {
  /** 每次 `replaceMarkState` 的完整快照（一次调用 = 一份快照）。 */
  states: MarkStateSnapshot[];
  /** 便捷视图，供既有用例断言。 */
  hints: (readonly UnsavedMark[])[];
  carry: (readonly UnsavedMark[])[];
  calls: number;
}

function makePort(opt: PortOptions = {}): MarkWriterPort & { log: PortLog } {
  const log: PortLog = { states: [], hints: [], carry: [], calls: 0 };
  const boom = (stage: NonNullable<PortOptions['throwOn']>): void => {
    if (opt.throwOn === stage) throw new Error(`port ${stage} exploded`);
  };
  return {
    log,
    unsavedHints: () => { boom('hints'); return opt.hintBatches ?? []; },
    unclaimedBatch: () => { boom('unclaimed'); return opt.unclaimed ?? { workspaceKey: null, tabs: [] }; },
    pendingBatch: () => { boom('pending'); return opt.pending ?? { workspaceKey: null, tabs: [] }; },
    adoptedCarry: () => { boom('adopted-carry'); return opt.carry ?? []; },
    replaceMarkState: (next) => {
      log.calls += 1;
      if (opt.failReplace) throw new Error('memory sync exploded');
      const snapshot: MarkStateSnapshot = {
        hints: [...next.hints],
        adoptedCarry: [...next.adoptedCarry],
      };
      log.states.push(snapshot);
      log.hints.push(snapshot.hints);
      log.carry.push(snapshot.adoptedCarry);
    },
  };
}

const reasonOf = (report: { reason: string | null }): string => report.reason ?? '';

// ---------------------------------------------------------------------------
// A. 前置守卫：Demo / 无效 key / 读不出来 / 不可写
// ---------------------------------------------------------------------------

test('T3B-A1 Demo 模式零写入（不得清理 Live 标记）', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'live.md')]) });
  const before = s.map.get(unsavedMarkKey(K)!);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('demo.md', { mode: 'demo', dirty: true })], { mode: 'demo' }),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'skipped-demo');
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
  assert.deepEqual(port.log.hints, []);
  assert.deepEqual(port.log.carry, []);
});

test('T3B-A2 无效 workspaceKey 零写入（不生成存储键、不用临时 key）', () => {
  for (const key of [null, '', 'short', 'bad key with spaces', 'x'.repeat(200)]) {
    const s = new WriteStorage();
    const port = makePort();
    const report = writeMarksIfAllowed(
      stateOf([tab('dirty.md', { dirty: true })], { workspaceKey: key }),
      port,
      { storage: s, alive: trusted() },
    );
    assert.equal(report.status, 'skipped-invalid-key', `key=${String(key)}`);
    assert.equal(s.writes, 0, `key=${String(key)}`);
    assert.equal(port.log.hints.length, 0);
  }
});

test('T3B-A3 旧记录读不出来：unavailable 零写入', () => {
  const s = new WriteStorage();
  s.throwGet.add(unsavedMarkKey(K)!);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'unavailable');
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  assert.deepEqual(port.log.hints, []);
});

test('T3B-A4 旧记录不可写 invalid：unreadable 零写入', () => {
  const bad = JSON.stringify({ version: 2, workspaceKey: K, savedAt: NOW });
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: bad });
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'unreadable');
  assert.equal(report.reason, null, '这是"读旧记录"阶段的结论，不是写入层原因');
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), bad, '不可写记录必须逐字节不变');
  assert.equal(port.log.hints.length, 0);
});

test('T3B-A5 storage 为 null（隐私模式）零写入', () => {
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: null, alive: trusted() },
  );
  assert.equal(report.status, 'unavailable');
  assert.equal(port.log.hints.length, 0);
});

// ---------------------------------------------------------------------------
// B. 来源身份（KeyedBatch）
// ---------------------------------------------------------------------------

test('T3B-B1 hints 来源 key 不匹配：一条不认领', () => {
  const s = new WriteStorage();
  const port = makePort({
    hintBatches: [{ workspaceKey: K2, tabs: [m(null, 'other.md')] as PlanHintLike[] }],
  });
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written');
  const read = readUnsavedMarks(s, K);
  assert.equal(read.kind, 'present');
  assert.deepEqual(read.marks, [m(null, 'dirty.md')], '别的 key 的 hints 不得进入本记录');
});

test('T3B-B2 null 来源不认领（不把未绑定身份当当前工作区）', () => {
  const s = new WriteStorage();
  const port = makePort({
    hintBatches: [{ workspaceKey: null, tabs: [m(null, 'orphan.md') as PlanHintLike] }],
    unclaimed: { workspaceKey: null, tabs: [tab('unclaimed.md', { hadUnsavedChanges: true })] },
  });
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written');
  const read = readUnsavedMarks(s, K);
  assert.deepEqual(read.marks, [m(null, 'dirty.md')]);
});

test('T3B-B3 pending 有独立身份：绑本 key 才认领', () => {
  const bound = new WriteStorage();
  const pending = {
    workspaceKey: K,
    tabs: [tab('pending.md', { hadUnsavedChanges: true, dirty: false })],
  };
  const boundReport = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    makePort({ pending }),
    { storage: bound, alive: trusted() },
  );
  assert.equal(boundReport.status, 'written');
  assert.deepEqual(readUnsavedMarks(bound, K).marks, [m(null, 'dirty.md'), m(null, 'pending.md')]);

  const unbound = new WriteStorage();
  const unboundReport = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    makePort({ pending: { workspaceKey: null, tabs: pending.tabs } }),
    { storage: unbound, alive: trusted() },
  );
  assert.equal(unboundReport.status, 'written');
  assert.deepEqual(readUnsavedMarks(unbound, K).marks, [m(null, 'dirty.md')]);
});

test('T3B-B4 pending 未确认内容之外（hadUnsavedChanges 缺失）不认领', () => {
  const s = new WriteStorage();
  const report = writeMarksIfAllowed(
    stateOf([]),
    makePort({ pending: { workspaceKey: K, tabs: [tab('pending.md', { dirty: true })] } }),
    { storage: s, alive: trusted() },
  );
  // 只有 pending 一项且不满足 hadUnsavedChanges → 集合为空 → 合法空计划（删除记录）
  assert.equal(report.status, 'written');
  assert.equal(readUnsavedMarks(s, K).kind, 'absent');
});

// ---------------------------------------------------------------------------
// C. 规划：alive 可信度 / dirty 优先 / storedCarry / adoptedCarry
// ---------------------------------------------------------------------------

test('T3B-C1 alive unknown 拒绝危险计划（零写入、hints 不变）', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p1', 'old.md')]) });
  const before = s.map.get(unsavedMarkKey(K)!);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('a.md', { projectId: 'p1', dirty: true })], { workspaceMode: 'multi' }),
    port,
    { storage: s, alive: unknownAlive },
  );
  assert.equal(report.status, 'alive-unknown');
  assert.equal(report.reason, 'alive-unknown');
  assert.equal(report.record, null, '拒绝计划不得变成可写载荷');
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
  assert.equal(port.log.hints.length, 0);
  assert.equal(port.log.carry.length, 0);
  assert.equal(report.counts.notRetained, 1);
});

test('T3B-C2 trusted 空集合 ≠ unknown：可信空集合可按策略丢弃，unknown 必须拒绝', () => {
  // Multi 下项目条目才需要成员集合；Legacy 一律走 mismatch（进 carry），不会丢弃
  const trustedEmpty = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [], [m('p1', 'old.md')]) });
  const trustedReport = writeMarksIfAllowed(
    stateOf([], { workspaceMode: 'multi' }),
    makePort(),
    { storage: trustedEmpty, alive: trusted() },
  );
  assert.equal(trustedReport.status, 'written');
  assert.equal(trustedReport.plan?.retention.droppedByPolicy, 1);
  assert.equal(readUnsavedMarks(trustedEmpty, K).kind, 'absent', '可信空集合 → 按策略丢弃后为空');

  const unknownStorage = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [], [m('p1', 'old.md')]) });
  const unknownBefore = unknownStorage.map.get(unsavedMarkKey(K)!);
  const unknownReport = writeMarksIfAllowed(
    stateOf([], { workspaceMode: 'multi' }),
    makePort(),
    { storage: unknownStorage, alive: unknownAlive },
  );
  assert.equal(unknownReport.status, 'alive-unknown');
  assert.equal(unknownStorage.writes, 0);
  assert.equal(unknownStorage.map.get(unsavedMarkKey(K)!), unknownBefore);
});

test('T3B-C3 dirty 优先级不被破坏：24 dirty + 120 historical → 前 24 条全是 dirty', () => {
  const dirty = many(24, 'd');
  const historical = many(120, 'h');
  const s = new WriteStorage();
  const port = makePort({
    hintBatches: [{ workspaceKey: K, tabs: historical.map((mark) => mark as PlanHintLike) }],
  });
  const report = writeMarksIfAllowed(stateOf(tabsOf(dirty)), port, { storage: s, alive: trusted() });
  assert.equal(report.status, 'written');
  const read = readUnsavedMarks(s, K);
  assert.equal(read.marks.length, 120);
  assert.equal(read.carry.length, 24);
  for (let index = 0; index < 24; index += 1) {
    assert.equal(read.marks[index].path, dirty[index].path, `第 ${index} 条必须是脏标签`);
  }
});

test('T3B-C4 storedCarry 参与规划：模式不匹配的 carry 被保留', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [], [m('p1', 'old.md')]) });
  const report = writeMarksIfAllowed(
    stateOf([]),
    makePort(),
    { storage: s, alive: trusted('p1') },
  );
  assert.equal(report.status, 'written');
  const read = readUnsavedMarks(s, K);
  assert.deepEqual(read.marks, []);
  assert.deepEqual(read.carry, [m('p1', 'old.md')], 'legacy 下项目条目进 carry，不得被丢弃');
  assert.equal(read.kind, 'present', 'marks 空 + carry 非空 → 记录必须保留');
});

test('T3B-C5 adoptedCarry 与落盘结果一致', () => {
  const s = new WriteStorage();
  const port = makePort({ carry: [m(null, 'adopted.md')] });
  const report = writeMarksIfAllowed(stateOf([]), port, { storage: s, alive: trusted() });
  assert.equal(report.status, 'written');
  const read = readUnsavedMarks(s, K);
  assert.deepEqual(read.marks, [m(null, 'adopted.md')], '认领来的 carry 回流进 marks');
  assert.equal(port.log.hints.length, 1);
  assert.deepEqual(port.log.hints[0], read.marks);
  assert.equal(port.log.carry.length, 1);
  assert.deepEqual(port.log.carry[0], read.carry, '内存 carry 必须等于落盘 carry');
});

// ---------------------------------------------------------------------------
// D. 写入拒绝：容量 / 载荷拒绝 / 迁移冲突 / 隔离
// ---------------------------------------------------------------------------

test('T3B-D1 capacity：容量不足不覆盖旧记录、零写入', () => {
  const oldMarks = [m(null, 'old.md')];
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, oldMarks) });
  const before = s.map.get(unsavedMarkKey(K)!);
  const report = writeMarksIfAllowed(
    stateOf(tabsOf(many(200, 'd'))),
    makePort({ hintBatches: [{ workspaceKey: K, tabs: many(120, 'h').map((mark) => mark as PlanHintLike) }] }),
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'capacity');
  assert.equal(reasonOf(report), 'capacity');
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
});

test('T3B-D2 拒绝计划零写入：不删旧记录、不更新 hints / carry', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p1', 'old.md')]) });
  const before = s.map.get(unsavedMarkKey(K)!);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('a.md', { projectId: 'p1', dirty: true })], { workspaceMode: 'multi' }),
    port,
    { storage: s, alive: { kind: 'unknown', reason: 'unavailable' } },
  );
  assert.equal(report.status, 'alive-unknown');
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
  assert.deepEqual(port.log.hints, []);
  assert.deepEqual(port.log.carry, []);
});

test('T3B-D3 transaction-conflict：迁移未收尾零写入', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'old.md')]),
    [MARKS_MOVING_KEY]: movingJson(K, K2),
  });
  const before = s.map.get(unsavedMarkKey(K)!);
  const movingBefore = s.map.get(MARKS_MOVING_KEY);
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    makePort(),
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'transaction-conflict');
  assert.equal(reasonOf(report), 'transaction-conflict');
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
  assert.equal(s.map.get(MARKS_MOVING_KEY), movingBefore);
});

test('T3B-D4 moving quarantine：日志隔离期零写入，记录/指针/日志全不变', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'old.md')]),
    [MARKS_LAST_KEY]: JSON.stringify({
      version: 1, workspaceKey: K, savedAt: NOW,
      digest: digestOf([m(null, 'old.md')], [], false), mode: 'legacy', projects: [],
    }),
    [MARKS_MOVING_CORRUPT_KEY]: '{"broken":',
  });
  const snapshot = new Map(s.map);
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    makePort(),
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'guarded');
  assert.equal(reasonOf(report), 'guarded');
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  for (const [key, value] of snapshot) {
    assert.equal(s.map.get(key), value, `${key} 必须逐字节不变`);
  }
  assert.equal(report.replaced, false);
});

test('T3B-D5 记录写入 QuotaExceededError → quota（旧记录不被错误覆盖）', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'old.md')]) });
  const before = s.map.get(unsavedMarkKey(K)!);
  s.throwSetQuota.add(unsavedMarkKey(K)!);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'quota');
  assert.equal(reasonOf(report), 'quota');
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
  assert.equal(port.log.hints.length, 0);
});

// ---------------------------------------------------------------------------
// E. 收敛：只有记录成功才替换内存
// ---------------------------------------------------------------------------

test('T3B-E1 记录写入失败（普通异常）→ unavailable 且 hints / carry 保持原样', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'old.md')]) });
  const before = s.map.get(unsavedMarkKey(K)!);
  s.throwSet.add(unsavedMarkKey(K)!);
  const port = makePort({ carry: [m(null, 'adopted.md')] });
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'unavailable');
  assert.equal(report.record?.ok, false);
  assert.equal(report.replaced, false);
  assert.deepEqual(port.log.hints, []);
  assert.deepEqual(port.log.carry, []);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
});

test('T3B-E2 记录成功后 hints 才替换，且等于落盘 marks', () => {
  const s = new WriteStorage();
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('a.md', { dirty: true }), tab('b.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written');
  assert.equal(report.record?.ok, true);
  assert.equal(report.replaced, true);
  assert.equal(port.log.hints.length, 1);
  assert.deepEqual(port.log.hints[0], readUnsavedMarks(s, K).marks);
  assert.deepEqual(port.log.hints[0], report.plan?.marks);
});

test('T3B-E3 指针修复失败但记录成功：仍以记录为真相收敛', () => {
  const s = new WriteStorage();
  s.silentSet.add(MARKS_LAST_KEY);
  const port = makePort();
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written-pointer-failed');
  assert.equal(report.record?.ok, true, '指针失败不得伪装成记录失败');
  assert.equal(report.pointer, 'failed');
  assert.equal(report.replaced, true);
  assert.deepEqual(port.log.hints[0], readUnsavedMarks(s, K).marks);
});

test('T3B-E4 空集合合法删除：记录消失、指针清理，hints 收敛为空', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m(null, 'old.md')]),
    [MARKS_LAST_KEY]: JSON.stringify({
      version: 1, workspaceKey: K, savedAt: NOW,
      digest: digestOf([m(null, 'old.md')], [], false), mode: 'legacy', projects: [],
    }),
  });
  const port = makePort();
  const report = writeMarksIfAllowed(stateOf([]), port, { storage: s, alive: trusted() });
  assert.equal(report.status, 'written');
  assert.equal(report.record?.removed, true);
  assert.equal(readUnsavedMarks(s, K).kind, 'absent');
  assert.deepEqual(port.log.hints[0], []);
  assert.deepEqual(port.log.carry[0], []);
});

test('T3B-E5 报告区分 pointer-repair-failed：指针状态与计数可观测', () => {
  const s = new WriteStorage();
  s.silentSet.add(MARKS_LAST_KEY);
  const first = writeMarksIfAllowed(
    stateOf([tab('a.md', { dirty: true })]),
    makePort(),
    { storage: s, alive: trusted() },
  );
  assert.equal(first.status, 'written-pointer-failed');
  assert.equal(first.pointerWrites, 1);

  const second = writeMarksIfAllowed(
    stateOf([tab('a.md', { dirty: true })]),
    makePort(),
    { storage: s, alive: trusted() },
  );
  assert.equal(second.status, 'written-pointer-failed', '指针仍然待修复时要继续报告，而不是当作成功静默');
});

// ---------------------------------------------------------------------------
// G. 端口异常安全（TASK-3B-R1）：异常 ≠ 空集合
// ---------------------------------------------------------------------------

function seedOld(s: WriteStorage): void {
  s.map.set(unsavedMarkKey(K)!, recordRaw(K, [m(null, 'old.md')]));
}

for (const stage of ['hints', 'unclaimed', 'pending', 'adopted-carry'] as const) {
  test(`T3B-G-${stage} ${stage} 端口抛异常 → port-failed，零写入零收敛`, () => {
    const s = new WriteStorage();
    seedOld(s);
    const before = s.map.get(unsavedMarkKey(K)!);
    const port = makePort({ throwOn: stage });
    const report = writeMarksIfAllowed(
      stateOf([tab('dirty.md', { dirty: true })]),
      port,
      { storage: s, alive: trusted() },
    );
    assert.equal(report.status, 'port-failed');
    assert.equal(report.stage, stage, '失败阶段必须可观测');
    assert.equal(report.record, null);
    assert.equal(report.replaced, false);
    assert.equal(s.writes, 0);
    assert.equal(s.removes, 0);
    assert.equal(s.map.get(unsavedMarkKey(K)!), before, '异常不得被当成空集合去删旧记录');
    assert.equal(port.log.calls, 0, '零内存更新');
  });
}

test('T3B-G5 端口异常不向外抛出（调用方 V1 保存路径不受影响）', () => {
  const s = new WriteStorage();
  const port = makePort({ throwOn: 'hints' });
  assert.doesNotThrow(() => {
    writeMarksIfAllowed(stateOf([tab('dirty.md', { dirty: true })]), port, { storage: s, alive: trusted() });
  });
});

// ---------------------------------------------------------------------------
// H. 原子内存收敛（TASK-3B-R1）
// ---------------------------------------------------------------------------

test('T3B-H1 一次 replaceMarkState 提交两份状态，内容等于落盘记录', () => {
  const s = new WriteStorage();
  const port = makePort({ carry: [m('p1', 'adopted.md')] });
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted('p1') },
  );
  assert.equal(report.status, 'written');
  assert.equal(port.log.calls, 1, '两次分步替换会破坏原子性');
  assert.equal(port.log.states.length, 1);
  const read = readUnsavedMarks(s, K);
  assert.deepEqual(port.log.states[0], { hints: read.marks, adoptedCarry: read.carry });
  assert.deepEqual(port.log.states[0].hints, report.plan?.marks);
  assert.deepEqual(port.log.states[0].adoptedCarry, report.plan?.carry);
});

test('T3B-H2 收敛失败 → written-sync-failed：磁盘不回滚、不抛异常', () => {
  const s = new WriteStorage();
  const port = makePort({ failReplace: true });
  // 若这里向外抛异常，本用例会直接失败——这正是"不得中断调用方"的判据
  const report = writeMarksIfAllowed(
    stateOf([tab('dirty.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written-sync-failed');
  assert.equal(report.record?.ok, true, '记录已成功写入，不得报成记录失败');
  assert.equal(report.replaced, false);
  assert.equal(port.log.states.length, 0, '失败的提交不得留下半份状态');
  const read = readUnsavedMarks(s, K);
  assert.equal(read.kind, 'present');
  assert.deepEqual(read.marks, [m(null, 'dirty.md')], '已落盘的记录不得回滚');
});

// ---------------------------------------------------------------------------
// I. 损坏记录重建（invalid && writable）
// ---------------------------------------------------------------------------

test('T3B-I1 损坏记录：carry 不进计划、按可信来源重写、corrupt 可见、收敛完整', () => {
  const corruptRaw = JSON.stringify({
    version: 1,
    workspaceKey: K,
    savedAt: NOW,
    marks: [],
    carry: [m(null, 'corrupt-carry.md')],
    degraded: false,
    commit: { txn: null, digest: digestOf([], [m(null, 'corrupt-carry.md')], false) },
    leaked: 'unexpected-field',
  });
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: corruptRaw });
  const port = makePort({
    hintBatches: [{ workspaceKey: K, tabs: [m(null, 'hint.md') as PlanHintLike] }],
  });
  const report = writeMarksIfAllowed(
    stateOf([tab('fresh.md', { dirty: true })]),
    port,
    { storage: s, alive: trusted() },
  );
  assert.equal(report.status, 'written');
  assert.equal(report.corrupt, true, '读旧记录阶段必须报告 corrupt');
  const read = readUnsavedMarks(s, K);
  assert.equal(read.kind, 'present');
  assert.deepEqual(read.marks, [m(null, 'fresh.md'), m(null, 'hint.md')], '脏标签优先，历史提示其次');
  assert.deepEqual(read.carry, [], '损坏记录里的 carry 无法验证，不得进入新计划');
  assert.equal(read.marks.some((mark) => mark.path === 'corrupt-carry.md'), false);
  assert.equal(port.log.calls, 1);
  assert.deepEqual(port.log.states[0], { hints: read.marks, adoptedCarry: read.carry });
});

// ---------------------------------------------------------------------------
// F. 尚未实现：R7 0c 单调写
// ---------------------------------------------------------------------------

test('T3B-F1 R7 §4.4 步骤 0c（隔离期单调写）尚未实现，依赖 TASK-1 修改 + TASK-7', { todo: true }, () => {
  // 现状：moving:corrupt 存在时所有记录写入都被 `'guarded'` 拒绝（fail-closed）。
  // R7 要求：commit.txn === null 的记录在隔离期允许"只增不减"的单调写。
  // 该能力需要 RecordWriteOptions.journalQuarantined + `'guarded-monotone'` 判据，
  // 本轮明确不实现，也不得把隔离期拒写改写成单调写成功。
});
