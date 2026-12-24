// T8 real-Shell product-path E2E (Windows x64, real Chrome + real Host + real Vite dev servers).
// The test drives the actual Shell app UI (plugin catalog -> project workbench -> bottom dock)
// and the real terminal page on its own loopback origin. Approval uses the test-only trusted
// injected confirmation port; the native Windows dialog is NOT exercised here.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  cleanupBase, createPageDriver, freePort, hostCall, openCdpTab, pollFetch, prepareWorkspaceFixture,
  repoRoot, sleep, startChrome, startRealTerminalHost, startViteServer, tokenOf, waitFor
} from './t8-integration-helpers.mjs';

const evidence = process.env.SPIKE_EVIDENCE;
const chromePath = process.env.SPIKE_CHROME;
if (!evidence || !chromePath) throw Error('SPIKE_EVIDENCE and SPIKE_CHROME are required');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('T8 real-Shell E2E requires Windows x64');
await mkdir(evidence, { recursive: true });

const summary = {
  scope: 'T8 real Shell product-path E2E: default-off, real plugin enable via Shell UI, real project workbench + bottom dock, real terminal page (PS5.1 + CMD), settings reload, disable guard, leak audit',
  status: 'running',
  startedAt: new Date().toISOString(),
  cases: [],
  limitations: [],
  chrome: null,
  terminalOrigin: null,
  shellOrigin: null,
  hostPort: null,
  approvalCalls: 0
};
const pass = (name, details = {}) => {
  summary.cases.push({ name, ok: true, ...details });
  console.log('T8 REAL SHELL PASS', name);
};

const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-e2e-'));
const servers = [];
let chrome = null;
let driver = null;
let running = null;
let hostToken = '';
let shellOrigin = '';
let terminalOrigin = '';
let shellPort = 0;
let terminalPort = 0;
let hostPort = 0;
const createdSessionIds = [];

