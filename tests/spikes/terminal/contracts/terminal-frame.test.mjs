import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');
const source = rel => read(rel);

function filesUnder(dir) {
  const out = [], full = join(root, dir);
  for (const name of readdirSync(full)) {
    const child = dir + '/' + name;
    if (statSync(join(root, child)).isDirectory()) out.push(...filesUnder(child));
    else out.push(child);
  }
  return out;
}

test('T61-S01 Shell terminal contribution stays inert and path-compatible', () => {
  const client = source('plugins/terminal/client.tsx');
  const frame = source('plugins/terminal/ui/terminal-frame.tsx');
  for (const [name, text] of [['client.tsx', client], ['terminal-frame.tsx', frame]]) {
    for (const pattern of [/postMessage/, /addEventListener\s*\(\s*['"]message['"]/, /window\.parent/,
      /\bfetch\s*\(/, /WebSocket/, /localStorage/, /sessionStorage/, /innerHTML/, /dangerouslySetInnerHTML/]) {
      assert.doesNotMatch(text, pattern, name + ' contains ' + pattern);
    }
  }
  assert.match(client, /from\s+['"]\.\/ui\/terminal-frame\.tsx['"]/);
  assert.match(client, /render:\s*\(\s*input\s*\)\s*=>\s*<TerminalFrame\s+activeProjectId=\{input\.activeProjectId\}\s*\/>/);
  assert.deepEqual([...client.matchAll(/\binput\.([A-Za-z0-9_]+)/g)].map((match) => match[1]), ['activeProjectId'],
    'terminal contribution must only read the allowlisted project hint from panel input');
  // The iframe source stays the validated origin plus either '/' or a canonical
  // non-credential project-hint fragment. No query, token, capability or bridge.
  assert.match(frame, /normalizeTerminalProjectHint/);
  assert.match(frame, /terminalProjectHash\(/);
  assert.match(frame, /origin \+ '\/'/);
  assert.match(frame, /activeProjectId\?:\s*string\s*\|\s*null/);
  assert.doesNotMatch(frame, /\?[a-z]+=|capability|token\s*=|sandbox|allow=/i);
  assert.doesNotMatch(frame, /location\.(?:search|href)|URLSearchParams/);
  assert.match(frame, /title="终端"/);
  assert.match(frame, /data-testid="terminal-frame-unavailable"/);
  assert.match(frame, /resolveTerminalOrigin\(/);
});

test('T61-S02 terminal manifest keeps empty permissions and no Host entrypoint', () => {
  const manifest = JSON.parse(read('plugins/terminal/manifest.json'));
  assert.equal(manifest.id, 'weavespace.terminal');
  assert.deepEqual(manifest.provides, ['workspace.bottom-panel']);
  assert.deepEqual(manifest.requestedPermissions, []);
  assert.deepEqual(manifest.activationEvents, []);
  assert.deepEqual(manifest.fileExtensions, []);
  assert.deepEqual(manifest.requires, []);
  assert.equal(manifest.entrypoints.host, undefined);
  assert.equal(typeof manifest.entrypoints.client, 'string');
});

test('T61-S03 terminal app has no scripts, storage, message bridge or remote URLs', () => {
  const files = filesUnder('apps/terminal').filter(file => !file.includes('node_modules') && !file.startsWith('apps/terminal/dist'));
  const src = files.filter(file => file.startsWith('apps/terminal/src/') && /\.(ts|tsx|css)$/.test(file));
  assert.ok(src.length >= 3, 'apps/terminal source skeleton must exist');
  for (const file of files.filter(f => f.endsWith('.html'))) {
    const html = read(file);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, file + ' has an inline script');
    assert.doesNotMatch(html, /<script[^>]*\bsrc=["']https?:/i, file + ' loads a remote script');
    assert.doesNotMatch(html, /<style[\s>]/i, file + ' has inline style');
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, file + ' has an inline event handler');
  }
  const html = read('apps/terminal/index.html');
  assert.match(html, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
  for (const file of src) {
    const text = read(file);
    for (const pattern of [/postMessage/, /addEventListener\s*\(\s*['"]message['"]/, /window\.parent/,
      /WebSocket/, /EventSource/, /localStorage/, /sessionStorage/, /innerHTML/, /dangerouslySetInnerHTML/]) {
      assert.doesNotMatch(text, pattern, file + ' contains ' + pattern);
    }
    assert.doesNotMatch(text, /https?:\/\//, file + ' embeds an absolute URL');
    if (file === 'apps/terminal/src/terminal-client.ts') {
      // T6-3: only the same-origin API client may fetch, and only the frozen endpoints.
      const literals = [...text.matchAll(/['"`](\/api\/[^'"`]*)['"`]/g)].map(match => match[1]);
      assert.ok(literals.length >= 2, 'terminal client must name its endpoints');
      for (const literal of literals) {
        assert.ok(literal === '/api/session-token' || literal.startsWith('/api/extensions/terminal/'),
          'unexpected terminal client API literal: ' + literal);
      }
      assert.doesNotMatch(text, /WebSocket|EventSource|XMLHttpRequest|sendBeacon/, 'terminal client uses a non-HTTP transport');
    } else {
      assert.doesNotMatch(text, /\bfetch\s*\(/, file + ' must not call fetch directly');
      assert.doesNotMatch(text, /\btoken\b|capability/i, file + ' must not reference credentials');
    }
  }
  const app = read('apps/terminal/src/App.tsx');
  assert.match(app, /data-testid="terminal-root"/);
});

test('T61-S04 terminal Vite config uses strict headers and no React preamble plugin', () => {
  const config = read('apps/terminal/vite.config.ts');
  assert.match(config, /terminalSecurityHeaders\(/);
  assert.match(config, /WS_SHELL_ORIGIN/);
  assert.match(config, /hmr:\s*false/);
  assert.doesNotMatch(config, /@vitejs\/plugin-react/);
  assert.doesNotMatch(config, /plugins:\s*\[[^\]]*react/);
  assert.match(config, /server:\s*\{/);
  assert.match(config, /preview:\s*\{/);
  assert.match(config, /host:\s*'127\.0\.0\.1'/);
});
