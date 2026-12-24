import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');
function filesUnder(dir) {
  const out = [];
  const full = join(root, dir);
  for (const name of readdirSync(full)) {
    const child = dir + '/' + name;
    if (statSync(join(root, child)).isDirectory()) out.push(...filesUnder(child));
    else out.push(child);
  }
  return out;
}
const srcFiles = () => filesUnder('apps/terminal/src');
const codeFiles = () => srcFiles().filter(file => /\.(ts|tsx)$/.test(file));

const FORBIDDEN = [
  [/postMessage/, 'postMessage'],
  [/addEventListener\s*\(\s*['"]message['"]/, 'message listener'],
  [/window\.parent/, 'window.parent'],
  [/\blocalStorage\b/, 'localStorage'],
  [/\bsessionStorage\b/, 'sessionStorage'],
  [/\binnerHTML\b/, 'innerHTML'],
  [/dangerouslySetInnerHTML/, 'dangerouslySetInnerHTML'],
  [/document\.write\b/, 'document.write'],
  [/\beval\s*\(/, 'eval'],
  [/new\s+Function\b/, 'Function constructor'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/sendBeacon/, 'sendBeacon'],
  [/\bconsole\./, 'console logging'],
  [/navigator\.clipboard/, 'clipboard API'],
  [/\bwindow\.open\b/, 'window.open'],
  [/https?:\/\//, 'absolute URL']
];

test('T63-S01 terminal app exists with expected files and no bridge, storage, dangerous render or remote URLs', () => {
  for (const rel of [
    'apps/terminal/src/terminal-client.ts',
    'apps/terminal/src/terminal-input.ts',
    'apps/terminal/src/xterm-controller.ts',
    'apps/terminal/src/App.tsx',
    'apps/terminal/src/components/SessionTabs.tsx',
    'apps/terminal/src/components/NewSessionPanel.tsx',
    'apps/terminal/src/components/TerminalViewport.tsx',
    'apps/terminal/src/components/StatusBar.tsx',
    'apps/terminal/src/styles.css'
  ]) {
    assert.equal(existsSync(join(root, rel)), true, rel + ' must exist');
  }
  for (const file of codeFiles()) {
    const text = read(file);
    for (const [pattern, name] of FORBIDDEN) {
      assert.doesNotMatch(text, pattern, file + ' contains forbidden ' + name);
    }
    assert.doesNotMatch(text, /from\s+['"][^'"]*(?:\/plugins\/|\/apps\/|^node:)/, file + ' imports outside allowed boundary');
  }
  const client = read('apps/terminal/src/terminal-client.ts');
  for (const file of codeFiles()) {
    const text = read(file);
    if (file.endsWith('/terminal-client.ts')) continue;
    assert.doesNotMatch(text, /\bfetch\s*\(/, file + ' must not call fetch directly');
  }
  const apiLiterals = [...client.matchAll(/['"`](\/api\/[^'"`]*)['"`]/g)].map(match => match[1]);
  assert.ok(apiLiterals.length >= 2, 'client must contain explicit API literals');
  for (const literal of apiLiterals) {
    assert.ok(
      literal === '/api/session-token' || literal.startsWith('/api/extensions/terminal/'),
      'client API literal must stay on the terminal wire: ' + literal
    );
  }
  for (const needle of ['x-ws-token', 'credentials', 'no-store', 'redirect', 'terminalErrorMessage', 'TextDecoder', 'getReader']) {
    assert.ok(client.includes(needle), 'client missing ' + needle);
  }
  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.ok(controller.includes("document.execCommand('copy')"), 'explicit copy must use a copy command only');
  assert.equal(/document\.execCommand\((?!'copy'\))/.test(controller), false, 'only execCommand("copy") is allowed');
  assert.ok(controller.includes('hasSelection') && controller.includes('getSelection'));
  assert.match(controller, /attachCustomKeyEventHandler\s*\(/);
  assert.match(controller, /ctrlKey/);
  assert.match(controller, /shiftKey/);
  for (const forbidden of ['WebLinksAddon', 'addon-web-links', 'ClipboardAddon', 'addon-clipboard', 'addon-search']) {
    assert.equal(controller.includes(forbidden), false, 'xterm controller must not use ' + forbidden);
  }
  const main = read('apps/terminal/src/main.tsx');
  assert.match(main, /import\s+['"]@xterm\/xterm\/css\/xterm\.css['"]/);
  for (const file of srcFiles().filter(f => f.endsWith('.css'))) {
    const css = read(file);
    assert.doesNotMatch(css, /@import/, file + ' must not @import');
    assert.doesNotMatch(css, /https?:\/\//, file + ' must not reference remote URLs');
  }
});

test('T63-S02 xterm and fit dependencies stay pinned and integrity matches the audit record', () => {
  const pkg = JSON.parse(read('apps/terminal/package.json'));
  assert.equal(pkg.dependencies['@xterm/xterm'], '5.5.0');
  assert.equal(pkg.dependencies['@xterm/addon-fit'], '0.10.0');
  assert.deepEqual(Object.keys(pkg.dependencies).filter(name => name.startsWith('@xterm/')).sort(),
    ['@xterm/addon-fit', '@xterm/xterm']);
  for (const name of Object.keys(pkg.dependencies)) assert.doesNotMatch(pkg.dependencies[name], /^[\^~]/);
  const lock = JSON.parse(read('apps/terminal/package-lock.json'));
  assert.equal(lock.packages['node_modules/@xterm/xterm'].version, '5.5.0');
  assert.equal(lock.packages['node_modules/@xterm/xterm'].integrity,
    'sha512-hqJHYaQb5OptNunnyAnkHyM8aCjZ1MEIDTQu1iIbbTD/xops91NB5yq1ZK/dC2JDbVWtF23zUtl9JE2NqwT87A==');
  assert.equal(lock.packages['node_modules/@xterm/addon-fit'].version, '0.10.0');
  assert.equal(lock.packages['node_modules/@xterm/addon-fit'].integrity,
    'sha512-UFYkDm4HUahf2lnEyHvio51TNGiLK66mqP2JoATy7hRZeXaGMRDr00JiSF7m63vR5WKATF605yEggJKsw0JpMQ==');
  const audit = read('docs/evidence/terminal/t6-3-xterm-dependency-audit.md');
  assert.match(audit, /MIT/);
  assert.match(audit, /found 0 vulnerabilities/);
});

test('T63-S03 terminal UI has the frozen anchors, accessibility and fixed copy wiring', () => {
  const all = codeFiles().map(read).join('\n');
  for (const anchor of [
    'terminal-root', 'terminal-unavailable', 'terminal-empty', 'terminal-session-tab', 'terminal-new',
    'terminal-new-panel', 'terminal-project-select', 'terminal-profile-select', 'terminal-create-submit',
    'terminal-toolbar-interrupt', 'terminal-toolbar-close', 'terminal-status', 'terminal-gap-notice',
    'terminal-cleanup-warning', 'terminal-session-close', 'terminal-frame-unavailable',
    'terminal-new-project-hint', 'terminal-settings', 'terminal-settings-panel',
    'terminal-settings-default-profile', 'terminal-settings-follow-project',
    'terminal-settings-font-size', 'terminal-settings-cursor-blink',
    'terminal-settings-save', 'terminal-settings-close', 'terminal-settings-error'
  ]) {
    if (anchor === 'terminal-frame-unavailable') continue;
    assert.ok(all.includes('data-testid="' + anchor + '"'), 'missing anchor ' + anchor);
  }
  assert.match(all, /role="tab"/);
  assert.match(all, /role="tablist"/);
  assert.match(all, /aria-selected=/);
  assert.match(all, /aria-label=/);
  assert.match(all, /TERMINAL_COPY/);
  assert.match(all, /terminalPhaseLabel/);
  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.match(controller, /from\s+['"]@xterm\/xterm['"]/);
  assert.match(controller, /from\s+['"]@xterm\/addon-fit['"]/);
  assert.match(controller, /scrollback:\s*500/);
  assert.match(controller, /allowProposedApi:\s*false/);
  assert.match(controller, /cursorBlink:\s*options\.cursorBlink\s*\?\?\s*false/);
  assert.match(controller, /fontSize:\s*options\.fontSize\s*\?\?\s*13/);
  assert.match(controller, /applySettings\s*\(/);
  assert.match(controller, /disableStdin/);
  assert.match(controller, /ResizeObserver/);
  assert.match(controller, /150/);
  assert.match(controller, /normalizeTerminalSize/);
  const app = read('apps/terminal/src/App.tsx');
  assert.match(app, /createTerminalClient/);
  assert.match(app, /bootstrap/);
  assert.match(all, /\.attach\(/);
  for (const method of ['status', 'projects', 'sessions', 'create', 'attach', 'write', 'resize', 'interrupt', 'close',
    'settings', 'saveSettings']) {
    assert.match(all, new RegExp('\\.' + method + '\\('), 'terminal UI must use client.' + method);
  }
});

test('T63-S04 terminal html keeps no inline script and source has no forbidden inline style', () => {
  const html = read('apps/terminal/index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(html, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
});
