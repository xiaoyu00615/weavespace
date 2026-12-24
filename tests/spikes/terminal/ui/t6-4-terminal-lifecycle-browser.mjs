// T6-4 real Chrome + real Windows Host lifecycle/recovery test:
// Shell registry deactivation guard, iframe unmount/remount, full page reload,
// project revocation, compact 88px layout/accessibility, Host shutdown fail-closed.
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
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T6-4 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T6-4 real terminal lifecycle: guard block/allow/fail-closed, unmount/remount/reload reattach+gap, project revoke, 88px a11y, host shutdown unavailable',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: [],
  servers: {},
  host: null
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T6-4 UI PASS', name);
};
const count = (text, needle) => text.split(needle).length - 1;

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

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t64-browser-'));
const projectRoot = join(base, 'project');
await mkdir(projectRoot);
const servers = [];
let host = null;
let hostHandle = null;
let hostClosed = false;
let runtime = null;
let chrome = null;
let tab = null;
let cdpPort = null;
let terminalOrigin = '';
let shellOrigin = '';
let hostToken = '';
let terminalContextId = null;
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
async function guardSnapshot() {
  const r = await hostCall('/api/terminal/guard', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'known');
  return r.body.activity;
}
async function hostSessions() {
  const r = await hostCall('/api/extensions/terminal/sessions', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.sessions;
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
  assert.notEqual(shellPort, terminalPort);

  const inspected = inspectProjectRoot(projectRoot);
  assert.equal(inspected.status, 'READY');
  const record = {
    projectId: 'project-a', name: '项目甲', rootDir: projectRoot,
    canonicalRoot: inspected.canonicalRoot, rootToken: inspected.rootToken,
    grantedAt: new Date().toISOString(), grantSource: 'os-dialog'
  };
  const store = {
    durability: 'memory', load: () => [record],
    async commitAdd() { throw Error('unexpected'); },
    async commitRename() { throw Error('unexpected'); },
    async commitRevoke() { return undefined; }
  };
  const startup = createTerminalHostStartup({
    terminalOrigin, runConfirmation, pumpIntervalMs: 10
  });
  assert.equal(startup.availability, 'ready', 'native launcher and node-pty must be built/installed');
  hostHandle = await createShellServer({
    port: 0,
    managed: {
      create: (deps) => {
        runtime = createProjectRuntime({
          ...deps, store, grantSource: 'os-dialog', allowEphemeralRevocation: true
        });
        return runtime;
      }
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
  const fixtureUrl = shellOrigin + '/test-fixtures/t6-4-lifecycle.html';
  const originUrl = shellPort;
  await pollFetch(fixtureUrl, 30000, 'shell dev', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal dev', terminalServer);

  const profile = join(evidence, 'chrome-profile-t64-' + process.pid);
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
  tab.on('Runtime.executionContextCreated', p => contexts.push(p.context));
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
  async function waitTerm(expression, ms, label) {
    return waitFor(async () => {
      try { return await termEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'terminal ' + label);
  }
  async function waitTop(expression, ms, label) {
    return waitFor(async () => {
      try { return await topEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'shell ' + label);
  }
  async function topClick(id) {
    const ok = await topEval(`(()=>{const el=document.getElementById(${JSON.stringify(id)});if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing shell button ' + id);
  }
  async function clickTestId(id) {
    const ok = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(id)}]');if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing terminal element ' + id);
  }
  async function waitNewTermContext(previousId) {
    return waitFor(() => {
      const latest = [...contexts].reverse().find(c =>
        c.origin === terminalOrigin && c.auxData?.isDefault && c.id !== previousId);
      return latest ? latest.id : null;
    }, 30000, 'new terminal execution context');
  }
  async function bindTerminalContext() {
    terminalContextId = await waitNewTermContext(null);
    await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  }
  async function activeTabInfo() {
    return termEval(`(()=>{const t=document.querySelector('[data-testid="terminal-session-tab"][aria-selected="true"]');return t?{id:t.dataset.sessionId,text:t.textContent}:null;})()`);
  }
  async function tabInfo(id) {
    return termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(id)});return t?{id:t.dataset.sessionId,text:t.textContent,selected:t.getAttribute('aria-selected')}:null;})()`);
  }
  async function waitTab(id, needle, ms, label) {
    return waitFor(async () => {
      const info = await tabInfo(id);
      return info && info.text.includes(needle) ? info : false;
    }, ms, label || `tab ${id} contains ${needle}`);
  }
  async function paneRowsText(id) {
    return termEval(`(()=>{const p=Array.from(document.querySelectorAll('.ws-terminal__pane')).find(x=>x.dataset.sessionId===${JSON.stringify(id)});return p?(p.querySelector('.xterm-rows')?.textContent ?? ''):'';})()`);
  }
  async function waitRows(id, marker, ms, label) {
    try {
      return await waitFor(async () => {
        const text = await paneRowsText(id);
        return text.includes(marker) ? text : false;
      }, ms, label || `rows contain ${marker}`);
    } catch (error) {
      const text = await paneRowsText(id).catch(() => '');
      throw Error(error.message + ' | tail=' + JSON.stringify(text.slice(-400)));
    }
  }
  async function focusActiveTerminal() {
    await termEval(`(()=>{const pane=document.querySelector('.ws-terminal__pane[data-active="true"]');const ta=pane?.querySelector('.xterm-helper-textarea');if(!ta)return false;ta.focus();return document.activeElement===ta;})()`);
    const focused = await termEval(`document.activeElement?.classList?.contains('xterm-helper-textarea') === true`);
    assert.equal(focused, true, 'xterm textarea did not receive focus');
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
  async function openNewPanel() {
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 10000, 'new button enabled');
    await clickTestId('terminal-new');
    await waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel visible');
  }
  async function chooseProfile(profileId) {
    const value = await termEval(`(()=>{const s=document.querySelector('[data-testid="terminal-profile-select"]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,${JSON.stringify(profileId)});s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    assert.equal(value, profileId);
  }
  async function submitCreate() {
    const disabled = await termEval(`document.querySelector('[data-testid="terminal-create-submit"]').disabled`);
    assert.equal(disabled, false, 'create submit must be enabled');
    await clickTestId('terminal-create-submit');
  }

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Page.navigate', { url: fixtureUrl });
  await waitTop(`document.querySelector('[data-testid="t64-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready');
  await waitTop(`document.querySelector('[data-testid="t64-active"]')?.textContent === 'false'`, 5000, 'terminal default off');
  assert.equal(await topEval(`document.querySelector('[data-testid="terminal-iframe"]') === null`), true, 'default-off must not mount terminal iframe');
  assert.equal((await hostSessions()).length, 0);

  // L01 enable mounts the real TerminalFrame/terminal page with empty state and no auto session.
  await topClick('t64-enable');
  await waitTop(`document.querySelector('[data-testid="t64-active"]')?.textContent === 'true'`, 10000, 'terminal enabled');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe mounted');
  await bindTerminalContext();
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');
  assert.equal((await hostSessions()).length, 0, 'enabling terminal must not auto-create a session');
  const enabledDom = await topEval(`({html:document.documentElement.outerHTML,storage:Object.values(localStorage)})`);
  assert.equal(enabledDom.html.includes(hostToken), false);
  assert.equal(enabledDom.html.includes(projectRoot), false);
  assert.equal(enabledDom.storage.some(v => String(v).includes(hostToken)), false);
  pass('L01-enable-mounts-empty', { defaultOff: true, iframe: true, noAutoSession: true });

  // Create a real PowerShell 5.1 session (deterministic injected approval allow).
  approvalCalls = 0;
  await openNewPanel();
  await chooseProfile('windows-powershell-5.1');
  await submitCreate();
  const psTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.text.includes('Windows PowerShell 5.1') && t.text.includes('运行中') ? t : false;
  }, 30000, 'PS5.1 running');
  assert.ok(approvalCalls >= 1);
  await focusActiveTerminal();
  await typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output 'WS-T6-4-PS-READY'`);
  await waitRows(psTab.id, 'WS-T6-4-PS-READY', 20000, 'PS ready marker');
  const runGuard = await guardSnapshot();
  assert.equal(runGuard.running, 1, 'Host guard should report one running session');

  // L02 running guard blocks Shell deactivation without touching preference/state.
  await topClick('t64-disable');
  let blocked;
  try {
    blocked = await waitFor(async () => {
      const text = await topEval(`document.querySelector('[data-testid="t64-guard-result"]')?.textContent ?? ''`);
      return text.includes('ERR_TERMINAL_DEACTIVATE_BLOCKED') ? text : false;
    }, 10000, 'guard blocked result');
  } catch (error) {
    const dbg = await topEval(`({result:document.querySelector('[data-testid="t64-guard-result"]')?.textContent, active:document.querySelector('[data-testid="t64-active"]')?.textContent, busy:document.querySelector('[data-testid="t64-busy"]')?.textContent, body:document.body.innerText.slice(-400)})`).catch(e => ({ evalError: String(e) }));
    throw Error(error.message + ' debug=' + JSON.stringify(dbg));
  }
  assert.match(blocked, /终端仍有会话或等待审批，请先在终端面板结束全部会话/);
  assert.equal(await topEval(`document.querySelector('[data-testid="t64-active"]')?.textContent`), 'true', 'blocked disable must not deactivate plugin');
  assert.equal(await topEval(`document.querySelector('[data-testid="terminal-iframe"]') !== null`), true, 'blocked disable must keep terminal iframe');
  const prefAfterBlock = await topEval(`JSON.parse(localStorage.getItem('ws:preferences:v1:plugin-extensions') || '{}').overrides?.['weavespace.terminal']`);
  assert.equal(prefAfterBlock, true, 'blocked disable must not overwrite saved preference');
  assert.equal((await guardSnapshot()).running, 1);
  assert.ok(summary.requests.some(url => url.endsWith('/api/terminal/guard')), 'Shell must call real Host guard endpoint');
  pass('L02-guard-blocks-running', { result: blocked, preferenceKept: prefAfterBlock, guardCalls: summary.requests.filter(u => u.endsWith('/api/terminal/guard')).length });

  // L03 produce >64 KiB output, unmount iframe (Dock fold), ensure session survives, remount and reattach with gap notice.
  await focusActiveTerminal();
  await typeLine(`$s='G'*40; 1..2600 | ForEach-Object { $s }; Write-Output ('WS-T6-4-' + 'GAP-END-ONE')`);
  const rowsBefore = await waitRows(psTab.id, 'WS-T6-4-GAP-END-ONE', 45000, 'gap end marker');
  assert.equal(count(rowsBefore, 'WS-T6-4-GAP-END-ONE'), 1, 'marker must appear once before remount');
  const oldContext = terminalContextId;
  const oldSessionId = psTab.id;
  await topClick('t64-toggle-frame');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') === null`, 5000, 'iframe unmounted');
  await sleep(800);
  const afterUnmountGuard = await guardSnapshot();
  assert.equal(afterUnmountGuard.running, 1, 'unmounting terminal UI must not kill Host session');
  assert.equal((await hostSessions())[0]?.phase, 'running');

  await topClick('t64-toggle-frame');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 5000, 'iframe remounted');
  terminalContextId = await waitNewTermContext(oldContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'remounted terminal root');
  await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id === oldSessionId && t.text.includes('运行中') ? t : false;
  }, 20000, 'reattached same session running');
  const rowsAfterRemount = await waitRows(oldSessionId, 'WS-T6-4-GAP-END-ONE', 20000, 'gap end marker after remount');
  assert.equal(count(rowsAfterRemount, 'WS-T6-4-GAP-END-ONE'), 1, 'reattach must not duplicate or replay command output');
  await waitTerm(`document.querySelector('[data-testid="terminal-gap-notice"]')?.textContent?.includes('仅显示最近输出')`, 5000, 'gap notice after remount');
  assert.equal(await termEval(`document.querySelectorAll('[data-testid="terminal-session-tab"]').length`), 1, 'no auto-created extra session');
  assert.equal((await hostSessions()).length, 1);
  assert.equal((await guardSnapshot()).running, 1);
  pass('L03-fold-remount-reattach-gap', {
    unmountedGuard: afterUnmountGuard, gapNotice: true, markerOnce: true, sameSession: oldSessionId
  });

  // L04 full Shell page reload: new terminal page/token reattaches same Host session with no auto create/replay.
  const preReloadContext = terminalContextId;
  await tab.send('Page.reload', { ignoreCache: true });
  await waitTop(`document.querySelector('[data-testid="t64-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready after reload');
  await waitTop(`document.querySelector('[data-testid="t64-active"]')?.textContent === 'true'`, 10000, 'preference survives reload');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'iframe after reload');
  terminalContextId = await waitNewTermContext(preReloadContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after reload');
  await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id === oldSessionId && t.text.includes('运行中') ? t : false;
  }, 25000, 'reloaded page reattached same running session');
  const rowsAfterReload = await waitRows(oldSessionId, 'WS-T6-4-GAP-END-ONE', 20000, 'marker after reload');
  assert.equal(count(rowsAfterReload, 'WS-T6-4-GAP-END-ONE'), 1, 'reload must not replay input/output');
  await waitTerm(`document.querySelector('[data-testid="terminal-gap-notice"]')?.textContent?.includes('仅显示最近输出')`, 5000, 'gap notice after reload');
  assert.equal(await termEval(`document.querySelectorAll('[data-testid="terminal-session-tab"]').length`), 1);
  assert.equal((await hostSessions()).length, 1);
  assert.equal((await guardSnapshot()).running, 1);
  // T10 regression: after reload, new input/output must keep working (Host seq continues beyond 1).
  await focusActiveTerminal();
  await typeLine(`Write-Output ('WS-T10-' + 'REFRESH-OK')`);
  const rowsAfterReloadInput = await waitRows(oldSessionId, 'WS-T10-REFRESH-OK', 15000, 'new output after reload');
  assert.equal(count(rowsAfterReloadInput, 'WS-T10-REFRESH-OK'), 1, 'reloaded session output must appear exactly once');
  const statusAfterReloadInput = await termEval(`document.querySelector('[data-testid="terminal-status"]')?.textContent ?? ''`);
  assert.equal(statusAfterReloadInput.includes('终端当前不可用'), false, 'reloaded session must not show unavailable after input: ' + statusAfterReloadInput);
  assert.equal(statusAfterReloadInput.includes('运行中'), true, 'reloaded session must remain running: ' + statusAfterReloadInput);
  pass('L04-page-reload-reattach', { sameSession: oldSessionId, gapNotice: true, markerOnce: true, noAutoCreate: true, inputAfterReload: true });

  // L05 project revocation closes the running session and shows the fixed revoked-project notice.
  const removed = await runtime.removeProject('project-a', { opId: 'op-t64-revoke-' + Date.now() });
  assert.equal(removed?.outcome, 'revoked', 'project removal must revoke grant: ' + JSON.stringify(removed));
  await waitTab(oldSessionId, '会话已结束', 20000, 'revoked session closed');
  await waitTerm(`document.querySelector('[data-testid="terminal-project-revoked"]')?.textContent?.includes('项目已不可用或授权已撤销，会话已关闭。')`, 15000, 'project revoked notice');
  await waitTab(oldSessionId, '项目已不可用', 10000, 'revoked project label on tab');
  const revokedGuard = await waitFor(async () => {
    const a = await guardSnapshot();
    return a.pendingApprovals === 0 && a.starting === 0 && a.running === 0 && a.closing === 0 ? a : false;
  }, 15000, 'guard idle after revocation');
  const revokedHost = (await hostSessions()).find(s => s.sessionId === oldSessionId);
  assert.ok(revokedHost && revokedHost.phase === 'closed' && revokedHost.projectLabel === '项目已不可用', JSON.stringify(revokedHost));
  const revokedRowsBefore = await paneRowsText(oldSessionId);
  await focusActiveTerminal().catch(() => {});
  await tab.send('Input.insertText', { text: 'Write-Output WS-T6-4-AFTER-REVOKE' }).catch(() => {});
  await pressKey('Enter', 'Enter', 13, 0, '\r').catch(() => {});
  await sleep(500);
  const revokedRowsAfter = await paneRowsText(oldSessionId);
  assert.equal(revokedRowsAfter.includes('WS-T6-4-AFTER-REVOKE'), false, 'closed revoked session accepted input');
  assert.equal(revokedRowsAfter.includes('WS-T6-4-GAP-END-ONE'), revokedRowsBefore.includes('WS-T6-4-GAP-END-ONE'), 'closed session rows changed unexpectedly');
  assert.equal((await hostSessions()).length, 1, 'revocation must not auto-create sessions');
  pass('L05-project-revoked', { guard: revokedGuard, projectLabel: revokedHost.projectLabel, inputIgnored: true });

  // L06 360x88 compact layout and keyboard/focus/ARIA checks.
  await topClick('t64-compact');
  await waitTop(`document.querySelector('[data-testid="t64-frame-host"]')?.dataset.compact === 'true'`, 5000, 'compact host');
  await waitFor(async () => {
    const rect = await termEval(`(()=>{const r=document.querySelector('[data-testid="terminal-root"]').getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)};})()`);
    return rect.w === 360 && rect.h === 88 ? rect : false;
  }, 8000, '360x88 terminal viewport');
  await sleep(400);
  const compact = await termEval(`(()=>{
    const root=document.querySelector('[data-testid="terminal-root"]');
    const css=getComputedStyle(root);
    const doc=document.documentElement;
    const buttons=[...root.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,id:b.dataset.testid||b.getAttribute('aria-label')||b.textContent.trim()};}).filter(b=>b.w>0&&b.h>0);
    const overlaps=[];
    for(let i=0;i<buttons.length;i++)for(let j=i+1;j<buttons.length;j++){
      const a=buttons[i],b=buttons[j];
      const ix=Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x);
      const iy=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
      if(ix>0.5&&iy>0.5)overlaps.push([a.id,b.id]);
    }
    root.scrollTop=root.scrollHeight;
    const vp=document.querySelector('[data-testid="terminal-viewport"]')?.getBoundingClientRect();
    const screen=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-screen')?.getBoundingClientRect();
    const visible=vp&&screen?Math.max(0,Math.min(vp.bottom,screen.bottom,88)-Math.max(vp.top,screen.top,0)):0;
    const rr=root.getBoundingClientRect();
    const rectOf=r=>r?{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top),bottom:Math.round(r.bottom)}:null;
    return {
      w:innerWidth,h:innerHeight,clientH:root.clientHeight,scrollH:root.scrollHeight,scrollTop:root.scrollTop,
      rootRect:rectOf(rr), vpRect:rectOf(vp), screenRect:rectOf(screen),
      children:[...root.children].map(c=>({cls:String(c.className),rect:rectOf(c.getBoundingClientRect()),sh:c.scrollHeight,ch:c.clientHeight})),
      xtermScroll:document.querySelector('[data-testid="terminal-xterm"]')?.scrollHeight,
      termViewportScroll:document.querySelector('.xterm-viewport')?.scrollHeight,
      xtermRect:rectOf(document.querySelector('.ws-terminal__pane[data-active="true"] .xterm')?.getBoundingClientRect()),
      paneRect:rectOf(document.querySelector('.ws-terminal__pane[data-active="true"]')?.getBoundingClientRect()),
      overflowY:css.overflowY, horizontalOverflow:doc.scrollWidth>innerWidth+1,
      buttons, overlaps, viewportVisiblePx:Math.round(visible),
      tabsRole:document.querySelector('[role="tablist"]')!==null,
      tabControls:document.querySelector('[role="tab"]')?.getAttribute('aria-controls'),
      paneRole:document.querySelector('.ws-terminal__pane')?.getAttribute('role'),
      paneLabelledBy:document.querySelector('.ws-terminal__pane')?.getAttribute('aria-labelledby'),
      paneId:document.querySelector('.ws-terminal__pane')?.id,
      tabId:document.querySelector('[role="tab"]')?.id
    };
  })()`);
  assert.equal(compact.w, 360);
  assert.equal(compact.h, 88);
  assert.ok(compact.scrollH > compact.clientH, '88px terminal must be vertically scrollable: ' + JSON.stringify(compact));
  assert.equal(compact.overflowY, 'auto');
  assert.equal(compact.horizontalOverflow, false, 'compact terminal has horizontal page overflow');
  assert.ok(compact.buttons.length >= 3, 'compact terminal buttons missing');
  assert.deepEqual(compact.overlaps, [], 'compact buttons overlap');
  assert.ok(compact.buttons.every(b => b.x >= -0.5 && b.x + b.w <= compact.w + 0.5), 'button overflows compact width: ' + JSON.stringify(compact.buttons));
  assert.ok(compact.viewportVisiblePx > 10, 'xterm viewport not reachable by vertical scroll at 88px: ' + JSON.stringify(compact));
  assert.equal(compact.tabsRole, true);
  assert.equal(compact.paneRole, 'tabpanel');
  assert.equal(compact.tabControls, compact.paneId);
  assert.equal(compact.paneLabelledBy, compact.tabId);

  // Keyboard Tab focus + visible focus ring on a real button.
  await termEval(`(()=>{const b=document.querySelector('[data-testid="terminal-new"]');b.focus();return document.activeElement===b;})()`);
  await waitTerm(`document.activeElement?.dataset?.testid === 'terminal-new'`, 3000, 'new button focused');
  const focusRing = await termEval(`(()=>{const b=document.activeElement;const s=getComputedStyle(b);const r=b.getBoundingClientRect();return {outlineStyle:s.outlineStyle,outlineWidth:s.outlineWidth,focusVisible:b.matches(':focus-visible'),w:r.width,h:r.height};})()`);
  assert.ok(focusRing.w > 10 && focusRing.h > 10, 'focused button has no box');
  assert.ok((focusRing.focusVisible && focusRing.outlineStyle !== 'none' && focusRing.outlineWidth !== '0px'),
    'focused button has no visible focus ring: ' + JSON.stringify(focusRing));
  // Move focus via keyboard Tab and ensure another control becomes active.
  const beforeTab = await termEval(`document.activeElement?.dataset?.testid ?? ''`);
  const tabBase = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
  await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...tabBase });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...tabBase });
  await sleep(250);
  const afterTab = await termEval(`({id:document.activeElement?.dataset?.testid ?? null, tag:document.activeElement?.tagName ?? null})`);
  assert.notEqual(`${afterTab.id}`, beforeTab, 'Tab did not move focus to another terminal control: ' + JSON.stringify({ beforeTab, afterTab }));
  assert.ok(['BUTTON', 'SELECT', 'TEXTAREA'].includes(afterTab.tag), 'Tab focus landed on unexpected element: ' + JSON.stringify(afterTab));
  pass('L06-compact-a11y', {
    size: [compact.w, compact.h], scrollable: true, noHorizontalOverflow: true,
    overlaps: 0, viewportVisiblePx: compact.viewportVisiblePx, focusRing, tabMovedTo: afterTab
  });
  await topClick('t64-compact');
  await waitTop(`document.querySelector('[data-testid="t64-frame-host"]')?.dataset.compact === 'false'`, 5000, 'restored viewport');
  await sleep(300);

  // T10 regression: removing an ended tab must stay removed after reload and Dock remount.
  const closedTabId = oldSessionId;
  const removedEndedTab = await termEval(`(()=>{const tab=document.querySelector('[data-testid="terminal-session-tab"][data-session-id="${closedTabId}"]');const btn=tab?.closest('.ws-terminal__tab-wrap')?.querySelector('[data-testid="terminal-session-close"]');if(!btn)return false;btn.click();return true;})()`);
  assert.equal(removedEndedTab, true, 'ended session remove control missing');
  await waitTerm(`!document.querySelector('[data-testid="terminal-session-tab"]') && document.querySelector('[data-testid="terminal-empty"]') !== null`, 5000, 'ended tab removed locally');
  const hostAfterRemove = await hostSessions();
  assert.equal(hostAfterRemove.length, 1, 'Host retains closed session history');
  assert.equal(hostAfterRemove[0].phase, 'closed');
  const preT10ReloadContext = terminalContextId;
  await tab.send('Page.reload', { ignoreCache: true });
  await waitTop(`document.querySelector('[data-testid="t64-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready after T10 reload');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe after T10 reload');
  terminalContextId = await waitNewTermContext(preT10ReloadContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after T10 reload');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]') && !document.querySelector('[data-testid="terminal-session-tab"]')`, 10000, 'closed session not restored after reload');
  const preT10ToggleContext = terminalContextId;
  await topClick('t64-toggle-frame');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') === null`, 5000, 'iframe unmounted for T10');
  await topClick('t64-toggle-frame');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 5000, 'iframe remounted for T10');
  terminalContextId = await waitNewTermContext(preT10ToggleContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root after T10 remount');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]') && !document.querySelector('[data-testid="terminal-session-tab"]')`, 10000, 'closed session not restored after remount');
  assert.equal((await hostSessions()).length, 1, 'removal/reload must not mutate Host session history');
  assert.equal((await hostSessions())[0].phase, 'closed');
  pass('L04b-ended-session-stays-removed', { sessionId: closedTabId, afterReload: true, afterRemount: true, hostHistoryRetained: true });

  // L07 Host shutdown: Shell guard fails closed (preference kept); terminal page shows fixed unavailable state.
  await host.close();
  hostClosed = true;
  await sleep(150);
  await topClick('t64-disable');
  const guardDown = await waitFor(async () => {
    const text = await topEval(`document.querySelector('[data-testid="t64-guard-result"]')?.textContent ?? ''`);
    return text.includes('ERR_TERMINAL_GUARD_UNAVAILABLE') ? text : false;
  }, 10000, 'guard unavailable result');
  assert.match(guardDown, /无法确认终端会话状态，已拒绝停用，请稍后重试/);
  assert.equal(await topEval(`document.querySelector('[data-testid="t64-active"]')?.textContent`), 'true', 'fail-closed must keep plugin active');
  const prefAfterDown = await topEval(`JSON.parse(localStorage.getItem('ws:preferences:v1:plugin-extensions') || '{}').overrides?.['weavespace.terminal']`);
  assert.equal(prefAfterDown, true, 'fail-closed must keep preference');
  await topClick('t64-remount-frame');
  const oldDownContext = terminalContextId;
  terminalContextId = await waitNewTermContext(oldDownContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-unavailable"]')`, 15000, 'terminal unavailable page');
  const unavailableText = await termEval(`document.querySelector('[data-testid="terminal-unavailable"]')?.textContent ?? ''`);
  assert.match(unavailableText, /终端服务未启用|终端当前不可用/);
  assert.equal(unavailableText.includes(hostToken), false);
  assert.equal(unavailableText.includes(projectRoot), false);
  pass('L07-host-down-fail-closed', { guardResult: guardDown, preferenceKept: prefAfterDown, unavailableText });

  // Final audit: no hidden IO, no token/path/marker leakage, no terminal storage, no exceptions.
  const finalTerm = await termEval(`({storage:[localStorage.length,sessionStorage.length],html:document.documentElement.outerHTML})`);
  assert.deepEqual(finalTerm.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(finalTerm.html.includes(hostToken), false);
  assert.equal(finalTerm.html.includes(projectRoot), false);
  const topAudit = await topEval(`({storage:Object.values(localStorage),session:sessionStorage.length, html:document.documentElement.outerHTML})`);
  assert.equal(topAudit.session, 0);
  assert.equal(topAudit.storage.some(v => String(v).includes(hostToken)), false, 'Shell localStorage leaked token');
  assert.equal(topAudit.html.includes(hostToken), false);
  assert.equal(topAudit.html.includes(projectRoot), false);
  const badConsole = [...consoleEntries.map(e => e.text), ...exceptions, ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRoot) ||
    /WS-T6-4-(PS|GAP|AFTER|READY)/.test(text));
  assert.deepEqual(badConsole, [], 'browser console/logs carried secrets or terminal IO');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  pass('L08-no-hidden-io', {
    terminalStorage: finalTerm.storage,
    shellStorageKeys: await topEval(`Object.keys(localStorage)`),
    requestOrigins: [...new Set(summary.requests.map(url => { try { return new URL(url).origin; } catch { return url; } }))],
    consoleEntries: consoleEntries.length, logEntries: logEntries.length, exceptions: exceptions.length
  });
  summary.limitations.push('T6-4 approval uses a deterministic injected allow port (not the native dialog); the real native confirmation dialog remains covered by T5 gate 4 evidence and T6-2 Host tests.');
  summary.limitations.push('T6-4 project revocation uses the test-allowed memory store with allowEphemeralRevocation=true; durable-store revocation is covered by existing project-runtime suites.');
  summary.limitations.push('T6-4 does not repeat T6-3 OS clipboard round-trip; explicit copy/paste and OSC52 checks remain in the T6-3 suite.');

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T6-4 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T6-4 UI BROWSER FAIL', error);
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
  try {
    const profileDir = join(evidence, 'chrome-profile-t64-' + process.pid);
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    summary.profileCleanupError = String(error?.message ?? error);
  }
  await writeFile(join(evidence, 't6-4-ui-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't6-4-browser-stdout.txt'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
