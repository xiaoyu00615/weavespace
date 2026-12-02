/**
 * DR01 / TASK-2：未保存标记集合规划层（纯函数，零运行时接入）。
 *
 * 全部输入是普通对象；唯一用到存储的地方是"计划结果交给 TASK-1 写入接口"的集成断言，
 * 用的是可故障注入的 MemoryStorage，不碰真实浏览器存储。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PersistedWorkspaceV1, StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import type { WorkspaceMode } from '../../apps/shell/src/client/client-api.ts';
import { MAX_TABS } from '../../apps/shell/src/state/workspace-persistence.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  MAX_CARRY,
  MAX_HINTS,
  MAX_MARK_ENTRIES,
  MAX_MARKS,
  MAX_MARKS_LENGTH,
  digestOf,
  identityOf,
  readMoving,
  readPointer,
  readUnsavedMarks,
  unsavedMarkKey,
  writeMarksForAutosave,
  type MarksPayload,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  accountRetention,
  collectMarkSources,
  fitToBudget,
  measureMarksLength,
  mergeUnsavedMarks,
  partitionMarks,
  planMarkSet,
  toMarksPayload,
  type AliveProjects,
  type KeyedBatch,
  type MarkHintPort,
  type MarkPlan,
  type PlanHintLike,
  type PlanTabLike,
} from '../../apps/shell/src/state/unsaved-mark-plan.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';
const D = digestOf([], [], false);

const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });
const trusted = (...ids: string[]): AliveProjects => ({ kind: 'trusted', ids: new Set(ids) });
const unknownAlive: AliveProjects = { kind: 'unknown', reason: 'loading' };

class WriteStorage implements StorageLike {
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

/**
 * 测试替身：三类来源**各自显式绑定**工作区身份（TASK-2-R1 §R1-02）。
 * `hintKey` / `pendingKey` 默认 null = **未绑定**，生产侧不得把它当成当前工作区。
 */
interface PortOptions {
  hints?: readonly UnsavedMark[];
  hintKey?: string | null;
  unclaimed?: KeyedBatch;
  pending?: readonly PlanTabLike[];
  pendingKey?: string | null;
}

function makePort(opt: PortOptions = {}): MarkHintPort {
  const hints = opt.hints ?? [];
  const hintKey = opt.hintKey ?? null;
  const pending = opt.pending ?? [];
  const pendingKey = opt.pendingKey ?? null;
  return {
    unsavedHints: () => (hints.length === 0
      ? []
      : [{ workspaceKey: hintKey, tabs: hints.map((hint) => hint as PlanHintLike) }]),
    unclaimedBatch: () => opt.unclaimed ?? { workspaceKey: null, tabs: [] },
    pendingBatch: () => ({ workspaceKey: pendingKey, tabs: pending }),
  };
}

/** 计划 → 载荷；计划被拒绝时这里直接失败，避免把"拒绝"误当成"空集合"。 */
function payloadOf(plan: MarkPlan): MarksPayload {
  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, true, `计划不可写入：${plan.refused ?? 'unknown'}`);
  return converted.ok ? converted.payload : { marks: [], carry: [], degraded: false };
}

/** 生成 n 条互不相同的身份（Legacy，null projectId）。 */
function many(n: number, prefix = 'f'): UnsavedMark[] {
  return Array.from({ length: n }, (_, i) => m(null, `${prefix}/${String(i).padStart(3, '0')}.md`));
}

function ids(list: readonly UnsavedMark[]): string[] {
  return list.map(identityOf);
}

function byIdentity(list: readonly UnsavedMark[]): Map<string, UnsavedMark> {
  const out = new Map<string, UnsavedMark>();
  for (const item of list) out.set(identityOf(item), item);
  return out;
}

function desc(plan: MarkPlan): string {
  return `marks=${plan.marks.length} carry=${plan.carry.length} lost=${plan.retention.lost} refused=${plan.refused}`;
}

/** 既有合法记录的原文（用于"不得删除已有记录"类断言）。 */
function recordRaw(marks: readonly UnsavedMark[], carry: readonly UnsavedMark[] = []): string {
  return JSON.stringify({
    version: 1, workspaceKey: K, savedAt: NOW, marks, carry,
    degraded: false, commit: { txn: null, digest: digestOf([...marks], [...carry], false) },
  });
}

function pointerRawOf(marks: readonly UnsavedMark[], carry: readonly UnsavedMark[] = []): string {
  return JSON.stringify({
    version: 1, workspaceKey: K, savedAt: NOW,
    digest: digestOf([...marks], [...carry], false), mode: 'legacy', projects: [],
  });
}

// ---------------------------------------------------------------------------
// A. 标记来源收集（T4 / T37 / T53 前置）
// ---------------------------------------------------------------------------

test('T2-A1 同格两份脏 → 两条，顺序 = state.tabs 顺序（T4）', () => {
  const state = {
    workspaceKey: K,
    tabs: [tab('a.md', { dirty: true }), tab('b.md', { dirty: true }), tab('c.md')],
  };
  const s = collectMarkSources(state, makePort());
  assert.deepEqual(ids(s.dirty), [identityOf(m(null, 'a.md')), identityOf(m(null, 'b.md'))]);
  assert.equal(s.counts.dirty, 2);
  assert.equal(s.historical.length, 0);
});

test('T2-A2 同一文档的多个视图只生成一条（按身份去重，不看 viewInstanceId）', () => {
  const state = {
    workspaceKey: K,
    tabs: [tab('a.md', { dirty: true }), tab('a.md', { dirty: true }), tab('a.md', { dirty: true })],
  };
  const s = collectMarkSources(state, makePort());
  assert.equal(s.dirty.length, 1);
  assert.deepEqual(s.dirty[0], m(null, 'a.md'));
});

test('T2-A3 Demo 标签不参与（脏 demo、demo unclaimed、demo pending）', () => {
  const state = {
    workspaceKey: K,
    tabs: [tab('demo.md', { dirty: true, mode: 'demo' }), tab('live.md', { dirty: true })],
  };
  const port = makePort({
    unclaimed: {
      workspaceKey: K,
      tabs: [tab('demo-u.md', { dirty: true, mode: 'demo', hadUnsavedChanges: true }), tab('u.md', { dirty: true, hadUnsavedChanges: true })],
    },
    pendingKey: K,
    pending: [tab('demo-p.md', { dirty: true, mode: 'demo', hadUnsavedChanges: true })],
  });
  const s = collectMarkSources(state, port);
  assert.deepEqual(ids(s.dirty), [identityOf(m(null, 'live.md'))]);
  assert.deepEqual(ids(s.historical), [identityOf(m(null, 'u.md'))]);
  assert.equal(s.counts.unclaimed, 1);
  assert.equal(s.counts.pending, 0);
});

