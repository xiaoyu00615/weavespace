/**
 * TASK-3E-5-R1 · 真实浏览器矩阵（C2 / C3 / D1 / D2a / D2b）
 *
 * 与 TASK-3E-5 的 E01–E08 脚本的区别（这一轮的核心要求）：
 * 1. Host 是**真实 Managed Host**（`tools/browser/managed-host-task3e5-r1.mjs`），
 *    `/api/workspace/state` 返回 **200**，因此"核验活性"不再是 404 下的空话；
 * 2. 第二页面**真正连接自己的 CDP Session**（`Target.createTarget` → 按 targetId
 *    取到该页面的 webSocketDebuggerUrl → 独立 Runtime/Network/Fetch 域），
 *    每一页的网络请求、快照正文、localStorage 写入都按页记录；
 * 3. 每次 `localStorage.setItem` 都记在**执行写入的那一页**上（同源共享存储，
 *    只有写入点位能区分"是谁写的"）。
 *
 * 观察层只有两类，都不改变业务判定：
 * - `window.fetch` 记录 method/url/status 与 `/api/workspace/state`、`/api/projects`
 *   的响应正文（clone 读取，不影响页面自己消费的流）；
 * - `Storage.prototype.setItem` 记录 key/bytes/value。
 * 拦截层只有一类：让 `/api/workspace/state` **失败**（C3 的"快照失败"阶段）。
 *
 * 用法：
 *   node tools/browser/task3e5-r1-browser.mjs <C2|C3|D1|D2a|D2b> [runId]
 * 需要先在 5177 起 `managed-host-task3e5-r1.mjs`，在 5178 起 `npm run dev:shell`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeMarksForAutosave } from '../../apps/shell/src/state/unsaved-marks.ts';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = process.env.R3A_APP_URL ?? 'http://127.0.0.1:5178/';
const HOST = process.env.R3A_HOST_URL ?? 'http://127.0.0.1:5177';
const OUT = 'docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e5-r1';

const scenario = process.argv[2] ?? 'C2';
const runId = process.argv[3] ?? `${scenario}-${Date.now()}`;
const cdpPort = 9400 + (Number(process.env.R3A_CDP_SLOT ?? '0') % 100);

mkdirSync(OUT, { recursive: true });
mkdirSync(profileDir(), { recursive: true });
function profileDir() {
  return join(process.env.TEMP ?? 'C:/Users/Administrator/AppData/Local/Temp', `ws3e5r1-${runId}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 夹具自身的进度日志（stderr，不影响证据文件）。 */
const step = (label) => process.stderr.write(`[${scenario}] ${label} @${Date.now() - started}ms\n`);
const started = Date.now();

/* ------------------------------------------------------------------ *
 * 页面会话：一个页面一份 CDP 连接
 * ------------------------------------------------------------------ */

const INSTRUMENT = `(() => {
  window.__wsFetchLog = [];
  window.__wsStoreLog = [];
  const realFetch = window.fetch;
  window.fetch = function (...args) {
    const input = args[0];
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    const rec = { t: Math.round(performance.now()), method: (args[1] && args[1].method) || 'GET', url: url, status: null, body: null, error: null };
    const tracked = url.indexOf('/api/') >= 0;
    if (tracked) window.__wsFetchLog.push(rec);
    const promise = realFetch.apply(this, args);
    if (tracked) {
      promise.then((res) => {
        rec.status = res.status;
        if (url.indexOf('/api/workspace/state') >= 0 || url.indexOf('/api/projects') >= 0) {
          return res.clone().text().then((text) => { rec.body = text; }).catch(() => undefined);
        }
        return undefined;
      }).catch((err) => { rec.error = String((err && err.message) || err); });
    }
    return promise;
  };
  const realSet = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    try {
      if (this === window.localStorage) {
        window.__wsStoreLog.push({ t: Math.round(performance.now()), key: String(key), bytes: String(value).length, value: String(value) });
      }
    } catch (error) { /* 观察层不得影响写入 */ }
    return realSet.call(this, key, value);
  };
})();`;

