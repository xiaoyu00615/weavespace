// Shared T8 integration test helpers: loopback Host/Vite/Chrome/CDP + temp project fixtures.
// Test-only; never imported by production code.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { createShellServer } from '../../../../apps/server/src/server.ts';
import { createTerminalHostStartup } from '../../../../apps/server/src/terminal-startup.ts';
import { serializeConfig } from '../../../../apps/server/src/store/config.ts';
import { createFakePicker } from '../../../../apps/server/src/folder-picker/fake-picker.ts';
import { inspectProjectRoot } from '../../../../packages/project-registry/index.ts';
import { rootTokenOf } from '../../../../packages/storage/path-safety.ts';

export const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
export { sleep };

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['WS_TERMINAL_ORIGIN', 'WS_SHELL_ORIGIN', 'WS_API_TARGET', 'WS_TERMINAL_PORT'].includes(key.toUpperCase())) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

export function startViteServer({ label, appDir, port, mode = 'dev', env = {} }) {
  const vite = join(repoRoot, appDir, 'node_modules/vite/bin/vite.js');
  assert.ok(existsSync(vite), appDir + ' dependencies missing');
  const args = [vite, ...(mode === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  const proc = spawn(process.execPath, args, {
    cwd: join(repoRoot, appDir),
    env: cleanEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  const log = { out: '', err: '' };
  proc.stdout.on('data', b => { log.out += b.toString(); });
  proc.stderr.on('data', b => { log.err += b.toString(); });
  return { label, proc, log, url: 'http://127.0.0.1:' + port };
}

export async function pollFetch(url, ms, label, server) {
  const end = Date.now() + ms;
  let last = 'not-probed';
  while (Date.now() < end) {
    if (server?.proc && server.proc.exitCode !== null && server.proc.exitCode !== undefined) {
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

export async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw Error('timeout waiting for ' + label + (lastError ? ': ' + lastError.message : ''));
}

/** Prepare a real managed store dir (workspace.json v4) plus real project roots/files. */
export async function prepareWorkspaceFixture(base, projects) {
  const ancestors = [];
  const roots = {};
  const records = [];
  for (const project of projects) {
    const root = join(base, project.id);
    await mkdir(root, { recursive: true });
    const inspected = inspectProjectRoot(root);
    assert.equal(inspected.status, 'READY', 'fixture project root must be READY: ' + project.id);
    roots[project.id] = root;
    ancestors.push(project.id);
    for (const [rel, body] of Object.entries(project.files ?? {})) {
      const filePath = join(root, rel);
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, body, 'utf8');
    }
    records.push({
      projectId: project.id,
      name: project.name ?? project.id,
      rootDir: root,
      canonicalRoot: inspected.canonicalRoot,
      rootToken: inspected.rootToken,
      grantedAt: new Date().toISOString(),
      grantSource: 'os-dialog'
    });
  }
  const workspaceDir = join(base, 'workspace-store');
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, 'workspace.json'), serializeConfig({
    version: 4,
    commitSeq: 0,
    issuedIds: ancestors,
    revoked: [],
    projects: records,
    hidden: [],
    trash: []
  }), 'utf8');
  return { roots, workspaceDir, records };
}

/** Start a real managed Host with terminal extension on the real workspace store. */
export async function startRealTerminalHost({
  port, shellOrigin, terminalOrigin, workspaceDir, settingsDir, runConfirmation
}) {
  const approval = { calls: 0 };
  const confirm = runConfirmation ?? ((...args) => {
    approval.calls++;
    return Promise.resolve(true);
  });
  const startup = createTerminalHostStartup({
    terminalOrigin,
    storeDir: settingsDir,
    runConfirmation: confirm,
    pumpIntervalMs: 10
  });
  assert.equal(startup.availability, 'ready', 'native launcher and root node-pty must be built/installed');
  const server = await createShellServer({
    port,
    managedStore: { dir: workspaceDir, picker: createFakePicker([]) },
    localExtensionFactories: [startup.factory],
    terminalGuard: startup.guard,
    allowedOrigins: [shellOrigin, terminalOrigin]
  });
  return { server, startup, approval };
}

export async function hostCall(host, path, body, token, origin) {
  const r = await fetch(host.url + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ws-token': token,
      origin,
      'sec-fetch-site': 'same-origin'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const text = await r.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: r.status, body: parsed };
}

export async function tokenOf(host) {
  const r = await fetch(host.url + '/api/session-token', { signal: AbortSignal.timeout(5000) });
  assert.equal(r.status, 200, 'session-token failed');
  return (await r.json()).token;
}

/** Launch headless Chrome with isolated profile and wait for its CDP port. */
export async function startChrome({ chromePath, profileDir, initialUrl = 'about:blank' }) {
  await mkdir(profileDir, { recursive: true });
  const proc = spawn(chromePath, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profileDir, '--window-size=1280,900', initialUrl
  ], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  let cdpPort = null;
  for (let i = 0; i < 400; i++) {
    try {
      const raw = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      if (/^\d+$/.test(raw)) { cdpPort = raw; break; }
    } catch { /* not ready */ }
    if (proc.exitCode !== null) throw Error('Chrome exited ' + proc.exitCode);
    await sleep(100);
  }
  assert.match(cdpPort || '', /^\d+$/, 'Chrome CDP port not available');
  const version = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/version')).json();
  return { proc, cdpPort, version };
}

export async function openCdpTab(cdpPort, url = 'about:blank') {
  const res = await fetch('http://127.0.0.1:' + cdpPort + '/json/new?' + encodeURIComponent(url), { method: 'PUT' });
  assert.equal(res.status, 200, 'CDP new tab failed');
  const target = await res.json();
  return { targetId: target.id, wsUrl: target.webSocketDebuggerUrl };
}

/** Minimal CDP page driver with Shell/terminal context switching and leak/audit collectors. */
export async function createPageDriver({ wsUrl, terminalOrigin }) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('CDP connect timeout')), 8000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(Error('CDP connect failed')); };
  });
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      msg.error ? p.reject(Error(msg.error.message)) : p.resolve(msg.result);
      return;
    }
    for (const fn of [...(listeners.get(msg.method) ?? [])]) {
      try { fn(msg.params); } catch { /* listener must not break CDP */ }
    }
  };
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('CDP timeout ' + method));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  }

  const contexts = [];
  const consoleEntries = [];
  const exceptions = [];
  const logEntries = [];
  const requests = [];
  const failures = [];
  const requestUrls = new Map();
  let terminalContextId = null;
  let terminalContextCreations = 0;

  on('Runtime.executionContextCreated', p => {
    contexts.push(p.context);
    if (p.context.origin === terminalOrigin && p.context.auxData?.isDefault) {
      terminalContextCreations++;
    }
  });
  on('Runtime.executionContextDestroyed', p => {
    const index = contexts.findIndex(c => c.id === p.executionContextId);
    if (index >= 0) contexts.splice(index, 1);
    if (terminalContextId === p.executionContextId) terminalContextId = null;
  });
  on('Runtime.executionContextsCleared', () => {
    contexts.length = 0;
    terminalContextId = null;
  });
  on('Runtime.consoleAPICalled', p => {
    const text = (p.args ?? []).map(a => a.value ?? a.description ?? '').join(' ');
    consoleEntries.push({ type: p.type, text });
  });
  on('Runtime.exceptionThrown', p => {
    exceptions.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception');
  });
  on('Log.entryAdded', p => logEntries.push(p.entry?.text ?? ''));
  on('Network.requestWillBeSent', p => {
    requests.push(p.request.url);
    requestUrls.set(p.requestId, p.request.url);
  });
  on('Network.loadingFailed', p => failures.push({
    url: requestUrls.get(p.requestId) ?? p.requestId,
    error: p.errorText,
    blocked: p.blockedReason
  }));

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Log.enable');

  async function topEval(expression) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async function termEval(expression) {
    assert.ok(terminalContextId, 'terminal execution context missing');
    const r = await send('Runtime.evaluate', {
      expression, contextId: terminalContextId, returnByValue: true, awaitPromise: true, userGesture: true
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitTop(expression, ms, label) {
    return waitFor(async () => {
      try { return await topEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'shell ' + (label ?? expression));
  }
  async function waitTerm(expression, ms, label) {
    return waitFor(async () => {
      try { return await termEval(`Boolean(${expression})`); } catch { return false; }
    }, ms, 'terminal ' + (label ?? expression));
  }
  function waitTerminalContext({ excludeId = null, ms = 30000, label = 'terminal execution context' } = {}) {
    return waitFor(() => {
      const latest = [...contexts].reverse().find(c => c.origin === terminalOrigin &&
        c.auxData?.isDefault && c.id !== excludeId);
      if (latest) {
        terminalContextId = latest.id;
        return latest.id;
      }
      return null;
    }, ms, label);
  }
  async function clickTop(selector) {
    const ok = await topEval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing shell element ' + selector);
  }
  async function clickTermTestId(id) {
    const ok = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(id)}]');if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing terminal element ' + id);
  }
  async function setTermSelect(testId, value) {
    const actual = await termEval(`(()=>{const s=document.querySelector('[data-testid=${JSON.stringify(testId)}]');if(!s)return '__missing__';const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,${JSON.stringify(value)});s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    assert.equal(actual, value, 'select did not change: ' + testId);
  }
  async function setTermInput(testId, value) {
    const actual = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(testId)}]');if(!el)return '__missing__';const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));return el.value;})()`);
    assert.equal(actual, value, 'input did not change: ' + testId);
  }
  async function setTermCheckbox(testId, checked) {
    const actual = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(testId)}]');if(!el)return '__missing__';if(el.checked!==${JSON.stringify(checked)})el.click();return el.checked;})()`);
    assert.equal(actual, checked, 'checkbox did not change: ' + testId);
  }
  async function pressKey(key, code, vk, modifiers = 0, text) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    if (text) await send('Input.dispatchKeyEvent', { type: 'char', text, unmodifiedText: text, ...base });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async function focusActiveTerminal() {
    await termEval(`(()=>{const pane=document.querySelector('.ws-terminal__pane[data-active="true"]');const ta=pane?.querySelector('.xterm-helper-textarea');if(!ta)return false;ta.focus();return document.activeElement===ta;})()`);
    assert.equal(await termEval(`document.activeElement?.classList?.contains('xterm-helper-textarea') === true`), true,
      'xterm helper textarea did not focus');
    await sleep(60);
  }
  async function typeLine(text) {
    await focusActiveTerminal();
    await send('Input.insertText', { text });
    await sleep(80);
    await pressKey('Enter', 'Enter', 13, 0, '\r');
  }
  async function paneRowsText(sessionId) {
    return termEval(`(()=>{const p=Array.from(document.querySelectorAll('.ws-terminal__pane')).find(x=>x.dataset.sessionId===${JSON.stringify(sessionId)});return p?(p.querySelector('.xterm-rows')?.textContent ?? ''):'';})()`);
  }
  async function waitRows(sessionId, marker, ms, label) {
    try {
      return await waitFor(async () => {
        const text = await paneRowsText(sessionId);
        return text.includes(marker) ? text : false;
      }, ms, label || `rows contain ${marker}`);
    } catch (error) {
      const tail = await paneRowsText(sessionId).catch(() => '');
      throw Error(error.message + ' | tail=' + JSON.stringify(String(tail).slice(-400)));
    }
  }
  async function close() {
    try { ws.close(); } catch { /* ignore */ }
  }
  return {
    send, on, topEval, termEval, waitTop, waitTerm, waitTerminalContext,
    clickTop, clickTermTestId, setTermSelect, setTermInput, setTermCheckbox,
    focusActiveTerminal, typeLine, paneRowsText, waitRows,
    get terminalContextId() { return terminalContextId; },
    set terminalContextId(value) { terminalContextId = value; },
    get contexts() { return contexts; },
    consoleEntries, exceptions, logEntries, requests, failures,
    get terminalContextCreations() { return terminalContextCreations; },
    close
  };
}

export async function cleanupBase(base) {
  try { await sleep(200); } catch { /* ignore */ }
  try { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* best-effort */ }
}

export { mkdtemp, realpath, realpathSync, tmpdir, existsSync };
