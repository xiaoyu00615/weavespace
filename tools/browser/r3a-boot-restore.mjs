/**
 * TASK-3E-4-R3A · StrictMode 启动恢复的真实浏览器观测脚本
 *
 * 只做观测：不改生产代码、不桩掉 React StrictMode、不用 fake Host。
 * - 真实 Chrome headless（CDP 控制） + 真实 Vite dev server（源码直出）
 * - 真实 Host（`--workspace <workspace.json>` 静态 Multi），真实 `/api/*`
 * - 真实 V1 localStorage 历史记录（两个可恢复文件标签）
 *
 * 采集：fetch 调用序、Network 事件、window.__wsLifecycle() 投影、真实 DOM 标签、
 * localStorage 字节（V1 / last / unsaved marks）。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = process.env.R3A_APP_URL ?? 'http://127.0.0.1:5178/';
const HOST = 'http://127.0.0.1:5177';
const OUT = 'docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r3a';

const scenario = process.argv[2] ?? 'B1';
const runId = process.argv[3] ?? `${scenario}-${Date.now()}`;
const delayFirstHealth = Number(process.argv[4] ?? '0');
const takeover = process.argv.includes('--takeover');
const failSnapshot = process.argv.includes('--fail-snapshot');
const hostKey = process.argv.includes('--host-key') ? process.argv[process.argv.indexOf('--host-key') + 1] : null;

if (!['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'].includes(scenario)) {
  throw new Error(`未知场景: ${scenario}`);
}

const cdpPort = 9400 + (Number(process.env.R3A_CDP_SLOT ?? '0') % 100);
const profile = join(process.env.TEMP ?? 'C:/Users/Administrator/AppData/Local/Temp', `r3a-chrome-${runId}`);
mkdirSync(profile, { recursive: true });
mkdirSync(OUT, { recursive: true });

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--window-size=1500,950',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitCdp() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await res.json();
      const page = list.find((item) => item.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* Chrome 还未起来 */
    }
    await sleep(150);
  }
  throw new Error('CDP 未就绪');
}

let ws;
let seq = 0;
const pending = new Map();
const events = [];
const started = Date.now();

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, awaitPromise = false) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (result.exceptionDetails) {
    return { error: result.exceptionDetails.text, detail: JSON.stringify(result.exceptionDetails.exception?.description ?? '') };
  }
  return result.result.value;
}

let healthPausedCount = 0;
let snapshotPausedCount = 0;

