/**
 * B01：数值精度实验。
 *
 * 目的不是"证明 ino 超过 MAX_SAFE_INTEGER 所以有 bug"，而是逐项核对：
 * - 默认 Stats 与 BigInt Stats 对**同一个对象**给出的十进制/十六进制值是否一致；
 * - 默认值转字符串发生在精度损失**之前还是之后**；
 * - Provider 的 identityOf 输出与哪一种入口一致。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { createLocalProvider } from '../../packages/storage/local-provider.ts';
import {
  cleanup,
  inspectAllEntries,
  makeWorkspace,
  newRunId,
  sha256,
  writeJson,
} from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const runId = newRunId('b01');
const { base, dir } = await makeWorkspace(runId);

try {
  const target = path.join(dir, 'probe.md');
  await writeFile(target, '# B01\n', 'utf8');

  const entries = await inspectAllEntries(target);
  const provider = createLocalProvider({ rootDir: dir, providerId: 'local:b01' });
  const providerIdentity = await provider.identityOf('probe.md');

  const bigintEntry = entries.find((entry) => entry.label === 'lstat(bigint)');
  const defaultEntry = entries.find((entry) => entry.label === 'lstat(default)');

  // 逐项比对：默认入口的十进制串是否等于 BigInt 精确值的十进制串
  const comparisons = entries.map((entry) => ({
    label: entry.label,
    matchesBigIntLstatIno: entry.ino.decimal === bigintEntry.ino.decimal,
    matchesBigIntLstatDev: entry.dev.decimal === bigintEntry.dev.decimal,
    identityStringEqualsBigIntForm: entry.identityString === bigintEntry.bigintIdentityString,
  }));

  const findings = {
    runId,
    createdAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      tmpdir: os.tmpdir(),
      workspace: base,
    },
    target,
    entries,
    providerIdentity,
    comparisons,
    conclusions: {
      sameObjectAllEntriesAgree:
        new Set(entries.map((entry) => entry.ino.decimal)).size === 1 &&
        new Set(entries.map((entry) => entry.dev.decimal)).size === 1,
      defaultInoLosesPrecision: defaultEntry.ino.decimal !== bigintEntry.ino.decimal,
      providerMatchesDefault: providerIdentity === `${defaultEntry.dev.raw}:${defaultEntry.ino.raw}`,
      providerMatchesBigInt: providerIdentity === bigintEntry.bigintIdentityString,
      inoAboveSafeInteger: !bigintEntry.ino.safeInteger,
      // 关键判定：只有"超过安全整数"且"默认入口确实给出了不同的十进制值"才算真精度损失
      precisionLossObserved:
        !bigintEntry.ino.safeInteger && defaultEntry.ino.decimal !== bigintEntry.ino.decimal,
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), findings);
  console.log(JSON.stringify(findings, null, 2));
} finally {
  await cleanup(base);
}
