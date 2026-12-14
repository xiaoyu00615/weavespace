/**
 * TASK-3E-5-R1 · 独立临时 Managed Host 启动夹具（C1）
 *
 * 目的：为真实浏览器验证提供一台**能返回 `/api/workspace/state` 200** 的 Host。
 *
 * 约束（与任务书 C1 对齐）：
 * - 只用生产入口 `createShellServer({ managedStore })`，不改生产鉴权、不加测试专用成员接口；
 * - 项目登记走真实 `workspace.json`（`serializeConfig` 写出的 v4 配置），
 *   目录身份由真实 `inspectProjectRoot` 判定；
 * - 选择器只在**服务端**被 `createFakePicker` 替换（`managedStore.picker` 本来就是仅测试注入点），
 *   它不改变任何授权语义：落盘仍由 Host 自己的 `FileProjectStore` 完成；
 * - 进程只监听回环地址，随父进程 SIGTERM / stdin 关闭退出。
 *
 * 用法：
 *   node tools/browser/managed-host-task3e5-r1.mjs [--port 5177] [--base <dir>]
 * 就绪后向 stdout 打一行 JSON（`ready:true`），随后保持运行。
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createShellServer } from '../../apps/server/src/server.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { rootTokenOf } from '../../packages/storage/path-safety.ts';

const argOf = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};

const port = Number(argOf('port') ?? process.env.R3A_HOST_PORT ?? '5177');
const baseArg = argOf('base');
const base = baseArg ? baseArg : await mkdtemp(join(tmpdir(), 'ws-3e5-r1-host-'));

const ROOT_NAMES = ['project-a', 'project-b', 'project-c'];
const FILES = {
  'project-a': { 'README.md': '# A / README\n', 'notes.md': '# A / notes\n', 'fallback.json': '{"fixture":true}\n', 'rename-source.custom': Buffer.from([0,255,128,7,9]), 'fixture.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW9sAAAAASUVORK5CYII=','base64'), 'fixture.jpg': Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCKiiivpzgP/9k=','base64'), 'fixture.webp': Buffer.from('UklGRjQAAABXRUJQVlA4ICgAAACQAQCdASoCAAEAAUAmJaACdLoAA5gA/su3/8zR+k30m78fr4Ap9wAA','base64'), 'invalid.png': '<html>not an image</html>' },
  'project-b': { 'doc.md': '# B / doc\n' },
  'project-c': { 'c.md': '# C / c\n' },
};

const roots = {};
for (const name of ROOT_NAMES) {
  const dir = join(base, name);
  await mkdir(dir, { recursive: true });
  roots[name] = dir;
  for (const [file, body] of Object.entries(FILES[name])) {
    await writeFile(join(dir, file), body, 'utf8');
  }
}

// Only the DOC-TOOLS native suite requests the TXT fixture.
if (process.env.WS_DOC02C_TEMP) {
 await writeFile(join(roots['project-a'],'plain.txt'),'alpha  \r\nbeta\r\n','utf8');
 await writeFile(join(roots['project-a'],'lossless.json'),'{"n":9007199254740993,"n":-0}\r\n','utf8');
}

// Only the managed V0.1.1 move-picker browser scenario requests this fixture.
if (process.env.WS_MOVE_PICKER_FIXTURE === '1') {
  const root = roots['project-a'];
  await writeFile(join(root, 'move-source.bin'), Buffer.from([0, 255, 42, 128, 7]));
  const dest = join(root, 'move-dest');
  await mkdir(dest, { recursive: true });
  for (let i = 0; i < 201; i++) {
    await mkdir(join(dest, 'a' + String(i).padStart(3, '0')));
  }
  await mkdir(join(dest, 'zz-target'));
  await writeFile(join(root, 'cut-source.bin'), Buffer.from([0, 255, 22, 128, 9]));
  await mkdir(join(root, 'cut-dest'));
  await writeFile(join(root, 'copy-source.bin'), Buffer.from([0, 255, 127, 128, 6, 9]));
  await mkdir(join(root, 'copy-dest'));
  await writeFile(join(root, 'trash-feedback.bin'), Buffer.from([0, 255, 128, 11, 24]));
  await writeFile(join(root, 'order-a.md'), '# order A\n');
  await writeFile(join(root, 'order-b.md'), '# order B\n');
}

const storeDir = join(base, 'store');
await mkdir(storeDir, { recursive: true });

/** 真实 v4 配置：两个已授权项目（project-a / project-b）。 */
const projects = ['project-a', 'project-b'].map((projectId, index) => ({
  projectId,
  name: index === 0 ? '项目 A' : '项目 B',
  rootDir: roots[projectId],
  canonicalRoot: realpathSync(roots[projectId]),
  rootToken: rootTokenOf(roots[projectId]),
  grantedAt: '2026-12-04T00:00:00.000Z',
  grantSource: 'os-dialog',
}));

await writeFile(
  join(storeDir, 'workspace.json'),
  serializeConfig({
    version: 4,
    commitSeq: 0,
    issuedIds: ['project-a', 'project-b'],
    revoked: [],
    projects,
    hidden: [],
    trash: [],
  }),
  'utf8',
);

/* 服务端选择器：只在被请求时返回 project-c 目录（真实 Host 自己落盘登记）。 */
const picker = createFakePicker([{ status: 'picked', folder: { absolutePath: roots['project-c'] } }]);

const server = await createShellServer({ port, managedStore: { dir: storeDir, picker } });

const health = await (await fetch(`${server.url}/api/health`)).json();
const snapshotResponse = await fetch(`${server.url}/api/workspace/state`);
const snapshot = await snapshotResponse.json();

process.stdout.write(
  `${JSON.stringify({
    ready: true,
    url: server.url,
    port,
    base,
    storeDir,
    roots,
    workspaceKey: health.workspaceKey ?? null,
    snapshotStatus: snapshotResponse.status,
    snapshotProjects: Array.isArray(snapshot?.projects)
      ? snapshot.projects.map((item) => item.projectId)
      : null,
    snapshotWorkspaceKey: snapshot?.workspaceKey ?? null,
  })}\n`,
);

const shutdown = async () => {
  await server.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// CI owns this process and stops the exact process tree after the browser gate.
