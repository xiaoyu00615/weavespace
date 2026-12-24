// T6-3 real Chrome + real Windows Host/CMD/PS5.1 terminal UI interaction test.
// Approval uses a controllable injected confirmation port, NOT the native dialog.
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
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T6-3 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T6-3 real terminal UI in real Chrome: xterm, new-session, approval wait/cancel/deny, CMD/PS5.1 I/O, unicode, resize, Ctrl+C, interrupt, multi-session, close, security spies',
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
  console.log('T6-3 UI PASS', name);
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
    if (['WS_TERMINAL_ORIGIN', 'WS_SHELL_ORIGIN', 'WS_API_TARGET', 'WS_TERMINAL_PORT'].includes(key.toUpperCase())) {
      delete env[key];
    }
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
    } catch (error) {
      last = String(error?.message ?? error);
    }
    await sleep(120);
  }
  throw Error('timeout waiting for ' + label + ' (' + last + ')');
}

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t63-browser-'));
const projectRoot = join(base, 'project');
await mkdir(projectRoot);
const servers = [];
let host = null;
let chrome = null;
let page = null;
let cdpPort = null;
let terminalOrigin = '';
let shellOrigin = '';
let hostToken = '';
let termContextId = null;
const consoleEntries = [];
const exceptions = [];
const logEntries = [];
const failures = [];
const contexts = [];
let approvalMode = 'allow';
let approvalCalls = 0;
let heldApproval = null;

function runConfirmation(_script, _text, signal) {
  approvalCalls++;
  if (approvalMode === 'deny') return Promise.resolve(false);
  if (approvalMode === 'hold') {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (heldApproval && heldApproval.finish === finish) heldApproval = null;
        resolve(value);
      };
      const onAbort = () => finish(false);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      heldApproval = { finish, signal };
    });
  }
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