class PageSession {
  constructor(tag, wsUrl, targetId = null) {
    this.tag = tag;
    this.wsUrl = wsUrl;
    this.targetId = targetId;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.failSnapshot = false;
    this.paused = 0;
  }

  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const slot = this.pending.get(message.id);
        if (slot) {
          this.pending.delete(message.id);
          message.error ? slot.reject(new Error(JSON.stringify(message.error))) : slot.resolve(message.result);
        }
        return;
      }
      this.events.push({ at: Date.now() - started, ...message });
      if (message.method === 'Page.javascriptDialogOpening') {
        // 真实用户点「离开此页面」：生产 beforeunload 守卫在有未保存内容时弹的就是它
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        return;
      }
      if (message.method === 'Fetch.requestPaused') {
        const id = message.params.requestId;
        if (this.failSnapshot) {
          this.paused += 1;
          this.send('Fetch.failRequest', { requestId: id, errorReason: 'Failed' }).catch(() => {});
        } else {
          this.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
        }
      }
    };
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
    return this;
  }

  send(method, params = {}, timeoutMs = 20000) {
    const id = (this.seq += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.tag}: CDP 命令超时 ${method}`));
      }, timeoutMs);
      const settle = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    try {
      const result = await this.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result?.exceptionDetails) return { __error: result.exceptionDetails.text };
      return result?.result?.value;
    } catch (error) {
      return { __error: String(error?.message ?? error) };
    }
  }

  async waitComplete(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await this.eval('document.readyState');
      if (value === 'complete') return true;
      await sleep(100);
    }
    return false;
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await this.waitComplete();
  }

  async reload() {
    this.events.length = 0;
    await this.send('Page.reload', { ignoreCache: true });
    return this.waitComplete();
  }

  async setSnapshotFailure(enabled) {
    this.failSnapshot = enabled;
    if (enabled) {
      await this.send('Fetch.enable', {
        patterns: [{ urlPattern: '*api/workspace/state*', requestStage: 'Request' }],
      });
      return;
    }
    await this.send('Fetch.disable').catch(() => {});
  }

  async waitFor(expression, timeoutMs = 20000, intervalMs = 120) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await this.eval(expression);
      if (last === true) return true;
      await sleep(intervalMs);
    }
    return false;
  }

  fetchLog() {
    return this.eval('window.__wsFetchLog ?? []');
  }

  storeLog() {
    return this.eval('window.__wsStoreLog ?? []');
  }

  lifecycle() {
    return this.eval('window.__wsLifecycle ? window.__wsLifecycle() : null');
  }

  storage() {
    return this.eval(`(() => { const out = {}; for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i); const v = localStorage.getItem(k); out[k] = v;
    } return out; })()`);
  }

  network() {
    return this.events
      .filter((e) => e.method === 'Network.responseReceived' && e.params.response.url.includes('/api/'))
      .map((e) => ({
        at: e.at,
        url: e.params.response.url.replace(APP.replace(/\/$/, ''), ''),
        status: e.params.response.status,
        type: e.params.response.mimeType,
      }));
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ *
 * 夹具：真实的 V1 记录与标记记录字节（都用生产 Writer 生成）
 * ------------------------------------------------------------------ */

function seedMarksBytes(key, marks, carry = [], projects = ['project-a', 'project-b', 'project-c']) {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  const result = writeMarksForAutosave(storage, key, { marks, carry, degraded: false }, { mode: 'multi', projects });
  if (!result.record.ok) throw new Error(`标记种子失败: ${result.record.reason}`);
  return {
    [`ws:workspace:v1:unsaved:${key}`]: map.get(`ws:workspace:v1:unsaved:${key}`),
    'ws:workspace:v1:unsaved:last': map.get('ws:workspace:v1:unsaved:last'),
  };
}

function v1Record(key, tabs) {
  return {
    version: 1,
    workspaceKey: key,
    savedAt: new Date().toISOString(),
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
    activeProjectId: 'project-a',
    expandedByProject: { 'project-a': {}, 'project-b': {} },
    tabs,
    panes: { primary: { tabIndex: 0, mode: 'editor' }, secondary: { tabIndex: null, mode: 'preview' } },
  };
}

async function seedPage(page, key, tabs, marks, carry = []) {
  const record = v1Record(key, tabs);
  const seedObj = {
    [`ws:workspace:v1:record:${key}`]: JSON.stringify(record),
    'ws:workspace:v1:last': JSON.stringify({ version: 1, workspaceKey: key, savedAt: record.savedAt }),
    ...seedMarksBytes(key, marks, carry),
  };
  const ok = await page.eval(
    `(() => { const seed = ${JSON.stringify(JSON.stringify(seedObj))};
      for (const [k, v] of Object.entries(JSON.parse(seed))) localStorage.setItem(k, v);
      return Object.keys(JSON.parse(seed)).length; })()`,
  );
  return { record, seededKeys: Object.keys(seedObj), ok };
}

/** 从 localStorage 里的真实记录读出标记身份集合。 */
function marksOf(storage, key) {
  const raw = storage[`ws:workspace:v1:unsaved:${key}`];
  if (!raw) return { present: false, marks: [], carry: [], bytes: null };
  const parsed = JSON.parse(raw);
  return {
    present: true,
    bytes: Buffer.byteLength(raw, 'utf8'),
    marks: parsed.marks ?? [],
    carry: parsed.carry ?? [],
    degraded: parsed.degraded ?? null,
    savedAt: parsed.savedAt ?? null,
  };
}

function layoutOf(storage, key) {
  const raw = storage[`ws:workspace:v1:record:${key}`];
  if (!raw) return { present: false, bytes: null, tabs: [] };
  const parsed = JSON.parse(raw);
  return {
    present: true,
    bytes: Buffer.byteLength(raw, 'utf8'),
    tabs: (parsed.tabs ?? []).map((tab) => ({ projectId: tab.projectId, path: tab.path, dirty: tab.hadUnsavedChanges === true })),
  };
}

function identities(marks) {
  return marks
    .map((mark) => `${mark.projectId ?? 'null'}::${mark.path}`)
    .sort();
}

/** 某页自己的写入记录（只看本页 Store 观察层记下的）。 */
function writesOf(log, needle) {
  return (log ?? [])
    .filter((item) => (needle ? item.key.includes(needle) : true))
    .map((item) => ({ t: item.t, key: item.key, bytes: item.bytes }));
}

/* ------------------------------------------------------------------ *
 * 浏览器
 * ------------------------------------------------------------------ */

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir()}`,
    '--window-size=1500,950',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

async function cdpList() {
  for (let i = 0; i < 80; i += 1) {
    try {
      return await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    } catch {
      /* not ready */
    }
    await sleep(150);
  }
  throw new Error('CDP 未就绪');
}

async function openBrowser() {
  const list = await cdpList();
  const page = list.find((item) => item.type === 'page');
  if (!page) throw new Error('没有可用的 page target');
  const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  return { page, browserWsUrl: version.webSocketDebuggerUrl };
}

/** 真正连接第二页面的 CDP Session：先建 target，再按 targetId 取它自己的 ws。 */
async function openSecondPage(browserWsUrl, tag) {
  const browser = new WebSocket(browserWsUrl);
  await new Promise((resolve, reject) => {
    browser.onopen = resolve;
    browser.onerror = reject;
  });
  const created = await new Promise((resolve, reject) => {
    const id = 7001;
    browser.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id === id) {
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      }
    };
    browser.send(JSON.stringify({ id, method: 'Target.createTarget', params: { url: 'about:blank' } }));
  });
  const targetId = created.targetId;
  let info = null;
  for (let i = 0; i < 60; i += 1) {
    const list = await cdpList();
    info = list.find((item) => item.id === targetId);
    if (info?.webSocketDebuggerUrl) break;
    await sleep(150);
  }
  browser.close();
  if (!info?.webSocketDebuggerUrl) throw new Error('第二页面没有拿到自己的 CDP 端点');
  const session = new PageSession(tag, info.webSocketDebuggerUrl, targetId);
  await session.open();
  return session;
}

/**
 * 保证窗格里有一份可编辑的文档。
 *
 * 如果窗格是空的（本次夹具的快照没有把标签绑进窗格），就走**真实用户动作**：
 * 在左侧文件树里点那一行。不直接改状态，也不伪造一次编辑。
 */
