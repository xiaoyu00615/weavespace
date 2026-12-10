/**
 * UI-F03-B4-R3-PRE 真实 Windows Chrome + 真实 Host 复验（E5 / E6 / E7 + 新增 E8）。
 *
 * E5 / E6 / E7 与上一轮**同一套场景、同一套断言**，用来证明入口收敛没有回退
 * 已验收的行为；E8 是本轮新增：最后一格关闭入口在"未保存"时拒绝、保存后成功。
 *
 * | 场景 | 内容 | 断言依据 |
 * |---|---|---|
 * | E5 | 同一份文档两个 ViewGroup 各一个真实 Host View（共享 session）；CDP 在左格 `/api/close` 的**响应阶段**按住；在右格输入；放行后左格消失、右格保留；保存 COMMITTED | 编辑请求只带右格 viewId、磁盘与缓冲一致 |
 * | E6 | 全新干净、尚无队列的文档：按住 close 响应期间输入 → 关闭中止 → **不再输入**直接保存 | 自动建队列、新 viewId、APPLIED、COMMITTED、磁盘一致 |
 * | E7 | 注入确定性关闭失败（CDP 让 `/api/close` 返回 500） → 原实例仍可用、继续编辑保存 → 解除故障后重新关闭成功 | 失败不摘实例、不用失效 View |
 *
 * 两条装配说明（与任务书的约束一致）：
 *
 * 1. 生产 TabStrip 目前只有"关闭整份文档"，没有"关闭某一个窗格"。E5 需要关**一格**，
 *    因此通过 `window.__wsCloseView`（仅 DEV 构建注册、只转发生产的 `actions.closeView`）
 *    调用，**不是**正式用户入口；B4-R3 的窗格按钮会调用同一个 action。
 * 2. 用户点「左右分屏」只会得到一格 pending 实例（没有自己的 Host View）。E5 需要第二个
 *    真实绑定，因此用 `window.__wsOpenViewInGroup`（同样是 DEV-only 转发，走生产的
 *    `openViewInGroup`；恢复流程用的也是它）。
 *
 * 不复制关闭实现、不伪造 Host 响应；网络证据全部来自真实 `/api/*`。
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b4r3pre-*`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.B4R3PRE_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b4r3pre-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const NOTE = join(ROOT_A, 'note.md');
const FRESH = join(ROOT_A, 'fresh.md');
const FAIL = join(ROOT_A, 'failing.md');
const ENTRY = join(ROOT_A, 'entry.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5497;
const APP_PORT = 5498;
const CDP_PORT = 9397;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = { run: 'ui-f03-b4-r3-pre', at: new Date().toISOString(), checks: {}, detail: {}, facts: {}, skipped: [] };
const check = (name, ok, detail) => {
  report.checks[name] = !!ok;
  if (detail !== undefined) report.detail[name] = detail;
  console.log(ok ? '  PASS' : '  FAIL', name, ok ? '' : JSON.stringify(detail ?? null));
  return !!ok;
};
const fact = (key, value) => {
  report.facts[key] = value;
  console.log('  FACT', key, JSON.stringify(value));
};
const section = (title) => console.log(`\n--- ${title} ---`);

/* ------------------------------ fixture ------------------------------ */

async function resetFixture() {
  mkdirSync(ROOT_A, { recursive: true });
  mkdirSync(join(BASE, 'store'), { recursive: true });
  writeFileSync(NOTE, '# note\n\nB4-R2 复验用文件（只此一行）。\n', 'utf8');
  writeFileSync(FRESH, '# fresh\n\nB4-R2 E6 的干净文件。\n', 'utf8');
  writeFileSync(FAIL, '# failing\n\nB4-R2 E7 的失败注入文件。\n', 'utf8');
  writeFileSync(ENTRY, '# entry\n\nB4-R3-PRE E8 的最后一格入口文件。\n', 'utf8');

  const { serializeConfig } = await import(`file:///${REPO}/apps/server/src/store/config.ts`);
  const { rootTokenOf } = await import(`file:///${REPO}/packages/storage/path-safety.ts`);
  const config = {
    version: 5,
    commitSeq: 0,
    issuedIds: [PROJECT_A],
    revoked: [],
    projects: [
      {
        projectId: PROJECT_A,
        name: '项目A',
        rootDir: ROOT_A,
        canonicalRoot: ROOT_A,
        rootToken: rootTokenOf(ROOT_A),
        grantedAt: '2026-11-30T00:00:00.000Z',
        grantSource: 'os-dialog',
      },
    ],
    hidden: [],
    trash: [],
    metadata: [],
  };
  writeFileSync(STORE, serializeConfig(config));
  rmSync(join(BASE, 'store/workspace.lock'), { force: true });
}

/* ------------------------------ 进程 ------------------------------ */

const children = new Set();
function spawnLogged(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => undefined);
  child.stderr.on('data', () => undefined);
  children.add(child);
  return child;
}

