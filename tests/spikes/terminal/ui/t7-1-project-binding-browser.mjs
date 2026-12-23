// T7-1 real Chrome + real Windows Host project-binding hint test.
// Shell fixture switches the non-sensitive activeProjectId hint only; the
// production BottomPanelContent -> allowlist -> terminal contribution ->
// TerminalFrame chain renders the real terminal page.
// Approval uses a deterministic injected confirmation port (always allow), NOT the native dialog.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createShellServer } from '../../../../apps/server/src/server.ts';
import { createProjectRuntime } from '../../../../apps/server/src/project-runtime.ts';
import { inspectProjectRoot } from '../../../../packages/project-registry/index.ts';
import { createTerminalHostStartup } from '../../../../apps/server/src/terminal-startup.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const evidence = process.env.SPIKE_EVIDENCE;
const chromePath = process.env.SPIKE_CHROME;
if (!evidence || !chromePath) throw Error('SPIKE_EVIDENCE and SPIKE_CHROME are required');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T7-1 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T7-1 project binding hint: default follows Shell active project, switch without reload, invalid/unauthorized hint ignored, existing session keeps binding',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: [],
  servers: {},
  host: null,
  terminalOrigin: null,
  shellOrigin: null
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T7-1 UI PASS', name);
};
function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['WS_TERMINAL_ORIGIN', 'WS_SHELL_ORIGIN', 'WS_API_TARGET', 'WS_TERMINAL_PORT'].includes(key.toUpperCase())) delete env[key];
  }
  return { ...env, ...extra };
}
function startVite(label, appDir, port, extraEnv) {
  const vite = join(root, appDir, 'node_modules/vite/bin/vite.js');
  assert.ok(existsSync(vite), appDir + ' dependencies missing');
  const proc = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: join(root, appDir), env: cleanEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  const log = { out: '', err: '' };
  proc.stdout.on('data', b => { log.out += b.toString(); });
  proc.stderr.on('data', b => { log.err += b.toString(); });
  return { label, proc, log, url: 'http://127.0.0.1:' + port };
}
async function pollFetch(url, ms, label, server) {
  const end = Date.now() + ms;
  let last = 'not-probed';
  while (Date.now() < end) {
    if (server?.proc.exitCode !== null && server?.proc.exitCode !== undefined) {
      throw Error(label + ' exited ' + server.proc.exitCode + '\n' + server.log.err.slice(-1500));
    }
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
      last = 'http-' + r.status;
      await r.arrayBuffer();
      if (r.status >= 200 && r.status < 500) return;
    } catch (error) { last = String(error?.message ?? error); }
    await sleep(120);
  }
  throw Error('timeout waiting for ' + label + ' (' + last + ')');
}

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t71-browser-'));
const projectRootA = join(base, 'project-a');
const projectRootB = join(base, 'project-b');
await mkdir(projectRootA);
await mkdir(projectRootB);
const servers = [];
let host = null;
let hostHandle = null;
let hostClosed = false;
let chrome = null;
let tab = null;
let cdpPort = null;
let terminalOrigin = '';
let shellOrigin = '';
let hostToken = '';
let terminalContextId = null;
let terminalContextCreations = 0;
const contexts = [];
const consoleEntries = [];
const exceptions = [];
const logEntries = [];
const failures = [];
let approvalCalls = 0;

function runConfirmation() {
  approvalCalls++;
  return Promise.resolve(true);
}
async function hostCall(path, body) {
  const r = await fetch(host.url + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-ws-token': hostToken,
      origin: terminalOrigin, 'sec-fetch-site': 'same-origin'
    },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
  });
  return { status: r.status, body: await r.json() };
}
async function hostSessions() {
  const r = await hostCall('/api/extensions/terminal/sessions', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.sessions;
}
async function guardSnapshot() {
  const r = await hostCall('/api/terminal/guard', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'known');
  return r.body.activity;
}
async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(80);
  }
  throw Error('timeout waiting for ' + label + (lastError ? ': ' + lastError.message : ''));
}