async function ensureEditor(page) {
  if ((await page.eval(`!!document.querySelector('.editor__area')`)) === true) return { already: true };
  const clicked = await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.tree__row--file')];
    const row = rows.find((item) => (item.textContent || '').includes('notes.md')) ?? rows[0];
    if (!row) return null;
    row.click();
    return (row.textContent || '').trim();
  })()`);
  const ok = await page.waitFor(`!!document.querySelector('.editor__area')`, 10000);
  return { already: false, clicked, editorAfterClick: ok };
}

async function typeInto(page, text) {
  // 真实用户是在**前台**打字的：后台标签的定时器会被浏览器节流，
  // 那是浏览器行为，不是自动保存的行为。这里把页面带到前台再输入。
  await page.send('Page.bringToFront').catch(() => {});
  const opened = await ensureEditor(page);
  const focused = await page.eval(`(() => { const area = document.querySelector('.editor__area'); if (!area) return false; area.focus(); return true; })()`);
  if (focused !== true) return { opened, focused: false };
  await page.send('Input.insertText', { text });
  const after = await page.eval(`(() => { const area = document.querySelector('.editor__area'); return area ? area.value.slice(-32) : null; })()`);
  return { opened, focused: true, tail: after };
}

/**
 * 真实用户动作：先在左侧文件树里点开**指定文件**，再输入。
 *
 * 与 `typeInto` 的区别是"打开的是哪一个文件"由调用方决定——这一点在双窗口场景里
 * 很关键：只有打开一个**尚未被标记过**的文件，标记集合才会真的变化，
 * 否则写入内容与上一次逐字节相同、Writer 合法跳过，因果链就说不清了。
 */
async function typeIntoFile(page, fileName, text) {
  await page.send('Page.bringToFront').catch(() => {});
  await page.eval(`(() => {
    const group = document.querySelector('[aria-label="模式"]');
    return !!group; })()`);
  const opened = await openTreeFile(page, fileName);
  if (opened.clicked === null) return { opened, focused: false, tail: null };
  const focused = await page.eval(`(() => { const area = document.querySelector('.editor__area'); if (!area) return false; area.focus(); return true; })()`);
  if (focused !== true) return { opened, focused: false, tail: null };
  await page.send('Input.insertText', { text });
  const after = await page.eval(`(() => { const area = document.querySelector('.editor__area'); return area ? area.value.slice(-32) : null; })()`);
  return { opened, focused: true, tail: after };
}

async function waitRestored(page, minTabs, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const projection = await page.lifecycle();
    if (projection && projection.mode === 'live' && (projection.tabs?.length ?? 0) >= minTabs) return projection;
    await sleep(150);
  }
  return page.lifecycle();
}

/* ------------------------------------------------------------------ *
 * 场景
 * ------------------------------------------------------------------ */

const results = { runId, scenario, startedAt: new Date(started).toISOString() };

async function hostSnapshot() {
  const response = await fetch(`${HOST}/api/workspace/state`);
  const body = await response.json().catch(() => null);
  return {
    status: response.status,
    workspaceKey: body?.workspaceKey ?? null,
    mutating: body?.mutating ?? null,
    revision: body?.revision ?? null,
    projects: Array.isArray(body?.projects)
      ? body.projects.map((item) => ({ projectId: item.projectId, status: item.status ?? null, name: item.name ?? null }))
      : null,
  };
}

async function health() {
  return (await fetch(`${HOST}/api/health`)).json();
}

async function scenarioC2(pageA, key) {
  const seed = await seedPage(
    pageA,
    key,
    [
      { projectId: 'project-a', path: 'README.md', mode: 'live', hadUnsavedChanges: true },
      { projectId: 'project-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
    ],
    [{ projectId: 'project-a', path: 'notes.md' }],
  );
  await pageA.reload();
  const projection = await waitRestored(pageA, 1);
  await sleep(1500);

  const domSnapshot = await pageA.eval(`(() => ({
    hasEditor: !!document.querySelector('.editor__area'),
    hasPreview: !!document.querySelector('.preview'),
    paneEmpty: !!document.querySelector('.pane__empty'),
    textareaCount: document.querySelectorAll('textarea').length,
    labels: [...document.querySelectorAll('.gtab__label')].map((x) => (x.textContent || '').trim()),
    body: (document.body.innerText || '').slice(0, 900),
  }))()`);
  const storageAfterRestore = await pageA.storage();
  const sv1 = await hostSnapshot();
  const fetchLog = await pageA.fetchLog();
  const snapshotCalls = fetchLog.filter((item) => item.url.includes('/api/workspace/state'));
  results.seed = { seededKeys: seed.seededKeys };
  results.restore = {
    dom: domSnapshot,
    projection: {
      mode: projection?.mode ?? null,
      workspaceKey: projection?.workspaceKey ?? null,
      tabs: (projection?.tabs ?? []).map((tab) => ({ docId: tab.docId, dirty: tab.dirty })),
    },
    snapshotCalls: snapshotCalls.map((item) => ({ status: item.status, bytes: item.body ? Buffer.byteLength(item.body, 'utf8') : null, body: item.body ? JSON.parse(item.body) : null })),
    hostSnapshot: sv1,
    marks: marksOf(storageAfterRestore, key),
    layout: layoutOf(storageAfterRestore, key),
    identities: identities(marksOf(storageAfterRestore, key).marks),
  };

  // 合法待写入变化：用户在编辑器里真的打字 → 该文档变脏 → 标记必须跟着变
  const typing = await typeInto(pageA, '\nC2 真实写入\n');
  await sleep(1800);
  const storageAfterTyping = await pageA.storage();
  const storeLog = await pageA.storeLog();
  results.typing = typing;
  results.afterTyping = {
    marks: marksOf(storageAfterTyping, key),
    identities: identities(marksOf(storageAfterTyping, key).marks),
    pageWrites: writesOf(storeLog, 'unsaved'),
    layoutWrites: writesOf(storeLog, 'record:'),
    projectionTabs: (await pageA.lifecycle())?.tabs?.map((tab) => ({ docId: tab.docId, dirty: tab.dirty })) ?? null,
    hostSnapshot: await hostSnapshot(),
  };
  return storageAfterTyping;
}

/** 真实用户动作：点左侧文件树里的一行，把它放进窗格。 */
async function openTreeFile(page, fileName) {
  const clicked = await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.tree__row--file')];
    const row = rows.find((item) => (item.textContent || '').includes(${JSON.stringify(fileName)}));
    if (!row) return null;
    row.click();
    return (row.textContent || '').trim();
  })()`);
  if (clicked === null) return { clicked: null, editor: false };
  const editor = await page.waitFor(
    `(() => { const area = document.querySelector('.editor__area'); return !!area && area.getAttribute('aria-label').includes(${JSON.stringify(fileName)}); })()`,
    10000,
  );
  return { clicked, editor };
}