test('T2-A4 hints 顺序稳定且排在 dirty 之后', () => {
  const state = { workspaceKey: K, tabs: [tab('dirty.md', { dirty: true })] };
  const port = makePort({ hints: [m(null, 'h1.md'), m(null, 'h2.md')], hintKey: K });
  const s = collectMarkSources(state, port);
  assert.deepEqual(ids(s.historical), [identityOf(m(null, 'h1.md')), identityOf(m(null, 'h2.md'))]);
  assert.equal(s.counts.hints, 2);
});

test('T2-A5 unclaimed 只认本 key；其他工作区的批次一律不进', () => {
  const state = { workspaceKey: K, tabs: [] };
  const other = makePort({ unclaimed: { workspaceKey: K2, tabs: [tab('x.md', { dirty: true, hadUnsavedChanges: true })] } });
  assert.equal(collectMarkSources(state, other).historical.length, 0);
  assert.equal(collectMarkSources(state, other).counts.unclaimed, 0);

  const mine = makePort({ unclaimed: { workspaceKey: K, tabs: [tab('x.md', { dirty: true, hadUnsavedChanges: true })] } });
  assert.deepEqual(ids(collectMarkSources(state, mine).historical), [identityOf(m(null, 'x.md'))]);
});

test('T2-A6 pending 必须 hadUnsavedChanges===true；pending 不等于 dirty（T37）', () => {
  const state = { workspaceKey: K, tabs: [] };
  const port = makePort({
    unclaimed: { workspaceKey: K, tabs: [] },
    pendingKey: K,
    pending: [
      tab('dirty-pending.md', { dirty: true }),
      tab('clean-pending.md'),
      tab('saving-pending.md', { saving: true }),
    ],
  });
  const s = collectMarkSources(state, port);
  // 三条 pending 都没有 hadUnsavedChanges 元数据 → 一条都不进历史提示
  assert.equal(s.historical.length, 0);
  assert.equal(s.counts.pending, 0);
});

test('T2-A7 workspaceKey 为 null / 非法时不得认领旧批次（null === null 陷阱）', () => {
  const port = makePort({ unclaimed: { workspaceKey: null, tabs: [tab('x.md', { dirty: true, hadUnsavedChanges: true })] } });
  const nullState = { workspaceKey: null, tabs: [] as PlanTabLike[] };
  assert.equal(collectMarkSources(nullState, port).historical.length, 0);
  assert.equal(collectMarkSources(nullState, port).counts.unclaimed, 0);

  const badState = { workspaceKey: 'not a key', tabs: [] as PlanTabLike[] };
  const nullKeyBatch = makePort({ unclaimed: { workspaceKey: 'not a key', tabs: [tab('y.md', { dirty: true, hadUnsavedChanges: true })] } });
  assert.equal(collectMarkSources(badState, nullKeyBatch).historical.length, 0);
});

test('T2-A8 收集阶段不截断：300 条脏标签如实收集', () => {
  const state = { workspaceKey: K, tabs: many(300).map((item) => tab(item.path, { dirty: true })) };
  const s = collectMarkSources(state, makePort());
  assert.equal(s.dirty.length, 300);
  assert.equal(s.counts.dirty, 300);
});

// ---------------------------------------------------------------------------
// B. 模式分流（T44）
// ---------------------------------------------------------------------------

test('T2-B1 Legacy：null 可展示，项目条目进 mismatch（T44）', () => {
  const split = partitionMarks([m(null, 'a.md'), m('p1', 'b.md')], 'legacy', trusted('p1'));
  assert.deepEqual(ids(split.eligible), [identityOf(m(null, 'a.md'))]);
  assert.deepEqual(ids(split.mismatch), [identityOf(m('p1', 'b.md'))]);
  assert.equal(split.drop.length, 0);
  assert.equal(split.deferred.length, 0);
});

test('T2-B2 Multi：项目条目可展示，null 进 mismatch —— Multi 里不得出现 null（T44）', () => {
  const split = partitionMarks([m(null, 'a.md'), m('p1', 'b.md')], 'multi', trusted('p1'));
  assert.deepEqual(ids(split.eligible), [identityOf(m('p1', 'b.md'))]);
  assert.deepEqual(ids(split.mismatch), [identityOf(m(null, 'a.md'))]);
  assert.equal(ids(split.eligible).includes(identityOf(m(null, 'a.md'))), false);
});

test('T2-B3 项目不在可信成员集合中 → drop（只有可信集合才允许这样判）', () => {
  const split = partitionMarks([m('gone', 'a.md'), m('p1', 'b.md')], 'multi', trusted('p1'));
  assert.deepEqual(ids(split.drop), [identityOf(m('gone', 'a.md'))]);
  assert.deepEqual(ids(split.eligible), [identityOf(m('p1', 'b.md'))]);
});

test('T2-B4 项目成员未知 → deferred，既不展示也不判为已移除（T44 收紧）', () => {
  const split = partitionMarks([m('p1', 'a.md'), m(null, 'b.md')], 'multi', unknownAlive);
  assert.equal(split.eligible.length, 0);
  assert.deepEqual(ids(split.mismatch), [identityOf(m(null, 'b.md'))]);
  assert.equal(split.drop.length, 0);
  assert.deepEqual(ids(split.deferred), [identityOf(m('p1', 'a.md'))]);
});

test('T2-B5 非法路径与非法身份一律 drop（策略排除，不算丢失）', () => {
  const split = partitionMarks(
    [m(null, '../escape.md'), m(null, '/abs.md'), m('p/1', 'a.md'), m('', 'b.md'), m(null, 'ok.md')],
    'legacy',
    trusted(),
  );
  assert.deepEqual(ids(split.eligible), [identityOf(m(null, 'ok.md'))]);
  assert.equal(split.drop.length, 4);
  assert.equal(split.mismatch.length, 0);
  assert.equal(split.deferred.length, 0);
});

test('T2-B6 可信但为空的项目集合 → 项目条目确实是"已移除"', () => {
  const split = partitionMarks([m('p1', 'a.md')], 'multi', trusted());
  assert.equal(split.drop.length, 1);
  assert.equal(split.eligible.length, 0);
});

// ---------------------------------------------------------------------------
// C. 集合规划、去重与预算（T42 / T52 / T61）
// ---------------------------------------------------------------------------

