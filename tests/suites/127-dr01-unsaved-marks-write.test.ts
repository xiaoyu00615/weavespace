/**
 * DR01 / TASK-1B：独立存储写入层契约（无运行时接入）。
 * 全部操作使用可故障注入的 StorageLike；不依赖真实浏览器存储。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import { PERSIST_VERSION, LAST_KEY } from '../../apps/shell/src/state/workspace-persistence.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  MARKS_MOVING_CORRUPT_KEY,
  MARKS_VERSION,
  MAX_DONE,
  MAX_MOVING,
  unsavedMarkKey,
  digestOf,
  planRecordWrite,
  writeMarksRecord,
  writePointer,
  clearPointerIfOurs,
  pointerNeedsRepair,
  writeMarksForAutosave,
  deleteUnsavedMarks,
  upsertMovingEntry,
  pruneDoneTombstones,
  quarantineMoving,
  rebuildMovingFromScratch,
  repairJournal,
  readUnsavedMarks,
  readPointer,
  readMoving,
  readQuarantine,
  type UnsavedMark,
  type MovingEntry,
  type MarksPayload,
} from '../../apps/shell/src/state/unsaved-marks.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const K3 = 'c'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';
const D = digestOf([], [], false);
const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });

class WriteStorage implements StorageLike {
  readonly map = new Map<string, string>();
  reads = 0;
  writes = 0;
  removes = 0;
  readonly throwGet = new Set<string>();
  readonly throwSet = new Set<string>();
  /** TASK-3B：配额不足必须与普通异常区分（错误名 = QuotaExceededError）。 */
  readonly throwSetQuota = new Set<string>();
  readonly silentSet = new Set<string>();
  readonly silentRemove = new Set<string>();
  readonly throwGetAfterWrites = new Map<string, number>();
  readonly throwGetOnNth = new Map<string, number>();
  private readonly getCounts = new Map<string, number>();

  constructor(seed: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(seed)) this.map.set(key, value);
  }

  getItem(key: string): string | null {
    this.reads += 1;
    const nth = (this.getCounts.get(key) ?? 0) + 1;
    this.getCounts.set(key, nth);
    if (this.throwGetOnNth.get(key) === nth) throw new Error(`get #${nth} ${key}`);
    const after = this.throwGetAfterWrites.get(key);
    if (after !== undefined && this.writes + this.removes >= after) throw new Error(`post-read ${key}`);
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
    if (this.throwRemove.has(key)) throw new Error(`remove ${key}`);
    if (this.silentRemove.has(key)) return;
    this.map.delete(key);
  }
  readonly throwRemove = new Set<string>();
}

function payload(marks: UnsavedMark[], carry: UnsavedMark[] = [], degraded = false, extra: Partial<MarksPayload> = {}): MarksPayload {
  return { marks, carry, degraded, ...extra };
}

function movingJson(entries: MovingEntry[]): string {
  return JSON.stringify({ version: 1, savedAt: NOW, entries });
}

function entry(over: Partial<MovingEntry> = {}): MovingEntry {
  return {
    txn: 't1', kind: 'move', from: K, to: K2, ts: NOW,
    digest: D, attempts: 0, phase: 'planned', degraded: false, ...over,
  };
}

function pointerJson(key: string, digest = D): string {
  return JSON.stringify({ version: 1, workspaceKey: key, savedAt: NOW, digest, mode: 'multi', projects: ['p'] });
}

function recordRaw(key: string, marks: UnsavedMark[], txn: string | null = null): string {
  const digest = digestOf(marks, [], false);
  return JSON.stringify({
    version: 1, workspaceKey: key, savedAt: NOW, marks, carry: [], degraded: false,
    commit: { txn, digest },
  });
}

// ---------------------------------------------------------------------------
// A. 写入前规划
// ---------------------------------------------------------------------------

test('T1B-A1 planRecordWrite 合法计划且零写入', () => {
  const s = new WriteStorage();
  const intent = planRecordWrite(s, K, payload([m('p', 'a.md')]), { txn: null });
  assert.equal(intent.refused, null);
  assert.equal(intent.needWrite, true);
  assert.equal(intent.removal, false);
  assert.ok(intent.encoded.includes('a.md'));
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
});

test('T1B-A2 非法 workspaceKey / 路径 / txn 被规划拒绝', () => {
  const s = new WriteStorage();
  assert.notEqual(planRecordWrite(s, 'bad key', payload([m('p', 'a.md')]), { txn: null }).refused, null);
  assert.notEqual(planRecordWrite(s, K, payload([m('p', '../escape')]), { txn: null }).refused, null);
  assert.notEqual(planRecordWrite(s, K, payload([m('p', 'a.md')]), { txn: 'bad txn!' }).refused, null);
  assert.equal(s.writes, 0);
});

test('T1B-A3 容量超限被规划拒绝', () => {
  const s = new WriteStorage();
  const marks = Array.from({ length: 465 }, (_, i) => m('p', `m${i}.md`));
  const carry = Array.from({ length: 48 }, (_, i) => m('p', `c${i}.md`));
  assert.equal(planRecordWrite(s, K, payload(marks, carry), { txn: null }).refused, 'too-many');
  assert.equal(planRecordWrite(s, K, payload([], Array.from({ length: 49 }, (_, i) => m('p', `c${i}.md`))), { txn: null }).refused, 'too-many');
  assert.equal(s.writes, 0);
});

