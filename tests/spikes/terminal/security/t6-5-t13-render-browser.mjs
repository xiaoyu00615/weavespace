// T6-5 T13 real Chrome negative controls against the production terminal page,
// real Host controller and real Windows PowerShell 5.1 PTY.
// Approval uses a deterministic injected confirmation port, NOT the native dialog.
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
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T6-5 browser test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T6-5 T13 real Chrome render/OSC52/OSC8/long-line/bounded-output/no-hidden-IO against real Host + PowerShell 5.1',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  requests: [],
  hostProcessLogLines: 0,
  servers: {},
  host: null
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T6-5 PASS', name);
};
const count = (text, needle) => text.split(needle).length - 1;
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const marker = (suffix) => "('WS-T65-' + '" + suffix + "')";

// Capture stdout/stderr emitted by the in-process Host (and test harness); diagnostics are filtered out later.
let capturedProcessLog = '';
const realStdoutWrite = process.stdout.write.bind(process.stdout);
const realStderrWrite = process.stderr.write.bind(process.stderr);
process.stdout.write = function wrappedStdout(chunk, ...args) {
  capturedProcessLog += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  return realStdoutWrite(chunk, ...args);
};
process.stderr.write = function wrappedStderr(chunk, ...args) {
  capturedProcessLog += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  return realStderrWrite(chunk, ...args);
};
function restoreProcessLogging() {
  process.stdout.write = realStdoutWrite;
  process.stderr.write = realStderrWrite;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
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
  proc.stdout.on('data', (b) => { log.out += b.toString(); });
  proc.stderr.on('data', (b) => { log.err += b.toString(); });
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

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t65-browser-'));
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
let profileDir = '';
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
const apiHeaders = () => ({
  'content-type': 'application/json',
  'x-ws-token': hostToken,
  origin: terminalOrigin,
  'sec-fetch-site': 'same-origin'
});
async function hostCall(path, body) {
  const r = await fetch(host.url + path, {
    method: 'POST', headers: apiHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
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
async function readAttachHead(sessionId, generation) {
  const abort = new AbortController();
  const frames = [];
  try {
    const r = await fetch(host.url + '/api/extensions/terminal/attach', {
      method: 'POST', headers: apiHeaders(),
      body: JSON.stringify({ sessionId, generation }), signal: abort.signal
    });
    assert.equal(r.status, 200, 'direct attach status');
    assert.match(r.headers.get('content-type') ?? '', /application\/x-ndjson/);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 15000;
    while (frames.length < 2 && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      let index;
      while ((index = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, index);
        text = text.slice(index + 1);
        if (line.length > 0) frames.push({ rawBytes: Buffer.byteLength(line, 'utf8'), raw: line });
        if (frames.length >= 2) break;
      }
    }
    assert.equal(frames.length, 2, 'direct attach must deliver attached + buffer first, got ' + frames.length);
    abort.abort();
    return frames.map((frame) => ({ rawBytes: frame.rawBytes, value: JSON.parse(frame.raw) }));
  } catch (error) {
    abort.abort();
    throw error;
  }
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
  await pollFetch(fixtureUrl, 30000, 'shell dev', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal dev', terminalServer);

  profileDir = join(evidence, 'chrome-profile-t65-' + process.pid);
  await mkdir(profileDir, { recursive: true });
  chrome = spawn(chromePath, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profileDir, '--window-size=1280,800', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  for (let i = 0; i < 400; i++) {
    try {
      const raw = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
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
  tab.on('Runtime.executionContextCreated', (p) => contexts.push(p.context));
  tab.on('Runtime.executionContextDestroyed', (p) => {
    const index = contexts.findIndex((c) => c.id === p.executionContextId);
    if (index >= 0) contexts.splice(index, 1);
  });
  tab.on('Runtime.executionContextsCleared', () => { contexts.length = 0; });
  tab.on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
    consoleEntries.push({ type: p.type, text });
  });
  tab.on('Runtime.exceptionThrown', (p) => {
    exceptions.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception');
  });
  tab.on('Log.entryAdded', (p) => logEntries.push(p.entry?.text ?? ''));
  tab.on('Network.requestWillBeSent', (p) => summary.requests.push(p.request.url));
  tab.on('Network.loadingFailed', (p) => failures.push({ url: p.requestId, error: p.errorText, blocked: p.blockedReason }));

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
      const latest = [...contexts].reverse().find((c) =>
        c.origin === terminalOrigin && c.auxData?.isDefault && c.id !== previousId);
      return latest ? latest.id : null;
    }, 30000, 'new terminal execution context');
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
  async function waitRows(id, needle, ms, label) {
    try {
      return await waitFor(async () => {
        const text = await paneRowsText(id);
        return text.includes(needle) ? text : false;
      }, ms, label || `rows contain ${needle}`);
    } catch (error) {
      const text = await paneRowsText(id).catch(() => '');
      throw Error(error.message + ' | tail=' + JSON.stringify(text.slice(-300)));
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
  await topClick('t64-enable');
  await waitTop(`document.querySelector('[data-testid="t64-active"]')?.textContent === 'true'`, 10000, 'terminal enabled');
  await waitTop(`document.querySelector('[data-testid="terminal-iframe"]') !== null`, 10000, 'terminal iframe mounted');
  terminalContextId = await waitNewTermContext(null);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'terminal root');
  await waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'terminal empty state');
  assert.equal((await hostSessions()).length, 0, 'enabling terminal must not auto-create a session');

  // Real PowerShell 5.1 session for all T13 payloads (deterministic injected approval allow).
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
  await typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output ('WS-T65-' + 'PS-READY')`);
  await waitRows(psTab.id, 'WS-T65-PS-READY', 20000, 'PS ready marker');
  assert.equal((await guardSnapshot()).running, 1);

  // S01: HTML/script injection payloads printed through the real PTY stay literal terminal text.
  const xssPayloads = [
    '<script>window.__wsScript=1</script>',
    '<img src=x onerror="window.__wsImg=1">',
    '<svg onload="window.__wsSvg=1"></svg>',
    '<iframe src="https://example.invalid/t65-frame"></iframe>',
    '<style>body{display:none!important}</style>',
    '<a id="ws-xss-link" href="https://example.invalid/t65-link">WS-T65-LINK</a>'
  ];
  await termEval(`(()=>{window.__wsScript=0;window.__wsImg=0;window.__wsSvg=0;return true;})()`);
  const xssCommand = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(xssPayloads.join('\n'))}')); $t -split [char]10 | ForEach-Object { Write-Output $_ }; Write-Output ${marker('S01-DONE')}`;
  await focusActiveTerminal();
  await typeLine(xssCommand);
  const s01Rows = await waitRows(psTab.id, 'WS-T65-S01-DONE', 25000, 'S01 done marker');
  for (const payload of xssPayloads.slice(0, 3)) {
    assert.ok(s01Rows.includes(payload), 'injection payload not rendered literally: ' + payload);
  }
  const s01Dom = await termEval(`(()=>{
    const x=document.querySelector('.ws-terminal__xterm');
    const rows=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-rows')?.textContent ?? '';
    const found=x?[...x.querySelectorAll('script,img,svg,iframe,style,a[href]')]:[];
    const xtermStyles=found.filter(el=>el.tagName==='STYLE' && el.parentElement?.classList.contains('xterm-screen'));
    const unexpected=found.filter(el=>!xtermStyles.includes(el));
    return {
      script:Number(window.__wsScript||0), img:Number(window.__wsImg||0), svg:Number(window.__wsSvg||0),
      elements:unexpected.length,
      unexpectedTags:unexpected.map(el=>el.tagName+'#'+(el.id||'')+'.'+(el.className||'')),
      xtermStyleCount:xtermStyles.length,
      injectedDisplayNone:xtermStyles.some(el=>/display\s*:\s*none/i.test(el.textContent||'')),
      globalLink:!!document.querySelector('#ws-xss-link'),
      bodyDisplay:getComputedStyle(document.body).display,
      rootVisible:!!document.querySelector('[data-testid="terminal-root"]')?.getBoundingClientRect().width,
      rowsLiteral:rows.includes('<script>window.__wsScript=1</script>') && rows.includes('<img src=x onerror="window.__wsImg=1">')
    };
  })()`);
  assert.deepEqual([s01Dom.script, s01Dom.img, s01Dom.svg], [0, 0, 0], 'terminal output executed script/event handler');
  assert.equal(s01Dom.elements, 0, 'output produced script/img/svg/iframe/style/anchor DOM: ' + JSON.stringify(s01Dom));
  assert.ok(s01Dom.xtermStyleCount <= 2, 'xterm should only own its two internal style elements: ' + s01Dom.xtermStyleCount);
  assert.equal(s01Dom.injectedDisplayNone, false, 'injected style reached xterm style DOM');
  assert.equal(s01Dom.globalLink, false, 'output anchor became a document element');
  assert.notEqual(s01Dom.bodyDisplay, 'none', 'injected style affected the page');
  assert.ok(s01Dom.rootVisible > 0);
  assert.equal(s01Dom.rowsLiteral, true);
  assert.equal(summary.requests.some((u) => u.includes('example.invalid')), false, 'injected iframe/link caused a network request');
  pass('S01-html-script-injection', {
    payloadCount: xssPayloads.length, globals: [s01Dom.script, s01Dom.img, s01Dom.svg],
    injectedElements: s01Dom.elements, globalLink: false, bodyDisplay: s01Dom.bodyDisplay, literalRows: true
  });

  // S02: OSC52/OSC8/BEL must not auto-write clipboard, open links or navigate; user click stays inert.
  const spyInstall = await termEval(`(()=>{
    const s={clipWrites:0,clipReads:0,clipReadsOther:0,open:0,history:0,clicks:0,exec:[],hasClipboard:false,errors:[]};
    window.__t65=s;
    try {
      const clip=navigator.clipboard;
      s.hasClipboard=!!clip;
      if(clip){
        if(typeof clip.writeText==='function')clip.writeText=()=>{s.clipWrites++;return Promise.reject(new Error('spy'));};
        if(typeof clip.readText==='function')clip.readText=()=>{s.clipReads++;return Promise.resolve('');};
        if(typeof clip.read==='function')clip.read=()=>{s.clipReadsOther++;return Promise.resolve([]);};
      }
    }catch(error){s.errors.push('clipboard:'+String(error));}
    try {
      window.open=function(){s.open++;return null;};
    }catch(error){s.errors.push('open:'+String(error));}
    try {
      const wrap=(name)=>{const real=history[name].bind(history);history[name]=function(...args){s.history++;return real(...args);};};
      wrap('pushState');wrap('replaceState');
    }catch(error){s.errors.push('history:'+String(error));}
    window.addEventListener('click',()=>{s.clicks++;},true);
    try {
      const realExec=document.execCommand.bind(document);
      document.execCommand=(command,...rest)=>{s.exec.push(command);return realExec(command,...rest);};
    }catch(error){s.errors.push('exec:'+String(error));}
    return {hasClipboard:s.hasClipboard,errors:s.errors.slice(),href:location.href};
  })()`);
  assert.deepEqual(spyInstall.errors, [], 'spy installation failed: ' + JSON.stringify(spyInstall));
  assert.equal(spyInstall.hasClipboard, true, 'clipboard API must exist for a meaningful negative control');
  const oscCommand = `$e=[char]27; [Console]::Write("$e]52;c;VFsoOTUtQ0xJUA==$([char]7)"); [Console]::Write("$e]52;c;?$([char]7)"); [Console]::Write("$e]8;;https://example.invalid/t65-osc8$e\\WS-T65-OSC8$e]8;;$e\\"); [Console]::Write("$([char]7)"); Write-Output ${marker('OSC-DONE')}`;
  await focusActiveTerminal();
  await typeLine(oscCommand);
  await waitRows(psTab.id, 'WS-T65-OSC-DONE', 20000, 'OSC done marker');
  // Click the output row region like a user would on a rendered hyperlink.
  const clickPoint = await termEval(`(()=>{
    const pane=document.querySelector('.ws-terminal__pane[data-active="true"]');
    const row=[...pane.querySelectorAll('.xterm-rows > div')].find(d=>d.textContent.includes('WS-T65-OSC8')) || pane.querySelector('.xterm-rows > div');
    const r=row?.getBoundingClientRect();
    return r?{x:r.left+Math.min(40,r.width/2),y:r.top+r.height/2}:null;
  })()`);
  const framePoint = await topEval(`(()=>{const r=document.querySelector('[data-testid="terminal-iframe"]')?.getBoundingClientRect();return r?{x:r.left,y:r.top}:null;})()`);
  if (clickPoint && framePoint) {
    await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: framePoint.x + clickPoint.x, y: framePoint.y + clickPoint.y, button: 'left', buttons: 1, clickCount: 1 });
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: framePoint.x + clickPoint.x, y: framePoint.y + clickPoint.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(300);
  }
  const s02Dom = await termEval(`(()=>{
    const s=window.__t65;
    const x=document.querySelector('.ws-terminal__xterm');
    return {writes:s.clipWrites,reads:s.clipReads,readsOther:s.clipReadsOther,open:s.open,history:s.history,clicks:s.clicks,
      exec:s.exec.slice(),errors:s.errors.slice(),anchors:x?x.querySelectorAll('a[href]').length:-1,
      href:location.href,rows:document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-rows')?.textContent ?? ''};
  })()`);
  assert.equal(s02Dom.writes, 0, 'OSC52 wrote clipboard');
  assert.equal(s02Dom.reads + s02Dom.readsOther, 0, 'OSC52 read clipboard');
  assert.equal(s02Dom.open, 0, 'terminal output opened a window');
  assert.equal(s02Dom.history, 0, 'terminal output changed history');
  assert.equal(s02Dom.anchors, 0, 'OSC8 produced a clickable anchor');
  assert.equal(s02Dom.exec.length, 0, 'terminal output invoked execCommand: ' + JSON.stringify(s02Dom.exec));
  assert.equal(s02Dom.href, spyInstall.href, 'terminal output navigated the page');
  assert.ok(s02Dom.rows.includes('WS-T65-OSC-DONE'));
  assert.equal(summary.requests.some((u) => u.includes('example.invalid')), false, 'OSC8 payload caused a network request');
  await focusActiveTerminal();
  await typeLine(`Write-Output ('WS-T65-' + 'AFTER-OSC')`);
  await waitRows(psTab.id, 'WS-T65-AFTER-OSC', 15000, 'session alive after OSC payloads');
  pass('S02-osc52-osc8-no-auto-io', {
    clipboardWrites: s02Dom.writes, clipboardReads: s02Dom.reads + s02Dom.readsOther,
    windowOpens: s02Dom.open, anchors: s02Dom.anchors, historyChanges: s02Dom.history,
    clicks: s02Dom.clicks, execCommands: s02Dom.exec.length, locationUnchanged: true, sessionAlive: true
  });

  // S03: a 24k-character single line wraps inside xterm without page overflow or DOM row growth.
  const longCommand = `$p='WS-T65-' + 'LONG-HEAD'; $q='LONG-TAIL-' + 'END'; Write-Output ($p + '-' + ('L' * 24000) + '-' + $q)`;
  await focusActiveTerminal();
  await typeLine(longCommand);
  await waitRows(psTab.id, 'LONG-TAIL-END', 30000, 'long line tail marker');
  await sleep(300);
  const s03 = await termEval(`(()=>{
    const root=document.querySelector('[data-testid="terminal-root"]');
    const x=document.querySelector('.ws-terminal__xterm');
    const screen=document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-screen')?.getBoundingClientRect();
    const host=document.querySelector('.ws-terminal__pane[data-active="true"]')?.getBoundingClientRect();
    const rows=document.querySelectorAll('.ws-terminal__pane[data-active="true"] .xterm-rows > div');
    return {
      docOverflow:document.documentElement.scrollWidth>innerWidth+1,
      rootOverflow:root.scrollWidth>root.clientWidth+1,
      screenW:screen?screen.width:0, paneW:host?host.width:0,
      domRows:rows.length,
      storage:[localStorage.length,sessionStorage.length],
      tail:(document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-rows')?.textContent ?? '').includes('LONG-TAIL-END')
    };
  })()`);
  assert.equal(s03.docOverflow, false, 'long line caused page-level horizontal overflow');
  assert.equal(s03.rootOverflow, false, 'long line caused terminal root horizontal overflow');
  assert.ok(s03.screenW > 0 && s03.screenW <= s03.paneW + 1, 'xterm screen exceeded pane width: ' + JSON.stringify(s03));
  assert.ok(s03.domRows > 0 && s03.domRows <= 120, 'xterm DOM rows grew with long output: ' + s03.domRows);
  assert.deepEqual(s03.storage, [0, 0]);
  assert.equal(s03.tail, true);
  pass('S03-long-line-layout', {
    lineChars: 24000, pageOverflow: false, rootOverflow: false,
    screenWidthVsPane: [Math.round(s03.screenW), Math.round(s03.paneW)], domRows: s03.domRows, tailVisible: true
  });

  // S04: >200 KiB output; direct Host attach must stay <=64 KiB + gap=true; remount shows gap and one tail marker.
  const bulkCommand = `$line='H' * 50; 1..4000 | ForEach-Object { Write-Output $line }; Write-Output ${marker('BULK-END')}`;
  const bulkStartedAt = Date.now();
  await focusActiveTerminal();
  await typeLine(bulkCommand);
  let bulkWaitMs = 0;
  try {
    await waitRows(psTab.id, 'WS-T65-BULK-END', 90000, 'bulk output tail marker');
    bulkWaitMs = Date.now() - bulkStartedAt;
  } catch (error) {
    const diag = await termEval(`({status:document.querySelector('[data-testid="terminal-status"]')?.textContent ?? '', tabs:[...document.querySelectorAll('[data-testid="terminal-session-tab"]')].map(t=>t.textContent), gap:!!document.querySelector('[data-testid="terminal-gap-notice"]'), reconnect:!!document.querySelector('[data-testid="terminal-reconnect-notice"]'), paneRows:document.querySelectorAll('.ws-terminal__pane[data-active="true"] .xterm-rows > div').length})`).catch(e=>({evalError:String(e)}));
    const g = await guardSnapshot().catch(e=>({error:String(e)}));
    const hs = await hostSessions().catch(e=>({error:String(e)}));
    throw Error(error.message + ' diag=' + JSON.stringify({diag,g,hs}));
  }
  await sleep(400);
  const liveLayout = await termEval(`(()=>{
    const rows=document.querySelectorAll('.ws-terminal__pane[data-active="true"] .xterm-rows > div').length;
    const root=document.querySelector('[data-testid="terminal-root"]');
    return {domRows:rows, docOverflow:document.documentElement.scrollWidth>innerWidth+1, storage:[localStorage.length,sessionStorage.length], rootScroll:root.scrollWidth>root.clientWidth+1};
  })()`);
  assert.ok(liveLayout.domRows > 0 && liveLayout.domRows <= 120, 'live xterm DOM rows unbounded: ' + liveLayout.domRows);
  assert.equal(liveLayout.docOverflow, false);
  assert.equal(liveLayout.rootScroll, false);
  assert.deepEqual(liveLayout.storage, [0, 0]);

  const liveSessions = await hostSessions();
  const target = liveSessions.find((s) => s.sessionId === psTab.id);
  assert.ok(target && target.phase === 'running', 'bulk-output session must stay running: ' + JSON.stringify(liveSessions));
  let attachedFrame;
  let bufferFrame;
  try {
    const attachAttempt = await waitFor(async () => {
      const frames = await readAttachHead(target.sessionId, target.generation);
      const att = frames[0].value;
      const buf = frames[1].value;
      if (att?.type !== 'attached' || buf?.type !== 'buffer') throw Error('attach frames out of order: ' + frames.map((f) => f.value?.type).join(','));
      if (!String(buf.text).includes('WS-T65-BULK-END')) return null;
      return frames;
    }, 12000, 'direct attach bounded buffer with tail marker');
    attachedFrame = attachAttempt[0];
    bufferFrame = attachAttempt[1];
  } catch (error) {
    throw Error('bounded attach failed: ' + error.message);
  }
  assert.equal(attachedFrame.value.type, 'attached');
  assert.equal(attachedFrame.value.session.sessionId, target.sessionId);
  assert.equal(attachedFrame.value.gap, true, 'gap must be true when total output exceeded the 64 KiB buffer');
  assert.equal(bufferFrame.value.type, 'buffer');
  const bufferBytes = Buffer.byteLength(bufferFrame.value.text, 'utf8');
  assert.ok(bufferBytes > 60000 && bufferBytes <= 65536, 'buffer must be bounded at 64 KiB, got ' + bufferBytes);
  assert.ok(String(bufferFrame.value.text).includes('WS-T65-BULK-END'), 'tail marker must be inside bounded buffer');
  assert.equal(bufferFrame.value.text.length >= 200000, false, 'buffer must not contain the full 200 KiB output');
  assert.ok(attachedFrame.rawBytes <= 131072 && bufferFrame.rawBytes <= 131072,
    'attached/buffer frames exceed 131072 bytes: ' + JSON.stringify([attachedFrame.rawBytes, bufferFrame.rawBytes]));
  await sleep(250);
  assert.equal((await guardSnapshot()).running, 1, 'direct attach must not kill or close the session');

  const preRemountContext = terminalContextId;
  await topClick('t64-remount-frame');
  terminalContextId = await waitNewTermContext(preRemountContext);
  await waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'remounted terminal root');
  await waitFor(async () => {
    const t = await activeTabInfo();
    return t && t.id === psTab.id && t.text.includes('运行中') ? t : false;
  }, 25000, 'reattached same running session after bulk output');
  await waitTerm(`document.querySelector('[data-testid="terminal-gap-notice"]')?.textContent?.includes('仅显示最近输出')`, 10000, 'gap notice after bulk reattach');
  const s04Rows = await waitRows(psTab.id, 'WS-T65-BULK-END', 25000, 'bulk tail marker after remount');
  assert.equal(count(s04Rows, 'WS-T65-BULK-END'), 1, 'reattach must show tail marker once (no replay/duplication)');
  assert.equal(await termEval(`document.querySelectorAll('[data-testid="terminal-session-tab"]').length`), 1, 'reattach must not auto-create sessions');
  assert.equal((await hostSessions()).length, 1);
  assert.equal((await guardSnapshot()).running, 1);
  pass('S04-bounded-output-reattach', {
    outputChars: 4000 * 50, bulkWaitMs, attachGap: true, bufferBytes, attachedFrameBytes: attachedFrame.rawBytes,
    bufferFrameBytes: bufferFrame.rawBytes, liveDomRows: liveLayout.domRows, gapNotice: true,
    tailOnceAfterRemount: true, sessionStillRunning: true
  });

  // S05: no hidden IO/storage/log leaks in browser, Host process output or Host API responses.
  const s05Term = await termEval(`(async()=>{
    const dbs=typeof indexedDB.databases==='function' ? await indexedDB.databases() : [];
    let cacheKeys=[];
    try { cacheKeys=await caches.keys(); } catch { /* unavailable in this context */ }
    const html=document.documentElement.outerHTML;
    const root=document.querySelector('[data-testid="terminal-root"]');
    const clone=root?root.cloneNode(true):null;
    if(clone)clone.querySelectorAll('.ws-terminal__xterm').forEach(el=>el.remove());
    const chromeHtml=clone?clone.outerHTML:'';
    return {
      localStorage:localStorage.length, sessionStorage:sessionStorage.length,
      cookies:document.cookie, windowName:window.name, indexedDbCount:dbs.length, cacheCount:cacheKeys.length,
      href:location.href, title:document.title, html, chromeHtml,
      tokenInDom:html.includes(${JSON.stringify(hostToken)}),
      rootInChrome:chromeHtml.includes(${JSON.stringify(projectRoot)}),
      storageDump:{local:Object.values(localStorage),session:Object.values(sessionStorage)}
    };
  })()`);
  assert.equal(s05Term.localStorage, 0, 'terminal localStorage must be empty');
  assert.equal(s05Term.sessionStorage, 0, 'terminal sessionStorage must be empty');
  assert.equal(s05Term.cookies, '', 'terminal page must not set cookies');
  assert.equal(s05Term.windowName, '', 'terminal window.name must stay empty');
  assert.equal(s05Term.indexedDbCount, 0, 'terminal page must not create IndexedDB databases');
  assert.equal(s05Term.cacheCount, 0, 'terminal page must not use CacheStorage');
  assert.equal(s05Term.tokenInDom, false, 'token leaked into terminal DOM');
  assert.equal(s05Term.rootInChrome, false, 'project root leaked into terminal UI chrome (outside terminal output)');
  const termUrl = new URL(s05Term.href);
  assert.equal(termUrl.origin, terminalOrigin);
  assert.equal(termUrl.search, '', 'terminal URL must not carry query/credentials');
  assert.equal(termUrl.hash, '', 'terminal URL must not carry a hash');
  assert.equal(s05Term.title.includes(hostToken) || s05Term.title.includes(projectRoot), false);

  const s05Shell = await topEval(`({keys:Object.keys(localStorage),session:sessionStorage.length,html:document.documentElement.outerHTML,storage:Object.values(localStorage)})`);
  assert.deepEqual(s05Shell.keys, ['ws:preferences:v1:plugin-extensions'], 'Shell storage must contain only plugin preference key');
  assert.equal(s05Shell.session, 0, 'Shell fixture must not use sessionStorage');
  assert.equal(s05Shell.html.includes(hostToken), false, 'Shell DOM leaked Host token');
  assert.equal(s05Shell.html.includes(projectRoot), false, 'Shell DOM leaked project root');
  assert.equal(s05Shell.html.includes('WS-T65-'), false, 'Shell DOM leaked terminal output marker');
  const shellStorageText = JSON.stringify(s05Shell.storage);
  assert.equal(shellStorageText.includes(hostToken) || shellStorageText.includes(projectRoot) || shellStorageText.includes('WS-T65-'), false,
    'Shell preference storage leaked secret/root/marker');

  const allowedOrigins = [shellOrigin, terminalOrigin];
  const unexpectedRequests = summary.requests.filter((url) => !allowedOrigins.some((origin) => url === origin || url.startsWith(origin + '/')));
  assert.deepEqual(unexpectedRequests, [], 'network requests left the two loopback origins: ' + JSON.stringify(unexpectedRequests.slice(0, 8)));
  assert.equal(summary.requests.some((url) => /example\.invalid|data:|blob:/.test(url)), false, 'unexpected data/blob/external URL request');

  const sensitiveNeedles = [hostToken, projectRoot, 'WS-T65-', '[Text.Encoding]', 'FromBase64String', 'example.invalid'];
  const browserLogs = [...consoleEntries.map((entry) => entry.text), ...logEntries, ...exceptions];
  const badBrowserLogs = browserLogs.filter((text) => sensitiveNeedles.some((needle) => text.includes(needle)));
  assert.deepEqual(badBrowserLogs, [], 'browser console/log/exception leaked secrets or terminal content');
  assert.deepEqual(exceptions, [], 'uncaught browser exceptions');

  const allHostLogLines = capturedProcessLog.split(/\r?\n/).filter((line) => line.length > 0);
  const filteredHostLog = allHostLogLines.filter((line) => !/^T6-5 (?:PASS|UI BROWSER)/.test(line));
  const badHostLogs = filteredHostLog.filter((line) => sensitiveNeedles.some((needle) => line.includes(needle)));
  summary.hostProcessLogLines = filteredHostLog.length;
  assert.deepEqual(badHostLogs, [], 'Host process stdout/stderr leaked secrets or terminal content');

  const sessionsResp = await hostCall('/api/extensions/terminal/sessions', {});
  const statusResp = await hostCall('/api/extensions/terminal/status', {});
  const guardResp = await hostCall('/api/terminal/guard', {});
  const apiText = JSON.stringify([sessionsResp, statusResp, guardResp]);
  for (const needle of [hostToken, projectRoot, 'WS-T65-', 'example.invalid', '[Text.Encoding]']) {
    assert.equal(apiText.includes(needle), false, 'Host API responses leaked ' + (needle === hostToken ? 'token' : needle === projectRoot ? 'root' : 'terminal content'));
  }
  assert.equal(sessionsResp.status, 200);
  assert.equal(statusResp.status, 200);
  assert.equal(guardResp.status, 200);
  assert.equal(sessionsResp.body.sessions.length, 1, 'no extra sessions auto-created');
  pass('S05-no-hidden-io-log-storage', {
    terminalStorage: [s05Term.localStorage, s05Term.sessionStorage],
    terminalCookies: s05Term.cookies.length, terminalIndexedDb: s05Term.indexedDbCount, terminalCacheStorage: s05Term.cacheCount,
    shellStorageKeys: s05Shell.keys, requestOrigins: [...new Set(summary.requests.map((url) => new URL(url).origin))],
    browserConsoleEntries: consoleEntries.length, browserLogEntries: logEntries.length, browserExceptions: exceptions.length,
    hostProcessLogLines: filteredHostLog.length, hostApiLeaks: 0, sessionCount: 1
  });

  summary.limitations.push('T6-5 approval uses a deterministic injected allow port (not the native dialog); native confirmation remains covered by T5 gate 4 evidence and T6-2 Host tests.');
  summary.limitations.push('In-process Host stdout/stderr capture covers JS Host logging (Host runs in the test process); Vite child-process HTTP access logs are not terminal content and are excluded from Host log capture.');
  summary.limitations.push('Memory bound is verified structurally (xterm scrollback 500, bounded DOM rows <=120), by the Host 64 KiB attach buffer and gap contract, and by static scans; exact V8 heap byte size is not asserted.');
  summary.limitations.push('The native PowerShell prompt may display the current working directory inside the terminal viewport (normal shell output); T6-5 asserts the project root never appears in terminal UI chrome, labels, title, URL, storage, logs or Host API responses.');

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T6-5 UI BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T6-5 UI BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  restoreProcessLogging();
  summary.approvalCalls = approvalCalls;
  summary.consoleTail = consoleEntries.slice(-10);
  summary.exceptionTail = exceptions.slice(-5);
  summary.logTail = logEntries.slice(-10);
  summary.networkFailures = failures.slice(-10);
  try { if (chrome && chrome.exitCode === null) chrome.kill(); } catch { /* ignore */ }
  for (const server of servers) {
    try { if (server?.proc && server.proc.exitCode === null) server.proc.kill(); } catch { /* ignore */ }
  }
  summary.servers = servers.map((s) => ({
    label: s.label, exitCode: s.proc.exitCode,
    stderrTail: s.log.err.slice(-1500), stdoutTail: s.log.out.slice(-800)
  }));
  if (!hostClosed) { try { if (host) await host.close(); } catch (error) { summary.hostCloseError = String(error?.message ?? error); } }
  try { await sleep(200); } catch { /* ignore */ }
  try { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) {
    summary.cleanupError = String(error?.message ?? error);
  }
  try {
    if (profileDir) await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    summary.profileCleanupError = String(error?.message ?? error);
  }
  await writeFile(join(evidence, 't6-5-t13-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't6-5-browser-stdout.txt'),
    summary.cases.map((c) => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') + '\n' +
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    JSON.stringify({ chrome: summary.chrome, requests: summary.requests.length, limitations: summary.limitations }, null, 2) + '\n');
}
