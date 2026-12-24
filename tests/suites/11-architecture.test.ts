/**
 * CT-11 + ENG-001/002：新增插件不需要修改既有实现；依赖方向可静态检查。
 * 说明：这是"近似架构测试"，不是完整 CI 门禁（未引入 eslint/dependency-cruiser）。
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { createHarness } from '../helpers.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const ROOT = process.cwd();

async function listTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(rel: string) {
    const entries = await readdir(join(ROOT, rel), { withFileTypes: true });
    for (const e of entries) {
      const childRel = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        await walk(childRel);
      } else if (e.name.endsWith('.ts')) {
        out.push(childRel);
      }
    }
  }
  await walk(dir);
  return out;
}

test('CT-11 新增只读查看器插件：仅靠 manifest + module 即可工作，无需改 Core', async () => {
  const h = await createHarness();
  try {
    const viewer = JSON.parse(
      await readFile(resolve(ROOT, 'plugins/image-viewer/manifest.json'), 'utf8'),
    ) as PluginManifest;
    const { createImageViewerPlugin } = await import('../../plugins/image-viewer/index.ts');

    const reg = h.plugins.register(viewer, createImageViewerPlugin());
    assert.equal(reg.ok, true);
    await h.plugins.activate(viewer.id);

    const candidates = h.plugins.candidatesForExtension('.png');
    assert.equal(candidates.length, 1);
    // Exact allowlist: document.tools is a help-only UI contribution, not write authority.
    assert.deepEqual(candidates[0].provides, ['file.viewer', 'document.tools'], '查看器只允许只读查看及帮助贡献');
    assert.ok(!candidates[0].requestedPermissions.includes('workspace.write'));
    assert.deepEqual([...candidates[0].requestedPermissions].sort(), ['workspace.read', 'workspace.ui']);
    const { imageHelpBundle } = await import('../../plugins/image-viewer/tools/model.ts');
    assert.deepEqual(imageHelpBundle.commands, [], '图片帮助不得贡献编辑命令');
    assert.ok(imageHelpBundle.help?.length, '必须实际提供帮助内容');
    assert.ok(imageHelpBundle.help.every(entry => !entry.insertCommand), '帮助不得绑定编辑动作');
  } finally {
    await h.cleanup();
  }
});

test('CT-11b 同一扩展名可有多个处理器（扩展名不是独占）', async () => {
  const h = await createHarness();
  try {
    const markdown = JSON.parse(
      await readFile(resolve(ROOT, 'plugins/markdown/manifest.json'), 'utf8'),
    ) as PluginManifest;
    const fakeAnalyzer: PluginManifest = {
      ...markdown,
      id: 'probe.analyzer',
      provides: ['file.viewer'],
      requestedPermissions: ['workspace.read'],
    };
    assert.equal(h.plugins.register(markdown, {}).ok, true);
    assert.equal(h.plugins.register(fakeAnalyzer, {}).ok, true);
    await h.plugins.activate(markdown.id);
    await h.plugins.activate(fakeAnalyzer.id);

    const candidates = h.plugins.candidatesForExtension('.md');
    assert.equal(candidates.length, 2, '.md 应同时由多个插件处理');
    const ids = candidates.map((c) => c.pluginId).sort();
    assert.deepEqual(ids, ['probe.analyzer', 'weavespace.markdown']);
  } finally {
    await h.cleanup();
  }
});

/** Resolve relative imports before checking owner; contracts are not plugin owners. */
function foreignPluginImport(sourcePath: string, specifier: string): boolean {
  if (!specifier.startsWith('.')) return false;
  const parts = relative(ROOT, resolve(ROOT, dirname(sourcePath), specifier)).split(sep);
  return parts[0] === 'plugins' && parts[1] !== sourcePath.split('/')[1];
}
test('CT-11c import owner controls: contracts and same plugin allowed; foreign plugins denied', () => {
  const source = 'plugins/ai-chat/work-state.ts';
  assert.equal(foreignPluginImport(source, '../../packages/contracts/ai-client.ts'), false);
  assert.equal(foreignPluginImport(source, './panels/chat-panel.tsx'), false);
  assert.equal(foreignPluginImport(source, '../markdown/index.ts'), true);
  assert.equal(foreignPluginImport(source, '../../plugins/dsh-ai/client.tsx'), true);
  assert.equal(foreignPluginImport('plugins/ai-chat/panels/panel.ts', '../../markdown/index.ts'), true);
});

