// T7-2 real Chrome + real Windows Host settings persistence test.
// The fixture drives the production BottomPanelContent -> safe allowlist ->
// terminal contribution -> TerminalFrame chain with a real terminal page.
// Approval uses a deterministic injected allow port, NOT the native dialog.
// S03 uses a controlled filesystem fault (a directory occupying the fixed
// settings file name); it does not claim to be a real read-only directory.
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
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T7-2 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T7-2 settings persistence: save applies immediately, persists across iframe reload and Host restart, save failure keeps old values',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: [],
  hostRestarts: 0
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T7-2 UI PASS', name);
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

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t72-browser-'));
const projectRootA = join(base, 'project-a');
const projectRootB = join(base, 'project-b');
const storeDir = join(base, 'store');
await mkdir(projectRootA);
await mkdir(projectRootB);
await mkdir(storeDir);
const servers = [];
let host = null;
let hostHandle = null;
let hostClosed = false;
let hostPort = 0;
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
async function startHost(port, settingsStoreDir) {
  const startup = createTerminalHostStartup({ terminalOrigin, storeDir: settingsStoreDir, runConfirmation, pumpIntervalMs: 10 });
  assert.equal(startup.availability, 'ready', 'native launcher and node-pty must be built/installed');
  return createShellServer({
    port,
    managed: {
      create: (deps) => createProjectRuntime({
        ...deps, store, grantSource: 'os-dialog', allowEphemeralRevocation: true
      })
    },
    localExtensionFactories: [startup.factory],
    terminalGuard: startup.guard,
    allowedOrigins: [terminalOrigin, shellOrigin]
  });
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
async function tokenOf() {
  const r = await fetch(host.url + '/api/session-token', { signal: AbortSignal.timeout(3000) });
  assert.equal(r.status, 200);
  return (await r.json()).token;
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

try {
  const shellPort = await freePort();
  let terminalPort = await freePort();
  while (terminalPort === shellPort) terminalPort = await freePort();
  hostPort = await freePort();
  while (hostPort === shellPort || hostPort === terminalPort) hostPort = await freePort();
  terminalOrigin = 'http://127.0.0.1:' + terminalPort;
  shellOrigin = 'http://127.0.0.1:' + shellPort;
  summary.terminalOrigin = terminalOrigin;
  summary.shellOrigin = shellOrigin;
  summary.hostPort = hostPort;
  assert.notEqual(shellPort, terminalPort);

  hostHandle = await startHost(hostPort, storeDir);
  host = { url: hostHandle.url, close: () => hostHandle.close() };
  hostToken = await tokenOf();
  assert.equal(typeof hostToken, 'string');

  const shellServer = startVite('shell-dev', 'apps/shell', shellPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin, WS_API_TARGET: host.url
  });
  const terminalServer = startVite('terminal-dev', 'apps/terminal', terminalPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_API_TARGET: host.url, WS_TERMINAL_PORT: String(terminalPort)
  });
  servers.push(shellServer, terminalServer);
  const fixtureUrl = shellOrigin + '/test-fixtures/t7-2-settings-persistence.html';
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
  async function setSelectValue(testId, value) {
    const actual = await termEval(`(()=>{const s=document.querySelector('[data-testid=${JSON.stringify(testId)}]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,${JSON.stringify(value)});s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    assert.equal(actual, value, 'select did not change: ' + testId);
  }
  async function setInputValue(testId, value) {
    const actual = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(testId)}]');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));return el.value;})()`);
    assert.equal(actual, value, 'input did not change: ' + testId);
  }
  async function setCheckbox(testId, checked) {
    const actual = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(testId)}]');if(el.checked!==${JSON.stringify(checked)})el.click();return el.checked;})()`);
    assert.equal(actual, checked, 'checkbox did not change: ' + testId);
  }
  async function panelState() {
    return termEval(`(()=>{
      const panel=document.querySelector('[data-testid="terminal-new-panel"]');
      if(!panel)return null;
      const sel=document.querySelector('[data-testid="terminal-project-select"]');
      const prof=document.querySelector('[data-testid="terminal-profile-select"]');
      return {
        projectId: sel?.value ?? null,
        profile: prof?.value ?? null,
        options: sel ? [...sel.options].map(o=>({value:o.value,label:o.textContent})) : [],
        hint: document.querySelector('[data-testid="terminal-new-project-hint"]')?.textContent?.trim() ?? null
      };
    })()`);
  }
  async function settingsState() {
    return termEval(`(()=>{
      const panel=document.querySelector('[data-testid="terminal-settings-panel"]');
      if(!panel)return null;
      return {
        profile: document.querySelector('[data-testid="terminal-settings-default-profile"]')?.value ?? null,
        follow: document.querySelector('[data-testid="terminal-settings-follow-project"]')?.checked ?? null,
        font: document.querySelector('[data-testid="terminal-settings-font-size"]')?.value ?? null,
        blink: document.querySelector('[data-testid="terminal-settings-cursor-blink"]')?.checked ?? null,
        error: document.querySelector('[data-testid="terminal-settings-error"]')?.textContent?.trim() ?? null,
        readWarning: document.querySelector('[data-testid="terminal-settings-read-warning"]')?.textContent?.trim() ?? null
      };
    })()`);
  }
  async function openSettings() {
    await waitTerm(`document.querySelector('[data-testid="terminal-settings"]') && !document.querySelector('[data-testid="terminal-settings"]').disabled`, 10000, 'settings button enabled');
    await clickTestId('terminal-settings');
    await waitTerm(`document.querySelector('[data-testid="terminal-settings-panel"]')`, 5000, 'settings panel visible');
  }
  async function closeSettings() {
    await clickTestId('terminal-settings-close');
    await waitTerm(`!document.querySelector('[data-testid="terminal-settings-panel"]')`, 5000, 'settings panel closed');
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
  async function xtermState() {
    return termEval(`(()=>{
      const c=document.querySelector('[data-testid="terminal-xterm"]');
      if(!c)return null;
      const inlineSizes=[...c.querySelectorAll('*')].map(el=>el.style?.fontSize).filter(Boolean);
      return {font:c.getAttribute('data-terminal-font-size'),blink:c.getAttribute('data-terminal-cursor-blink'),inlineSizes:[...new Set(inlineSizes)]};
    })()`);
  }
  async function reloadTop() {
    const oldContext = terminalContextId;
    await tab.send('Page.reload', { ignoreCache: true });
    await waitTop(`document.querySelector('[data-testid="t72-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready after reload');
    await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe after reload');
    terminalContextId = await waitFor(() => {
      const latest = [...contexts].reverse().find(c => c.origin === terminalOrigin && c.auxData?.isDefault && c.id !== oldContext);
      return latest ? latest.id : null;
    }, 30000, 'new terminal execution context');
    await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after reload');
  }

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Page.navigate', { url: fixtureUrl });
  await waitTop(`document.querySelector('[data-testid="t72-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe mounted');
  terminalContextId = await waitFor(() => {
    const latest = [...contexts].reverse().find(c => c.origin === terminalOrigin && c.auxData?.isDefault);
    return latest ? latest.id : null;
  }, 30000, 'terminal execution context');
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');
  assert.equal((await hostSessions()).length, 0, 'mounting terminal must not auto-create sessions');
  assert.equal(approvalCalls, 0);
  const iframeSrc0 = await topEval(`document.querySelector('[data-testid="terminal-iframe"]').getAttribute('src')`);
  assert.equal(iframeSrc0, terminalOrigin + '/#project=project-b');

  await openSettings();
  const initialSettings = await settingsState();
  assert.deepEqual({ profile: initialSettings.profile, follow: initialSettings.follow, font: initialSettings.font, blink: initialSettings.blink, error: initialSettings.error },
    { profile: '', follow: true, font: '13', blink: false, error: null }, 'default settings must load from Host');
  assert.equal(initialSettings.readWarning, null, 'normal read must not show a warning');
  await closeSettings();

  // S01 settings save applies immediately to new panel defaults and live xterm options.
  await openNewPanel();
  const panelBefore = await panelState();
  assert.equal(panelBefore.projectId, 'project-b', 'follow=true must default to Shell active project');
  assert.equal(panelBefore.hint, '默认跟随当前项目，可更改');
  assert.equal(panelBefore.profile, 'cmd', 'default profile null must preselect first available profile');
  await clickTestId('terminal-create-submit');
  const s01Tab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.text.includes('运行中') ? t : false;
  }, 45000, 'CMD session running');
  const s01SessionId = s01Tab.id;
  assert.ok(approvalCalls >= 1, 'session creation must go through the injected approval port');
  await focusActiveTerminal();
  await typeLine(`echo WS-T72-S01`);
  await waitRows(s01SessionId, 'WS-T72-S01', 20000, 'S01 session output');
  const createCallsBefore = summary.requests.filter(url => url.includes('/api/extensions/terminal/create')).length;

  await openSettings();
  const s01Before = await settingsState();
  assert.equal(s01Before.profile, '');
  assert.equal(s01Before.follow, true);
  assert.equal(s01Before.font, '13');
  assert.equal(s01Before.blink, false);
  await setSelectValue('terminal-settings-default-profile', 'windows-powershell-5.1');
  await setCheckbox('terminal-settings-follow-project', false);
  await setInputValue('terminal-settings-font-size', '16');
  await setCheckbox('terminal-settings-cursor-blink', true);
  const s01Draft = await settingsState();
  assert.deepEqual({ profile: s01Draft.profile, follow: s01Draft.follow, font: s01Draft.font, blink: s01Draft.blink },
    { profile: 'windows-powershell-5.1', follow: false, font: '16', blink: true });
  await clickTestId('terminal-settings-save');
  await waitTerm(`!document.querySelector('[data-testid="terminal-settings-panel"]')`, 10000, 'settings panel closed after save');
  const s01Xterm = await waitFor(async () => {
    const state = await xtermState();
    return state && state.font === '16' && state.inlineSizes.includes('16px') ? state : false;
  }, 15000, 'xterm applies fontSize 16');
  assert.equal(s01Xterm.blink, 'true');
  await waitTerm(`document.querySelector('[data-testid="terminal-xterm"]').getAttribute('data-terminal-font-size') === '16' && document.querySelector('[data-testid="terminal-xterm"]').getAttribute('data-terminal-cursor-blink') === 'true'`, 5000, 'xterm data attributes updated');
  await sleep(400);
  const s01Running = (await hostSessions()).find(item => item.sessionId === s01SessionId);
  assert.ok(s01Running && s01Running.phase === 'running' && s01Running.projectId === 'project-b',
    'saving settings must not end or rebind the existing session: ' + JSON.stringify(s01Running));
  assert.ok((await paneRowsText(s01SessionId)).includes('WS-T72-S01'), 'existing output marker lost after settings save');
  assert.equal(summary.requests.filter(url => url.includes('/api/extensions/terminal/create')).length, createCallsBefore,
    'settings save must not create sessions');
  assert.equal((await guardSnapshot()).running, 1);
  await openNewPanel();
  const s01Panel = await panelState();
  assert.equal(s01Panel.projectId, 'project-a', 'follow=false must ignore Shell active project and default to first');
  assert.equal(s01Panel.hint, '默认选中第一项，可更改');
  assert.equal(s01Panel.profile, 'windows-powershell-5.1', 'saved default profile must preselect in new panel');
  await cancelNewPanel();
  await openSettings();
  const s01Saved = await settingsState();
  assert.deepEqual({ profile: s01Saved.profile, follow: s01Saved.follow, font: s01Saved.font, blink: s01Saved.blink, error: s01Saved.error },
    { profile: 'windows-powershell-5.1', follow: false, font: '16', blink: true, error: null });
  await closeSettings();
  const savedHost = await hostCall('/api/extensions/terminal/settings', {});
  assert.deepEqual(savedHost.body.settings, {
    defaultProfileId: 'windows-powershell-5.1', followActiveProject: false, fontSize: 16, cursorBlink: true
  });
  pass('S01-change-settings-applies-immediately', {
    sessionId: s01SessionId, settings: savedHost.body.settings, xterm: s01Xterm,
    newPanel: { projectId: s01Panel.projectId, profile: s01Panel.profile, hint: s01Panel.hint },
    guard: await guardSnapshot(), approvalCalls
  });

  // S02 settings survive terminal iframe reload and a full Host restart on the same storeDir.
  await reloadTop();
  await waitTerm(`document.querySelector('[data-testid="terminal-session-tab"]')`, 20000, 'existing session tab after reload');
  await waitRows(s01SessionId, 'WS-T72-S01', 20000, 'existing output after reload');
  const s02Xterm = await xtermState();
  assert.equal(s02Xterm.font, '16');
  assert.equal(s02Xterm.blink, 'true');
  assert.ok(s02Xterm.inlineSizes.includes('16px'), 'xterm font size must be restored after reload: ' + JSON.stringify(s02Xterm));
  await openSettings();
  const s02Reloaded = await settingsState();
  assert.deepEqual({ profile: s02Reloaded.profile, follow: s02Reloaded.follow, font: s02Reloaded.font, blink: s02Reloaded.blink, error: s02Reloaded.error },
    { profile: 'windows-powershell-5.1', follow: false, font: '16', blink: true, error: null }, 'settings must persist across iframe reload');
  await closeSettings();
  assert.equal((await hostSessions()).length, 1, 'reload must reattach the existing session');

  const approvalsBeforeRestart = approvalCalls;
  await host.close();
  hostClosed = true;
  summary.hostRestarts++;
  hostHandle = await startHost(hostPort, storeDir);
  host = { url: hostHandle.url, close: () => hostHandle.close() };
  hostClosed = false;
  assert.equal(host.url, 'http://127.0.0.1:' + hostPort, 'Host restart must reuse the same trusted port');
  hostToken = await tokenOf();
  await reloadTop();
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after host restart');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty after host restart');
  assert.equal((await hostSessions()).length, 0, 'Host restart must not auto-create a session');
  assert.equal(approvalCalls, approvalsBeforeRestart, 'restart must not trigger approval or session creation');
  await openSettings();
  const s02Restarted = await settingsState();
  assert.deepEqual({ profile: s02Restarted.profile, follow: s02Restarted.follow, font: s02Restarted.font, blink: s02Restarted.blink, error: s02Restarted.error },
    { profile: 'windows-powershell-5.1', follow: false, font: '16', blink: true, error: null }, 'settings must survive Host restart with the same storeDir');
  await closeSettings();
  await openNewPanel();
  const s02Panel = await panelState();
  assert.equal(s02Panel.projectId, 'project-a');
  assert.equal(s02Panel.hint, '默认选中第一项，可更改');
  assert.equal(s02Panel.profile, 'windows-powershell-5.1');
  await cancelNewPanel();
  pass('S02-persist-after-reload-and-host-restart', {
    afterReload: s02Reloaded, xtermAfterReload: s02Xterm, afterRestart: s02Restarted,
    hostRestarts: summary.hostRestarts, autoSessions: 0
  });

  // S03 controlled filesystem failure keeps old values and shows the fixed error.
  await host.close();
  hostClosed = true;
  summary.hostRestarts++;
  const badStoreDir = join(base, 'bad-store');
  await mkdir(badStoreDir);
  await mkdir(join(badStoreDir, 'terminal-preferences-v1.json'));
  hostHandle = await startHost(hostPort, badStoreDir);
  host = { url: hostHandle.url, close: () => hostHandle.close() };
  hostClosed = false;
  hostToken = await tokenOf();
  await reloadTop();
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root with bad store');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty with bad store');
  await openSettings();
  const s03Initial = await settingsState();
  assert.deepEqual({ profile: s03Initial.profile, follow: s03Initial.follow, font: s03Initial.font, blink: s03Initial.blink, error: s03Initial.error },
    { profile: '', follow: true, font: '13', blink: false, error: null }, 'unreadable settings file must fall back to defaults');
  await setInputValue('terminal-settings-font-size', '18');
  await setCheckbox('terminal-settings-cursor-blink', true);
  await clickTestId('terminal-settings-save');
  const s03Error = await waitFor(async () => {
    const state = await settingsState();
    return state && state.error ? state.error : false;
  }, 10000, 'settings save error shown');
  assert.equal(s03Error, '终端设置无法保存，请稍后重试');
  const s03Failed = await settingsState();
  assert.equal(s03Failed.font, '18', 'draft stays in the open panel');
  assert.equal(s03Failed.blink, true);
  assert.equal(await termEval(`document.querySelector('[data-testid="terminal-settings-panel"]') !== null`), true, 'panel stays open on failure');
  const s03Text = await termEval(`document.body.innerText`);
  assert.equal(s03Text.includes(badStoreDir), false, 'error UI must not expose filesystem paths');
  assert.equal(s03Text.includes(hostToken), false, 'error UI must not expose the token');
  await closeSettings();
  await openSettings();
  const s03Reopened = await settingsState();
  assert.deepEqual({ profile: s03Reopened.profile, follow: s03Reopened.follow, font: s03Reopened.font, blink: s03Reopened.blink, error: s03Reopened.error },
    { profile: '', follow: true, font: '13', blink: false, error: null }, 'failed save must keep the previous applied values');
  await closeSettings();
  await openNewPanel();
  const s03Panel = await panelState();
  assert.equal(s03Panel.projectId, 'project-b', 'failed save must keep follow=true default');
  assert.equal(s03Panel.hint, '默认跟随当前项目，可更改');
  assert.equal(s03Panel.profile, 'cmd');
  await cancelNewPanel();
  assert.equal((await hostSessions()).length, 0, 'failed settings save must not create sessions');
  const s03Host = await hostCall('/api/extensions/terminal/settings', {});
  assert.equal(s03Host.status, 200);
  assert.deepEqual(s03Host.body.settings, { defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false });
  pass('S03-save-failure-keeps-old-values', {
    error: s03Error, failedDraft: { font: s03Failed.font, blink: s03Failed.blink }, reopened: s03Reopened,
    newPanel: { projectId: s03Panel.projectId, hint: s03Panel.hint, profile: s03Panel.profile },
    hostSettings: s03Host.body.settings, faultInjection: 'directory occupying terminal-preferences-v1.json in temporary storeDir'
  });

  // Final audit: no storage/token/root leaks, only two loopback origins.
  const termAudit = await termEval(`(()=>{const u=new URL(location.href);return {storage:[localStorage.length,sessionStorage.length],search:u.search,hash:u.hash,html:document.documentElement.outerHTML};})()`);
  assert.deepEqual(termAudit.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(termAudit.search, '');
  assert.equal(termAudit.html.includes(hostToken), false, 'terminal DOM leaked token');
  assert.equal(termAudit.html.includes(badStoreDir), false);
  assert.equal(termAudit.html.includes(projectRootA) || termAudit.html.includes(projectRootB), false, 'terminal DOM leaked project roots');
  const frameAudit = await topEval(`(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');return {src:f.getAttribute('src'),storage:Object.values(localStorage),html:document.documentElement.outerHTML,iframes:document.querySelectorAll('iframe').length,url:location.href};})()`);
  assert.equal(frameAudit.iframes, 1);
  assert.equal(frameAudit.src, terminalOrigin + '/#project=project-b');
  assert.equal(frameAudit.src.includes('?'), false);
  assert.equal(frameAudit.src.includes(hostToken), false);
  assert.equal(frameAudit.url.includes(hostToken), false);
  assert.equal(frameAudit.storage.some(v => String(v).includes(hostToken)), false, 'Shell storage leaked token');
  assert.equal(frameAudit.html.includes(hostToken), false, 'Shell DOM leaked token');
  assert.equal(frameAudit.html.includes(badStoreDir), false, 'Shell DOM leaked filesystem path');
  const badConsole = [...consoleEntries.map(e => e.text), ...exceptions, ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRootA) || text.includes(projectRootB) ||
    text.includes(badStoreDir) || /WS-T72-/.test(text));
  assert.deepEqual(badConsole, [], 'browser console/logs carried secrets, paths or terminal markers');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  pass('S04-no-token-leak-or-hidden-io', {
    iframeSrc: frameAudit.src, terminalStorage: termAudit.storage, contextCreations: terminalContextCreations,
    requests: summary.requests.length,
    origins: [...new Set(summary.requests.map(url => { try { return new URL(url).origin; } catch { return url; } }))]
  });

  summary.limitations.push('T7-2 approval uses a deterministic injected allow port (not the native dialog); real native confirmation remains covered by T5 gate 4 evidence and T6-2/T7 native process tests.');
  summary.limitations.push('T7-2 uses a test-allowed memory project store with two projects and the production BottomPanelContent -> safe allowlist -> terminal contribution -> TerminalFrame chain; Dock wiring is covered by static tests.');
  summary.limitations.push('S03 triggers a real save failure by pre-creating a directory at the fixed settings file name inside a temporary storeDir (controlled filesystem fault), not by claiming a read-only directory; the settings read falls back to defaults with HTTP 200 so the read-warning UI is verified by static/client tests only.');
  summary.limitations.push('Host restart reuses the same loopback Host port and storeDir so the Vite dev proxy target stays unchanged; sessions are intentionally not restored across Host restart (T6-4 boundary).');
  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T7-2 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T7-2 UI BROWSER FAIL', error);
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
  await writeFile(join(evidence, 't7-2-settings-persistence-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't7-2-settings-persistence-browser-stdout.txt'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
