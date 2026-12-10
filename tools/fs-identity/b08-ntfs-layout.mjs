/**
 * B08：NTFS 身份布局实测（A01 取证）。
 *
 * 目的：不靠资料断言，直接测出本机 `ino` 的位段结构，回答四个问题：
 *   1. `ino` 是否 = (高 16 位) << 48 | (低 48 位)；
 *   2. 连续新建文件时，高 16 位与低 48 位各自怎么走；
 *   3. 同名删除重建时，低 48 位（MFT 记录号）是否被复用、高 16 位（序列号）是否 +1；
 *   4. `dev` 是否等于卷序列号（fsutil 输出对照）。
 *
 * 本脚本只读取与"临时目录内自建文件"的身份，不对任何用户项目目录做破坏性操作。
 */
import { unlinkSync, writeFileSync } from 'node:fs';
import { lstatSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-design-01/logs';
const RECORD_BITS = 48n;
const RECORD_MASK = (1n << RECORD_BITS) - 1n;

const runId = newRunId('b08');
const { base, dir } = await makeWorkspace(runId);

function rawIdentity(abs) {
  const info = lstatSync(abs, { bigint: true });
  return { dev: info.dev, ino: info.ino, birthtimeNs: info.birthtimeNs };
}

function decompose(ino) {
  return {
    ino: ino.toString(10),
    hex: `0x${ino.toString(16)}`,
    seqHi16: (ino >> RECORD_BITS).toString(10),
    recordLo48: (ino & RECORD_MASK).toString(10),
    safeInteger: ino <= BigInt(Number.MAX_SAFE_INTEGER),
    asNumber: String(Number(ino)),
    numberIsExact: BigInt(Number(ino)) === ino,
  };
}

const bulkCount = Number(process.argv[2] ?? 2000);
const recreateRounds = Number(process.argv[3] ?? 300);

const bulkDir = path.join(dir, 'bulk');
const recreateDir = path.join(dir, 'recreate');
await mkdir(bulkDir, { recursive: true });
await mkdir(recreateDir, { recursive: true });

/* ---------- 阶段 1：连续新建，观察位段走向 ---------- */
const bulk = [];
for (let i = 0; i < bulkCount; i += 1) {
  const p = path.join(bulkDir, `f${String(i).padStart(5, '0')}.md`);
  writeFileSync(p, `# ${i}\n`, 'utf8');
  const { dev, ino } = rawIdentity(p);
  bulk.push({ i, dev: dev.toString(10), ...decompose(ino) });
}

const bulkStats = (() => {
  const recDeltas = new Map();
  const seqDeltas = new Map();
  let recNonMonotonic = 0;
  let seqRepeats = 0;
  const byRec = new Map();
  for (let i = 1; i < bulk.length; i += 1) {
    const dRec = BigInt(bulk[i].recordLo48) - BigInt(bulk[i - 1].recordLo48);
    const dSeq = BigInt(bulk[i].seqHi16) - BigInt(bulk[i - 1].seqHi16);
    recDeltas.set(dRec.toString(), (recDeltas.get(dRec.toString()) ?? 0) + 1);
    seqDeltas.set(dSeq.toString(), (seqDeltas.get(dSeq.toString()) ?? 0) + 1);
    if (dRec <= 0n) recNonMonotonic += 1;
    if (dSeq === 0n) seqRepeats += 1;
    byRec.set(bulk[i].recordLo48, (byRec.get(bulk[i].recordLo48) ?? 0) + 1);
  }
  const recDup = [...byRec.values()].filter((n) => n > 1).length;
  const unsafe = bulk.filter((b) => !b.safeInteger).length;
  const inexact = bulk.filter((b) => !b.numberIsExact).length;
  const distinctNumbers = new Set(bulk.map((b) => b.asNumber)).size;
  const distinctIno = new Set(bulk.map((b) => b.ino)).size;
  const seqMin = bulk.reduce((m, b) => (BigInt(b.seqHi16) < BigInt(m) ? b.seqHi16 : m), bulk[0].seqHi16);
  const seqMax = bulk.reduce((m, b) => (BigInt(b.seqHi16) > BigInt(m) ? b.seqHi16 : m), bulk[0].seqHi16);
  const recMin = bulk.reduce((m, b) => (BigInt(b.recordLo48) < BigInt(m) ? b.recordLo48 : m), bulk[0].recordLo48);
  const recMax = bulk.reduce((m, b) => (BigInt(b.recordLo48) > BigInt(m) ? b.recordLo48 : m), bulk[0].recordLo48);
  return {
    created: bulk.length,
    recordLo48: { min: recMin, max: recMax, distinct: byRec.size, duplicatedValues: recDup, nonMonotonicSteps: recNonMonotonic },
    seqHi16: { min: seqMin, max: seqMax, unchangedSteps: seqRepeats },
    recordDeltaHistogram: Object.fromEntries([...recDeltas.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).slice(0, 12)),
    seqDeltaHistogram: Object.fromEntries([...seqDeltas.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).slice(0, 12)),
    inoUnsafe: unsafe,
    numberInexact: inexact,
    distinctIno,
    distinctNumbers,
  };
})();

/* ---------- 阶段 2：同名删除重建，观察是否复用低 48 位 ---------- */
const recreate = [];
const target = path.join(recreateDir, 'a.md');
writeFileSync(target, 'ROUND-0\n', 'utf8');
let prev = rawIdentity(target);
for (let r = 1; r <= recreateRounds; r += 1) {
  unlinkSync(target);
  writeFileSync(target, `ROUND-${r}\n`, 'utf8');
  const now = rawIdentity(target);
  const dIno = now.ino - prev.ino;
  recreate.push({
    round: r,
    before: decompose(prev.ino),
    after: decompose(now.ino),
    deltaIno: dIno.toString(10),
    deltaIs2Pow48: dIno === (1n << RECORD_BITS),
    recordReused: (prev.ino & RECORD_MASK) === (now.ino & RECORD_MASK),
    seqIncrementedBy1: (now.ino >> RECORD_BITS) === (prev.ino >> RECORD_BITS) + 1n,
    fullIdentityEqual: prev.ino === now.ino,
  });
  prev = now;
}

const recreateStats = (() => {
  const n = recreate.length;
  return {
    rounds: n,
    recordReusedAll: recreate.filter((x) => x.recordReused).length,
    seqPlusOneAll: recreate.filter((x) => x.seqIncrementedBy1).length,
    deltaExactly2Pow48: recreate.filter((x) => x.deltaIs2Pow48).length,
    fullIdentityEverEqual: recreate.filter((x) => x.fullIdentityEqual).length,
    distinctDeltaIno: [...new Set(recreate.map((x) => x.deltaIno))].slice(0, 6),
    firstRecordLo48: recreate[0].before.recordLo48,
    lastRecordLo48: recreate[n - 1].after.recordLo48,
    firstSeqHi16: recreate[0].before.seqHi16,
    lastSeqHi16: recreate[n - 1].after.seqHi16,
    seqSpaceRemaining: (65535n - BigInt(recreate[n - 1].after.seqHi16)).toString(10),
  };
})();

/* ---------- 卷序列号对照（只读命令，失败不影响结论） ---------- */
let volumeSerial = null;
let volumeSerialSource = null;
try {
  const { execFileSync } = await import('node:child_process');
  // `fsutil` 在本机某些权限组合下会失败；`vol` 更稳定，两个都试，取先成功的
  const attempts = [
    ['fsutil', ['fsinfo', 'volumeinfo', path.parse(dir).root]],
    ['cmd', ['/c', 'vol', path.parse(dir).root.replace(/[\\/]+$/, '')]],
  ];
  for (const [cmd, args] of attempts) {
    try {
      const out = execFileSync(cmd, args, { encoding: 'latin1' });
      const m = out.match(/([0-9a-fA-F]{4}-[0-9a-fA-F]{4})/) ?? out.match(/Serial Number\s*:\s*([0-9a-fA-F]+)/i);
      if (m) {
        volumeSerial = m[1].replace('-', '').toLowerCase();
        volumeSerialSource = `${cmd} ${args.join(' ')}`;
        break;
      }
    } catch {
      // 换下一个来源
    }
  }
} catch (error) {
  volumeSerial = `unavailable: ${error?.message ?? String(error)}`;
}
const devDecimal = rawIdentity(target).dev.toString(10);
const devHex = `0x${rawIdentity(target).dev.toString(16)}`;

const report = {
  runId,
  createdAt: new Date().toISOString(),
  workspace: base,
  layoutHypothesis: 'ino = (seqHi16 << 48) | recordLo48',
  bulk: { sample: bulk.slice(0, 5), stats: bulkStats },
  recreate: { sample: recreate.slice(0, 5), tail: recreate.slice(-3), stats: recreateStats },
  volume: {
    dev: devDecimal,
    devHex,
    fsutilSerialNumber: volumeSerial,
    serialNumberSource: volumeSerialSource,
    matches: volumeSerial !== null && /^[0-9a-f]+$/.test(String(volumeSerial))
      ? BigInt(`0x${volumeSerial}`) === rawIdentity(target).dev
      : null,
  },
  scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
};

await writeJson(path.join(OUT, `${runId}.json`), report);
console.log(JSON.stringify({ runId, bulkStats, recreateStats, volume: report.volume }, null, 1));

await rm(base, { recursive: true, force: true }).catch(() => undefined);
await cleanup(base);
