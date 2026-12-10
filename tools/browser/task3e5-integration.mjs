/**
 * TASK-3E-5 · 真实浏览器综合矩阵（E01–E08）观测脚本
 *
 * 复用 R3A 的 CDP 基础设施；不关闭 StrictMode、不改业务协议、不注入业务旁路。
 * 夹具只在页面加载前写入真实 V1 工作区记录 + 真实未保存标记记录；
 * 网络拦截只用于"让某个真实请求变慢 / 失败"，不改变业务判定。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeMarksForAutosave } from '../../apps/shell/src/state/unsaved-marks.ts';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = process.env.R3A_APP_URL ?? 'http://127.0.0.1:5178/';
const HOST = process.env.R3A_HOST_URL ?? 'http://127.0.0.1:5177';
const OUT = 'docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e5';

const scenario = process.argv[2] ?? 'E01';
const runId = process.argv[3] ?? `${scenario}-${Date.now()}`;
const delayMs = Number(process.argv[4] ?? '0');
const delayUrl = process.argv[5] ?? 'api/health';
const failSnapshot = process.argv.includes('--fail-snapshot');
const takeover = process.argv.includes('--takeover');
const twoPages = process.argv.includes('--two-pages');
const modeSwitch = process.argv.includes('--mode-switch');
const saveText = process.argv.includes('--save-text');
const noMarks = process.argv.includes('--no-marks');
const hostKey = process.argv.includes('--host-key') ? process.argv[process.argv.indexOf('--host-key') + 1] : null;

mkdirSync(OUT, { recursive: true });
mkdirSync(profileDir(), { recursive: true });
function profileDir() {
  return join(process.env.TEMP ?? 'C:/Users/Administrator/AppData/Local/Temp', `ws3e5-${runId}`);
}
const cdpPort = 9500 + (Number(process.env.R3A_CDP_SLOT ?? '0') % 100);
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${profileDir()}`,
  '--window-size=1500,950',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws;
let seq = 0;
const pending = new Map();
const events = [];
const started = Date.now();
let paused = 0;

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) return { error: res.exceptionDetails.text };
  return res.result.value;
}
async function waitCdp() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((x) => x.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not ready */ }
    await sleep(150);
  }
  throw new Error('CDP 未就绪');
}

/** 在页面外用真实 Writer 生成合法的未保存标记记录字节。 */
function seedMarksBytes(key) {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
  const result = writeMarksForAutosave(storage, key, {
    marks: [
      { projectId: 'proj-a', path: 'README.md' },
      { projectId: 'proj-a', path: 'notes.md' },
    ],
    carry: [{ projectId: 'proj-b', path: 'doc.md' }],
    degraded: false,
  }, { mode: 'multi', projects: ['proj-a', 'proj-b'] });
  if (!result.record.ok) throw new Error(`标记种子失败: ${result.record.reason}`);
  return {
    [`ws:workspace:v1:unsaved:${key}`]: map.get(`ws:workspace:v1:unsaved:${key}`),
    'ws:workspace:v1:unsaved:last': map.get('ws:workspace:v1:unsaved:last'),
  };
}