async function waitHttp(url, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.status < 500) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label} (${url})`);
}

/* ------------------------------ 页面原语 ------------------------------ */

const btn = (label) =>
  `[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${JSON.stringify(label)})`;
const rowExpr = (name) =>
  `[...document.querySelectorAll('button.tree__row')].find(b=>b.querySelector('.tree__name')?.textContent===${JSON.stringify(name)})`;
const nameRect = (name) => `(() => {
  const row = ${rowExpr(name)};
  const span = row?.querySelector('.tree__name');
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };
})()`;
const posOf = (elExpr) => `(() => {
  const el = ${elExpr};
  if (!el) return null;
  if (typeof el.getBoundingClientRect !== 'function') {
    return typeof el.x === 'number' ? { x: el.x, y: el.y } : null;
  }
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;
const closeTabOf = (name) => `(() => {
  const tab = [...document.querySelectorAll('.tab')].find(t => t.innerText.includes(${JSON.stringify(name)}));
  return tab?.querySelector('.tab__close') ?? null;
})()`;

async function realClick(tab, x, y) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function clickAt(tab, expr, label) {
  const pos = await ev(tab, posOf(expr), false);
  if (!pos) throw new Error(`找不到可点击目标：${label}`);
  await realClick(tab, pos.x, pos.y);
  await sleep(240);
}

/**
 * 让**每一个**有内容的窗格都切到源码视图。
 *
 * 分屏后右格是后建的，它自己的模式按钮默认不是"源码"；只点一次第一格会让
 * "右格编辑器"永远不存在——那样 E5 就退化成单格测试了。
 */
async function ensureEditor(t) {
  const clickModes = `(() => {
    let clicked = 0;
    for (const pane of document.querySelectorAll('.pane')) {
      if (pane.querySelector('.editor__area')) continue;
      const btn = [...pane.querySelectorAll('.pane__modes button')].find(b => b.innerText.trim() === '源码');
      if (btn) { btn.click(); clicked += 1; }
    }
    return clicked;
  })()`;
  const first = await ev(t.tab, clickModes, true);
  await sleep(700);
  if (first > 0) await ev(t.tab, clickModes, true);
  await sleep(700);
  return (await ev(t.tab, `document.querySelectorAll('.editor__area').length`, false)) > 0;
}

const json = (text) => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/* ------------------------------ 网络观察与注入 ------------------------------ */

function watchApi(tab) {
  const calls = [];
  tab.on('Network.requestWillBeSent', (params) => {
    if (!params.request.url.includes('/api/')) return;
    calls.push({
      url: params.request.url,
      path: new URL(params.request.url).pathname,
      method: params.request.method,
      postData: params.request.postData ?? null,
      status: null,
      body: null,
      requestId: params.requestId,
    });
  });
  tab.on('Network.responseReceived', async (params) => {
    const entry = calls.find((item) => item.requestId === params.requestId);
    if (!entry) return;
    entry.status = params.response.status;
    try {
      const body = await tab.send('Network.getResponseBody', { requestId: params.requestId });
      entry.body = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body;
    } catch {
      entry.body = null;
    }
  });
  return {
    calls,
    posts: (path) => calls.filter((item) => item.path === path && item.method === 'POST'),
    responses: (path) => calls.filter((item) => item.path === path && item.status !== null),
    reset: () => {
      calls.length = 0;
    },
    lastResponse(path) {
      const list = calls.filter((item) => item.path === path && item.status !== null);
      return list.length > 0 ? list[list.length - 1] : null;
    },
  };
}

/** `/api/close` 的**响应阶段**拦截器：Host 已经执行完，只是页面还没收到。 */
async function installResponseGate(tab) {
  const held = new Map();
  let disabled = false;
  let holdFor = null;

  tab.on('Fetch.requestPaused', async (params) => {
    if (disabled) return;
    if (!params.request.url.includes('/api/close')) {
      try {
        await tab.send('Fetch.continueRequest', { requestId: params.requestId });
      } catch {
        /* 页面已经取消 */
      }
      return;
    }
    const viewId = json(params.request?.postData ?? null)?.viewId ?? null;
    if (holdFor !== null && (viewId === holdFor || viewId === null)) {
      holdFor = null;
      held.set(params.requestId, {
        requestId: params.requestId,
        networkId: params.networkId ?? null,
        viewId,
        status: params.responseStatusCode ?? null,
      });
      return;
    }
    try {
      await tab.send('Fetch.continueRequest', { requestId: params.requestId });
    } catch {
      /* 页面已经取消 */
    }
  });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/close*', requestStage: 'Response' }] });

  return {
    holdCloseForView(viewId) {
      holdFor = viewId;
    },
    async waitHeld(timeoutMs = 20000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (held.size > 0) return [...held.values()][0];
        await sleep(60);
      }
      throw new Error('timeout waiting for held close response');
    },
    async bodyOf(requestId) {
      const raw = await tab.send('Fetch.getResponseBody', { requestId });
      return json(raw.base64Encoded ? Buffer.from(raw.body, 'base64').toString('utf8') : raw.body);
    },
    async continueHeld(requestId) {
      try {
        await tab.send('Fetch.continueRequest', { requestId });
        held.delete(requestId);
        return true;
      } catch {
        held.delete(requestId);
        return false;
      }
    },
    async releaseAll() {
      disabled = true;
      for (const requestId of [...held.keys()]) {
        try {
          await tab.send('Fetch.continueRequest', { requestId });
        } catch {
          /* 已经结束 */
        }
        held.delete(requestId);
      }
      await tab.send('Fetch.disable');
    },
  };
}

/**
 * 确定性的关闭失败注入：让 `/api/close` 在**请求阶段**就被 Host 回 500。
 *
 * 与"按住响应"相反——这次请求根本没有成功，Shell 必须按真实失败处理：
 * 不摘实例、不 markReleased、也不许把 View 当成已经交还。
 */
async function installCloseFailer(tab) {
  let armed = false;
  let hits = 0;
  tab.on('Fetch.requestPaused', async (params) => {
    if (!armed || !params.request.url.includes('/api/close')) {
      try {
        await tab.send('Fetch.continueRequest', { requestId: params.requestId });
      } catch {
        /* 已经结束 */
      }
      return;
    }
    hits += 1;
    armed = false;
    try {
      await tab.send('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 500,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(
          JSON.stringify({ status: 'REJECTED', errorCode: 'ERR_STORAGE_IO', message: 'E7 注入的确定性失败' }),
          'utf8',
        ).toString('base64'),
      });
    } catch {
      /* 已经结束 */
    }
  });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/close*', requestStage: 'Request' }] });
  return {
    arm() {
      armed = true;
    },
    hits: () => hits,
    async disarm() {
      armed = false;
      await tab.send('Fetch.disable');
    },
  };
}