test('T1B-A4 候选记录必须通过读取侧结构校验', () => {
  const s = new WriteStorage();
  const bad = { projectId: 'p', path: 'a.md', extraFlag: true } as UnsavedMark;
  assert.equal(planRecordWrite(s, K, payload([bad]), { txn: null }).refused, 'unreadable');
  assert.equal(s.writes, 0);
});

test('T1B-A5 retention 丢失触发 capacity 拒写', () => {
  const s = new WriteStorage();
  const withLost = payload([m('p', 'a.md')], [], false, { retention: { lost: 1, complete: false } });
  const withCount = payload([m('p', 'a.md')], [], false, { counts: { notRetained: 1 } as MarksPayload['counts'] });
  assert.equal(planRecordWrite(s, K, withLost, { txn: null }).refused, 'capacity');
  assert.equal(planRecordWrite(s, K, withCount, { txn: null }).refused, 'capacity');
  assert.equal(s.writes, 0);
});

test('T1B-A6 200 条脏标签不被 MAX_MARKS 截断', () => {
  const s = new WriteStorage();
  const marks = Array.from({ length: 200 }, (_, i) => m('p', `dirty/${i}.md`));
  const intent = planRecordWrite(s, K, payload(marks), { txn: null });
  assert.equal(intent.refused, null);
  assert.equal(JSON.parse(intent.encoded).marks.length, 200);
});

// ---------------------------------------------------------------------------
// B. 记录写入
// ---------------------------------------------------------------------------

test('T1B-B1 正常写入并读回', () => {
  const s = new WriteStorage();
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null, verify: true });
  assert.equal(r.ok, true);
  const stored = readUnsavedMarks(s, K);
  assert.equal(stored.kind, 'present');
  assert.equal(stored.commit?.txn, null);
  assert.equal(r.wroteRecord, true);
});

test('T1B-B2 同字节幂等跳过实际写入', () => {
  const first = new WriteStorage();
  writeMarksRecord(first, K, payload([m('p', 'a.md')]), { txn: null });
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: first.map.get(unsavedMarkKey(K)!)! });
  const before = s.writes;
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null });
  assert.equal(r.ok, true);
  assert.equal(r.wroteRecord, false);
  assert.equal(s.writes, before);
});

test('T1B-B3 同内容不同 txn 写入新提交身份', () => {
  const first = new WriteStorage();
  writeMarksRecord(first, K, payload([m('p', 'a.md')]), { txn: 't1' });
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: first.map.get(unsavedMarkKey(K)!)! });
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: 't2', verify: true });
  assert.equal(r.ok, true);
  assert.equal(readUnsavedMarks(s, K).commit?.txn, 't2');
  assert.equal(r.wroteRecord, true);
});

test('T1B-B4 setItem 抛异常返回失败', () => {
  const s = new WriteStorage();
  s.throwSet.add(unsavedMarkKey(K)!);
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unavailable');
  assert.equal(s.map.has(unsavedMarkKey(K)!), false);
});

test('T1B-B4b setItem 抛 QuotaExceededError → quota，且旧记录逐字节不变', () => {
  const old = recordRaw(K, [m('p', 'old.md')]);
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: old });
  s.throwSetQuota.add(unsavedMarkKey(K)!);
  const r = writeMarksRecord(s, K, payload([m('p', 'new.md')]), { txn: null });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'quota', '配额不足不得笼统报成 unavailable');
  assert.equal(r.wroteRecord, false, '失败的 setItem 不得声称写入成功');
  assert.equal(r.removed, false);
  assert.equal(s.map.get(unsavedMarkKey(K)!), old, '旧记录必须保持原样');
  assert.equal(readUnsavedMarks(s, K).marks[0].path, 'old.md');
});

test('T1B-B4c 普通异常仍是 unavailable（与 quota 互不串味）', () => {
  const old = recordRaw(K, [m('p', 'old.md')]);
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: old });
  s.throwSet.add(unsavedMarkKey(K)!);
  const r = writeMarksRecord(s, K, payload([m('p', 'new.md')]), { txn: null });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unavailable');
  assert.equal(s.map.get(unsavedMarkKey(K)!), old);
});


test('T1B-B5 setItem 静默失败 → verify-failed 且不得声称字节未变', () => {
  const s = new WriteStorage();
  s.silentSet.add(unsavedMarkKey(K)!);
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null, verify: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'verify-failed');
  assert.equal(r.wroteRecord, true);
});

test('T1B-B6 写后读回抛异常 → verify-failed', () => {
  const s = new WriteStorage();
  s.throwGetAfterWrites.set(unsavedMarkKey(K)!, 1);
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null, verify: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'verify-failed');
});

test('T1B-B7 写后内容被覆盖 → verify-failed', () => {
  const s = new WriteStorage();
  const originalSet = s.setItem.bind(s);
  s.setItem = (key: string, value: string) => {
    originalSet(key, value);
    if (key === unsavedMarkKey(K)) s.map.set(key, recordRaw(K, [m('p', 'other.md')]));
  };
  const r = writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: 't1', verify: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'verify-failed');
});

