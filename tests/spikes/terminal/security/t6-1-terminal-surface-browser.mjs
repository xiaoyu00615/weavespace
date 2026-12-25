// T6-1 real Chrome negative controls for the production terminal frame/header contract.
// Starts real Shell and terminal Vite dev/preview servers, then drives headless Chrome over CDP.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const evidence = process.env.SPIKE_EVIDENCE;
const chromePath = process.env.SPIKE_CHROME;
if (!evidence || !chromePath) throw Error('SPIKE_EVIDENCE and SPIKE_CHROME are required');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T6-1 production TerminalFrame + Vite dev/preview security headers; real Chrome CDP',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  headers: {},
  chrome: null,
  servers: {}
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T6-1 PASS', name);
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

async function pollFetch(url, ms, label, process) {
  const end = Date.now() + ms;
  let last = 'not-probed';
  while (Date.now() < end) {
    if (process?.exitCode !== null && process?.exitCode !== undefined) throw Error(label + ' exited ' + process.exitCode + '\n' + label);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
      last = 'http-' + r.status;
      await r.arrayBuffer();
      if (r.status >= 200 && r.status < 500) return;
    } catch (e) { last = String(e?.message ?? e); }
    await sleep(120);
  }
  throw Error('timeout waiting for ' + label + ' (' + last + ')');
}

