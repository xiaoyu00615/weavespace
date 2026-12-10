/**
 * B04：回收对象替换实验（复现 Suite 89 `P2-01t` 的生产路径）。
 *
 * create → identity → unlink → 同名 recreate → trashEntry(staleIdentity)。
 * 期望 REJECTED / ERR_ENTRY_SOURCE_CHANGED；失败时是 MOVED —— 即把替换对象搬走了。
 */
import { existsSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createLocalProvider } from '../../packages/storage/local-provider.ts';
import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const rounds = Number(process.argv[2] ?? 200);
const runId = newRunId('b04');
const { base, dir } = await makeWorkspace(runId);

const stats = {
  rounds: 0,
  rejected: 0,
  moved: 0,
  unknown: 0,
  other: 0,
  movenWithBigintReuse: 0,
  movedWithNumberCollisionOnly: 0,
};
const failures = [];

try {
  for (let i = 0; i < rounds; i += 1) {
    const sub = path.join(dir, `r${i}`);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(sub, { recursive: true });
    const target = path.join(sub, 'a.md');

    await writeFile(target, '# ORIGINAL\n', 'utf8');
    const provider = createLocalProvider({ rootDir: sub, providerId: `local:b04:${i}` });
    const originalBigint = lstatSync(target, { bigint: true }).ino.toString(10);
    const stale = await provider.identityOf('a.md');
    const staleNumber = lstatSync(target).ino;

    unlinkSync(target);
    writeFileSync(target, '# REPLACED\n', 'utf8');
    const replacedBigint = lstatSync(target, { bigint: true }).ino.toString(10);
    const replacedNumber = lstatSync(target).ino;

    const res = await provider.trashEntry(`op-prov-${String(i).padStart(4, '0')}`, 'a.md', stale);
    stats.rounds += 1;

    if (res.status === 'REJECTED') stats.rejected += 1;
    else if (res.status === 'MOVED') {
      stats.moved += 1;
      const bigintSame = originalBigint === replacedBigint;
      if (bigintSame) stats.movenWithBigintReuse += 1;
      else stats.movedWithNumberCollisionOnly += 1;
      if (failures.length < 10) {
        failures.push({
          round: i,
          status: res.status,
          stale,
          staleBigint: originalBigint,
          staleNumber: String(staleNumber),
          replacedBigint,
          replacedNumber: String(replacedNumber),
          bigintSame,
          payloadExists: existsSync(path.join(sub, '.weavespace', 'trash', `op-prov-${String(i).padStart(4, '0')}`, 'payload')),
          sourceStillThere: existsSync(target),
        });
      }
    } else if (res.status === 'UNKNOWN') stats.unknown += 1;
    else stats.other += 1;
  }

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    stats,
    failures,
    interpretation: {
      destructiveMisjudgementObserved: stats.moved,
      note:
        'moved 表示 Provider 认为替换对象仍是原对象并把用户文件搬进了回收区；' +
        '按 BigInt 是否相同可区分"文件系统复用身份"与"Number 精度碰撞"。',
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(JSON.stringify({ runId, stats, failures: failures.slice(0, 3) }, null, 1));
} finally {
  await cleanup(base);
}