test('CT-11c 静态检查：packages 不 import plugins，插件之间不互相 import', async () => {
  const pkgFiles = await listTsFiles('packages');
  assert.ok(pkgFiles.length >= 8, `应扫描到模块文件，实际 ${pkgFiles.length}`);

  for (const rel of pkgFiles) {
    const src = await readFile(resolve(ROOT, rel), 'utf8');
    assert.equal(/from\s+['"][^'"]*\/plugins\//.test(src), false, `${rel} 不得依赖 plugins/`);
    assert.equal(/from\s+['"][^'"]*[\\/]apps[\\/]/.test(src), false, `${rel} 不得依赖 apps/`);
  }

  const pluginFiles = await listTsFiles('plugins');
  for (const rel of pluginFiles) {
    const src = await readFile(resolve(ROOT, rel), 'utf8');
    for (const match of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]/g)) {
      const specifier = match[1] ?? match[2];
      assert.equal(foreignPluginImport(rel, specifier), false, `${rel} 不得跨插件 import 实现: ${specifier}`);
    }
  }

  const contractsFiles = await listTsFiles('packages/contracts');
  for (const rel of contractsFiles) {
    const src = await readFile(resolve(ROOT, rel), 'utf8');
    assert.equal(
      /from\s+['"]\.\.\/(?!contracts)/.test(src),
      false,
      `contracts/${rel} 不得反向依赖具体实现（ENG-002）`,
    );
  }
});

test('CT-11d 每个模块具备单一公开入口 index.ts 与最小 README（ENG-001/ENG-005）', async () => {
  const modules = (await readdir(resolve(ROOT, 'packages'), { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  assert.ok(modules.length >= 6, `模块数量异常: ${modules.join(',')}`);
  for (const mod of modules) {
    const files = await readdir(resolve(ROOT, 'packages', mod));
    assert.ok(files.includes('index.ts'), `${mod} 缺少唯一公开入口 index.ts`);
  }
  // README 逐步补齐：contracts 的 README 在下一小步补；先断言已有模块
  for (const mod of ['storage', 'document', 'permission', 'command', 'plugin-runtime']) {
    const files = await readdir(resolve(ROOT, 'packages', mod));
    assert.ok(files.includes('README.md'), `${mod} 缺少最小 README`);
  }
});

test('CT-11e 插件源码不直接访问 fs / 网络（能力边界）', async () => {
  const pluginFiles = await listTsFiles('plugins');
  const terminalSettings = 'plugins/terminal/host/terminal-settings.ts';
  assert.ok(pluginFiles.includes(terminalSettings), 'terminal settings store must exist');
  for (const rel of pluginFiles) {
    const src = await readFile(resolve(ROOT, rel), 'utf8');
    if (rel === terminalSettings) {
      // T7-2 narrow exemption: only the fixed terminal preference file under trusted storeDir.
      assert.match(src, /from\s+['"]node:fs\/promises['"]/, `${rel} may import node:fs/promises only for the fixed settings file`);
      assert.match(src, /terminal-preferences-v1\.json/);
      assert.match(src, /storeDir/);
      assert.doesNotMatch(src, /\b(?:localStorage|sessionStorage|postMessage)\b/);
      assert.doesNotMatch(src, /from\s+['"](node:)?(http|https|net|dgram)/, `${rel} 不得开网络`);
      continue;
    }
    assert.equal(/from\s+['"](node:)?fs/.test(src), false, `${rel} 不得直接读文件系统`);
    assert.equal(/from\s+['"](node:)?(http|https|net|dgram)/.test(src), false, `${rel} 不得开网络`);
  }
  const fsImporters: string[] = [];
  for (const rel of pluginFiles) {
    const src = await readFile(resolve(ROOT, rel), 'utf8');
    if (/from\s+['"](node:)?fs/.test(src)) fsImporters.push(rel);
  }
  assert.deepEqual(fsImporters, [terminalSettings], 'terminal settings store must be the only plugin file importing fs');
});
