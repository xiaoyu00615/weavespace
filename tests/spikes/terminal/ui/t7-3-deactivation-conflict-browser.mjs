// T7-3 real Chrome + real Windows Host deactivation/conflict matrix.
// The fixture drives the production Shell registry/preferences, real Host
// guard fetch, production BottomPanelContent allowlist -> terminal contribution
// -> TerminalFrame -> real terminal page chain. Approval uses a deterministic
// injected port (can pause to hold a real pendingApproval state; never claims to
// be the native dialog). Closing uses a controlled delay around the real PTY
// owner release proof (real Host state machine still emits closing/closed).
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
import { createWindowsPtyAdapter } from '../../../../plugins/terminal/host/windows-pty.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const evidence = process.env.SPIKE_EVIDENCE;
const chromePath = process.env.SPIKE_CHROME;
if (!evidence || !chromePath) throw Error('SPIKE_EVIDENCE and SPIKE_CHROME are required');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T7-3 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T7-3 deactivation detail and conflict matrix: idle disable/re-enable, running/pending/closing guard, second Shell page, reload consistency',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: []
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T7-3 UI PASS', name);
};
const BLOCKED_CODE = 'ERR_TERMINAL_DEACTIVATE_BLOCKED';
const BLOCKED_REASON = '终端仍有会话或等待审批，请先在终端面板结束全部会话';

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

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t73-browser-'));
const projectRootA = join(base, 'project-a');
const projectRootB = join(base, 'project-b');
const storeDir = join(base, 'store');
await mkdir(projectRootA);
await mkdir(projectRootB);
await mkdir(storeDir);
const servers = [];
let host = null;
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
let approvalMode = 'allow';
let releaseHold = false;
let releaseRelease = null;

