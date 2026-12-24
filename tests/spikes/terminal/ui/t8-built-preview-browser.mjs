// T8 built-artifact preview smoke (Windows x64, real Chrome): vite preview serving apps/shell/dist
// and apps/terminal/dist behind a real managed Host with terminal extension. Verifies production
// headers/CSP, terminal-origin meta injection, real Shell plugin enable, iframe mount, xterm and a CMD session.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  cleanupBase, createPageDriver, freePort, hostCall, openCdpTab, pollFetch, prepareWorkspaceFixture,
  sleep, startChrome, startRealTerminalHost, startViteServer, tokenOf, waitFor
} from './t8-integration-helpers.mjs';

const evidence = process.env.SPIKE_EVIDENCE;
const chromePath = process.env.SPIKE_CHROME;
if (!evidence || !chromePath) throw Error('SPIKE_EVIDENCE and SPIKE_CHROME are required');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T8 built-preview test requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T8 built preview H06: production dist headers/CSP/meta, real built Shell + built terminal page, enable via UI, xterm and CMD session',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T8 BUILT PREVIEW PASS', name);
};

assert.equal(existsSync(join(process.cwd(), 'apps/shell/dist/index.html')), true,
  'apps/shell/dist/index.html missing: run npm run build:shell before T8 built-preview test');
assert.equal(existsSync(join(process.cwd(), 'apps/terminal/dist/index.html')), true,
  'apps/terminal/dist/index.html missing: run npm run build:terminal before T8 built-preview test');
const shellDistHtml = await readFile(join(process.cwd(), 'apps/shell/dist/index.html'), 'utf8');

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-preview-'));
const servers = [];
let chrome = null;
let driver = null;
let running = null;

