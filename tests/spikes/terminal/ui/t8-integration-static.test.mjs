import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('T8-S01 frozen defaults: terminal plugin off, DSH closed, native approval copy intact', () => {
  const manifest = JSON.parse(read('plugins/terminal/manifest.json'));
  assert.equal(manifest.id, 'weavespace.terminal');
  assert.notEqual(manifest.activate, true, 'terminal plugin manifest must not opt into activation');
  assert.ok(manifest.description.includes('默认关闭'), 'manifest description must state default-off');
  assert.deepEqual(manifest.provides, ['workspace.bottom-panel']);
  assert.deepEqual(manifest.requestedPermissions ?? [], []);
  assert.deepEqual(Object.keys(manifest.entrypoints), ['client'], 'terminal plugin must not add a host entrypoint');

  const registry = read('apps/shell/src/capabilities/registry.ts');
  assert.match(registry, /\{\s*manifest:\s*terminalManifest[^}]*activate:\s*false\s*\}/,
    'Shell builtin terminal plugin must keep activate:false');

  const preferences = read('apps/shell/src/preferences/workbench-preferences.ts');
  assert.match(preferences, /if \(pluginId === DSH_AGENT_PLUGIN_ID\) return false;/,
    'DSH must remain hard-disabled regardless of preferences');
  assert.ok(preferences.includes("EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY = 'ws:preferences:v1:plugin-extensions'"));
  assert.ok(preferences.includes("'weavespace.terminal'"), 'terminal preference stays in the explicit extension allowlist');

  const approval = read('plugins/terminal/host/terminal-local-approval.ts');
  assert.ok(approval.includes('WeaveSpace - 终端执行授权'), 'native approval title must stay fixed');
  assert.ok(approval.includes('仅允许本次会话。终端以当前操作系统用户权限运行，项目目录不是安全沙箱，命令可能访问其他资源。本授权不授予 AI 自动执行权限。'));
  assert.ok(approval.includes("approve:'允许本次启动'"));
  assert.equal(approval.includes('自动合并'), false);
  assert.equal(approval.includes('不经过回收区'), false);
  assert.equal(existsSync(join(root, 'docs/evidence/terminal/t5-03-gate4-local-approval-parent-ipc.md')), true,
    'T5 gate 4 evidence must remain present');

  const settings = read('plugins/terminal/host/terminal-settings.ts');
  assert.ok(settings.includes("TERMINAL_SETTINGS_FILE = 'terminal-preferences-v1.json'"));
  assert.ok(settings.includes('SETTINGS_FILE_MAX_BYTES = 512'));
});

test('T8-S02 security scan scope remains intact and only settings may touch its fixed file', () => {
  const scan = read('tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs');
  assert.ok(scan.includes("const settingsModule = 'plugins/terminal/host/terminal-settings.ts';"));
  assert.ok(scan.includes('const hostFsAllowed = [settingsModule];'));
  assert.ok(scan.includes('assert.deepEqual(fsImporters, [settingsModule]'));
  for (const needle of ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie', 'window.name',
    'postMessage', 'innerHTML', 'WebSocket', 'navigator\\.clipboard']) {
    assert.ok(scan.includes(needle), 'T6-5 scan rule missing: ' + needle);
  }
  const originSurface = read('packages/contracts/terminal-origin.ts');
  assert.ok(originSurface.includes("style-src 'self' 'unsafe-inline'"), 'terminal CSP frozen style-src allowance must remain explicit');
  assert.ok(originSurface.includes("frame-ancestors"), 'terminal CSP must keep frame-ancestors restriction');
  const guards = read('apps/shell/src/capabilities/terminal-guard.ts');
  assert.ok(guards.includes('ERR_TERMINAL_DEACTIVATE_BLOCKED'));
  assert.ok(guards.includes('ERR_TERMINAL_DEACTIVATE_RACE'));
  assert.ok(guards.includes('ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED'));
  for (const file of [
    'tests/spikes/terminal/ui/t8-integration-helpers.mjs',
    'tests/spikes/terminal/ui/t8-real-shell-e2e-browser.mjs',
    'tests/spikes/terminal/ui/t8-built-preview-browser.mjs',
    'tests/native/t8-terminal-fault-matrix.test.mjs'
  ]) {
    assert.equal(existsSync(join(root, file)), true, 'missing T8 test file ' + file);
  }
});

test('T8-S03 terminal CI workflow includes the T8 branch and T8 steps after T7-4', () => {
  const workflow = read('.github/workflows/terminal-04-ui.yml');
  assert.match(workflow, /branches:\s*\[[^\]]*wip\/terminal-t8-integration-20261224[^\]]*\]/,
    'terminal workflow must trigger on the T8 branch');
  for (const step of [
    'T7-4 real Windows PowerShell conflict integration test',
    'T8 integration static and security regression tests',
    'T8 real Chrome real-Shell product E2E test',
    'T8 real Chrome built preview terminal test',
    'T8 real Windows fault and limit matrix test'
  ]) {
    assert.ok(workflow.includes(step), 'terminal workflow missing step: ' + step);
  }
  const t74 = workflow.indexOf('T7-4 real Windows PowerShell conflict integration test');
  const t8 = workflow.indexOf('T8 integration static and security regression tests');
  assert.ok(t74 >= 0 && t8 > t74, 'T8 steps must be appended after T7-4 steps');
  assert.ok(workflow.includes('SPIKE_CHROME'), 'T8 browser steps must use real Chrome');
});

test('T8-S04 plan, change summary and test scope anchors exist', () => {
  const plan = read('docs/evidence/terminal/t8-integration-acceptance-plan.md');
  for (const heading of ['## 1. 目标', '## 3. 冻结决策', '## 4. 测试计划', '## 6. 非目标与边界', '## 7. 退出条件']) {
    assert.ok(plan.includes(heading), 'T8 plan missing section ' + heading);
  }
  assert.ok(plan.includes('T8-F07-settings-resilience'));
  assert.ok(plan.includes('wip/terminal-t8-integration-20261224'));
  assert.equal(existsSync(join(root, 'docs/evidence/terminal/t5-t7-change-summary.md')), true,
    'change summary must be kept in the final commit');
  for (const file of ['t8-real-shell-e2e-browser.mjs', 't8-built-preview-browser.mjs']) {
    const text = read('tests/spikes/terminal/ui/' + file);
    assert.ok(text.includes('T8') || text.includes('H0'), file + ' must identify T8 scope');
    assert.ok(text.includes('SPIKE_EVIDENCE') && text.includes('SPIKE_CHROME'),
      file + ' must require explicit evidence and Chrome environment');
  }
  const native = read('tests/native/t8-terminal-fault-matrix.test.mjs');
  for (const id of ['T8-F01-capacity', 'T8-F02-large-output-backpressure', 'T8-F03-host-close-active',
    'T8-F04-project-revoke', 'T8-F05-abrupt-shell-exit', 'T8-F06-approval-cancel-deny', 'T8-F07-settings-resilience']) {
    assert.ok(native.includes(id), 'fault matrix missing ' + id);
  }
});