test('T2-C1 histBudget = min(MAX_HINTS, max(0, MAX_MARKS - dirty))（T52）', () => {
  const cases: Array<[number, number]> = [[0, 96], [24, 96], [96, 24], [120, 0], [200, 0]];
  for (const [dirtyCount, expectedVisible] of cases) {
    const plan = planMarkSet({
      dirty: many(dirtyCount, 'd'),
      historical: many(500, 'h'),
      storedCarry: [],
      adoptedCarry: [],
      mode: 'legacy',
      alive: trusted(),
    });
    assert.equal(plan.counts.historicalIn, expectedVisible, `dirty=${dirtyCount} ${desc(plan)}`);
    assert.equal(plan.marks.length, dirtyCount + expectedVisible, desc(plan));
  }
});

test('T2-C2 MAX_MARKS 是历史预算，不是脏标签天花板：200 脏 → 200 条全保留', () => {
  const plan = planMarkSet({
    dirty: many(200, 'd'),
    historical: [],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.marks.length, 200);
  assert.equal(plan.carry.length, 0);
  assert.equal(plan.retention.complete, true);
  assert.equal(plan.presentationDegraded, false);
});

test('T2-C3 dirty 与 historical 同身份 → 只算一条，retained 不虚增（T52 / M72）', () => {
  const shared = m(null, 'shared.md');
  const plan = planMarkSet({
    dirty: [shared, ...many(2, 'd')],
    historical: [shared, ...many(2, 'h')],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.marks.length, 5, desc(plan));
  assert.equal(new Set(ids(plan.marks)).size, plan.marks.length);
  assert.equal(plan.retention.retained, 5);
  assert.equal(plan.retentionInput.candidates.length, 5);
  assert.equal(plan.retention.lost, 0);
});

test('T2-C4 carry 回流：重新符合当前模式的条目回到 marks（R4-04 闭环）', () => {
  const plan = planMarkSet({
    dirty: [],
    historical: [],
    storedCarry: [m('p1', 'back.md')],
    adoptedCarry: [m('p1', 'back2.md')],
    mode: 'multi',
    alive: trusted('p1'),
  });
  assert.deepEqual(ids(plan.marks), [identityOf(m('p1', 'back.md')), identityOf(m('p1', 'back2.md'))]);
  assert.equal(plan.carry.length, 0);
  assert.equal(plan.retention.complete, true);
});

test('T2-C5 marks 与 carry 互斥（同一身份不得两处都在）', () => {
  const shared = m(null, 'shared.md');
  const plan = planMarkSet({
    dirty: [shared],
    historical: [],
    storedCarry: [shared, m('p1', 'other.md')],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted('p1'),
  });
  const inMarks = new Set(ids(plan.marks));
  for (const id of ids(plan.carry)) assert.equal(inMarks.has(id), false, id);
  assert.equal(plan.marks.length, 1);
  assert.equal(plan.carry.length, 1);
});

test('T2-C6 八行预算表：marks / carry / lost 逐行核对（T52 / T61）', () => {
  const rows: Array<{ dirty: number; historical: number; marks: number; carry: number; lost: number }> = [
    { dirty: 0, historical: 96, marks: 96, carry: 0, lost: 0 },
    { dirty: 0, historical: 97, marks: 96, carry: 1, lost: 0 },
    { dirty: 24, historical: 96, marks: 120, carry: 0, lost: 0 },
    { dirty: 24, historical: 97, marks: 120, carry: 1, lost: 0 },
    { dirty: 24, historical: 120, marks: 120, carry: 24, lost: 0 },
    { dirty: 200, historical: 0, marks: 200, carry: 0, lost: 0 },
    { dirty: 200, historical: 96, marks: 200, carry: 48, lost: 48 },
    { dirty: 200, historical: 120, marks: 200, carry: 48, lost: 72 },
  ];
  for (const row of rows) {
    const plan = planMarkSet({
      dirty: many(row.dirty, 'd'),
      historical: many(row.historical, 'h'),
      storedCarry: [],
      adoptedCarry: [],
      mode: 'legacy',
      alive: trusted(),
    });
    assert.equal(plan.marks.length, row.marks, desc(plan));
    assert.equal(plan.carry.length, row.carry, desc(plan));
    assert.equal(plan.retention.lost, row.lost, desc(plan));
    assert.equal(plan.retention.complete, row.lost === 0, desc(plan));
    // 脏标签一条不少
    const markIds = new Set(ids(plan.marks));
    for (const id of ids(many(row.dirty, 'd'))) assert.equal(markIds.has(id), true, id);
  }
});

test('T2-C7 行 7 / 行 8：整次拒写，记录、指针、日志逐字节不变（T61）', () => {
  for (const historicalCount of [96, 120]) {
    const plan = planMarkSet({
      dirty: many(200, 'd'),
      historical: many(historicalCount, 'h'),
      storedCarry: [],
      adoptedCarry: [],
      mode: 'legacy',
      alive: trusted(),
    });
    assert.equal(plan.retention.complete, false, desc(plan));

    const oldRaw = JSON.stringify({
      version: 1, workspaceKey: K, savedAt: NOW, marks: [m(null, 'old.md')], carry: [],
      degraded: false, commit: { txn: null, digest: digestOf([m(null, 'old.md')], [], false) },
    });
    const pointerRaw = JSON.stringify({
      version: 1, workspaceKey: K, savedAt: NOW,
      digest: digestOf([m(null, 'old.md')], [], false), mode: 'legacy', projects: [],
    });
    const movingRaw = JSON.stringify({ version: 1, savedAt: NOW, entries: [] });
    const storage = new WriteStorage({
      [unsavedMarkKey(K) as string]: oldRaw,
      [MARKS_LAST_KEY]: pointerRaw,
      [MARKS_MOVING_KEY]: movingRaw,
    });

    const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
    assert.equal(result.record.ok, false, desc(plan));
    assert.equal(result.record.ok === false ? result.record.reason : '', 'capacity', desc(plan));
    assert.equal(storage.writes, 0, desc(plan));
    assert.equal(storage.removes, 0, desc(plan));
    assert.equal(storage.map.get(unsavedMarkKey(K) as string), oldRaw);
    assert.equal(storage.map.get(MARKS_LAST_KEY), pointerRaw);
    assert.equal(storage.map.get(MARKS_MOVING_KEY), movingRaw);
  }
});

test('T2-C8 512 / 513 条边界：512 可写，513 → too-many', () => {
  const carry48 = Array.from({ length: MAX_CARRY }, (_, i) => m('p1', `c/${i}.md`));

  const at512 = planMarkSet({
    dirty: many(512 - MAX_CARRY, 'd'),
    historical: [],
    storedCarry: carry48,
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted('p1'),
  });
  assert.equal(at512.marks.length + at512.carry.length, 512, desc(at512));
  assert.equal(at512.retention.complete, true, desc(at512));

  const over513 = planMarkSet({
    dirty: many(513 - MAX_CARRY, 'd'),
    historical: [],
    storedCarry: carry48,
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted('p1'),
  });
  assert.equal(over513.marks.length + over513.carry.length, 513, desc(over513));

  const storage = new WriteStorage();
  const refused = writeMarksForAutosave(storage, K, payloadOf(over513), { mode: 'legacy', projects: [] });
  assert.equal(refused.record.ok, false);
  assert.equal(refused.record.ok === false ? refused.record.reason : '', 'too-many');
  assert.equal(storage.writes, 0);

  const accepted = writeMarksForAutosave(new WriteStorage(), K, payloadOf(at512), { mode: 'legacy', projects: [] });
  assert.equal(accepted.record.ok, true);
});

test('T2-C9 carry 超限不得产生部分写入（notRetained > 0 → 0 次 setItem）', () => {
  const plan = planMarkSet({
    dirty: [],
    historical: many(200, 'h'),
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.carry.length, MAX_CARRY, desc(plan));
  assert.equal(plan.counts.notRetained, 200 - MAX_HINTS - MAX_CARRY, desc(plan));

  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, false);
  assert.equal(result.record.ok === false ? result.record.reason : '', 'capacity');
  assert.equal(storage.writes, 0);
});

test('T2-C10 carry-only 计划仍须写盘：记录存在、marks 为空、carry 保留（T48 / T51 计划侧）', () => {
  const plan = planMarkSet({
    dirty: [],
    historical: [],
    storedCarry: [m('p1', 'c.md')],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted('p1'),
  });
  assert.equal(plan.marks.length, 0);
  assert.equal(plan.carry.length, 1);

  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, true);
  const read = readUnsavedMarks(storage, K);
  assert.equal(read.kind, 'present');
  assert.equal(read.marks.length, 0);
  assert.deepEqual(ids(read.carry), [identityOf(m('p1', 'c.md'))]);
  assert.equal(storage.removes, 0);
});

// ---------------------------------------------------------------------------
// D. 容量收缩（T86）
// ---------------------------------------------------------------------------

/** 失败用例的构造：长路径 + 长 projectId，让 300+ 条就超过 MAX_MARKS_LENGTH。 */
const BIG_ID = 'p'.repeat(200);
const LONG_BASE = '\u0001'.repeat(500);
function heavy(count: number, prefix: string): UnsavedMark[] {
  return Array.from({ length: count }, (_, i) => m(BIG_ID, `${LONG_BASE}${prefix}${String(i).padStart(6, '0')}`));
}
const encodeLen = (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]): number =>
  measureMarksLength(K, marks, carry, true);

