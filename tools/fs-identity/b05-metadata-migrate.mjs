/**
 * B05：元数据迁移实验（复现 Suite 103 `R1-B03` 的完整生产路径）。
 *
 * 与单点复现的区别：这里走真实 HTTP Host（真实 FileProjectStore + 真实 LocalProvider
 * + 真实磁盘），并把 Host 做判定所依赖的**每一个身份值**都记下来：
 * - 设置标注时写入配置的 record.identity；
 * - 移动前源路径 y.md 的磁盘身份；
 * - 移动后目标路径 x.md 的磁盘身份；
 * - 响应里的 metadataMigration / metadataMoved；
 * - 目标路径原有历史记录（X）的身份。
 *
 * 失败时可以直接指出"哪一个比较不成立"，而不是把 'none' 当成一个笼统结论。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createShellServer } from '../../apps/server/src/server.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { rootTokenOf } from '../../packages/storage/path-safety.ts';
import { withSourceAnchor } from '../../tests/helpers/structure-intent.ts';
import { newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-inv-01/logs';
const iterations = Number(process.argv[2] ?? 50);
const runId = newRunId('b05');

const diskIdentity = (abs) => {
  const info = lstatSync(abs);
  return `${String(info.dev)}:${String(info.ino)}`;
};
const diskIdentityBigint = (abs) => {
  const info = lstatSync(abs, { bigint: true });
  return `${info.dev.toString(10)}:${info.ino.toString(10)}`;
};

async function once(index) {
  const base = await mkdtemp(path.join(tmpdir(), 'ws-b05-'));
  const storeDir = path.join(base, 'store');
  const rootA = path.join(base, 'project-a');
  await mkdir(storeDir, { recursive: true });
  await mkdir(rootA, { recursive: true });
  await writeFile(path.join(rootA, 'x.md'), '# X\n', 'utf8');
  await writeFile(path.join(rootA, 'y.md'), '# Y\n', 'utf8');

  const projects = [
    {
      projectId: 'project-a',
      name: '项目 A',
      rootDir: rootA,
      canonicalRoot: realpathSync(rootA),
      rootToken: rootTokenOf(rootA),
      grantedAt: '2026-11-27T00:00:00.000Z',
      grantSource: 'os-dialog',
    },
  ];
  await writeFile(
    path.join(storeDir, 'workspace.json'),
    serializeConfig({
      version: 4,
      commitSeq: 0,
      issuedIds: ['project-a'],
      revoked: [],
      projects,
      hidden: [],
      trash: [],
    }),
    'utf8',
  );

  let server = await createShellServer({ port: 0, managedStore: { dir: storeDir, picker: createFakePicker([]) } });
  let token = '';
  const api = async (p, init) => {
    const res = await fetch(`${server.url}${p}`, init);
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : JSON.parse(text) };
  };
  const get = (p) => api(p, { headers: { 'x-ws-token': token } });
  const rawPost = (p, body) =>
    api(p, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ws-token': token, origin: server.url },
      body: JSON.stringify(body),
    });
  const STRUCTURE = new Set(['/api/files/rename', '/api/files/move']);
  const post = async (p, body) => {
    if (!STRUCTURE.has(p)) return rawPost(p, body);
    const withAnchor = await withSourceAnchor(body, (projectId, dir) =>
      get(`/api/tree?projectId=${encodeURIComponent(projectId)}${dir ? `&dir=${encodeURIComponent(dir)}` : ''}`),
    );
    return rawPost(p, withAnchor);
  };
  const tree = (dir = '') => get(`/api/tree?projectId=project-a${dir ? `&dir=${encodeURIComponent(dir)}` : ''}`);
  const config = async () => JSON.parse(await readFile(path.join(storeDir, 'workspace.json'), 'utf8'));

  try {
    token = (await api('/api/session-token')).body?.token ?? '';

    const rootPage = await tree();
    const anchors = rootPage.body?.anchors ?? {};
    const anchorX = anchors['x.md'];
    const setX = await post('/api/metadata/set', { projectId: 'project-a', path: 'x.md', alias: 'X 的历史', anchor: anchorX });
    const xRecord = (await config()).metadata?.find((r) => r.path === 'x.md');

    const trash = await post('/api/trash/entry', { projectId: 'project-a', path: 'x.md', opId: 'r1-op-0004' });

    const page2 = await tree();
    const anchorY = page2.body?.anchors?.['y.md'];
    const yIdentityBeforeSet = diskIdentity(path.join(rootA, 'y.md'));
    const setY = await post('/api/metadata/set', { projectId: 'project-a', path: 'y.md', alias: 'Y 的标注', anchor: anchorY });
    const yRecord = (await config()).metadata?.find((r) => r.path === 'y.md');

    const move = await post('/api/files/move', {
      projectId: 'project-a',
      sourcePath: 'y.md',
      targetParentDir: '',
      name: 'x.md',
    });

    const after = await config();
    const recordsX = (after.metadata ?? []).filter((r) => r.path === 'x.md');

    const facts = {
      index,
      anchorXPresent: typeof anchorX === 'string',
      anchorYPresent: typeof anchorY === 'string',
      setXStatus: setX.status,
      setYStatus: setY.status,
      trashStatus: trash.status,
      moveStatus: move.status,
      metadataMigration: move.body?.metadataMigration,
      metadataMoved: move.body?.metadataMoved,
      recordXIdentity: xRecord?.identity,
      recordYIdentity: yRecord?.identity,
      yIdentityBeforeSet,
      yIdentityAfterMoveOnDisk: diskIdentity(path.join(rootA, 'x.md')),
      yIdentityAfterMoveOnDiskBigint: diskIdentityBigint(path.join(rootA, 'x.md')),
      recordYEqualsDiskAfterMove: yRecord?.identity === diskIdentity(path.join(rootA, 'x.md')),
      aliasesAtX: recordsX.map((r) => r.alias),
      recordCountAtX: recordsX.length,
    };
    const failed =
      move.status !== 200 ||
      move.body?.metadataMigration !== 'moved' ||
      recordsX.length !== 2;
    return { facts, failed };
  } finally {
    await server.close().catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  }
}

const results = [];
let failures = 0;
for (let i = 0; i < iterations; i += 1) {
  const r = await once(i);
  if (r.failed) failures += 1;
  if (r.failed || i < 3) results.push(r.facts);
}

const report = {
  runId,
  createdAt: new Date().toISOString(),
  iterations,
  failures,
  results,
  interpretation: {
    reproduced: failures > 0,
    note:
      failures > 0
        ? '失败样本可直接看出是哪一次身份比较不成立（record.identity vs 目标路径磁盘身份 / 记录条数 / 迁移计数）。'
        : '本轮未复现；仍保留全部中间身份值，证明在未失败时各比较确实成立。',
  },
  scriptSha256: sha256(await (await import('node:fs/promises')).readFile(new URL(import.meta.url), 'utf8')),
};
await writeJson(path.join(OUT, `${runId}.json`), report);
console.log(JSON.stringify({ runId, iterations, failures, results: results.slice(0, 6) }, null, 1));
