/**
 * FS-IDENTITY-FIX-01 · 无损文件对象身份基础模块（Suite 139）
 *
 * 证据分级：
 * - **L1 纯函数**：本套件全部用例都直接调用 `packages/storage/exact-identity.ts`
 *   的真实导出，不复制实现、不 mock。凡是"编码""解析""比较"的结论都走生产函数。
 * - **L0 数学前提**：C01/C02 先用 `Number()`/`BigInt()` 证明"碰撞或失真确实存在"，
 *   再交给生产函数证明"编码没有跟着错"。**数学构造与真实文件样本分开写**，
 *   本套件不产生任何真实文件，也不冒充 INV-01 的真实文件碰撞样本。
 *
 * 纪律：
 * - 不用 `as any` 绕过类型；运行时要传非法值的地方用 `as unknown as` 并在注释里
 *   写明"这是在模拟跨进程边界，而不是在说类型允许这样传"。
 * - 编译期保护由 `tests/types/exact-identity.typecheck.ts` + `tsc` 证明，
 *   本套件只额外钉住"那个文件还在、标记还在"，不宣称自己证明了编译期。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ExactIdentityError,
  EXACT_IDENTITY_PREFIX,
  MAX_IDENTITY_COMPONENT,
  MAX_LEGACY_SAFE_COMPONENT,
  assertUsableIdentity,
  encodeExactIdentity,
  matchRecord,
  parseStoredIdentity,
  type ParsedIdentity,
} from '../../packages/storage/exact-identity.ts';
import * as moduleNamespace from '../../packages/storage/exact-identity.ts';

const here = dirname(fileURLToPath(import.meta.url));
const MODULE_PATH = join(here, '..', '..', 'packages', 'storage', 'exact-identity.ts');
const TYPE_TEST_PATH = join(here, '..', 'types', 'exact-identity.typecheck.ts');

/** NTFS 完整文件引用号：高 16 位序列号 + 低 48 位记录号。 */
function frn(sequence: number, record: number): bigint {
  return (BigInt(sequence) << 48n) | BigInt(record);
}