function startVite(label, appDir, port, extraEnv, preview = false) {
  const vite = join(root, appDir, 'node_modules/vite/bin/vite.js');
  assert.ok(existsSync(vite), appDir + ' dependencies missing');
  const proc = spawn(process.execPath, [vite, ...(preview ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: join(root, appDir), env: cleanEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  const log = { out: '', err: '' };
  proc.stdout.on('data', b => { log.out += b.toString(); });
  proc.stderr.on('data', b => { log.err += b.toString(); });
  return { label, proc, log, url: 'http://127.0.0.1:' + port };
}

async function readResponse(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  const text = await r.text();
  const headers = {};
  for (const [k, v] of r.headers.entries()) headers[k.toLowerCase()] = v;
  return { status: r.status, headers, text };
}

function assertTerminalHeaders(headers, shellOrigin, label) {
  assert.equal(headers['content-security-policy'],
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors " + shellOrigin, label + ' CSP');
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', label);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', label);
  assert.equal(headers['x-content-type-options'], 'nosniff', label);
  assert.equal(headers['referrer-policy'], 'no-referrer', label);
  assert.equal(headers['cache-control'], 'no-store', label);
  assert.equal(headers['x-frame-options'], undefined, label + ' must not set X-Frame-Options');
  assert.equal(headers['access-control-allow-origin'], undefined, label + ' must not set ACAO');
}
function assertShellHeaders(headers, terminalOrigin, label) {
  assert.equal(headers['x-frame-options'], 'DENY', label + ' XFO');
  assert.equal(headers['content-security-policy'],
    terminalOrigin ? "frame-ancestors 'none'; frame-src " + terminalOrigin : "frame-ancestors 'none'; frame-src 'none'", label + ' CSP');
}

const servers = [];
let chrome = null;
let evilServer = null;
let evilOrigin = null;
const evilLog = [];

try {
  const sDev = await freePort(), tDev = await freePort();
  const sPreview = await freePort(), tPreview = await freePort();
  const sDisabled = await freePort();
  const devShellOrigin = 'http://127.0.0.1:' + sDev;
  const devTerminalOrigin = 'http://127.0.0.1:' + tDev;
  const previewShellOrigin = 'http://127.0.0.1:' + sPreview;
  const previewTerminalOrigin = 'http://127.0.0.1:' + tPreview;
  const disabledShellOrigin = 'http://127.0.0.1:' + sDisabled;
  const deadHost = 'http://127.0.0.1:9';

  const shellDev = startVite('shell-dev', 'apps/shell', sDev, {
    WS_SHELL_ORIGIN: devShellOrigin, WS_TERMINAL_ORIGIN: devTerminalOrigin, WS_API_TARGET: deadHost
  });
  const terminalDev = startVite('terminal-dev', 'apps/terminal', tDev, {
    WS_SHELL_ORIGIN: devShellOrigin, WS_API_TARGET: deadHost
  });
  const shellDisabled = startVite('shell-disabled', 'apps/shell', sDisabled, {
    WS_SHELL_ORIGIN: disabledShellOrigin, WS_API_TARGET: deadHost
  });
  servers.push(shellDev, terminalDev, shellDisabled);
  await pollFetch(devShellOrigin + '/test-fixtures/t6-1-terminal-frame.html', 30000, 'shell dev', shellDev.proc);
  await pollFetch(devTerminalOrigin + '/', 30000, 'terminal dev', terminalDev.proc);
  await pollFetch(disabledShellOrigin + '/test-fixtures/t6-1-terminal-frame.html', 30000, 'shell disabled', shellDisabled.proc);

  const shellPreview = startVite('shell-preview', 'apps/shell', sPreview, {
    WS_SHELL_ORIGIN: previewShellOrigin, WS_TERMINAL_ORIGIN: previewTerminalOrigin, WS_API_TARGET: deadHost
  }, true);
  const terminalPreview = startVite('terminal-preview', 'apps/terminal', tPreview, {
    WS_SHELL_ORIGIN: previewShellOrigin, WS_API_TARGET: deadHost
  }, true);
  servers.push(shellPreview, terminalPreview);
  await pollFetch(previewShellOrigin + '/', 30000, 'shell preview', shellPreview.proc);
  await pollFetch(previewTerminalOrigin + '/', 30000, 'terminal preview', terminalPreview.proc);

  // A. Exact headers and asset policy (dev + preview).
  summary.headers['dev.terminal'] = (await readResponse(devTerminalOrigin + '/')).headers;
  summary.headers['dev.shell'] = (await readResponse(devShellOrigin + '/test-fixtures/t6-1-terminal-frame.html')).headers;
  summary.headers['preview.terminal'] = (await readResponse(previewTerminalOrigin + '/')).headers;
  summary.headers['preview.shell'] = (await readResponse(previewShellOrigin + '/')).headers;
  assertTerminalHeaders(summary.headers['dev.terminal'], devShellOrigin, 'dev terminal');
  assertShellHeaders(summary.headers['dev.shell'], devTerminalOrigin, 'dev shell');
  assertTerminalHeaders(summary.headers['preview.terminal'], previewShellOrigin, 'preview terminal');
  assertShellHeaders(summary.headers['preview.shell'], previewTerminalOrigin, 'preview shell');

  const devTerminalHtml = (await readResponse(devTerminalOrigin + '/')).text;
  assert.doesNotMatch(devTerminalHtml, /<script(?![^>]*\bsrc=)[^>]*>/i, 'terminal dev HTML must not have inline scripts');
  assert.doesNotMatch(devTerminalHtml, /<style[\s>]/i, 'terminal dev HTML must not have inline style');
  assert.doesNotMatch(devTerminalHtml, /https?:\/\//i, 'terminal dev HTML must not reference remote URLs');
  assert.match(devTerminalHtml, /<script type="module" src="\/src\/main\.tsx"><\/script>/);

  const devShellHtml = (await readResponse(devShellOrigin + '/test-fixtures/t6-1-terminal-frame.html')).text;
  assert.ok(devShellHtml.includes('<meta name="ws-terminal-origin" content="' + devTerminalOrigin + '" />'),
    'dev Shell HTML missing trusted terminal origin meta');
  const previewShellHtml = (await readResponse(previewShellOrigin + '/')).text;
  assert.ok(previewShellHtml.includes('<meta name="ws-terminal-origin" content="' + previewTerminalOrigin + '" />'),
    'preview Shell HTML missing runtime terminal origin meta');
  const disabledShellHtml = (await readResponse(disabledShellOrigin + '/test-fixtures/t6-1-terminal-frame.html')).text;
  assert.equal(disabledShellHtml.includes('ws-terminal-origin'), false, 'disabled Shell must not expose terminal meta');
  pass('headers-and-meta-dev-preview', {
    devTerminalOracle: 'exact', previewTerminalOracle: 'exact', shellXfo: 'DENY',
    devTerminalHasInlineScript: false, previewMetaInjectedAtRuntime: true
  });

  // Untrusted embedding origin (only serves a page framing the terminal origin).
  evilServer = http.createServer((req, res) => {
    evilLog.push({ url: req.url, method: req.method });
    if (req.url === '/evil') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html><body><iframe id="evil" src="' + devTerminalOrigin + '/"></iframe></body></html>');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  const evilPort = await freePort();
  await new Promise(resolve => evilServer.listen(evilPort, '127.0.0.1', resolve));
  evilOrigin = 'http://127.0.0.1:' + evilPort;

  // Headless Chrome with CDP on a random port learned from DevToolsActivePort.
  const profile = join(evidence, 'chrome-profile-' + process.pid);
  await mkdir(profile, { recursive: true });
  chrome = spawn(chromePath, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  let cdpPort = null;
  for (let i = 0; i < 400; i++) {
    try {
      const raw = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      if (/^\d+$/.test(raw)) { cdpPort = raw; break; }
    } catch {}
    if (chrome.exitCode !== null) throw Error('Chrome exited ' + chrome.exitCode);
    await sleep(100);
  }
  assert.match(cdpPort || '', /^\d+$/);
  process.env.CDP_PORT = cdpPort;
  const version = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/version')).json();
  summary.chrome = version.Browser;
  const { connect, newTab, ev, waitFor } = await import('../../../../docs/evidence/ux-02c-05-tree-interactions/cdp.mjs');

  const watch = async (tab, buckets) => {
    await tab.send('Runtime.enable'); await tab.send('Page.enable'); await tab.send('Network.enable'); await tab.send('Log.enable');
    tab.on('Runtime.executionContextCreated', p => buckets.contexts.push(p.context));
    tab.on('Runtime.consoleAPICalled', p => buckets.console.push(p));
    tab.on('Log.entryAdded', p => buckets.logs.push(p.entry));
    tab.on('Network.requestWillBeSent', p => buckets.requests.push(p.request.url));
    tab.on('Network.loadingFailed', p => buckets.failures.push(p));
  };
  const evalCtx = async (tab, contextId, expression) => {
    const r = await tab.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };

  // B. Trusted fixture embeds the real terminal skeleton in a cross-origin iframe.
  const good = await newTab('about:blank');
  const goodEvents = { contexts: [], console: [], logs: [], requests: [], failures: [] };
  await watch(good.tab, goodEvents);
  const goodUrl = devShellOrigin + '/test-fixtures/t6-1-terminal-frame.html';
  await good.tab.send('Page.navigate', { url: goodUrl });
  await waitFor(good.tab, "!!document.querySelector('[data-testid=\"terminal-iframe\"]')", 30000, 'terminal iframe');
  const iframe = await ev(good.tab, `(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');return {src:f.getAttribute('src'),title:f.title,tag:f.tagName,unsafe:document.querySelector('[data-testid="terminal-frame-unavailable"]')!==null,html:document.documentElement.outerHTML};})()`);
  assert.equal(iframe.tag, 'IFRAME');
  assert.equal(iframe.src, devTerminalOrigin + '/');
  assert.equal(iframe.title, '终端');
  assert.equal(iframe.unsafe, false);
  assert.equal(iframe.html.includes('x-ws-token'), false);
  assert.equal(/token|capability=/i.test(iframe.html), false, 'Shell fixture DOM must not carry terminal credentials');

  let terminalContext = null;
  for (let i = 0; i < 300 && !terminalContext; i++) {
    terminalContext = goodEvents.contexts.find(c => c.origin === devTerminalOrigin && c.auxData?.isDefault) ?? null;
    if (!terminalContext) await sleep(100);
  }
  assert.ok(terminalContext, 'terminal iframe execution context not observed');
  let terminalText = null;
  for (let i = 0; i < 200; i++) {
    terminalText = await evalCtx(good.tab, terminalContext.id,
      "(()=>{const r=document.querySelector('[data-testid=\"terminal-root\"]');const u=document.querySelector('[data-testid=\"terminal-unavailable\"]');return r&&u?r.textContent:null;})()").catch(() => null);
    if (terminalText) break;
    await sleep(100);
  }
  assert.ok(terminalText && terminalText.includes('终端') && !terminalText.includes('骨架'),
    'real terminal page must render its deterministic unavailable state when Host API is unreachable: ' + terminalText);

  const isolation = await ev(good.tab, `(()=>{const f=document.querySelector('[data-testid="terminal-iframe"]');let href='ok',err=null;try{href=f.contentWindow.location.href;}catch(e){err=e.name}return {docNull:f.contentDocument===null,err,href:err?null:href};})()`);
  assert.equal(isolation.docNull, true);
  assert.equal(isolation.err, 'SecurityError');
  assert.equal(isolation.href, null);

  const requestsBefore = goodEvents.requests.filter(u => u.startsWith(devTerminalOrigin)).length;
  const domBefore = await ev(good.tab, "document.querySelector('[data-testid=\"terminal-iframe\"]').outerHTML");
  await ev(good.tab, `(()=>{const w=document.querySelector('[data-testid="terminal-iframe"]').contentWindow;['write','close','interrupt','resize','create'].forEach(t=>w.postMessage({type:t,text:'x',sessionId:'x'},'*'));return true;})()`);
  await sleep(400);
  const requestsAfter = goodEvents.requests.filter(u => u.startsWith(devTerminalOrigin)).length;
  const domAfter = await ev(good.tab, "document.querySelector('[data-testid=\"terminal-iframe\"]').outerHTML");
  assert.equal(requestsAfter, requestsBefore, 'postMessage must not trigger terminal requests');
  assert.equal(domAfter, domBefore, 'postMessage must not alter the frame');
  const afterText = await evalCtx(good.tab, terminalContext.id, "document.querySelector('[data-testid=\"terminal-root\"]')?.textContent ?? null");
  assert.equal(afterText, terminalText);
  pass('trusted-shell-embeds-real-skeleton', {
    src: iframe.src, title: iframe.title, shellContentDocument: null, locationError: 'SecurityError',
    terminalContextOrigin: terminalContext.origin, rendered: terminalText.trim().slice(0, 40),
    postMessageRequestDelta: 0
  });

  // C. Untrusted origin embedding is explicitly blocked by frame-ancestors and never loads terminal scripts.
  const bad = await newTab('about:blank');
  const badEvents = { contexts: [], console: [], logs: [], requests: [], failures: [] };
  await watch(bad.tab, badEvents);
  await bad.tab.send('Page.navigate', { url: evilOrigin + '/evil' });
  const deadline = Date.now() + 15000;
  let blocked = false, frameAncestorsLog = false;
  while (Date.now() < deadline) {
    blocked = badEvents.failures.some(f => f.errorText === 'net::ERR_BLOCKED_BY_RESPONSE' || f.blockedReason === 'csp' || /BLOCKED_BY_RESPONSE/.test(String(f.errorText)));
    const text = [...badEvents.console.map(c => (c.args ?? []).map(a => a.value ?? '').join(' ')), ...badEvents.logs.map(l => l.text ?? '')].join('\n');
    frameAncestorsLog = /frame-ancestors/i.test(text);
    if (blocked || frameAncestorsLog) break;
    await sleep(120);
  }
  assert.equal(blocked, true, 'untrusted embedding did not get ERR_BLOCKED_BY_RESPONSE: ' + JSON.stringify(badEvents.failures));
  // The exact Shell CSP frame-ancestors policy was verified from the HTTP response above.
  // Chromium versions differ in whether this console diagnostic is surfaced through CDP;
  // the actual blocked navigation plus absence of terminal script requests are authoritative.
  const terminalScriptRequests = badEvents.requests.filter(u => u.startsWith(devTerminalOrigin) && /\/src\/main\.tsx/.test(u));
  assert.deepEqual(terminalScriptRequests, [], 'blocked frame must not request terminal scripts');
  const badFrames = await ev(bad.tab, "({iframeCount:document.querySelectorAll('iframe').length, hasTerminalRoot:!!document.querySelector('[data-testid=\"terminal-root\"]')})");
  assert.equal(badFrames.iframeCount, 1);
  pass('untrusted-origin-framing-blocked', {
    blockedByResponse: true, frameAncestorsPolicyVerified: true,
    blockedTerminalScriptRequests: terminalScriptRequests.length, evilPageRequests: evilLog.length
  });

  // D. Shell without terminal startup config renders the deterministic fallback, no iframe.
  const off = await newTab('about:blank');
  await watch(off.tab, { contexts: [], console: [], logs: [], requests: [], failures: [] });
  await off.tab.send('Page.navigate', { url: disabledShellOrigin + '/test-fixtures/t6-1-terminal-frame.html' });
  await waitFor(off.tab, "!!document.querySelector('[data-testid=\"terminal-frame-unavailable\"]')", 30000, 'terminal fallback');
  const fallback = await ev(off.tab, "({text:document.querySelector('[data-testid=\"terminal-frame-unavailable\"]').textContent, iframes:document.querySelectorAll('iframe').length})");
  assert.equal(fallback.iframes, 0);
  assert.match(fallback.text, /终端服务未启用/);
  pass('shell-disabled-fallback', { text: fallback.text.trim(), iframes: fallback.iframes });

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  console.log('T6-1 SURFACE PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const server of servers) {
    if (server?.proc && server.proc.exitCode === null) server.proc.kill();
  }
  if (chrome && chrome.exitCode === null) chrome.kill();
  if (evilServer) await new Promise(resolve => evilServer.close(resolve));
  summary.serverLogs = servers.map(s => ({ label: s.label, exitCode: s.proc.exitCode, stderrTail: s.log.err.slice(-1200), stdoutTail: s.log.out.slice(-600) }));
  await writeFile(join(evidence, 't6-1-surface-summary.json'), JSON.stringify(summary, null, 2));
}
