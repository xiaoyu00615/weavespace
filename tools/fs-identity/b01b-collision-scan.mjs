/**
 * B01b：真实文件 ID 精度碰撞扫描。
 *
 * B01 只能证明"同一个对象在多种入口下取值一致"；要证明 Provider 会**误判**，
 * 必须拿到两个**不同 BigInt 文件 ID** 被 Number 转换成同一个值的真实样本。
 *
 * 做法：在独立临时目录里连续创建真实文件，逐个记录 BigInt 与 number 两种身份，
 * 按 `String(number)` 分组。任何一组里出现 ≥2 个不同 BigInt 值，就是真实碰撞。
 * 全部来自真实文件系统，不构造假 Stats。
 */
import { writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const limit = Number(process.argv[2] ?? 20000);
const runId = newRunId('b01b');
const { base, dir } = await makeWorkspace(runId);

const byNumber = new Map();
const generationHistogram = new Map();
const unsafeSamples = [];
let created = 0;
let unsafeCount = 0;
let mismatchCount = 0;

try {
  for (let i = 0; i < limit; i += 1) {
    const target = path.join(dir, `f${i}.md`);
    await writeFile(target, `# ${i}\n`, 'utf8');
    const big = lstatSync(target, { bigint: true }).ino;
    const num = lstatSync(target).ino;
    created += 1;

    const gen = (big >> 48n).toString(10);
    generationHistogram.set(gen, (generationHistogram.get(gen) ?? 0) + 1);

    if (!Number.isSafeInteger(num)) {
      unsafeCount += 1;
      if (unsafeSamples.length < 10) {
        unsafeSamples.push({ file: `f${i}.md`, bigint: big.toString(10), number: String(num), generation: gen });
      }
    }
    if (String(big) !== String(num)) mismatchCount += 1;

    const key = String(num);
    const bucket = byNumber.get(key);
    if (bucket === undefined) {
      byNumber.set(key, { number: key, bigints: [big.toString(10)] });
    } else {
      bucket.bigints.push(big.toString(10));
    }
  }

  const collisions = [...byNumber.values()]
    .map((bucket) => ({ number: bucket.number, bigints: [...new Set(bucket.bigints)] }))
    .filter((bucket) => bucket.bigints.length > 1);

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    created,
    unsafeCount,
    mismatchCount,
    distinctNumberValues: byNumber.size,
    collisionGroupCount: collisions.length,
    collisions: collisions.slice(0, 20),
    unsafeSamples,
    generationHistogram: Object.fromEntries(
      [...generationHistogram.entries()].sort((a, b) => Number(a[0]) - Number(b[0])),
    ),
    interpretation:
      collisions.length > 0
        ? '捕获到真实碰撞：不同 BigInt 文件 ID 经 Number 转换后得到同一 identity 字符串。'
        : '本轮未捕获碰撞；只能说明该代次分布下未发生，不能据此判断机制不存在。',
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(
    JSON.stringify(
      {
        runId,
        created,
        distinctNumberValues: result.distinctNumberValues,
        collisionGroupCount: result.collisionGroupCount,
        collisions: result.collisions.slice(0, 5),
        unsafeSamples,
        generationHistogram: result.generationHistogram,
      },
      null,
      1,
    ),
  );
} finally {
  await cleanup(base);
}
