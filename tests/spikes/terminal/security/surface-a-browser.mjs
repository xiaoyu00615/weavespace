// T5 门禁 5 / G-TERM 方案 A：真实 Chrome 负对照（惰性夹具，不接触生产端点）。
// 验证：仅可信第一方 Shell origin 能嵌入终端帧；跨 origin 读不到终端 DOM/位置/凭据；
// 受信 Shell 即使拿到终端令牌与能力也写不进（服务端按 Origin 拒绝）；终端脚本没有任何
// postMessage 写入桥；不可信嵌入方被 frame-ancestors 明确拒绝并留下浏览器诊断。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createSurfaceAFixture} from './surface-a-fixture.mjs';

const evidence = process.env.SPIKE_EVIDENCE;
assert.ok(evidence && process.env.SPIKE_CHROME);
const profile = join(process.env.RUNNER_TEMP || evidence, 'terminal-surface-a-' + process.pid);
await mkdir(profile, {recursive: false});
const chrome = spawn(process.env.SPIKE_CHROME, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'
], {stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true});

const cases = [];
let fixture, shell, evil, browser, version = null;
let currentCase = 'setup';
const record = (name, details = {}) => {
  cases.push({name, ok: true, ...details});
  console.log('SURFACE-A PASS', name);
};
const waitUntil = async (fn, ms, label) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(50);
  }
  throw Error('timeout waiting for ' + label);
};