function runConfirmation(_script, _text, signal) {
  approvalCalls++;
  if (approvalMode !== 'hold') return Promise.resolve(true);
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    signal?.addEventListener('abort', () => resolve(false), { once: true });
  });
}
function makeAdapter(config) {
  const real = createWindowsPtyAdapter(config);
  return Object.freeze({
    ...real,
    acquire(handle, context) {
      return Promise.resolve(real.acquire(handle, context)).then((result) => {
        if (!releaseHold || !result || result.status !== 'owned' || !result.owner) return result;
        return {
          status: 'owned',
          owner: {
            release: async () => {
              await new Promise((resolve) => { releaseRelease = resolve; });
              return result.owner.release();
            }
          }
        };
      });
    }
  });
}
async function closeCurrentHost() {
  if (host) {
    try { await host.close(); } catch { /* ignore */ }
    host = null;
  }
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
  const startup = createTerminalHostStartup({
    terminalOrigin, storeDir, runConfirmation, createAdapter: makeAdapter, pumpIntervalMs: 10
  });
  assert.equal(startup.availability, 'ready', 'native launcher and node-pty must be built/installed');
  const hostHandle = await createShellServer({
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
  const isIdle = (a) => a.pendingApprovals === 0 && a.starting === 0 && a.running === 0 && a.closing === 0;
  async function waitGuard(predicate, ms, label) {
    return waitFor(async () => {
      const a = await guardSnapshot();
      return predicate(a) ? a : false;
    }, ms, label);
  }
  function parseResult(text) {
    try { return JSON.parse(text); } catch { return null; }
  }

  hostToken = await tokenOf();
  assert.equal(typeof hostToken, 'string');

  const shellServer = startVite('shell-dev', 'apps/shell', shellPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin, WS_API_TARGET: host.url
  });
  const terminalServer = startVite('terminal-dev', 'apps/terminal', terminalPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_API_TARGET: host.url, WS_TERMINAL_PORT: String(terminalPort)
  });
  servers.push(shellServer, terminalServer);
  const fixtureUrl = shellOrigin + '/test-fixtures/t7-3-deactivation-conflict.html';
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
  async function applyTop(id) {
    const rev = await topEval(`document.querySelector('[data-testid="t73-fixture"]').dataset.revision`);
    await topClick(id);
    await waitTop(`document.querySelector('[data-testid="t73-fixture"]').dataset.revision !== ${JSON.stringify(rev)} && document.querySelector('[data-testid="t73-busy"]').textContent === 'false'`, 20000, 'apply ' + id);
    const text = await topEval(`document.querySelector('[data-testid="t73-guard-result"]')?.textContent ?? ''`);
    const parsed = parseResult(text);
    assert.ok(parsed, 'guard result must be JSON: ' + text);
    return parsed;
  }
  async function topActive() {
    return topEval(`document.querySelector('[data-testid="t73-active"]')?.textContent`);
  }
  async function terminalPref() {
    return topEval(`JSON.parse(localStorage.getItem('ws:preferences:v1:plugin-extensions') || '{}').overrides?.['weavespace.terminal']`);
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
  async function newPanelState() {
    return termEval(`(()=>{
      const panel=document.querySelector('[data-testid="terminal-new-panel"]');
      if(!panel)return null;
      const sel=document.querySelector('[data-testid="terminal-project-select"]');
      const prof=document.querySelector('[data-testid="terminal-profile-select"]');
      return {
        projectId: sel?.value ?? null,
        profile: prof?.value ?? null,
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
        error: document.querySelector('[data-testid="terminal-settings-error"]')?.textContent?.trim() ?? null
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
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 15000, 'new button enabled');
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
  async function waitNewTermContext(previousId) {
    return waitFor(() => {
      const latest = [...contexts].reverse().find(c =>
        c.origin === terminalOrigin && c.auxData?.isDefault && c.id !== previousId);
      return latest ? latest.id : null;
    }, 30000, 'new terminal execution context');
  }
  async function bindTerminal() {
    const old = terminalContextId;
    terminalContextId = await waitNewTermContext(old);
    await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]')`, 20000, 'terminal ready controls');
  }
  async function reloadTop() {
    const oldContext = terminalContextId;
    await tab.send('Page.reload', { ignoreCache: true });
    await waitTop(`document.querySelector('[data-testid="t73-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready after reload');
    await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 15000, 'terminal iframe after reload');
    terminalContextId = await waitNewTermContext(oldContext);
    await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after reload');
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]')`, 20000, 'terminal ready after reload');
  }
  async function closeActiveSessionAndWait() {
    await clickTestId('terminal-toolbar-close');
    const info = await activeTabInfo();
    await waitFor(async () => {
      const t = await activeTabInfo();
      return t && t.id === info.id && t.text.includes('会话已结束') ? t : false;
    }, 20000, 'active session closed');
    await waitGuard(isIdle, 15000, 'guard idle after close');
    return info.id;
  }
  async function createSessionAndWait(marker) {
    await openNewPanel();
    await clickTestId('terminal-create-submit');
    const created = await waitFor(async () => {
      const t = await activeTabInfo();
      return t && t.text.includes('运行中') ? t : false;
    }, 45000, 'session running');
    if (marker) {
      await focusActiveTerminal();
      const prefix = marker.slice(0, -2);
      const suffix = marker.slice(-2);
      await typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output ('${prefix}' + '${suffix}')`);
      await waitRows(created.id, marker, 20000, 'marker ' + marker);
    }
    return created.id;
  }

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Page.navigate', { url: fixtureUrl });
  await waitTop(`document.querySelector('[data-testid="t73-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready');
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'false'`, 5000, 'terminal default off');
  assert.equal(await topEval(`document.querySelector('[data-testid="terminal-iframe"]') === null`), true);
  assert.equal((await hostSessions()).length, 0);

  // D01 idle disable succeeds on the second guard check and re-enable starts empty.
  let outcome = await applyTop('t73-enable');
  assert.deepEqual(outcome, { ok: true });
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'true'`, 10000, 'terminal enabled');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 15000, 'terminal iframe mounted');
  await bindTerminal();
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'initial empty state');
  assert.deepEqual(await guardSnapshot(), { state: 'known', pendingApprovals: 0, starting: 0, running: 0, closing: 0 });
  assert.equal((await hostSessions()).length, 0);
  assert.equal(await terminalPref(), true);

  outcome = await applyTop('t73-disable');
  assert.deepEqual(outcome, { ok: true }, 'idle disable must pass both guard checks');
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'false'`, 10000, 'terminal disabled');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') === null`, 5000, 'iframe unmounted after disable');
  assert.equal(await terminalPref(), false);
  assert.ok(isIdle(await guardSnapshot()));
  assert.equal((await hostSessions()).length, 0);

  outcome = await applyTop('t73-enable');
  assert.deepEqual(outcome, { ok: true });
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 15000, 'terminal iframe remounted');
  await bindTerminal();
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'empty state after re-enable');
  assert.ok(isIdle(await guardSnapshot()));
  assert.equal((await hostSessions()).length, 0, 're-enable must not auto-create a session');
  pass('D01-idle-disable-reenable', {
    guardChecks: 'first idle then second idle', preferenceCycles: [true, false, true],
    emptyAfterReenable: true, autoSessions: 0
  });

  // D05 prepare saved settings, project hint and verify reload consistency before any session.
  await openSettings();
  const settingsInitial = await settingsState();
  assert.deepEqual({ profile: settingsInitial.profile, follow: settingsInitial.follow, font: settingsInitial.font, blink: settingsInitial.blink },
    { profile: '', follow: true, font: '13', blink: false }, 'default settings before save');
  await setSelectValue('terminal-settings-default-profile', 'windows-powershell-5.1');
  await setCheckbox('terminal-settings-follow-project', true);
  await setInputValue('terminal-settings-font-size', '16');
  await setCheckbox('terminal-settings-cursor-blink', true);
  await clickTestId('terminal-settings-save');
  await waitTerm(`!document.querySelector('[data-testid="terminal-settings-panel"]')`, 10000, 'settings saved and closed');
  const savedSettings = await hostCall('/api/extensions/terminal/settings', {});
  assert.deepEqual(savedSettings.body.settings, {
    defaultProfileId: 'windows-powershell-5.1', followActiveProject: true, fontSize: 16, cursorBlink: true
  });

  await openNewPanel();
  let panel = await newPanelState();
  assert.deepEqual(panel, { projectId: 'project-b', profile: 'windows-powershell-5.1', hint: '默认跟随当前项目，可更改' },
    'new panel must follow shell project hint and saved default profile');
  await cancelNewPanel();

  await reloadTop();
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'empty after settings reload');
  await openSettings();
  const afterReloadSettings = await settingsState();
  assert.deepEqual({ profile: afterReloadSettings.profile, follow: afterReloadSettings.follow, font: afterReloadSettings.font, blink: afterReloadSettings.blink },
    { profile: 'windows-powershell-5.1', follow: true, font: '16', blink: true }, 'settings must survive Shell reload');
  await closeSettings();
  await openNewPanel();
  panel = await newPanelState();
  assert.deepEqual(panel, { projectId: 'project-b', profile: 'windows-powershell-5.1', hint: '默认跟随当前项目，可更改' },
    'reload must keep project hint and default profile consistency');
  await cancelNewPanel();

  const reloadSessionId = await createSessionAndWait('WS-T73-REL-OK');
  const preReloadContext = terminalContextId;
  await tab.send('Page.reload', { ignoreCache: true });
  await waitTop(`document.querySelector('[data-testid="t73-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready after running reload');
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'true'`, 10000, 'preference true after reload');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 15000, 'iframe after running reload');
  const iframeSrc = await topEval(`document.querySelector('[data-testid="terminal-iframe"]').getAttribute('src')`);
  assert.equal(iframeSrc, terminalOrigin + '/#project=project-b');
  assert.equal(iframeSrc.includes('?'), false);
  assert.equal(iframeSrc.includes(hostToken), false);
  terminalContextId = await waitNewTermContext(preReloadContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after running reload');
  const reloadedTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id === reloadSessionId && t.text.includes('运行中') ? t : false;
  }, 25000, 'same running session reattached after reload');
  const rowsAfterReload = await waitRows(reloadSessionId, 'WS-T73-REL-OK', 20000, 'marker after reload');
  assert.equal(rowsAfterReload.split('WS-T73-REL-OK').length - 1, 1, 'reload must not duplicate/replay terminal output');
  const xtermAfterReload = await xtermState();
  assert.equal(xtermAfterReload.font, '16');
  assert.equal(xtermAfterReload.blink, 'true');
  assert.ok(xtermAfterReload.inlineSizes.includes('16px'), 'xterm font size persisted after reload: ' + JSON.stringify(xtermAfterReload));
  await openSettings();
  const reloadSettings2 = await settingsState();
  assert.deepEqual({ profile: reloadSettings2.profile, follow: reloadSettings2.follow, font: reloadSettings2.font, blink: reloadSettings2.blink },
    { profile: 'windows-powershell-5.1', follow: true, font: '16', blink: true });
  await closeSettings();
  await openNewPanel();
  panel = await newPanelState();
  assert.deepEqual(panel, { projectId: 'project-b', profile: 'windows-powershell-5.1', hint: '默认跟随当前项目，可更改' });
  await cancelNewPanel();
  const afterReloadGuard = await guardSnapshot();
  assert.equal(afterReloadGuard.running, 1);
  assert.equal((await hostSessions()).filter(s => s.phase === 'running').length, 1);
  pass('D05-reload-consistency', {
    sessionId: reloadSessionId, iframeSrc, settings: reloadSettings2, xterm: xtermAfterReload,
    markerOnce: true, reattached: reloadedTab.id === reloadSessionId
  });

  // D02 second Shell page shares the same Host guard counts and is also blocked.
  const opened = await newTab(fixtureUrl);
  const tabB = opened.tab;
  try {
    await waitFor(async () => {
      try {
        return await evalOn(tabB, `document.querySelector('[data-testid="t73-fixture"]')?.dataset.ready === 'true' && document.querySelector('[data-testid="t73-active"]')?.textContent === 'true' && document.querySelector('[data-testid="terminal-iframe"]') !== null`);
      } catch { return false; }
    }, 30000, 'second Shell page ready');
    const revB = await evalOn(tabB, `document.querySelector('[data-testid="t73-fixture"]').dataset.revision`);
    await evalOn(tabB, `document.getElementById('t73-disable').click(), true`);
    await waitFor(async () => evalOn(tabB, `document.querySelector('[data-testid="t73-fixture"]').dataset.revision !== ${JSON.stringify(revB)} && document.querySelector('[data-testid="t73-busy"]').textContent === 'false'`), 20000, 'second page disable finished');
    const resultB = parseResult(await evalOn(tabB, `document.querySelector('[data-testid="t73-guard-result"]')?.textContent ?? ''`));
    assert.equal(resultB.ok, false);
    assert.equal(resultB.errorCode, BLOCKED_CODE);
    assert.equal(resultB.reason, BLOCKED_REASON);
    assert.equal(await evalOn(tabB, `document.querySelector('[data-testid="t73-active"]').textContent`), 'true');
    assert.equal(await evalOn(tabB, `JSON.parse(localStorage.getItem('ws:preferences:v1:plugin-extensions') || '{}').overrides?.['weavespace.terminal']`), true);
    assert.equal(await topActive(), 'true');
    assert.equal((await guardSnapshot()).running, 1);
    assert.ok((await hostSessions()).some(s => s.sessionId === reloadSessionId));
    pass('D02-second-shell-page-blocked', {
      secondPageResult: resultB, sharedRunning: 1, mainStillActive: true, secondPreferenceKept: true
    });
  } finally {
    try { await tabB.close(); } catch { /* ignore */ }
    await fetch('http://127.0.0.1:' + cdpPort + '/json/close/' + opened.targetId).catch(() => {});
  }

  // D03 pending approval blocks deactivation; cancelling the pending session never starts it and then allows idle disable.
  const closedRunningId = await closeActiveSessionAndWait();
  assert.equal(closedRunningId, reloadSessionId);
  approvalMode = 'hold';
  await openNewPanel();
  await clickTestId('terminal-create-submit');
  const pendingTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.text.includes('等待本机确认') ? t : false;
  }, 30000, 'pending approval tab');
  await waitGuard(a => a.pendingApprovals === 1, 10000, 'pendingApprovals 1');
  const pendingHost = (await hostSessions()).find(s => s.sessionId === pendingTab.id);
  assert.ok(pendingHost && pendingHost.phase === 'pendingApproval', JSON.stringify(pendingHost));

  outcome = await applyTop('t73-disable');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.errorCode, BLOCKED_CODE);
  assert.equal(outcome.reason, BLOCKED_REASON);
  const pendingBlocked = outcome;
  assert.equal(await topActive(), 'true');
  assert.equal(await terminalPref(), true);
  assert.equal((await guardSnapshot()).pendingApprovals, 1);

  await closeActiveSessionAndWait();
  await waitTerm(`document.querySelector('[data-testid="terminal-approval-closed"]')?.textContent?.includes('本机审批未通过、已取消或超时，会话未启动。')`, 10000, 'approval closed notice');
  const pendingClosed = (await hostSessions()).find(s => s.sessionId === pendingTab.id);
  assert.ok(pendingClosed && pendingClosed.phase === 'closed', 'pending cancel must close without starting: ' + JSON.stringify(pendingClosed));
  assert.ok(isIdle(await guardSnapshot()));

  approvalMode = 'allow';
  outcome = await applyTop('t73-disable');
  assert.deepEqual(outcome, { ok: true }, 'idle after pending cancellation may disable');
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'false'`, 10000, 'disabled after pending cancel');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') === null`, 5000, 'iframe unmounted after pending scenario');
  assert.equal(await terminalPref(), false);
  const guardAfterCancel = await guardSnapshot();
  pass('D03-pending-approval-blocks-then-cancel', {
    pendingSessionId: pendingTab.id, blocked: pendingBlocked,
    cancelledTo: pendingClosed.phase, approvalClosedNotice: true, guardAfterCancel,
    idleDisableOk: true
  });

  // D04 closing state still blocks deactivation until the real release proof settles.
  outcome = await applyTop('t73-enable');
  assert.deepEqual(outcome, { ok: true });
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'true'`, 10000, 're-enabled for closing scenario');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 15000, 'iframe for closing scenario');
  await bindTerminal();
  releaseHold = true;
  releaseRelease = null;
  await openNewPanel();
  await clickTestId('terminal-create-submit');
  const closingTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.text.includes('运行中') ? t : false;
  }, 45000, 'running session before closing');
  await waitGuard(a => a.running === 1, 15000, 'running 1 before close');

  await clickTestId('terminal-toolbar-close');
  await waitFor(async () => {
    const a = await guardSnapshot();
    return a.closing === 1 && typeof releaseRelease === 'function';
  }, 15000, 'closing held with release gate');

  outcome = await applyTop('t73-disable');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.errorCode, BLOCKED_CODE);
  assert.equal(outcome.reason, BLOCKED_REASON);
  const closingBlocked = outcome;
  assert.equal(await topActive(), 'true');
  assert.equal(await terminalPref(), true);
  assert.equal((await guardSnapshot()).closing, 1);

  releaseRelease();
  releaseRelease = null;
  releaseHold = false;
  await waitGuard(isIdle, 15000, 'guard idle after release');
  await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id === closingTab.id && t.text.includes('会话已结束') ? t : false;
  }, 20000, 'closing session closed after release');
  const closedHost = (await hostSessions()).find(s => s.sessionId === closingTab.id);
  assert.ok(closedHost && closedHost.phase === 'closed', JSON.stringify(closedHost));

  const termAudit = await termEval(`(()=>{const u=new URL(location.href);const html=document.documentElement.outerHTML;const xterm=document.querySelector('[data-testid="terminal-xterm"]')?.outerHTML ?? '';return {storage:[localStorage.length,sessionStorage.length],search:u.search,hash:u.hash,html,chromeHtml:xterm ? html.replace(xterm,'') : html};})()`);
  assert.deepEqual(termAudit.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(termAudit.search, '');
  assert.equal(termAudit.html.includes(hostToken), false);
  assert.equal(termAudit.chromeHtml.includes(projectRootA) || termAudit.chromeHtml.includes(projectRootB), false,
    'terminal UI chrome must not render project roots (actual shell prompt/output inside xterm is user terminal content)');

  outcome = await applyTop('t73-disable');
  assert.deepEqual(outcome, { ok: true }, 'idle after released close may disable');
  await waitTop(`document.querySelector('[data-testid="t73-active"]')?.textContent === 'false'`, 10000, 'disabled after closing scenario');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') === null`, 5000, 'iframe unmounted after closing scenario');
  assert.equal(await terminalPref(), false);
  assert.ok(isIdle(await guardSnapshot()));
  pass('D04-closing-blocks-then-release', {
    sessionId: closingTab.id, closedPhase: closedHost.phase, blockedWhileClosing: closingBlocked,
    releasedToIdle: true, idleDisableOk: true, terminalStorage: termAudit.storage
  });

  // Final audit: no token/root/marker leaks, only existing loopback origins, no uncaught exceptions.
  const topAudit = await topEval(`(()=>{const u=new URL(location.href);return {storage:Object.values(localStorage),session:sessionStorage.length,html:document.documentElement.outerHTML,url:u.href,iframes:document.querySelectorAll('iframe').length};})()`);
  assert.equal(topAudit.session, 0);
  assert.equal(topAudit.iframes, 0, 'disabled terminal iframe must be unmounted');
  assert.equal(topAudit.storage.some(v => String(v).includes(hostToken)), false);
  assert.equal(topAudit.storage.some(v => String(v).includes(projectRootA) || String(v).includes(projectRootB)), false);
  assert.equal(topAudit.html.includes(hostToken), false);
  assert.equal(topAudit.html.includes(projectRootA) || topAudit.html.includes(projectRootB), false);
  const badConsole = [...consoleEntries.map(e => e.text), ...exceptions, ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRootA) || text.includes(projectRootB) ||
    /WS-T73-/.test(text));
  assert.deepEqual(badConsole, [], 'browser console/logs carried secrets, paths or terminal markers');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  pass('D06-no-token-leak-or-hidden-io', {
    terminalStorage: termAudit.storage, shellStorageKeys: await topEval(`Object.keys(localStorage)`),
    contextCreations: terminalContextCreations, requests: summary.requests.length,
    origins: [...new Set(summary.requests.map(url => { try { return new URL(url).origin; } catch { return url; } }))],
    consoleEntries: consoleEntries.length, logEntries: logEntries.length, exceptions: exceptions.length
  });

  summary.limitations.push('T7-3 approval uses a deterministic injected port that can hold/cancel pendingApproval state; the real native dialog remains covered by T5 gate 4 evidence and T6-2/T7 native process tests.');
  summary.limitations.push('T7-3 closing window is deterministically held by a controlled delay around the real Windows PTY owner release proof; Host session state still comes from the real supervisor/gate transitions and real node-pty cleanup after release.');
  summary.limitations.push('T7-3 uses a test-allowed memory project store with two temporary project roots; durable project registry revocation and real durable Host settings persistence are covered by existing T6/T7-2 native tests.');
  summary.limitations.push('T7-3 terminal UI audit excludes the xterm screen subtree: a real shell prompt/output may legitimately render the session cwd, while UI chrome/attributes/storage must not carry roots or tokens.');
  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T7-3 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T7-3 UI BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  summary.approvalCalls = approvalCalls;
  summary.consoleTail = consoleEntries.slice(-10);
  summary.exceptionTail = exceptions.slice(-5);
  summary.logTail = logEntries.slice(-10);
  summary.networkFailures = failures.slice(-10);
  try { if (releaseRelease) releaseRelease(); } catch { /* ignore */ }
  try { if (chrome && chrome.exitCode === null) chrome.kill(); } catch { /* ignore */ }
  for (const server of servers) {
    try { if (server?.proc && server.proc.exitCode === null) server.proc.kill(); } catch { /* ignore */ }
  }
  summary.servers = servers.map(s => ({
    label: s.label, exitCode: s.proc?.exitCode,
    stderrTail: s.log.err.slice(-1500), stdoutTail: s.log.out.slice(-800)
  }));
  await closeCurrentHost();
  try { await sleep(200); } catch { /* ignore */ }
  try { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) {
    summary.cleanupError = String(error?.message ?? error);
  }
  await writeFile(join(evidence, 't7-3-deactivation-conflict-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't7-3-deactivation-conflict-browser-stdout.txt'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}

async function evalOn(target, expression) {
  const r = await target.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
