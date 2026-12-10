/**
 * B03：保存替换实验（复现 Suite 86 `R1-02c` 的生产路径）。
 *
 * 路径：LocalProvider.writeConditional → 临时文件 → rename → committedIdentity；
 * 之后由 faults.afterCommit 模拟"外部删除并重建同名文件"，再读当前路径身份。
 *
 * 每轮都同时记录 **BigInt 视角**（真相）与 **number 视角**（Provider 实际看到的东西），
 * 因此可以把"文件系统复用身份"与"Number 精度碰撞"分开，而不是笼统说 flaky。
 */
import { unlinkSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { createLocalProvider } from '../../packages/storage/local-provider.ts';
import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const rounds = Number(process.argv[2] ?? 200);
const runId = newRunId('b03');
const { base, dir } = await makeWorkspace(runId);

const stats = {
  rounds: 0,
  evidenceDiffersFromDisk: 0, // 期望行为：提交后被替换 → 身份不同
  evidenceEqualsDisk: 0, // 失败行为：身份相同（Provider 无法证明替换）
  bigintEqualsDisk: 0, // 其中 BigInt 也相同 → 文件系统复用
  numberOnlyEqualsDisk: 0, // 其中 BigInt 不同、只有 number 相同 → 精度碰撞
};
const failures = [];

try {
  for (let i = 0; i < rounds; i += 1) {
    const sub = path.join(dir, `r${i}`);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(sub, { recursive: true });
    const target = path.join(sub, 'a.md');
    await writeFile(target, 'ORIGINAL\n', 'utf8');

    let replace = false;
    let replacedBigint = null;
    const provider = createLocalProvider({
      rootDir: sub,
      providerId: `local:b03:${i}`,
      faults: {
        afterCommit: () => {
          if (!replace) return;
          unlinkSync(target);
          writeFileSync(target, 'REPLACED-BY-SOMEONE-ELSE\n', 'utf8');
          replacedBigint = lstatSync(target, { bigint: true }).ino.toString(10);
        },
      },
    });

    const before = await provider.stat('a.md');
    const first = await provider.writeConditional('a.md', 'FIRST\n', before.contentVersion);
    const second = await provider.stat('a.md');
    replace = true;
    const raced = await provider.writeConditional('a.md', 'SECOND\n', second.contentVersion);

    const diskBigint = lstatSync(target, { bigint: true }).ino.toString(10);
    const diskNumber = lstatSync(target).ino;
    const diskIdentity = `${String(lstatSync(target).dev)}:${String(diskNumber)}`;
    stats.rounds += 1;

    if (raced.identity !== diskIdentity) {
      stats.evidenceDiffersFromDisk += 1;
    } else {
      stats.evidenceEqualsDisk += 1;
      const bigintSame = replacedBigint !== null && replacedBigint === diskBigint;
      if (bigintSame) stats.bigintEqualsDisk += 1;
      else stats.numberOnlyEqualsDisk += 1;
      if (failures.length < 10) {
        failures.push({
          round: i,
          committedIdentity: raced.identity,
          diskIdentity,
          replacedBigint,
          diskBigint,
          diskNumber: String(diskNumber),
          bigintSame,
          // 提交对象的 BigInt：从 committedIdentity 无法还原，这里单独再读一次
          note: 'committedIdentity 来自临时文件 rename 前的 number Stats',
        });
      }
    }
  }

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    stats,
    failures,
    interpretation: {
      providerCanDetectReplacement: stats.evidenceDiffersFromDisk,
      providerBlindToReplacement: stats.evidenceEqualsDisk,
      note:
        'evidenceEqualsDisk 才是失败；再按 BigInt 是否相同分成"文件系统复用身份"与' +
        '"Number 精度碰撞"两类，二者修复手段不同。',
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(JSON.stringify({ runId, stats, failures: failures.slice(0, 3) }, null, 1));
} finally {
  await cleanup(base);
}