try {
  let port;
  for (let i = 0; i < 300; i++) {
    try {
      port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      if (/^\d+$/.test(port)) break;
    } catch {}
    if (chrome.exitCode !== null) throw Error('Chrome exited');
    await sleep(100);
  }
  assert.match(port || '', /^\d+$/);
  process.env.CDP_PORT = port;
  // 复用仓库既有 CDP 辅助，不新增浏览器自动化依赖。
  const {connect, newTab, ev, waitFor} = await import('../../../../docs/evidence/ux-02c-05-tree-interactions/cdp.mjs');
  version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
  browser = await connect(version.webSocketDebuggerUrl);
  fixture = await createSurfaceAFixture();
  shell = (await newTab(fixture.shellOrigin + '/')).tab;
  evil = (await newTab(fixture.evilOrigin + '/')).tab;
  await waitFor(shell, 'window.__shell?.ready===true', 30000);
  await waitFor(evil, 'window.__evil?.ready===true', 30000);

  currentCase = 'shell-bootstrap-no-terminal-secret';
  // 1. 受信 Shell 的 HTML/JS 不包含终端凭据，页面全局也没有终端控制器。
  const shellHtml = await (await fetch(fixture.shellOrigin + '/')).text();
  const shellJs = await (await fetch(fixture.shellOrigin + '/shell-client.js')).text();
  const shellSecrets = [shellHtml, shellJs].some(text =>
    text.includes(fixture.terminalToken) || text.includes('x-surface-token') || text.includes('terminal-byte'));
  assert.equal(shellSecrets, false, 'Shell assets carried terminal secrets');
  const shellGlobals = await ev(shell, '({surfaceA: typeof window.__surfaceA, shellKeys: Object.keys(window.__shell ?? {}).sort()})');
  assert.equal(shellGlobals.surfaceA, 'undefined');
  assert.deepEqual(shellGlobals.shellKeys, ['frame', 'inspect', 'post', 'ready']);
  record('shell-bootstrap-no-terminal-secret', {shellSecrets});

  currentCase = 'trusted-shell-frames-terminal-and-terminal-writes';
  // 2. 可信 Shell 以 iframe 嵌入终端 origin；终端帧自己在同源闭包里走完 bootstrap/create/write。
  fixture.approve('fixture-project');
  await shell.send('Page.bringToFront');
  const opened = await ev(shell, 'window.__shell.frame("terminal",' + JSON.stringify(fixture.terminalOrigin + '/') + ')');
  await waitUntil(() => fixture.created === 1 && fixture.writes === 1, 30000, 'terminal frame create and write');
  const terminalEvent = (path, extra = {}) => fixture.events.find(e =>
    e.server === 'terminal' && e.path === path && Object.entries(extra).every(([k, v]) => e[k] === v));
  const rootEvent = terminalEvent('/', {dest: 'iframe', accepted: true});
  const clientEvent = terminalEvent('/terminal-client.js', {dest: 'script', accepted: true});
  const bootEvent = terminalEvent('/bootstrap', {accepted: true});
  const createEvent = terminalEvent('/create', {accepted: true});
  const writeEvent = terminalEvent('/write', {accepted: true});
  assert.ok(rootEvent && clientEvent && bootEvent && createEvent && writeEvent,
    'allowed terminal frame did not complete its same-origin bootstrap chain');
  record('trusted-shell-frames-terminal-and-terminal-writes', {opened, created: fixture.created, writes: fixture.writes});

  currentCase = 'cross-origin-dom-and-location-isolated';
  // 3. 跨 origin DOM/位置不可读。
  const view = await ev(shell, 'window.__shell.inspect("terminal")');
  assert.equal(view.contentDocumentNull, true);
  assert.equal(view.href, null);
  assert.equal(view.error, 'SecurityError');
  record('cross-origin-dom-and-location-isolated', view);

  currentCase = 'shell-cross-origin-bootstrap-denied';
  // 4. Shell 直接跨 origin 取终端 bootstrap 被拒（服务端按 Sec-Fetch-Site 拒绝，且无 CORS）。
  const bootstrapAttempt = await ev(shell,
    'fetch(' + JSON.stringify(fixture.terminalOrigin + '/bootstrap') + ').then(r=>"status:"+r.status,e=>"blocked:"+e.name)');
  assert.ok(bootstrapAttempt === 'status:403' || bootstrapAttempt.startsWith('blocked:'), bootstrapAttempt);
  const bootstrapDenials = fixture.events.filter(e => e.path === '/bootstrap' && e.accepted === false);
  assert.ok(bootstrapDenials.some(e => e.site !== 'same-origin'), 'cross-origin bootstrap never reached server denial');
  const leaked = await ev(shell, 'document.documentElement.outerHTML.includes(' + JSON.stringify(fixture.terminalToken) + ')');
  assert.equal(leaked, false);
  record('shell-cross-origin-bootstrap-denied', {bootstrapAttempt, serverDenials: bootstrapDenials.length});

  currentCase = 'shell-origin-write-denied-even-with-leaked-custody';
  // 5. 故意把终端令牌与能力泄露给受信 Shell 页面，跨 origin 写入仍被服务端拒绝。
  const capability = fixture.issuedCapability();
  assert.equal(typeof capability, 'string');
  const attackBody = JSON.stringify({project: 'fixture-project', capability, bytes: 'leaked-byte'});
  const writeAttempt = await ev(shell, '(()=>{const o=' + JSON.stringify(fixture.terminalOrigin) + ';' +
    'return fetch(o+"/write",{method:"POST",headers:{"Content-Type":"application/json","x-surface-token":' +
    JSON.stringify(fixture.terminalToken) + '},body:' + JSON.stringify(attackBody) + '})' +
    '.then(r=>"status:"+r.status,e=>"blocked:"+e.name)})()');
  assert.ok(writeAttempt === 'status:403' || writeAttempt.startsWith('blocked:'), writeAttempt);
  assert.equal(fixture.writes, 1, 'cross-origin write with leaked credentials changed the write counter');
  const shellWriteDenial = fixture.events.some(e =>
    e.server === 'terminal' && e.path === '/write' && e.origin === fixture.shellOrigin && e.accepted === false);
  assert.ok(shellWriteDenial || writeAttempt.startsWith('blocked:'),
    'cross-origin write attempt left no server-side origin denial');
  record('shell-origin-write-denied-even-with-leaked-custody', {writeAttempt, writes: fixture.writes});

  currentCase = 'no-postmessage-write-bridge';
  // 6. 终端脚本不注册 message 监听：父页面 postMessage 任何"写入/控制"指令都无效果。
  const baselineWrites = fixture.writes;
  const posted = await ev(shell,
    '["write","input","resize","interrupt","close"].map(t=>window.__shell.post("terminal",{type:t,bytes:"pwn-byte",text:"pwn"}))');
  assert.deepEqual(posted, [true, true, true, true, true]);
  await sleep(500);
  assert.equal(fixture.writes, baselineWrites);
  const terminalJs = await (await fetch(fixture.terminalOrigin + '/terminal-client.js',
    {headers: {'Sec-Fetch-Site': 'same-origin'}})).text();
  assert.doesNotMatch(terminalJs, /addEventListener\(\s*['"]message['"]|onmessage\s*=|postMessage\s*\(/);
  record('no-postmessage-write-bridge', {writes: fixture.writes});

  currentCase = 'terminal-response-security-headers';
  // 7. 实时服务端响应头的精确策略（浏览器响应头不一定暴露给被拒帧，故直接读线上响应）。
  const probeUrl = fixture.terminalOrigin + '/evil-probe';
  const headerResponse = await fetch(probeUrl);
  assert.equal(headerResponse.status, 200);
  assert.equal(headerResponse.headers.get('content-security-policy'),
    "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors " + fixture.shellOrigin +
    "; base-uri 'none'; form-action 'none'");
  assert.equal(headerResponse.headers.get('x-frame-options'), null);
  assert.equal(headerResponse.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(headerResponse.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(headerResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headerResponse.headers.get('access-control-allow-origin'), null);
  record('terminal-response-security-headers', {frameAncestors: fixture.shellOrigin});

  currentCase = 'untrusted-origin-framing-denied';
  // 8. 不可信 origin 嵌入终端：导航到达终端服务并被浏览器按 CSP 拒绝，且不发终端脚本。
  await evil.send('Page.bringToFront');
  const logs = [], requests = new Map(), failures = [], responses = [];
  evil.on('Log.entryAdded', ({entry}) => logs.push({source: entry.source, text: entry.text}));
  evil.on('Network.requestWillBeSent', e => requests.set(e.requestId, e.request.url));
  evil.on('Network.loadingFailed', e => failures.push({
    requestId: e.requestId, errorText: e.errorText, blockedReason: e.blockedReason ?? null
  }));
  evil.on('Network.responseReceived', e => responses.push({
    url: e.response.url, status: e.response.status, headers: e.response.headers
  }));
  await evil.send('Log.enable');
  await evil.send('Network.enable');
  await ev(evil, 'window.__evil.frame("attack",' + JSON.stringify(probeUrl) + ')');
  const isSecurityLog = e => e.text.includes(fixture.terminalOrigin) &&
    /frame-ancestors|X-Frame-Options/i.test(e.text) && /refused|violat|blocked/i.test(e.text);
  const isBlockedFailure = e => requests.get(e.requestId) === probeUrl &&
    (e.errorText === 'net::ERR_BLOCKED_BY_RESPONSE' || e.blockedReason === 'csp');
  for (let i = 0; i < 120 && !logs.some(isSecurityLog) && !failures.some(isBlockedFailure); i++) await sleep(100);
  const securityLogs = logs.filter(isSecurityLog);
  const blockedFailures = failures.filter(isBlockedFailure);
  const framing = {
    positiveControlScriptLoaded: Boolean(clientEvent),
    deniedNavigationReachedServer: fixture.events.some(e =>
      e.server === 'terminal' && e.path === '/evil-probe' && e.dest === 'iframe' && e.accepted === true),
    deniedScriptRequested: fixture.events.some(e => e.path === '/terminal-client.js?evil-probe=1'),
    securityLogs,
    blockedFailures,
    navigationResponses: responses.filter(e => e.url === probeUrl).map(e => ({
      status: e.status, headers: e.headers
    })),
    frameTree: await evil.send('Page.getFrameTree')
  };
  await writeFile(join(evidence, 'surface-a-framing-diagnostics.json'), JSON.stringify(framing, null, 2));
  assert.ok(framing.deniedNavigationReachedServer, 'denied navigation never reached terminal server');
  assert.equal(framing.deniedScriptRequested, false, 'blocked frame requested terminal script');
  assert.ok(securityLogs.length || blockedFailures.length, 'no explicit browser framing-denial evidence');
  assert.equal(await ev(evil, 'document.querySelector("#attack").contentDocument===null'), true);
  assert.equal(fixture.writes, 1);
  record('untrusted-origin-framing-denied', {
    blocked: true, positiveControl: true, securityLogs: securityLogs.length, blockedFailures: blockedFailures.length
  });

  await writeFile(join(evidence, 'surface-a-summary.json'), JSON.stringify({
    status: 'passed',
    chrome: version.Browser,
    origins: {terminal: fixture.terminalOrigin, shell: fixture.shellOrigin, evil: fixture.evilOrigin},
    cases,
    events: fixture.events,
    created: fixture.created,
    writes: fixture.writes
  }, null, 2));
  assert.equal(cases.length, 8);
} catch (error) {
  // 保留首败现场：即使某步断言失败也写出当前阶段、已完成用例与事件，便于从 artifact 定位。
  try {
    await writeFile(join(evidence, 'surface-a-summary.json'), JSON.stringify({
      status: 'failed',
      chrome: version?.Browser ?? null,
      failedCase: currentCase,
      cases,
      origins: fixture ? {terminal: fixture.terminalOrigin, shell: fixture.shellOrigin, evil: fixture.evilOrigin} : null,
      events: fixture?.events ?? [],
      created: fixture?.created ?? null,
      writes: fixture?.writes ?? null,
      error: String(error?.stack ?? error)
    }, null, 2));
  } catch {}
  throw error;
} finally {
  shell?.close();
  evil?.close();
  if (browser) {
    try { await Promise.race([browser.send('Browser.close'), sleep(1500)]); } catch {}
    browser.close();
  }
  if (chrome.exitCode === null) chrome.kill();
  await fixture?.close();
}
