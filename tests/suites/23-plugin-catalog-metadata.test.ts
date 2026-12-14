import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { validateManifest } from '../../packages/plugin-runtime/manifest.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const BUILTIN_MANIFESTS = [
  'plugins/profile/manifest.json',
  'plugins/ai-chat/manifest.json',
  'plugins/dsh-ai/manifest.json',
  'plugins/dock-status/manifest.json',
  'plugins/workspace-summary/manifest.json',
  'plugins/markdown/manifest.json',
  'plugins/plaintext/manifest.json',
  'plugins/image-viewer/manifest.json',
  'plugins/json-tools/manifest.json',
];

async function readManifest(path: string): Promise<PluginManifest> {
  return JSON.parse(await readFile(resolve(process.cwd(), path), 'utf8')) as PluginManifest;
}

test('PLUGIN-META-01 内置插件清单提供中文名称与用户可读简介', async () => {
  for (const path of BUILTIN_MANIFESTS) {
    const manifest = await readManifest(path);
    assert.deepEqual(validateManifest(manifest), [], path + ' 清单应通过运行时校验');
    assert.equal(typeof manifest.displayName, 'string', path + ' 必须提供显示名称');
    assert.ok(manifest.displayName?.trim(), path + ' 显示名称不能为空');
    assert.equal(typeof manifest.description, 'string', path + ' 必须提供简介');
    assert.ok(manifest.description?.trim(), path + ' 简介不能为空');
    assert.ok(
      Array.from(manifest.description ?? '').some((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint >= 0x3400 && codePoint <= 0x9fff;
      }),
      path + ' 简介应包含中文',
    );
    assert.ok(Array.from(manifest.description ?? '').length <= 180, path + ' 简介不得超过 180 个字符');
  }
});

test('PLUGIN-META-02 清单拒绝空白或超长的用户可见元数据', async () => {
  const manifest = await readManifest('plugins/markdown/manifest.json');
  assert.ok(
    validateManifest({ ...manifest, description: '   ' }).some((item) => item.field === 'description'),
    '空白简介必须被拒绝',
  );
  assert.ok(
    validateManifest({ ...manifest, description: 'x'.repeat(181) }).some((item) => item.field === 'description'),
    '超过 180 个字符的简介必须被拒绝',
  );
  assert.ok(
    validateManifest({ ...manifest, displayName: '' }).some((item) => item.field === 'displayName'),
    '空白显示名称必须被拒绝',
  );
});
