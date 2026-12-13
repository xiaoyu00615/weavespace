import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createAiClient } from '../../apps/shell/src/client/ai-client.ts';
import { resolveAiSettingsRoute } from '../../plugins/ai-chat/settings-route.ts';

const source=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');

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

test('WB-AI-02 Host-unavailable guidance routes users to the plugin settings and same-store AI launcher', async () => {
  const panel = source('../../plugins/ai-chat/panels/chat-panel.tsx');
  const legacySettings = source('../../plugins/ai-chat/panels/settings-page.tsx');
  const client = source('../../plugins/ai-chat/client.tsx');
  assert.match(panel, /port\.availability\?\./);
  assert.match(panel, /当前 Host 未启用普通 AI。请打开设置查看启动说明。/);
  assert.match(client, /resolveAiSettingsRoute\(port\)/);
  assert.match(client, /普通 AI Host 未启用或当前工作区不支持 AI。保存文档、正常关闭后，使用相同 store 运行 npm run dev:ai。首次授权才运行 npm run dev:ai:init。/);
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=(async()=>{calls++;throw Error('must not negotiate unavailable Host');}) as typeof fetch;
  try {
    assert.equal(await resolveAiSettingsRoute(createAiClient(()=>false)), 'unavailable');
    assert.equal(calls,0);
  } finally { globalThis.fetch=original; }
  assert.match(client, /ProviderSettingsPage/);
  assert.match(client, /AiSettingsPage/);
  assert.match(legacySettings, /普通 AI Host 未启用。保存文档、正常关闭后，使用相同 store 运行 npm run dev:ai。首次授权才运行 npm run dev:ai:init。/);
});

test('WB-AI-03 V2 provider credentials are provider-scoped; legacy model credentials remain disabled without an active model', () => {
  const legacySettings = source('../../plugins/ai-chat/panels/settings-page.tsx');
  const providerSettings = source('../../plugins/ai-chat/panels/provider-settings-page.tsx');
  assert.match(legacySettings, /当前 Host 没有生效模型 · 请先配置模型目录/);
  assert.match(legacySettings, /先保存模型目录、完成本机批准并重启 Host；模型生效后即可设置密钥/);
  assert.match(legacySettings, /disabled=\{locked\|\|!profile\}/);
  assert.match(providerSettings, /添加服务商后填写基础配置及模型/);
  assert.match(providerSettings, /data-provider-field="key"/);
  assert.match(providerSettings, /disabled=\{busy\}/);
  assert.doesNotMatch(providerSettings, /disabled=\{busy\|\|!profile\}/);
});

test('WB-AI-04 core-only launcher reports that AI is intentionally not loaded', () => {
  const launcher = source('../../tools/dev/v01-launcher.mjs');
  assert.match(launcher, /AI HOST DISABLED/);
  assert.match(launcher, /npm run dev:ai/);
  assert.match(launcher, /same store/);
});
