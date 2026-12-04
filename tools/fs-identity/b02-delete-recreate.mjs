/**
 * B02：删除重建实验。
 *
 * 每一轮做同一件事：create → 读身份 → unlink → 同名 recreate → 读身份。
 * 分类统计（用 BigInt 精确值判定真相，用 number 值判定 Provider 实际会看到什么）：
 * - bigintDifferent + numberDifferent：正常（Provider 能识别）
 * - bigintDifferent + numberSame    ：**精度碰撞**（Provider 误判为同一对象）
 * - bigintSame                      ：文件系统真的复用了同一个对象身份
 * - 读取失败 / 其他异常
 *
 * 只使用独立临时目录；不触碰任何用户项目。
 */
import { unlink, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const rounds = Number(process.argv[2] ?? 2000);
const runId = newRunId('b02');
const { base, dir } = await makeWorkspace(runId);

function probe(absPath) {
  const big = lstatSync(absPath, { bigint: true });
  const num = lstatSync(absPath);
  return {
    bigDev: big.dev.toString(10),
    bigIno: big.ino.toString(10),
    numDev: String(num.dev),
    numIno: String(num.ino),
    bigIdentity: `${big.dev.toString(10)}:${big.ino.toString(10)}`,
    numIdentity: `${String(num.dev)}:${String(num.ino)}`,
  };
}

const stats = {
  rounds: 0,
  bigintDifferent_numberDifferent: 0,
  bigintDifferent_numberSame: 0,
  bigintSame: 0,
  readFailure: 0,
  otherError: 0,
};
const collisions = [];
const bigintReuse = [];
const inoSamples = [];
const errors = [];

try {
  const target = path.join(dir, 'churn.md');
  for (let i = 0; i < rounds; i += 1) {
    try {
      await writeFile(target, `# R${i}\n`, 'utf8');
      const before = probe(target);
      await unlink(target);
      await writeFile(target, `# R${i}-REPLACED\n`, 'utf8');
      const after = probe(target);
      stats.rounds += 1;

      if (i < 5) inoSamples.push({ round: i, before, after });

      const bigintSame = before.bigIdentity === after.bigIdentity;
      const numberSame = before.numIdentity === after.numIdentity;

      if (bigintSame) {
        stats.bigintSame += 1;
        if (bigintReuse.length < 20) bigintReuse.push({ round: i, before, after });
        continue;
      }
      if (numberSame) {
        stats.bigintDifferent_numberSame += 1;
        if (collisions.length < 20) {
          collisions.push({
            round: i,
            before,
            after,
            bigintDelta: (BigInt(after.bigIno) - BigInt(before.bigIno)).toString(10),
            numberValue: before.numIno,
          });
        }
        continue;
      }
      stats.bigintDifferent_numberDifferent += 1;
    } catch (err) {
      const code = err?.code ?? 'UNKNOWN';
      if (code === 'ENOENT' || code === 'EBUSY' || code === 'EPERM') stats.readFailure += 1;
      else stats.otherError += 1;
      if (errors.length < 10) errors.push({ round: i, code, message: String(err?.message ?? err) });
    }
  }

  // 收尾：把最后一个文件删掉，避免残留
  await unlink(target).catch(() => undefined);

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    rounds,
    workspace: base,
    stats,
    collisions,
    bigintReuse,
    inoSamples,
    errors,
    interpretation: {
      precisionCollisionObserved: stats.bigintDifferent_numberSame > 0,
      filesystemIdentityReuseObserved: stats.bigintSame > 0,
      note:
        'bigintDifferent + numberSame 才是 Provider 当前实现（number Stats 转字符串）会误判的真实样本；' +
        'bigintSame 是文件系统层面的身份复用，与 number 精度无关。',
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(JSON.stringify({ runId, rounds, stats, collisionSamples: collisions.slice(0, 3), bigintReuseSamples: bigintReuse.slice(0, 3), inoSamples }, null, 2));
} finally {
  await cleanup(base);
}
