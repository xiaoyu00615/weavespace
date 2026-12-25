import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('T72-S01 settings contract and Host store keep fixed fields and fixed file only', () => {
  const contract = read('packages/contracts/terminal.ts');
  for (const needle of [
    'TERMINAL_SETTINGS_LIMITS', 'TERMINAL_SETTINGS_DEFAULTS', 'TERMINAL_SETTINGS_FILE_MAX_BYTES',
    'decodeTerminalSettingsSaveRequest', 'decodeTerminalSettings',
    'ERR_TERMINAL_SETTINGS_SAVE_FAILED', '终端设置无法保存，请稍后重试',
    'fontSizeMin: 12', 'fontSizeMax: 20', 'fontSize: 13', 'cursorBlink: false'
  ]) {
    assert.ok(contract.includes(needle), 'terminal contract missing ' + needle);
  }

  const rel = 'plugins/terminal/host/terminal-settings.ts';
  assert.equal(existsSync(join(root, rel)), true, rel + ' must exist');
  const store = read(rel);
  for (const needle of [
    "terminal-preferences-v1.json", '.tmp', 'storeDir', '512', 'version', 'defaultProfileId',
    'followActiveProject', 'fontSize', 'cursorBlink', 'isAbsolute'
  ]) {
    assert.ok(store.includes(needle), 'settings store missing ' + needle);
  }
  for (const forbidden of [/postMessage/, /localStorage/, /sessionStorage/, /\bconsole\s*\./,
    /process\.stdout/, /process\.stderr/, /\bfetch\s*\(/, /\bnew\s+(?:Request|Response)\b/, /\brequest\s*\./]) {
    assert.doesNotMatch(store, forbidden, 'settings store must not log, bridge or touch requests: ' + forbidden);
  }
  assert.match(store, /from\s+['"]node:fs\/promises['"]/);
  assert.match(store, /from\s+['"]node:path['"]/);
  assert.doesNotMatch(store, /\b(?:projectId|projectLabel|command|cwd|rootToken|sessionId)['"]?\s*:/,
    'settings store must not declare terminal data fields');
  const otherHost = ['plugins/terminal/host/terminal-console.ts', 'plugins/terminal/host/terminal-extension.ts',
    'plugins/terminal/host/terminal-wire.ts', 'apps/server/src/terminal-startup.ts'];
  for (const file of otherHost) {
    assert.doesNotMatch(read(file), /from\s+['"]node:fs(?:\/promises)?['"]/, file + ' must not import node:fs');
  }
});

test('T72-S02 Host startup and extension wire the trusted storeDir and guarded settings actions', () => {
  const extension = read('plugins/terminal/host/terminal-extension.ts');
  assert.match(extension, /'settings'/);
  assert.match(extension, /'settings-save'/);
  assert.match(extension, /controller\.settings\s*\(/);
  assert.match(extension, /controller\.saveSettings\s*\(/);
  assert.match(extension, /if \(!request\.isAuthorized\(\) \|\| request\.signal\.aborted\) return forbidden\(\);/);

  const wire = read('plugins/terminal/host/terminal-wire.ts');
  assert.match(wire, /'settings'/);
  assert.match(wire, /'settings-save'/);
  assert.match(wire, /decodeTerminalSettingsSaveRequest/);

  const consoleSource = read('plugins/terminal/host/terminal-console.ts');
  assert.match(consoleSource, /settingsStore/);
  assert.match(consoleSource, /settings\s*\(\s*\)\s*:/);
  assert.match(consoleSource, /saveSettings\s*\(/);
  assert.match(consoleSource, /ERR_TERMINAL_SETTINGS_SAVE_FAILED/);
  assert.doesNotMatch(consoleSource, /from\s+['"]node:fs(?:\/promises)?['"]/);

  const startup = read('apps/server/src/terminal-startup.ts');
  assert.match(startup, /storeDir\?:\s*string/);
  assert.match(startup, /createTerminalSettingsStore/);
  assert.match(startup, /settingsStore/);
  const main = read('apps/server/src/main.ts');
  assert.match(main, /createTerminalHostStartup\(\{[\s\S]*?storeDir:\s*resolve\(args\.storeDir\)[\s\S]*?\}\)/,
    'main must pass the trusted managed storeDir to terminal startup');
  const terminalBlock = main.slice(main.indexOf('let terminalStartup'), main.indexOf('type HostOptions'));
  assert.equal((terminalBlock.match(/stderr\.write/g) || []).length, 1, 'terminal startup log stays the single fixed message');
});

test('T72-S03 terminal client and settings UI apply saved preferences without new storage or bridges', () => {
  const client = read('apps/terminal/src/terminal-client.ts');
  assert.match(client, /settings\(\):\s*Promise<TerminalSettings>/);
  assert.match(client, /saveSettings\(settings:\s*TerminalSettings\):\s*Promise<TerminalSettings>/);
  assert.match(client, /requestJson\('settings',\s*\{\}\)/);
  assert.match(client, /requestJson\('settings-save'/);
  assert.match(client, /decodeTerminalSettings/);
  for (const forbidden of ['localStorage', 'sessionStorage', 'console.', 'postMessage', 'window.parent']) {
    assert.equal(client.includes(forbidden), false, 'terminal client must not contain ' + forbidden);
  }

  const rel = 'apps/terminal/src/components/SettingsPanel.tsx';
  assert.equal(existsSync(join(root, rel)), true, rel + ' must exist');
  const panel = read(rel);
  for (const anchor of [
    'terminal-settings-panel', 'terminal-settings-default-profile', 'terminal-settings-follow-project',
    'terminal-settings-font-size', 'terminal-settings-cursor-blink', 'terminal-settings-save',
    'terminal-settings-close', 'terminal-settings-error'
  ]) {
    assert.ok(panel.includes('data-testid="' + anchor + '"'), 'settings panel missing anchor ' + anchor);
  }
  for (const forbidden of [/\bfetch\s*\(/, /postMessage/, /localStorage/, /sessionStorage/, /\bconsole\s*\./,
    /innerHTML/, /dangerouslySetInnerHTML/, /https?:\/\//]) {
    assert.doesNotMatch(panel, forbidden, 'settings panel must stay local and safe: ' + forbidden);
  }
  assert.match(panel, /TERMINAL_COPY/);
  assert.match(panel, /Escape/);

  const app = read('apps/terminal/src/App.tsx');
  for (const needle of [
    'data-testid="terminal-settings"', 'SettingsPanel', 'client.settings()', 'client.saveSettings',
    'TERMINAL_SETTINGS_DEFAULTS', 'terminal-settings-read-warning', 'settings.followActiveProject',
    'recommendedProfileId', 'fontSize={settings.fontSize}', 'cursorBlink={settings.cursorBlink}',
    'settingsReadWarning', 'settingsSaving'
  ]) {
    assert.ok(app.includes(needle), 'App.tsx missing ' + needle);
  }
  assert.doesNotMatch(app, /localStorage|sessionStorage|postMessage|console\./);

  const input = read('apps/terminal/src/terminal-input.ts');
  for (const copy of [
    "settingsButton: '设置'", "settingsTitle: '终端设置'", "settingsDefaultProfileLabel: '默认配置'",
    "settingsProfileAuto: '自动选择第一项'", "settingsFollowLabel: '新建会话跟随当前项目'",
    "settingsFontSizeLabel: '字号（12–20）'", "settingsCursorBlinkLabel: '光标闪烁'",
    "settingsSaveButton: '保存'", "settingsCloseButton: '关闭'", "settingsSaving: '正在保存…'",
    "settingsReadWarning: '终端设置读取失败，已使用默认设置。'"
  ]) {
    assert.ok(input.includes(copy), 'terminal copy missing ' + copy);
  }

  const newPanel = read('apps/terminal/src/components/NewSessionPanel.tsx');
  assert.match(newPanel, /recommendedProfileId:\s*string/);
  assert.match(newPanel, /profileTouched/);
  assert.match(newPanel, /recommendedProfileId/);

  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.match(controller, /applySettings/);
  assert.match(controller, /fontSize:\s*options\.fontSize\s*\?\?\s*13/);
  assert.match(controller, /cursorBlink:\s*options\.cursorBlink\s*\?\?\s*false/);
  assert.match(controller, /scrollback:\s*500/);
  assert.match(controller, /allowProposedApi:\s*false/);
  const viewport = read('apps/terminal/src/components/TerminalViewport.tsx');
  assert.match(viewport, /applySettings/);
  assert.match(viewport, /data-terminal-font-size/);
  assert.match(viewport, /data-terminal-cursor-blink/);
});

test('T72-S04 T6-5 scan keeps the single narrow settings exemption and its structure assertions', () => {
  const scan = read('tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs');
  assert.match(scan, /terminal-settings\.ts/);
  assert.match(scan, /terminal-preferences-v1/);
  assert.match(scan, /only terminal-settings\.ts may import node:fs/);
  assert.match(scan, /hostFsAllowed/);
  assert.match(scan, /forbiddenKey/);
  for (const rule of ['localStorage', 'sessionStorage', 'postMessage', 'innerHTML', 'file write API', 'fs import']) {
    assert.ok(scan.includes(rule), 'scan must keep rule ' + rule);
  }
});