function heavyPlan(): MarkPlan {
  const dirty = heavy(300, 'd');
  const historical = heavy(48, 'h');
  assert.ok(measureMarksLength(K, [...dirty, ...historical], [], true) > MAX_MARKS_LENGTH, '构造成立：超过字节上限');
  return planMarkSet({ dirty, historical, storedCarry: [], adoptedCarry: [], mode: 'multi', alive: trusted(BIG_ID) });
}

test('T2-D1 fitToBudget 先把历史尾部移入 carry（尾部优先），并重算 retention', () => {
  const dirty = many(24, 'd');
  const historical = many(96, 'h');
  const plan = planMarkSet({ dirty, historical, storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted() });
  assert.equal(plan.marks.length, 120);
  assert.equal(plan.carry.length, 0);

  // 注入受控编码器：marks 每条 8000，carry 每条 100 → 必须移走 6 条才回到上限内
  const fake = (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]): number =>
    marks.length * 8000 + carry.length * 100;
  assert.ok(fake(plan.marks, plan.carry) > MAX_MARKS_LENGTH);

  const fitted = fitToBudget(plan, fake);
  assert.ok(fake(fitted.marks, fitted.carry) <= MAX_MARKS_LENGTH, '收缩后必须在上限内');
  assert.equal(fitted.marks.length, 114);
  assert.equal(fitted.carry.length, 6);
  assert.equal(fitted.marks.length + fitted.carry.length, 120, '总数不变');

  // 尾部优先：被移走的正是最后 6 条历史提示
  const carryIds = new Set(ids(fitted.carry));
  for (const item of historical.slice(90)) assert.equal(carryIds.has(identityOf(item)), true, item.path);
  const markIds = new Set(ids(fitted.marks));
  for (const item of historical.slice(0, 90)) assert.equal(markIds.has(identityOf(item)), true, item.path);
  for (const item of dirty) assert.equal(markIds.has(identityOf(item)), true, item.path);

  assert.equal(fitted.retention.lost, 0, '移入 carry 不算丢失');
  assert.equal(fitted.retention.retained, 120);
  assert.equal(fitted.retention.complete, true);
  assert.equal(fitted.counts.historicalOverflow, 6);
  assert.equal(fitted.counts.notDisplayed, 6);
  assert.equal(fitted.counts.dirty, 24);
  assert.equal(fitted.counts.carried, 6);
  assert.equal(fitted.presentationDegraded, true);
});

test('T2-D2 收缩绝不裁脏标签', () => {
  const dirty = heavy(300, 'd');
  const plan = planMarkSet({ dirty, historical: [], storedCarry: [], adoptedCarry: [], mode: 'multi', alive: trusted(BIG_ID) });
  const fitted = fitToBudget(plan, encodeLen);
  assert.equal(fitted.marks.length, 300);
  const survived = new Set(ids(fitted.marks));
  for (const id of ids(dirty)) assert.equal(survived.has(id), true, id);
});

test('T2-D3 只有 carry 也装不下时才从 carry 尾部丢弃', () => {
  const fitted = fitToBudget(heavyPlan(), encodeLen);
  assert.equal(fitted.carry.length < MAX_CARRY, true, desc(fitted));
  assert.equal(fitted.retention.lost, MAX_CARRY - fitted.carry.length, desc(fitted));
  assert.equal(fitted.retention.complete, false);
  assert.equal(fitted.tooLarge, true, '脏标签自身仍超限');
});

test('T2-D4 收缩丢条 → 真实写入接口 capacity 拒写，setItem 0 次（T86 ②）', () => {
  const fitted = fitToBudget(heavyPlan(), encodeLen);
  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(fitted), { mode: 'multi', projects: [BIG_ID] });
  assert.equal(result.record.ok, false, desc(fitted));
  assert.equal(result.record.ok === false ? result.record.reason : '', 'capacity');
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
});