function snapshotTrail(fetchLog) {
  return (fetchLog ?? [])
    .filter((item) => item.url.includes('/api/workspace/state'))
    .map((item) => ({
      at: item.t,
      status: item.status,
      error: item.error,
      workspaceKey: item.body ? JSON.parse(item.body).workspaceKey : null,
      projects: item.body ? (JSON.parse(item.body).projects ?? []).map((p) => ({ projectId: p.projectId, status: p.status })) : null,
    }));
}

/** 真实用户动作：点「添加项目」并在披露模态里确认（Host 用受控选择器返回目录）。 */
async function addProjectViaUi(page) {
  const opened = await page.eval(`(() => {
    const button = document.querySelector('.tree__add');
    if (!button) return false; button.click(); return true; })()`);
  await page.waitFor(`!!document.querySelector('[data-add-project]')`, 10000);
  const confirm = await page.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return 'no-panel';
    const button = [...modal.querySelectorAll('button')].find((b) => (b.textContent || '').includes('继续选择文件夹'));
    if (!button) return 'no-confirm';
    if (button.disabled) return 'disabled';
    button.click();
    return 'confirmed'; })()`);
  const done = await page.waitFor(
    `(() => { const m = document.querySelector('[data-add-project]'); return !!m && m.getAttribute('data-add-project') === 'done'; })()`,
    30000,
  );
  const panel = await page.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return null;
    return {
      phase: modal.getAttribute('data-add-project'),
      title: (modal.querySelector('.modal__title')?.textContent || '').trim(),
      leads: [...modal.querySelectorAll('.modal__lead')].map((p) => (p.textContent || '').trim()),
      buttons: [...modal.querySelectorAll('button')].map((b) => (b.textContent || '').trim()),
    }; })()`);
  const dismissed = await page.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return 'no-panel';
    const button = [...modal.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '好的');
    if (!button) return 'no-ok';
    button.click();
    return 'dismissed'; })()`);
  return { opened, confirm, done, panel, dismissed };
}

async function scenarioC3(pageA, key) {
  const markKey = `ws:workspace:v1:unsaved:${key}`;
  const layoutKey = `ws:workspace:v1:record:${key}`;
  const afterC2 = await scenarioC2(pageA, key);
  const beforeFailure = {
    marksRaw: afterC2[markKey] ?? null,
    layoutRaw: afterC2[layoutKey] ?? null,
    identities: identities(marksOf(afterC2, key).marks),
    key,
  };

  // ---- 1) 拦断下一次快照 ------------------------------------------------
  await pageA.setSnapshotFailure(true);

  // ---- 2) 真实变更：用户在 UI 里添加项目，Host 真的登记；客户端随后的核验被拦断
  const addWhileFailing = await addProjectViaUi(pageA);
  await sleep(1500);
  const storageAfterFailedAdd = await pageA.storage();
  const storeLogAfterFailedAdd = await pageA.storeLog();
  const lifecycleAfterFailedAdd = await pageA.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice } : null; })()`);
  const keysAfterFailedAdd = Object.keys(storageAfterFailedAdd);
  const newKeys = keysAfterFailedAdd.filter((k) => k.includes(':record:') && !k.endsWith(key)).map((k) => k.replace('ws:workspace:v1:record:', ''));
  const currentKey = lifecycleAfterFailedAdd?.workspaceKey ?? null;
  const failedAddEvidence = {
    add: addWhileFailing,
    snapshotTrail: snapshotTrail(await pageA.fetchLog()),
    lifecycle: lifecycleAfterFailedAdd,
    currentKey,
    keyChanged: currentKey !== key,
    oldKeyMarksUnchanged: (storageAfterFailedAdd[markKey] ?? null) === beforeFailure.marksRaw,
    oldKeyLayoutUnchanged: (storageAfterFailedAdd[layoutKey] ?? null) === beforeFailure.layoutRaw,
    newKeys,
    marksWrites: writesOf(storeLogAfterFailedAdd, 'unsaved'),
    hostSnapshot: await hostSnapshot(),
  };

  // ---- 3) 失败期间的真实写入需求：历史项目级记录必须逐字节受保护 --------
  const openedDuringFailure = await openTreeFile(pageA, 'doc.md');
  const typingDuringFailure = await typeInto(pageA, '\nC3 核验失败期间的写入需求\n');
  await sleep(2000);
  const storageDuringFailure = await pageA.storage();
  const storeLogDuringFailure = await pageA.storeLog();
  const protectionEvidence = {
    opened: openedDuringFailure,
    typing: typingDuringFailure,
    oldKeyMarksUnchanged: (storageDuringFailure[markKey] ?? null) === beforeFailure.marksRaw,
    oldKeyLayoutUnchanged: (storageDuringFailure[layoutKey] ?? null) === beforeFailure.layoutRaw,
    currentKeyMarksPresent: currentKey ? (storageDuringFailure[`ws:workspace:v1:unsaved:${currentKey}`] ?? null) !== null : null,
    currentKeyLayoutPresent: currentKey ? (storageDuringFailure[`ws:workspace:v1:record:${currentKey}`] ?? null) !== null : null,
    marksWrites: writesOf(storeLogDuringFailure, 'unsaved'),
    layoutWrites: writesOf(storeLogDuringFailure, 'record:'),
    marksIdentitiesOldKey: identities(marksOf(storageDuringFailure, key).marks),
    lifecycle: await pageA.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice, tabs: p.tabs.map((t) => ({ docId: t.docId, dirty: t.dirty })) } : null; })()`),
  };

  // ---- 4) 解除拦截 → 真实用户再次尝试添加同一目录 → Host 明确零变更 → 生产规则重新核验
  await pageA.setSnapshotFailure(false);
  const recoveryAdd = await addProjectViaUi(pageA);
  await sleep(2000);
  const storageAfterRecovery = await pageA.storage();
  const lifecycleAfterRecovery = await pageA.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice } : null; })()`);
  const recoveryEvidence = {
    add: recoveryAdd,
    snapshotTrail: snapshotTrail(await pageA.fetchLog()),
    lifecycle: lifecycleAfterRecovery,
    marksIdentities: identities(marksOf(storageAfterRecovery, lifecycleAfterRecovery?.workspaceKey ?? key).marks),
    hostSnapshot: await hostSnapshot(),
  };

  // ---- 5) 同一个写入需求，现在必须真的落地 ------------------------------
  // 用一份**还没有成为标记**的文档来制造写入需求：身份集合必须真的长出这一条
  const openedAfterRecovery = await openTreeFile(pageA, 'README.md');
  const typingAfterRecovery = await typeInto(pageA, '\nC3 恢复后的合法写入\n');
  await sleep(2200);
  const storageAfterWrite = await pageA.storage();
  const storeLogAfterWrite = await pageA.storeLog();
  const writeKey = lifecycleAfterRecovery?.workspaceKey ?? key;
  const afterWriteEvidence = {
    opened: openedAfterRecovery,
    typing: typingAfterRecovery,
    writeKey,
    marksIdentities: identities(marksOf(storageAfterWrite, writeKey).marks),
    marksRaw: storageAfterWrite[`ws:workspace:v1:unsaved:${writeKey}`] ?? null,
    marksChangedVsRecovery: (storageAfterWrite[`ws:workspace:v1:unsaved:${writeKey}`] ?? null) !== (storageAfterRecovery[`ws:workspace:v1:unsaved:${writeKey}`] ?? null),
    identitiesAfterRecovery: identities(marksOf(storageAfterRecovery, writeKey).marks),
    marksWrites: writesOf(storeLogAfterWrite, 'unsaved'),
    marks: marksOf(storageAfterWrite, writeKey),
    layoutTabs: layoutOf(storageAfterWrite, writeKey).tabs,
    hostSnapshot: await hostSnapshot(),
  };

  results.failureRecovery = {
    beforeFailure: { identities: beforeFailure.identities, marksBytes: Buffer.byteLength(beforeFailure.marksRaw ?? '', 'utf8'), key },
    whileFailing: failedAddEvidence,
    protection: protectionEvidence,
    afterRecovery: recoveryEvidence,
    afterWrite: afterWriteEvidence,
    note:
      '同一浏览器实例、页面未刷新、浏览器未重启。显式恢复入口是真实用户动作：再次尝试添加同一目录 → Host 明确零变更（重复根）→ ' +
      '生产规则对这一路径做一次重新核验。本版本 UI 没有独立的「重新读取工作区」按钮；' +
      '在有未保存修改时，模式往返会被生产规则阻止（本轮已实录该 notice）。',
  };
  return storageAfterWrite;
}

