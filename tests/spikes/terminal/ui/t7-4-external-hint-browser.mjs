// T7-4 real Chrome external-change hint test.
// Fixture drives the production BottomPanelContent -> safe allowlist ->
// terminal contribution -> TerminalFrame chain with a real terminal page.
// Approval uses a deterministic injected allow port, NOT the native dialog.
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
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T7-4 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const EXTERNAL_CHANGE_HINT =
  '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。';

const summary = {
  scope: 'T7-4 external-change hint: visible in empty state and new-session panel, exact copy, no leak, no session/approval/extra requests',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: [],
  terminalOrigin: null,
  shellOrigin: null
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T7-4 UI PASS', name);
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

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t74-browser-'));
const projectRoot = join(base, 'project-a');
const storeDir = join(base, 'store');
await mkdir(projectRoot);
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
async function startHost(port) {
  const startup = createTerminalHostStartup({ terminalOrigin, storeDir, runConfirmation, pumpIntervalMs: 10 });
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

const inspected = inspectProjectRoot(projectRoot);
assert.equal(inspected.status, 'READY');
const records = [{
  projectId: 'project-a', name: '项目甲', rootDir: projectRoot,
  canonicalRoot: inspected.canonicalRoot, rootToken: inspected.rootToken,
  grantedAt: new Date().toISOString(), grantSource: 'os-dialog'
}];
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

  hostHandle = await startHost(hostPort);
  host = { url: hostHandle.url, close: () => hostHandle.close() };
  hostToken = await tokenOf();
  assert.equal(typeof hostToken, 'string');
  assert.ok(hostToken.length > 0);

  const shellServer = startVite('shell-dev', 'apps/shell', shellPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin, WS_API_TARGET: host.url
  });
  const terminalServer = startVite('terminal-dev', 'apps/terminal', terminalPort, {
    WS_SHELL_ORIGIN: shellOrigin, WS_API_TARGET: host.url, WS_TERMINAL_PORT: String(terminalPort)
  });
  servers.push(shellServer, terminalServer);
  const fixtureUrl = shellOrigin + '/test-fixtures/t7-4-external-hint.html';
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
  async function clickTestId(id) {
    const ok = await termEval(`(()=>{const el=document.querySelector('[data-testid=${JSON.stringify(id)}]');if(!el)return false;el.click();return true;})()`);
    assert.equal(ok, true, 'missing terminal element ' + id);
  }
  async function hintState(scopeSelector) {
    return termEval(`(()=>{
      const scope=${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : 'document'};
      if(!scope)return null;
      const list=[...scope.querySelectorAll('[data-testid="terminal-external-hint"]')];
      return {count:list.length,items:list.map(el=>({tag:el.tagName,role:el.getAttribute('role'),className:el.className,text:el.textContent}))};
    })()`);
  }

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Page.navigate', { url: fixtureUrl });
  await waitTop(`document.querySelector('[data-testid="t74-fixture"]')?.dataset.ready === 'true'`, 30000, 'fixture ready');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe mounted');
  terminalContextId = await waitFor(() => {
    const latest = [...contexts].reverse().find(c => c.origin === terminalOrigin && c.auxData?.isDefault);
    return latest ? latest.id : null;
  }, 30000, 'terminal execution context');
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');
  await waitTerm(`document.querySelector('[data-testid="terminal-external-hint"]') !== null`, 10000, 'external hint in empty state');

  assert.equal((await hostSessions()).length, 0, 'mounting terminal must not auto-create sessions');
  assert.equal(approvalCalls, 0, 'mounting terminal must not trigger approval');
  assert.deepEqual(await guardSnapshot(), { state: 'known', pendingApprovals: 0, starting: 0, running: 0, closing: 0 });

  const emptyHint = await hintState(null);
  assert.equal(emptyHint.count, 1, 'empty state must render one external hint');
  assert.equal(emptyHint.items[0].tag, 'P');
  assert.equal(emptyHint.items[0].role, 'note');
  assert.equal(emptyHint.items[0].className, 'ws-terminal__external-hint');
  assert.equal(emptyHint.items[0].text, EXTERNAL_CHANGE_HINT, 'empty state hint copy must be exact');
  const emptyPanel = await termEval(`document.querySelector('[data-testid="terminal-new-panel"]') !== null`);
  assert.equal(emptyPanel, false, 'new-session panel starts closed');
  const emptyStillHasBaseHints = await termEval(`(()=>{const e=document.querySelector('[data-testid="terminal-empty"]');return !!e && e.textContent.includes('暂无终端会话') && e.textContent.includes('快捷键：');})()`);
  assert.equal(emptyStillHasBaseHints, true, 'existing empty hints remain');

  // Open new-session panel: hint must appear inside the panel too; no session/approval/API mutation.
  await waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 10000, 'new button enabled');
  await sleep(350);
  const requestsBeforeOpen = summary.requests.length;
  await clickTestId('terminal-new');
  await waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel visible');
  await waitTerm(`document.querySelector('[data-testid="terminal-new-panel"] [data-testid="terminal-external-hint"]') !== null`, 5000, 'external hint inside new panel');
  await sleep(250);
  const panelHint = await hintState('[data-testid="terminal-new-panel"]');
  assert.equal(panelHint.count, 1, 'new-session panel must render one external hint');
  assert.equal(panelHint.items[0].text, EXTERNAL_CHANGE_HINT, 'new-session panel hint copy must be exact');
  assert.equal(panelHint.items[0].role, 'note');
  const allHintsOpen = await hintState(null);
  assert.equal(allHintsOpen.count, 2, 'empty state and open panel both show the hint (two identical anchors)');
  assert.deepEqual(allHintsOpen.items.map(item => item.text), [EXTERNAL_CHANGE_HINT, EXTERNAL_CHANGE_HINT]);
  const newRequestsAfterOpen = summary.requests.slice(requestsBeforeOpen).filter(url => /\/api\//.test(url));
  assert.deepEqual(newRequestsAfterOpen, [], 'opening the new-session panel must not issue API requests');
  assert.equal((await hostSessions()).length, 0, 'opening panel must not create sessions');
  assert.equal(approvalCalls, 0, 'opening panel must not trigger approval');
  assert.deepEqual(await guardSnapshot(), { state: 'known', pendingApprovals: 0, starting: 0, running: 0, closing: 0 });
  const terminalMutations = summary.requests.filter(url => /\/(create|attach|write|close)\b/.test(url));
  assert.deepEqual(terminalMutations, [], 'hint flow must not open terminal streams or sessions');

  // Audit storage/DOM/network for leaks.
  const termAudit = await termEval(`(()=>{const u=new URL(location.href);return {storage:[localStorage.length,sessionStorage.length],search:u.search,hash:u.hash,html:document.documentElement.outerHTML,text:document.body.innerText};})()`);
  assert.deepEqual(termAudit.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(termAudit.search, '');
  assert.equal(termAudit.hash, '#project=project-a');
  assert.equal(termAudit.html.includes(hostToken), false, 'terminal DOM leaked token');
  assert.equal(termAudit.html.includes(projectRoot), false, 'terminal DOM leaked project root');
  assert.equal(termAudit.text.includes(hostToken), false);
  assert.equal(termAudit.text.includes(projectRoot), false);

  const frameAudit = await topEval(`(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');return {src:f?.getAttribute('src')??null,iframes:document.querySelectorAll('iframe').length,storage:[localStorage.length,sessionStorage.length],storageValues:Object.values(localStorage).concat(Object.values(sessionStorage)),html:document.documentElement.outerHTML,url:location.href};})()`);
  assert.equal(frameAudit.iframes, 1);
  assert.equal(frameAudit.src, terminalOrigin + '/#project=project-a');
  assert.equal(frameAudit.src.includes('?'), false);
  assert.equal(frameAudit.src.includes(hostToken), false);
  assert.equal(frameAudit.url.includes(hostToken), false);
  assert.equal(frameAudit.storageValues.some(value => String(value).includes(hostToken)), false, 'Shell storage leaked token');
  assert.equal(frameAudit.storageValues.some(value => String(value).includes(projectRoot)), false, 'Shell storage leaked project root');
  assert.equal(frameAudit.html.includes(hostToken), false, 'Shell DOM leaked token');
  assert.equal(frameAudit.html.includes(projectRoot), false, 'Shell DOM leaked project root');
  assert.deepEqual(exceptions, [], 'uncaught page exceptions');
  const badConsole = [...consoleEntries.map(e => e.text), ...logEntries].filter(text =>
    text.includes(hostToken) || text.includes(projectRoot));
  assert.deepEqual(badConsole, [], 'browser console/logs leaked token or project root');
  const allowedOrigins = [terminalOrigin, shellOrigin];
  const unexpected = summary.requests.filter(url =>
    !allowedOrigins.some(origin => url === origin || url.startsWith(origin + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'unexpected external network requests');
  const secretRequests = summary.requests.filter(url => url.includes(hostToken) || url.includes(projectRoot));
  assert.deepEqual(secretRequests, [], 'requests leaked token or project root');

  pass('H01-external-hint-empty-and-new-panel', {
    emptyHint: emptyHint.items[0], panelHint: panelHint.items[0], totalHintsOpen: allHintsOpen.count,
    guard: await guardSnapshot(), sessions: 0, approvalCalls,
    requestCount: summary.requests.length, newPanelApiRequests: newRequestsAfterOpen.length,
    terminalStorage: termAudit.storage, iframeSrc: frameAudit.src,
    terminalContextCreations
  });

  summary.limitations.push('T7-4 browser test mounts the production terminal page in a Shell fixture; it verifies the static hint surface only, not a live terminal session. Real file conflict/refresh/trash behavior is covered by the Windows native integration test.');
  summary.limitations.push('Approval port is injected as a deterministic allow function; no session is created in this test so native dialog behavior is unchanged and covered by existing T5 gate 4 evidence.');
  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T7-4 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T7-4 UI BROWSER FAIL', error);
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
  await writeFile(join(evidence, 't7-4-external-hint-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't7-4-external-hint-browser-stdout.txt'),
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