/* ------------------------------ 主流程 ------------------------------ */

const editorCount = (t) => ev(t.tab, `document.querySelectorAll('.editor__area').length`, false);
const paneView = (t) =>
  ev(
    t.tab,
    `({
      panes: [...document.querySelectorAll('.pane')].map(p => ({
        title: p.querySelector('.pane__title')?.innerText ?? null,
        empty: !!p.querySelector('.pane__empty'),
        editor: !!p.querySelector('.pane__editor, .editor__area'),
      })),
      saveDisabled: (() => {
        const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '保存');
        return b ? b.disabled : null;
      })(),
    })`,
    false,
  );

let exitCode = 0;

try {
  section('环境');
  await resetFixture();
  check(
    'E5-00 fixture 就绪（四份真实文件）',
    readFileSync(NOTE, 'utf8').includes('B4-R2') && readFileSync(ENTRY, 'utf8').includes('E8'),
    null,
  );

  spawnLogged(
    process.execPath,
    ['--experimental-strip-types', 'apps/server/src/main.ts', '--workspace-store', join(BASE, 'store'), String(HOST_PORT)],
    { cwd: REPO, env: { ...process.env } },
  );
  await waitHttp(`${HOST}/api/session-token`, 30000, 'host');

  spawnLogged(
    'npm',
    ['--prefix', 'apps/shell', 'run', 'dev', '--', '--port', String(APP_PORT), '--strictPort'],
    { cwd: REPO, env: { ...process.env, WS_API_TARGET: HOST }, shell: true },
  );
  await waitHttp(APP, 60000, 'vite');

  const profile = join(BASE, `chrome-profile-${Date.now()}`);
  spawnLogged(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      'about:blank',
    ],
    { env: { ...process.env } },
  );
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome');

  const t = await newTab('about:blank');
  await t.tab.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: 1, mobile: false });
  await t.tab.send('Network.enable');
  const api = watchApi(t.tab);
  const lifecycle = async () => ev(t.tab, `window.__wsLifecycle ? window.__wsLifecycle() : null`, false);

  await t.tab.send('Page.navigate', { url: APP });
  await sleep(2400);
  await ev(t.tab, `${btn('真实文件')}?.click()`);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
  await sleep(800);

  /* ================================================================== */
  /* E5：双视图关闭竞态                                                   */
  /* ================================================================== */
  section('E5 关左格期间在右格编辑（共享 session，两个真实 View）');

  api.reset();
  await clickAt(t.tab, nameRect('note.md'), 'note.md（E5 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);
  check('E5-01 前置：源码视图可用', await ensureEditor(t));

  const opened = await lifecycle();
  const docId = opened?.tabs?.[0]?.docId ?? null;
  const sessionId = opened?.tabs?.[0]?.sessionId ?? null;
  const leftView = Object.values(opened?.viewInstances ?? {}).find((item) => item.docId === docId)?.hostViewId ?? null;
  fact('e5Opened', { docId, sessionId, leftView, dirty: opened?.tabs?.[0]?.dirty ?? null });
  check(
    'E5-02 前置：单视图、干净、零编辑请求',
    typeof leftView === 'string' && opened?.tabs?.[0]?.dirty === false && api.posts('/api/edit').length === 0,
    { leftView, edits: api.posts('/api/edit').length },
  );

  /* 分屏 → 右格（pending）→ 用生产的 openViewInGroup 真的开第二个 Host View。 */
  await clickAt(t.tab, btn('左右分屏'), '左右分屏（E5）');
  await sleep(1200);
  const split = await lifecycle();
  fact('e5Split', { instances: split?.viewInstances ?? null, layout: split?.layout ?? null });
  const boundSecond = await ev(t.tab, `window.__wsOpenViewInGroup(${JSON.stringify(docId)}, 'legacy-group:secondary')`, true);
  await sleep(1500);

  const twoViews = await lifecycle();
  const list = Object.entries(twoViews?.viewInstances ?? {}).map(([id, item]) => ({ id, ...item }));
  const left = list.find((item) => item.groupId === 'legacy-group:primary' && item.hostViewId !== null) ?? null;
  const right = list.find((item) => item.groupId === 'legacy-group:secondary' && item.hostViewId !== null) ?? null;
  fact('e5TwoViews', { boundSecond, list, sessionId });
  check(
    'E5-03 两个实例各自真实绑定，共享同一 sessionId、viewId 不同',
    twoViews?.tabs?.length === 1 &&
      left !== null &&
      right !== null &&
      left.hostViewId !== right.hostViewId &&
      twoViews?.tabs?.[0]?.sessionId === sessionId,
    { list, tab: twoViews?.tabs?.[0] ?? null },
  );
  await ensureEditor(t);
  await sleep(500);
  const editorTotal = await editorCount(t);
  check(
    'E5-04 前置：两格都有编辑器（右格真的可用）',
    editorTotal >= 2 && boundSecond === true,
    { editors: editorTotal, boundSecond },
  );

  const gate = await installResponseGate(t.tab);
  api.reset();
  gate.holdCloseForView(left.hostViewId);
  const closePromise = ev(t.tab, `window.__wsCloseView(${JSON.stringify(left.id)})`, true);
  const held = await gate.waitHeld();
  const heldBody = await gate.bodyOf(held.requestId);
  fact('e5Held', { ...held, body: heldBody, closePromise });
  check(
    'E5-05 Host 已经真的关掉左格（响应体 APPLIED），Shell 还没收到',
    held.status === 200 && heldBody?.status === 'APPLIED' && api.responses('/api/close').length === 0,
    { status: held.status, body: heldBody, received: api.responses('/api/close').length },
  );

  /* 在右格继续输入：必须走右格自己的 View。 */
  const editors = await ev(
    t.tab,
    `[...document.querySelectorAll('.editor__area')].map((el, i) => {
       const r = el.getBoundingClientRect();
       return { i, x: r.left + r.width / 2, y: r.top + 12, w: r.width };
     })`,
    false,
  );
  const rightEditor = Array.isArray(editors) && editors.length >= 2 ? editors.sort((a, b) => a.x - b.x)[editors.length - 1] : null;
  fact('e5Editors', editors);
  if (!rightEditor) throw new Error('找不到右格编辑器');
  await realClick(t.tab, rightEditor.x, rightEditor.y);
  await sleep(200);
  await t.tab.send('Input.insertText', { text: '\nE5 左格关闭途中在右格输入\n' });
  await sleep(1600);

  const edits = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const typed = await lifecycle();
  fact('e5Typed', { edits, buffer: typed?.tabs?.[0]?.buffer ?? null, dirty: typed?.tabs?.[0]?.dirty ?? null });
  check(
    'E5-06 输入被接受并真的同步（一条 /api/edit，带**右格** viewId，APPLIED）',
    edits.length === 1 &&
      edits[0].viewId === right.hostViewId &&
      edits[0].status === 200 &&
      edits[0].result === 'APPLIED',
    { edits, rightView: right.hostViewId },
  );
  check(
    'E5-07 这次编辑没有使用正在释放的左格 View',
    edits.every((item) => item.viewId !== left.hostViewId),
    { edits, leftView: left.hostViewId },
  );

  /* 放行：左格关闭完成，右格保留。 */
  await gate.continueHeld(held.requestId);
  await sleep(2600);
  const afterClose = await lifecycle();
  const remaining = Object.entries(afterClose?.viewInstances ?? {}).map(([id, item]) => ({ id, ...item }));
  fact('e5AfterClose', { remaining, panes: await paneView(t), tabs: afterClose?.tabs ?? null });
  check(
    'E5-08 左格实例已删除、右格实例保留并仍有 Host View',
    remaining.length === 1 &&
      remaining[0].groupId === 'legacy-group:secondary' &&
      remaining[0].hostViewId === right.hostViewId,
    remaining,
  );
  check(
    'E5-09 共享会话与草稿不受影响（同一个 sessionId、文本还在）',
    afterClose?.tabs?.[0]?.sessionId === sessionId &&
      (afterClose?.tabs?.[0]?.buffer ?? '').includes('E5 左格关闭途中在右格输入'),
    afterClose?.tabs?.[0] ?? null,
  );

  /* 保存：右格视图、真实写盘。 */
  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E5）');
  await sleep(3200);
  const saveCall = api.lastResponse('/api/save');
  const savePost = json(saveCall?.postData ?? null);
  const afterSave = await lifecycle();
  const buffer = afterSave?.tabs?.[0]?.buffer ?? null;
  const fileText = readFileSync(NOTE, 'utf8').split('\r\n').join('\n');
  fact('e5Save', {
    save: { status: saveCall?.status ?? null, result: json(saveCall?.body)?.status ?? null, viewId: savePost?.viewId ?? null },
    edits: api.posts('/api/edit').map((call) => ({ viewId: json(call.postData)?.viewId ?? null, result: json(call.body)?.status ?? null })),
    dirty: afterSave?.tabs?.[0]?.dirty ?? null,
    buffer,
    fileText,
  });
  check(
    'E5-10 /api/save 返回 COMMITTED，且用的是右格 View',
    json(saveCall?.body)?.status === 'COMMITTED' && savePost?.viewId === right.hostViewId,
    { response: json(saveCall?.body) ?? null, saveViewId: savePost?.viewId ?? null, rightView: right.hostViewId },
  );
  check(
    'E5-11 磁盘文本与最新草稿一致',
    typeof buffer === 'string' && buffer.includes('E5 左格关闭途中在右格输入') && fileText === buffer,
    { buffer, fileText },
  );
  check(
    'E5-12 没有 orphanViews，生命周期报告无问题',
    (afterSave?.orphanViews ?? []).length === 0 &&
      Array.isArray(afterSave?.report?.problems) &&
      afterSave.report.problems.length === 0,
    { orphans: afterSave?.orphanViews ?? null, report: afterSave?.report ?? null },
  );

  const shot5 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e5-after-save.png'), Buffer.from(shot5.data, 'base64'));

  await gate.releaseAll();
  await clickAt(t.tab, btn('单视图'), '回到单视图（E6）');
  await sleep(1000);

  /* ================================================================== */
  /* E6：最后一个实例关闭期间接受新输入                                    */
  /* ================================================================== */
  section('E6 关闭最后一个实例期间输入 → 不再次输入直接保存');

  api.reset();
  await clickAt(t.tab, nameRect('fresh.md'), 'fresh.md（E6 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor E6');
  await sleep(900);
  check('E6-01 前置：源码视图可用', await ensureEditor(t));

  const opened6 = await lifecycle();
  const freshTab = opened6?.tabs?.find((tab) => tab.docId.includes('fresh.md')) ?? null;
  const freshViews = Object.entries(opened6?.viewInstances ?? {})
    .map(([id, item]) => ({ id, ...item }))
    .filter((item) => item.docId === freshTab?.docId);
  fact('e6Opened', { tab: freshTab, views: freshViews, edits: api.posts('/api/edit').length });
  check(
    'E6-02 前置：全新干净文件、单实例、零编辑请求（因此没有任何队列）',
    freshTab !== null &&
      freshTab.dirty === false &&
      freshViews.length === 1 &&
      freshViews[0].hostViewId !== null &&
      api.posts('/api/edit').length === 0,
    { tab: freshTab, views: freshViews },
  );

  const oldView6 = freshViews[0].hostViewId;
  const gate6 = await installResponseGate(t.tab);
  api.reset();
  gate6.holdCloseForView(oldView6);
  await clickAt(t.tab, closeTabOf('fresh.md'), '关闭 fresh.md（E6）');
  const held6 = await gate6.waitHeld();
  const heldBody6 = await gate6.bodyOf(held6.requestId);
  fact('e6Held', { ...held6, body: heldBody6 });
  check(
    'E6-03 Host 已经真的关掉那个 View（APPLIED），Shell 还没收到',
    held6.status === 200 && heldBody6?.status === 'APPLIED' && api.responses('/api/close').length === 0,
    { status: held6.status, body: heldBody6, received: api.responses('/api/close').length },
  );

  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E6）');
  await t.tab.send('Input.insertText', { text: '\nE6 关闭途中第一次输入\n' });
  await sleep(1000);
  const typed6 = await lifecycle();
  const tab6 = typed6?.tabs?.find((tab) => tab.docId.includes('fresh.md')) ?? null;
  fact('e6Typed', { buffer: tab6?.buffer ?? null, dirty: tab6?.dirty ?? null, edits: api.posts('/api/edit').length });
  check(
    'E6-04 输入被接受，且没有用旧 View 发编辑',
    (tab6?.buffer ?? '').includes('E6 关闭途中第一次输入') && tab6?.dirty === true && api.posts('/api/edit').length === 0,
    { buffer: tab6?.buffer ?? null, edits: api.posts('/api/edit').length },
  );

  await gate6.continueHeld(held6.requestId);
  await sleep(2800);
  const afterAbort6 = await lifecycle();
  const survivor6 = Object.values(afterAbort6?.viewInstances ?? {}).find((item) => item.docId === tab6?.docId) ?? null;
  const pane6 = await paneView(t);
  fact('e6AfterAbort', { tab: afterAbort6?.tabs?.[0] ?? null, survivor: survivor6, pane: pane6 });
  check(
    'E6-05 关闭中止：文档记录保留、草稿完整',
    (afterAbort6?.tabs ?? []).some((tab) => tab.docId === tab6?.docId && tab.buffer.includes('E6 关闭途中第一次输入')),
    afterAbort6?.tabs ?? null,
  );
  check(
    'E6-06 可恢复实例保留（pending），原窗格仍显示文档且保存按钮可用',
    survivor6 !== null &&
      survivor6.docId === tab6?.docId &&
      survivor6.hostViewId === null &&
      pane6?.saveDisabled === false &&
      (pane6?.panes ?? []).some((item) => item.title && item.title.includes('fresh.md') && item.empty === false),
    { survivor: survivor6, pane: pane6 },
  );

  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E6：不再输入任何字符）');
  await sleep(3200);
  const edit6 = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const save6 = api.lastResponse('/api/save');
  const save6Post = json(save6?.postData ?? null);
  const after6 = await lifecycle();
  const final6 = Object.values(after6?.viewInstances ?? {}).find((item) => item.docId === tab6?.docId) ?? null;
  const buffer6 = after6?.tabs?.find((tab) => tab.docId === tab6?.docId)?.buffer ?? null;
  const file6 = readFileSync(FRESH, 'utf8').split('\r\n').join('\n');
  fact('e6Save', {
    edits: edit6,
    opens: api.posts('/api/open').length,
    save: { status: save6?.status ?? null, result: json(save6?.body)?.status ?? null, viewId: save6Post?.viewId ?? null },
    final: final6,
    dirty: after6?.tabs?.find((tab) => tab.docId === tab6?.docId)?.dirty ?? null,
    buffer: buffer6,
    file6,
  });
  check(
    'E6-07 保存自动建立队列并真的发出一条编辑（新 viewId、APPLIED）',
    edit6.length === 1 &&
      edit6[0].viewId !== null &&
      edit6[0].viewId !== oldView6 &&
      edit6[0].status === 200 &&
      edit6[0].result === 'APPLIED',
    { edits: edit6, oldView: oldView6 },
  );
  check(
    'E6-08 新 Host View 真实绑定（open +1，且不是旧 View）',
    api.posts('/api/open').length >= 1 && final6 !== null && final6.hostViewId !== null && final6.hostViewId !== oldView6,
    { opens: api.posts('/api/open').length, final: final6, oldView: oldView6 },
  );
  check(
    'E6-09 /api/save 用同一个新 View 且返回 COMMITTED',
    json(save6?.body)?.status === 'COMMITTED' && save6Post?.viewId === final6?.hostViewId,
    { response: json(save6?.body) ?? null, saveViewId: save6Post?.viewId ?? null, final: final6 },
  );
  check(
    'E6-10 磁盘文本与缓冲一致，且旧 View 没有参与编辑或保存',
    typeof buffer6 === 'string' && buffer6.includes('E6 关闭途中第一次输入') && file6 === buffer6 &&
      edit6.every((item) => item.viewId !== oldView6) &&
      save6Post?.viewId !== oldView6,
    { buffer: buffer6, file6, saveViewId: save6Post?.viewId ?? null },
  );

  const shot6 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '02-e6-after-save.png'), Buffer.from(shot6.data, 'base64'));
  await gate6.releaseAll();

  /* ================================================================== */
  /* E7：关闭失败后恢复                                                   */
  /* ================================================================== */
  section('E7 关闭失败后实例仍可用：继续编辑保存，故障解除后可重新关闭');

  api.reset();
  await clickAt(t.tab, nameRect('failing.md'), 'failing.md（E7 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor E7');
  await sleep(900);
  check('E7-01 前置：源码视图可用', await ensureEditor(t));

  const opened7 = await lifecycle();
  const tab7 = opened7?.tabs?.find((tab) => tab.docId.includes('failing.md')) ?? null;
  const view7 = Object.values(opened7?.viewInstances ?? {}).find((item) => item.docId === tab7?.docId) ?? null;
  fact('e7Opened', { tab: tab7, view: view7 });
  check(
    'E7-02 前置：单视图、干净',
    tab7 !== null && tab7.dirty === false && view7 !== null && view7.hostViewId !== null,
    { tab: tab7, view: view7 },
  );

  const failer = await installCloseFailer(t.tab);
  api.reset();
  failer.arm();
  await clickAt(t.tab, closeTabOf('failing.md'), '关闭 failing.md（E7 注入失败）');
  await sleep(2500);
  const afterFail = await lifecycle();
  const survivor7 = Object.values(afterFail?.viewInstances ?? {}).find((item) => item.docId === tab7?.docId) ?? null;
  const closeCalls = api.responses('/api/close').length;
  fact('e7Failed', {
    hits: failer.hits(),
    closeStatuses: api.responses('/api/close').map((call) => call.status),
    survivor: survivor7,
    tabs: afterFail?.tabs ?? null,
  });
  check(
    'E7-03 关闭真的失败（一条 /api/close 且是 500，不重发）',
    failer.hits() === 1 && closeCalls === 1 && api.responses('/api/close')[0]?.status === 500,
    { hits: failer.hits(), calls: api.responses('/api/close').map((call) => call.status) },
  );
  check(
    'E7-04 失败不摘实例：原实例仍持有原来的 Host View，文档记录还在',
    survivor7 !== null &&
      survivor7.hostViewId === view7.hostViewId &&
      (afterFail?.tabs ?? []).some((tab) => tab.docId === tab7?.docId),
    { survivor: survivor7, expected: view7.hostViewId },
  );

  /* 故障仍在的情况下继续编辑并保存：必须用原 View 并成功。 */
  api.reset();
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E7）');
  await t.tab.send('Input.insertText', { text: '\nE7 关闭失败之后继续写\n' });
  await sleep(1800);
  const edit7 = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  fact('e7Edited', { edits: edit7 });
  check(
    'E7-05 失败后继续编辑：仍用原 View，且 APPLIED',
    edit7.length === 1 && edit7[0].viewId === view7.hostViewId && edit7[0].result === 'APPLIED',
    { edits: edit7, view: view7.hostViewId },
  );

  await clickAt(t.tab, btn('保存'), '保存（E7）');
  await sleep(3000);
  const save7 = api.lastResponse('/api/save');
  const save7Post = json(save7?.postData ?? null);
  const after7 = await lifecycle();
  const buffer7 = after7?.tabs?.find((tab) => tab.docId === tab7?.docId)?.buffer ?? null;
  const file7 = readFileSync(FAIL, 'utf8').split('\r\n').join('\n');
  fact('e7Saved', {
    save: { status: save7?.status ?? null, result: json(save7?.body)?.status ?? null, viewId: save7Post?.viewId ?? null },
    buffer: buffer7,
    file7,
  });
  check(
    'E7-06 保存成功（COMMITTED，用原 View，磁盘与缓冲一致）',
    json(save7?.body)?.status === 'COMMITTED' &&
      save7Post?.viewId === view7.hostViewId &&
      typeof buffer7 === 'string' &&
      buffer7.includes('E7 关闭失败之后继续写') &&
      file7 === buffer7,
    { response: json(save7?.body) ?? null, saveViewId: save7Post?.viewId ?? null, buffer: buffer7, file7 },
  );

  /* 解除故障 → 干净文档可以重新关闭，且这次真的关掉。 */
  await failer.disarm();
  api.reset();
  await clickAt(t.tab, closeTabOf('failing.md'), '重新关闭 failing.md（E7 故障已解除）');
  await sleep(3000);
  const after7Close = await lifecycle();
  const close7 = api.lastResponse('/api/close');
  fact('e7Reclosed', { close: { status: close7?.status ?? null, body: json(close7?.body) ?? null }, state: after7Close });
  check(
    'E7-07 故障解除后重新关闭成功（close APPLIED），实例与记录都清理',
    json(close7?.body)?.status === 'APPLIED' &&
      !(after7Close?.tabs ?? []).some((tab) => tab.docId === tab7?.docId) &&
      Object.values(after7Close?.viewInstances ?? {}).every((item) => item.docId !== tab7?.docId),
    { close: json(close7?.body) ?? null, tabs: after7Close?.tabs ?? null, instances: after7Close?.viewInstances ?? null },
  );

  const shot7 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '03-e7-after-reclose.png'), Buffer.from(shot7.data, 'base64'));
  /* ================================================================== */
  /* E8：最后一格关闭入口（B4-R3-PRE）                                    */
  /* ================================================================== */
  section('E8 最后一格关闭入口：未保存拒绝（零请求）、保存后正常关闭');

  api.reset();
  await clickAt(t.tab, nameRect('entry.md'), 'entry.md（E8 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor E8');
  await sleep(900);
  check('E8-01 前置：源码视图可用', await ensureEditor(t));

  const opened8 = await lifecycle();
  const tab8 = opened8?.tabs?.find((tab) => tab.docId.includes('entry.md')) ?? null;
  const instances8 = Object.entries(opened8?.viewInstances ?? {})
    .map(([id, item]) => ({ id, ...item }))
    .filter((item) => item.docId === tab8?.docId);
  fact('e8Opened', { tab: tab8, instances: instances8 });
  check(
    'E8-02 前置：单实例、干净、零编辑请求',
    tab8 !== null && tab8.dirty === false && instances8.length === 1 && instances8[0].hostViewId !== null,
    { tab: tab8, instances: instances8 },
  );
  const only8 = instances8[0];

  api.reset();
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E8）');
  await t.tab.send('Input.insertText', { text: '\nE8 还没保存的草稿\n' });
  await sleep(1600);
  const typed8 = await lifecycle();
  const dirty8 = typed8?.tabs?.find((tab) => tab.docId === tab8?.docId) ?? null;
  check(
    'E8-03 前置：Shell 有未保存草稿（Core 已同步，但还没落盘）',
    (dirty8?.buffer ?? '').includes('E8 还没保存的草稿') && dirty8?.dirty === true,
    { tab: dirty8, edits: api.posts('/api/edit').length },
  );

  /* 关最后一格：本地就能判定的事必须明确拒绝，且一条 /api/close 都不发。 */
  api.reset();
  const refused8 = await ev(t.tab, `window.__wsCloseView(${JSON.stringify(only8.id)})`, true);
  await sleep(900);
  const afterRefuse8 = await lifecycle();
  const kept8 = afterRefuse8?.tabs?.find((tab) => tab.docId === tab8?.docId) ?? null;
  const still8 =
    Object.values(afterRefuse8?.viewInstances ?? {}).find((item) => item.docId === tab8?.docId) ?? null;
  fact('e8Refused', {
    refused: refused8,
    closeCalls: api.responses('/api/close').length,
    tab: kept8,
    instance: still8,
  });
  check(
    'E8-04 未保存时拒绝关闭：ERR_DRAFT_UNSAVED 且零 /api/close',
    refused8?.status === 'blocked' &&
      refused8?.errorCode === 'ERR_DRAFT_UNSAVED' &&
      api.responses('/api/close').length === 0,
    { refused: refused8, closeCalls: api.responses('/api/close').length },
  );
  check(
    'E8-05 拒绝之后记录、草稿、Host View 全部原样',
    kept8 !== null &&
      kept8.buffer.includes('E8 还没保存的草稿') &&
      kept8.dirty === true &&
      still8?.hostViewId === only8.hostViewId,
    { tab: kept8, instance: still8 },
  );

  /* 保存 → 同一条入口必须能真的关掉。 */
  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E8）');
  await sleep(3000);
  const save8 = api.lastResponse('/api/save');
  const afterSave8 = await lifecycle();
  const clean8 = afterSave8?.tabs?.find((tab) => tab.docId === tab8?.docId) ?? null;
  const file8 = readFileSync(ENTRY, 'utf8').split('\r\n').join('\n');
  fact('e8Saved', { save: json(save8?.body)?.status ?? null, dirty: clean8?.dirty ?? null, file8 });
  check(
    'E8-06 保存 COMMITTED 且标签转为干净',
    json(save8?.body)?.status === 'COMMITTED' && clean8?.dirty === false && file8.includes('E8 还没保存的草稿'),
    { save: json(save8?.body) ?? null, dirty: clean8?.dirty ?? null, file8 },
  );

  api.reset();
  const closed8 = await ev(t.tab, `window.__wsCloseView(${JSON.stringify(only8.id)})`, true);
  await sleep(1500);
  const final8 = await lifecycle();
  fact('e8Closed', {
    closed: closed8,
    close: json(api.lastResponse('/api/close')?.body) ?? null,
    state: final8,
  });
  check(
    'E8-07 干净之后同一入口关闭成功（APPLIED），记录与实例都清理',
    closed8?.status === 'closed' &&
      json(api.lastResponse('/api/close')?.body)?.status === 'APPLIED' &&
      !(final8?.tabs ?? []).some((tab) => tab.docId === tab8?.docId) &&
      Object.values(final8?.viewInstances ?? {}).every((item) => item.docId !== tab8?.docId),
    { closed: closed8, state: final8 },
  );

  const shot8 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '04-e8-entry.png'), Buffer.from(shot8.data, 'base64'));

  report.screenshots = [
    '01-e5-after-save.png',
    '02-e6-after-save.png',
    '03-e7-after-reclose.png',
    '04-e8-entry.png',
  ];

  const total = Object.keys(report.checks).length;
  const passed = Object.values(report.checks).filter(Boolean).length;
  report.summary = { total, passed, failed: total - passed };
  console.log(`\n=== 汇总 === ${passed}/${total} 通过；skipped=${report.skipped.join(',') || '无'}`);
  if (passed !== total) exitCode = 1;
} catch (error) {
  exitCode = 1;
  report.error = String(error?.stack ?? error);
  console.error('验证中断：', error);
} finally {
  try {
    writeFileSync(join(HERE, 'browser-verification.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } catch {
    /* 证据落盘失败不影响退出码 */
  }
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* 已经退出 */
    }
  }
  await sleep(300);
  process.exit(exitCode);
}