try {
  const shellPort = await freePort();
  let terminalPort = await freePort();
  while (terminalPort === shellPort) terminalPort = await freePort();
  terminalOrigin = 'http://127.0.0.1:' + terminalPort;
  shellOrigin = 'http://127.0.0.1:' + shellPort;
  summary.terminalOrigin = terminalOrigin;
  summary.shellOrigin = shellOrigin;
  assert.notEqual(shellPort, terminalPort);

  const inspectedA = inspectProjectRoot(projectRootA);
  const inspectedB = inspectProjectRoot(projectRootB);
  assert.equal(inspectedA.status, 'READY');
  assert.equal(inspectedB.status, 'READY');
  const record = (projectId, name, rootDir, inspected) => ({
    projectId, name, rootDir, canonicalRoot: inspected.canonicalRoot, rootToken: inspected.rootToken,
    grantedAt: new Date().toISOString(), grantSource: 'os-dialog'
  });
  const records = [
    record('project-a', '项目甲', projectRootA, inspectedA),
    record('project-b', '项目乙', projectRootB, inspectedB)
  ];
  const store = {
    durability: 'memory', load: () => records.map(item => ({ ...item })),
    async commitAdd() { throw Error('unexpected'); },
    async commitRename() { throw Error('unexpected'); },
    async commitRevoke() { return undefined; }
  };
  const startup = createTerminalHostStartup({ terminalOrigin, runConfirmation, pumpIntervalMs: 10 });
  assert.equal(startup.availability, 'ready', 'native launcher and node-pty must be built/installed');
  hostHandle = await createShellServer({
    port: 0,
    managed: {
      create: (deps) => createProjectRuntime({
        ...deps, store, grantSource: 'os-dialog', allowEphemeralRevocation: true
      })
    },
    localExtensionFactories: [startup.factory],
    terminalGuard: startup.guard,
    allowedOrigins: [terminalOrigin, shellOrigin]
  });
  host = { url: hostHandle.url, close: () => hostHandle.close() };
  summary.host = host.url;
  const tokenResponse = await fetch(host.url + '/api/session-token', { signal: AbortSignal.timeout(3000) });
  assert.equal(tokenResponse.status, 200);
  hostToken = (await tokenResponse.json()).token;
  assert.equal(typeof hostToken, 'string');

  const shellServer = startVite('shell-dev', 'apps/shell', shellPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin, WS_API_TARGET: host.url
  });
  const terminalServer = startVite('terminal-dev', 'apps/terminal', terminalPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_API_TARGET: host.url, WS_TERMINAL_PORT: String(terminalPort)
  });
  servers.push(shellServer, terminalServer);
  const fixtureUrl = shellOrigin + '/test-fixtures/t7-1-project-binding.html';
  await pollFetch(fixtureUrl, 30000, 'shell dev', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal dev', terminalServer);

  const profile = join(base, 'chrome-profile');
  await mkdir(profile, { recursive: true });
  chrome = spawn(chromePath, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, '--window-size=1280,800', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  for (let i = 0; i < 400; i++) {
    try {
      const raw = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      if (/^\d+$/.test(raw)) { cdpPort = raw; break; }
    } catch { /* not ready */ }
    if (chrome.exitCode !== null) throw Error('Chrome exited ' + chrome.exitCode);
    await sleep(100);
  }
  assert.match(cdpPort || '', /^\d+$/);
  process.env.CDP_PORT = cdpPort;
  const version = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/version')).json();
  summary.chrome = version.Browser;
  const { newTab } = await import('../../../../docs/evidence/ux-02c-05-tree-interactions/cdp.mjs');
  const page = await newTab('about:blank');
  tab = page.tab;
  await tab.send('Runtime.enable');
  await tab.send('Page.enable');
  await tab.send('Network.enable');
  await tab.send('Log.enable');
  tab.on('Runtime.executionContextCreated', p => {
    contexts.push(p.context);
    if (p.context.origin === terminalOrigin && p.context.auxData?.isDefault) terminalContextCreations++;
  });
  tab.on('Runtime.executionContextDestroyed', p => {
    const index = contexts.findIndex(c => c.id === p.executionContextId);
    if (index >= 0) contexts.splice(index, 1);
  });
  tab.on('Runtime.executionContextsCleared', () => { contexts.length = 0; });
  tab.on('Runtime.consoleAPICalled', p => {
    const text = (p.args ?? []).map(a => a.value ?? a.description ?? '').join(' ');
    consoleEntries.push({ type: p.type, text });
  });
  tab.on('Runtime.exceptionThrown', p => {
    exceptions.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception');
  });
  tab.on('Log.entryAdded', p => logEntries.push(p.entry?.text ?? ''));
  tab.on('Network.requestWillBeSent', p => summary.requests.push(p.request.url));
  tab.on('Network.loadingFailed', p => failures.push({ url: p.requestId, error: p.errorText, blocked: p.blockedReason }));

  async function topEval(expression) {
    const r = await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async function termEval(expression) {
    assert.ok(terminalContextId, 'terminal context missing');
    const r = await tab.send('Runtime.evaluate', {
      expression, contextId: terminalContextId, returnByValue: true, awaitPromise: true, userGesture: true
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitTop(expression, ms, label) {
    return waitFor(async () => {
      try { return await topEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'shell ' + label);
  }
  async function waitTerm(expression, ms, label) {
    return waitFor(async () => {
      try { return await termEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'terminal ' + label);
  }
  async function topClick(id) {
    const ok = await topEval(`(()=>{const el=document.getElementById(${JSON.stringify(id)});if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing shell button ' + id);
  }
  async function clickTestId(id) {
    const ok = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(id)}]');if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing terminal element ' + id);
  }
  async function iframeSrc() {
    return topEval(`document.querySelector('[data-testid="terminal-iframe"]')?.getAttribute('src') ?? null`);
  }
  async function waitIframeSrc(expected, ms, label) {
    return waitFor(async () => (await iframeSrc()) === expected, ms, label || 'iframe src ' + expected);
  }
  async function waitTermHash(expected, ms, label) {
    return waitFor(async () => (await termEval('location.hash')) === expected, ms, label || 'terminal hash ' + expected);
  }
  async function setSelectValue(testId, value) {
    const actual = await termEval(`(()=>{const s=document.querySelector('[data-testid=${JSON.stringify(testId)}]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,${JSON.stringify(value)});s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    assert.equal(actual, value, 'select did not change: ' + testId);
  }
  async function panelState() {
    return termEval(`(()=>{
      const panel=document.querySelector('[data-testid="terminal-new-panel"]');
      if(!panel)return null;
      const sel=document.querySelector('[data-testid="terminal-project-select"]');
      return {
        projectId: sel?.value ?? null,
        options: sel ? [...sel.options].map(o=>({value:o.value,label:o.textContent})) : [],
        hint: document.querySelector('[data-testid="terminal-new-project-hint"]')?.textContent?.trim() ?? null
      };
    })()`);
  }
  async function openNewPanel() {
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 10000, 'new button enabled');
    await clickTestId('terminal-new');
    await waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel visible');
  }
  async function cancelNewPanel() {
    await clickTestId('terminal-new-cancel');
    await waitTerm(`!document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel closed');
  }
  async function activeTabInfo() {
    return termEval(`(()=>{const t=document.querySelector('[data-testid="terminal-session-tab"][aria-selected="true"]');return t?{id:t.dataset.sessionId,text:t.textContent}:null;})()`);
  }
  async function paneRowsText(id) {
    return termEval(`(()=>{const p=Array.from(document.querySelectorAll('.ws-terminal__pane')).find(x=>x.dataset.sessionId===${JSON.stringify(id)});return p?(p.querySelector('.xterm-rows')?.textContent ?? ''):'';})()`);
  }
  async function waitRows(id, marker, ms, label) {
    return waitFor(async () => {
      const text = await paneRowsText(id);
      return text.includes(marker) ? text : false;
    }, ms, label || `rows contain ${marker}`);
  }
  async function focusActiveTerminal() {
    await termEval(`(()=>{const pane=document.querySelector('.ws-terminal__pane[data-active="true"]');const ta=pane?.querySelector('.xterm-helper-textarea');if(!ta)return false;ta.focus();return document.activeElement===ta;})()`);
    assert.equal(await termEval(`document.activeElement?.classList?.contains('xterm-helper-textarea') === true`), true, 'xterm textarea not focused');
    await sleep(60);
  }
  async function pressKey(key, code, vk, modifiers = 0, text) {
    const baseKey = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...baseKey });
    if (text) await tab.send('Input.dispatchKeyEvent', { type: 'char', text, unmodifiedText: text, ...baseKey });
    await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...baseKey });
  }
  async function typeLine(text) {
    await focusActiveTerminal();
    await tab.send('Input.insertText', { text });
    await sleep(80);
    await pressKey('Enter', 'Enter', 13, 0, '\r');
  }

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Page.navigate', { url: fixtureUrl });
  await waitTop(`document.querySelector('[data-testid="t71-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready');
  await waitTop(`document.querySelector('[data-testid="t71-active-project"]')?.textContent === 'project-b'`, 5000, 'fixture initial project-b');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe mounted');
  terminalContextId = await waitFor(() => {
    const latest = [...contexts].reverse().find(c => c.origin === terminalOrigin && c.auxData?.isDefault);
    return latest ? latest.id : null;
  }, 30000, 'terminal execution context');
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');

  const projectsReply = await hostCall('/api/extensions/terminal/projects', {});
  assert.equal(projectsReply.status, 200, JSON.stringify(projectsReply.body));
  assert.deepEqual(projectsReply.body.projects.map(p => p.projectId), ['project-a', 'project-b']);
  await waitIframeSrc(terminalOrigin + '/#project=project-b', 10000, 'initial iframe hash hint');
  await waitTermHash('#project=project-b', 10000, 'initial terminal hash hint');
  assert.equal((await hostSessions()).length, 0, 'mounting terminal with a project hint must not auto-create a session');
  assert.equal(approvalCalls, 0);

  // P01 default follows Shell active project (project-b is second in Host list).
  await openNewPanel();
  const p01 = await panelState();
  assert.ok(p01, 'new panel state missing');
  assert.equal(p01.projectId, 'project-b', 'new panel must default to Shell active project, not list first');
  assert.deepEqual(p01.options.map(o => o.label), ['项目甲', '项目乙']);
  assert.equal(p01.hint, '默认跟随当前项目，可更改');
  const initialUrl = await termEval(`(()=>{const u=new URL(location.href);return {pathname:u.pathname,search:u.search,hash:u.hash};})()`);
  assert.equal(initialUrl.search, '', 'terminal URL must not carry a query');
  assert.equal(initialUrl.pathname, '/', 'terminal URL must stay origin root');
  assert.equal(initialUrl.hash, '#project=project-b');
  assert.equal(approvalCalls, 0);
  assert.equal((await hostSessions()).length, 0);
  const p01Frame = await topEval(`(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');return {src:f.getAttribute('src'),title:f.title,allow:f.getAttribute('allow'),sandbox:f.getAttribute('sandbox'),count:document.querySelectorAll('iframe').length};})()`);
  assert.equal(p01Frame.title, '终端');
  assert.equal(p01Frame.allow, null);
  assert.equal(p01Frame.sandbox, null);
  assert.equal(p01Frame.count, 1);
  await cancelNewPanel();
  pass('P01-default-follows-shell-project', { selected: p01.projectId, options: p01.options, hint: p01.hint, iframe: p01Frame.src, url: initialUrl });

  // P02 switching project updates only the hint hash: no reload, no extra attach/bootstrap, no auto create/close.
  const marker = 't71-doc-' + Math.random().toString(36).slice(2);
  await termEval(`window.__t71DocMarker = ${JSON.stringify(marker)}; true`);
  const contextIdBefore = terminalContextId;
  const creationsBefore = terminalContextCreations;
  const sessionCallsBefore = summary.requests.filter(url => url.includes('/api/extensions/terminal/sessions')).length;
  const tokenCallsBefore = summary.requests.filter(url => url.includes('/api/session-token')).length;
  const iframeElBefore = await topEval(`(()=>{window.__t71IframeEl = document.querySelector('[data-testid="terminal-iframe"]');return true;})()`);
  assert.equal(iframeElBefore, true);
  await topClick('t71-set-a');
  await waitTop(`document.querySelector('[data-testid="t71-active-project"]')?.textContent === 'project-a'`, 5000, 'fixture project-a');
  await waitIframeSrc(terminalOrigin + '/#project=project-a', 10000, 'iframe hint project-a');
  await waitTermHash('#project=project-a', 10000, 'terminal hash project-a');
  await sleep(500);
  const markerAfter = await termEval(`window.__t71DocMarker ?? null`);
  assert.equal(markerAfter, marker, 'switching project reloaded the terminal document');
  assert.equal(terminalContextId, contextIdBefore, 'terminal execution context changed on project switch');
  assert.equal(terminalContextCreations, creationsBefore, 'terminal document executed more than once on project switch');
  assert.equal(await topEval(`document.querySelector('[data-testid="terminal-iframe"]') === window.__t71IframeEl`), true,
    'project switch replaced the iframe element');
  assert.equal(summary.requests.filter(url => url.includes('/api/extensions/terminal/sessions')).length, sessionCallsBefore,
    'project switch triggered an extra sessions refresh/bootstrap');
  assert.equal(summary.requests.filter(url => url.includes('/api/session-token')).length, tokenCallsBefore,
    'project switch triggered an extra token bootstrap');
  assert.equal((await hostSessions()).length, 0, 'project switch must not auto-create sessions');
  await openNewPanel();
  const p02a = await panelState();
  assert.equal(p02a.projectId, 'project-a');
  assert.equal(p02a.hint, '默认跟随当前项目，可更改');
  await cancelNewPanel();
  await topClick('t71-set-b');
  await waitIframeSrc(terminalOrigin + '/#project=project-b', 10000, 'iframe hint project-b');
  await waitTermHash('#project=project-b', 10000, 'terminal hash project-b');
  await sleep(300);
  assert.equal(await termEval(`window.__t71DocMarker ?? null`), marker, 'switching back reloaded the terminal document');
  await openNewPanel();
  const p02b = await panelState();
  assert.equal(p02b.projectId, 'project-b');
  await cancelNewPanel();
  pass('P02-switch-project-without-reload', {
    contextCreations: terminalContextCreations, markerKept: true, iframeElementKept: true,
    extraSessionCalls: 0, extraTokenCalls: 0, selectedAfterA: p02a.projectId, selectedAfterB: p02b.projectId
  });

  // P03 invalid and unauthorized hints are ignored; Host still rejects unauthorized create.
  const contextBeforeInvalid = terminalContextId;
  await topClick('t71-set-invalid');
  await waitTop(`document.querySelector('[data-testid="t71-active-project"]')?.textContent === '../invalid/path'`, 5000, 'fixture invalid hint');
  await waitIframeSrc(terminalOrigin + '/', 10000, 'invalid hint dropped before iframe src');
  // Removing a hash by assigning src without a fragment makes Chrome navigate the
  // iframe document (valid-to-valid hash switches stay same-document, see P02).
  terminalContextId = await waitFor(() => {
    const latest = [...contexts].reverse().find(c =>
      c.origin === terminalOrigin && c.auxData?.isDefault && c.id !== contextBeforeInvalid);
    return latest ? latest.id : null;
  }, 30000, 'terminal execution context after invalid-hint navigation');
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after invalid hint');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty after invalid hint');
  await waitTermHash('', 10000, 'terminal hash cleared for invalid hint');
  await sleep(300);
  assert.equal((await iframeSrc()).includes('invalid'), false, 'invalid hint reached iframe src');
  await openNewPanel();
  const p03Invalid = await panelState();
  assert.equal(p03Invalid.projectId, 'project-a', 'invalid hint must fall back to first project');
  assert.equal(p03Invalid.hint, '默认选中第一项，可更改');
  await cancelNewPanel();

  await topClick('t71-set-missing');
  await waitTop(`document.querySelector('[data-testid="t71-active-project"]')?.textContent === 'missing-project-t71'`, 5000, 'fixture missing project hint');
  await waitIframeSrc(terminalOrigin + '/#project=missing-project-t71', 10000, 'syntactically valid unknown hint reaches iframe fragment');
  await waitTermHash('#project=missing-project-t71', 10000, 'terminal hash unknown hint');
  await openNewPanel();
  const p03Missing = await panelState();
  assert.equal(p03Missing.projectId, 'project-a', 'unknown/unauthorized hint must fall back to first available project');
  assert.equal(p03Missing.hint, '默认选中第一项，可更改');
  await cancelNewPanel();
  assert.equal((await hostSessions()).length, 0);
  assert.equal(approvalCalls, 0);
  const unauthorized = await hostCall('/api/extensions/terminal/create', {
    projectId: 'missing-project-t71', profileId: 'cmd', operationId: 'op-t71-unauth-' + Date.now()
  });
  assert.equal(unauthorized.status, 403, 'unauthorized create must be rejected by Host: ' + JSON.stringify(unauthorized));
  assert.equal(unauthorized.body.status, 'error');
  assert.equal(unauthorized.body.errorCode, 'ERR_TERMINAL_PROJECT_UNAVAILABLE');
  assert.equal((await hostSessions()).length, 0);
  assert.equal(approvalCalls, 0);
  pass('P03-invalid-or-unauthorized-hint-ignored', {
    invalidSrc: terminalOrigin + '/', invalidSelected: p03Invalid.projectId, invalidHint: p03Invalid.hint,
    unknownSelected: p03Missing.projectId, unknownHint: p03Missing.hint,
    unauthorizedCreate: { status: unauthorized.status, errorCode: unauthorized.body.errorCode }
  });

  // P04 existing session keeps its project binding when Shell switches active project.
  await topClick('t71-set-b');
  await waitIframeSrc(terminalOrigin + '/#project=project-b', 10000, 'iframe hint project-b for session');
  await waitTermHash('#project=project-b', 10000, 'terminal hash project-b for session');
  await openNewPanel();
  await setSelectValue('terminal-profile-select', 'windows-powershell-5.1');
  const createDisabled = await termEval(`document.querySelector('[data-testid="terminal-create-submit"]').disabled`);
  assert.equal(createDisabled, false, 'create submit must be enabled');
  await clickTestId('terminal-create-submit');
  const psTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.text.includes('Windows PowerShell 5.1') && t.text.includes('运行中') ? t : false;
  }, 45000, 'PS5.1 running');
  assert.ok(approvalCalls >= 1, 'create must go through the injected approval port');
  const createdSessionId = psTab.id;
  await focusActiveTerminal();
  await typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output 'WS-T71-PROJECT-B'`);
  await waitRows(createdSessionId, 'WS-T71-PROJECT-B', 20000, 'project B session output');
  const beforeSwitch = (await hostSessions()).find(s => s.sessionId === createdSessionId);
  assert.ok(beforeSwitch && beforeSwitch.projectId === 'project-b' && beforeSwitch.projectLabel === '项目乙' && beforeSwitch.phase === 'running',
    'session not bound to project-b: ' + JSON.stringify(beforeSwitch));

  await topClick('t71-set-a');
  await waitIframeSrc(terminalOrigin + '/#project=project-a', 10000, 'iframe hint project-a while running');
  await waitTermHash('#project=project-a', 10000, 'terminal hash project-a while running');
  await sleep(500);
  const afterSwitch = (await hostSessions()).find(s => s.sessionId === createdSessionId);
  assert.ok(afterSwitch && afterSwitch.projectId === 'project-b' && afterSwitch.projectLabel === '项目乙' && afterSwitch.phase === 'running',
    'existing session changed project or phase after Shell project switch: ' + JSON.stringify(afterSwitch));
  assert.equal((await hostSessions()).length, 1, 'project switch must not create extra sessions');
  assert.equal((await guardSnapshot()).running, 1);
  const tabAfter = await activeTabInfo();
  assert.ok(tabAfter && tabAfter.id === createdSessionId && tabAfter.text.includes('项目乙') && tabAfter.text.includes('运行中'),
    'active tab lost original project binding: ' + JSON.stringify(tabAfter));
  const rowsAfterSwitch = await paneRowsText(createdSessionId);
  assert.ok(rowsAfterSwitch.includes('WS-T71-PROJECT-B'), 'existing session output lost after project switch');
  await focusActiveTerminal();
  await typeLine(`Write-Output 'WS-T71-STILL-B'`);
  await waitRows(createdSessionId, 'WS-T71-STILL-B', 20000, 'existing session continues after project switch');
  const stillBound = (await hostSessions()).find(s => s.sessionId === createdSessionId);
  assert.equal(stillBound.projectId, 'project-b', 'existing session cwd/project binding must not change');
  await openNewPanel();
  const p04New = await panelState();
  assert.equal(p04New.projectId, 'project-a', 'new session panel must default to newly active project');
  assert.equal(p04New.hint, '默认跟随当前项目，可更改');
  await cancelNewPanel();
  assert.equal(await termEval(`document.querySelectorAll('[data-testid="terminal-session-tab"]').length`), 1);
  pass('P04-existing-session-keeps-project-binding', {
    sessionId: createdSessionId, beforeSwitchProject: beforeSwitch.projectId, afterSwitchProject: afterSwitch.projectId,
    activeTab: tabAfter.text, newPanelDefault: p04New.projectId, markerKept: true, guard: await guardSnapshot()
  });

  // Final audit for this slice.
  const termAudit = await termEval(`(()=>{const u=new URL(location.href);return {storage:[localStorage.length,sessionStorage.length],search:u.search,hash:u.hash,html:document.documentElement.outerHTML};})()`);
  assert.deepEqual(termAudit.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(termAudit.search, '');
  assert.equal(/^#project=[A-Za-z0-9._~%-]+$/.test(termAudit.hash) || termAudit.hash === '', true, 'unexpected terminal hash: ' + termAudit.hash);
  assert.equal(termAudit.html.includes(hostToken), false, 'terminal DOM leaked token');
  const frameAudit = await topEval(`(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');return {src:f.getAttribute('src'),storage:Object.values(localStorage),html:document.documentElement.outerHTML,iframes:document.querySelectorAll('iframe').length,url:location.href};})()`);
  assert.equal(frameAudit.iframes, 1);
  assert.equal(frameAudit.src, terminalOrigin + '/#project=project-a');
  assert.equal(frameAudit.src.includes(hostToken), false);
  assert.equal(frameAudit.src.includes('?'), false);
  assert.equal(frameAudit.src.includes('project-a') && !frameAudit.src.includes(encodeURIComponent(projectRootA)), true);
  assert.equal(frameAudit.url.includes(hostToken), false);
  assert.equal(frameAudit.storage.some(v => String(v).includes(hostToken)), false, 'Shell storage leaked token');
  assert.equal(frameAudit.html.includes(hostToken), false, 'Shell DOM leaked token');
  const badConsole = [...consoleEntries.map(e => e.text), ...exceptions, ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRootA) || text.includes(projectRootB) ||
    /WS-T71-(PROJECT|STILL)/.test(text));
  assert.deepEqual(badConsole, [], 'browser console/logs carried secrets or terminal markers');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  pass('P05-no-token-leak-or-hidden-io', {
    iframeSrc: frameAudit.src, terminalStorage: termAudit.storage, contextsCreated: terminalContextCreations,
    requests: summary.requests.length,
    origins: [...new Set(summary.requests.map(url => { try { return new URL(url).origin; } catch { return url; } }))]
  });

  summary.limitations.push('T7-1 approval uses a deterministic injected allow port (not the native dialog); real native confirmation remains covered by T5 gate 4 evidence and T6-2 Host tests.');
  summary.limitations.push('T7-1 uses the test-allowed memory store with two projects and a test fixture driving production BottomPanelContent -> safe allowlist -> terminal contribution -> TerminalFrame; BottomDock passing state.activeProjectId is asserted by static tests.');
  summary.limitations.push('Switching the hint updates the iframe URL fragment only; Chrome real-browser checks prove the document is not reloaded and no extra bootstrap/attach occurs.');
  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T7-1 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T7-1 UI BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  summary.approvalCalls = approvalCalls;
  summary.consoleTail = consoleEntries.slice(-10);
  summary.exceptionTail = exceptions.slice(-5);
  summary.logTail = logEntries.slice(-10);
  summary.networkFailures = failures.slice(-10);
  try { if (chrome && chrome.exitCode === null) chrome.kill(); } catch { /* ignore */ }
  for (const server of servers) {
    try { if (server?.proc && server.proc.exitCode === null) server.proc.kill(); } catch { /* ignore */ }
  }
  summary.servers = servers.map(s => ({
    label: s.label, exitCode: s.proc.exitCode,
    stderrTail: s.log.err.slice(-1500), stdoutTail: s.log.out.slice(-800)
  }));
  if (!hostClosed) { try { if (host) await host.close(); } catch (error) { summary.hostCloseError = String(error?.message ?? error); } }
  try { await sleep(200); } catch { /* ignore */ }
  try { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) {
    summary.cleanupError = String(error?.message ?? error);
  }
  await writeFile(join(evidence, 't7-1-ui-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't7-1-browser-stdout.txt'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
