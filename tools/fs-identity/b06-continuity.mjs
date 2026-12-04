/**
 * B06：对象连续性实验。
 *
 * 只回答一个问题：**哪些操作会让 `dev:ino` 变，哪些不会**。
 * 这决定"身份相等"到底能证明什么，也决定各业务的判定是否建立在正确的前提上。
 *
 * 不支持的场景（权限/平台）如实记为 unsupported，不伪造结果。
 */
import { link, mkdir, open, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';

import { cleanup, makeWorkspace, newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const runId = newRunId('b06');
const { base, dir } = await makeWorkspace(runId);

const idOf = (abs, follow = false) => {
  const info = follow ? statSync(abs, { bigint: true }) : lstatSync(abs, { bigint: true });
  return `${info.dev.toString(10)}:${info.ino.toString(10)}`;
};

const results = [];
const record = (scenario, before, after, note) => {
  results.push({ scenario, before, after, same: before === after, note });
};

try {
  // 0) 基线
  const a = path.join(dir, 'a.md');
  await writeFile(a, '# A\n', 'utf8');
  record('baseline', idOf(a), idOf(a), '同一对象连续两次读取');

  // 1) 原地内容修改（同一路径重写，不经 rename）
  const before1 = idOf(a);
  await writeFile(a, '# A2\n', 'utf8');
  record('in-place-content-write', before1, idOf(a), 'writeFile 覆盖同一路径（非原子替换）');

  // 2) 同目录 rename
  const b = path.join(dir, 'b.md');
  const before2 = idOf(a);
  await rename(a, b);
  record('same-dir-rename', before2, idOf(b), '同目录改名');

  // 3) 跨目录 move（同卷）
  const sub = path.join(dir, 'sub');
  await mkdir(sub, { recursive: true });
  const c = path.join(sub, 'c.md');
  const before3 = idOf(b);
  await rename(b, c);
  record('cross-dir-move-same-volume', before3, idOf(c), '同卷跨目录移动');

  // 4) 删除后同名重建
  const d = path.join(dir, 'd.md');
  await writeFile(d, '# D\n', 'utf8');
  const before4 = idOf(d);
  await rm(d);
  await writeFile(d, '# D2\n', 'utf8');
  record('delete-then-recreate', before4, idOf(d), '删除后同名重建');

  // 5) 临时文件 + rename 原子替换
  const e = path.join(dir, 'e.md');
  await writeFile(e, '# E-old\n', 'utf8');
  const eOld = idOf(e);
  const tmp = path.join(dir, '.ws-tmp-probe');
  await writeFile(tmp, '# E-new\n', 'utf8');
  const tmpId = idOf(tmp);
  await rename(tmp, e);
  const eNew = idOf(e);
  results.push({
    scenario: 'tmp-file-atomic-replace',
    targetBefore: eOld,
    tempIdentity: tmpId,
    targetAfter: eNew,
    targetNowEqualsTemp: eNew === tmpId,
    targetChanged: eOld !== eNew,
    note: 'writeConditional 的提交路径：目标身份 = 临时文件身份，且与旧对象不同',
  });

  // 6) 硬链接
  const h1 = path.join(dir, 'h1.md');
  const h2 = path.join(dir, 'h2.md');
  await writeFile(h1, '# H\n', 'utf8');
  await link(h1, h2);
  results.push({
    scenario: 'hard-link',
    first: idOf(h1),
    second: idOf(h2),
    same: idOf(h1) === idOf(h2),
    note: '同一对象的两个目录项：身份相同是正确语义，不是碰撞',
  });

  // 7) 符号链接
  const target = path.join(dir, 'target.md');
  const linkPath = path.join(dir, 'link.md');
  await writeFile(target, '# T\n', 'utf8');
  try {
    await symlink(target, linkPath, 'file');
    results.push({
      scenario: 'symlink',
      linkLstat: idOf(linkPath, false),
      linkStat: idOf(linkPath, true),
      targetIdentity: idOf(target),
      lstatFollows: idOf(linkPath, false) === idOf(target),
      statFollows: idOf(linkPath, true) === idOf(target),
      note: 'Provider 用 lstat：链接节点与目标必须是两个不同身份',
    });
  } catch (err) {
    results.push({ scenario: 'symlink', unsupported: true, error: String(err?.code ?? err) });
  }

  // 8) 句柄仍打开时 rename
  const g = path.join(dir, 'g.md');
  await writeFile(g, '# G\n', 'utf8');
  const gBefore = idOf(g);
  const handle = await open(g, 'r');
  let gAfter = null;
  let handleNote = '';
  try {
    await rename(g, path.join(dir, 'g-moved.md'));
    gAfter = idOf(path.join(dir, 'g-moved.md'));
    handleNote = 'Windows 允许在句柄打开时 rename；身份不变';
  } catch (err) {
    handleNote = `rename 被拒绝：${String(err?.code ?? err)}`;
  } finally {
    await handle.close().catch(() => undefined);
  }
  results.push({
    scenario: 'rename-while-handle-open',
    before: gBefore,
    after: gAfter,
    same: gBefore === gAfter,
    note: handleNote,
  });

  // 9) 排他占位被外部替换
  const placeholder = path.join(dir, 'placeholder.md');
  const ph = await open(placeholder, 'wx');
  const phId = idOf(placeholder);
  await ph.close();
  await rm(placeholder);
  await writeFile(placeholder, 'FOREIGN\n', 'utf8');
  results.push({
    scenario: 'reservation-replaced-externally',
    reservationIdentity: phId,
    currentIdentity: idOf(placeholder),
    same: phId === idOf(placeholder),
    note: 'exclusive 占位被删除后重建：身份必须不同，否则会误删外部对象',
  });

  const result = {
    runId,
    createdAt: new Date().toISOString(),
    workspace: base,
    results,
    summary: {
      identityStableOnRename: results
        .filter((r) => r.scenario.includes('rename') && r.same !== undefined)
        .every((r) => r.same === true),
      identityChangesOnRecreate: results.find((r) => r.scenario === 'delete-then-recreate')?.same === false,
      atomicReplaceTransfersIdentity: results.find((r) => r.scenario === 'tmp-file-atomic-replace')?.targetNowEqualsTemp,
      hardLinkSharesIdentity: results.find((r) => r.scenario === 'hard-link')?.same === true,
    },
    scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
  };

  await writeJson(path.join(OUT, `${runId}.json`), result);
  console.log(JSON.stringify({ runId, results, summary: result.summary }, null, 1));
} finally {
  await cleanup(base);
}