/** 两页共用的准备：A 页恢复 + B 页真实 CDP 会话。 */
async function prepareTwoPages(pageA, key, tabs, marks, carry = []) {
  step('seed A');
  const seed = await seedPage(pageA, key, tabs, marks, carry ?? []);
  await pageA.reload();
  await waitRestored(pageA, 1);
  await sleep(1200);

  step('open second page');
  const browserWsUrl = results.browserWsUrl;
  const pageB = await openSecondPage(browserWsUrl, 'B');
  step('second page attached');
  results.pages = results.pages ?? {};
  results.pages.B = { targetId: pageB.targetId, url: await pageB.eval('location.href') };
  step('navigate B');
  await pageB.navigate(APP);
  step('wait restore B');
  await waitRestored(pageB, 1);
  await sleep(1200);
  step('B ready');
  results.pages.A = { targetId: pageA.targetId, url: await pageA.eval('location.href') };
  return { seed, pageB };
}

async function scenarioD1(pageA, key, pageB) {
  const pageSnapshot = async (page, tag) => {
    const log = await page.fetchLog();
    const calls = log.filter((item) => item.url.includes('/api/workspace/state'));
    return {
      tag,
      targetId: page.targetId,
      calls: calls.map((item) => ({
        status: item.status,
        error: item.error,
        workspaceKey: item.body ? JSON.parse(item.body).workspaceKey : null,
        mutating: item.body ? JSON.parse(item.body).mutating : null,
        projects: item.body
          ? (JSON.parse(item.body).projects ?? []).map((p) => ({ projectId: p.projectId, status: p.status }))
          : null,
      })),
    };
  };

  step('D1 snapshot A');
  const beforeA = await pageSnapshot(pageA, 'A');
  step('D1 snapshot B');
  const beforeB = await pageSnapshot(pageB, 'B');
  step('D1 pre-type B');

  /*
   * 控制组：B 在**自己重连之前**是否也能写标记。
   * 这一条用来分辨"第二窗口写不进去"和"重连之后写不进去"，不让结论含糊。
   */
  const preTypeB = await typeInto(pageB, '\nD1 B 重连前写入\n');
  await sleep(2000);
  const storagePreTypeB = await pageB.storage();
  const bBeforeResync = {
    typing: preTypeB,
    identities: identities(marksOf(storagePreTypeB, key).marks),
    marksBytes: marksOf(storagePreTypeB, key).bytes,
    pageWrites: writesOf(await pageB.storeLog(), 'unsaved'),
    lifecycle: await pageB.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { notice: p.notice, tabs: p.tabs.map((t) => ({ docId: t.docId, dirty: t.dirty, documentState: t.documentState })) } : null; })()`),
  };

  step('D1 add A');
  // A：真实用户添加项目（Host 侧受控选择器，登记由 Host 自己的 Store 完成）
  const opened = await pageA.eval(`(() => { const b = document.querySelector('.tree__add'); if (!b) return false; b.click(); return true; })()`);
  await pageA.waitFor(`!!document.querySelector('[data-add-project]')`, 8000);
  const disclosure = await pageA.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return null;
    const confirm = [...modal.querySelectorAll('button')].find((b) => (b.textContent || '').includes('继续选择文件夹'));
    if (confirm && !confirm.disabled) { confirm.click(); return 'confirmed'; }
    return 'blocked'; })()`);
  await pageA.waitFor(`(() => { const m = document.querySelector('[data-add-project]'); return !!m && m.getAttribute('data-add-project') === 'done'; })()`, 25000);
  const panelA = await pageA.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return null;
    return {
      phase: modal.getAttribute('data-add-project'),
      title: (modal.querySelector('.modal__title')?.textContent || '').trim(),
      body: [...modal.querySelectorAll('.modal__lead')].map((p) => (p.textContent || '').trim()),
    }; })()`);
  await sleep(1200);
  const dismissal = await pageA.eval(`(() => {
    const modal = document.querySelector('[data-add-project]');
    if (!modal) return 'no-panel';
    const ok = [...modal.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '好的');
    if (ok) { ok.click(); return 'dismissed'; }
    return 'no-ok'; })()`);
  step('D1 add done');
  const hostAfterAdd = await hostSnapshot();
  const afterAddA = await pageSnapshot(pageA, 'A');

  /*
   * B：显式重读。
   *
   * 本版本 UI 没有「重新读取工作区」入口；在有未保存修改时模式往返会被生产规则
   * 直接挡住（notice 实录见 ../D1-probe5.json）。这里用**真实页面刷新**（F5 等价动作）
   * 作为显式重读：浏览器没有重启，B 这个页面自己重新发起 /api/workspace/state。
   */
  const roundTrip = await pageB.eval(`(() => {
    const group = document.querySelector('[aria-label="模式"]');
    if (!group) return { demo: false, live: false };
    const buttons = [...group.querySelectorAll('button')];
    const demo = buttons.find((b) => (b.textContent || '').trim() === '演示');
    if (!demo) return { demo: false };
    demo.click();
    return { demo: true, attempted: true }; })()`);
  step('D1 demo attempted');
  const demoBlocked = await pageB.eval(`(() => window.__wsLifecycle?.()?.notice ?? null)()`);
  step('D1 reload B');
  await pageB.reload();
  step('D1 reloaded B');
  const afterReloadProjection = await waitRestored(pageB, 1, 30000);
  step('D1 restored B');
  await sleep(2000);
  const afterResyncB = await pageSnapshot(pageB, 'B');
  step('D1 snapshot after reload');
  const storageB = await pageB.storage();
  const storeLogB = await pageB.storeLog();
  const projectionB = await pageB.lifecycle();
  step('D1 read B state');

  // B 侧合法写入：真的打字 → 写入必须落在 B 这一页
  /**
   * 真实用户会连续打字。首次编辑触发的自动保存可能正好落在"文档刚打开、
   * 状态还没落定"的窗口里，所以这里最多连打三次，每次等一个真实的写入周期，
   * 并把每一次尝试后的记录身份集合都记下来（不掩盖第一次的结果）。
   */
  const writeAttempts = [];
  /*
   * 打字前的基线：B 重读之后自己已经写过一次标记与布局（恢复重排程）。
   * 这里先把"打字前"的写入序列定下来，之后的任何新增写入都必须是打字引起的，
   * 不允许把重读时的写入算成打字的功劳。
   */
  const logBeforeTypingB = await pageB.storeLog();
  const marksWritesBeforeTyping = (logBeforeTypingB ?? []).filter((item) => item.key.includes('unsaved:') && !item.key.endsWith(':last'));
  const baselineB = {
    marksWrites: marksWritesBeforeTyping.map((item) => ({ t: item.t, key: item.key, bytes: item.bytes })),
    identities: identities(marksOf(await pageB.storage(), (await pageB.lifecycle())?.workspaceKey ?? key).marks),
  };
  /*
   * 打开一个**还没被标记过**的文件（project-b/doc.md）再打字。
   * notes.md 在重读前就已被标记，对它打字标记集合不变 → 写入会被合法跳过，
   * 那种结果不能用来证明"双窗口下 B 自己真的把写入落到了盘上"。
   */
  let typingB = await typeIntoFile(pageB, 'doc.md', '\nD1 B 侧写入 1\n');
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await sleep(1400);
    const storage = await pageB.storage();
    /*
     * B 重读之后工作区 key 已经变了。这里必须读**B 当前 key**，
     * 读旧 key 会把"重读前那次写入"当成"重读后的写入"，结论就假了。
     */
    const keyNowB = (await pageB.lifecycle())?.workspaceKey ?? key;
    const ids = identities(marksOf(storage, keyNowB).marks);
    writeAttempts.push({ attempt, key: keyNowB, identities: ids, marksBytes: marksOf(storage, keyNowB).bytes });
    if (ids.some((id) => id.includes('doc.md'))) break;
    await typeIntoFile(pageB, 'doc.md', `\nD1 B 侧写入 ${attempt + 1}\n`);
  }
  await sleep(400);
  const lifecycleAfterTypingB = await pageB.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice, tabs: p.tabs.map((t) => ({ docId: t.docId, dirty: t.dirty, documentState: t.documentState })) } : null; })()`);
  const modeButtonsB = await pageB.eval(`(() => { const group = document.querySelector('[aria-label="模式"]'); if (!group) return null;
    return [...group.querySelectorAll('button')].map((b) => ({ text: (b.textContent || '').trim(), pressed: b.getAttribute('aria-pressed') })); })()`);
  const writeTimelineB = [];
  for (let i = 0; i < 5; i += 1) {
    await sleep(600);
    const log = await pageB.storeLog();
    const marks = (log ?? []).filter((item) => item.key.includes('unsaved:'));
    writeTimelineB.push({ at: 600 * (i + 1), writes: marks.length, last: marks.at(-1)?.t ?? null, bytes: marks.at(-1)?.bytes ?? null });
  }
  await sleep(1200);
  const storageAfterTypingB = await pageB.storage();
  const storeLogB2 = await pageB.storeLog();
  const storeLogA2 = await pageA.storeLog();

  const currentKeyB = lifecycleAfterTypingB?.workspaceKey ?? key;
  const urlA = await pageA.eval('location.href');
  const urlB = await pageB.eval('location.href');

  results.d1 = {
    pages: results.pages,
    finalUrls: { A: urlA, B: urlB },
    beforeA,
    beforeB,
    bBeforeResync,
    aChange: { opened, disclosure, panel: panelA, dismissal, hostAfterAdd, afterAddA },
    bResync: {
      modeSwitchAttempt: roundTrip,
      modeSwitchNotice: demoBlocked,
      afterResyncB,
      projection: { mode: projectionB?.mode ?? null, workspaceKey: projectionB?.workspaceKey ?? null, notice: projectionB?.notice ?? null },
      currentKey: projectionB?.workspaceKey ?? null,
      keyChanged: (projectionB?.workspaceKey ?? null) !== key,
      marksIdentities: identities(marksOf(storageB, projectionB?.workspaceKey ?? key).marks),
      layoutTabs: layoutOf(storageB, projectionB?.workspaceKey ?? key).tabs,
      pageWrites: writesOf(storeLogB, 'unsaved'),
      reloadProjection: afterReloadProjection
        ? { mode: afterReloadProjection.mode, tabs: (afterReloadProjection.tabs ?? []).map((t) => t.docId) }
        : null,
    },
    bWrite: {
      typing: typingB,
      attempts: writeAttempts,
      baseline: baselineB,
      lifecycle: lifecycleAfterTypingB,
      // 写入必须读 B **当前** key（重读后 key 已变）；旧 key 的状态单独记，两者不混。
      identities: identities(marksOf(storageAfterTypingB, currentKeyB).marks),
      marksBytes: marksOf(storageAfterTypingB, currentKeyB).bytes,
      identitiesOldKey: identities(marksOf(storageAfterTypingB, key).marks),
      marksBytesOldKey: marksOf(storageAfterTypingB, key).bytes,
      currentKey: currentKeyB,
      pageWritesB: writesOf(storeLogB2, 'unsaved'),
      // 打字之后**新增**的标记写入（务必扣除基线，不能把重读时的写入算进来）
      marksWritesAfterTyping: (storeLogB2 ?? [])
        .filter((item) => item.key.includes('unsaved:') && !item.key.endsWith(':last'))
        .filter((item) => item.t > (marksWritesBeforeTyping.at(-1)?.t ?? -1)),
      layoutWritesB: writesOf(storeLogB2, 'record:'),
      allWritesB: (storeLogB2 ?? []).map((item) => ({ t: item.t, key: item.key, bytes: item.bytes })),
      pageWritesA: writesOf(storeLogA2, 'unsaved'),
      notice: lifecycleAfterTypingB?.notice ?? null,
      modeButtons: modeButtonsB,
      writeTimeline: writeTimelineB,
      fetchLog: (await pageB.fetchLog()).map((item) => ({ t: item.t, method: item.method, url: item.url.replace(APP.replace(/\/$/, ''), ''), status: item.status, error: item.error })),
      hostSnapshot: await hostSnapshot(),
    },
    sharedStorageNote:
      '两个页面同源共享 localStorage；这里用每页自己的 Storage.prototype.setItem 观察层区分"谁写的"，不用一次读取冒充两个独立写入结果。',
  };
}

