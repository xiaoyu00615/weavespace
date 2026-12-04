/**
 * 环境与基线快照（调查可复现性的最小集合）。
 *
 * 记录：Windows 构建、Node 版本、卷与文件系统、临时目录是否与仓库同卷、
 * Git 基线、以及当前 ino 代次，便于判断"本轮结论在什么环境成立"。
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  } catch (err) {
    return `ERROR: ${String(err?.message ?? err).split('\n')[0]}`;
  }
};

const repo = process.cwd();
const tmp = os.tmpdir();
const probeFile = path.join(tmp, `.ws-env-probe-${process.pid}`);
try {
  const { writeFileSync, rmSync } = await import('node:fs');
  writeFileSync(probeFile, 'probe');
  const big = lstatSync(probeFile, { bigint: true });
  const num = lstatSync(probeFile);
  const repoStat = statSync(repo, { bigint: true });

  const report = {
    capturedAt: new Date().toISOString(),
    os: {
      release: os.release(),
      platform: process.platform,
      arch: process.arch,
      version: run('cmd', ['/c', 'ver']),
    },
    node: process.version,
    npm: run('npm', ['--version']),
    volumes: run('powershell', [
      '-NoProfile',
      '-Command',
      'Get-Volume | Select-Object DriveLetter,FileSystem,Size | Format-Table -AutoSize | Out-String',
    ]),
    fsutil: {
      c: run('fsutil', ['fsinfo', 'volumeinfo', 'C:']),
      d: run('fsutil', ['fsinfo', 'volumeinfo', 'D:']),
    },
    temp: {
      dir: tmp,
      volumeSerial: String(big.dev),
      sampleIno: big.ino.toString(10),
      sampleInoAsNumber: String(num.ino),
      numberMatchesBigInt: String(big.ino) === String(num.ino),
      inoAboveSafeInteger: !Number.isSafeInteger(Number(big.ino)),
      generation: (big.ino >> 48n).toString(10),
    },
    repo: {
      dir: repo,
      volumeSerial: repoStat.dev.toString(10),
      sameVolumeAsTemp: repoStat.dev.toString(10) === big.dev.toString(10),
    },
    git: {
      branch: run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
      head: run('git', ['rev-parse', 'HEAD']),
      main: run('git', ['rev-parse', 'main']),
      originMain: run('git', ['rev-parse', 'origin/main']),
      status: run('git', ['status', '--porcelain=v1']),
    },
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  const { rmSync } = await import('node:fs');
  rmSync(probeFile, { force: true });
}