let hostHandle = null;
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
    async commitRevoke() { throw Error('unexpected'); }
  };
  const startup = createTerminalHostStartup({
    terminalOrigin, runConfirmation, pumpIntervalMs: 10
  });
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
    allowedOrigins: [terminalOrigin]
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
  await pollFetch(shellOrigin + '/test-fixtures/t6-1-terminal-frame.html', 30000, 'shell dev', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal dev', terminalServer);

  const profile = join(evidence, 'chrome-profile-t63-' + process.pid);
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

  page = await newTab('about:blank');
  const tab = page.tab;
  await tab.send('Runtime.enable');
  await tab.send('Page.enable');
  await tab.send('Network.enable');
  await tab.send('Log.enable');
  tab.on('Runtime.executionContextCreated', p => contexts.push(p.context));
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

  async function termEval(expression) {
    assert.ok(termContextId, 'terminal execution context missing');
    const r = await tab.send('Runtime.evaluate', {
      expression, contextId: termContextId, returnByValue: true, awaitPromise: true, userGesture: true
    });
    if (r.exceptionDetails) {
      throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }
  async function waitTerm(expression, ms, label) {
    return waitFor(async () => {
      try { return await termEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'terminal ' + label);
  }
  async function clickTestId(id) {
    const ok = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(id)}]');if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing element ' + id);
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
  async function waitActiveTab(needle, ms, label) {
    return waitFor(async () => {
      const info = await activeTabInfo();
      return info && info.text.includes(needle) ? info : false;
    }, ms, label || `active tab contains ${needle}`);
  }
  async function paneRowsText(id) {
    return termEval(`(()=>{const p=Array.from(document.querySelectorAll('.ws-terminal__pane')).find(x=>x.dataset.sessionId===${JSON.stringify(id)});return p?(p.querySelector('.xterm-rows')?.textContent ?? ''):'';})()`);
  }
  async function activeRowsText() {
    return termEval(`document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-rows')?.textContent ?? ''`);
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
    const base = {
      key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers
    };
    await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    if (text) await tab.send('Input.dispatchKeyEvent', { type: 'char', text, unmodifiedText: text, ...base });
    await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async function pressCtrlKey(letter, code, vk) {
    const base = { key: letter, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 2 };
    await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: letter, unmodifiedText: letter });
    await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async function pressEnter() {
    await pressKey('Enter', 'Enter', 13, 0, '\r');
  }
  async function typeLine(text) {
    await focusActiveTerminal();
    await tab.send('Input.insertText', { text });
    await sleep(80);
    await pressEnter();
  }
  async function openNewPanel() {
    await waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 10000, 'new button enabled');
    await clickTestId('terminal-new');
    await waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel visible');
  }
  async function chooseProfile(profileId) {
    const value = await termEval(`(()=>{const s=document.querySelector('[data-testid="terminal-profile-select"]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,${JSON.stringify(profileId)});s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    assert.equal(value, profileId);
    await waitFor(async () => (await termEval(`document.querySelector('[data-testid="terminal-profile-select"]').value`)) === profileId, 3000, 'profile selected ' + profileId);
  }
  async function submitCreate() {
    const disabled = await termEval(`document.querySelector('[data-testid="terminal-create-submit"]').disabled`);
    assert.equal(disabled, false, 'create submit must be enabled');
    await clickTestId('terminal-create-submit');
  }
  async function visibleBodyText() {
    return termEval(`document.querySelector('[data-testid="terminal-root"]')?.innerText ?? ''`);
  }

  // Navigate real Shell fixture embedding the real terminal origin.
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
  });
  await tab.send('Page.navigate', { url: shellOrigin + '/test-fixtures/t6-1-terminal-frame.html' });
  await tab.send('Runtime.evaluate', {
    expression: `(()=>{document.documentElement.style.height='100%';document.body.style.height='100%';document.body.style.margin='0';const root=document.getElementById('root');if(root){root.style.height='100vh';}return true;})()`,
    returnByValue: true
  });
  termContextId = await waitFor(async () => {
    const found = contexts.find(c => c.origin === terminalOrigin && c.auxData?.isDefault);
    return found ? found.id : null;
  }, 30000, 'terminal execution context');
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');
  const shellScope = await termEval(`({html:document.documentElement.outerHTML, storage:[localStorage.length,sessionStorage.length]})`);
  assert.equal(shellScope.html.includes(hostToken), false, 'terminal DOM leaked host token');
  assert.equal(shellScope.html.includes(projectRoot), false, 'terminal DOM leaked project root');
  assert.equal(shellScope.html.includes('x-ws-token'), false, 'terminal DOM contains header name');
  pass('U01-embed-empty-state', {
    terminalRoot: true, emptyState: true, terminalOrigin, shellOrigin,
    localStorages: shellScope.storage, tokenInDom: false, rootPathInDom: false
  });

  // U02 new-session panel defaults and Escape close.
  await openNewPanel();
  const panelInfo = await termEval(`(()=>{const p=document.querySelector('[data-testid="terminal-project-select"]');const f=document.querySelector('[data-testid="terminal-profile-select"]');return {
    projects:[...p.options].map(o=>({value:o.value,text:o.textContent})),
    profiles:[...f.options].map(o=>({value:o.value,text:o.textContent})),
    projectValue:p.value, profileValue:f.value,
    panelText:document.querySelector('[data-testid="terminal-new-panel"]').textContent,
    bodyText:document.body.innerText
  };})()`);
  assert.deepEqual(panelInfo.projects, [{ value: 'project-a', text: '项目甲' }]);
  assert.deepEqual(panelInfo.profiles, [
    { value: 'cmd', text: 'CMD' },
    { value: 'windows-powershell-5.1', text: 'Windows PowerShell 5.1' }
  ]);
  assert.equal(panelInfo.projectValue, 'project-a');
  assert.equal(panelInfo.profileValue, 'cmd');
  assert.match(panelInfo.panelText, /默认选中第一项，可更改/);
  assert.equal(panelInfo.bodyText.includes(projectRoot), false);
  assert.equal(panelInfo.bodyText.includes(hostToken), false);
  await termEval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await waitTerm(`!document.querySelector('[data-testid="terminal-new-panel"]')`, 3000, 'panel closed by Escape');
  pass('U02-new-panel-defaults', {
    projects: panelInfo.projects, profiles: panelInfo.profiles,
    defaultProject: panelInfo.projectValue, defaultProfile: panelInfo.profileValue, escapeClosed: true
  });

  // U03 pending approval wait and cancel.
  approvalMode = 'hold';
  approvalCalls = 0;
  await openNewPanel();
  await submitCreate();
  await waitTerm(`document.querySelector('[data-testid="terminal-session-tab"]')`, 10000, 'pending tab');
  const pendingTab = await waitActiveTab('等待本机确认', 10000, 'pending approval label');
  await waitFor(async () => {
    const text = await termEval(`document.querySelector('[data-testid="terminal-status"]')?.textContent ?? ''`);
    return text.includes('请在本机弹出的确认窗口中操作');
  }, 5000, 'pending approval notice');
  const pendingUi = await termEval(`(()=>{const b=document.querySelector('[data-testid="terminal-toolbar-close"]');const ta=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-helper-textarea');return {closeLabel:b?.textContent, closeDisabled:b?.disabled, textareaDisabled:ta?ta.disabled:null};})()`);
  assert.equal(pendingUi.closeLabel, '取消');
  assert.equal(pendingUi.closeDisabled, false);
  assert.equal(approvalCalls, 1);
  assert.equal((await guardSnapshot()).pendingApprovals, 1);
  await clickTestId('terminal-toolbar-close');
  await waitTab(pendingTab.id, '会话已结束', 15000, 'pending closed after cancel');
  await waitFor(async () => {
    const text = await termEval(`document.querySelector('[data-testid="terminal-status"]')?.textContent ?? ''`);
    return text.includes('本机审批未通过、已取消或超时，会话未启动');
  }, 5000, 'approval closed notice');
  await waitFor(async () => {
    const a = await guardSnapshot();
    return a.pendingApprovals === 0 && a.starting === 0 && a.running === 0 && a.closing === 0;
  }, 10000, 'guard idle after cancel');
  pass('U03-pending-cancel', { pendingLabel: true, pendingNotice: true, cancelLabel: pendingUi.closeLabel, approvalCalls, guardIdle: true });

  // Remove the closed tab.
  await termEval(`(()=>{const wrap=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(pendingTab.id)})?.closest('.ws-terminal__tab-wrap');wrap?.querySelector('[data-testid="terminal-session-close"]')?.click();return true;})()`);
  await waitTerm(`!document.querySelector('[data-testid="terminal-session-tab"]')`, 5000, 'closed tab removed');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 5000, 'empty after remove');

  // U04 approval denial fails closed.
  approvalMode = 'deny';
  approvalCalls = 0;
  await openNewPanel();
  await submitCreate();
  let deniedTab;
  try {
    deniedTab = await waitFor(async () => {
      const tabs = await termEval(`Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).map(t=>({id:t.dataset.sessionId,text:t.textContent}))`);
      return tabs.find(t => t.text.includes('会话已结束')) ?? false;
    }, 15000, 'denied tab closed label');
  } catch (error) {
    const dbg = await termEval(`({tabs:Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).map(t=>t.textContent),status:document.querySelector('[data-testid="terminal-status"]')?.textContent, body:document.body.innerText.slice(-500)})`).catch(e => ({ evalError: String(e) }));
    throw Error(error.message + ' debug=' + JSON.stringify({ dom: dbg, approvalCalls }));
  }
  await waitTerm(`document.querySelector('[data-testid="terminal-approval-closed"]')?.textContent?.includes('本机审批未通过、已取消或超时，会话未启动')`, 5000, 'denied approval-closed notice');
  const deniedHostState = (await hostCall('/api/extensions/terminal/sessions', {})).body.sessions?.find(s => s.sessionId === deniedTab.id);
  assert.ok(deniedHostState && deniedHostState.phase === 'closed' && deniedHostState.faulted === false);
  assert.ok(approvalCalls >= 1);
  const deniedGuard = await waitFor(async () => {
    const a = await guardSnapshot();
    return a.pendingApprovals === 0 && a.starting === 0 && a.running === 0 && a.closing === 0 ? a : false;
  }, 10000, 'guard idle after deny');
  await termEval(`(()=>{const wrap=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(deniedTab.id)})?.closest('.ws-terminal__tab-wrap');wrap?.querySelector('[data-testid="terminal-session-close"]')?.click();return true;})()`);
  await waitTerm(`!document.querySelector('[data-testid="terminal-session-tab"]')`, 5000, 'denied tab removed');
  pass('U04-approval-denied', {
    approvalCalls, closedLabel: deniedTab.text.trim(), hostPhase: deniedHostState.phase,
    approvalClosedNotice: true, guard: deniedGuard
  });

  // U05 allow + CMD input/output including Chinese via chcp 65001.
  approvalMode = 'allow';
  approvalCalls = 0;
  await openNewPanel();
  await submitCreate();
  const cmdTab = await waitActiveTab('运行中', 30000, 'CMD running');
  assert.ok(approvalCalls >= 1);
  await focusActiveTerminal();
  await typeLine('chcp 65001>nul & echo WS-T6-3-CMD-中文-OK');
  const cmdRows = await waitRows(cmdTab.id, 'WS-T6-3-CMD-中文-OK', 20000, 'CMD Chinese marker');
  const cmdTabAfter = await tabInfo(cmdTab.id);
  assert.ok(cmdTabAfter && cmdTabAfter.text.includes('运行中'));
  pass('U05-cmd-unicode-io', { marker: 'WS-T6-3-CMD-中文-OK', tabLabel: cmdTabAfter.text.trim(), rowsTail: cmdRows.slice(-160) });

  // U06 PS5.1 session, Chinese output, isolation between sessions.
  approvalMode = 'allow';
  await openNewPanel();
  await chooseProfile('windows-powershell-5.1');
  await submitCreate();
  const psTab = await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id !== cmdTab.id && t.text.includes('Windows PowerShell 5.1') && t.text.includes('运行中') ? t : false;
  }, 30000, 'PS5.1 running active');
  await focusActiveTerminal();
  await typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output 'WS-T6-3-PS-中文-OK'`);
  const psRows = await waitRows(psTab.id, 'WS-T6-3-PS-中文-OK', 20000, 'PS5.1 Chinese marker');
  await sleep(300);
  const cmdRowsIsolated = await paneRowsText(cmdTab.id);
  const psRowsIsolated = await paneRowsText(psTab.id);
  assert.equal(cmdRowsIsolated.includes('WS-T6-3-PS-中文-OK'), false, 'CMD pane leaked PS output');
  assert.equal(psRowsIsolated.includes('WS-T6-3-CMD-中文-OK'), false, 'PS pane leaked CMD output');
  await termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(cmdTab.id)});t?.click();return true;})()`);
  await waitFor(async () => (await activeTabInfo())?.id === cmdTab.id, 3000, 'switched to CMD');
  await waitTerm(`document.querySelector('.ws-terminal__pane[data-active="true"]')?.dataset.sessionId === ${JSON.stringify(cmdTab.id)}`, 3000, 'CMD pane active');
  const cmdRowsBack = await paneRowsText(cmdTab.id);
  assert.ok(cmdRowsBack.includes('WS-T6-3-CMD-中文-OK'), 'CMD scrollback lost after tab switch');
  pass('U06-ps-unicode-and-isolation', { psTabLabel: psTab.text.trim(), cmdHasPsMarker: false, psHasCmdMarker: false, cmdRetained: true });

  // U07 resize: xterm screen follows viewport change (fit + debounced resize path).
  await termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(psTab.id)});t?.click();return true;})()`);
  await waitFor(async () => (await activeTabInfo())?.id === psTab.id, 3000, 'switched to PS for resize');
  const beforeRect = await termEval(`(()=>{const r=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-screen')?.getBoundingClientRect();return r?{w:r.width,h:r.height}:null;})()`);
  assert.ok(beforeRect && beforeRect.w > 100 && beforeRect.h > 300, 'terminal should fill the 800px viewport: ' + JSON.stringify(beforeRect));
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 980, height: 620, deviceScaleFactor: 1, mobile: false
  });
  await sleep(600);
  const afterRect = await termEval(`(()=>{const r=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-screen')?.getBoundingClientRect();return r?{w:r.width,h:r.height,rows:Math.round(r.height/17)}:null;})()`);
  assert.ok(afterRect && afterRect.w !== beforeRect.w, 'xterm screen width did not follow viewport resize');
  assert.ok(Math.abs(afterRect.h - beforeRect.h) > 30, 'xterm screen height did not follow viewport resize: ' + JSON.stringify({ beforeRect, afterRect }));
  assert.ok(afterRect.rows >= 15, 'xterm did not recompute rows after height resize: ' + JSON.stringify(afterRect));
  await waitTab(psTab.id, '运行中', 5000, 'still running after resize');
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
  });
  await sleep(400);
  pass('U07-resize-fit', { before: beforeRect, after: afterRect });

  // U08 Ctrl+C in terminal and toolbar interrupt both work and keep session running.
  const promptCount = text => (text.match(/project> /g) || []).length;
  await termEval(`(()=>{window.__t63keys=[];window.addEventListener('keydown',e=>{window.__t63keys.push({key:e.key,code:e.code,ctrl:e.ctrlKey,shift:e.shiftKey,meta:e.metaKey});},true);return true;})()`);
  await focusActiveTerminal();
  await typeLine(`Write-Output WS-T6-3-BEFORE-CANCEL; Start-Sleep -Seconds 20`);
  await waitRows(psTab.id, 'WS-T6-3-BEFORE-CANCEL', 10000, 'PS before cancel');
  const ctrlBasePrompts = promptCount(await paneRowsText(psTab.id));
  await focusActiveTerminal();
  await pressCtrlKey('c', 'KeyC', 67);
  await sleep(200);
  const ctrlCKeys = await termEval(`({keys:window.__t63keys.slice(-6),active:document.activeElement?.className ?? null})`);
  await waitFor(async () => promptCount(await paneRowsText(psTab.id)) > ctrlBasePrompts, 15000, 'PS prompt returned after Ctrl+C ' + JSON.stringify(ctrlCKeys));
  await typeLine(`Write-Output WS-T6-3-AFTER-CTRL-C`);
  await waitRows(psTab.id, 'WS-T6-3-AFTER-CTRL-C', 15000, 'PS after Ctrl+C');
  await waitTab(psTab.id, '运行中', 3000, 'PS running after Ctrl+C');
  await focusActiveTerminal();
  await typeLine(`Write-Output WS-T6-3-BEFORE-BUTTON; Start-Sleep -Seconds 20`);
  await waitRows(psTab.id, 'WS-T6-3-BEFORE-BUTTON', 10000, 'PS before toolbar interrupt');
  const buttonBasePrompts = promptCount(await paneRowsText(psTab.id));
  await clickTestId('terminal-toolbar-interrupt');
  await sleep(100);
  const interruptUi = await termEval(`({status:document.querySelector('[data-testid="terminal-status"]')?.textContent ?? '',interruptDisabled:document.querySelector('[data-testid="terminal-toolbar-interrupt"]')?.disabled ?? null})`);
  await waitFor(async () => promptCount(await paneRowsText(psTab.id)) > buttonBasePrompts, 15000, 'PS prompt returned after toolbar interrupt ' + JSON.stringify(interruptUi));
  await typeLine(`Write-Output WS-T6-3-AFTER-BUTTON`);
  await waitRows(psTab.id, 'WS-T6-3-AFTER-BUTTON', 15000, 'PS after toolbar interrupt ' + JSON.stringify(interruptUi));
  await waitTab(psTab.id, '运行中', 3000, 'PS running after button interrupt');
  pass('U08-ctrl-c-and-interrupt', { ctrlCRecovered: true, toolbarInterruptRecovered: true, phaseStillRunning: true, promptsReturned: true });

  // U09 clipboard/OSC52/XSS-lite safety spies before sending escape payloads.
  await termEval(`(()=>{
    window.__wsClipboardWrites = 0;
    window.__wsClipboardReads = 0;
    window.__wsExecLog = [];
    try {
      const clip = navigator.clipboard;
      if (clip) {
        if (typeof clip.writeText === 'function') clip.writeText = (...args) => { window.__wsClipboardWrites++; return Promise.reject(new Error('spy')); };
        if (typeof clip.readText === 'function') clip.readText = (...args) => { window.__wsClipboardReads++; return Promise.resolve(''); };
      }
    } catch (error) { window.__wsClipboardSpyError = String(error); }
    try {
      const realExec = document.execCommand.bind(document);
      document.execCommand = (command, ...rest) => {
        let result = false;
        try { result = realExec(command, ...rest); } catch { result = false; }
        const proxy = document.querySelector('.ws-terminal__clipboard-proxy');
        window.__wsExecLog.push({ command, result, value: proxy ? proxy.value : null });
        return result;
      };
    } catch (error) { window.__wsExecSpyError = String(error); }
    window.__wsXss = 0;
    return true;
  })()`);
  await focusActiveTerminal();
  await typeLine(`$e=[char]27; [Console]::Write("$e]52;c;V1MtVDYtT1NDNTI=$([char]7)"); Write-Output 'WS-T6-3-OSC-DONE'`);
  await waitRows(psTab.id, 'WS-T6-3-OSC-DONE', 15000, 'OSC52 payload printed');
  await focusActiveTerminal();
  await typeLine(`Write-Output '<img src=x onerror="window.__wsXss=1">'`);
  await waitRows(psTab.id, '<img src=x', 15000, 'XSS literal rendered');
  await sleep(400);
  const spyState = await termEval(`({writes:window.__wsClipboardWrites,reads:window.__wsClipboardReads,xss:window.__wsXss,spyError:window.__wsClipboardSpyError||null,execSpyError:window.__wsExecSpyError||null,storage:[localStorage.length,sessionStorage.length]})`);
  assert.equal(spyState.xss, 0, 'terminal output executed script/event handler');
  assert.equal(spyState.writes, 0, 'terminal output wrote clipboard without user gesture (OSC52)');
  assert.equal(spyState.reads, 0, 'terminal output read clipboard');
  assert.equal(spyState.spyError, null, 'clipboard spy could not be installed: ' + spyState.spyError);
  assert.equal(spyState.execSpyError, null, 'execCommand spy could not be installed: ' + spyState.execSpyError);

  // Explicit copy: select terminal text with a real mouse drag, press Ctrl+Shift+C,
  // and assert the controller issued only copy with the selected text.
  const frameRect = await tab.send('Runtime.evaluate', {
    expression: `(()=>{const r=document.querySelector('[data-testid="terminal-iframe"]')?.getBoundingClientRect();return r?{x:r.left,y:r.top}:{x:0,y:0};})()`,
    returnByValue: true
  }).then(r => r.result.value);
  const termRect = await termEval(`(()=>{const r=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-screen')?.getBoundingClientRect();return r?{x:r.left,y:r.top,w:r.width,h:r.height}:null;})()`);
  assert.ok(termRect, 'xterm screen rect missing');
  const dragStartX = frameRect.x + termRect.x + 4;
  const dragStartY = frameRect.y + termRect.y + Math.min(8, termRect.h / 2);
  const dragEndX = dragStartX + Math.min(320, Math.max(80, termRect.w - 20));
  const dragEndY = dragStartY + Math.min(180, Math.max(20, termRect.h - 24));
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragStartX, y: dragStartY, button: 'left', buttons: 1, clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (dragStartX + dragEndX) / 2, y: (dragStartY + dragEndY) / 2, button: 'left', buttons: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragEndX, y: dragEndY, button: 'left', buttons: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragEndX, y: dragEndY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(150);
  const copyBase = { key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 10 };
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...copyBase, text: 'C', unmodifiedText: 'C' });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...copyBase });
  await sleep(250);
  const execLog = await termEval(`window.__wsExecLog.slice()`);
  const copyEntry = execLog.find(e => e.command === 'copy');
  assert.ok(copyEntry, 'Ctrl+Shift+C did not invoke a copy command: ' + JSON.stringify(execLog));
  assert.equal(copyEntry.command, 'copy');
  assert.equal(copyEntry.result, true, 'copy command failed in real Chrome: ' + JSON.stringify(copyEntry));
  assert.ok(typeof copyEntry.value === 'string' && copyEntry.value.length > 0, 'copy command had no selected text');
  assert.equal(execLog.some(e => e.command !== 'copy'), false, 'unexpected execCommand usage: ' + JSON.stringify(execLog));
  assert.equal((await termEval(`window.__wsClipboardWrites`)), 0, 'copy must not use clipboard API');

  // Clear the selection and test xterm's explicit paste event path with a ClipboardEvent.
  // (Headless Chromium blocks OS clipboard access in a cross-origin iframe without an
  // allow= delegation; the product keeps no allow attribute, so this is recorded as a limitation.)
  const clickX = frameRect.x + termRect.x + Math.min(30, termRect.w / 3);
  const clickY = frameRect.y + termRect.y + termRect.h - 10;
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickX, y: clickY, button: 'left', buttons: 1, clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickX, y: clickY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(120);
  const pasteDispatch = await termEval(`(()=>{
    const pane=document.querySelector('.ws-terminal__pane[data-active="true"]');
    const ta=pane?.querySelector('.xterm-helper-textarea');
    if(!ta) return {ok:false,reason:'no-textarea'};
    ta.focus();
    const dt=new DataTransfer();
    dt.setData('text/plain','WS-T6-3-PASTE-OK');
    const event=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});
    const accepted=ta.dispatchEvent(event);
    return {ok:true,accepted};
  })()`);
  assert.equal(pasteDispatch.ok, true);
  await sleep(500);
  const pastedRows = await paneRowsText(psTab.id);
  assert.ok(pastedRows.includes('WS-T6-3-PASTE-OK'), 'xterm paste event did not reach the session input');
  await pressCtrlKey('c', 'KeyC', 67);
  await sleep(250);
  summary.limitations.push('T6-3 U09 OS clipboard round-trip: headless Chromium blocks Clipboard API in the cross-origin iframe (no allow= delegation by design); explicit copy verified via execCommand("copy") selection path and explicit paste via real ClipboardEvent dispatch to xterm, automatic clipboard API/OSC52 calls remain 0');
  pass('U09-render-and-clipboard-safety', {
    osc52ClipboardWrites: spyState.writes, clipboardReads: spyState.reads, xssExecuted: spyState.xss,
    storage: spyState.storage, copyCommand: copyEntry.command, copyResult: copyEntry.result,
    copiedLength: copyEntry.value.length, pasteEventDelivered: true, pasteMethod: 'clipboard-event'
  });

  // U10 multi-session close: close CMD, verify input ignored and PS still works; then close PS and guard zero.
  await termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(cmdTab.id)});t?.click();return true;})()`);
  await waitFor(async () => (await activeTabInfo())?.id === cmdTab.id, 3000, 'switched to CMD for close');
  await clickTestId('terminal-toolbar-close');
  await waitTab(cmdTab.id, '会话已结束', 15000, 'CMD closed');
  await waitFor(async () => {
    const tb = await termEval(`(()=>{const b=document.querySelector('[data-testid="terminal-toolbar-close"]');return b?b.disabled:true;})()`);
    return tb === true;
  }, 5000, 'close button disabled after closed');
  // Typing into closed CMD must not reach PTY/rows.
  await focusActiveTerminal().catch(() => {});
  await tab.send('Input.insertText', { text: 'echo SHOULD-NOT-APPEAR' }).catch(() => {});
  await pressEnter().catch(() => {});
  await sleep(400);
  const closedRows = await paneRowsText(cmdTab.id);
  assert.equal(closedRows.includes('SHOULD-NOT-APPEAR'), false, 'closed session accepted input');
  const psTabNow = await tabInfo(psTab.id);
  assert.ok(psTabNow && psTabNow.text.includes('运行中'), 'PS session died when CMD closed');
  await termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(psTab.id)});t?.click();return true;})()`);
  await waitFor(async () => (await activeTabInfo())?.id === psTab.id, 3000, 'switched back to PS');
  await focusActiveTerminal();
  await typeLine(`Write-Output WS-T6-3-PS-ALIVE`);
  await waitRows(psTab.id, 'WS-T6-3-PS-ALIVE', 15000, 'PS alive after CMD close');
  await clickTestId('terminal-toolbar-close');
  await waitTab(psTab.id, '会话已结束', 15000, 'PS closed');
  const finalGuard = await waitFor(async () => {
    const a = await guardSnapshot();
    return a.pendingApprovals === 0 && a.starting === 0 && a.running === 0 && a.closing === 0 ? a : false;
  }, 15000, 'guard idle after all closes');
  // Remove both closed tabs.
  for (const id of [cmdTab.id, psTab.id]) {
    await termEval(`(()=>{const wrap=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(id)})?.closest('.ws-terminal__tab-wrap');wrap?.querySelector('[data-testid="terminal-session-close"]')?.click();return true;})()`);
  }
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 5000, 'empty after removing all');
  assert.equal(await termEval(`document.querySelectorAll('[data-testid="terminal-session-tab"]').length`), 0);
  pass('U10-multisession-close', {
    closedInputIgnored: true, otherSessionAlive: true, finalGuard
  });

  // U11 no hidden IO/logging/storage/external requests.
  const finalStorage = await termEval(`({local:localStorage.length,session:sessionStorage.length,html:document.documentElement.outerHTML,bodyText:document.body.innerText})`);
  assert.equal(finalStorage.local, 0);
  assert.equal(finalStorage.session, 0);
  const shellStorage = await tab.send('Runtime.evaluate', {
    expression: `({local:localStorage.length,session:sessionStorage.length,html:document.documentElement.outerHTML})`,
    returnByValue: true
  }).then(r => r.result.value);
  assert.equal(shellStorage.local, 0);
  assert.equal(shellStorage.session, 0);
  assert.equal(shellStorage.html.includes(hostToken), false, 'Shell DOM leaked terminal token');
  assert.equal(shellStorage.html.includes('x-ws-token'), false, 'Shell DOM has terminal header name');
  assert.equal(finalStorage.html.includes(hostToken), false, 'terminal DOM leaked token after use');
  assert.equal(finalStorage.html.includes(projectRoot), false, 'terminal DOM leaked project root');
  const badConsole = [...consoleEntries.map(e => e.text), ...exceptions, ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRoot) || /WS-T6-3-(CMD|PS|OSC|PASTE|AFTER|BEFORE)/.test(text));
  assert.deepEqual(badConsole, [], 'browser console/logs carried secrets or terminal IO');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  assert.equal(summary.requests.some(url => /@xterm|addon-fit|chunk|vite\/client/.test(url) && allowedOrigins.every(origin => !url.startsWith(origin))), false);
  const termRequests = summary.requests.filter(url => url.startsWith(terminalOrigin));
  pass('U11-no-hidden-io', {
    terminalRequestCount: termRequests.length,
    requestOrigins: [...new Set(summary.requests.map(url => { try { return new URL(url).origin; } catch { return url; } }))],
    consoleEntries: consoleEntries.length, exceptions: exceptions.length, logEntries: logEntries.length,
    shellStorage: [shellStorage.local, shellStorage.session], terminalStorage: [finalStorage.local, finalStorage.session]
  });

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T6-3 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T6-3 UI BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  summary.approvalCalls = approvalCalls;
  summary.consoleTail = consoleEntries.slice(-10);
  summary.exceptionTail = exceptions.slice(-5);
  summary.logTail = logEntries.slice(-10);
  summary.networkFailures = failures.slice(-10);
  try { if (heldApproval) heldApproval.finish(false); } catch { /* ignore */ }
  try { if (chrome && chrome.exitCode === null) chrome.kill(); } catch { /* ignore */ }
  for (const server of servers) {
    try { if (server?.proc && server.proc.exitCode === null) server.proc.kill(); } catch { /* ignore */ }
  }
  summary.servers = servers.map(s => ({
    label: s.label, exitCode: s.proc.exitCode,
    stderrTail: s.log.err.slice(-1500), stdoutTail: s.log.out.slice(-800)
  }));
  try { if (host) await host.close(); } catch (error) { summary.hostCloseError = String(error?.message ?? error); }
  try { await sleep(200); } catch { /* ignore */ }
  try { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) {
    summary.cleanupError = String(error?.message ?? error);
  }
  await writeFile(join(evidence, 't6-3-ui-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't6-3-ui-browser.log'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