test('T1B-B8 200 条 marks 写入成功', () => {
  const s = new WriteStorage();
  const marks = Array.from({ length: 200 }, (_, i) => m('p', `d${i}.md`));
  assert.equal(writeMarksRecord(s, K, payload(marks), { txn: null }).ok, true);
});

test('T1B-B9 空集合删除与 keepEmpty 证据', () => {
  const seeded = recordRaw(K, [m('p', 'a.md')]);
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: seeded });
  const removed = writeMarksRecord(s, K, payload([]), { txn: null, verify: true });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  assert.equal(s.map.has(unsavedMarkKey(K)!), false);

  const s2 = new WriteStorage({ [unsavedMarkKey(K)!]: seeded });
  const kept = writeMarksRecord(s2, K, payload([]), { txn: 't1', keepEmpty: true, verify: true });
  assert.equal(kept.ok, true);
  assert.equal(kept.removed, false);
  assert.equal(readUnsavedMarks(s2, K).kind, 'present');
});

test('T1B-B10 记录写入不修改指针与日志键', () => {
  const s = new WriteStorage({
    [MARKS_LAST_KEY]: pointerJson(K),
    [MARKS_MOVING_KEY]: movingJson([]),
  });
  const pointerBefore = s.map.get(MARKS_LAST_KEY);
  const movingBefore = s.map.get(MARKS_MOVING_KEY);
  writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null });
  assert.equal(s.map.get(MARKS_LAST_KEY), pointerBefore);
  assert.equal(s.map.get(MARKS_MOVING_KEY), movingBefore);
});

// ---------------------------------------------------------------------------
// C. 指针
// ---------------------------------------------------------------------------

test('T1B-C1 正常指针写入并读回', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')], 't1') });
  const digest = digestOf([m('p', 'a.md')], [], false);
  assert.equal(writePointer(s, K, digest, { mode: 'multi', projects: ['p'] }), true);
  const p = readPointer(s);
  assert.equal(p.kind, 'present');
  assert.equal(p.kind === 'present' ? p.digest : '', digest);
});

test('T1B-C2 目标不存在 / digest 不匹配时拒绝写指针', () => {
  const empty = new WriteStorage();
  assert.equal(writePointer(empty, K, D), false);
  assert.equal(empty.writes, 0);
  const wrong = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  assert.equal(writePointer(wrong, K, '0000000000000000'), false);
  assert.equal(wrong.writes, 0);
});

test('T1B-C3 指针静默写入失败 / 读回失败返回 false', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  s.silentSet.add(MARKS_LAST_KEY);
  assert.equal(writePointer(s, K, D), false);
  const s2 = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  s2.throwGetAfterWrites.set(MARKS_LAST_KEY, 1);
  assert.equal(writePointer(s2, K, D), false);
});

test('T1B-C4 清理自己的指针并读回', () => {
  const s = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K) });
  assert.equal(clearPointerIfOurs(s, K), true);
  assert.equal(readPointer(s).kind, 'absent');
});

test('T1B-C5 不清理其他工作区的指针；记录不可读也不推断', () => {
  const s = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K2) });
  assert.equal(clearPointerIfOurs(s, K), false);
  assert.equal(s.removes, 0);
  const s2 = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K) });
  s2.throwGet.add(unsavedMarkKey(K)!);
  assert.equal(clearPointerIfOurs(s2, K), false);
  assert.equal(s2.removes, 0);
});

test('T1B-C6 未知版本指针不可覆盖不可删除', () => {
  const raw = JSON.stringify({ ...JSON.parse(pointerJson(K)), version: 99 });
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
    [MARKS_LAST_KEY]: raw,
  });
  assert.equal(writePointer(s, K, D), false);
  assert.equal(clearPointerIfOurs(s, K), false);
  assert.equal(s.map.get(MARKS_LAST_KEY), raw);
});

test('T1B-C7 pointerNeedsRepair 三态且无副作用', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  assert.equal(pointerNeedsRepair(s, K), 'repair');
  writePointer(s, K, digestOf([m('p', 'a.md')], [], false));
  assert.equal(pointerNeedsRepair(s, K), 'ok');
  const before = s.writes;
  assert.equal(pointerNeedsRepair(s, K), 'ok');
  assert.equal(s.writes, before);
  const s2 = new WriteStorage();
  s2.throwGet.add(unsavedMarkKey(K)!);
  assert.equal(pointerNeedsRepair(s2, K), 'unknown');
});

// ---------------------------------------------------------------------------
// D. 组合写入
// ---------------------------------------------------------------------------

function autosaveSeed(marks: UnsavedMark[], pointerKey: string | null, digest = D): WriteStorage {
  const seed: Record<string, string> = {};
  if (marks.length > 0 || pointerKey !== null) seed[unsavedMarkKey(K)!] = recordRaw(K, marks);
  if (pointerKey !== null) seed[MARKS_LAST_KEY] = pointerJson(pointerKey, digest);
  return new WriteStorage(seed);
}

