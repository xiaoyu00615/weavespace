/**
 * UI-F03-B3-R4 真实 Windows Chrome + 真实 Host 复验（E 项）。
 *
 * R1～R3 的证据目录保持原样。本轮只补两个重点场景：
 *
 * | 场景 | 做法 | 断言依据 |
 * |---|---|---|
 * | E1 队列不跨生命周期 | 编辑→保存→关标签→重开同一文件→再编辑→保存 | 重开之后的 /api/edit 全部带**新** viewId；没有 4xx；保存 COMMITTED；磁盘内容正确 |
 * | E2 切换中止后直接保存 | 按住最后一次 /api/close（CDP Fetch），期间真实键入 | 模式仍是 live、新 viewId ≠ 旧、编辑落到新 View、保存 COMMITTED、磁盘一致 |
 *
 * 两个场景都**不用**"几十毫秒内手动抢操作"：E2 用 CDP 把 Host 的 close 响应钉住，
 * 顺序完全由脚本决定。
 *
 * **注入点**：CDP `Fetch` 域，只拦 `/api/open` 与 `/api/close`；挂起 = 慢网络，
 * 只改浏览器侧时序，不动产品代码。
 *
 * **状态观测**：开发构建里 Shell 暴露只读的 `window.__wsLifecycle()`（见
 * `DocumentActionsContext` 的 effect；`import.meta.env.DEV` 为假时不会进产物）。
 *
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b3r4`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.R4_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b3r4-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const NOTE = join(ROOT_A, 'note.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5491;
const APP_PORT = 5492;
const CDP_PORT = 9391;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = { run: 'ui-f03-b3-r4', at: new Date().toISOString(), checks: {}, detail: {}, facts: {}, skipped: [] };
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
  writeFileSync(NOTE, '# note\n\nB3-R4 复验用文件。\n', 'utf8');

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

async function ensureEditor(t) {
  if ((await ev(t.tab, `document.querySelectorAll('.editor__area').length`, false)) > 0) return true;
  const clicked = await ev(
    t.tab,
    `(() => {
      const pane = [...document.querySelectorAll('.pane')].find(p => p.querySelector('.pane__title'));
      const btn = pane && [...pane.querySelectorAll('.pane__modes button')].find(b => b.innerText.trim() === '源码');
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
    true,
  );
  await sleep(600);
  return clicked === true && (await ev(t.tab, `document.querySelectorAll('.editor__area').length`, false)) > 0;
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
      at: Date.now(),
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
    reset: () => {
      calls.length = 0;
    },
    lastResponse(path) {
      const list = calls.filter((item) => item.path === path && item.status !== null);
      return list.length > 0 ? list[list.length - 1] : null;
    },
  };
}

/**
 * 只拦 `/api/close`：按目标 viewId 精确挂住（同一时刻还有临时刷新视图的释放请求，
 * 无条件挂"下一次 close"会误伤，R3 已经踩过）。
 */
