/**
 * B09：数值表示实验（A02 取证）。
 *
 * 把 INV-01 混在一起的一个指标拆成两个，并且**分别统计**：
 *   - `valueDistorted`  : BigInt(Number(ino)) !== ino            —— 数值本身失真
 *   - `stringDistorted` : String(Number(ino)) !== String(ino)    —— 持久化身份字符串失真
 *
 * INV-01 报告的 37/20000 只直接对应第二个指标；第一个指标当时没有单独统计。
 *
 * 另外给出一组**确定性数学构造**：两个不同的 64 位整数映射到同一个 Number。
 * 数学构造与真实文件样本在结果里分开放，不混为一谈。
 */
import { writeFileSync } from 'node:fs';
import { lstatSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { describeIdentity, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-design-01/logs';
const fileCount = Number(process.argv[2] ?? 8000);

const runId = newRunId('b09');
const { base, dir } = await makeWorkspace(runId);

/* ============================================================ */
/* 第 1 部分：真实文件上的两个指标                                */
/* ============================================================ */

await mkdir(dir, { recursive: true });
const samples = [];
for (let i = 0; i < fileCount; i += 1) {
  const p = path.join(dir, `f${String(i).padStart(6, '0')}.md`);
  writeFileSync(p, `# ${i}\n`, 'utf8');
  const exact = lstatSync(p, { bigint: true }).ino;
  const asNumber = Number(exact);
  const backToBigInt = BigInt(asNumber);
  samples.push({
    i,
    ino: exact.toString(10),
    asNumber: String(asNumber),
    valueDistorted: backToBigInt !== exact,
    stringDistorted: String(asNumber) !== exact.toString(10),
    // 交叉验证：这两个判定是否总是同真同假（下面用计数验证，不假设）
    valueDelta: (backToBigInt - exact).toString(10),
  });
}

const realStats = (() => {
  const unsafe = samples.filter((s) => !Number.isSafeInteger(Number(s.ino))).length;
  const valueDistorted = samples.filter((s) => s.valueDistorted).length;
  const stringDistorted = samples.filter((s) => s.stringDistorted).length;
  const divergent = samples.filter((s) => s.valueDistorted !== s.stringDistorted).length;

  const groups = new Map();
  for (const s of samples) {
    const key = s.asNumber;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const collisions = [...groups.entries()].filter(([, n]) => n > 1);

  const maxIno = samples.reduce((m, s) => (BigInt(s.ino) > m ? BigInt(s.ino) : m), 0n);
  return {
    files: samples.length,
    unsafe: unsafe,
    valueDistorted,
    stringDistorted,
    metricsDiverge: divergent,
    collisionGroups: collisions.length,
    distinctNumbers: groups.size,
    maxIno: maxIno.toString(10),
    maxInoHex: `0x${maxIno.toString(16)}`,
    sampleDistorted: samples.filter((s) => s.valueDistorted).slice(0, 6),
    sampleExactButUnsafe: samples.filter((s) => !Number.isSafeInteger(Number(s.ino)) && !s.valueDistorted).slice(0, 6),
  };
})();

/* ============================================================ */
/* 第 2 部分：确定性数学构造（与真实文件无关）                     */
/* ============================================================ */

const RECORD_BITS = 48n;
const frn = (seq, record) => (BigInt(seq) << RECORD_BITS) | BigInt(record);

/**
 * 双精度在该数量级下的间距（ulp）。用 BigInt/Number 纯算术求，不依赖浮点技巧：
 * 从 1 开始倍增，直到 2^e > value，再按 IEEE754 定义算。
 */
function ulpAt(value) {
  let e = 0;
  let p = 1n;
  while (p * 2n <= value) {
    p *= 2n;
    e += 1;
  }
  // value ∈ [2^e, 2^(e+1))；双精度有 52 位尾数，间距 = 2^(e-52)
  return e >= 52 ? 2n ** BigInt(e - 52) : 1n;
}

const constructions = [];

// 构造 1：经典边界。2^53 与 2^53+1 必须不同，但 Number 只有一个值
{
  const a = 2n ** 53n;
  const b = a + 1n;
  constructions.push({
    name: '经典安全整数边界：2^53 vs 2^53+1',
    exactA: a.toString(10),
    exactB: b.toString(10),
    numberA: String(Number(a)),
    numberB: String(Number(b)),
    numberEqual: Number(a) === Number(b),
    stringEqual: String(Number(a)) === String(Number(b)),
    exactDiffer: a !== b,
    ulp: ulpAt(a).toString(10),
    realistic: false,
  });
}

// 构造 2：NTFS 形状。同一个序列号、相邻 MFT 记录号 —— 这是同卷相邻文件的真实形态。
// 不预设"相邻就碰撞"，而是扫描一段连续记录号，把**实际发生的**合并桶找出来。
{
  const seq = 33;
  const scanFrom = 1837700;
  const scanCount = 512;
  const buckets = new Map();
  for (let r = scanFrom; r < scanFrom + scanCount; r += 1) {
    const exact = frn(seq, r);
    const key = String(Number(exact));
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ record: r, exact: exact.toString(10) });
  }
  const merged = [...buckets.entries()].filter(([, members]) => members.length > 1);
  constructions.push({
    name: 'NTFS 形状：同序列号 + 连续记录号扫描（seq=33）',
    seq,
    scanFrom,
    scanCount,
    buckets: buckets.size,
    mergedBuckets: merged.length,
    maxBucketSize: merged.reduce((m, [, members]) => Math.max(m, members.length), 1),
    firstMerged: merged.slice(0, 2).map(([number, members]) => ({ number, members })),
    ulp: ulpAt(frn(seq, scanFrom)).toString(10),
    exactDiffer: true,
    numberEqual: merged.length > 0,
    stringEqual: merged.length > 0,
    realistic: true,
    note:
      'seq=33 时 33<<48 ≈ 9.29e15 > 2^53，ulp=2。扫描 512 个连续记录号后，' +
      '落在同一个 double 上的记录号个数由数据给出，不是假设。',
  });
}

// 构造 3：同样的扫描，但序列号小（seq=4）—— 说明"是否碰撞取决于数量级"
{
  const seq = 4;
  const scanFrom = 1840100;
  const scanCount = 512;
  const buckets = new Map();
  for (let r = scanFrom; r < scanFrom + scanCount; r += 1) {
    const exact = frn(seq, r);
    const key = String(Number(exact));
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ record: r, exact: exact.toString(10) });
  }
  const merged = [...buckets.entries()].filter(([, members]) => members.length > 1);
  constructions.push({
    name: '对照：同序列号 + 连续记录号扫描（seq=4，安全区间）',
    seq,
    scanFrom,
    scanCount,
    buckets: buckets.size,
    mergedBuckets: merged.length,
    maxBucketSize: merged.reduce((m, [, members]) => Math.max(m, members.length), 1),
    ulp: ulpAt(frn(seq, scanFrom)).toString(10),
    exactDiffer: true,
    numberEqual: merged.length > 0,
    stringEqual: merged.length > 0,
    realistic: true,
    note: 'seq=4 时 ino ≈ 1.13e15 < 2^53，ulp=1，512 个连续记录号应各自独立。',
  });
}