test('T1B-D1 内容不变且指针正确 → 零写入', () => {
  const marks = [m('p', 'a.md')];
  const s = autosaveSeed(marks, K, digestOf(marks, [], false));
  const r = writeMarksForAutosave(s, K, payload(marks));
  assert.equal(r.record.ok, true);
  assert.equal(r.pointer, 'untouched');
  assert.equal(r.pointerWrites, 0);
  assert.equal(s.writes, 0);
});

test('T1B-D2 内容变化且指针正确 → 更新指针', () => {
  const marks = [m('p', 'a.md')];
  const s = autosaveSeed(marks, K, digestOf(marks, [], false));
  const next = [m('p', 'b.md')];
  const r = writeMarksForAutosave(s, K, payload(next));
  assert.equal(r.record.ok, true);
  assert.equal(r.pointer, 'repaired');
  assert.equal(readPointer(s).kind === 'present' ? (readPointer(s) as { digest: string }).digest : '', digestOf(next, [], false));
});

test('T1B-D3 指针过期时先写记录，再按新 digest 修复', () => {
  const marks = [m('p', 'a.md')];
  const s = autosaveSeed(marks, K, '0000000000000000');
  const r = writeMarksForAutosave(s, K, payload(marks));
  assert.equal(r.pointer, 'repaired');
  assert.equal(r.pointerWrites, 1); // 本轮裁决：不预修复
});

test('T1B-D4 指针指向其他 key，非空计划可更新', () => {
  const s = autosaveSeed([m('p', 'a.md')], K2);
  const r = writeMarksForAutosave(s, K, payload([m('p', 'b.md')]));
  assert.equal(r.pointer, 'repaired');
  assert.equal(readPointer(s).kind === 'present' ? (readPointer(s) as { workspaceKey: string }).workspaceKey : '', K);
});

test('T1B-D5 空计划 + 指针指向其他 key → 零指针写入', () => {
  const s = autosaveSeed([m('p', 'a.md')], K2);
  const before = s.map.get(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([]));
  assert.equal(r.pointerWrites, 0);
  assert.equal(s.map.get(MARKS_LAST_KEY), before);
});

test('T1B-D6 记录不存在 + 悬空指针 + 空计划 → 清除指针', () => {
  const s = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K) });
  const r = writeMarksForAutosave(s, K, payload([]));
  assert.equal(r.pointer, 'cleared');
  assert.equal(readPointer(s).kind, 'absent');
});

test('T1B-D7 指针写失败时保留已验证的新记录', () => {
  const marks = [m('p', 'a.md')];
  const s = autosaveSeed(marks, K, digestOf(marks, [], false));
  s.silentSet.add(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([m('p', 'b.md')]));
  assert.equal(r.record.ok, true);
  assert.equal(r.pointer, 'failed');
  assert.equal(readUnsavedMarks(s, K).kind, 'present');
});

test('T1B-D8 记录写失败 → 指针零写入（不预修复）', () => {
  const s = autosaveSeed([m('p', 'a.md')], K, '0000000000000000');
  s.throwSet.add(unsavedMarkKey(K)!);
  const before = s.map.get(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([m('p', 'b.md')]));
  assert.equal(r.record.ok, false);
  assert.equal(r.pointerWrites, 0);
  assert.equal(s.map.get(MARKS_LAST_KEY), before);
});

test('T1B-D9 指针读取失败 → 零写入', () => {
  const s = autosaveSeed([m('p', 'a.md')], K);
  s.throwGet.add(MARKS_LAST_KEY);
  const before = s.map.get(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([m('p', 'b.md')]));
  assert.equal(r.record.ok, false);
  assert.equal(r.pointerWrites, 0);
  assert.equal(s.map.get(MARKS_LAST_KEY), before);
});

// ---------------------------------------------------------------------------
// E. 迁移日志
// ---------------------------------------------------------------------------

test('T1B-E1 新事务登记与读回', () => {
  const s = new WriteStorage();
  assert.equal(upsertMovingEntry(s, entry()), true);
  const r = readMoving(s);
  assert.equal(r.kind === 'present' ? r.entries.length : 0, 1);
});

test('T1B-E2 同 txn 重试只更新计划字段', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([entry()]) });
  assert.equal(upsertMovingEntry(s, entry({ digest: '1111111111111111', attempts: 1, phase: 'planned' })), true);
  const r = readMoving(s);
  assert.equal(r.kind === 'present' ? r.entries[0].attempts : -1, 1);
  assert.equal(r.kind === 'present' ? r.entries[0].digest : '', '1111111111111111');
});

test('T1B-E3 已完成历史与新周期共存', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([entry({ txn: 'old', phase: 'done' })]) });
  assert.equal(upsertMovingEntry(s, entry({ txn: 'new' })), true);
  const r = readMoving(s);
  assert.equal(r.kind === 'present' ? r.entries.length : 0, 2);
});

test('T1B-E4 同一 txn 不得修改 from / to / kind', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([entry()]) });
  assert.equal(upsertMovingEntry(s, entry({ to: K3 })), false);
  assert.equal(readMoving(s).kind === 'present' ? (readMoving(s) as { entries: MovingEntry[] }).entries[0].to : '', K2);
});