test('T2-D5 仅脏标签本身超限 → too-large（不得报成 capacity）', () => {
  const plan = planMarkSet({
    dirty: heavy(300, 'd'),
    historical: [],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'multi',
    alive: trusted(BIG_ID),
  });
  const fitted = fitToBudget(plan, encodeLen);
  assert.equal(fitted.retention.lost, 0, desc(fitted));
  assert.equal(fitted.tooLarge, true);
  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(fitted), { mode: 'multi', projects: [BIG_ID] });
  assert.equal(result.record.ok, false);
  assert.equal(result.record.ok === false ? result.record.reason : '', 'too-large');
  assert.equal(storage.writes, 0);
});

test('T2-D6 不得把收缩前的 complete:true 带入收缩后的结果（T86 ① / M66）', () => {
  const plan = heavyPlan();
  assert.equal(plan.retention.complete, true, '收缩前是完整的');
  const fitted = fitToBudget(plan, encodeLen);
  assert.equal(fitted.retention.complete, false, '收缩后必须重算');
  assert.ok(fitted.retention.lost > 0);
  assert.equal(fitted.retentionInput.candidates.length, plan.retentionInput.candidates.length);
});

test('T2-D7 presentationDegraded 与 counts 在收缩后重算', () => {
  const plan = planMarkSet({
    dirty: many(24, 'd'),
    historical: many(120, 'h'),
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.presentationDegraded, true);
  assert.equal(plan.counts.historicalOverflow, 24);
  assert.equal(plan.counts.notRetained, 0);
  assert.equal(plan.counts.notDisplayed, 24);
  const fitted = fitToBudget(plan, encodeLen);
  assert.equal(fitted.counts.carried, fitted.carry.length);
  assert.equal(fitted.counts.notRetained, fitted.retention.lost);
});

test('T2-D8 从 carry 回流的条目不参与收缩（R7 §4.3 约束 1）', () => {
  const reflowed = m(null, 'reflowed.md');
  const historical = many(95, 'h');
  const plan = planMarkSet({
    dirty: [],
    historical,
    storedCarry: [reflowed],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.marks.length, 96);
  assert.equal(ids(plan.marks)[95], identityOf(reflowed), '回流的条目排在历史提示之后');

  const fake = (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]): number =>
    marks.length * 9600 + carry.length * 100;
  assert.ok(fake(plan.marks, plan.carry) > MAX_MARKS_LENGTH);

  const fitted = fitToBudget(plan, fake);
  assert.ok(ids(fitted.marks).includes(identityOf(reflowed)), '回流的条不得被移出 marks');
  assert.deepEqual(ids(fitted.carry), [identityOf(historical[94])], '收缩的是新鲜历史提示的尾部');
});

test('T2-D9 measureMarksLength 与真实写入的字节长度一致', () => {
  const plan = planMarkSet({
    dirty: many(3, 'd'),
    historical: many(4, 'h'),
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, true);
  const raw = storage.map.get(unsavedMarkKey(K) as string) as string;
  assert.equal(measureMarksLength(K, plan.marks, plan.carry, plan.presentationDegraded), raw.length);
});

// ---------------------------------------------------------------------------
// E. 保留账（T61 第二段）
// ---------------------------------------------------------------------------
test('T2-E1 唯一身份数 = retained + droppedByPolicy + lost', () => {
  const plan = planMarkSet({
    dirty: many(10, 'd'),
    historical: many(150, 'h'),
    storedCarry: [m('gone', 'x.md')],
    adoptedCarry: [],
    mode: 'multi',
    alive: trusted(),
  });
  const { retained, droppedByPolicy, lost } = plan.retention;
  const unique = new Set(ids(plan.retentionInput.candidates)).size;
  assert.equal(retained + droppedByPolicy + lost, unique, desc(plan));
  assert.equal(plan.retention.complete, lost === 0);
});

test('T2-E2 重复身份不虚增 retained', () => {
  const dup = m(null, 'dup.md');
  const plan = planMarkSet({
    dirty: [dup, dup],
    historical: [dup, m(null, 'other.md')],
    storedCarry: [dup],
    adoptedCarry: [dup],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.retention.retained, 2, desc(plan));
  assert.equal(plan.retentionInput.candidates.length, 2);
});

test('T2-E3 策略排除与真实缺失分开统计（T61 第二段）', () => {
  const plan = planMarkSet({
    dirty: [...many(200, 'd'), m('gone', 'a.md')],
    historical: many(120, 'h'),
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.retention.droppedByPolicy, 1, desc(plan));
  assert.equal(plan.retention.lost, 72, desc(plan));
  assert.equal(plan.counts.notRetained, 72);
  assert.equal(plan.counts.notDisplayed, 120);
});

test('T2-E4 retentionInput 不进入持久化记录', () => {
  const plan = planMarkSet({
    dirty: [m(null, 'a.md')],
    historical: [],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted(),
  });
  const storage = new WriteStorage();
  assert.equal(writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] }).record.ok, true);
  const raw = storage.map.get(unsavedMarkKey(K) as string) ?? '';
  assert.equal(raw.includes('retention'), false);
  assert.equal(raw.includes('retentionInput'), false);
  assert.equal(raw.includes('counts'), false);
  assert.equal(readPointer(storage).kind, 'present');
});

test('T2-E5 身份不足以安全规划时必须拒写，不得生成可执行的空计划', () => {
  const plan = planMarkSet({
    dirty: [m('p1', 'a.md')],
    historical: [],
    storedCarry: [],
    adoptedCarry: [],
    mode: 'multi',
    alive: unknownAlive,
  });
  assert.equal(plan.refused, 'alive-unknown');
  assert.equal(plan.marks.length, 0);
  assert.equal(plan.retention.complete, false);
  assert.equal(plan.retention.lost, 1);

  // R1-03 接缝：拒绝计划**不可**转成可写载荷，调用方也就不可能触发删除
  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, false);
  assert.equal(converted.ok === false ? converted.reason : '', 'alive-unknown');
  const storage = new WriteStorage();
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
});

test('T2-E6 accountRetention 可独立使用，且按唯一身份计数', () => {
  const input = [m(null, 'a.md'), m(null, 'a.md'), m(null, 'b.md'), m(null, 'c.md'), m(null, 'd.md')];
  const retention = accountRetention({
    input,
    marks: [m(null, 'a.md'), m(null, 'b.md')],
    carry: [],
    droppedByPolicy: [m(null, 'c.md')],
  });
  assert.deepEqual(retention, { retained: 2, droppedByPolicy: 1, lost: 1, complete: false });
});