// 构造 4：由**实测**数据推出"多少个相邻记录号会挤进同一个 double"
{
  const observedMax = BigInt(realStats.maxIno);
  const ulp = ulpAt(observedMax);
  // 用与构造 2 相同的方法，在实测最大 ino 所在量级上实测桶宽，而不是靠 ulp 推断
  const base = (observedMax / (2n ** RECORD_BITS)) * (2n ** RECORD_BITS);
  const buckets = new Map();
  for (let r = 0; r < 256; r += 1) {
    const exact = base + BigInt(r);
    const key = String(Number(exact));
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(r);
  }
  const maxBucket = Math.max(...[...buckets.values()].map((m) => m.length));
  constructions.push({
    name: '实测最大 ino 量级上的合并宽度',
    observedMax: observedMax.toString(10),
    observedMaxHex: `0x${observedMax.toString(16)}`,
    ulp: ulp.toString(10),
    measuredBucketWidth: maxBucket,
    realistic: true,
    note:
      '在同一序列号下，连续 ' + String(maxBucket) + ' 个记录号会得到同一个 Number 身份。' +
      '这是把"两个不同 64 位整数映射到同一 Number"落到真实位段结构上的定量结论。',
  });
}

/* ============================================================ */
/* 第 3 部分：结论所需的最小事实集                                */
/* ============================================================ */

const report = {
  runId,
  createdAt: new Date().toISOString(),
  workspace: base,
  metricDefinitions: {
    valueDistorted: 'BigInt(Number(ino)) !== ino —— 数值本身失真',
    stringDistorted: 'String(Number(ino)) !== String(ino) —— 持久化身份字符串失真',
    unsafe: 'ino > Number.MAX_SAFE_INTEGER',
  },
  real: realStats,
  constructions,
  equivalenceObservation: {
    metricsDiverge: realStats.metricsDiverge,
    explanation:
      '对整数取值的 double，Number.prototype.toString 给出的是该 double 精确整数值的十进制，' +
      '因此 String(Number(x)) === BigInt(Number(x)).toString()；两个指标在本样本范围内理论等价。' +
      '仍分别统计，是因为它们回答的是两个不同问题（数值是否被改写 / 落盘字符串是否被改写），' +
      '且一旦身份字符串将来改为拼接或编码（前缀、基数），两者会分离。',
  },
  scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
};

await writeJson(path.join(OUT, `${runId}.json`), report);
console.log(JSON.stringify({ runId, real: { ...realStats, sampleDistorted: undefined }, constructions }, null, 1));

await rm(base, { recursive: true, force: true }).catch(() => undefined);