test('T1B-E5 日志满且无安全空间时拒写', () => {
  const entries = Array.from({ length: MAX_MOVING }, (_, i) => entry({ txn: `t${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e') }));
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson(entries) });
  const before = s.map.get(MARKS_MOVING_KEY);
  assert.equal(upsertMovingEntry(s, entry({ txn: 'extra' })), false);
  assert.equal(s.map.get(MARKS_MOVING_KEY), before);
});

test('T1B-E6 pruneDoneTombstones 保留最近 12 条全局预算', () => {
  const done = Array.from({ length: MAX_DONE + 2 }, (_, i) => entry({
    txn: `d${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e'),
    phase: 'done', ts: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
  }));
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson(done.slice(0, MAX_MOVING)) });
  assert.equal(pruneDoneTombstones(s), 2);
  const r = readMoving(s);
  assert.equal(r.kind === 'present' ? r.entries.length : 0, MAX_DONE);
});

test('T1B-E7 blocked 与待办事务不被淘汰', () => {
  const blocked = entry({ txn: 'blocked-1', from: K3, to: K, phase: 'blocked' });
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([blocked]) });
  assert.equal(pruneDoneTombstones(s), 0);
  const r = readMoving(s);
  assert.equal(r.kind === 'present' ? r.entries.length : 0, 1);
});

test('T1B-E8 日志写后读回不符返回 false', () => {
  const s = new WriteStorage();
  const original = s.setItem.bind(s);
  s.setItem = (key: string, value: string) => {
    original(key, value);
    if (key === MARKS_MOVING_KEY) s.map.set(key, movingJson([]));
  };
  assert.equal(upsertMovingEntry(s, entry()), false);
});

test('T1B-E9 已完成事务不可重新当作新事务', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([entry({ txn: 'finished', phase: 'done' })]) });
  assert.equal(upsertMovingEntry(s, entry({ txn: 'finished', phase: 'planned' })), false);
});

test('T1B-E10 日志 setItem 抛异常返回 false', () => {
  const s = new WriteStorage();
  s.throwSet.add(MARKS_MOVING_KEY);
  assert.equal(upsertMovingEntry(s, entry()), false);
});

// ---------------------------------------------------------------------------
// F. 日志隔离
// ---------------------------------------------------------------------------

test('T1B-F1 旁置成功并逐字节读回', () => {
  const s = new WriteStorage();
  const r = quarantineMoving(s, '{broken');
  assert.equal(r.ok, true);
  assert.equal(s.map.get(MARKS_MOVING_CORRUPT_KEY), '{broken');
});

test('T1B-F2 旁置写失败 / 读失败返回明确失败', () => {
  const s = new WriteStorage();
  s.throwSet.add(MARKS_MOVING_CORRUPT_KEY);
  assert.equal(quarantineMoving(s, 'x').ok, false);
  const s2 = new WriteStorage();
  s2.silentSet.add(MARKS_MOVING_CORRUPT_KEY);
  assert.equal(quarantineMoving(s2, 'x').ok, false);
});

test('T1B-F3 重建读回失败返回 verify-failed', () => {
  const s = new WriteStorage({
    [MARKS_MOVING_KEY]: '{broken',
    [MARKS_MOVING_CORRUPT_KEY]: '{broken',
  });
  s.throwGetAfterWrites.set(MARKS_MOVING_KEY, 1);
  const r = rebuildMovingFromScratch(s, '{broken');
  assert.equal(r.ok, false);
  assert.equal(r.ok === false ? r.reason : '', 'verify-failed');
});

test('T1B-F4 已有相同旁置原文幂等；不同原文冲突且不重建', () => {
  const same = new WriteStorage({ [MARKS_MOVING_CORRUPT_KEY]: 'raw' });
  const r1 = quarantineMoving(same, 'raw');
  assert.equal(r1.ok, true);
  assert.equal(r1.ok === true ? r1.existing : false, true);
  const diff = new WriteStorage({ [MARKS_MOVING_CORRUPT_KEY]: 'first', [MARKS_MOVING_KEY]: 'second' });
  const r2 = repairJournal(diff, 'second');
  assert.equal(r2.ok, false);
  assert.equal(diff.map.get(MARKS_MOVING_CORRUPT_KEY), 'first');
  assert.equal(diff.map.get(MARKS_MOVING_KEY), 'second');
});

test('T1B-F5 repairJournal 成功后新建实例仍识别隔离', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken' });
  const r = repairJournal(s, '{broken');
  assert.equal(r.ok, true);
  const s2 = new WriteStorage(Object.fromEntries(s.map));
  assert.equal(readQuarantine(s2).kind, 'present');
  assert.equal(readMoving(s2).kind, 'present');
});

test('T1B-F6 隔离状态读取失败 → repairJournal 零写入', () => {
  const s = new WriteStorage();
  s.throwGet.add(MARKS_MOVING_CORRUPT_KEY);
  const r = repairJournal(s, 'raw');
  assert.equal(r.ok, false);
  assert.equal(s.writes, 0);
});