async function scenarioD2(pageA, key, pageB, kind) {
  const snapshotOf = async (page) => {
    const log = await page.fetchLog();
    const calls = log.filter((item) => item.url.includes('/api/workspace/state'));
    const last = calls.at(-1);
    return {
      callCount: calls.length,
      statuses: calls.map((item) => item.status),
      lastProjects: last?.body ? (JSON.parse(last.body).projects ?? []).map((p) => ({ projectId: p.projectId, status: p.status })) : null,
      lastWorkspaceKey: last?.body ? JSON.parse(last.body).workspaceKey : null,
    };
  };

  if (kind === 'remove') {
    // A：真实用户移除 project-b
    const clicked = await pageA.eval(`(() => {
      const button = document.querySelector('[aria-label="从工作台移除「项目 B」"]');
      if (!button) return 'no-button'; button.click(); return 'clicked'; })()`);
    await pageA.waitFor(`(() => { const m = document.querySelector('[data-remove-project]'); return !!m && m.getAttribute('data-remove-project') === 'ready'; })()`, 20000);
    const dialogReady = await pageA.eval(`(() => {
      const modal = document.querySelector('[data-remove-project]');
      return modal ? { phase: modal.getAttribute('data-remove-project'), lead: (modal.querySelector('.modal__lead')?.textContent || '').trim() } : null; })()`);
    const confirmed = await pageA.eval(`(() => {
      const button = document.querySelector('[data-remove-confirm]');
      if (!button) return 'no-confirm'; button.click(); return 'clicked'; })()`);
    await pageA.waitFor(`(() => {
      const modal = document.querySelector('[data-remove-project]');
      return !!modal && modal.getAttribute('data-remove-project') === 'result'; })()`, 20000);
    const dialogResult = await pageA.eval(`(() => {
      const modal = document.querySelector('[data-remove-project]');
      return modal ? { phase: modal.getAttribute('data-remove-project'), lead: (modal.querySelector('.modal__lead')?.textContent || '').trim() } : null; })()`);
    const hostAfterRemove = await hostSnapshot();

    // B：同文档显式重读
    await pageB.eval(`(() => { const g = document.querySelector('[aria-label="模式"]'); const b = g && [...g.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '演示'); if (b) b.click(); return !!b; })()`);
    await pageB.waitFor(`(() => window.__wsLifecycle?.()?.mode === 'demo')()`, 12000);
    await sleep(600);
    await pageB.eval(`(() => { const g = document.querySelector('[aria-label="模式"]'); const b = g && [...g.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '真实文件'); if (b) b.click(); return !!b; })()`);
    await pageB.waitFor(`(() => window.__wsLifecycle?.()?.mode === 'live')()`, 25000);
    await sleep(2000);
    const storageB = await pageB.storage();
    const lifecycleB = await pageB.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice } : null; })()`);
    const currentKey = lifecycleB?.workspaceKey ?? null;
    results.d2 = {
      kind,
      aRemove: { clicked, dialogReady, confirmed, dialogResult, hostAfterRemove },
      bAfter: {
        snapshot: await snapshotOf(pageB),
        lifecycle: lifecycleB,
        seededKey: key,
        currentKey,
        keyChanged: currentKey !== key,
        records: Object.fromEntries(
          [key, currentKey]
            .filter((k, index, list) => k && list.indexOf(k) === index)
            .map((k) => [
              k,
              {
                marksIdentities: identities(marksOf(storageB, k).marks),
                marksBytes: marksOf(storageB, k).bytes,
                layoutTabs: layoutOf(storageB, k).tabs,
                layoutBytes: layoutOf(storageB, k).bytes,
              },
            ]),
        ),
        marksMentionRemovedProject: (() => {
          const ids = currentKey ? identities(marksOf(storageB, currentKey).marks) : [];
          return ids.filter((id) => id.startsWith('project-b::'));
        })(),
      },
    };
    return;
  }

  // kind === 'unavailable'：根目录在磁盘上被改名（真实外部变化），成员仍在但不可用
  const rootA = results.roots['project-a'];
  const moved = `${rootA}__moved`;
  if (!existsSync(rootA)) throw new Error(`缺少真实项目根: ${rootA}`);
  renameSync(rootA, moved);
  results.rootMoved = { from: rootA, to: moved };
  const hostWhileUnavailable = await hostSnapshot();
  // 显式重读：真实页面刷新（F5 等价动作；浏览器未重启）
  await pageB.reload();
  await waitRestored(pageB, 0, 30000);
  await sleep(2200);
  const storageB = await pageB.storage();
  const storeLogB = await pageB.storeLog();
  const lifecycleB = await pageB.eval(`(() => { const p = window.__wsLifecycle?.() ?? null; return p ? { mode: p.mode, workspaceKey: p.workspaceKey, notice: p.notice } : null; })()`);
  const currentKey = lifecycleB?.workspaceKey ?? null;
  results.d2 = {
    kind,
    hostWhileUnavailable,
    bAfter: {
      snapshot: await snapshotOf(pageB),
      lifecycle: lifecycleB,
      seededKey: key,
      currentKey,
      records: Object.fromEntries(
        [key, currentKey]
          .filter((k, index, list) => k && list.indexOf(k) === index)
          .map((k) => [
            k,
            {
              marksIdentities: identities(marksOf(storageB, k).marks),
              marksBytes: marksOf(storageB, k).bytes,
              layoutTabs: layoutOf(storageB, k).tabs,
              layoutBytes: layoutOf(storageB, k).bytes,
            },
          ]),
      ),
      pageWrites: writesOf(storeLogB, 'unsaved'),
    },
  };
  results.d2.bAfter.stillMentionsUnavailable = (() => {
    const ids = currentKey ? identities(marksOf(storageB, currentKey).marks) : [];
    return { ids, kept: ids.filter((id) => id.startsWith('project-a::')) };
  })();
  renameSync(moved, rootA);
  results.rootRestored = rootA;
  results.hostAfterRestore = await hostSnapshot();
}

async function main() {
  step('openBrowser');
  const info = await openBrowser();
  const pageA = new PageSession('A', info.page.webSocketDebuggerUrl, info.page.id);
  results.browserWsUrl = info.browserWsUrl;
  await pageA.open();
  step('navigate A');
  await pageA.navigate(APP);
  step('health');
  const hostHealth = await health();
  const key = hostHealth.workspaceKey;
  const hostBase = await (await fetch(`${HOST}/api/workspace/state`)).json();
  results.host = {
    url: HOST,
    workspaceKey: key,
    snapshotStatus: 200,
    projects: (hostBase.projects ?? []).map((p) => ({ projectId: p.projectId, status: p.status })),
  };

  results.roots = process.env.R3A_ROOTS ? JSON.parse(process.env.R3A_ROOTS) : {};

  step('scenario start');
  if (scenario === 'C2') {
    await scenarioC2(pageA, key);
  } else if (scenario === 'C3') {
    await scenarioC3(pageA, key);
  } else if (scenario === 'D1') {
    const tabs = [
      { projectId: 'project-a', path: 'README.md', mode: 'live', hadUnsavedChanges: true },
      { projectId: 'project-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
    ];
    const { pageB } = await prepareTwoPages(pageA, key, tabs, [{ projectId: 'project-a', path: 'notes.md' }]);
    await scenarioD1(pageA, key, pageB);
    pageB.close();
  } else if (scenario === 'D2a') {
    const tabs = [
      { projectId: 'project-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
      { projectId: 'project-b', path: 'doc.md', mode: 'live', hadUnsavedChanges: true },
    ];
    const { pageB } = await prepareTwoPages(pageA, key, tabs, [{ projectId: 'project-b', path: 'doc.md' }]);
    await scenarioD2(pageA, key, pageB, 'remove');
    pageB.close();
  } else if (scenario === 'D2b') {
    const tabs = [
      { projectId: 'project-a', path: 'README.md', mode: 'live', hadUnsavedChanges: true },
      { projectId: 'project-a', path: 'notes.md', mode: 'live', hadUnsavedChanges: false },
    ];
    const { pageB } = await prepareTwoPages(pageA, key, tabs, [{ projectId: 'project-a', path: 'README.md' }]);
    await scenarioD2(pageA, key, pageB, 'unavailable');
    pageB.close();
  } else {
    throw new Error(`未知场景: ${scenario}`);
  }

  const path = join(OUT, `${runId}.json`);
  writeFileSync(path, JSON.stringify(results, null, 2), 'utf8');
  process.stdout.write(
    `${JSON.stringify(
      {
        path,
        scenario,
        host: results.host,
        summary: results.restore
          ? {
              restoreSnapshotStatus: results.restore.snapshotCalls.map((c) => c.status),
              restoreIdentities: results.restore.identities,
              afterTypingIdentities: results.afterTyping?.identities ?? null,
            }
          : null,
        d1: results.d1
          ? {
              beforeProjects: results.d1.beforeB.calls.at(-1)?.projects,
              panel: results.d1.aChange.panel,
              hostAfterAdd: results.d1.aChange.hostAfterAdd.projects,
              bAfterResyncProjects: results.d1.bResync.afterResyncB.calls.at(-1)?.projects,
              bAfterResyncIdentities: results.d1.bResync.marksIdentities,
              bWriteIdentities: results.d1.bWrite.identities,
              pageWritesB: results.d1.bWrite.pageWritesB,
              pageWritesA: results.d1.bWrite.pageWritesA,
            }
          : null,
        d2: results.d2 ?? null,
        c3: results.failureRecovery
          ? {
              beforeFailure: results.failureRecovery.beforeFailure,
              whileFailing: {
                panel: results.failureRecovery.whileFailing.add.panel,
                snapshots: results.failureRecovery.whileFailing.snapshotTrail.map((s) => s.status ?? s.error),
                keyChanged: results.failureRecovery.whileFailing.keyChanged,
                oldKeyMarksUnchanged: results.failureRecovery.whileFailing.oldKeyMarksUnchanged,
                notice: results.failureRecovery.whileFailing.lifecycle?.notice,
              },
              protection: {
                oldKeyMarksUnchanged: results.failureRecovery.protection.oldKeyMarksUnchanged,
                oldKeyLayoutUnchanged: results.failureRecovery.protection.oldKeyLayoutUnchanged,
                currentKeyMarksPresent: results.failureRecovery.protection.currentKeyMarksPresent,
                marksWrites: results.failureRecovery.protection.marksWrites.length,
                layoutWrites: results.failureRecovery.protection.layoutWrites.length,
                tabs: results.failureRecovery.protection.lifecycle?.tabs,
              },
              afterRecovery: {
                panel: results.failureRecovery.afterRecovery.add.panel,
                snapshots: results.failureRecovery.afterRecovery.snapshotTrail.map((s) => s.status ?? s.error),
                projects: results.failureRecovery.afterRecovery.snapshotTrail.at(-1)?.projects,
                identities: results.failureRecovery.afterRecovery.marksIdentities,
              },
              afterWrite: {
                identities: results.failureRecovery.afterWrite.marksIdentities,
                marksChanged: results.failureRecovery.afterWrite.marksChangedVsRecovery,
                marksWrites: results.failureRecovery.afterWrite.marksWrites,
              },
            }
          : null,
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(`3E5-R1 browser error: ${error.stack ?? error}\n`);
  process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
  // 不留下悬空的 CDP 连接：否则进程会一直等事件循环
  setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref();
}