/** 断言抛出的是本模块的错误，且错误码精确匹配（不要"抛出即通过"）。 */
function expectCode(fn: () => void, code: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ExactIdentityError, `expected ExactIdentityError, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

/* ================================================================== */
/* C01 · 精度碰撞：先证明碰撞存在，再证明编码没有跟着错                  */
/* ================================================================== */

test('C01-01 前提：2^53 与 2^53+1 是两个不同的整数，但在 Number 上相等', () => {
  const lower = 9007199254740992n; // 2^53
  const upper = 9007199254740993n; // 2^53 + 1
  assert.notEqual(lower, upper);
  // 前提：碰撞确实存在（否则后面的"编码不同"毫无意义）
  assert.equal(Number(lower), Number(upper));
  assert.equal(BigInt(Number(upper)), lower, '2^53+1 落到 2^53 上');
});

test('C01-02 生产编码：2^53 与 2^53+1 得到不同字符串', () => {
  const lower = encodeExactIdentity({ dev: 1n, ino: 9007199254740992n });
  const upper = encodeExactIdentity({ dev: 1n, ino: 9007199254740993n });
  assert.notEqual(lower, upper);
  assert.equal(lower, 'wsid1:1:9007199254740992');
  assert.equal(upper, 'wsid1:1:9007199254740993');
  // 解析回来仍是两个不同的值（编码/解析都不许经过 Number）
  const a = parseStoredIdentity(lower);
  const b = parseStoredIdentity(upper);
  assert.equal(a.kind, 'exact');
  assert.equal(b.kind, 'exact');
  if (a.kind !== 'exact' || b.kind !== 'exact') return;
  assert.notEqual(a.ino, b.ino);
  assert.equal(a.ino, 9007199254740992n);
  assert.equal(b.ino, 9007199254740993n);
});

test('C01-03 前提：NTFS 形状 seq=33 的 1837759 / 1837760 在 Number 上碰撞', () => {
  const a = frn(33, 1837759);
  const b = frn(33, 1837760);
  // 这两个值的来源是 INV-01 实测的位段布局，不是随手写的相邻数
  assert.equal(a, 9288674233289407n);
  assert.equal(b, 9288674233289408n);
  assert.notEqual(a, b);
  assert.equal(Number(a), Number(b), 'ulp=2 时两个相邻记录号落进同一个 double');
  // 对照组：同样两个记录号，序列号 4 时各自独立 —— 证明碰撞来自量级而不是写法
  assert.notEqual(Number(frn(4, 1837759)), Number(frn(4, 1837760)));
});

test('C01-04 生产编码：NTFS 碰撞对得到不同字符串，且都能无损解析回来', () => {
  const a = frn(33, 1837759);
  const b = frn(33, 1837760);
  const encA = encodeExactIdentity({ dev: 2398801474n, ino: a });
  const encB = encodeExactIdentity({ dev: 2398801474n, ino: b });
  assert.notEqual(encA, encB);
  const parsedA = parseStoredIdentity(encA);
  const parsedB = parseStoredIdentity(encB);
  if (parsedA.kind !== 'exact' || parsedB.kind !== 'exact') {
    assert.fail('编码必须能被解析回 exact');
    return;
  }
  assert.equal(parsedA.ino, a);
  assert.equal(parsedB.ino, b);
});

test('C01-05 生产编码：dev 维度同样不能经过 Number', () => {
  // 与 C01-02 对称。单独立一条，是为了让"只把 dev 转 Number"的变异有独立判据——
  // 否则 M02 会被 ino 的用例顺带咬住，看起来有判别力，其实分不清是哪一处坏了。
  assert.equal(Number(9007199254740992n), Number(9007199254740993n));
  const lower = encodeExactIdentity({ dev: 9007199254740992n, ino: 7n });
  const upper = encodeExactIdentity({ dev: 9007199254740993n, ino: 7n });
  assert.equal(lower, 'wsid1:9007199254740992:7');
  assert.equal(upper, 'wsid1:9007199254740993:7');
});

/* ================================================================== */
/* C02 · 双指标反例：数值失真与字符串失真互不蕴含                        */
/* ================================================================== */

test('C02-01 字符串看起来完全一致，但 Number 表示的整数已经变了', () => {
  const exact = 88946092642404940n;
  // 前提：值确实被改了
  assert.notEqual(BigInt(Number(exact)), exact);
  assert.equal(BigInt(Number(exact)), 88946092642404944n);
  // 而字符串却一模一样 —— 所以"字符串相等"不能证明"值没变"
  assert.equal(String(Number(exact)), exact.toString());
  assert.equal(String(Number(exact)), '88946092642404940');
});

test('C02-02 Number 表示的整数与原值完全相同，但字符串已经不是它', () => {
  const exact = 1000000000000000128n;
  // 前提：这个值能被 double 精确表示
  assert.equal(BigInt(Number(exact)), exact);
  // 但最短往返表示不是它 —— 所以"值对了"也不能证明"字符串对"
  assert.notEqual(String(Number(exact)), exact.toString());
  assert.equal(String(Number(exact)), '1000000000000000100');
});

test('C02-03 两个反例方向相反，因此两个指标必须分别统计', () => {
  const caseA = 88946092642404940n; // 字符串相同，值不同
  const caseB = 1000000000000000128n; // 值相同，字符串不同
  const valueDistorted = (v: bigint) => BigInt(Number(v)) !== v;
  const stringDistorted = (v: bigint) => String(Number(v)) !== v.toString();
  assert.deepEqual(
    [valueDistorted(caseA), stringDistorted(caseA)],
    [true, false],
    'caseA：只有值失真',
  );
  assert.deepEqual(
    [valueDistorted(caseB), stringDistorted(caseB)],
    [false, true],
    'caseB：只有字符串失真',
  );
});

/* ================================================================== */
/* C03 · 边界与运行时校验                                              */
/* ================================================================== */

test('C03-01 正常身份可编码，往返一致', () => {
  const cases: readonly (readonly [bigint, bigint])[] = [
    [1n, 1n],
    [2398801474n, 11258999070272339n],
    [MAX_LEGACY_SAFE_COMPONENT, MAX_LEGACY_SAFE_COMPONENT], // 2^53-1 仍是有效身份
    [1n, 9007199254740992n], // 2^53：越出安全整数，但仍是合法的 64 位身份
    [MAX_IDENTITY_COMPONENT, MAX_IDENTITY_COMPONENT], // 2^64-1
  ];
  for (const [dev, ino] of cases) {
    const encoded = encodeExactIdentity({ dev, ino });
    assert.equal(encoded, `${EXACT_IDENTITY_PREFIX}:${dev}:${ino}`);
    const parsed = parseStoredIdentity(encoded);
    assert.equal(parsed.kind, 'exact', `round-trip failed for ${encoded}`);
    if (parsed.kind !== 'exact') return;
    assert.equal(parsed.dev, dev);
    assert.equal(parsed.ino, ino);
    assert.equal(parsed.raw, encoded);
  }
});

test('C03-02 上限常量与 ECMAScript 的安全整数一致（防手抄错）', () => {
  assert.equal(MAX_LEGACY_SAFE_COMPONENT, BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(MAX_IDENTITY_COMPONENT, (1n << 64n) - 1n);
});

test('C03-03 2^64 越界必须被拒绝（不是"当成大数处理"）', () => {
  expectCode(() => encodeExactIdentity({ dev: 1n, ino: 1n << 64n }), 'OUT_OF_RANGE');
  expectCode(() => encodeExactIdentity({ dev: 1n << 64n, ino: 1n }), 'OUT_OF_RANGE');
  assert.equal(parseStoredIdentity(`wsid1:1:${(1n << 64n).toString()}`).kind, 'invalid');
});

test('C03-04 0 分量不具备可用资格（当前产品约束）', () => {
  expectCode(() => encodeExactIdentity({ dev: 0n, ino: 5n }), 'ZERO_COMPONENT');
  expectCode(() => encodeExactIdentity({ dev: 5n, ino: 0n }), 'ZERO_COMPONENT');
  expectCode(() => assertUsableIdentity({ dev: 0n, ino: 0n }), 'ZERO_COMPONENT');
});

test('C03-05 负数必须被拒绝', () => {
  expectCode(() => encodeExactIdentity({ dev: -1n, ino: 5n }), 'NEGATIVE');
  expectCode(() => encodeExactIdentity({ dev: 5n, ino: -1n }), 'NEGATIVE');
});

test('C03-06 非 bigint 一律拒绝，且不做自动转换', () => {
  // 这里用 as unknown as 是为了模拟"跨进程边界/JSON 解析后拿到 number"，
  // 不是说类型允许这样传（编译期由 typecheck 文件证明）
  const asNumber = { dev: 1, ino: 2 } as unknown as { dev: bigint; ino: bigint };
  expectCode(() => encodeExactIdentity(asNumber), 'NOT_BIGINT');
  const asString = { dev: '1', ino: '2' } as unknown as { dev: bigint; ino: bigint };
  expectCode(() => encodeExactIdentity(asString), 'NOT_BIGINT');
  const mixed = { dev: 1n, ino: 2 } as unknown as { dev: bigint; ino: bigint };
  expectCode(() => encodeExactIdentity(mixed), 'NOT_BIGINT');
  // 关键：number 即使"值正好对"也不能被悄悄转成 bigint
  const exactNumber = { dev: 1, ino: 2 } as unknown as { dev: bigint; ino: bigint };
  expectCode(() => assertUsableIdentity(exactNumber), 'NOT_BIGINT');
});

test('C03-07 空值 / 不完整对象必须被拒绝', () => {
  expectCode(() => assertUsableIdentity(null as unknown as { dev: bigint; ino: bigint }), 'NOT_AN_OBJECT');
  expectCode(() => assertUsableIdentity(undefined as unknown as { dev: bigint; ino: bigint }), 'NOT_AN_OBJECT');
  expectCode(() => assertUsableIdentity('1:2' as unknown as { dev: bigint; ino: bigint }), 'NOT_AN_OBJECT');
  expectCode(() => assertUsableIdentity({ dev: 1n } as unknown as { dev: bigint; ino: bigint }), 'NOT_BIGINT');
  expectCode(() => assertUsableIdentity({} as unknown as { dev: bigint; ino: bigint }), 'NOT_BIGINT');
});

/* ================================================================== */
/* C04 · 严格解析                                                      */
/* ================================================================== */

test('C04-01 非法前缀与未知版本', () => {
  const cases: readonly (readonly [unknown, string])[] = [
    ['wsid2:1:2', 'unknown-version'],
    ['wsid:1:2', 'unknown-version'],
    ['wsid1', 'unknown-version'],
    ['wsid1x:1:2', 'unknown-version'],
    ['v2:1:2', 'unknown-version'],
    ['abc', 'unknown-version'],
  ];
  for (const [raw, reason] of cases) {
    const parsed = parseStoredIdentity(raw);
    assert.equal(parsed.kind, 'invalid', `expected invalid for ${String(raw)}`);
    if (parsed.kind !== 'invalid') return;
    assert.equal(parsed.reason, reason, `wrong reason for ${String(raw)}`);
    assert.equal(parsed.raw, raw, '原始字符串必须保留');
  }
});

test('C04-02 前导零 / 符号 / 空白 / 科学计数法 / 非十进制', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['wsid1:01:2', 'leading-zero'],
    ['wsid1:1:02', 'leading-zero'],
    ['01:2', 'leading-zero'],
    ['wsid1:+1:2', 'signed'],
    ['wsid1:1:-2', 'signed'],
    ['-1:2', 'signed'],
    [' wsid1:1:2', 'whitespace'],
    ['wsid1:1:2 ', 'whitespace'],
    ['wsid1:1 :2', 'whitespace'],
    ['wsid1:1e3:2', 'non-decimal'],
    ['wsid1:1:2.0', 'non-decimal'],
    ['wsid1:0x1f:2', 'non-decimal'],
    ['1:2a', 'non-decimal'],
  ];
  for (const [raw, reason] of cases) {
    const parsed = parseStoredIdentity(raw);
    assert.equal(parsed.kind, 'invalid', `expected invalid for ${JSON.stringify(raw)}`);
    if (parsed.kind !== 'invalid') return;
    assert.equal(parsed.reason, reason, `wrong reason for ${JSON.stringify(raw)}`);
  }
});

test('C04-03 缺段 / 多段 / 空段', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['wsid1:1', 'segment-count'],
    ['wsid1:1:2:3', 'segment-count'],
    ['1', 'segment-count'],
    ['1:2:3', 'segment-count'],
    ['wsid1::2', 'empty-segment'],
    ['wsid1:1:', 'empty-segment'],
    [':2', 'empty-segment'],
  ];
  for (const [raw, reason] of cases) {
    const parsed = parseStoredIdentity(raw);
    assert.equal(parsed.kind, 'invalid', `expected invalid for ${JSON.stringify(raw)}`);
    if (parsed.kind !== 'invalid') return;
    assert.equal(parsed.reason, reason, `wrong reason for ${JSON.stringify(raw)}`);
  }
});

test('C04-04 过长 / 越界 / 空串 / 非字符串', () => {
  assert.deepEqual(parseStoredIdentity(''), { kind: 'invalid', raw: '', reason: 'empty' });
  assert.equal(parseStoredIdentity(null).kind, 'invalid');
  assert.equal(parseStoredIdentity(undefined).kind, 'invalid');
  assert.equal(parseStoredIdentity(123).kind, 'invalid');
  assert.equal(parseStoredIdentity({ dev: 1n, ino: 2n }).kind, 'invalid');

  const tooLong = parseStoredIdentity('wsid1:1:100000000000000000000'); // 21 位
  assert.equal(tooLong.kind, 'invalid');
  if (tooLong.kind === 'invalid') assert.equal(tooLong.reason, 'out-of-range');

  const justOver = parseStoredIdentity(`wsid1:1:${(1n << 64n).toString()}`);
  assert.equal(justOver.kind, 'invalid');
  if (justOver.kind === 'invalid') assert.equal(justOver.reason, 'out-of-range');
});

test('C04-05 编码器不会产出 0 分量，因此带前缀的 0 不是规范编码', () => {
  const parsed = parseStoredIdentity('wsid1:0:5');
  assert.equal(parsed.kind, 'invalid');
  if (parsed.kind === 'invalid') assert.equal(parsed.reason, 'zero-component');
});

test('C04-06 历史值（无前缀）按安全区间分类，不做舍入桶推断', () => {
  const safe = parseStoredIdentity('2398801474:12345');
  assert.equal(safe.kind, 'legacy-safe');

  const unsafeIno = parseStoredIdentity('2398801474:53480245576860776');
  assert.equal(unsafeIno.kind, 'legacy-unsafe');
  if (unsafeIno.kind === 'legacy-unsafe') {
    assert.deepEqual(unsafeIno.unsafeComponents, ['ino']);
    assert.equal(unsafeIno.raw, '2398801474:53480245576860776');
  }

  const unsafeDev = parseStoredIdentity('9007199254740992:5'); // 2^53，恰好可被 double 表示
  assert.equal(unsafeDev.kind, 'legacy-unsafe');
  if (unsafeDev.kind === 'legacy-unsafe') assert.deepEqual(unsafeDev.unsafeComponents, ['dev']);

  const both = parseStoredIdentity('9007199254740992:9007199254740992');
  assert.equal(both.kind, 'legacy-unsafe');
  if (both.kind === 'legacy-unsafe') assert.deepEqual(both.unsafeComponents, ['dev', 'ino']);

  // 2^53-1 是历史值的上限：等于它仍算 safe
  assert.equal(parseStoredIdentity('1:9007199254740991').kind, 'legacy-safe');
});

test('C04-07 编码与解析往返一致（含随机化的大整数）', () => {
  let seed = 0x2f6e2b1n;
  const next = (mod: bigint): bigint => {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) % mod;
    return seed;
  };
  for (let i = 0; i < 200; i += 1) {
    const dev = next(MAX_IDENTITY_COMPONENT) + 1n;
    const ino = next(MAX_IDENTITY_COMPONENT) + 1n;
    const encoded = encodeExactIdentity({ dev, ino });
    const parsed = parseStoredIdentity(encoded);
    assert.equal(parsed.kind, 'exact');
    if (parsed.kind !== 'exact') return;
    assert.equal(parsed.dev, dev);
    assert.equal(parsed.ino, ino);
    // 再编码一次必须逐字相同（幂等 + 唯一规范形）
    assert.equal(encodeExactIdentity({ dev: parsed.dev, ino: parsed.ino }), encoded);
  }
});

/* ================================================================== */
/* C05 · 历史匹配：所有 unsafe 情况都不得 match                          */
/* ================================================================== */

test('C05-01 exact 记录：相等 match(source=exact)，不等 mismatch', () => {
  const record = parseStoredIdentity('wsid1:2398801474:11258999070272339');
  assert.equal(record.kind, 'exact');

  const same = matchRecord(record, { dev: 2398801474n, ino: 11258999070272339n });
  assert.deepEqual(same, { kind: 'match', source: 'exact' });

  const different = matchRecord(record, { dev: 2398801474n, ino: 11258999070272340n });
  assert.deepEqual(different, { kind: 'mismatch', reason: 'exact-differs' });

  // dev 单独不同也要能判出来（防止只比 ino）
  const otherDev = matchRecord(record, { dev: 2398801475n, ino: 11258999070272339n });
  assert.deepEqual(otherDev, { kind: 'mismatch', reason: 'exact-differs' });
});

test('C05-02 legacy-safe 记录：数值相等 match(source=legacy)，不等 mismatch', () => {
  // 注意：这里必须用两段都 ≤ 2^53-1 的值。用真实的 NTFS 大 ino 会直接落进
  // legacy-unsafe —— 那正是 C05-03 的场景，不能混着写。
  const record = parseStoredIdentity('2398801474:12345');
  assert.equal(record.kind, 'legacy-safe');

  const same = matchRecord(record, { dev: 2398801474n, ino: 12345n });
  assert.deepEqual(same, { kind: 'match', source: 'legacy' }, '来源必须如实报告为 legacy');

  const different = matchRecord(record, { dev: 2398801474n, ino: 12346n });
  assert.deepEqual(different, { kind: 'mismatch', reason: 'legacy-differs' });
});

test('C05-03 legacy-unsafe（dev / ino / 两者）一律 unprovable', () => {
  const inoUnsafe = parseStoredIdentity('2398801474:53480245576860776');
  const devUnsafe = parseStoredIdentity('9007199254740992:5');
  const bothUnsafe = parseStoredIdentity('9007199254740992:53480245576860776');
  for (const [label, record] of [
    ['ino', inoUnsafe],
    ['dev', devUnsafe],
    ['both', bothUnsafe],
  ] as const) {
    assert.equal(record.kind, 'legacy-unsafe', `${label} should be legacy-unsafe`);
    const result = matchRecord(record, { dev: 2398801474n, ino: 11258999070272339n });
    assert.deepEqual(result, { kind: 'unprovable', reason: 'legacy-unsafe' }, `${label} must be unprovable`);
  }
});

test('C05-04 unsafe 值恰好可被 double 表示，也**不得**升级为 match', () => {
  // 2^53 能被 double 精确表示；1000000000000000128 也能。
  // 但"恰好可表示"只说明这次侥幸没被舍入，不说明当年写它的那一侧用的是 bigint。
  const cases: readonly (readonly [bigint, bigint])[] = [
    [1n, 9007199254740992n],
    [1n, 1000000000000000128n],
  ];
  for (const [dev, ino] of cases) {
    const record = parseStoredIdentity(`${dev}:${ino}`);
    assert.equal(record.kind, 'legacy-unsafe', `${ino} 超出安全整数就必须是 unsafe`);
    const result = matchRecord(record, { dev, ino });
    assert.deepEqual(result, { kind: 'unprovable', reason: 'legacy-unsafe' });
  }
});

test('C05-05 unsafe 值与当前精确值**逐字相同**，依然 unprovable', () => {
  const record = parseStoredIdentity('1:9007199254740992');
  // 当前值也是 2^53，两边十进制写法完全一样
  const result = matchRecord(record, { dev: 1n, ino: 9007199254740992n });
  assert.deepEqual(result, { kind: 'unprovable', reason: 'legacy-unsafe' });
});

test('C05-06 历史舍入值与两个不同的当前值都"看起来像"，只能 unprovable', () => {
  // A01 的反例：真正的 88946092642404944 会被写成字符串 88946092642404940
  const record = parseStoredIdentity('1:88946092642404940');
  assert.equal(record.kind, 'legacy-unsafe');

  const asWritten = matchRecord(record, { dev: 1n, ino: 88946092642404940n });
  const asRounded = matchRecord(record, { dev: 1n, ino: 88946092642404944n });
  assert.deepEqual(asWritten, { kind: 'unprovable', reason: 'legacy-unsafe' });
  assert.deepEqual(asRounded, { kind: 'unprovable', reason: 'legacy-unsafe' });
  // 关键：两个不同当前值得到**相同**结论，说明这里没有在猜
  assert.deepEqual(asWritten, asRounded);
});

test('C05-07 无效记录 / 不可用的当前身份 → unprovable（不是 mismatch）', () => {
  const invalidInputs: readonly unknown[] = [
    'nope',
    '',
    'wsid2:1:2',
    'wsid1:01:2',
    null,
    undefined,
    42,
  ];
  for (const raw of invalidInputs) {
    const record = parseStoredIdentity(raw);
    assert.equal(record.kind, 'invalid', `expected invalid for ${String(raw)}`);
    assert.deepEqual(matchRecord(record, { dev: 1n, ino: 2n }), {
      kind: 'unprovable',
      reason: 'invalid-record',
    });
  }

  const goodRecord = parseStoredIdentity('wsid1:1:2');
  assert.deepEqual(matchRecord(goodRecord, { dev: 0n, ino: 2n }), {
    kind: 'unprovable',
    reason: 'current-identity-unusable',
  });
  assert.deepEqual(matchRecord(goodRecord, { dev: -1n, ino: 2n }), {
    kind: 'unprovable',
    reason: 'current-identity-unusable',
  });
  // 运行时塞进来的 number 也必须是 unprovable，不能被悄悄转换后 match
  const numericCurrent = { dev: 1, ino: 2 } as unknown as { dev: bigint; ino: bigint };
  assert.deepEqual(matchRecord(goodRecord, numericCurrent), {
    kind: 'unprovable',
    reason: 'current-identity-unusable',
  });
});

test('C05-08 三值边界：unprovable 永远不会被折叠成 mismatch', () => {
  const record = parseStoredIdentity('1:53480245576860776');
  const result = matchRecord(record, { dev: 1n, ino: 1n });
  assert.equal(result.kind, 'unprovable');
  assert.notEqual(result.kind, 'mismatch');
});

/* ================================================================== */
/* C06 · 类型与导出面约束                                              */
/* ================================================================== */

test('C06-01 模块必须是零依赖纯函数模块（无 import、无 Number/parseInt）', () => {
  const source = readFileSync(MODULE_PATH, 'utf8');
  // 去掉注释后再检查，避免把文档里的反例文字当成代码
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  assert.equal(/^\s*import\s/m.test(code), false, '不得 import 任何模块（含 node:fs）');
  assert.equal(/\brequire\s*\(/.test(code), false, '不得 require');
  assert.equal(/\bNumber\s*\(/.test(code), false, '不得把 bigint 交给 Number');
  assert.equal(/\bparseInt\b|\bparseFloat\b/.test(code), false, '不得用 parseInt/parseFloat 解析身份');
  assert.equal(/\bMath\./.test(code), false, '不得引入浮点运算');
});

test('C06-02 不导出任何"资格/授权/升级"入口', () => {
  const forbidden = [
    'canDestroy',
    'authorize',
    'upgradeLegacyIdentity',
    'legacyToExact',
    'toExactIdentity',
    'isEligible',
    'canRestore',
    'canDelete',
  ];
  for (const name of forbidden) {
    assert.equal(name in moduleNamespace, false, `不得导出 ${name}`);
  }
});

test('C06-03 编译期保护文件仍在，且全部 expect-error 指令未被删除', () => {
  // 真正的编译期证明是 `npm run typecheck`（tsc 会对"未命中的 @ts-expect-error"报 TS2578）。
  // 这条用例只防"有人顺手把类型测试删了，然后行为测试全绿"。
  // 只数**指令行**（行首 // @ts-expect-error），不数文档里提到这个词的地方——
  // 否则删掉一半指令、只要注释还在就仍然"通过"，那就成了假绿。
  const source = readFileSync(TYPE_TEST_PATH, 'utf8');
  const directives = source.match(/^[ \t]*\/\/[ \t]*@ts-expect-error/gm) ?? [];
  assert.equal(directives.length, 9, `expected 9 @ts-expect-error directives, found ${directives.length}`);
  assert.ok(source.includes('encodeExactIdentity'), 'type test 必须打到真实编码入口');
  assert.ok(source.includes('assertUsableIdentity'), 'type test 必须覆盖运行时校验入口');
  assert.ok(source.includes('matchRecord'), 'type test 必须覆盖比较入口');
});

test('C06-04 match 的返回值形状固定（三值 + 来源）', () => {
  const record = parseStoredIdentity('1:2');
  const matched = matchRecord(record, { dev: 1n, ino: 2n });
  assert.deepEqual(Object.keys(matched).sort(), ['kind', 'source']);
  const mismatched = matchRecord(record, { dev: 1n, ino: 3n });
  assert.deepEqual(Object.keys(mismatched).sort(), ['kind', 'reason']);
  const unprovable = matchRecord(parseStoredIdentity('1:9007199254740993'), { dev: 1n, ino: 2n });
  assert.deepEqual(Object.keys(unprovable).sort(), ['kind', 'reason']);
});

test('C06-05 parseStoredIdentity 的四个 kind 都能被真实构造出来', () => {
  const kinds = new Set<string>();
  const samples: readonly unknown[] = [
    'wsid1:1:2',
    '1:2',
    '1:9007199254740993',
    'nope',
  ];
  for (const raw of samples) {
    const parsed: ParsedIdentity = parseStoredIdentity(raw);
    kinds.add(parsed.kind);
    assert.equal(parsed.kind, parsed.kind);
  }
  assert.deepEqual([...kinds].sort(), ['exact', 'invalid', 'legacy-safe', 'legacy-unsafe']);
});
