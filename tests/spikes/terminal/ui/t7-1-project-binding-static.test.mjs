import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('T71-S01 shared binding contract is pure and strict', () => {
  const rel = 'packages/contracts/terminal-binding.ts';
  assert.equal(existsSync(join(root, rel)), true, rel + ' must exist');
  const binding = read(rel);
  assert.match(binding, /export\s+const\s+TERMINAL_PROJECT_HINT_MAX\s*=\s*128/);
  assert.match(binding, /export\s+function\s+normalizeTerminalProjectHint\s*\(/);
  assert.match(binding, /export\s+function\s+terminalProjectHash\s*\(/);
  assert.match(binding, /export\s+function\s+parseTerminalProjectHash\s*\(/);
  for (const forbidden of [/postMessage/, /localStorage/, /sessionStorage/, /\bfetch\s*\(/,
    /\bdocument\b/, /\bwindow\b/, /\bconsole\s*\./, /from\s+['"]node:/]) {
    assert.doesNotMatch(binding, forbidden, 'binding contract must stay pure: ' + forbidden);
  }
});

test('T71-S02 Shell chain forwards only the validated project hint', () => {
  const bottomPanels = read('apps/shell/src/capabilities/bottom-panels.ts');
  assert.match(bottomPanels, /normalizeTerminalProjectHint/);
  assert.match(bottomPanels, /activeProjectId/);
  assert.doesNotMatch(bottomPanels, /input\.(?:path|content|sessionId|host)\b/);
  const dock = read('apps/shell/src/components/dock/BottomDock.tsx');
  assert.match(dock, /<BottomPanelContent\b[^>]*activeProjectId=\{state\.activeProjectId \?\? null\}/,
    'BottomDock must pass the current project id into the generic panel content');
  const content = read('apps/shell/src/components/dock/BottomPanelContent.tsx');
  assert.match(content, /activeProjectId\?:\s*string\s*\|\s*null/);
  assert.match(content, /activeProjectId/);
  const client = read('plugins/terminal/client.tsx');
  assert.match(client, /render:\s*\(\s*input\s*\)\s*=>\s*<TerminalFrame\s+activeProjectId=\{input\.activeProjectId\}\s*\/>/);
  assert.deepEqual([...client.matchAll(/\binput\.([A-Za-z0-9_]+)/g)].map((match) => match[1]), ['activeProjectId']);
  const frame = read('plugins/terminal/ui/terminal-frame.tsx');
  assert.match(frame, /normalizeTerminalProjectHint/);
  assert.match(frame, /terminalProjectHash\(/);
  assert.match(frame, /terminal-binding\.ts/);
  assert.match(frame, /title="终端"/);
  assert.match(frame, /data-testid="terminal-iframe"/);
  assert.doesNotMatch(frame, /\?[a-z]+=|capability|token\s*=|sandbox|allow=/i);
  assert.doesNotMatch(frame, /postMessage|localStorage|sessionStorage|window\.parent/);
});

test('T71-S03 terminal page treats the fragment as an untrusted hint only', () => {
  const app = read('apps/terminal/src/App.tsx');
  assert.match(app, /terminal-binding\.ts/);
  assert.match(app, /parseTerminalProjectHash/);
  assert.match(app, /addEventListener\(\s*'hashchange'/);
  assert.match(app, /removeEventListener\(\s*'hashchange'/);
  assert.match(app, /recommendedProjectId/);
  assert.match(app, /recommendedFollowsShellProject/);
  assert.match(app, /projects\.some\(/);
  assert.doesNotMatch(app, /postMessage|localStorage|sessionStorage/);
  const bootstrap = app.slice(0, app.indexOf('const updateSession'));
  assert.doesNotMatch(bootstrap, /\.create\s*\(/, 'project hint handling must never auto-create a session');
  assert.match(app, /\.create\(/);

  const input = read('apps/terminal/src/terminal-input.ts');
  assert.match(input, /projectFollowHint:\s*'默认跟随当前项目，可更改'/);
  assert.match(input, /projectDefaultHint:\s*'默认选中第一项，可更改'/);

  const panel = read('apps/terminal/src/components/NewSessionPanel.tsx');
  assert.match(panel, /recommendedProjectId:\s*string/);
  assert.match(panel, /recommendedFollowsShellProject:\s*boolean/);
  assert.match(panel, /projectTouched/);
  assert.match(panel, /data-testid="terminal-new-project-hint"/);
  assert.match(panel, /TERMINAL_COPY\.projectFollowHint/);
  assert.match(panel, /TERMINAL_COPY\.projectDefaultHint/);
  assert.doesNotMatch(panel, /postMessage|localStorage|sessionStorage|innerHTML/);
});
