/**
 * DR01 / TASK-1A：独立未保存标记存储基础契约。
 *
 * 本套件只测纯读取、指纹、纯序列化、容量分类与隔离只读识别。
 * 不触碰任何运行时调用链，不执行真实存储写入。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import { PERSIST_VERSION, LAST_KEY } from '../../apps/shell/src/state/workspace-persistence.ts';
import {
  MARKS_PREFIX,
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  MARKS_MOVING_CORRUPT_KEY,
  MARKS_VERSION,
  MAX_HINTS,
  MAX_MARKS,
  MAX_CARRY,
  MAX_MARK_ENTRIES,
  MAX_MARKS_LENGTH,
  unsavedMarkKey,
  identityOf,
  digestOf,
  hasForbiddenKey,
  buildRecord,
  classifyCapacity,
  readUnsavedMarks,
  readPointer,
  readMoving,
  readQuarantine,
  createMarksReader,
  type UnsavedMark,
  type MarksRead,
} from '../../apps/shell/src/state/unsaved-marks.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const FIXED_NOW = '2026-12-01T09:00:00.000Z';
const now = () => FIXED_NOW;

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  reads = 0;
  writes = 0;
  removes = 0;
  readonly throwing = new Set<string>();

  getItem(key: string): string | null {
    this.reads += 1;
    if (this.throwing.has(key)) throw new Error(`getItem(${key}) failed`);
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

function store(seed: Record<string, string> = {}): MemoryStorage {
  const s = new MemoryStorage();
  for (const [k, v] of Object.entries(seed)) s.map.set(k, v);
  return s;
}

const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });

function recordJson(options: {
  workspaceKey?: string;
  marks?: UnsavedMark[];
  carry?: UnsavedMark[];
  degraded?: boolean;
  txn?: string | null;
  digest?: string;
  savedAt?: string;
  version?: number;
} = {}): string {
  const marks = options.marks ?? [m('p', 'a.md')];
  const carry = options.carry ?? [];
  const degraded = options.degraded ?? false;
  const digest = options.digest ?? digestOf(marks, carry, degraded);
  return JSON.stringify({
    version: options.version ?? MARKS_VERSION,
    workspaceKey: options.workspaceKey ?? K,
    savedAt: options.savedAt ?? FIXED_NOW,
    marks,
    carry,
    degraded,
    commit: { txn: options.txn ?? null, digest },
  });
}

function plan(marks: UnsavedMark[], carry: UnsavedMark[] = [], degraded = false) {
  return { marks, carry, presentationDegraded: degraded };
}

// ---------------------------------------------------------------------------
// A. 键与版本
// ---------------------------------------------------------------------------

test('DR01-A1 有效 workspaceKey 生成独立记录键', () => {
  assert.equal(unsavedMarkKey(K), `${MARKS_PREFIX}${K}`);
  assert.equal(MARKS_LAST_KEY, `${MARKS_PREFIX}last`);
  assert.equal(MARKS_MOVING_KEY, `${MARKS_PREFIX}moving`);
  assert.equal(MARKS_MOVING_CORRUPT_KEY, `${MARKS_PREFIX}moving:corrupt`);
  assert.notEqual(unsavedMarkKey(K), MARKS_LAST_KEY);
  assert.notEqual(unsavedMarkKey(K), MARKS_MOVING_KEY);
  assert.notEqual(unsavedMarkKey(K), MARKS_MOVING_CORRUPT_KEY);
  assert.notEqual(MARKS_LAST_KEY, LAST_KEY);
});

test('DR01-A2 空值与非法 key 不生成有效数据键', () => {
  assert.equal(unsavedMarkKey(''), null);
  assert.equal(unsavedMarkKey('last'), null);
  assert.equal(unsavedMarkKey('moving'), null);
  assert.equal(unsavedMarkKey('../'.repeat(12)), null);
  assert.equal(unsavedMarkKey('a'.repeat(129)), null);
  assert.equal(unsavedMarkKey(42 as unknown as string), null);
});

test('DR01-A3 非法 key 的读取不触碰存储', () => {
  const s = store();
  const r = readUnsavedMarks(s, 'bad key');
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'identity');
  assert.equal(r.writable, false);
  assert.equal(r.raw, null);
  assert.equal(s.reads, 0);
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
});

test('DR01-A4 独立版本常量，真实 PERSIST_VERSION 不被改写', () => {
  assert.equal(MARKS_VERSION, 1);
  assert.equal(PERSIST_VERSION, 1);
});

test('DR01-A5 未来版本标识为不可写 invalid', () => {
  const s = store({ [unsavedMarkKey(K)!]: recordJson({ version: 2 }) });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'version');
  assert.equal(r.writable, false);
  assert.equal(r.corrupt, false);
  assert.ok(r.raw);
});

test('DR01-A6 记录身份不匹配标识为不可写 invalid', () => {
  const s = store({ [unsavedMarkKey(K)!]: recordJson({ workspaceKey: K2 }) });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'identity');
  assert.equal(r.writable, false);
  assert.equal(r.corrupt, false);
});

// ---------------------------------------------------------------------------
// B. 四态读取
// ---------------------------------------------------------------------------

test('DR01-B1 正常记录为 present 且保留 raw', () => {
  const raw = recordJson();
  const s = store({ [unsavedMarkKey(K)!]: raw });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'present');
  assert.equal(r.raw, raw);
  assert.equal(r.writable, true);
  assert.equal(r.corrupt, false);
  assert.deepEqual(r.marks, [m('p', 'a.md')]);
  assert.equal(r.commit?.txn, null);
  assert.equal(r.savedAt, FIXED_NOW);
});

test('DR01-B2 getItem 返回 null 才是 absent', () => {
  const s = store();
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'absent');
  assert.equal(r.raw, null);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.carry, []);
  assert.equal(r.writable, true);
});

test('DR01-B3 JSON 损坏为可写 corrupt invalid', () => {
  const s = store({ [unsavedMarkKey(K)!]: '{oops' });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'parse');
  assert.equal(r.writable, true);
  assert.equal(r.corrupt, true);
  assert.equal(r.raw, '{oops');
});

test('DR01-B4 结构无效（commit 缺失）为 shape invalid', () => {
  const bad = JSON.parse(recordJson());
  delete bad.commit;
  const s = store({ [unsavedMarkKey(K)!]: JSON.stringify(bad) });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'shape');
  assert.equal(r.writable, true);
  assert.equal(r.corrupt, true);
});

test('DR01-B5 getItem 抛异常必须返回 unavailable（不得降级 absent）', () => {
  const s = store();
  s.throwing.add(unsavedMarkKey(K)!);
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'unavailable');
  assert.equal(r.writable, false);
  assert.equal(r.corrupt, false);
  assert.equal(r.raw, null);
  assert.deepEqual(r.marks, []);
});

test('DR01-B6 指针 digest 缺失为 invalid/shape', () => {
  const raw = JSON.stringify({
    version: 1,
    workspaceKey: K,
    savedAt: FIXED_NOW,
    mode: 'multi',
    projects: [],
  });
  const s = store({ [MARKS_LAST_KEY]: raw });
  const r = readPointer(s);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'shape');
  assert.equal(r.writable, true);
  assert.equal(r.raw, raw);
});

test('DR01-B7 日志结构异常为 invalid/shape，正常日志为 present', () => {
  const s = store({ [MARKS_MOVING_KEY]: JSON.stringify({ version: 1, savedAt: FIXED_NOW, entries: [{}] }) });
  const bad = readMoving(s);
  assert.equal(bad.kind, 'invalid');
  assert.equal(bad.reason, 'shape');

  const okRaw = JSON.stringify({
    version: 1,
    savedAt: FIXED_NOW,
    entries: [{
      txn: 't1', kind: 'move', from: K, to: K2, ts: FIXED_NOW,
      digest: '29ffa7d581efe31d', attempts: 1, phase: 'planned', degraded: false,
    }],
  });
  const s2 = store({ [MARKS_MOVING_KEY]: okRaw });
  const ok = readMoving(s2);
  assert.equal(ok.kind, 'present');
  if (ok.kind === 'present') assert.equal(ok.entries[0].txn, 't1');
});

test('DR01-B8 所有读取路径零 setItem / 零 removeItem', () => {
  const raw = recordJson();
  const s = store({
    [unsavedMarkKey(K)!]: raw,
    [MARKS_LAST_KEY]: JSON.stringify({ version: 1, workspaceKey: K, savedAt: FIXED_NOW, digest: digestOf([], [], false), mode: 'legacy', projects: [] }),
    [MARKS_MOVING_KEY]: JSON.stringify({ version: 1, savedAt: FIXED_NOW, entries: [] }),
    [MARKS_MOVING_CORRUPT_KEY]: 'saved-raw',
  });
  readUnsavedMarks(s, K);
  readPointer(s);
  readMoving(s);
  readQuarantine(s);
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
});

test('DR01-B9 内容被修改但声明 digest 未更新 → 读取拒绝', () => {
  const raw = recordJson({ digest: '0000000000000000' });
  const s = store({ [unsavedMarkKey(K)!]: raw });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.reason, 'shape');
  assert.equal(r.writable, true);
  assert.equal(r.corrupt, true);
  assert.equal(r.raw, raw);
});

test('DR01-B10 禁止字段按属性名递归检查，合法文件名不误报', () => {
  assert.equal(hasForbiddenKey({ path: 'buffer.md', content: 'x' }), true);
  assert.equal(hasForbiddenKey({ commit: { sessionId: 'x' } }), true);
  assert.equal(hasForbiddenKey({ marks: [m(null, 'content.md')], carry: [] }), false);
  const s = store({
    [unsavedMarkKey(K)!]: JSON.stringify({
      ...JSON.parse(recordJson()),
      extra: { viewId: 'v1' },
    }),
  });
  assert.equal(readUnsavedMarks(s, K).reason, 'forbidden');
});

// ---------------------------------------------------------------------------
// C. 指纹
// ---------------------------------------------------------------------------

test('DR01-C1 同一集合不同顺序产出相同 digest', () => {
  const a = plan([m('p', 'a.md'), m(null, 'b.md'), m('p2', 'c.md')], [m('p3', 'd.md')]);
  const b = plan([m('p3', 'd.md')].slice(), [m('p2', 'c.md'), m(null, 'b.md'), m('p', 'a.md')]);
  // 分区不同时 digest 必不同；先验证 marks 内部顺序无关
  assert.equal(digestOf(a.marks, a.carry, false), digestOf([m('p2', 'c.md'), m('p', 'a.md'), m(null, 'b.md')], [m('p3', 'd.md')], false));
  assert.notEqual(digestOf(a.marks, a.carry, false), digestOf(b.marks, b.carry, false));
});

test('DR01-C2 marks / carry 分区变化产生不同 digest', () => {
  const x = digestOf([m('p', 'a.md')], [], false);
  const y = digestOf([], [m('p', 'a.md')], false);
  assert.notEqual(x, y);
});

test('DR01-C3 degraded 变化产生不同 digest', () => {
  assert.notEqual(digestOf([m('p', 'a.md')], [], false), digestOf([m('p', 'a.md')], [], true));
});

test('DR01-C4 txn 与 savedAt 不参与内容指纹', () => {
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: recordJson({ txn: 't1', savedAt: '2020-01-01T00:00:00.000Z' }) }), K);
  const a = buildRecord(K, plan([m('p', 'a.md')]), 't1', prev, { now });
  const b = buildRecord(K, plan([m('p', 'a.md')]), 't2', prev, { now });
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.encoded, b.encoded);
});

test('DR01-C5 特殊字符与控制字符不产生歧义', () => {
  const a = digestOf([m('p', 'a\u0000b.md'), m('p', 'line\n.md')], [], false);
  const b = digestOf([m('p', 'a'), m('p', 'b.md')], [], false);
  assert.notEqual(a, b);
  assert.notEqual(digestOf([m('p', '😀.md')], [], false), digestOf([m('p', '😁.md')], [], false));
});

test('DR01-C6 R7 拼接歧义反例在新编码下区分', () => {
  // 旧口径 identity = (projectId ?? '') + '\u0000' + path，下面两条会碰撞。
  const oldA = 'a' + '\u0000' + 'b\u0000c';
  const oldB = 'a\u0000b' + '\u0000' + 'c';
  assert.equal(oldA, oldB);
  assert.notEqual(identityOf(m('a', 'b\u0000c')), identityOf(m('a\u0000b', 'c')));
  assert.notEqual(digestOf([m('a', 'b\u0000c')], [], false), digestOf([m('a\u0000b', 'c')], [], false));
});

test('DR01-C7 固定哈希测试向量（结构化 JSON 的 FNV-1a 64）', () => {
  assert.equal(digestOf([], [], false), '29ffa7d581efe31d');
  assert.equal(digestOf([m('p', 'a.md')], [], true), '6a728a2362d97ec0');
});

test('DR01-C8 UTF-8 字节输入：非 ASCII 与转义形式区分', () => {
  assert.notEqual(digestOf([m('p', '中文.md')], [], false), digestOf([m('p', '\\u4e2d\\u6587.md')], [], false));
});

// ---------------------------------------------------------------------------
// D. 纯序列化
// ---------------------------------------------------------------------------

test('DR01-D1 同内容同事务复用 savedAt，编码逐字节相同', () => {
  const raw = recordJson({ txn: 't1' });
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: raw }), K);
  const out = buildRecord(K, plan([m('p', 'a.md')]), 't1', prev, { now: () => '2099-01-01T00:00:00.000Z' });
  assert.equal(out.record.savedAt, FIXED_NOW);
  assert.equal(out.encoded, raw);
});

test('DR01-D2 同内容不同事务必须产生不同序列化结果', () => {
  const raw = recordJson({ txn: 't1' });
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: raw }), K);
  const out = buildRecord(K, plan([m('p', 'a.md')]), 't2', prev, { now });
  assert.equal(out.record.commit.txn, 't2');
  assert.notEqual(out.encoded, raw);
});

test('DR01-D3 不同内容同事务更新 savedAt 与 digest', () => {
  const raw = recordJson({ txn: 't1' });
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: raw }), K);
  const out = buildRecord(K, plan([m('p', 'b.md')]), 't1', prev, { now });
  assert.equal(out.record.commit.txn, 't1');
  assert.equal(out.record.savedAt, FIXED_NOW);
  assert.notEqual(out.digest, digestOf([m('p', 'a.md')], [], false));
});

test('DR01-D4 普通记录转迁移记录（txn 不继承）', () => {
  const raw = recordJson({ txn: null });
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: raw }), K);
  const out = buildRecord(K, plan([m('p', 'a.md')]), 'mv-1', prev, { now });
  assert.equal(prev.commit?.txn, null);
  assert.equal(out.record.commit.txn, 'mv-1');
});

test('DR01-D5 buildRecord 无存储副作用', () => {
  const s = store({ [unsavedMarkKey(K)!]: recordJson() });
  const before = new Map(s.map);
  buildRecord(K, plan([]), 't1', readUnsavedMarks(s, K), { now });
  assert.deepEqual(new Map(s.map), before);
  assert.equal(s.writes, 0);
  assert.equal(s.removes, 0);
});

test('DR01-D6 集合相同但数组顺序不同 → 字节不同（字节判据优先）', () => {
  const raw = recordJson({ marks: [m('p', 'a.md'), m('p', 'b.md')] });
  const prev = readUnsavedMarks(store({ [unsavedMarkKey(K)!]: raw }), K);
  const out = buildRecord(K, plan([m('p', 'b.md'), m('p', 'a.md')]), null, prev, { now });
  assert.equal(out.digest, digestOf([m('p', 'a.md'), m('p', 'b.md')], [], false));
  assert.notEqual(out.encoded, raw);
});

test('DR01-D7 degraded 字段映射统一', () => {
  const out = buildRecord(K, plan([], [], true), null, readUnsavedMarks(store(), K), { now });
  assert.equal(out.record.degraded, true);
  assert.equal(out.digest, digestOf([], [], true));
});

// ---------------------------------------------------------------------------
// E. 容量规则
// ---------------------------------------------------------------------------

test('DR01-E1 120 条 marks 是合法预算', () => {
  const marks = Array.from({ length: 120 }, (_, i) => m('p', `f${i}.md`));
  assert.equal(classifyCapacity(K, plan(marks), null, readUnsavedMarks(store(), K), { now }).ok, true);
});

test('DR01-E2 200 条脏标签不因 MAX_MARKS 被拒', () => {
  const marks = Array.from({ length: 200 }, (_, i) => m('p', `dirty/${i}.md`));
  const r = classifyCapacity(K, plan(marks), null, readUnsavedMarks(store(), K), { now });
  assert.equal(r.ok, true);
  assert.equal(marks.length, 200);
  assert.equal(MAX_MARKS, 120);
});

test('DR01-E3 marks + carry 达到总数上限 512 仍通过', () => {
  const marks = Array.from({ length: MAX_MARK_ENTRIES - MAX_CARRY }, (_, i) => m('p', `m${i}.md`));
  const carry = Array.from({ length: MAX_CARRY }, (_, i) => m('p', `c${i}.md`));
  const r = classifyCapacity(K, plan(marks, carry), null, readUnsavedMarks(store(), K), { now });
  assert.equal(r.ok, true);
  assert.equal(MAX_MARK_ENTRIES, 512);
});

test('DR01-E4 超出总数上限返回 too-many，不静默裁剪', () => {
  const marks = Array.from({ length: MAX_MARK_ENTRIES - MAX_CARRY + 1 }, (_, i) => m('p', `m${i}.md`));
  const carry = Array.from({ length: MAX_CARRY }, (_, i) => m('p', `c${i}.md`));
  const r = classifyCapacity(K, plan(marks, carry), null, readUnsavedMarks(store(), K), { now });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'too-many');
  assert.equal(marks.length + carry.length, 513);
});

test('DR01-E5 carry 超限返回 carry-exceeded', () => {
  const carry = Array.from({ length: MAX_CARRY + 1 }, (_, i) => m('p', `c${i}.md`));
  const r = classifyCapacity(K, plan([], carry), null, readUnsavedMarks(store(), K), { now });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'carry-exceeded');
});

test('DR01-E6 序列化字符超限返回 too-large', () => {
  const marks = Array.from({ length: 450 }, (_, i) => m('p', `${i}`.repeat(2100)));
  const r = classifyCapacity(K, plan(marks), null, readUnsavedMarks(store(), K), { now });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'too-large');
  assert.equal(MAX_MARKS_LENGTH, 896 * 1024);
});

test('DR01-E7 读取合法记录时不因 marks > MAX_MARKS 拒绝', () => {
  const marks = Array.from({ length: 200 }, (_, i) => m('p', `f${i}.md`));
  const s = store({ [unsavedMarkKey(K)!]: recordJson({ marks }) });
  const r = readUnsavedMarks(s, K);
  assert.equal(r.kind, 'present');
  assert.equal(r.marks.length, 200);
  assert.equal(MAX_HINTS, 96);
  assert.equal(MAX_CARRY, 48);
});

// ---------------------------------------------------------------------------
// F. 隔离状态只读识别
// ---------------------------------------------------------------------------

test('DR01-F1 旁置键不存在 → 未隔离', () => {
  assert.deepEqual(readQuarantine(store()), { kind: 'unset' });
});

test('DR01-F2 旁置键存在（即使为空串）→ 已隔离', () => {
  const s = store({ [MARKS_MOVING_CORRUPT_KEY]: '' });
  assert.deepEqual(readQuarantine(s), { kind: 'present', raw: '' });
});

test('DR01-F3 旁置键读取失败 → 状态不可知（不得报未隔离）', () => {
  const s = store();
  s.throwing.add(MARKS_MOVING_CORRUPT_KEY);
  assert.deepEqual(readQuarantine(s), { kind: 'unavailable' });
});

test('DR01-F4 新建读取实例仍识别隔离', () => {
  const s = store({ [MARKS_MOVING_CORRUPT_KEY]: 'raw-sample' });
  const readerA = createMarksReader(s);
  const readerB = createMarksReader(s);
  assert.equal(readerA.isQuarantined(), true);
  assert.equal(readerB.isQuarantined(), true);
  assert.deepEqual(readerB.readQuarantine(), { kind: 'present', raw: 'raw-sample' });
});

test('DR01-F5 隔离不可知时 isQuarantined 返回 null', () => {
  const s = store();
  s.throwing.add(MARKS_MOVING_CORRUPT_KEY);
  assert.equal(createMarksReader(s).isQuarantined(), null);
});
