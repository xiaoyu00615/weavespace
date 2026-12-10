/**
 * B04-v2：回收对象替换实验（A04 修正版）。
 *
 * v1 只统计 `status === 'REJECTED'` 就把整轮记成"正确识别源对象变化"。
 * 这不够：任何别的原因（占位被占、路径越界、根漂移、IO 错误）都会 REJECTED。
 *
 * v2 要求**四条同时成立**才算正确识别：
 *   1. status === 'REJECTED'
 *   2. errorCode === 'ERR_ENTRY_SOURCE_CHANGED'
 *   3. 替换对象仍然存在于原路径
 *   4. 替换对象正文逐字节未变（sha256 相同）
 *   5. 回收区不存在 payload
 *
 * 不满足其中任何一条的拒绝，单独计入 `rejectedOtherReason`，不得算作正确识别。
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createLocalProvider } from '../../packages/storage/local-provider.ts';
import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-design-01/logs';
const rounds = Number(process.argv[2] ?? 150);
const runId = newRunId('b04v2');
const { base, dir } = await makeWorkspace(runId);

const REPLACED_BODY = '# REPLACED\n';
const replacedSha = createHash('sha256').update(REPLACED_BODY).digest('hex');

function exact(abs) {
  const s = lstatSync(abs, { bigint: true });
  const n = lstatSync(abs);
  return {
    dev: s.dev.toString(10),
    ino: s.ino.toString(10),
    identity: `${s.dev.toString(10)}:${s.ino.toString(10)}`,
    numberIdentity: `${String(n.dev)}:${String(n.ino)}`,
  };
}

const stats = {
  rounds: 0,
  correctlyRejected: 0,
  rejectedOtherReason: 0,
  moved: 0,
  unknown: 0,
  other: 0,
  // 破坏性误判的分类（只有 moved 才谈得上）
  movedWithFilesystemReuse: 0,
  movedWithNumberCollisionOnly: 0,
  movedUnclassified: 0,
};
const anomalies = [];

try {
  for (let i = 0; i < rounds; i += 1) {
    const sub = path.join(dir, `r${String(i).padStart(4, '0')}`);
    await mkdir(sub, { recursive: true });
    const target = path.join(sub, 'a.md');
    const opId = `op-prov-${String(i).padStart(4, '0')}`;
    const payloadAbs = path.join(sub, '.weavespace', 'trash', opId, 'payload');
    const opDirAbs = path.join(sub, '.weavespace', 'trash', opId);

    await writeFile(target, '# ORIGINAL\n', 'utf8');
    const provider = createLocalProvider({ rootDir: sub, providerId: `local:b04v2:${i}` });
    const originalExact = exact(target);
    const stale = await provider.identityOf('a.md');

    unlinkSync(target);
    writeFileSync(target, REPLACED_BODY, 'utf8');
    const replacedExact = exact(target);

    const res = await provider.trashEntry(opId, 'a.md', stale);
    stats.rounds += 1;

    if (res.status === 'MOVED') {
      stats.moved += 1;
      if (originalExact.ino === replacedExact.ino) stats.movedWithFilesystemReuse += 1;
      else stats.movedWithNumberCollisionOnly += 1;
      if (anomalies.length < 5) {
        anomalies.push({ round: i, stage: 'moved', stale, originalExact, replacedExact, res });
      }
      continue;
    }
    if (res.status === 'UNKNOWN') {
      stats.unknown += 1;
      continue;
    }
    if (res.status !== 'REJECTED') {
      stats.other += 1;
      if (anomalies.length < 5) anomalies.push({ round: i, stage: 'other', res });
      continue;
    }

    // REJECTED：逐条核对四条证据
    const checks = {
      errorCodeIsSourceChanged: res.errorCode === 'ERR_ENTRY_SOURCE_CHANGED',
      replacementStillExists: existsSync(target),
      replacementBytesUnchanged: existsSync(target)
        ? createHash('sha256').update(await readFile(target)).digest('hex') === replacedSha
        : false,
      replacementSizeUnchanged: existsSync(target) ? (await stat(target)).size === Buffer.byteLength(REPLACED_BODY) : false,
      noPayload: !existsSync(payloadAbs),
    };
    const allOk =
      checks.errorCodeIsSourceChanged &&
      checks.replacementStillExists &&
      checks.replacementBytesUnchanged &&
      checks.replacementSizeUnchanged &&
      checks.noPayload;

    if (allOk) {
      stats.correctlyRejected += 1;
    } else {
      stats.rejectedOtherReason += 1;
      if (anomalies.length < 5) {
        anomalies.push({
          round: i,
          stage: 'rejected-but-not-proven',
          stale,
          originalExact,
          replacedExact,
          res,
          checks,
          opDirSurvived: existsSync(opDirAbs),
        });
      }
    }
  }

  const report = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    rounds,
    stats,
    anomalies,
    interpretation: {
      correctlyRejected:
        'REJECTED + ERR_ENTRY_SOURCE_CHANGED + 替换对象仍在 + 正文逐字节未变 + 回收区无 payload，五条同时成立',
      rejectedOtherReason: '被拒绝，但不是"识别出源对象已变化"——不得计入正确识别',
      moved: '破坏性误判：把替换对象搬进了回收区',
      nonConclusion: 'correctlyRejected 只证明"这次没有被破坏"，不证明身份机制能区分编号复用（见 B08）。',
    },
    scriptSha256: sha256(await readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), report);
  console.log(JSON.stringify({ runId, stats, anomalies: anomalies.slice(0, 2) }, null, 1));
} finally {
  await cleanup(base);
}
