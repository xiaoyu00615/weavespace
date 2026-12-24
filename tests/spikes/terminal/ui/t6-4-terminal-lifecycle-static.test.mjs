import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');

test('T64-S01 terminal recovery controller resets on attach, clears pending input and refreshes after close', () => {
  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.match(controller, /reset\(\):\s*void/);
  assert.match(controller, /terminal\.reset\(\)/);

  const viewport = read('apps/terminal/src/components/TerminalViewport.tsx');
  assert.match(viewport, /controllerRef\.current\?\.reset\(\)/, 'attached must reset xterm before writing Host buffer');
  const attachedIndex = viewport.indexOf("case 'attached':");
  assert.ok(attachedIndex >= 0);
  const attachedBlock = viewport.slice(attachedIndex, attachedIndex + 1200);
  assert.match(attachedBlock, /queueRef\.current\?\.clear\(\)|getQueue\(\)\.clear\(\)/, 're-attach must clear pending input');
  assert.match(viewport, /reconnecting:\s*true/, 'reconnect state must be exposed');
  const reconnectingIndex = viewport.indexOf('reconnecting: true');
  const reconnectBlock = viewport.slice(Math.max(0, reconnectingIndex - 600), reconnectingIndex + 600);
  assert.match(reconnectBlock, /clear\(\)|setInteractive\(false\)/, 'reconnect must disable input / clear pending queue');
  assert.match(viewport, /client\.sessions\(\)/, 'closed stream must refresh sessions once');
  assert.doesNotMatch(viewport, /\.create\s*\(/, 'recovery must never auto-create sessions');
  assert.match(viewport, /sessionLostNotice/);
  assert.match(viewport, /ERR_TERMINAL_NOT_FOUND/);
  assert.match(viewport, /canWritePhase/);

  const app = read('apps/terminal/src/App.tsx');
  const bootstrap = app.slice(0, app.indexOf('const updateSession'));
  assert.doesNotMatch(bootstrap, /\.create\s*\(/, 'bootstrap must never auto-create sessions');
  assert.match(app, /projectLabel === '项目已不可用'/, 'revoked project label must be observed');

  const input = read('apps/terminal/src/terminal-input.ts');
  assert.match(input, /projectRevokedNotice:\s*'项目已不可用或授权已撤销，会话已关闭。'/);
  assert.match(input, /sessionLostNotice:\s*'会话已不存在（应用可能已重启），请移除该标签后重新新建。'/);
});

test('T64-S02 status bar exposes revoked project and lost session notices with frozen anchors', () => {
  const status = read('apps/terminal/src/components/StatusBar.tsx');
  assert.match(status, /data-testid="terminal-project-revoked"/);
  assert.match(status, /data-testid="terminal-session-lost"/);
  assert.match(status, /TERMINAL_COPY\.projectRevokedNotice/);
  assert.match(status, /TERMINAL_COPY\.sessionLostNotice/);
  assert.match(status, /data-testid="terminal-gap-notice"/);
  assert.match(status, /data-testid="terminal-cleanup-warning"/);
  assert.match(status, /data-testid="terminal-reconnect-notice"/);
  assert.match(status, /data-testid="terminal-approval-closed"/);
  assert.match(status, /role="status"/);
  assert.match(status, /aria-live="polite"/);

  const app = read('apps/terminal/src/App.tsx');
  assert.match(app, /projectRevoked=/);
  assert.match(app, /sessionLost=/);
});

test('T64-S03 session tabs and panes expose accessible tab relationships and small-size rules', () => {
  const tabs = read('apps/terminal/src/components/SessionTabs.tsx');
  assert.match(tabs, /role="tablist"/);
  assert.match(tabs, /role="tab"/);
  assert.match(tabs, /aria-selected=/);
  assert.match(tabs, /aria-controls=/);
  assert.match(tabs, /aria-label=/);
  const viewport = read('apps/terminal/src/components/TerminalViewport.tsx');
  assert.match(viewport, /role="tabpanel"/);
  assert.match(viewport, /aria-labelledby=/);
  const css = read('apps/terminal/src/styles.css');
  assert.match(css, /overflow-y:\s*auto/, 'terminal must remain vertically scrollable at 88px');
  assert.match(css, /overflow-x:\s*auto/, 'tabs must scroll horizontally on narrow widths');
  assert.match(css, /:focus-visible/);
  assert.match(css, /outline:\s*2px solid/);
});

test('T64-S04 Shell registry checks the Host guard before preference or deactivation', () => {
  const registry = read('apps/shell/src/capabilities/registry.ts');
  assert.match(registry, /from\s+['"]\.\/terminal-guard(?:\.ts)?['"]/);
  assert.match(registry, /terminalDeactivationGuard\?:/);
  assert.match(registry, /createTerminalDeactivationGuard\(/);
  assert.match(registry, /terminalDeactivation\.check\(/);
  assert.match(registry, /terminalDeactivation\.canDeactivate\(\)/);
  assert.match(registry, /terminalDeactivation\.noteActivated\(\)/);
  assert.match(registry, /canDeactivate:\s*\(\)\s*=>\s*terminalDeactivation\.canDeactivate\(\)/);
  const enabledIndex = registry.indexOf('async setEnabled(pluginId, enabled)');
  assert.ok(enabledIndex >= 0);
  const body = registry.slice(enabledIndex, enabledIndex + 6000);
  assert.match(body, /pluginId\s*===\s*terminalManifest\.id/);
  const checkIndex = body.indexOf('await terminalDeactivation.check()');
  const prefIndex = body.indexOf('preferenceStore.set(pluginId, enabled)');
  const deactivateIndex = body.indexOf('runtime.deactivate(pluginId)');
  assert.ok(checkIndex >= 0 && prefIndex > checkIndex,
    'guard must run before preference write so denied disable leaves preference unchanged');
  assert.ok(deactivateIndex > checkIndex, 'guard must run before runtime.deactivate');
  const guardBlock = body.slice(checkIndex - 200, checkIndex + 500);
  assert.match(guardBlock, /if\s*\(!result\.ok\)/, 'denied guard must return before preference/deactivation');
  assert.match(guardBlock, /ok:\s*false/, 'denied guard must report failure');
  assert.match(guardBlock, /errorCode:\s*result\.errorCode/);
  assert.match(guardBlock, /reason:\s*result\.reason/);
  // Existing terminal default-off registration stays intact.
  assert.match(registry, /\{\s*manifest:\s*terminalManifest as PluginManifest,\s*module:\s*createTerminalClientModule\(\),\s*activate:\s*false\s*\}/);
  // CapabilityProvider accepts a trusted test/composition port, default real guard used downstream.
  const context = read('apps/shell/src/capabilities/CapabilityContext.tsx');
  assert.match(context, /terminalDeactivationGuard\?:/);
  assert.match(read('apps/shell/src/capabilities/terminal-guard.ts'), /credentials:\s*'same-origin'/);
  assert.match(read('apps/shell/src/capabilities/terminal-guard.ts'), /redirect:\s*'error'/);
});
