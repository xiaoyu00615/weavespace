/**
 * 独立探针：复现 Suite 89 P2-01t 的"删除后重建同名文件"，测量
 *   (a) identityOf 前后是否相同（完全相同 = 身份复用，Provider 无法识别替换）
 *   (b) trashEntry 是否偶发返回 MOVED
 * 不改仓库内任何文件；所有临时目录自建自删。
 */
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalProvider } from 'file:///D:/Workspace/projects/weavespace/packages/storage/index.ts';

const N = Number(process.argv[2] ?? 300);
const base = await mkdtemp(join(tmpdir(), 'replace-probe-'));
const provider = createLocalProvider({ rootDir: base, providerId: 'local:probe' });
let moved = 0, sameIdentity = 0, nullIdentity = 0;
const samples = [];
for (let i = 0; i < N; i++) {
  const p = join(base, 'a.md');
  await writeFile(p, '# ORIGINAL\n', 'utf8');
  const stale = await provider.identityOf('a.md');
  if (!stale) { nullIdentity += 1; continue; }
  await unlink(p);
  await writeFile(p, '# REPLACED\n', 'utf8');
  const fresh = await provider.identityOf('a.md');
  if (fresh === stale) {
    sameIdentity += 1;
    samples.push({ i, stale, fresh });
  }
  const res = await provider.trashEntry(`op-${String(i).padStart(6, '0')}`, 'a.md', stale);
  if (res.status === 'MOVED') { moved += 1; if (samples.length < 5) samples.push({ i, status: res.status, stale, fresh }); }
  // 清掉回收区，避免 opId/目录累积影响后续轮次
  await rm(join(base, '.weavespace'), { recursive: true, force: true }).catch(() => {});
  await writeFile(p, '# RESET\n', 'utf8').catch(() => {});
  await unlink(p).catch(() => {});
}
await rm(base, { recursive: true, force: true });
console.log(JSON.stringify({ iterations: N, identityTextEqual: sameIdentity, moved, nullIdentity, samples: samples.slice(0, 5) }, null, 2));