test('T1B-F7 隔离期禁止普通记录写入、指针修改与删除', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
    [MARKS_LAST_KEY]: pointerJson(K),
    [MARKS_MOVING_CORRUPT_KEY]: 'raw',
  });
  const recBefore = s.map.get(unsavedMarkKey(K)!);
  const ptrBefore = s.map.get(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([]));
  assert.equal(r.record.ok, false);
  assert.equal(r.pointerWrites, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), recBefore);
  assert.equal(s.map.get(MARKS_LAST_KEY), ptrBefore);
  assert.equal(writePointer(s, K, D), false);
  assert.equal(clearPointerIfOurs(s, K), false);
  assert.equal(deleteUnsavedMarks(s, K, { digest: digestOf([m('p', 'a.md')], [], false), txn: null }), false);
  assert.equal(s.removes, 0);
});

test('T1B-F9 隔离状态读取不可知 → 普通写入零写入', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  s.throwGet.add(MARKS_MOVING_CORRUPT_KEY);
  const before = s.map.get(unsavedMarkKey(K)!);
  assert.equal(writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: null }).ok, false);
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
});

test('T1B-F8 空日志不自动解除隔离', () => {
  const s = new WriteStorage({ [MARKS_MOVING_CORRUPT_KEY]: 'raw', [MARKS_MOVING_KEY]: 'raw' });
  assert.equal(repairJournal(s, 'raw').ok, true);
  assert.equal(readQuarantine(s).kind, 'present');
  assert.equal(writeMarksRecord(s, K, payload([m('p', 'a.md')]), { txn: null }).ok, false);
});

// ---------------------------------------------------------------------------
// G. 事务保护
// ---------------------------------------------------------------------------

test('T1B-G1 当前 key 是未完成事务来源 → 拒写', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
    [MARKS_MOVING_KEY]: movingJson([entry({ txn: 'mv1', from: K, to: K2, phase: 'planned' })]),
  });
  const before = s.map.get(unsavedMarkKey(K)!);
  assert.equal(writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: null }).ok, false);
  assert.equal(s.map.get(unsavedMarkKey(K)!), before);
});

test('T1B-G2 当前 key 是未完成事务目标且无匹配 txn → 拒写', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K2)!]: recordRaw(K2, [m('p', 'a.md')]),
    [MARKS_MOVING_KEY]: movingJson([entry({ txn: 'mv1', from: K, to: K2, phase: 'planned' })]),
  });
  assert.equal(writeMarksRecord(s, K2, payload([m('p', 'b.md')]), { txn: null }).ok, false);
  assert.equal(writeMarksRecord(s, K2, payload([m('p', 'b.md')]), { txn: 'other' }).ok, false);
});

test('T1B-G3 匹配事务的目标写入被允许且不删除来源', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
    [MARKS_MOVING_KEY]: movingJson([entry({ txn: 'mv1', from: K, to: K2, phase: 'planned' })]),
  });
  const sourceBefore = s.map.get(unsavedMarkKey(K)!);
  const r = writeMarksRecord(s, K2, payload([m('p', 'a.md')]), { txn: 'mv1', verify: true });
  assert.equal(r.ok, true);
  assert.equal(s.map.get(unsavedMarkKey(K)!), sourceBefore);
});

test('T1B-G4 deleteUnsavedMarks 必须具备预期证据并读回', () => {
  const raw = recordRaw(K, [m('p', 'a.md')], 't1');
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: raw });
  assert.equal(deleteUnsavedMarks(s, K, { digest: '0000000000000000', txn: 't1' }), false);
  assert.equal(deleteUnsavedMarks(s, K, { digest: digestOf([m('p', 'a.md')], [], false), txn: 't2' }), false);
  assert.equal(deleteUnsavedMarks(s, K, { digest: digestOf([m('p', 'a.md')], [], false), txn: 't1' }), true);
  assert.equal(readUnsavedMarks(s, K).kind, 'absent');
});

// ---------------------------------------------------------------------------
// H. 命名空间保护
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// TASK-1B-R1 红测
// ---------------------------------------------------------------------------

test('R1-01-1 日志第二次读取失败时不得放行来源冲突', () => {
  const badLog = movingJson([entry({ txn: 'mv1', from: K, to: K2, phase: 'planned' })]);
  const record = recordRaw(K, [m('p', 'a.md')]);
  const pointer = pointerJson(K, digestOf([m('p', 'a.md')], [], false));
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: record,
    [MARKS_MOVING_KEY]: badLog,
    [MARKS_LAST_KEY]: pointer,
  });
  s.throwGetOnNth.set(MARKS_MOVING_KEY, 2);
  let result: ReturnType<typeof writeMarksRecord> | undefined;
  assert.doesNotThrow(() => { result = writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: null }); });
  assert.equal(result?.ok, false);
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
  assert.equal(s.map.get(unsavedMarkKey(K)!), record);
  assert.equal(s.map.get(MARKS_MOVING_KEY), badLog);
  assert.equal(s.map.get(MARKS_LAST_KEY), pointer);
});

test('R1-01-2 首次日志读取失败 → 拒写且零副作用', () => {
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) });
  s.throwGetOnNth.set(MARKS_MOVING_KEY, 1);
  const r = writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: null });
  assert.equal(r.ok, false);
  assert.equal(s.writes, 0);
});

test('R1-01-3 invalid 日志不得解释为无事务冲突', () => {
  const record = recordRaw(K, [m('p', 'a.md')]);
  const s = new WriteStorage({ [unsavedMarkKey(K)!]: record, [MARKS_MOVING_KEY]: '{broken' });
  const r = writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: null });
  assert.equal(r.ok, false);
  assert.equal(s.map.get(unsavedMarkKey(K)!), record);
  assert.equal(s.writes, 0);
});