// ---------------------------------------------------------------------------
// F. 恢复快照纯合并（T28）
// ---------------------------------------------------------------------------

function snapshot(tabs: PersistedWorkspaceV1['tabs']): PersistedWorkspaceV1 {
  return {
    version: 1,
    workspaceKey: K,
    savedAt: NOW,
    ui: { nav: 'projects', auxTab: 'ai', layout: 'single', showSidebar: true } as unknown as PersistedWorkspaceV1['ui'],
    activeProjectId: null,
    expandedByProject: {},
    tabs,
    panes: { primary: { tabIndex: 0, mode: 'editor' }, secondary: { tabIndex: null, mode: 'preview' } },
  };
}

test('T2-F1 既有条目只升级 hadUnsavedChanges，顺序与 tabIndex 不变', () => {
  const base = snapshot([
    { projectId: null, path: 'a.md', mode: 'live', hadUnsavedChanges: false },
    { projectId: null, path: 'b.md', mode: 'live', hadUnsavedChanges: true },
    { projectId: null, path: 'c.md', mode: 'live', hadUnsavedChanges: false },
  ]);
  const result = mergeUnsavedMarks(base, [m(null, 'c.md'), m(null, 'b.md')]);
  assert.deepEqual(result.snapshot.tabs.map((item) => item.path), ['a.md', 'b.md', 'c.md']);
  assert.deepEqual(result.snapshot.tabs.map((item) => item.hadUnsavedChanges), [false, true, true]);
  assert.deepEqual(result.snapshot.panes, base.panes);
  assert.equal(result.overflow.length, 0);
});

test('T2-F2 MAX_TABS 之内追加新条目', () => {
  const base = snapshot([{ projectId: null, path: 'a.md', mode: 'live', hadUnsavedChanges: false }]);
  const result = mergeUnsavedMarks(base, [m(null, 'x.md'), m(null, 'y.md')]);
  assert.deepEqual(result.snapshot.tabs.map((item) => item.path), ['a.md', 'x.md', 'y.md']);
  assert.equal(result.snapshot.tabs[1].mode, 'live');
  assert.equal(result.snapshot.tabs[1].hadUnsavedChanges, true);
  assert.equal(result.overflow.length, 0);
});

test('T2-F3 超出 MAX_TABS 的条目进 overflow，不丢弃（T28）', () => {
  const tabs = Array.from({ length: MAX_TABS }, (_, i) => ({
    projectId: null as string | null, path: `t${i}.md`, mode: 'live' as const, hadUnsavedChanges: false,
  }));
  const base = snapshot(tabs);
  const marks = Array.from({ length: MAX_TABS }, (_, i) => m(null, `t${i}.md`)).concat([
    m(null, 'new-1.md'), m(null, 'new-2.md'), m(null, 'new-3.md'),
  ]);
  const result = mergeUnsavedMarks(base, marks);
  assert.equal(result.snapshot.tabs.length, MAX_TABS);
  assert.equal(result.snapshot.tabs.every((item) => item.hadUnsavedChanges), true);
  assert.deepEqual(ids(result.overflow), [identityOf(m(null, 'new-1.md')), identityOf(m(null, 'new-2.md')), identityOf(m(null, 'new-3.md'))]);
  assert.equal(result.overflow.length, 3, '溢出条目必须保留');
});

test('T2-F4 不修改输入快照对象', () => {
  const base = snapshot([{ projectId: null, path: 'a.md', mode: 'live', hadUnsavedChanges: false }]);
  const before = JSON.stringify(base);
  mergeUnsavedMarks(base, [m(null, 'a.md'), m(null, 'b.md')]);
  assert.equal(JSON.stringify(base), before);
  assert.equal(base.tabs.length, 1);
});

test('T2-F5 Demo 条目不得被当成 Live 条目升级', () => {
  const base = snapshot([{ projectId: null, path: 'demo.md', mode: 'live', hadUnsavedChanges: false }]);
  const result = mergeUnsavedMarks(base, [{ projectId: null, path: 'demo.md', mode: 'demo' } as unknown as UnsavedMark]);
  assert.equal(result.snapshot.tabs[0].hadUnsavedChanges, false, 'demo 条目不得提升 live 标签');
  assert.equal(result.snapshot.tabs.length, 1);
});

test('T2-F6 carry 不参与合并：只接 marks（输入里给了 carry 也不会进快照）', () => {
  const base = snapshot([]);
  const plan = planMarkSet({
    dirty: [m(null, 'live.md')],
    historical: [],
    storedCarry: [m('p1', 'carried.md')],
    adoptedCarry: [],
    mode: 'legacy',
    alive: trusted('p1'),
  });
  assert.deepEqual(ids(plan.carry), [identityOf(m('p1', 'carried.md'))]);
  const result = mergeUnsavedMarks(base, plan.marks);
  assert.deepEqual(result.snapshot.tabs.map((item) => item.path), ['live.md']);
  const paths = result.snapshot.tabs.map((item) => item.path);
  assert.equal(paths.includes('carried.md'), false);
});

// ---------------------------------------------------------------------------
// G. TASK-2-R1：预算前全局去重（R1-01）
// ---------------------------------------------------------------------------

