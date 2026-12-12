import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createAiClient } from '../../apps/shell/src/client/ai-client.ts';

test('WB-AI-01 Demo or non-live mode is distinguished from missing Host extension without probing', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('must not probe'); }) as typeof fetch;
  try {
    const port = createAiClient(() => false);
    assert.equal(await port.availability?.(), 'not-allowed');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('WB-AI-02 Host-unavailable guidance names the explicit AI launcher and same-store rule', () => {
  const panel = readFileSync(new URL('../../plugins/ai-chat/panels/chat-panel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /port\.availability\?\./);
  assert.match(panel, /当前 Host 没有启用普通 AI 扩展/);
  assert.match(panel, /普通 npm run dev 只启动核心工作台/);
  assert.match(panel, /npm run dev:ai/);
  assert.match(panel, /相同 workspace store/);
  assert.match(panel, /首次 AI 项目授权才需要先运行 npm run dev:ai:init/);
});

test('WB-AI-03 an empty active catalog explains why the API Key field is disabled', () => {
  const panel = readFileSync(new URL('../../plugins/ai-chat/panels/chat-panel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /没有已生效的模型时，API Key 输入框会保持禁用/);
  assert.match(panel, /重启 AI Host 后再输入密钥/);
  assert.match(panel, /disabled=\{locked\|\|!profile\}/);
});

test('WB-AI-04 core-only launcher reports that AI is intentionally not loaded', () => {
  const launcher = readFileSync(new URL('../../tools/dev/v01-launcher.mjs', import.meta.url), 'utf8');
  assert.match(launcher, /AI HOST DISABLED/);
  assert.match(launcher, /npm run dev:ai/);
  assert.match(launcher, /same store/);
});
