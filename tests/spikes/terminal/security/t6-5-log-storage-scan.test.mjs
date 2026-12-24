import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

function walk(relDir, out = []) {
  const full = join(root, relDir);
  for (const name of readdirSync(full)) {
    if (name === 'node_modules' || name === 'dist' || name === 'build' || name === 'target') continue;
    const rel = relDir + '/' + name;
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

function terminalPageSources() {
  const files = [
    ...walk('apps/terminal/src').filter((f) => /\.(ts|tsx|css)$/.test(f)),
    'apps/terminal/index.html',
    'apps/terminal/vite.config.ts'
  ];
  return [...new Set(files)].sort();
}

function shellSideSources() {
  return [
    'plugins/terminal/client.tsx',
    ...walk('plugins/terminal/ui').filter((f) => /\.(tsx|ts|css)$/.test(f))
  ].sort();
}

function hostSources() {
  return [
    ...walk('plugins/terminal/host').filter((f) => /\.(ts|js|mjs)$/.test(f)),
    'plugins/terminal/manifest.json',
    'plugins/terminal/native/windows/terminal_launcher.cc',
    'plugins/terminal/native/windows/binding.gyp',
    'apps/server/src/terminal-startup.ts',
    'apps/server/src/startup-args.ts',
    'packages/contracts/terminal.ts',
    'packages/contracts/terminal-binding.ts',
    'packages/contracts/terminal-origin.ts'
  ].sort();
}

function allAuditedSources() {
  return [...new Set([...terminalPageSources(), ...shellSideSources(), ...hostSources()])].sort();
}

/** Strip block/line comments and string-literal doc comments are not executable proof; keep code only for API bans. */
function codeOnly(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function scan(files, rules, label) {
  const violations = [];
  for (const file of files) {
    const text = read(file);
    const code = codeOnly(text);
    for (const [name, pattern] of rules) {
      if (pattern.test(code)) violations.push({ file, rule: name });
    }
  }
  assert.deepEqual(violations, [], label + ' violations: ' + JSON.stringify(violations));
}

test('T65-SCAN-01 audit scope exists and production terminal modules emit no logs', () => {
  for (const file of [
    'plugins/terminal/client.tsx',
    'plugins/terminal/ui/terminal-frame.tsx',
    'plugins/terminal/host/terminal-console.ts',
    'plugins/terminal/host/terminal-extension.ts',
    'plugins/terminal/native/windows/terminal_launcher.cc',
    'apps/terminal/src/App.tsx',
    'apps/terminal/src/terminal-client.ts',
    'apps/terminal/src/xterm-controller.ts',
    'apps/server/src/terminal-startup.ts',
    'apps/server/src/startup-args.ts'
  ]) {
    assert.equal(existsSync(join(root, file)), true, file + ' must exist');
  }
  assert.ok(terminalPageSources().length >= 12);
  assert.ok(hostSources().length >= 25);

  scan([...terminalPageSources(), ...shellSideSources(), ...hostSources()], [
    ['console call', /(?:^|[^A-Za-z0-9_$-])console\s*\./m],
    ['stdout write', /process\.stdout\.write/],
    ['stderr write', /process\.stderr\.write/],
    ['native printf', /\b(?:printf|fprintf|std::cout|std::cerr)\b/],
    ['OutputDebugString', /OutputDebugString/]
  ], 'terminal sources must not log terminal data');

  const main = read('apps/server/src/main.ts');
  assert.ok(main.includes("process.stderr.write('[terminal] startup configuration unavailable; terminal remains disabled\\n');"));
  const terminalBlock = main.slice(main.indexOf('let terminalStartup'), main.indexOf('type HostOptions'));
  assert.match(terminalBlock, /catch \{ process\.stderr\.write\('\[terminal\] startup configuration unavailable; terminal remains disabled\\n'\); \}/,
    'terminal startup catch must use the fixed message only');
  assert.equal((terminalBlock.match(/stderr\.write/g) || []).length, 1, 'terminal startup may emit only one fixed log');
  assert.equal(/catch\s*\(\s*\w+/.test(terminalBlock), false, 'terminal startup catch must not bind/log the caught error');
  assert.equal(/terminalBlock/.test('') || terminalBlock.includes('${'), false, 'terminal startup log must not interpolate runtime data');
  const extensions = read('apps/server/src/local-host-extensions.ts');
  assert.ok(extensions.includes("process.stderr.write('[extension] optional local extension unavailable\\n');"));
  const acquire = extensions.slice(extensions.indexOf('function acquire'), extensions.indexOf('const available='));
  assert.match(acquire, /catch\{\s*\/\/ Factories must clean[^\n]*\n\s*process\.stderr\.write\('\[extension\] optional local extension unavailable\\n'\);\s*return undefined;\s*\}/,
    'extension factory catch must use the fixed unavailable message only');
  assert.equal((acquire.match(/stderr\.write/g) || []).length, 1, 'extension factory catch may emit only one fixed log');
});

test('T65-SCAN-02 terminal page, Shell frame and Host terminal modules never persist terminal data', () => {
  const storageRules = [
    ['localStorage', /\blocalStorage\b/],
    ['sessionStorage', /\bsessionStorage\b/],
    ['indexedDB', /\bindexedDB\b/],
    ['document.cookie', /document\.cookie/],
    ['CacheStorage', /\bcaches\s*\./],
    ['window.name', /window\.name\b/]
  ];
  scan([...terminalPageSources(), ...shellSideSources()], storageRules, 'terminal browser surfaces must not persist');
  const settingsModule = 'plugins/terminal/host/terminal-settings.ts';
  assert.equal(existsSync(join(root, settingsModule)), true, settingsModule + ' must exist');
  const fsImportPattern = /from\s+['"]node:fs(?:\/promises)?['"]|from\s+['"]fs(?:\/promises)?['"]|require\(\s*['"]fs/;
  const hostFsAllowed = [settingsModule];
  const hostWithoutSettings = hostSources().filter((file) => !hostFsAllowed.includes(file));
  scan(hostWithoutSettings, [
    ...storageRules,
    ['fs import', fsImportPattern],
    ['file write API', /\b(?:writeFile|appendFile|createWriteStream|writeFileSync|appendFileSync|openSync)\s*\(/],
    ['file read of data', /\b(?:readFile|readFileSync|createReadStream)\s*\(/]
  ], 'Host terminal modules must not persist or log terminal data to files');

  scan(hostFsAllowed, [...storageRules,
    ['console call', /(?:^|[^A-Za-z0-9_$-])console\s*\./m],
    ['stdout write', /process\.stdout\.write/],
    ['stderr write', /process\.stderr\.write/]
  ], 'terminal settings module must not log or use browser storage');
  const fsImporters = hostSources().filter((file) => fsImportPattern.test(codeOnly(read(file))));
  assert.deepEqual(fsImporters, [settingsModule], 'only terminal-settings.ts may import node:fs for the fixed settings file');
  const settingsCode = codeOnly(read(settingsModule));
  assert.match(settingsCode, /terminal-preferences-v1\.json/, 'settings module must use the fixed file name');
  assert.match(settingsCode, /\.tmp/, 'settings module must use the fixed temporary suffix');
  assert.match(settingsCode, /storeDir/, 'settings module must derive its path only from trusted storeDir');
  assert.match(settingsCode, /512/, 'settings module must enforce the 512-byte file cap');
  for (const forbiddenKey of ['projectId', 'projectLabel', 'command', 'output', 'token', 'cwd', 'root', 'path', 'sessionId']) {
    assert.doesNotMatch(settingsCode, new RegExp(`['"]${forbiddenKey}['"]\\s*:`), 'settings module must not write terminal field ' + forbiddenKey);
  }

  assert.equal(/\b(?:history\.(?:pushState|replaceState)|location\.(?:href|assign|replace)\s*=)/.test(
    terminalPageSources().map((f) => read(f)).join('\n')), false, 'terminal page must not write URL/history');
  assert.equal(/[?&](?:token|capability|secret)=/i.test(allAuditedSources().map((f) => read(f)).join('\n')), false,
    'terminal sources must not put credentials in URLs');
});

test('T65-SCAN-03 no message bridge, dangerous DOM API, remote resource, auto navigation or clipboard API', () => {
  scan(allAuditedSources(), [
    ['postMessage', /\bpostMessage\b/],
    ['message listener', /addEventListener\s*\(\s*['"]message['"]/],
    ['parent/opener access', /\bwindow\.(?:parent|opener|top)\b/],
    ['innerHTML', /\binnerHTML\b/],
    ['outerHTML', /\bouterHTML\b/],
    ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
    ['document.write', /document\.write\b/],
    ['eval', /\beval\s*\(/],
    ['Function constructor', /new\s+Function\b/],
    ['string timer', /\bset(?:Timeout|Interval)\s*\(\s*['"]/],
    ['WebSocket', /\bWebSocket\b/],
    ['EventSource', /\bEventSource\b/],
    ['XMLHttpRequest', /\bXMLHttpRequest\b/],
    ['sendBeacon', /\bsendBeacon\b/],
    ['importScripts', /\bimportScripts\b/],
    ['window.open', /\bwindow\.open\b/],
    ['auto navigation', /\blocation\.(?:href|assign|replace)\s*=/],
    ['clipboard API', /navigator\.clipboard/],
    ['web links addon', /WebLinksAddon|addon-web-links/],
    ['clipboard addon', /ClipboardAddon|addon-clipboard/],
    ['search addon', /SearchAddon|addon-search/]
  ], 'terminal surfaces must stay free of bridge/dangerous render/remote IO');

  const page = terminalPageSources().map((f) => read(f)).join('\n');
  const externalUrls = [...page.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0])
    .filter((url) => !url.startsWith('http://127.0.0.1'));
  assert.deepEqual(externalUrls, [], 'terminal page must not reference non-loopback URLs');
  const html = read('apps/terminal/index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /<link\b/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  for (const cssFile of terminalPageSources().filter((f) => f.endsWith('.css'))) {
    const css = codeOnly(read(cssFile));
    assert.doesNotMatch(css, /@import\b/i, cssFile + ' must not @import');
    assert.doesNotMatch(css, /url\s*\(\s*['"]?https?:/i, cssFile + ' must not load remote CSS assets');
  }
  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.ok(controller.includes("document.execCommand('copy')"), 'explicit copy remains allowed');
  assert.equal(/document\.execCommand\((?!'copy'\))/.test(controller), false, 'only copy command may be used');
  assert.equal(controller.includes("'paste'"), false, 'paste must stay native xterm input, not execCommand paste');
});

test('T65-SCAN-04 credentials stay in the terminal client closure and Host checks only', () => {
  const nonClientUi = [...shellSideSources(), ...terminalPageSources().filter((f) => !f.endsWith('/terminal-client.ts'))];
  scan(nonClientUi, [
    ['session token header', /x-ws-token/i],
    ['session token path', /\/api\/session-token/],
    ['root token', /\brootToken\b/],
    ['canonical root', /\bcanonicalRoot\b/],
    ['host session token variable', /\bhostToken\b/]
  ], 'Shell frame and terminal UI must not touch tokens or roots');

  const client = read('apps/terminal/src/terminal-client.ts');
  assert.ok(client.includes("'x-ws-token'"));
  assert.ok(client.includes("'/api/session-token'"));
  assert.ok(client.includes("'/api/extensions/terminal/'"));
  for (const needle of ['localStorage', 'sessionStorage', 'console.', 'postMessage', 'window.parent']) {
    assert.equal(client.includes(needle), false, 'terminal client closure must not contain ' + needle);
  }
  const shellFrame = read('plugins/terminal/ui/terminal-frame.tsx');
  assert.ok(shellFrame.includes("origin + '/' + terminalProjectHash(normalizeTerminalProjectHint(activeProjectId))"),
    'iframe src must stay origin-only, optionally followed by a canonical non-credential project hint');
  const shellClient = read('plugins/terminal/client.tsx');
  assert.equal(/fetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|postMessage/.test(shellClient), false);
  assert.equal(/fetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage/.test(shellFrame), false);
  const host = allAuditedSources().filter((f) => f.startsWith('plugins/terminal/host/') || f.startsWith('packages/contracts/terminal'))
    .map((f) => read(f)).join('\n');
  assert.equal(/process\.(?:stdout|stderr)\.write|(?:^|[^A-Za-z0-9_$-])console\s*\./m.test(host), false, 'Host terminal code must not emit logs');
});

test('T65-SCAN-06 PTY worker keeps the output cap bounded with pause/resume backpressure', () => {
  const worker = codeOnly(read('plugins/terminal/host/windows-pty-worker.ts'));
  assert.match(worker, /interface Pty \{[\s\S]*?pause\(\):void;resume\(\):void;/, 'worker PTY port must expose node-pty pause/resume');
  assert.match(worker, /PTY_OUTPUT_HIGH_WATER=PTY_OUTPUT_BYTES\/2/);
  assert.match(worker, /PTY_OUTPUT_LOW_WATER=PTY_OUTPUT_BYTES\/4/);
  assert.match(worker, /if\(bytes>=PTY_OUTPUT_HIGH_WATER\)pausePty\(\);/, 'high-water output must pause the PTY');
  assert.match(worker, /if\(bytes<=PTY_OUTPUT_LOW_WATER\)resumePty\(\);/, 'acked low-water output must resume the PTY');
  assert.match(worker, /function pausePty\(\):void \{[\s\S]*?terminal\.pause\(\);[\s\S]*?\}/);
  assert.match(worker, /function resumePty\(\):void \{[\s\S]*?terminal\.resume\(\);[\s\S]*?\}/);
  assert.match(worker, /if\(added\+bytes>PTY_OUTPUT_BYTES\)fail\(\);/, 'hard cap violation must still fail closed');
  assert.match(codeOnly(read('plugins/terminal/host/pty-host-port.ts')), /if\(bytes\+n>PTY_OUTPUT_BYTES\)return false;/, 'host PTY port must keep its bounded output cap');
  assert.equal(/queued\.length=0/.test(worker), true, 'exit still clears queued output once');
});

test('T65-SCAN-05 dependencies stay pinned with no extra xterm addons or remote assets', () => {
  const pkg = JSON.parse(read('apps/terminal/package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['@xterm/addon-fit', '@xterm/xterm', 'react', 'react-dom']);
  assert.equal(pkg.dependencies['@xterm/xterm'], '5.5.0');
  assert.equal(pkg.dependencies['@xterm/addon-fit'], '0.10.0');
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.doesNotMatch(version, /^[\^~]/, name + ' must stay exact');
  }
  const lock = JSON.parse(read('apps/terminal/package-lock.json'));
  for (const name of ['@xterm/xterm', '@xterm/addon-fit']) {
    assert.equal(lock.packages['node_modules/' + name].version, pkg.dependencies[name]);
  }
  assert.equal(Object.keys(lock.packages).filter((k) => /xterm/.test(k)).length, 2, 'only two xterm packages in lockfile');
  const audit = read('docs/evidence/terminal/t6-3-xterm-dependency-audit.md');
  assert.match(audit, /MIT/);
  assert.match(audit, /found 0 vulnerabilities/);
});