// ---- R1-02 日志修复权限 ----

test('R1-02-1 absent / present / version / unavailable 日志均不得修复', () => {
  const absent = new WriteStorage();
  assert.equal(repairJournal(absent, '{broken').ok, false);
  assert.equal(absent.writes, 0);

  const present = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([]) });
  assert.equal(repairJournal(present, '{broken').ok, false);
  assert.equal(present.map.get(MARKS_MOVING_KEY), movingJson([]));

  const future = JSON.stringify({ version: 99, savedAt: NOW, entries: [] });
  const v = new WriteStorage({ [MARKS_MOVING_KEY]: future });
  assert.equal(repairJournal(v, future).ok, false);
  assert.equal(v.map.get(MARKS_MOVING_KEY), future);

  const unreadable = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken' });
  unreadable.throwGet.add(MARKS_MOVING_KEY);
  assert.equal(repairJournal(unreadable, '{broken').ok, false);
  assert.equal(unreadable.writes, 0);
});

test('R1-02-2 传入原文与当前损坏日志不一致 → 拒绝修复', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken-a' });
  const r = repairJournal(s, '{broken-b');
  assert.equal(r.ok, false);
  assert.equal(s.map.get(MARKS_MOVING_KEY), '{broken-a');
  assert.equal(s.writes, 0);
});

test('R1-02-3 无旁置样本时禁止直接重建', () => {
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken' });
  const r = rebuildMovingFromScratch(s, '{broken');
  assert.equal(r.ok, false);
  assert.equal(s.map.get(MARKS_MOVING_KEY), '{broken');
  assert.equal(s.writes, 0);
});