async function installCloseGate(tab) {
  const held = new Map();
  const pausedLog = [];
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
    pausedLog.push({ viewId, hasPostData: params.request?.postData != null });
    if (holdFor !== null && (viewId === holdFor || viewId === null)) {
      holdFor = null;
      held.set(params.requestId, { requestId: params.requestId, networkId: params.networkId ?? null, viewId });
      return;
    }
    try {
      await tab.send('Fetch.continueRequest', { requestId: params.requestId });
    } catch {
      /* 页面已经取消 */
    }
  });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/close*', requestStage: 'Request' }] });

  return {
    pausedLog,
    holdCloseForView(viewId) {
      holdFor = viewId;
    },
    async waitHeld(timeoutMs = 20000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (held.size > 0) return [...held.values()][0];
        await sleep(60);
      }
      throw new Error('timeout waiting for held close');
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

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;

try {
  section('环境');
  await resetFixture();
  check('E-01 fixture 就绪（note.md 已写入）', readFileSync(NOTE, 'utf8').includes('B3-R4'), null);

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
  await t.tab.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await t.tab.send('Network.enable');
  const api = watchApi(t.tab);
  const lifecycle = async () => ev(t.tab, `window.__wsLifecycle ? window.__wsLifecycle() : null`, false);

  await t.tab.send('Page.navigate', { url: APP });
  await sleep(2400);
  await ev(t.tab, `${btn('真实文件')}?.click()`);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
  await sleep(800);
  check('E-02 只读诊断入口可用（开发构建）', (await ev(t.tab, `typeof window.__wsLifecycle === 'function'`, false)) === true);

  /* ================================================================== */
  /* E1：编辑 → 保存 → 关闭 → 重开同一文件 → 再编辑保存                   */
  /* ================================================================== */
  section('E1 关闭后重开同一文件：旧队列不得污染新生命周期');

  await clickAt(t.tab, nameRect('note.md'), 'note.md（E1 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);
  check('E1-00 前置：note.md 有可编辑的源码视图', await ensureEditor(t));

  const openedFirst = await lifecycle();
  const firstInstance = Object.values(openedFirst?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'));
  const firstViewId = firstInstance?.hostViewId ?? null;
  fact('e1First', { viewId: firstViewId, tabs: openedFirst?.tabs ?? null });
  check('E1-01 前置：首开有且只有一个绑定的 Host View', typeof firstViewId === 'string' && firstViewId.length > 0, firstViewId);

  api.reset();
  check('E1-01b 编辑器可聚焦', await ensureEditor(t));
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E1 第一代）');
  await t.tab.send('Input.insertText', { text: '\nE1 第一代内容\n' });
  await sleep(900);
  await clickAt(t.tab, btn('保存'), '保存（E1 第一代）');
  await sleep(2200);
  const firstSave = api.lastResponse('/api/save');
  fact('e1FirstSave', { status: firstSave?.status ?? null, result: json(firstSave?.body)?.status ?? null });
  check(
    'E1-02 第一代保存真实落盘（COMMITTED 且磁盘含该行）',
    json(firstSave?.body)?.status === 'COMMITTED' && readFileSync(NOTE, 'utf8').includes('E1 第一代内容'),
    json(firstSave?.body) ?? null,
  );

  const cleanState = await lifecycle();
  fact('e1BeforeClose', { dirty: cleanState?.tabs?.[0]?.dirty ?? null, instances: cleanState?.viewInstances ?? null });
  api.reset();
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（E1）');
  await sleep(2200);
  const closeCall = api.lastResponse('/api/close');
  const afterClose = await lifecycle();
  fact('e1Close', {
    status: closeCall?.status ?? null,
    result: json(closeCall?.body)?.status ?? null,
    tabs: afterClose?.tabs ?? null,
    instances: afterClose?.viewInstances ?? null,
  });
  check(
    'E1-03 关闭真实完成：Host APPLIED，标签与实例都清空',
    json(closeCall?.body)?.status === 'APPLIED' &&
      (afterClose?.tabs ?? []).length === 0 &&
      Object.keys(afterClose?.viewInstances ?? {}).length === 0,
    { close: json(closeCall?.body) ?? null, tabs: afterClose?.tabs ?? null },
  );

  /* 重开同一个真实文件：这是"另一条文档记录"（新的生命周期/新的 View）。 */
  api.reset();
  await clickAt(t.tab, nameRect('note.md'), 'note.md（E1 重开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);
  check('E1-04 前置：重开后仍有可编辑的源码视图', await ensureEditor(t));

  const reopened = await lifecycle();
  const secondInstance = Object.values(reopened?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'));
  const secondViewId = secondInstance?.hostViewId ?? null;
  fact('e1Reopen', { viewId: secondViewId, tabs: reopened?.tabs ?? null });
  check(
    'E1-05 重开拿到的是**新**的 Host View（不是刚关掉的那个）',
    typeof secondViewId === 'string' && secondViewId !== firstViewId,
    { firstViewId, secondViewId },
  );
  check(
    'E1-06 重开的缓冲来自磁盘（第一代内容仍在）',
    (reopened?.tabs ?? []).some((item) => item.buffer.includes('E1 第一代内容')),
    reopened?.tabs ?? null,
  );

  /* 第二代输入：这一批编辑必须全部走**新** View。 */
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E1 第二代）');
  await t.tab.send('Input.insertText', { text: 'E1 第二代内容\n' });
  await sleep(1200);
  const editCalls = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    sessionId: json(call.postData)?.sessionId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  fact('e1Edits', editCalls);
  check(
    'E1-07 重开之后的编辑请求全部带新 viewId，且没有一次失败',
    editCalls.length > 0 &&
      editCalls.every((item) => item.viewId === secondViewId) &&
      editCalls.every((item) => item.status === 200 && item.result === 'APPLIED'),
    editCalls,
  );
  check(
    'E1-08 旧队列没有把输入发到已关闭的 View（没有一条 edit 带旧 viewId）',
    editCalls.every((item) => item.viewId !== firstViewId),
    editCalls.map((item) => item.viewId),
  );

  await clickAt(t.tab, btn('保存'), '保存（E1 第二代）');
  await sleep(2400);
  const secondSave = api.lastResponse('/api/save');
  const afterSecond = await lifecycle();
  fact('e1SecondSave', {
    status: secondSave?.status ?? null,
    result: json(secondSave?.body)?.status ?? null,
    dirty: afterSecond?.tabs?.[0]?.dirty ?? null,
    file: readFileSync(NOTE, 'utf8'),
  });
  check(
    'E1-09 第二代保存真实落盘（COMMITTED、标签转干净、磁盘含新内容）',
    json(secondSave?.body)?.status === 'COMMITTED' &&
      afterSecond?.tabs?.[0]?.dirty === false &&
      readFileSync(NOTE, 'utf8').includes('E1 第二代内容'),
    { response: json(secondSave?.body) ?? null, dirty: afterSecond?.tabs?.[0]?.dirty ?? null },
  );

  /* ================================================================== */
  /* E2：模式切换归还最后一个 View 途中输入 → 中止 → 直接保存              */
  /* ================================================================== */
  section('E2 切换归还最后一个 View 途中输入：中止后直接点击保存');

  const beforeSwitch = await lifecycle();
  const switchViewId =
    Object.values(beforeSwitch?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))?.hostViewId ?? null;
  fact('e2Before', { mode: beforeSwitch?.mode ?? null, viewId: switchViewId, dirty: beforeSwitch?.tabs?.[0]?.dirty ?? null });
  check('E2-00 前置：单视图、干净、live', typeof switchViewId === 'string' && beforeSwitch?.tabs?.[0]?.dirty === false, switchViewId);

  const gate = await installCloseGate(t.tab);
  api.reset();
  gate.holdCloseForView(switchViewId);
  await clickAt(t.tab, btn('演示'), '切换模式：演示');
  const held = await gate.waitHeld();
  fact('e2HeldClose', { ...held, pausedLog: gate.pausedLog });

  const midSwitch = await lifecycle();
  fact('e2Mid', { mode: midSwitch?.mode ?? null, tabs: midSwitch?.tabs ?? null, instances: midSwitch?.viewInstances ?? null });
  check(
    'E2-01 归还途中模式尚未提交（仍是 live），文档仍在',
    midSwitch?.mode === 'live' && (midSwitch?.tabs ?? []).length === 1,
    { mode: midSwitch?.mode ?? null, tabs: midSwitch?.tabs ?? null },
  );

  check('E2-02 归还途中编辑器仍可用', await ensureEditor(t));
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E2）');
  await t.tab.send('Input.insertText', { text: '\nE2 切换途中敲进去的一行\n' });
  await sleep(900);
  const typed = await lifecycle();
  fact('e2Typed', { buffer: typed?.tabs?.[0]?.buffer ?? null, dirty: typed?.tabs?.[0]?.dirty ?? null });
  check(
    'E2-03 归还途中的输入被接受（缓冲可见、标签转脏）',
    (typed?.tabs?.[0]?.buffer ?? '').includes('E2 切换途中敲进去的一行') && typed?.tabs?.[0]?.dirty === true,
    typed?.tabs?.[0] ?? null,
  );

  /* 放行：Host 真的关掉了那个 View，切换因新输入中止。 */
  const shotDuring = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e2-during-switch.png'), Buffer.from(shotDuring.data, 'base64'));
  const continued = await gate.continueHeld(held.requestId);
  await sleep(3200);
  const afterAbort = await lifecycle();
  const openCalls = api.posts('/api/open');
  const editAfter = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const rebound =
    Object.values(afterAbort?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))?.hostViewId ?? null;
  fact('e2AfterAbort', {
    continued,
    mode: afterAbort?.mode ?? null,
    tabs: afterAbort?.tabs ?? null,
    instances: afterAbort?.viewInstances ?? null,
    opens: openCalls.length,
    edits: editAfter,
    rebound,
    orphanViews: afterAbort?.orphanViews ?? null,
  });

  check(
    'E2-04 切换已中止：模式仍是 live，草稿完整保留',
    afterAbort?.mode === 'live' &&
      (afterAbort?.tabs ?? []).some((item) => (item.buffer ?? '').includes('E2 切换途中敲进去的一行')),
    { mode: afterAbort?.mode ?? null, tabs: afterAbort?.tabs ?? null },
  );
  check(
    'E2-05 中止后重新绑定了一个真实的新 Host View',
    typeof rebound === 'string' && rebound !== switchViewId && openCalls.length >= 1,
    { rebound, switchViewId, opens: openCalls.length },
  );
  check(
    'E2-06 草稿已自行同步（编辑请求带新 viewId 且 APPLIED，无一条带旧 viewId）',
    editAfter.length > 0 &&
      editAfter.every((item) => item.viewId === rebound) &&
      editAfter.every((item) => item.status === 200 && item.result === 'APPLIED'),
    editAfter,
  );

  /* 直接点保存：不需要用户再敲任何字符。 */
  await clickAt(t.tab, btn('保存'), '保存（E2）');
  await sleep(2600);
  const saveCall = api.lastResponse('/api/save');
  const afterSave = await lifecycle();
  const fileText = readFileSync(NOTE, 'utf8');
  fact('e2Save', {
    status: saveCall?.status ?? null,
    result: json(saveCall?.body)?.status ?? null,
    dirty: afterSave?.tabs?.[0]?.dirty ?? null,
    fileHasLine: fileText.includes('E2 切换途中敲进去的一行'),
  });
  check(
    'E2-07 直接保存成功：Host COMMITTED、标签转干净',
    json(saveCall?.body)?.status === 'COMMITTED' && afterSave?.tabs?.[0]?.dirty === false,
    { response: json(saveCall?.body) ?? null, dirty: afterSave?.tabs?.[0]?.dirty ?? null },
  );
  check(
    'E2-08 磁盘内容与最新草稿一致',
    fileText.includes('E2 切换途中敲进去的一行') && fileText.includes('E1 第二代内容'),
    fileText,
  );

  const finalState = await lifecycle();
  fact('e2Final', {
    mode: finalState?.mode ?? null,
    instances: finalState?.viewInstances ?? null,
    orphans: finalState?.orphanViews ?? null,
    report: finalState?.report ?? null,
  });
  check(
    'E2-09 生命周期不变量自洽（无问题、无待清理残留）',
    Array.isArray(finalState?.report?.problems) &&
      finalState.report.problems.length === 0 &&
      (finalState?.orphanViews ?? []).length === 0,
    finalState?.report ?? null,
  );
  check(
    'E2-10 没有切到演示模式（中止是真实的）',
    finalState?.mode === 'live' &&
      (await ev(t.tab, `document.querySelector('.badge')?.textContent ?? ''`, false)) === '真实文件',
    finalState?.mode ?? null,
  );

  await gate.releaseAll();

  /* 收尾截图：live 模式、标签干净、内容已落盘。 */
  const shotFinal = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '02-e2-after-save.png'), Buffer.from(shotFinal.data, 'base64'));
  report.screenshots = ['01-e2-during-switch.png', '02-e2-after-save.png'];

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