async function main() {
  ws = new WebSocket(await waitCdp());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
      return;
    }
    events.push({ at: Date.now() - started, ...m });
    if (m.method === 'Fetch.requestPaused') {
      const url = m.params.request.url;
      const id = m.params.requestId;
      if (delayMs > 0 && url.includes(delayUrl) && paused === 0) {
        paused += 1;
        setTimeout(() => send('Fetch.continueRequest', { requestId: id }).catch(() => {}), delayMs);
      } else if (failSnapshot && url.includes('/api/workspace/state')) {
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
      window.__wsFetchLog = [];
      const orig = window.fetch;
      window.fetch = function (...args) {
        const input = args[0];
        const u = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (u.includes('/api/')) window.__wsFetchLog.push({ t: Math.round(performance.now()), method: (args[1]&&args[1].method)||'GET', url: u });
        return orig.apply(this, args);
      };
    `,
  });
  await send('Page.navigate', { url: APP });
  for (let i = 0; i < 80; i += 1) {
    if ((await evaluate('document.readyState')) === 'complete') break;
    await sleep(100);
  }

  const key = hostKey ?? (await (await fetch(`${HOST}/api/health`)).json()).workspaceKey;
  const savedAt = new Date().toISOString();
  const record = {
    version: 1,
    workspaceKey: key,
    savedAt,
    ui: {
      navCollapsed: false, navKey: 'projects', treeCollapsed: false, auxCollapsed: false,
      auxTab: 'ai', layout: 'single', splitRatio: 50, focusedPane: 'primary',
    },
    activeProjectId: 'proj-a',
    expandedByProject: { 'proj-a': {} },
    tabs: [
      { projectId: 'proj-a', path: 'README.md', mode: 'live', hadUnsavedChanges: false },
      { projectId: 'proj-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
    ],
    panes: { primary: { tabIndex: 0, mode: 'editor' }, secondary: { tabIndex: null, mode: 'preview' } },
  };
  const marks = noMarks ? {} : seedMarksBytes(key);
  const seedObj = {
    [`ws:workspace:v1:record:${key}`]: JSON.stringify(record),
    'ws:workspace:v1:last': JSON.stringify({ version: 1, workspaceKey: key, savedAt }),
    ...marks,
  };
  await evaluate(`(() => { const s = ${JSON.stringify(JSON.stringify(seedObj))};
    for (const [k,v] of Object.entries(JSON.parse(s))) localStorage.setItem(k, v); return true; })()`);

  if (delayMs > 0 || failSnapshot) {
    const patterns = [];
    if (delayMs > 0) patterns.push({ urlPattern: `*${delayUrl}*`, requestStage: 'Request' });
    if (failSnapshot) patterns.push({ urlPattern: '*api/workspace/state*', requestStage: 'Request' });
    await send('Fetch.enable', { patterns });
  }

  events.length = 0;
  await send('Page.reload', { ignoreCache: true });
  const t0 = Date.now();
  let takeoverResult = null;
  let secondPageOk = null;
  let modeSwitchResult = null;
  let saveResult = null;
  if (takeover) {
    // 等到真实 Live 树里出现目标文件，再点它：确保用户操作真的成功，而不是失败打开
    for (let i = 0; i < 100; i += 1) {
      const found = await evaluate(
        `[...document.querySelectorAll('.tree__row--file')].some(x => (x.textContent||'').includes('notes.md'))`,
      );
      if (found === true) break;
      await sleep(100);
    }
    takeoverResult = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree__row--file')].find(x => (x.textContent||'').includes('notes.md'));
      if (row) row.click();
      return { clicked: !!row, at: Math.round(performance.now()), text: row ? (row.textContent||'').trim() : null };
    })()`);
  }
  if (modeSwitch) {
    // 用户取消/交叉：在恢复连接等待期间点真实文件 → 演示，制造一次真实模式切换
    for (let i = 0; i < 60; i += 1) {
      const log = await evaluate('window.__wsFetchLog ?? []');
      if (Array.isArray(log) && log.some((x) => x.url.includes('/api/health'))) break;
      await sleep(50);
    }
    modeSwitchResult = await evaluate(`(() => {
      const btn = (label) => [...document.querySelectorAll('button')].find(x => x.textContent.trim() === label);
      const a = btn('真实文件'); if (a) a.click();
      const b = btn('演示'); if (b) b.click();
      return { live: !!a, demo: !!b, at: Math.round(performance.now()) };
    })()`);
  }
  if (twoPages) {
    await sleep(600);
    // 用 CDP 浏览器端点再开一个真实页面（headless 下 window.open 会被拦）
    const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
    const browserWs = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { browserWs.onopen = resolve; browserWs.onerror = reject; });
    browserWs.send(JSON.stringify({ id: 9001, method: 'Target.createTarget', params: { url: APP } }));
    await sleep(1800);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    secondPageOk = list.filter((x) => x.type === 'page' && x.url.startsWith('http://127.0.0.1:5178')).length >= 2;
    browserWs.close();
  }

  let projection = null;
  for (let i = 0; i < 90; i += 1) {
    await sleep(150);
    projection = await evaluate('window.__wsLifecycle ? window.__wsLifecycle() : null');
    const labels = await evaluate(`[...document.querySelectorAll('.gtab__label')].map(x => (x.textContent||'').trim())`);
    if ((projection && projection.tabs?.length >= 2) || (Array.isArray(labels) && labels.length >= 2)) {
      await sleep(1000);
      break;
    }
  }
  await sleep(400);

  if (saveText) {
    const focused = await evaluate(`(() => { const ta = document.querySelector('.editor__area'); if (!ta) return false; ta.focus(); return true; })()`);
    await send('Input.insertText', { text: '\nE08 正文保存回归\n' });
    await sleep(500);
    const tail = await evaluate(`(() => { const ta = document.querySelector('.editor__area'); return ta ? ta.value.slice(-24) : null; })()`);
    const edited = { focused, tail };
    saveResult = { edited, clicked: await evaluate(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '保存');
      if (b) b.click(); return !!b;
    })()`) };
    await sleep(1500);
  }

  const after = await evaluate(`(() => { const out = {}; for (let i=0;i<localStorage.length;i++) {
    const k = localStorage.key(i); const v = localStorage.getItem(k);
    out[k] = { bytes: v ? new Blob([v]).size : 0, value: v };
  } return out; })()`);
  const fetchLog = await evaluate('window.__wsFetchLog ?? []');
  const dom = await evaluate(`({
    tabs: [...document.querySelectorAll('[role="tab"]')].map(x => (x.textContent||'').trim()),
    labels: [...document.querySelectorAll('.gtab__label')].map(x => (x.textContent||'').trim()),
    body: (document.body.innerText || '').slice(0, 2200)
  })`);
  const network = events
    .filter((e) => e.method === 'Network.requestWillBeSent' && e.params.request.url.includes('/api/'))
    .map((e) => ({ at: e.at, url: e.params.request.url.replace('http://127.0.0.1:5178', ''), method: e.params.request.method }));
  const responses = events
    .filter((e) => e.method === 'Network.responseReceived' && e.params.response.url.includes('/api/'))
    .map((e) => ({ at: e.at, url: e.params.response.url.replace('http://127.0.0.1:5178', ''), status: e.params.response.status }));

  const marksBefore = seedObj['ws:workspace:v1:unsaved:' + key] ?? null;
  const marksAfter = after['ws:workspace:v1:unsaved:' + key]?.value ?? null;
  const report = {
    runId, scenario, startedAt: new Date(started).toISOString(), elapsedMs: Date.now() - t0,
    seededKey: key,
    options: { delayMs, delayUrl, failSnapshot, takeover, twoPages, noMarks },
    takeoverResult,
    secondPageOk,
    modeSwitchResult,
    saveResult,
    counts: {
      health: network.filter((n) => n.url.includes('/api/health')).length,
      snapshot: network.filter((n) => n.url.includes('/api/workspace/state')).length,
      open: network.filter((n) => n.url.includes('/api/open')).length,
    },
    fetchLog, network, responses,
    projection, dom, storage: after,
    marksProtection: {
      seededBytes: marksBefore === null ? null : new Blob([marksBefore]).size,
      observedBytes: after['ws:workspace:v1:unsaved:' + key]?.bytes ?? null,
      identical: marksBefore === null ? null : marksBefore === marksAfter,
    },
  };
  const path = join(OUT, `${runId}.json`);
  writeFileSync(path, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(JSON.stringify({
    path, counts: report.counts, marksProtection: report.marksProtection,
    mode: projection?.mode ?? null,
    tabs: projection?.tabs?.map((t) => t.docId) ?? null,
    labels: dom.labels,
    notice: (dom.body.match(/已[^\n]*(?:恢复|标记)[^\n]*/g) ?? []).slice(0, 4),
    takeoverResult,
    secondPageOk,
    modeSwitchResult,
    saveResult,
  }, null, 2) + '\n');
}

try {
  await main();
} catch (err) {
  process.stderr.write(`3E5 browser error: ${err.stack ?? err}\n`);
  process.exitCode = 2;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill('SIGKILL');
}
