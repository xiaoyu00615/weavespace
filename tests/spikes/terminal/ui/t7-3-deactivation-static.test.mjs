import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const registry = read('apps/shell/src/capabilities/registry.ts');
const guardSource = read('apps/shell/src/capabilities/terminal-guard.ts');

test('T73-S01 terminal guard exports fixed race/rollback codes and reasons without changing existing guard contract', () => {
  assert.match(guardSource, /TERMINAL_DEACTIVATE_RACE_CODE\s*=\s*'ERR_TERMINAL_DEACTIVATE_RACE'/);
  assert.match(guardSource, /TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE\s*=\s*'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED'/);
  assert.match(guardSource, /TERMINAL_DEACTIVATE_RACE_REASON\s*=\s*'停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试'/);
  assert.match(guardSource, /TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON\s*=\s*'停用结果未确认，请刷新并核对插件状态与终端会话'/);
  for (const existing of [
    /TERMINAL_GUARD_TIMEOUT_MS\s*=\s*1500/,
    /TERMINAL_DEACTIVATE_BLOCKED_CODE\s*=\s*'ERR_TERMINAL_DEACTIVATE_BLOCKED'/,
    /TERMINAL_GUARD_UNAVAILABLE_CODE\s*=\s*'ERR_TERMINAL_GUARD_UNAVAILABLE'/,
    /TERMINAL_DEACTIVATE_BLOCKED_REASON\s*=\s*'终端仍有会话或等待审批，请先在终端面板结束全部会话'/,
    /TERMINAL_GUARD_UNAVAILABLE_REASON\s*=\s*'无法确认终端会话状态，已拒绝停用，请稍后重试'/
  ]) {
    assert.match(guardSource, existing, 'existing guard contract changed: ' + existing);
  }
  for (const forbidden of [/console\./, /\blocalStorage\b/, /\bsessionStorage\b/, /postMessage/,
    /window\.parent/, /document\.cookie/, /WebSocket/, /eval\s*\(/, /new\s+Function\b/]) {
    assert.doesNotMatch(guardSource, forbidden, 'terminal guard contains forbidden ' + forbidden);
  }
});

test('T73-S02 pure deactivation helper performs second check and full rollback with fixed errors only', () => {
  const source = read('apps/shell/src/capabilities/terminal-deactivation.ts');
  assert.match(source, /from\s+['"]\.\/terminal-guard(?:\.ts)?['"]/);
  assert.match(source, /TERMINAL_DEACTIVATE_RACE_CODE/);
  assert.match(source, /TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE/);
  assert.match(source, /TERMINAL_DEACTIVATE_RACE_REASON/);
  assert.match(source, /TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON/);
  assert.match(source, /export\s+async\s+function\s+confirmTerminalDeactivation\s*\(/);
  assert.match(source, /await\s+options\.guard\.check\(\)/);
  assert.match(source, /try\s*\{[\s\S]*options\.guard\.check\(\)[\s\S]*\}\s*catch/);
  assert.match(source, /options\.preferenceStore\.set\(\s*options\.pluginId\s*,\s*options\.previousPreference\s*\)/);
  assert.match(source, /options\.runtime\.activate\(\s*options\.pluginId\s*\)/);
  assert.match(source, /status\s*===\s*'ACTIVE'/);
  assert.match(source, /options\.wasActive/);
  assert.match(source, /options\.guard\.noteActivated\(\)/);
  assert.match(source, /return\s*\{\s*ok:\s*true\s*\}/);
  assert.match(source, /errorCode:\s*TERMINAL_DEACTIVATE_RACE_CODE/);
  assert.match(source, /errorCode:\s*TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE/);
  for (const forbidden of [/console\./, /\blocalStorage\b/, /\bsessionStorage\b/, /postMessage/,
    /\bfetch\s*\(/, /\bdocument\b/, /\bwindow\b/, /process\.stdout/, /process\.stderr/]) {
    assert.doesNotMatch(source, forbidden, 'deactivation helper contains forbidden ' + forbidden);
  }
});

test('T73-S03 registry runs second confirmation only after terminal deactivation and never forces deactivation', () => {
  assert.match(registry, /import\s*\{[^}]*confirmTerminalDeactivation[^}]*\}\s*from\s*['"]\.\/terminal-deactivation(?:\.ts)?['"]/);
  assert.doesNotMatch(registry, /runtime\.deactivate\(\s*pluginId\s*,/, 'registry must not pass force or options to deactivate');
  assert.doesNotMatch(registry, /force\s*:\s*true/, 'registry must not force-deactivate plugins');

  const enabledIndex = registry.indexOf('async setEnabled(pluginId, enabled)');
  assert.ok(enabledIndex >= 0);
  const body = registry.slice(enabledIndex);
  const checkIndex = body.indexOf('await terminalDeactivation.check()');
  const prefIndex = body.indexOf('preferenceStore.set(pluginId, enabled)');
  const wasActiveIndex = body.indexOf('const wasActive = record.status === \'ACTIVE\'');
  const deactivateIndex = body.indexOf('const result = await runtime.deactivate(pluginId)');
  const failureIndex = body.indexOf('if (!result.ok)', deactivateIndex);
  const confirmIndex = body.indexOf('confirmTerminalDeactivation({', failureIndex);
  assert.ok(checkIndex >= 0 && prefIndex > checkIndex, 'first guard check must stay before preference write');
  assert.ok(wasActiveIndex > prefIndex, 'wasActive must be captured after preference write and before deactivation');
  assert.ok(deactivateIndex > wasActiveIndex, 'deactivation runs after capturing previous status');
  assert.ok(failureIndex > deactivateIndex, 'deactivation failure branch remains');
  assert.ok(confirmIndex > failureIndex, 'second confirmation must run only after deactivate succeeded');

  const confirmBlock = body.slice(Math.max(0, confirmIndex - 20), confirmIndex + 520);
  for (const needle of ['pluginId', 'wasActive', 'previousPreference', 'runtime', 'preferenceStore',
    'guard: terminalDeactivation']) {
    assert.ok(confirmBlock.includes(needle), 'confirmation call must include ' + needle);
  }
  assert.match(confirmBlock, /return\s+confirmTerminalDeactivation\(/, 'registry must return the confirmation result');
  assert.match(body.slice(confirmIndex), /return\s*\{\s*ok:\s*true\s*\}/, 'success still returns ok true');
});

test('T73-S04 guard wire contract and terminal page / settings boundaries are unchanged', () => {
  const contracts = read('packages/contracts/terminal.ts');
  assert.doesNotMatch(contracts, /ERR_TERMINAL_DEACTIVATE_RACE|ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED/,
    'Shell-only deactivation results must not enter the HTTP wire error enum');
  const hostExtension = read('plugins/terminal/host/terminal-extension.ts');
  assert.doesNotMatch(hostExtension, /DEACTIVATE_RACE|ROLLBACK_FAILED/);
  const app = read('apps/terminal/src/App.tsx');
  assert.doesNotMatch(app, /DEACTIVATE_RACE|ROLLBACK_FAILED|terminalDeactivation/,
    'terminal page must not gain Shell deactivation authority or code');
  const settingsPanel = read('apps/terminal/src/components/SettingsPanel.tsx');
  for (const forbidden of [/localStorage/, /sessionStorage/, /fetch\s*\(/, /console\./, /postMessage/]) {
    assert.doesNotMatch(settingsPanel, forbidden);
  }
});
