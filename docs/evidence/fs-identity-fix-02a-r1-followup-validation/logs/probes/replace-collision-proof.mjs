/**
 * 确定性复现 Suite 89 P2-01t 的失效条件：
 *  1) 在同一目录里找到两个相邻文件 A、B，其 number 口径 `dev:ino` 文本相同（真实 NTFS 舍入桶）；
 *  2) 记下 A 的身份 → 删除 A → 把 B **rename** 成 A 的名字（真实"源对象被替换"）；
 *  3) 用 A 的旧身份调用 Provider.trashEntry。
 * 期望（测试原意）：REJECTED / ERR_ENTRY_SOURCE_CHANGED。
 * 若返回 MOVED，说明"另一个对象"顶替后仍被当作同一个对象搬走。
 */
import { mkdir, mkdtemp, rm, unlink, rename, writeFile, readFile } from 'node:fs/promises';
import { existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalProvider } from 'file:///D:/Workspace/projects/weavespace/packages/storage/index.ts';

const base = await mkdtemp(join(tmpdir(), 'replace-collide-'));
const root = join(base, 'root');
await mkdir(root, { recursive: true });
const provider = createLocalProvider({ rootDir: root, providerId: 'local:replace-collide' });

const seen = new Map();
let pair = null;
for (let i = 0; i < 200 && !pair; i++) {
  const name = `s${i}.txt`;
  await writeFile(join(root, name), 'x');
  const num = lstatSync(join(root, name));
  const big = lstatSync(join(root, name), { bigint: true });
  const key = `${num.dev}:${num.ino}`;
  const bigKey = `${big.dev}:${big.ino}`;
  const prev = seen.get(key);
  if (prev && prev.bigKey !== bigKey) pair = { a: prev.name, b: name, aBig: prev.bigKey, bBig: bigKey, key };
  else if (!prev) seen.set(key, { name, bigKey });
}
if (!pair) { await rm(base, { recursive: true, force: true }); console.log(JSON.stringify({ found: false })); process.exit(0); }

const stale = await provider.identityOf(pair.a);
await unlink(join(root, pair.a));
await rename(join(root, pair.b), join(root, pair.a)); // B 顶替 A 的名字，身份是 B 的
const freshAtPath = await provider.identityOf(pair.a);

const res = await provider.trashEntry('op-replace-0001', pair.a, stale);

console.log(JSON.stringify({
  found: true,
  originalObjectA: { name: pair.a, exactBigint: pair.aBig, numberText: pair.key },
  replacementObjectB: { name: pair.b, exactBigint: pair.bBig, numberText: pair.key },
  exactIdentitiesDiffer: pair.aBig !== pair.bBig,
  staleIdentityOfA: stale,
  identityOfPathAfterReplacement: freshAtPath,
  identityTextEqual: stale === freshAtPath,
  trashEntryStatus: res.status,
  trashEntryErrorCode: res.errorCode ?? null,
  replacementStillAtPath: existsSync(join(root, pair.a)),
  payloadCreated: existsSync(join(root, '.weavespace', 'trash', 'op-replace-0001', 'payload')),
  payloadBytes: existsSync(join(root, '.weavespace', 'trash', 'op-replace-0001', 'payload'))
    ? await readFile(join(root, '.weavespace', 'trash', 'op-replace-0001', 'payload'), 'utf8') : null,
}, null, 2));
await rm(base, { recursive: true, force: true });