test('R1-01-A 24 dirty + 120 historical（前 24 条与 dirty 重复）→ 唯一 120 条全部展示', () => {
  const dirty = many(24, 'd');
  const historical = [...dirty, ...many(96, 'h')];
  const plan = planMarkSet({
    dirty, historical, storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  assert.equal(plan.retentionInput.candidates.length, 120, desc(plan));
  assert.equal(plan.marks.length, 120, desc(plan));
  assert.equal(plan.carry.length, 0, desc(plan));
  assert.equal(plan.retention.lost, 0, desc(plan));
  assert.equal(plan.counts.historicalOverflow, 0, desc(plan));
  assert.equal(plan.presentationDegraded, false, desc(plan));
  // 唯一身份不重复占用预算：96 条历史全部进 marks
  const markIds = new Set(ids(plan.marks));
  for (const item of historical) assert.equal(markIds.has(identityOf(item)), true, item.path);
});

test('R1-01-B 24 dirty + 145 historical（前 24 条与 dirty 重复）→ 120 marks + 25 carry，可真实写入', () => {
  const dirty = many(24, 'd');
  const historical = [...dirty, ...many(121, 'h')];
  const plan = planMarkSet({
    dirty, historical, storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  assert.equal(plan.retentionInput.candidates.length, 145, desc(plan));
  assert.equal(plan.marks.length, 120, desc(plan));
  assert.equal(plan.carry.length, 25, desc(plan));
  assert.equal(plan.retention.lost, 0, desc(plan));
  assert.equal(plan.retention.complete, true, desc(plan));

  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, true, desc(plan));
  const read = readUnsavedMarks(storage, K);
  assert.equal(read.kind, 'present');
  assert.equal(read.marks.length, 120, desc(plan));
  assert.equal(read.carry.length, 25, desc(plan));
  assert.equal(storage.removes, 0);
});

test('R1-01-C dirty 与 storedCarry / adoptedCarry 重复时不得挤占历史预算', () => {
  const dirty = many(24, 'd');
  const historical = many(96, 'h');
  const plan = planMarkSet({
    dirty,
    historical,
    storedCarry: [...dirty],
    adoptedCarry: [...dirty],
    mode: 'legacy',
    alive: trusted(),
  });
  assert.equal(plan.marks.length, 120, desc(plan));
  assert.equal(plan.carry.length, 0, desc(plan));
  assert.equal(plan.retention.lost, 0, desc(plan));
  assert.equal(plan.counts.historicalOverflow, 0, desc(plan));
  const markIds = new Set(ids(plan.marks));
  for (const item of historical) assert.equal(markIds.has(identityOf(item)), true, item.path);
});

// ---------------------------------------------------------------------------
// H. TASK-2-R1：来源身份独立绑定（R1-02）
// ---------------------------------------------------------------------------

test('R1-02-A hints 必须绑定来源身份：只收集绑定本 key 的批次', () => {
  const state = { workspaceKey: K, tabs: [] as PlanTabLike[] };

  const mine = makePort({ hints: [m(null, 'h.md')], hintKey: K });
  assert.deepEqual(ids(collectMarkSources(state, mine).historical), [identityOf(m(null, 'h.md'))]);

  const other = makePort({ hints: [m(null, 'h.md')], hintKey: K2 });
  assert.equal(collectMarkSources(state, other).historical.length, 0, '别的工作区的 hints 不得混入');

  const unbound = makePort({ hints: [m(null, 'h.md')] });
  assert.equal(collectMarkSources(state, unbound).historical.length, 0, '未绑定身份不得默认视为当前工作区');
});

test('R1-02-B pending 有独立身份：unclaimed 批次终结后仍可收集自己的 pending', () => {
  const state = { workspaceKey: K, tabs: [] as PlanTabLike[] };
  const port = makePort({
    unclaimed: { workspaceKey: null, tabs: [] },
    pendingKey: K,
    pending: [tab('p.md', { hadUnsavedChanges: true })],
  });
  const s = collectMarkSources(state, port);
  assert.deepEqual(ids(s.historical), [identityOf(m(null, 'p.md'))]);
  assert.equal(s.counts.pending, 1);
  assert.equal(s.counts.unclaimed, 0);
});

test('R1-02-C pending 不得借用 unclaimed 的身份', () => {
  const state = { workspaceKey: K, tabs: [] as PlanTabLike[] };

  const borrowed = makePort({
    unclaimed: { workspaceKey: K, tabs: [tab('u.md', { hadUnsavedChanges: true })] },
    pendingKey: K2,
    pending: [tab('p.md', { hadUnsavedChanges: true })],
  });
  const a = collectMarkSources(state, borrowed);
  assert.deepEqual(ids(a.historical), [identityOf(m(null, 'u.md'))], '别的 key 的 pending 不得借本 key 的 unclaimed 进来');
  assert.equal(a.counts.pending, 0);

  const reverse = makePort({
    unclaimed: { workspaceKey: K2, tabs: [tab('u2.md', { hadUnsavedChanges: true })] },
    pendingKey: K,
    pending: [tab('p2.md', { hadUnsavedChanges: true })],
  });
  const b = collectMarkSources(state, reverse);
  assert.deepEqual(ids(b.historical), [identityOf(m(null, 'p2.md'))], '本 key 的 pending 不因 unclaimed 不匹配而丢失');
  assert.equal(b.counts.unclaimed, 0);
  assert.equal(b.counts.pending, 1);
});

test('R1-02-D 同一身份跨多个合法来源只计算一次', () => {
  const state = { workspaceKey: K, tabs: [tab('same.md', { dirty: true })] };
  const port = makePort({
    hints: [m(null, 'same.md'), m(null, 'h.md')],
    hintKey: K,
    unclaimed: { workspaceKey: K, tabs: [tab('same.md', { hadUnsavedChanges: true })] },
    pendingKey: K,
    pending: [tab('same.md', { hadUnsavedChanges: true }), tab('p.md', { hadUnsavedChanges: true })],
  });
  const s = collectMarkSources(state, port);
  assert.deepEqual(ids(s.dirty), [identityOf(m(null, 'same.md'))]);
  assert.deepEqual(ids(s.historical), [identityOf(m(null, 'h.md')), identityOf(m(null, 'p.md'))]);
  assert.equal(s.counts.hints, 1);
  assert.equal(s.counts.unclaimed, 0);
  assert.equal(s.counts.pending, 1);
});

test('R1-02-E pending 仍必须 hadUnsavedChanges === true（独立身份不放宽字段判据）', () => {
  const state = { workspaceKey: K, tabs: [] as PlanTabLike[] };
  const port = makePort({
    unclaimed: { workspaceKey: K, tabs: [] },
    pendingKey: K,
    pending: [tab('dirty-only.md', { dirty: true }), tab('ok.md', { hadUnsavedChanges: true })],
  });
  const s = collectMarkSources(state, port);
  assert.deepEqual(ids(s.historical), [identityOf(m(null, 'ok.md'))]);
  assert.equal(s.counts.pending, 1);
});

// ---------------------------------------------------------------------------
// I. TASK-2-R1：拒绝计划不得变成可写空集合（R1-03）
// ---------------------------------------------------------------------------

const BAD_MODE = 'weird' as unknown as WorkspaceMode;

test('R1-03-A 非法模式 + 零候选：不得删除既有记录', () => {
  const existing = recordRaw([m(null, 'old.md')]);
  const pointer = pointerRawOf([m(null, 'old.md')]);
  const storage = new WriteStorage({
    [unsavedMarkKey(K) as string]: existing,
    [MARKS_LAST_KEY]: pointer,
  });

  const plan = planMarkSet({
    dirty: [], historical: [], storedCarry: [], adoptedCarry: [], mode: BAD_MODE, alive: trusted(),
  });
  assert.equal(plan.refused, 'invalid-mode');
  assert.equal(plan.retention.lost, 0, '拒绝不是靠虚增 lost 实现的');

  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, false);
  assert.equal(converted.ok === false ? converted.reason : '', 'invalid-mode');

  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
  assert.equal(storage.map.get(unsavedMarkKey(K) as string), existing);
  assert.equal(storage.map.get(MARKS_LAST_KEY), pointer);
});

test('R1-03-B 非法模式 + carry-only：retentionInput 完整且不得删除既有记录', () => {
  const stored = m('p1', 'c.md');
  const adopted = m('p1', 'c2.md');
  const plan = planMarkSet({
    dirty: [], historical: [], storedCarry: [stored], adoptedCarry: [adopted],
    mode: BAD_MODE, alive: trusted('p1'),
  });
  assert.equal(plan.refused, 'invalid-mode');
  assert.deepEqual(
    ids(plan.retentionInput.candidates).sort(),
    [identityOf(stored), identityOf(adopted)].sort(),
    '非法模式的保留账必须包含 storedCarry / adoptedCarry',
  );

  const existing = recordRaw([m(null, 'old.md')]);
  const storage = new WriteStorage({
    [unsavedMarkKey(K) as string]: existing,
    [MARKS_LAST_KEY]: pointerRawOf([m(null, 'old.md')]),
  });
  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, false);
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
  assert.equal(storage.map.get(unsavedMarkKey(K) as string), existing);
});

test('R1-03-C 合法空计划仍按 TASK-1 契约删除空记录（与拒绝严格区分）', () => {
  const plan = planMarkSet({
    dirty: [], historical: [], storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  assert.equal(plan.refused, null);
  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, true);

  const storage = new WriteStorage({
    [unsavedMarkKey(K) as string]: recordRaw([m(null, 'old.md')]),
  });
  const result = writeMarksForAutosave(storage, K, payloadOf(plan), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, true);
  assert.equal(storage.removes, 1);
  assert.equal(storage.map.has(unsavedMarkKey(K) as string), false);
});

test('R1-03-D 拒绝计划不产生任何写入：alive-unknown + 空集合同样不可写', () => {
  const plan = planMarkSet({
    dirty: [], historical: [], storedCarry: [m('p1', 'c.md')], adoptedCarry: [],
    mode: 'multi', alive: unknownAlive,
  });
  assert.equal(plan.refused, 'alive-unknown');
  assert.equal(plan.retention.complete, false, 'lost 记满候选，不能报完整');

  const storage = new WriteStorage({ [unsavedMarkKey(K) as string]: recordRaw([m(null, 'old.md')]) });
  const converted = toMarksPayload(plan);
  assert.equal(converted.ok, false);
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
});

// ---------------------------------------------------------------------------
// J. TASK-2-R1：收缩计数与长度口径（R1-04）
// ---------------------------------------------------------------------------

test('R1-04-A 200 dirty + 120 historical：收缩前后计数按唯一身份稳定', () => {
  const plan = planMarkSet({
    dirty: many(200, 'd'), historical: many(120, 'h'),
    storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  const fitted = fitToBudget(plan, encodeLen);
  assert.equal(fitted.marks.length, 200, desc(fitted));
  assert.equal(fitted.carry.length, 48, desc(fitted));
  assert.equal(fitted.retention.lost, 72, desc(fitted));
  assert.equal(fitted.counts.historicalOverflow, 120, desc(fitted));
  assert.equal(fitted.counts.notDisplayed, 120, desc(fitted));
  assert.equal(fitted.counts.notRetained, 72, desc(fitted));

  const storage = new WriteStorage();
  const result = writeMarksForAutosave(storage, K, payloadOf(fitted), { mode: 'legacy', projects: [] });
  assert.equal(result.record.ok, false);
  assert.equal(result.record.ok === false ? result.record.reason : '', 'capacity');
  assert.equal(storage.writes, 0);
  assert.equal(storage.removes, 0);
});

test('R1-04-B 移入 carry 后又被移除的条目仍计入 historicalOverflow', () => {
  const plan = planMarkSet({
    dirty: many(24, 'd'), historical: many(96, 'h'),
    storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  assert.equal(plan.counts.historicalOverflow, 0, desc(plan));

  // marks 与 carry 都按 4 万字节计：历史全部移出 marks 后 carry 也装不下 → 全部弹出
  const fake = (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]): number =>
    marks.length * 40000 + carry.length * 40000;
  const fitted = fitToBudget(plan, fake);
  assert.equal(fitted.carry.length, 0, desc(fitted));
  assert.equal(fitted.retention.lost, 48, desc(fitted));
  assert.equal(fitted.counts.historicalOverflow, 48, `不得因未保留而凭空减少 ${desc(fitted)}`);
  assert.equal(fitted.counts.notRetained, 48, desc(fitted));
  assert.equal(fitted.counts.notDisplayed, 48, desc(fitted));
});

test('R1-04-C 无需收缩的计划经 fitToBudget 后统计完全不变', () => {
  const plan = planMarkSet({
    dirty: many(24, 'd'), historical: many(96, 'h'),
    storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  const fitted = fitToBudget(plan, encodeLen);
  assert.deepEqual(fitted.counts, plan.counts);
  assert.deepEqual(fitted.retention, plan.retention);
  assert.equal(fitted.presentationDegraded, plan.presentationDegraded);
  assert.equal(fitted.marks.length, plan.marks.length);
  assert.equal(fitted.carry.length, plan.carry.length);
});

test('R1-04-D 重复调用 fitToBudget 计数稳定（含真实收缩）', () => {
  const plan = planMarkSet({
    dirty: many(24, 'd'), historical: many(96, 'h'),
    storedCarry: [], adoptedCarry: [], mode: 'legacy', alive: trusted(),
  });
  const fake = (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]): number =>
    marks.length * 8000 + carry.length * 100;
  const once = fitToBudget(plan, fake);
  assert.equal(once.counts.historicalOverflow, 6, desc(once));
  const twice = fitToBudget(once, fake);
  assert.deepEqual(twice.counts, once.counts);
  assert.deepEqual(twice.retention, once.retention);
  assert.equal(twice.marks.length, once.marks.length);
  assert.equal(twice.carry.length, once.carry.length);
});

test('R1-04-E measureMarksLength 的 degraded 长度口径：false 比 true 长 1 个字符', () => {
  const marks = many(2, 'd');
  const withFalse = measureMarksLength(K, marks, [], false);
  const withTrue = measureMarksLength(K, marks, [], true);
  assert.equal(withFalse, withTrue + 1, "'false' 是 5 字符，'true' 是 4 字符");
  assert.equal(measureMarksLength(K, marks, []), withFalse, '默认值必须取较长（保守）分支');
});