try {
  const fixture = await prepareWorkspaceFixture(base, [
    { id: 'project-a', name: '项目 A', files: { 'README.md': '# A / README\n' } }
  ]);
  const settingsDir = join(base, 'terminal-settings');
  await mkdir(settingsDir, { recursive: true });
  const projectRoot = fixture.roots['project-a'];

  let shellPort = await freePort();
  let terminalPort = await freePort();
  while (terminalPort === shellPort) terminalPort = await freePort();
  let hostPort = await freePort();
  while ([shellPort, terminalPort].includes(hostPort)) hostPort = await freePort();
  const shellOrigin = 'http://127.0.0.1:' + shellPort;
  const terminalOrigin = 'http://127.0.0.1:' + terminalPort;
  summary.shellOrigin = shellOrigin;
  summary.terminalOrigin = terminalOrigin;

  running = await startRealTerminalHost({
    port: hostPort, shellOrigin, terminalOrigin,
    workspaceDir: fixture.workspaceDir, settingsDir
  });
  const host = running.server;
  const hostToken = await tokenOf(host);

  const shellServer = startViteServer({
    label: 'shell-preview', appDir: 'apps/shell', port: shellPort, mode: 'preview',
    env: { WS_API_TARGET: host.url, WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin }
  });
  const terminalServer = startViteServer({
    label: 'terminal-preview', appDir: 'apps/terminal', port: terminalPort, mode: 'preview',
    env: { WS_API_TARGET: host.url, WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_PORT: String(terminalPort) }
  });
  servers.push(shellServer, terminalServer);
  await pollFetch(shellOrigin + '/', 30000, 'shell preview', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal preview', terminalServer);

  // H06-A: production response headers + meta (must match frozen surface contract).
  const shellRes = await fetch(shellOrigin + '/', { signal: AbortSignal.timeout(5000), redirect: 'error' });
  assert.equal(shellRes.status, 200);
  assert.equal(shellRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(shellRes.headers.get('content-security-policy'), "frame-ancestors 'none'; frame-src " + terminalOrigin);
  const shellHtml = await shellRes.text();
  assert.ok(shellHtml.includes('<meta name="ws-terminal-origin" content="' + terminalOrigin + '" />'),
    'preview Shell HTML must inject exact terminal origin meta');
  assert.equal(shellHtml.includes('x-ws-token'), false);

  const terminalRes = await fetch(terminalOrigin + '/', { signal: AbortSignal.timeout(5000), redirect: 'error' });
  assert.equal(terminalRes.status, 200);
  assert.equal(terminalRes.headers.get('x-frame-options'), null);
  assert.equal(terminalRes.headers.get('cache-control'), 'no-store');
  assert.equal(terminalRes.headers.get('content-security-policy'),
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors " + shellOrigin);
  const terminalHtml = await terminalRes.text();
  assert.equal(/<script[^>]+src=["']https?:/i.test(terminalHtml), false, 'built terminal page must not use remote scripts');
  assert.equal(shellDistHtml.includes('/src/main'), false, 'Shell dist must be built output, not dev source');

  const profileDir = join(base, 'chrome-profile');
  chrome = await startChrome({ chromePath, profileDir, initialUrl: 'about:blank' });
  summary.chrome = chrome.version.Browser;
  const target = await openCdpTab(chrome.cdpPort, 'about:blank');
  driver = await createPageDriver({ wsUrl: target.wsUrl, terminalOrigin });

  await driver.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await driver.send('Page.navigate', { url: shellOrigin + '/' });
  await driver.waitTop(`!!document.querySelector('#workbench-nav-plugins') && !!document.querySelector('#workbench-nav-projects')`, 30000, 'built Shell nav');
  await driver.waitTop(`!!document.querySelector('.tree__name') || !!document.querySelector('.project-workspace')`, 20000, 'built Shell ready');

  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'built Shell terminal catalog');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'false'`, 10000, 'built Shell terminal default off');

  // Production build has no DEV lifecycle hook; seed a normal verified-workspace recovery record then reload.
  const stateRes = await fetch(host.url + '/api/workspace/state', { signal: AbortSignal.timeout(5000) });
  assert.equal(stateRes.status, 200);
  const stateBody = await stateRes.json();
  assert.equal(stateBody.status, 'APPLIED');
  assert.match(stateBody.workspaceKey, /^[a-f0-9]{64}$/);
  const workspaceKey = stateBody.workspaceKey;
  await driver.topEval(`(()=>{
    const savedAt=new Date().toISOString();
    const record={version:1,workspaceKey:${JSON.stringify(workspaceKey)},savedAt,
      ui:{navCollapsed:false,navKey:'projects',treeCollapsed:false,auxCollapsed:false,auxTab:'ai',layout:'single',splitRatio:50,focusedPane:'primary'},
      activeProjectId:'project-a',expandedByProject:{'project-a':{}},tabs:[],
      panes:{primary:{tabIndex:null,mode:'editor'},secondary:{tabIndex:null,mode:'preview'}}};
    localStorage.setItem('ws:workspace:v1:record:'+${JSON.stringify(workspaceKey)},JSON.stringify(record));
    localStorage.setItem('ws:workspace:v1:last',JSON.stringify({version:1,workspaceKey:${JSON.stringify(workspaceKey)},savedAt}));
    return true;
  })()`);
  await driver.send('Page.reload', { ignoreCache: true });
  await driver.waitTop(`!!document.querySelector('#workbench-nav-plugins')`, 30000, 'built Shell nav after recovery');
  await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='项目 A') && !document.body.innerText.includes('演示数据')`,
    30000, 'built Shell live project list');

  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'built Shell terminal catalog after recovery');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'false'`, 10000, 'built Shell terminal remains default off');
  await driver.clickTop('[data-plugin="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'true'`, 15000, 'built Shell terminal enabled');

  await driver.clickTop('#workbench-nav-projects');
  await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='项目 A')`, 20000, 'built Shell project A row');
  if (!(await driver.topEval(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='README.md')`))) {
    const selected = await driver.topEval(`(()=>{const n=Array.from(document.querySelectorAll('.tree__name')).find(e=>e.textContent.trim()==='项目 A');if(!n)return false;n.closest('.tree__row').click();return true;})()`);
    assert.equal(selected, true);
  }
  await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='README.md')`, 20000, 'built Shell project A expanded');
  await driver.waitTop(`!!document.querySelector('.ws-dock')`, 15000, 'built Shell bottom dock');
  if (!(await driver.topEval(`!!document.querySelector('[data-testid="terminal-iframe"]')`))) {
    const expanded = await driver.topEval(`document.querySelector('.ws-dock__toggle')?.getAttribute('aria-expanded')`);
    if (expanded !== 'true') await driver.clickTop('.ws-dock__toggle');
    await driver.waitTop(`document.querySelectorAll('.ws-dock [role=tab]').length > 0`, 10000, 'built dock tabs');
    const selectedTab = await driver.topEval(`(()=>{const t=Array.from(document.querySelectorAll('.ws-dock [role=tab]')).find(x=>x.textContent.trim()==='终端');return t?t.getAttribute('aria-selected'):null;})()`);
    if (selectedTab !== 'true') {
      const clickedTab = await driver.topEval(`(()=>{const t=Array.from(document.querySelectorAll('.ws-dock [role=tab]')).find(x=>x.textContent.trim()==='终端');if(!t)return false;t.click();return true;})()`);
      assert.equal(clickedTab, true, 'built terminal dock tab missing');
    }
  }
  await driver.waitTop(`!!document.querySelector('[data-testid="terminal-iframe"]')`, 15000, 'built Shell terminal iframe');
  const iframeSrc = await driver.topEval(`document.querySelector('[data-testid="terminal-iframe"]').getAttribute('src')`);
  assert.equal(iframeSrc, terminalOrigin + '/#project=project-a');
  await driver.waitTerminalContext({ ms: 30000, label: 'built terminal context' });
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, 'built terminal root');
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-empty"]')`, 15000, 'built terminal empty');

  const marker = 'T8-BUILT-PREVIEW-' + Date.now().toString(36);
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 10000, 'built new button');
  await driver.clickTermTestId('terminal-new');
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'built new panel');
  await driver.setTermSelect('terminal-profile-select', 'cmd');
  await driver.clickTermTestId('terminal-create-submit');
  await driver.waitTerm(`!document.querySelector('[data-testid="terminal-new-panel"]')`, 10000, 'built panel closed');
  const tab = await waitFor(async () => {
    const tabs = await driver.termEval(`Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).map(t=>({id:t.dataset.sessionId,text:t.textContent}))`);
    return tabs[0] || null;
  }, 15000, 'built session tab');
  await waitFor(async () => {
    const r = await hostCall(host, '/api/extensions/terminal/sessions', {}, hostToken, terminalOrigin);
    return r.status === 200 && r.body.sessions?.some(s => s.sessionId === tab.id && s.phase === 'running');
  }, 40000, 'built session running');
  await driver.waitTerm(`document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-helper-textarea')`, 15000, 'built terminal textarea');
  await driver.typeLine(`echo ${marker}`);
  await driver.waitRows(tab.id, marker, 25000, 'built CMD marker');

  const termAudit = await driver.termEval(`(()=>{const u=new URL(location.href);const clone=document.documentElement.cloneNode(true);clone.querySelectorAll('.xterm').forEach(el=>el.remove());return {storage:[localStorage.length,sessionStorage.length],html:document.documentElement.outerHTML,text:document.body.innerText,chromeHtml:clone.outerHTML,chromeText:clone.textContent,search:u.search,hash:u.hash};})()`);
  assert.deepEqual(termAudit.storage, [0, 0]);
  assert.equal(termAudit.html.includes(hostToken), false);
  assert.equal(termAudit.chromeHtml.includes(hostToken), false);
  assert.equal(termAudit.chromeHtml.includes(projectRoot), false);
  assert.equal(termAudit.chromeText.includes(projectRoot), false);
  assert.equal(termAudit.text.includes(marker), true);
  assert.equal(termAudit.search, '');
  assert.equal(termAudit.hash, '#project=project-a');

  const allowed = [shellOrigin, terminalOrigin];
  const unexpected = driver.requests.filter(url => !allowed.some(o => url === o || url.startsWith(o + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpected, [], 'built preview must only reach local origins');
  const secretReq = driver.requests.filter(url => url.includes(hostToken) || url.includes(projectRoot));
  assert.deepEqual(secretReq, [], 'built preview requests leaked token/path');
  assert.deepEqual(driver.exceptions, [], 'built preview page exceptions');
  const consoleLeaks = [...driver.consoleEntries.map(e => e.text), ...driver.logEntries]
    .filter(text => text.includes(hostToken) || text.includes(projectRoot));
  assert.deepEqual(consoleLeaks, []);

  pass('H06-built-preview-real-shell-and-terminal', {
    iframeSrc, sessionId: tab.id, marker, terminalStorage: termAudit.storage,
    shellHeaders: { xFrameOptions: shellRes.headers.get('x-frame-options'), csp: shellRes.headers.get('content-security-policy') },
    terminalHeaders: { xFrameOptions: terminalRes.headers.get('x-frame-options'), csp: terminalRes.headers.get('content-security-policy') },
    requestCount: driver.requests.length, chrome: summary.chrome
  });

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  summary.limitations.push('Built preview uses vite preview with production dist and real Host; approval uses trusted injected port, not native Windows dialog.');
  summary.limitations.push('Uses temporary workspace store and temporary project roots; no user data touched.');
  console.log('T8 BUILT PREVIEW BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T8 BUILT PREVIEW BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  try {
    if (driver) {
      summary.consoleTail = driver.consoleEntries.slice(-10);
      summary.exceptionTail = driver.exceptions.slice(-5);
      summary.networkTail = driver.requests.slice(-10);
      await driver.close();
    }
  } catch { /* ignore */ }
  try { if (chrome?.proc && chrome.proc.exitCode === null) chrome.proc.kill(); } catch { /* ignore */ }
  for (const server of servers) {
    try { if (server?.proc && server.proc.exitCode === null) server.proc.kill(); } catch { /* ignore */ }
  }
  summary.servers = servers.map(s => ({ label: s.label, exitCode: s.proc.exitCode, stderrTail: s.log.err.slice(-1200), stdoutTail: s.log.out.slice(-600) }));
  try { if (running?.server) await running.server.close(); } catch (error) { summary.hostCloseError = String(error?.message ?? error); }
  await cleanupBase(base);
  await writeFile(join(evidence, 't8-built-preview-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't8-built-preview-browser-stdout.txt'),
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') +
    '\n' + JSON.stringify({
      status: summary.status, chrome: summary.chrome,
      shellOrigin: summary.shellOrigin, terminalOrigin: summary.terminalOrigin,
      limitations: summary.limitations
    }, null, 2) + '\n');
}
