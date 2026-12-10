/**
 * FS-IDENTITY-INV-01 实验公共库（调查用，不进入生产依赖链）。
 *
 * 只做三件事：
 * 1. 生成 runId 与独立临时目录（绝不触碰真实用户项目目录）；
 * 2. 以**多种入口**读取同一个对象的身份，并保留原始类型信息；
 * 3. 把实验输出写成 JSON（原始字节，不做清洗）。
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { lstatSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function newRunId(tag) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${tag}-${stamp}-${randomUUID().slice(0, 8)}`;
}

export async function makeWorkspace(runId) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ws-fsid-'));
  const dir = path.join(base, runId);
  await mkdir(dir, { recursive: true });
  return { base, dir };
}

export async function cleanup(base) {
  await rm(base, { recursive: true, force: true }).catch(() => undefined);
}

/** 把任意 Stats 的身份字段完整摊开：原始类型、十进制、十六进制、安全整数判定。 */
export function describeIdentity(stats, label) {
  const dev = stats.dev;
  const ino = stats.ino;
  const asBig = (v) => (typeof v === 'bigint' ? v : BigInt(v));
  return {
    label,
    dev: {
      raw: String(dev),
      type: typeof dev,
      decimal: asBig(dev).toString(10),
      hex: `0x${asBig(dev).toString(16)}`,
      safeInteger: Number.isSafeInteger(Number(dev)),
    },
    ino: {
      raw: String(ino),
      type: typeof ino,
      decimal: asBig(ino).toString(10),
      hex: `0x${asBig(ino).toString(16)}`,
      safeInteger: Number.isSafeInteger(Number(ino)),
      // libuv 在 Windows 上把 64 位文件索引拆成 hi32/lo32；拆开看才能知道丢了哪一段
      hi32: (asBig(ino) >> 32n).toString(10),
      lo32: (asBig(ino) & 0xffffffffn).toString(10),
    },
    identityString: `${String(dev)}:${String(ino)}`,
    bigintIdentityString: `${asBig(dev).toString(10)}:${asBig(ino).toString(10)}`,
  };
}

/** 同一路径的四种入口 + 真实句柄。返回数组，便于逐项比对。 */
export async function inspectAllEntries(absPath) {
  const out = [];
  out.push(describeIdentity(lstatSync(absPath), 'lstat(default)'));
  out.push(describeIdentity(lstatSync(absPath, { bigint: true }), 'lstat(bigint)'));
  out.push(describeIdentity(statSync(absPath), 'stat(default)'));
  out.push(describeIdentity(statSync(absPath, { bigint: true }), 'stat(bigint)'));

  const handle = await open(absPath, 'r');
  try {
    out.push(describeIdentity(await handle.stat(), 'handle.stat(default)'));
    out.push(describeIdentity(await handle.stat({ bigint: true }), 'handle.stat(bigint)'));
  } finally {
    await handle.close();
  }
  return out;
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** 极简 JSON 证据写出：调用方负责决定目录。 */
export async function writeJson(filePath, data) {
  const { writeFile } = await import('node:fs/promises');
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}
