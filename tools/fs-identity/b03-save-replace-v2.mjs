/**
 * B03-v2：保存替换实验（A03 修正版）。
 *
 * 相对 B03-v1 的三处修正（v1 的结论不可用，保留原脚本与日志作为过程证据）：
 *   1. **先确认 status === 'COMMITTED'**。v1 直接在结果上读 `raced.identity`；
 *      若该次写入返回 CONFLICT/FAILED/UNKNOWN，`identity` 为 undefined，
 *      `undefined !== diskIdentity` 会被算成"正确识别了替换"——这是假阳性。
 *   2. **在删除之前读取真实提交对象的精确身份**。v1 只记录了替换对象的 BigInt，
 *      没有记录"本次提交产生的那只对象"的 BigInt，因此无法判断相等究竟来自
 *      "文件系统复用 ID"还是"Number 精度碰撞"。
 *   3. 正常保存（不替换）也必须先确认 COMMITTED，并核对提交证据与磁盘对象一致。
 *
 * 断言顺序：正常保存 COMMITTED → 替换保存 COMMITTED → 才允许进入身份比较。
 */
import { lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createLocalProvider } from '../../packages/storage/local-provider.ts';
import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-design-01/logs';
const rounds = Number(process.argv[2] ?? 150);
const runId = newRunId('b03v2');
const { base, dir } = await makeWorkspace(runId);

const REPLACED_BODY = 'REPLACED-BY-SOMEONE-ELSE\n';

function exact(abs) {
  const s = lstatSync(abs, { bigint: true });
  return {
    dev: s.dev.toString(10),
    ino: s.ino.toString(10),
    identity: `${s.dev.toString(10)}:${s.ino.toString(10)}`,
    numberIdentity: `${String(lstatSync(abs).dev)}:${String(lstatSync(abs).ino)}`,
  };
}

const stats = {
  rounds: 0,
  // 前置条件失败：这些轮次不进入任何身份结论
  normalNotCommitted: 0,
  normalIdentityMissing: 0,
  replacedNotCommitted: 0,
  replacedIdentityMissing: 0,
  // 可用轮次
  eligibleRounds: 0,
  // 正常保存：提交证据必须等于磁盘对象
  normalEvidenceMatchesDisk: 0,
  normalEvidenceMismatchDisk: 0,
  // 提交证据字符串本身是否等于真实 BigInt（H01 在"证据生成"这一层的表现）
  evidenceStringExact: 0,
  evidenceStringRounded: 0,
  // 替换后：Provider 能否识别
  replacementDetected: 0,
  replacementBlind: 0,
  // 在"识别失败"里按真实精确身份分类
  blindBecauseFilesystemReuse: 0,
  blindBecauseNumberCollision: 0,
  blindUnclassified: 0,
};
const anomalies = [];

try {
  for (let i = 0; i < rounds; i += 1) {
    const sub = path.join(dir, `r${String(i).padStart(4, '0')}`);
    await mkdir(sub, { recursive: true });
    const target = path.join(sub, 'a.md');
    await writeFile(target, 'ORIGINAL\n', 'utf8');

    /** 本次 afterCommit 时"刚提交成功的那只对象"的精确身份 */
    let committedObject = null;
    let replacementObject = null;
    let replaceNow = false;

    const provider = createLocalProvider({
      rootDir: sub,
      providerId: `local:b03v2:${i}`,
      faults: {
        afterCommit: () => {
          // ① 先读：此刻，目标路径上的对象就是本次 rename 提交的那一只
          committedObject = exact(target);
          if (!replaceNow) return;
          // ② 再删、③ 再建替换对象、④ 再读替换对象
          unlinkSync(target);
          writeFileSync(target, REPLACED_BODY, 'utf8');
          replacementObject = exact(target);
        },
      },
    });

    const before = await provider.stat('a.md');
    const normal = await provider.writeConditional('a.md', 'FIRST\n', before.contentVersion);
    stats.rounds += 1;

    if (normal.status !== 'COMMITTED') {
      stats.normalNotCommitted += 1;
      if (anomalies.length < 5) anomalies.push({ round: i, stage: 'normal', result: normal });
      continue;
    }
    if (typeof normal.identity !== 'string') {
      stats.normalIdentityMissing += 1;
      if (anomalies.length < 5) anomalies.push({ round: i, stage: 'normal-identity-missing', result: normal });
      continue;
    }

    const diskAfterNormal = exact(target);
    if (normal.identity === diskAfterNormal.identity) stats.normalEvidenceMatchesDisk += 1;
    else {
      stats.normalEvidenceMismatchDisk += 1;
      if (anomalies.length < 5) {
        anomalies.push({ round: i, stage: 'normal', committedIdentity: normal.identity, disk: diskAfterNormal });
      }
    }

    // 提交证据串里的 ino 是否等于真实 BigInt —— 与 H01 直接相关
    const inoPart = normal.identity.slice(normal.identity.indexOf(':') + 1);
    if (BigInt(inoPart) === BigInt(diskAfterNormal.ino)) stats.evidenceStringExact += 1;
    else stats.evidenceStringRounded += 1;

    // 替换保存
    const second = await provider.stat('a.md');
    replaceNow = true;
    const raced = await provider.writeConditional('a.md', 'SECOND\n', second.contentVersion);

    if (raced.status !== 'COMMITTED') {
      stats.replacedNotCommitted += 1;
      if (anomalies.length < 5) anomalies.push({ round: i, stage: 'replaced', result: raced });
      continue;
    }
    if (typeof raced.identity !== 'string') {
      stats.replacedIdentityMissing += 1;
      if (anomalies.length < 5) anomalies.push({ round: i, stage: 'replaced-identity-missing', result: raced });
      continue;
    }

    // 到这里才是可判定轮次
    stats.eligibleRounds += 1;
    const diskAfterReplace = exact(target);

    if (raced.identity !== diskAfterReplace.identity) {
      stats.replacementDetected += 1;
      continue;
    }

    stats.replacementBlind += 1;
    // 只有"身份相等"被真实捕获时，才按精确身份分类
    if (committedObject === null || replacementObject === null) {
      stats.blindUnclassified += 1;
    } else if (committedObject.ino === replacementObject.ino) {
      stats.blindBecauseFilesystemReuse += 1;
    } else {
      stats.blindBecauseNumberCollision += 1;
    }
    if (anomalies.length < 5) {
      anomalies.push({
        round: i,
        stage: 'replacement-blind',
        committedIdentity: raced.identity,
        committedObject,
        replacementObject,
        diskAfterReplace,
        reproduced: true,
      });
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
      eligibleRounds: '同时满足"两次写入都 COMMITTED 且都带 identity"的轮次',
      replacementDetected: '提交证据 ≠ 替换后磁盘身份（正确识别替换）',
      replacementBlind: '提交证据 = 替换后磁盘身份（真正的问题，才可称"精度/复用导致误判"）',
      classificationRule:
        '仅当 replacementBlind 且两只对象的精确 ino 可读时分类：ino 相同 → 文件系统复用；ino 不同 → Number 精度碰撞',
      nonConclusion:
        'normalNotCommitted / normalIdentityMissing / replacedNotCommitted / replacedIdentityMissing 不是任何一方的证据，' +
        '它们只说明该轮不可判定。v1 把它们误算成"正确识别"。',
    },
    scriptSha256: sha256(await readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), report);
  console.log(JSON.stringify({ runId, stats, anomalies: anomalies.slice(0, 3) }, null, 1));
} finally {
  await cleanup(base);
}
