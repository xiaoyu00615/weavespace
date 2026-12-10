/**
 * B07：并发与环境影响实验。
 *
 * 目的不是"跑通并发"，而是回答一个方法论问题：
 * **并发是不是身份问题的必要条件？**
 *
 * 做法：同一进程内做 3 组对照（串行 / 4 路并发 / 16 路并发），
 * 每组都是"创建 → 读身份 → 删除 → 同名重建 → 读身份"，统计：
 * - 身份是否唯一（不同文件是否拿到同一个 identity 字符串）；
 * - 重建前后是否被判成同一对象；
 * - 是否出现读取异常。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const runId = newRunId('b07');
const { base, dir } = await makeWorkspace(runId);

const idOf = (abs) => {
  const info = lstatSync(abs, { bigint: true });
  return `${info.dev.toString(10)}:${info.ino.toString(10)}`;
};

async function cycle(root, name) {
  const target = path.join(root, `${name}.md`);
  await writeFile(target, `# ${name}\n`, 'utf8');
  const before = idOf(target);
  await rm(target);
  await writeFile(target, `# ${name}-replaced\n`, 'utf8');
  const after = idOf(target);
  return { name, before, after, same: before === after };
}

async function group(concurrency, rounds) {
  const gdir = path.join(dir, `c${concurrency}`);
  await mkdir(gdir, { recursive: true });
  const outcomes = [];
  const started = Date.now();

  for (let i = 0; i < rounds; i += concurrency) {
    const batch = [];
    for (let k = 0; k < concurrency; k += 1) batch.push(cycle(gdir, `f${i + k}`));
    outcomes.push(...(await Promise.all(batch)));
  }

  const identities = new Set();
  let duplicates = 0;
  for (const outcome of outcomes) {
    if (identities.has(outcome.before)) duplicates += 1;
    identities.add(outcome.before);
  }

  return {
    concurrency,
    rounds,
    durationMs: Date.now() - started,
    cycles: outcomes.length,
    identitiesSeen: identities.size,
    duplicateIdentitiesAmongLiveFiles: duplicates,
    recreateJudgedSameObject: outcomes.filter((o) => o.same).length,
    samples: outcomes.slice(0, 3),
  };
}

try {
  const serial = await group(1, 200);
  const parallel4 = await group(4, 200);
  const parallel16 = await group(16, 400);

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    groups: [serial, parallel4, parallel16],
    interpretation: {
      concurrencyNecessary:
        serial.recreateJudgedSameObject > 0 || serial.duplicateIdentitiesAmongLiveFiles > 0
          ? '串行组已出现，说明并发不是必要条件'
          : '串行组未出现；并发组出现与否只能说明并发是放大因素，不能倒推因果',
      note:
        '本实验只检验"并发是否改变身份分配"，不检验生产代码里的事务级并发语义（那属于另一层）。',
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(JSON.stringify({ runId, groups: result.groups.map(({ samples, ...rest }) => rest) }, null, 1));
} finally {
  await cleanup(base);
}