test('R1-02-4 重建写入异常与读回失败返回真实阶段', () => {
  const writeFail = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken', [MARKS_MOVING_CORRUPT_KEY]: '{broken' });
  writeFail.throwSet.add(MARKS_MOVING_KEY);
  const a = repairJournal(writeFail, '{broken');
  assert.equal(a.ok, false);
  assert.equal(a.ok === false ? a.stage : '', 'write');
  assert.equal(a.ok === false ? a.reason : '', 'unavailable');

  const verifyFail = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken', [MARKS_MOVING_CORRUPT_KEY]: '{broken' });
  verifyFail.silentSet.add(MARKS_MOVING_KEY);
  const b = repairJournal(verifyFail, '{broken');
  assert.equal(b.ok, false);
  assert.equal(b.ok === false ? b.stage : '', 'verify');
  assert.equal(b.ok === false ? b.reason : '', 'verify-failed');
});

test('R1-02-5 旁置样本写后读回不一致 → 不得重建', () => {
  const base = new WriteStorage({ [MARKS_MOVING_KEY]: '{broken' });
  let corruptReads = 0;
  const s: StorageLike = {
    getItem: (key) => {
      if (key === MARKS_MOVING_CORRUPT_KEY) {
        corruptReads += 1;
        return corruptReads >= 3 ? 'changed' : base.getItem(key);
      }
      return base.getItem(key);
    },
    setItem: (key, value) => base.setItem(key, value),
    removeItem: (key) => base.removeItem(key),
  };
  const r = repairJournal(s, '{broken');
  assert.equal(r.ok, false);
  assert.equal(base.map.get(MARKS_MOVING_KEY), '{broken');
});

// ---- R1-03 裁剪完整性 ----

test('R1-03-1 隔离期超过 12 条 done 仍零写入', () => {
  const done = Array.from({ length: 14 }, (_, i) => entry({
    txn: `d${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e'), phase: 'done',
  }));
  const raw = movingJson(done);
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: raw, [MARKS_MOVING_CORRUPT_KEY]: 'sample' });
  assert.equal(pruneDoneTombstones(s), 0);
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(MARKS_MOVING_KEY), raw);
});

test('R1-03-2 隔离状态读取失败时裁剪零写入', () => {
  const done = Array.from({ length: 14 }, (_, i) => entry({
    txn: `d${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e'), phase: 'done',
  }));
  const raw = movingJson(done);
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: raw });
  s.throwGet.add(MARKS_MOVING_CORRUPT_KEY);
  assert.equal(pruneDoneTombstones(s), 0);
  assert.equal(s.writes, 0);
  assert.equal(s.map.get(MARKS_MOVING_KEY), raw);
});

test('R1-03-3 同数量不同内容的合法日志替换不得返回裁剪成功', () => {
  const done = Array.from({ length: 14 }, (_, i) => entry({
    txn: `d${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e'), phase: 'done',
  }));
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson(done) });
  const original = s.setItem.bind(s);
  s.setItem = (key: string, value: string) => {
    if (key === MARKS_MOVING_KEY) {
      const replacement = Array.from({ length: 12 }, (_, i) => entry({
        txn: `x${i}`, from: `${i}`.padStart(64, 'a'), to: `${i}`.padStart(64, 'b'), phase: 'done',
      }));
      original(key, movingJson(replacement));
      return;
    }
    original(key, value);
  };
  assert.equal(pruneDoneTombstones(s), 0);
});

test('R1-03-4 superseded 优先于 done 被淘汰', () => {
  const done = Array.from({ length: 15 }, (_, i) => entry({
    txn: `d${i}`, from: `${i}`.padStart(64, 'f'), to: `${i}`.padStart(64, 'e'), phase: 'done',
    ts: new Date(Date.UTC(2020, 0, i + 1)).toISOString(),
  }));
  const superseded = entry({
    txn: 'sup', from: K3, to: K, phase: 'superseded', ts: new Date(Date.UTC(2030, 0, 1)).toISOString(),
  });
  const s = new WriteStorage({ [MARKS_MOVING_KEY]: movingJson([...done, superseded]) });
  assert.equal(upsertMovingEntry(s, entry({ txn: 'fresh', from: K, to: K2 })), true);
  const result = readMoving(s);
  assert.equal(result.kind, 'present');
  assert.equal(result.kind === 'present' ? result.entries.some((e) => e.txn === 'sup') : true, false);
  assert.equal(result.kind === 'present' ? result.entries.some((e) => e.txn === 'fresh') : false, true);
});

// ---- R1-04 空集合与指针真实化 ----

test('R1-04-1 removeItem 抛异常 / 静默失败分别返回失败', () => {
  const seed = { [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]) };
  const thrown = new WriteStorage(seed);
  thrown.throwRemove.add(unsavedMarkKey(K)!);
  const a = writeMarksRecord(thrown, K, payload([]), { txn: null, verify: true });
  assert.equal(a.ok, false);
  assert.equal(a.removed, false);

  const silent = new WriteStorage(seed);
  silent.silentRemove.add(unsavedMarkKey(K)!);
  const b = writeMarksRecord(silent, K, payload([]), { txn: null, verify: true });
  assert.equal(b.ok, false);
  assert.equal(b.reason, 'delete-unconfirmed');
});

test('R1-04-2 可写 invalid 空集合执行真实删除；不可写 invalid 继续拒绝', () => {
  const corrupt = JSON.parse(recordRaw(K, [m('p', 'a.md')]));
  delete corrupt.commit;
  const writable = new WriteStorage({ [unsavedMarkKey(K)!]: JSON.stringify(corrupt) });
  const a = writeMarksRecord(writable, K, payload([]), { txn: null, verify: true });
  assert.equal(a.ok, true);
  assert.equal(a.removed, true);
  assert.equal(readUnsavedMarks(writable, K).kind, 'absent');

  const future = JSON.stringify({ ...JSON.parse(recordRaw(K, [m('p', 'a.md')])), version: 99 });
  const locked = new WriteStorage({ [unsavedMarkKey(K)!]: future });
  assert.equal(writeMarksRecord(locked, K, payload([]), { txn: null }).ok, false);
  assert.equal(locked.map.get(unsavedMarkKey(K)!), future);
});

test('R1-04-3 自己的指针清除失败 → pointer:failed；下一轮恢复', () => {
  const s = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K) });
  s.silentRemove.add(MARKS_LAST_KEY);
  const first = writeMarksForAutosave(s, K, payload([]));
  assert.equal(first.record.ok, true);
  assert.equal(first.pointer, 'failed');

  s.silentRemove.delete(MARKS_LAST_KEY);
  const second = writeMarksForAutosave(s, K, payload([]));
  assert.equal(second.pointer, 'cleared');
  assert.equal(readPointer(s).kind, 'absent');
});

test('R1-04-5 指针清除后读回失败 → pointer:failed', () => {
  const s = new WriteStorage({ [MARKS_LAST_KEY]: pointerJson(K) });
  s.throwGetOnNth.set(MARKS_LAST_KEY, 3);
  const r = writeMarksForAutosave(s, K, payload([]));
  assert.equal(r.pointer, 'failed');
});

test('R1-04-4 指针指向其他工作区时不得触碰', () => {
  const s = new WriteStorage({
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
    [MARKS_LAST_KEY]: pointerJson(K2),
  });
  const before = s.map.get(MARKS_LAST_KEY);
  const r = writeMarksForAutosave(s, K, payload([]));
  assert.equal(r.pointer, 'untouched');
  assert.equal(s.map.get(MARKS_LAST_KEY), before);
});

test('T1B-H1 所有写入不修改 V1 记录键、LAST_KEY 与无关键', () => {
  const v1Key = 'ws:workspace:v1:record';
  const seed: Record<string, string> = {
    [v1Key]: 'v1-raw',
    [LAST_KEY]: 'last-raw',
    ['unrelated']: 'keep',
    [unsavedMarkKey(K)!]: recordRaw(K, [m('p', 'a.md')]),
  };
  const s = new WriteStorage(seed);
  writeMarksRecord(s, K, payload([m('p', 'b.md')]), { txn: 't1' });
  writePointer(s, K, digestOf([m('p', 'b.md')], [], false));
  upsertMovingEntry(s, entry());
  assert.equal(s.map.get(v1Key), 'v1-raw');
  assert.equal(s.map.get(LAST_KEY), 'last-raw');
  assert.equal(s.map.get('unrelated'), 'keep');
  assert.equal(PERSIST_VERSION, 1);
  assert.equal(MARKS_VERSION, 1);
});