async function main() {
  const wsUrl = await waitCdp();
  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const p = pending.get(message.id);
      if (p) {
        pending.delete(message.id);
        if (message.error) p.reject(new Error(JSON.stringify(message.error)));
        else p.resolve(message.result);
      }
      return;
    }
    events.push({ at: Date.now() - started, ...message });
    if (message.method === 'Fetch.requestPaused') {
      const url = message.params.request.url;
      const id = message.params.requestId;
      if (url.includes('/api/health') && delayFirstHealth > 0 && healthPausedCount === 0) {
        healthPausedCount += 1;
        setTimeout(() => send('Fetch.continueRequest', { requestId: id }).catch(() => {}), delayFirstHealth);
      } else if (url.includes('/api/workspace/state') && failSnapshot) {
        snapshotPausedCount += 1;
        send('Fetch.failRequest', { requestId: id, errorReason: 'Failed' }).catch(() => {});
      } else {
        send('Fetch.continueRequest', { requestId: id }).catch(() => {});
      }
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__r3aFetchLog = [];
      const __r3aOrigFetch = window.fetch;
      window.fetch = function (...args) {
        const input = args[0];
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        const method = (args[1] && args[1].method) || (input && input.method) || 'GET';
        if (url.includes('/api/')) window.__r3aFetchLog.push({ t: Math.round(performance.now()), method, url });
        return __r3aOrigFetch.apply(this, args);
      };
    `,
  });

  await send('Page.navigate', { url: APP });
  for (let i = 0; i < 80; i += 1) {
    const ready = await evaluate('document.readyState');
    if (ready === 'complete') break;
    await sleep(100);
  }

  // 二次加载前写入真实 V1 历史记录（B2 不写）
  let seededKey = null;
  if (scenario !== 'B2') {
    const key = hostKey ?? (await (await fetch(`${HOST}/api/health`)).json()).workspaceKey;
    seededKey = key;
    const savedAt = new Date().toISOString();
    const record = {
      version: 1,
      workspaceKey: key,
      savedAt,
      ui: {
        navCollapsed: false,
        navKey: 'projects',
        treeCollapsed: false,
        auxCollapsed: false,
        auxTab: 'ai',
        layout: 'single',
        splitRatio: 50,
        focusedPane: 'primary',
      },
      activeProjectId: 'proj-a',
      expandedByProject: { 'proj-a': {} },
      tabs: [
        { projectId: 'proj-a', path: 'README.md', mode: 'live', hadUnsavedChanges: false },
        { projectId: 'proj-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
      ],
      panes: {
        primary: { tabIndex: 0, mode: 'editor' },
        secondary: { tabIndex: null, mode: 'preview' },
      },
    };
    await evaluate(
      `(() => { const k = ${JSON.stringify(key)}; const r = ${JSON.stringify(JSON.stringify(record))};
        localStorage.setItem('ws:workspace:v1:record:' + k, r);
        localStorage.setItem('ws:workspace:v1:last', JSON.stringify({version:1, workspaceKey:k, savedAt:${JSON.stringify(savedAt)}}));
        return true; })()`,
    );
  }

  // 拦截只在准备复现的场景里启用，确保"第一次 health"就是本次 reload 的恢复连接
  if (delayFirstHealth > 0 || failSnapshot) {
    const patterns = [];
    if (delayFirstHealth > 0) patterns.push({ urlPattern: '*api/health*', requestStage: 'Request' });
    if (failSnapshot) patterns.push({ urlPattern: '*api/workspace/state*', requestStage: 'Request' });
    await send('Fetch.enable', { patterns });
  }

  events.length = 0;
  const t0 = Date.now();
  await send('Page.reload', { ignoreCache: true });
  let takeoverResult = null;
  if (takeover) {
    // 等到恢复连接真的发出（fetch 日志可见 /api/health）再接管，避免抢在 React 挂载之前
    for (let i = 0; i < 60; i += 1) {
      const log = await evaluate('window.__r3aFetchLog ?? []');
      if (Array.isArray(log) && log.some((x) => x.url.includes('/api/health'))) break;
      await sleep(50);
    }
    // 用户接管：点开一棵演示树里的真实文件行 → openNode → restorer.noteInteraction()
    // （点"演示"按钮在启动阶段本来就是 demo，会被 switchMode 早退，不构成接管）
    takeoverResult = await evaluate(
      `(() => { const el = document.querySelector('.tree__row--file'); if (el) el.click();
        return {clicked: !!el, at: Math.round(performance.now())}; })()`,
    );
  }

  let projection = null;
  for (let i = 0; i < 90; i += 1) {
    await sleep(150);
    projection = await evaluate('window.__wsLifecycle ? window.__wsLifecycle() : null');
    const prodTabs = await evaluate(
      `[...document.querySelectorAll('.gtab__label')].map(x => (x.textContent||'').trim())`,
    );
    if (
      (projection && !projection.error && projection.tabs?.length >= 2) ||
      (Array.isArray(prodTabs) && prodTabs.some((t) => t.includes('README.md')) && prodTabs.some((t) => t.includes('notes.md')))
    ) {
      await sleep(1000); // 等 400ms 自动保存真正落盘
      break;
    }
  }
  await sleep(400);

  const finalProjection = await evaluate('window.__wsLifecycle ? window.__wsLifecycle() : null');
  const domTabs = await evaluate(
    `[...document.querySelectorAll('[role="tab"]')].map(x => ({ text: (x.textContent||'').trim(), label: x.querySelector('.gtab__label')?.textContent||null }))`,
  );
  const domProbe = await evaluate(
    `({
      gtabLabels: [...document.querySelectorAll('.gtab__label')].map(x => (x.textContent||'').trim()),
      gtabCount: document.querySelectorAll('.gtab').length,
      openedDocCount: document.querySelectorAll('.docbar__item, .opened-doc').length,
      bodyText: (document.body.innerText || '').slice(0, 1800)
    })`,
  );
  const exceptions = events
    .filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.text ?? JSON.stringify(e.params));
  const fetchLog = await evaluate('window.__r3aFetchLog ?? []');
  const storage = await evaluate(
    `(() => { const out = {}; for (let i=0;i<localStorage.length;i++) { const k=localStorage.key(i); const v=localStorage.getItem(k); out[k] = {bytes: v ? new Blob([v]).size : 0, value: v}; } return out; })()`,
  );

  const network = events
    .filter((e) => e.method === 'Network.requestWillBeSent' && e.params.request.url.includes('/api/'))
    .map((e) => ({ at: e.at, url: e.params.request.url, method: e.params.request.method, id: e.params.requestId }));
  const responses = events
    .filter((e) => e.method === 'Network.responseReceived' && e.params.response.url.includes('/api/'))
    .map((e) => ({ at: e.at, url: e.params.response.url, status: e.params.response.status }));

  const report = {
    runId,
    scenario,
    startedAt: new Date(started).toISOString(),
    elapsedMs: Date.now() - t0,
    seededKey,
    options: { delayFirstHealth, takeover, failSnapshot, takeoverResult },
    counts: {
      healthRequests: network.filter((n) => n.url.includes('/api/health')).length,
      snapshotRequests: network.filter((n) => n.url.includes('/api/workspace/state')).length,
      openRequests: network.filter((n) => n.url.includes('/api/open')).length,
      fetchLogHealth: (fetchLog ?? []).filter((n) => n.url.includes('/api/health')).length,
    },
    fetchLog,
    network,
    responses,
    projection: finalProjection,
    domTabs,
    domProbe,
    exceptions,
    storage,
  };
  const path = join(OUT, `${runId}.json`);
  writeFileSync(path, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(
    JSON.stringify(
      {
        path,
        counts: report.counts,
        mode: finalProjection?.mode ?? null,
        workspaceKey: finalProjection?.workspaceKey ?? null,
        notice: finalProjection?.notice ?? null,
        tabs: finalProjection?.tabs?.map((t) => t.docId) ?? null,
        domTabs,
        fetchLogEntryUrls: (fetchLog ?? []).map((n) => n.url.replace('http://127.0.0.1:5178', '')),
        storageKeys: Object.keys(storage ?? {}),
      },
      null,
      2,
    ) + '\n',
  );
}

try {
  await main();
} catch (err) {
  process.stderr.write(`R3A browser error: ${err.stack ?? err}\n`);
  process.exitCode = 2;
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  chrome.kill('SIGKILL');
}
