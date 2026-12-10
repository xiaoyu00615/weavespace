/**
 * 扫描：在同一卷上大量创建/删除文件，检查
 *  (a) number Stats 的 ino 是否为 0（libuv 取不到文件索引时的退化值）；
 *  (b) 不同路径是否出现相同的 number 口径 dev:ino 文本（身份碰撞/复用）。
 * 只读统计，不写仓库。
 */
import { mkdtemp, rm, writeFile, unlink, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs = 6, perDir = 400;
const base = await mkdtemp(join(tmpdir(), 'collide-'));
const map = new Map();
let zeros = 0, total = 0, dupAcrossPaths = 0;
const dupSamples = [];
for (let d = 0; d < dirs; d++) {
  const sub = join(base, `d${d}`);
  await (await import('node:fs/promises')).mkdir(sub, { recursive: true });
  for (let i = 0; i < perDir; i++) {
    const p = join(sub, `f${i}.txt`);
    await writeFile(p, 'x');
    const s = await lstat(p);
    total += 1;
    if (s.ino === 0 || s.dev === 0) zeros += 1;
    const key = `${s.dev}:${s.ino}`;
    const prev = map.get(key);
    if (prev && prev !== p) { dupAcrossPaths += 1; if (dupSamples.length < 5) dupSamples.push({ key, prev, now: p }); }
    else map.set(key, p);
  }
}
// 同时检查 bigint 口径是否也有 0
let bigZeros = 0;
for (const [key] of [...map].slice(0, 200)) {
  const p = map.get(key);
  const b = await lstat(p, { bigint: true });
  if (b.ino === 0n || b.dev === 0n) bigZeros += 1;
}
await rm(base, { recursive: true, force: true });
console.log(JSON.stringify({ filesCreated: total, zeroIdentity: zeros, bigintZeroIdentitySampled: bigZeros, duplicateIdentityAcrossPaths: dupAcrossPaths, samples: dupSamples, distinctIdentities: map.size }, null, 2));