try {
  const fixture = await prepareWorkspaceFixture(base, [
    { id: 'project-a', name: '项目 A', files: { 'README.md': '# A / README\n', 'notes.md': '# A notes\n' } },
    { id: 'project-b', name: '项目 B', files: { 'b.md': '# B\n' } }
  ]);
  const settingsDir = join(base, 'terminal-settings');
  await mkdir(settingsDir, { recursive: true });
  const projectRoot = fixture.roots['project-a'];

  shellPort = await freePort();
  terminalPort = await freePort();
  while (terminalPort === shellPort) terminalPort = await freePort();
  hostPort = await freePort();
  while ([shellPort, terminalPort].includes(hostPort)) hostPort = await freePort();
  shellOrigin = 'http://127.0.0.1:' + shellPort;
  terminalOrigin = 'http://127.0.0.1:' + terminalPort;
  summary.shellOrigin = shellOrigin;
  summary.terminalOrigin = terminalOrigin;
  summary.hostPort = hostPort;

  running = await startRealTerminalHost({
    port: hostPort, shellOrigin, terminalOrigin,
    workspaceDir: fixture.workspaceDir, settingsDir
  });
  const host = running.server;
  hostToken = await tokenOf(host);
  assert.equal(typeof hostToken, 'string');
  assert.ok(hostToken.length > 0);

  const shellServer = startViteServer({
    label: 'shell-dev', appDir: 'apps/shell', port: shellPort,
    env: { WS_API_TARGET: host.url, WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_ORIGIN: terminalOrigin }
  });
  const terminalServer = startViteServer({
    label: 'terminal-dev', appDir: 'apps/terminal', port: terminalPort,
    env: { WS_API_TARGET: host.url, WS_SHELL_ORIGIN: shellOrigin, WS_TERMINAL_PORT: String(terminalPort) }
  });
  servers.push(shellServer, terminalServer);
  await pollFetch(shellOrigin + '/', 30000, 'shell dev', shellServer);
  await pollFetch(terminalOrigin + '/', 30000, 'terminal dev', terminalServer);

  const profileDir = join(base, 'chrome-profile');
  chrome = await startChrome({ chromePath, profileDir, initialUrl: 'about:blank' });
  summary.chrome = chrome.version.Browser;
  const target = await openCdpTab(chrome.cdpPort, 'about:blank');
  driver = await createPageDriver({ wsUrl: target.wsUrl, terminalOrigin });

  const sessionsOf = async () => {
    const r = await hostCall(host, '/api/extensions/terminal/sessions', {}, hostToken, terminalOrigin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.sessions;
  };
  const guardOf = async () => {
    const r = await hostCall(host, '/api/terminal/guard', {}, hostToken, terminalOrigin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.activity;
  };

  const tabList = () => driver.termEval(`Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).map(t=>({id:t.dataset.sessionId,text:t.textContent,selected:t.getAttribute('aria-selected')==='true'}))`);
  const clickTab = async (id) => {
    const ok = await driver.termEval(`(()=>{const t=Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).find(x=>x.dataset.sessionId===${JSON.stringify(id)});if(!t)return false;t.click();return true;})()`);
    assert.equal(ok, true, 'tab not found: ' + id);
  };
  const waitTerminalPageMounted = async ({ previousContext = null, label = 'terminal page' } = {}) => {
    await driver.waitTerminalContext({ excludeId: previousContext, ms: 30000, label: label + ' context' });
    await driver.waitTerm(`document.querySelector('[data-testid="terminal-root"]')`, 30000, label + ' root');
    await driver.waitTerm(`document.querySelector('[data-testid="terminal-empty"]') || document.querySelector('[data-testid="terminal-session-tab"]')`, 20000, label + ' ready');
  };
  const openNewPanel = async () => {
    await driver.waitTerm(`document.querySelector('[data-testid="terminal-new"]') && !document.querySelector('[data-testid="terminal-new"]').disabled`, 15000, 'new button enabled');
    await driver.clickTermTestId('terminal-new');
    await driver.waitTerm(`document.querySelector('[data-testid="terminal-new-panel"]')`, 5000, 'new panel visible');
  };
  const createUiSession = async (profileId) => {
    const before = (await tabList()).map(t => t.id);
    await openNewPanel();
    await driver.setTermSelect('terminal-profile-select', profileId);
    const disabled = await driver.termEval(`document.querySelector('[data-testid="terminal-create-submit"]').disabled`);
    assert.equal(disabled, false, 'create submit disabled');
    await driver.clickTermTestId('terminal-create-submit');
    await driver.waitTerm(`!document.querySelector('[data-testid="terminal-new-panel"]')`, 10000, 'new panel closed');
    const info = await waitFor(async () => {
      const list = await tabList();
      const added = list.find(t => !before.includes(t.id));
      return added || null;
    }, 15000, 'new session tab');
    createdSessionIds.push(info.id);
    await waitFor(async () => {
      const snap = (await sessionsOf()).find(x => x.sessionId === info.id);
      return snap && snap.phase === 'running';
    }, 40000, 'session running ' + profileId);
    await driver.waitTerm(`document.querySelector('.ws-terminal__pane[data-active="true"] .xterm-helper-textarea')`, 20000, 'active terminal textarea');
    return info.id;
  };
  const closeUiSession = async (id) => {
    await clickTab(id);
    await driver.waitTerm(`document.querySelector('.ws-terminal__pane[data-active="true"]')?.dataset.sessionId === ${JSON.stringify(id)}`, 5000, 'active tab ' + id);
    await driver.waitTerm(`!document.querySelector('[data-testid="terminal-toolbar-close"]').disabled`, 10000, 'close button enabled');
    await driver.clickTermTestId('terminal-toolbar-close');
    await waitFor(async () => {
      const snap = (await sessionsOf()).find(x => x.sessionId === id);
      return !snap || snap.phase === 'closed' || snap.phase === 'failed';
    }, 30000, 'session closed ' + id);
    await driver.waitTerm(`(()=>{const tab=document.querySelector('[data-testid="terminal-session-tab"][data-session-id="${id}"]');const btn=tab?.closest('.ws-terminal__tab-wrap')?.querySelector('[data-testid="terminal-session-close"]');return btn&&!btn.disabled;})()`, 10000, 'tab remove control');
    const removed = await driver.termEval(`(()=>{const tab=document.querySelector('[data-testid="terminal-session-tab"][data-session-id="${id}"]');const btn=tab?.closest('.ws-terminal__tab-wrap')?.querySelector('[data-testid="terminal-session-close"]');if(!btn)return false;btn.click();return true;})()`);
    assert.equal(removed, true, 'tab remove button missing for ' + id);
    await driver.waitTerm(`!Array.from(document.querySelectorAll('[data-testid="terminal-session-tab"]')).some(x=>x.dataset.sessionId===${JSON.stringify(id)})`, 10000, 'removed tab ' + id);
  };
  const openProjectsAndSelectA = async () => {
    await driver.clickTop('#workbench-nav-projects');
    await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='项目 A')`, 20000, 'project A root row');
    const hasChild = await driver.topEval(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='README.md')`);
    if (!hasChild) {
      const clicked = await driver.topEval(`(()=>{const n=Array.from(document.querySelectorAll('.tree__name')).find(e=>e.textContent.trim()==='项目 A');if(!n)return false;n.closest('.tree__row').click();return true;})()`);
      assert.equal(clicked, true, 'project A row click failed');
    }
    await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='README.md')`, 20000, 'project A tree child');
  };
  const ensureTerminalFrame = async (label) => {
    await driver.waitTop(`!!document.querySelector('.ws-dock') || !!document.querySelector('[data-testid="terminal-iframe"]')`, 15000, label + ' dock');
    if (!(await driver.topEval(`!!document.querySelector('[data-testid="terminal-iframe"]')`))) {
      const expanded = await driver.topEval(`document.querySelector('.ws-dock__toggle')?.getAttribute('aria-expanded')`);
      if (expanded !== 'true') {
        await driver.clickTop('.ws-dock__toggle');
      }
      await driver.waitTop(`document.querySelectorAll('.ws-dock [role=tab]').length > 0`, 10000, label + ' dock tabs');
      const selected = await driver.topEval(`(()=>{const t=Array.from(document.querySelectorAll('.ws-dock [role=tab]')).find(x=>x.textContent.trim()==='终端');return t?t.getAttribute('aria-selected'):null;})()`);
      if (selected !== 'true') {
        const clicked = await driver.topEval(`(()=>{const t=Array.from(document.querySelectorAll('.ws-dock [role=tab]')).find(x=>x.textContent.trim()==='终端');if(!t)return false;t.click();return true;})()`);
        assert.equal(clicked, true, label + ': terminal dock tab missing');
      }
      await driver.waitTop(`!!document.querySelector('[data-testid="terminal-iframe"]')`, 15000, label + ' iframe');
    }
  };
  const enableTerminalViaPluginUi = async () => {
    await driver.clickTop('#workbench-nav-plugins');
    await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'terminal catalog item');
    await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
    await driver.waitTop(`!!document.querySelector('[data-plugin="weavespace.terminal"]')`, 10000, 'terminal toggle');
    const before = await driver.topEval(`document.querySelector('[data-plugin="weavespace.terminal"]').dataset.active`);
    assert.equal(before, 'false', 'terminal plugin must start disabled');
    await driver.clickTop('[data-plugin="weavespace.terminal"]');
    await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]').dataset.active === 'true'`, 15000, 'terminal plugin active');
    const stored = await driver.topEval(`(()=>{try{const raw=localStorage.getItem('ws:preferences:v1:plugin-extensions');return raw?JSON.parse(raw):null;}catch{return null;}})()`);
    assert.equal(stored?.version, 1);
    assert.equal(stored?.overrides?.['weavespace.terminal'], true);
    return stored;
  };

  await driver.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await driver.send('Page.navigate', { url: shellOrigin + '/' });
  await driver.waitTop(`!!document.querySelector('#workbench-nav-plugins') && !!document.querySelector('#workbench-nav-projects')`, 30000, 'real Shell navigation');
  await driver.waitTop(`!!document.querySelector('.project-workspace') || !!document.querySelector('.tree__name')`, 20000, 'real Shell workbench ready');
  await sleep(400);

  // H04: fresh profile default-off, real Shell remains usable without enabling terminal.
  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'terminal catalog entry');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`!!document.querySelector('[data-plugin="weavespace.terminal"]')`, 10000, 'terminal toggle visible');
  const defaultActive = await driver.topEval(`document.querySelector('[data-plugin="weavespace.terminal"]').dataset.active`);
  assert.equal(defaultActive, 'false', 'terminal plugin must be disabled by default');
  await driver.clickTop('#workbench-nav-projects');
  await driver.waitTop(`!!document.querySelector('.tree__name')`, 15000, 'projects visible while terminal off');
  const terminalRequestsBefore = driver.requests.filter(url => url.startsWith(terminalOrigin));
  assert.deepEqual(terminalRequestsBefore, [], 'default-off Shell must not contact terminal origin');
  assert.equal(await driver.topEval(`!!document.querySelector('[data-testid="terminal-iframe"]')`), false);
  pass('H04-default-off-shell-usable', {
    terminalTab: defaultActive, terminalRequestsBefore: terminalRequestsBefore.length,
    shellOrigin, terminalOrigin
  });

  // Real Shell starts fresh profiles in Demo; seed the exact verified-workspace recovery record
  // (written by a normal live session) then reload to join the real managed Host.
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
  await driver.waitTop(`window.__wsLifecycle?.()?.mode === 'live' && window.__wsLifecycle?.()?.workspaceKey === ${JSON.stringify(workspaceKey)}`,
    30000, 'real live workspace after recovery reload');
  await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='项目 A')`,
    20000, 'live project A root row');

  // H01: enable via real plugin UI, open project workbench, mount real iframe/terminal page, create PS + CMD sessions.
  const preference = await enableTerminalViaPluginUi();
  await openProjectsAndSelectA();
  await ensureTerminalFrame('H01');
  await driver.waitTop(`document.querySelector('[data-testid="terminal-iframe"]')?.getAttribute('src')?.startsWith(${JSON.stringify(terminalOrigin + '/')})`, 10000, 'iframe src origin');
  const iframeSrc = await driver.topEval(`document.querySelector('[data-testid="terminal-iframe"]').getAttribute('src')`);
  assert.equal(iframeSrc, terminalOrigin + '/#project=project-a', 'iframe src must carry only the encoded project hint');
  assert.equal(iframeSrc.includes('token'), false);
  assert.equal(iframeSrc.includes('?'), false);
  await waitTerminalPageMounted({ label: 'H01' });
  assert.equal((await sessionsOf()).length, 0, 'mounting terminal must not create sessions');
  assert.equal(running.approval.calls, 0, 'mounting terminal must not request approval');

  const psMarker = 'T8-REAL-PS-中文-' + Date.now().toString(36);
  const psId = await createUiSession('windows-powershell-5.1');
  assert.equal(running.approval.calls, 1, 'PS create must ask trusted approval once');
  await driver.typeLine(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output '${psMarker}'`);
  await driver.waitRows(psId, psMarker, 30000, 'PS marker in real terminal');

  const cmdMarker = 'T8-REAL-CMD-' + Date.now().toString(36);
  const cmdId = await createUiSession('cmd');
  assert.equal(running.approval.calls, 2, 'CMD create must ask trusted approval once');
  await driver.typeLine(`echo ${cmdMarker}`);
  await driver.waitRows(cmdId, cmdMarker, 25000, 'CMD marker in real terminal');
  const tabsAfterCreate = await tabList();
  assert.equal(tabsAfterCreate.length, 2, 'two real sessions in tabs');
  assert.ok(tabsAfterCreate.every(t => t.id !== psId || t.text.length > 0));
  await clickTab(psId);
  await driver.waitRows(psId, psMarker, 15000, 'PS marker after tab switch');
  const termAudit1 = await driver.termEval(`(()=>{
    const u=new URL(location.href);
    const clone=document.documentElement.cloneNode(true);
    clone.querySelectorAll('.xterm').forEach(el=>el.remove());
    return {storage:[localStorage.length,sessionStorage.length],search:u.search,hash:u.hash,
      html:document.documentElement.outerHTML,text:document.body.innerText,
      chromeHtml:clone.outerHTML,chromeText:clone.textContent};
  })()`);
  assert.deepEqual(termAudit1.storage, [0, 0], 'terminal page must not use web storage');
  assert.equal(termAudit1.html.includes(hostToken), false, 'terminal DOM leaked token');
  assert.equal(termAudit1.text.includes(hostToken), false);
  assert.equal(termAudit1.chromeHtml.includes(hostToken), false);
  // The shell prompt legitimately shows the project cwd inside the xterm screen subtree;
  // only terminal UI chrome outside .xterm must not contain the project root path.
  assert.equal(termAudit1.chromeHtml.includes(projectRoot), false, 'terminal UI chrome leaked project root');
  assert.equal(termAudit1.chromeText.includes(projectRoot), false, 'terminal UI chrome text leaked project root');
  pass('H01-real-shell-enable-and-sessions', {
    preferenceOverride: preference.overrides['weavespace.terminal'],
    iframeSrc, psId, cmdId, psMarker, cmdMarker, approvalCalls: running.approval.calls,
    guardRunning: (await guardOf()).running, terminalStorage: termAudit1.storage
  });

  // H02: settings panel save -> fixed file -> reload real Shell -> settings and live session retained.
  await driver.clickTermTestId('terminal-settings');
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-settings-panel"]')`, 5000, 'settings panel');
  await driver.setTermSelect('terminal-settings-default-profile', 'windows-powershell-5.1');
  await driver.setTermInput('terminal-settings-font-size', '16');
  await driver.setTermCheckbox('terminal-settings-cursor-blink', true);
  await driver.clickTermTestId('terminal-settings-save');
  await driver.waitTerm(`!document.querySelector('[data-testid="terminal-settings-panel"]')`, 10000, 'settings panel closed after save');
  const settingsFile = join(settingsDir, 'terminal-preferences-v1.json');
  const savedRaw = await waitFor(async () => {
    try {
      const raw = await readFile(settingsFile, 'utf8');
      return raw.includes('"fontSize":16') ? raw : null;
    } catch { return null; }
  }, 10000, 'fixed settings file written');
  assert.ok(Buffer.byteLength(savedRaw, 'utf8') <= 512);
  const savedObj = JSON.parse(savedRaw);
  assert.deepEqual(savedObj, {
    version: 1,
    defaultProfileId: 'windows-powershell-5.1',
    followActiveProject: true,
    fontSize: 16,
    cursorBlink: true
  });
  await waitFor(async () => {
    const state = await driver.termEval(`(()=>{const c=document.querySelector('[data-testid="terminal-xterm"]');return c?{font:c.getAttribute('data-terminal-font-size'),blink:c.getAttribute('data-terminal-cursor-blink')}:null;})()`);
    return state?.font === '16' && state?.blink === 'true';
  }, 10000, 'xterm applied saved font/blink attributes');

  const oldTerminalContext = driver.terminalContextId;
  await driver.send('Page.reload', { ignoreCache: true });
  await driver.waitTop(`!!document.querySelector('#workbench-nav-plugins') && !!document.querySelector('#workbench-nav-projects')`, 30000, 'Shell nav after reload');
  await driver.waitTop(`window.__wsLifecycle?.()?.mode === 'live'`, 30000, 'live after H02 reload');
  await driver.waitTop(`!!document.querySelector('.tree__name') || !!document.querySelector('.ws-dock')`, 20000, 'Shell workbench after reload');
  // Reload may restore the previous nav/project; ensure project page and dock are visible without re-enabling plugin.
  if (!(await driver.topEval(`!!document.querySelector('.ws-dock') || !!document.querySelector('[data-testid="terminal-iframe"]')`))) {
    await openProjectsAndSelectA();
  }
  await ensureTerminalFrame('H02 reload');
  await waitTerminalPageMounted({ previousContext: oldTerminalContext, label: 'H02 reload' });
  const prefAfterReload = await driver.topEval(`(()=>{try{const raw=localStorage.getItem('ws:preferences:v1:plugin-extensions');return raw?JSON.parse(raw):null;}catch{return null;}})()`);
  assert.equal(prefAfterReload?.overrides?.['weavespace.terminal'], true, 'plugin preference must survive reload');
  await waitFor(async () => (await tabList()).length === 2, 15000, 'two session tabs restored after reload');
  await clickTab(psId);
  await driver.waitRows(psId, psMarker, 25000, 'PS marker after Shell reload/reattach');
  await clickTab(cmdId);
  await driver.waitRows(cmdId, cmdMarker, 15000, 'CMD marker after Shell reload/reattach');
  const xtermAfterReload = await driver.termEval(`(()=>{const c=document.querySelector('[data-testid="terminal-xterm"]');return c?{font:c.getAttribute('data-terminal-font-size'),blink:c.getAttribute('data-terminal-cursor-blink')}:null;})()`);
  assert.deepEqual(xtermAfterReload, { font: '16', blink: 'true' }, 'saved settings must apply after reload');
  await driver.clickTermTestId('terminal-settings');
  await driver.waitTerm(`document.querySelector('[data-testid="terminal-settings-panel"]')`, 5000, 'settings panel after reload');
  const settingsAfterReload = await driver.termEval(`(()=>({profile:document.querySelector('[data-testid="terminal-settings-default-profile"]')?.value,follow:document.querySelector('[data-testid="terminal-settings-follow-project"]')?.checked,font:document.querySelector('[data-testid="terminal-settings-font-size"]')?.value,blink:document.querySelector('[data-testid="terminal-settings-cursor-blink"]')?.checked}))()`);
  assert.deepEqual(settingsAfterReload, { profile: 'windows-powershell-5.1', follow: true, font: '16', blink: true });
  await driver.clickTermTestId('terminal-settings-close');
  await driver.waitTerm(`!document.querySelector('[data-testid="terminal-settings-panel"]')`, 5000, 'settings panel closed');
  pass('H02-real-shell-settings-reload', {
    saved: savedObj, bytes: Buffer.byteLength(savedRaw, 'utf8'), xtermAfterReload,
    tabsAfterReload: (await tabList()).map(t => t.id), approvalCalls: running.approval.calls
  });

  // H03: disable guard blocks while sessions exist; closing all sessions allows disable; reload stays disabled.
  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'terminal catalog after reload');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'true'`, 10000, 'terminal active before disable');
  await driver.clickTop('[data-plugin="weavespace.terminal"]');
  await waitFor(async () => {
    const notice = await driver.topEval(`document.querySelector('.plugin-manager__notice')?.textContent ?? ''`);
    return notice.includes('终端仍有会话或等待审批，请先在终端面板结束全部会话');
  }, 15000, 'disable blocked notice');
  assert.equal(await driver.topEval(`document.querySelector('[data-plugin="weavespace.terminal"]').dataset.active`), 'true',
    'blocked disable must keep plugin active');
  const prefAfterBlocked = await driver.topEval(`(()=>{try{const raw=localStorage.getItem('ws:preferences:v1:plugin-extensions');return raw?JSON.parse(raw):null;}catch{return null;}})()`);
  assert.equal(prefAfterBlocked?.overrides?.['weavespace.terminal'], true, 'blocked disable must keep preference');
  const blockedNotice = await driver.topEval(`document.querySelector('.plugin-manager__notice')?.textContent ?? ''`);
  assert.equal((await guardOf()).running, 2, 'sessions must remain running while disable is blocked');

  // Return to project page; terminal iframe remounts and can still see the sessions.
  await driver.clickTop('#workbench-nav-projects');
  await driver.waitTop(`Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent.trim()==='README.md') || !!document.querySelector('.tree__name')`, 15000, 'project page after blocked disable');
  await driver.waitTop(`!!document.querySelector('.ws-dock')`, 15000, 'dock still present after blocked disable');
  await ensureTerminalFrame('H03');
  await waitTerminalPageMounted({ previousContext: null, label: 'H03' });
  await waitFor(async () => (await tabList()).length === 2, 15000, 'sessions visible after returning from plugin page');
  for (const id of [...createdSessionIds]) {
    await closeUiSession(id);
  }
  await waitFor(async () => {
    const g = await guardOf();
    return g.pendingApprovals === 0 && g.starting === 0 && g.running === 0 && g.closing === 0;
  }, 15000, 'guard idle after closing all UI sessions');

  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'terminal catalog for successful disable');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'true'`, 10000, 'terminal active before allowed disable');
  await driver.clickTop('[data-plugin="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'false'`, 15000, 'terminal disabled after sessions closed');
  const prefAfterDisable = await driver.topEval(`(()=>{try{const raw=localStorage.getItem('ws:preferences:v1:plugin-extensions');return raw?JSON.parse(raw):null;}catch{return null;}})()`);
  assert.equal(prefAfterDisable?.overrides?.['weavespace.terminal'], false, 'disable must persist false preference');
  const disabledNotice = await driver.topEval(`document.querySelector('.plugin-manager__notice')?.textContent ?? ''`);
  await driver.clickTop('#workbench-nav-projects');
  await driver.waitTop(`!!document.querySelector('.tree__name')`, 15000, 'project page after disable');
  await sleep(300);
  assert.equal(await driver.topEval(`!!document.querySelector('[data-testid="terminal-iframe"]')`), false, 'disabled plugin must unmount iframe');
  assert.equal(await driver.topEval(`Array.from(document.querySelectorAll('.ws-dock [role=tab]')).some(t=>t.textContent.trim()==='终端')`), false,
    'disabled plugin must remove terminal dock tab');

  const oldDisableContext = driver.terminalContextId;
  await driver.send('Page.reload', { ignoreCache: true });
  await driver.waitTop(`!!document.querySelector('#workbench-nav-plugins')`, 30000, 'Shell nav after disable reload');
  await driver.waitTop(`window.__wsLifecycle?.()?.mode === 'live'`, 30000, 'live after disable reload');
  await driver.clickTop('#workbench-nav-plugins');
  await driver.waitTop(`!!document.querySelector('[data-plugin-select="weavespace.terminal"]')`, 15000, 'terminal catalog after disable reload');
  await driver.clickTop('[data-plugin-select="weavespace.terminal"]');
  await driver.waitTop(`document.querySelector('[data-plugin="weavespace.terminal"]')?.dataset.active === 'false'`, 10000, 'terminal still disabled after reload');
  await driver.clickTop('#workbench-nav-projects');
  await driver.waitTop(`!!document.querySelector('.tree__name')`, 15000, 'projects after disable reload');
  assert.equal(await driver.topEval(`!!document.querySelector('[data-testid="terminal-iframe"]')`), false, 'iframe remains unmounted after reload');
  assert.equal(driver.contexts.some(c => c.origin === terminalOrigin && c.id !== oldDisableContext), false,
    'no terminal execution context should exist while disabled');
  pass('H03-real-shell-disable-guard', {
    blockedNotice: blockedNotice.trim(), disabledNotice: disabledNotice.trim(),
    prefAfterBlocked: prefAfterBlocked.overrides['weavespace.terminal'],
    prefAfterDisable: prefAfterDisable.overrides['weavespace.terminal'],
    guardAfterClose: await guardOf(), closedSessionIds: createdSessionIds
  });

  // H05: cross-scenario leak and network audit.
  const shellAudit = await driver.topEval(`(()=>{const vals=[];for(const s of [localStorage,sessionStorage]){for(let i=0;i<s.length;i++){const k=s.key(i);vals.push([k,s.getItem(k)]);}}return {url:location.href,html:document.documentElement.outerHTML,text:document.body.innerText,storage:vals};})()`);
  assert.equal(shellAudit.html.includes(hostToken), false, 'Shell DOM leaked token');
  assert.equal(shellAudit.html.includes(projectRoot), false, 'Shell DOM leaked project root');
  assert.equal(shellAudit.text.includes(hostToken), false, 'Shell text leaked token');
  assert.equal(shellAudit.storage.some(([k, v]) => String(k).includes(hostToken) || String(v).includes(hostToken)), false, 'Shell storage leaked token');
  assert.equal(shellAudit.storage.some(([k, v]) => String(k).includes(projectRoot) || String(v).includes(projectRoot)), false, 'Shell storage leaked project root');
  const allowedOrigins = [shellOrigin, terminalOrigin];
  const allowedWs = [shellOrigin.replace(/^http/, 'ws'), terminalOrigin.replace(/^http/, 'ws')];
  const unexpectedRequests = driver.requests.filter(url =>
    !allowedOrigins.some(o => url === o || url.startsWith(o + '/')) &&
    !allowedWs.some(o => url === o || url.startsWith(o + '/')) &&
    !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.deepEqual(unexpectedRequests, [], 'unexpected network requests: ' + JSON.stringify(unexpectedRequests.slice(0, 5)));
  const secretRequests = driver.requests.filter(url => url.includes(hostToken) || url.includes(projectRoot));
  assert.deepEqual(secretRequests, [], 'requests leaked token or project root');
  const consoleLeaks = [...driver.consoleEntries.map(e => e.text), ...driver.logEntries]
    .filter(text => text.includes(hostToken) || text.includes(projectRoot));
  assert.deepEqual(consoleLeaks, [], 'browser console/log leaked token or project root');
  assert.deepEqual(driver.exceptions, [], 'uncaught page exceptions');
  // Navigation/reload and iframe unmount legitimately abort in-flight Vite module requests.
  const realFailures = driver.failures.filter(f => !f.blocked && f.error !== 'net::ERR_ABORTED');
  assert.deepEqual(realFailures, [], 'unexpected failed network loads: ' + JSON.stringify(realFailures.slice(0, 3)));
  pass('H05-leak-and-network-audit', {
    requestCount: driver.requests.length, terminalContextCreations: driver.terminalContextCreations,
    terminalOriginRequests: driver.requests.filter(url => url.startsWith(terminalOrigin)).length,
    shellStorageKeys: shellAudit.storage.map(([k]) => k), exceptions: 0
  });

  summary.status = 'pass';
  summary.finishedAt = new Date().toISOString();
  summary.approvalCalls = running.approval.calls;
  summary.terminalContextCreations = driver.terminalContextCreations;
  summary.requestCount = driver.requests.length;
  summary.limitations.push('Automated approval uses a trusted test-only injected confirmation port (runConfirmation) in the real Host; it does not click the native Windows approval dialog (covered by T5 gate 4 evidence + T9 user local acceptance).');
  summary.limitations.push('Uses a temporary managed workspace store and temporary project roots; no user store or real project files are touched.');
  summary.limitations.push('Vite dev servers serve the real Shell and terminal apps; production dist preview is verified separately by the T8 built-preview browser test.');
  console.log('T8 REAL SHELL BROWSER PASS');
} catch (error) {
  summary.status = 'fail';
  summary.error = String(error?.stack ?? error);
  summary.finishedAt = new Date().toISOString();
  console.error('T8 REAL SHELL BROWSER FAIL', error);
  process.exitCode = 1;
} finally {
  try {
    if (driver) {
      if (summary.status !== 'pass') {
        try {
          summary.pageDebug = await driver.topEval(`(()=>({
            url:location.href,
            tree:[...document.querySelectorAll('.tree__name')].map(e=>e.textContent.trim()).slice(0,40),
            body:(document.body.innerText||'').slice(0,2000),
            dock:!!document.querySelector('.ws-dock'),
            iframe:document.querySelector('[data-testid="terminal-iframe"]')?.getAttribute('src')??null,
            nav:document.querySelector('.nav__item[aria-current=page]')?.id??document.querySelector('[aria-current=page]')?.id??null,
            storage:Object.keys(localStorage)
          }))()`);
        } catch (debugError) { summary.pageDebugError = String(debugError?.message ?? debugError); }
      }
      summary.apiRequests = driver.requests.filter(url => /\/api\//.test(url)).slice(0, 40);
      summary.consoleTail = driver.consoleEntries.slice(-12);
      summary.exceptionTail = driver.exceptions.slice(-6);
      summary.logTail = driver.logEntries.slice(-12);
      summary.networkTail = driver.requests.slice(-12);
      summary.networkFailures = driver.failures.slice(-6);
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
  await writeFile(join(evidence, 't8-real-shell-e2e-browser-summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(evidence, 't8-real-shell-e2e-browser-stdout.txt'),
    (summary.error ? 'FAIL ' + summary.error + '\n' : '') +
    summary.cases.map(c => 'PASS ' + c.name + ' ' + JSON.stringify(c)).join('\n') +
    '\n' + JSON.stringify({
      status: summary.status, chrome: summary.chrome, shellOrigin: summary.shellOrigin,
      terminalOrigin: summary.terminalOrigin, approvalCalls: summary.approvalCalls,
      requestCount: summary.requestCount, limitations: summary.limitations
    }, null, 2) + '\n');
}
