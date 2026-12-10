/**
 * 决定性证据：在真实 NTFS 上找到两个**不同**文件，它们的
 *   (a) bigint 精确 dev:ino 不同；
 *   (b) number Stats 的 `dev:ino` 文本完全相同（>2^53 的舍入桶碰撞）。
 * 然后用 Provider 的公开入口验证：把 A 的身份当作 expectedIdentity 去回收 B，
 * 观察 Provider 是否误判为"源对象没变"。
 */
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalProvider } from 'file:///D:/Workspace/projects/weavespace/packages/storage/index.ts';
import { lstatSync } from 'node:fs';

const base = await mkdtemp(join(tmpdir(), 'collide-proof-'));
const root = join(base, 'root');
await mkdir(root, { recursive: true });
const provider = createLocalProvider({ rootDir: root, providerId: 'local:collision-proof' });

const seen = new Map();
let pair = null;
const MAX = 8000;
for (let i = 0; i < MAX && !pair; i++) {
  const name = `f${i}.txt`;
  const abs = join(root, name);
  await writeFile(abs, 'x');
  const num = lstatSync(abs);                 // 生产 identityOf / trashEntry 用的口径
  const big = lstatSync(abs, { bigint: true });
  const key = `${num.dev}:${num.ino}`;
  const bigKey = `${big.dev}:${big.ino}`;
  if (seen.has(key)) {
    const prev = seen.get(key);
    // 只在**精确身份不同**时才算碰撞（同一对象重复出现不算）
    if (prev.bigKey !== bigKey) { pair = { a: prev, b: { name, key, bigKey } }; }
  } else {
    seen.set(key, { name, key, bigKey });
  }
}
if (!pair) {
  await rm(base, { recursive: true, force: true });
  console.log(JSON.stringify({ found: false, scanned: seen.size }));
  process.exit(0);
}

const pathA = pair.a.name, pathB = pair.b.name;
const stale = await provider.identityOf(pathA);
const fresh = await provider.identityOf(pathB);
const beforeBytes = await readFile(join(root, pathB), 'utf8');

const res = await provider.trashEntry('op-collide-0001', pathB, stale);

console.log(JSON.stringify({
  found: true,
  scanned: seen.size,
  fileA: { path: pair.a.name, exactBigint: pair.a.bigKey, numberText: pair.a.key },
  fileB: { path: pair.b.name, exactBigint: pair.b.bigKey, numberText: pair.b.key },
  exactIdentitiesDiffer: pair.a.bigKey !== pair.b.bigKey,
  numberTextsEqual: pair.a.key === pair.b.key,
  identityOfA: stale,
  identityOfB: fresh,
  identityTextEqual: stale === fresh,
  trashEntryStatus: res.status,
  trashEntryErrorCode: res.errorCode ?? null,
  fileBStillAtSourcePath: existsSync(join(root, pathB)),
  payloadExists: existsSync(join(root, '.weavespace', 'trash', 'op-collide-0001', 'payload')),
  fileBBytesUnchanged: existsSync(join(root, pathB)) ? (await readFile(join(root, pathB), 'utf8')) === beforeBytes : null,
}, null, 2));
await rm(base, { recursive: true, force: true });
