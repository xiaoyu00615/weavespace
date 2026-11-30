/**
 * UI-F03-B4-R1 真实 Windows Chrome + 真实 Host 复验（E4）。
 *
 * 场景：**关闭中断后用户直接在原窗格保存**（B3-DEBT-01 的验收）。
 *
 * | 步骤 | 做法 | 断言依据 |
 * |---|---|---|
 * | 1 | 打开 Live 文档，切到源码 | 单视图、干净 |
 * | 2 | 点标签关闭（整份关闭） | 关闭事务开始 |
 * | 3 | CDP 在 `/api/close` **Response** 阶段按住 | 响应体已算出 `APPLIED`，页面还没收到 |
 * | 4 | 在响应交付前键入新内容 | 缓冲可见、标签转脏 |
 * | 5 | 放行响应 | 关闭因新输入中止 |
 * | 6 | 检查窗格与实例 | 窗格**仍显示文档**、实例仍在且 `hostViewId=null` |
 * | 7 | **不点标签**，直接点保存 | 新 Host View + `/api/edit` APPLIED + `/api/save` COMMITTED |
 * | 8 | 核对磁盘 | 与编辑器缓冲逐字节一致；无 orphanViews；生命周期报告干净 |
 *
 * 与 R4.1 的 E3 的差别：E3 在关闭中止后窗格已经空了，必须先点回标签；
 * 本轮修的就是这件事——E4 全程**不点标签**。
 *
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b4r1`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.B4R1_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b4r1-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const NOTE = join(ROOT_A, 'note.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5495;
const APP_PORT = 5496;
const CDP_PORT = 9395;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = { run: 'ui-f03-b4-r1', at: new Date().toISOString(), checks: {}, detail: {}, facts: {}, skipped: [] };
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
  writeFileSync(NOTE, '# note\n\nB4-R1 复验用文件（只此一行）。\n', 'utf8');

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

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;

try {
  section('环境');
  await resetFixture();
  check('E4-00 fixture 就绪（全新干净文件）', readFileSync(NOTE, 'utf8').includes('B4-R1'), null);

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
  const paneView = async () =>
    ev(
      t.tab,
      `({
        panes: [...document.querySelectorAll('.pane')].map(p => ({
          title: p.querySelector('.pane__title')?.innerText ?? null,
          empty: !!p.querySelector('.pane__empty'),
          editor: !!p.querySelector('.editor__area'),
        })),
        saveDisabled: (() => {
          const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '保存');
          return b ? b.disabled : null;
        })(),
      })`,
      false,
    );

  await t.tab.send('Page.navigate', { url: APP });
  await sleep(2400);
  await ev(t.tab, `${btn('真实文件')}?.click()`);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
  await sleep(800);

  /* ================================================================== */
  /* E4：整份关闭被中断 → 原窗格直接保存                                  */
  /* ================================================================== */
  section('E4 关闭中断后原窗格直接保存（不点标签）');

  api.reset();
  await clickAt(t.tab, nameRect('note.md'), 'note.md（E4 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);
  check('E4-01 前置：源码视图可用', await ensureEditor(t));

  const opened = await lifecycle();
  const oldViewId =
    Object.values(opened?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))?.hostViewId ?? null;
  fact('e4Opened', { viewId: oldViewId, dirty: opened?.tabs?.[0]?.dirty ?? null });
  check(
    'E4-02 前置：单视图、干净、零编辑请求',
    typeof oldViewId === 'string' && opened?.tabs?.[0]?.dirty === false && api.posts('/api/edit').length === 0,
    { viewId: oldViewId, edits: api.posts('/api/edit').length },
  );

  const gate = await installResponseGate(t.tab);
  api.reset();
  gate.holdCloseForView(oldViewId);
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（E4）');
  const held = await gate.waitHeld();
  const heldBody = await gate.bodyOf(held.requestId);
  fact('e4Held', { ...held, body: heldBody });
  check(
    'E4-03 Host 已经真的执行了 close（响应体 APPLIED），Shell 还没收到',
    held.status === 200 && heldBody?.status === 'APPLIED' && api.responses('/api/close').length === 0,
    { status: held.status, body: heldBody, received: api.responses('/api/close').length },
  );

  /* 响应交付前键入新内容。 */
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E4）');
  await t.tab.send('Input.insertText', { text: '\nE4 关闭途中第一次输入\n' });
  await sleep(1000);
  const typed = await lifecycle();
  fact('e4Typed', { buffer: typed?.tabs?.[0]?.buffer ?? null, dirty: typed?.tabs?.[0]?.dirty ?? null, edits: api.posts('/api/edit').length });
  check(
    'E4-04 输入被接受（缓冲可见、标签转脏），且没有拿旧 View 发编辑',
    (typed?.tabs?.[0]?.buffer ?? '').includes('E4 关闭途中第一次输入') &&
      typed?.tabs?.[0]?.dirty === true &&
      api.posts('/api/edit').length === 0,
    { buffer: typed?.tabs?.[0]?.buffer ?? null, edits: api.posts('/api/edit').length },
  );

  /* 放行：Shell 收到 APPLIED，关闭因新输入中止。 */
  await gate.continueHeld(held.requestId);
  await sleep(2800);

  const afterAbort = await lifecycle();
  const pane = await paneView();
  const instances = Object.values(afterAbort?.viewInstances ?? {});
  const survivor = instances.find((item) => item.docId.includes('note.md')) ?? null;
  fact('e4AfterAbort', {
    mode: afterAbort?.mode ?? null,
    tabs: afterAbort?.tabs ?? null,
    instances: afterAbort?.viewInstances ?? null,
    pane,
  });

  check(
    'E4-05 关闭已中止：文档记录保留、草稿完整',
    (afterAbort?.tabs ?? []).length === 1 &&
      (afterAbort?.tabs?.[0]?.buffer ?? '').includes('E4 关闭途中第一次输入'),
    afterAbort?.tabs ?? null,
  );
  check(
    'E4-06 实例留成 pending（还在，hostViewId=null，组归属不变）',
    survivor !== null && survivor.hostViewId === null && survivor.groupId === 'legacy-group:primary',
    survivor,
  );
  check(
    'E4-07 原窗格仍然显示这份文档（没有变空）',
    Array.isArray(pane?.panes) &&
      pane.panes.some((item) => item.title && item.title.includes('note.md') && item.empty === false),
    pane,
  );
  check(
    'E4-08 保存按钮可用（不点标签就能直接保存）',
    pane?.saveDisabled === false,
    pane,
  );

  /* 直接点保存：不点标签、不再输入任何字符。 */
  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E4）');
  await sleep(3200);
  const edits = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const saveCall = api.lastResponse('/api/save');
  const savePost = json(saveCall?.postData ?? null);
  const opens = api.posts('/api/open').length;
  const afterSave = await lifecycle();
  const finalViewId =
    Object.values(afterSave?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))?.hostViewId ?? null;
  const buffer = afterSave?.tabs?.[0]?.buffer ?? null;
  const fileText = readFileSync(NOTE, 'utf8');
  fact('e4Save', {
    edits,
    opens,
    save: { status: saveCall?.status ?? null, result: json(saveCall?.body)?.status ?? null, viewId: savePost?.viewId ?? null },
    finalViewId,
    dirty: afterSave?.tabs?.[0]?.dirty ?? null,
    buffer,
    fileText,
  });

  check(
    'E4-09 保存自动创建队列并真的发出编辑（一条 /api/edit，带新 viewId，APPLIED）',
    edits.length === 1 &&
      edits[0].viewId !== null &&
      edits[0].viewId !== oldViewId &&
      edits[0].status === 200 &&
      edits[0].result === 'APPLIED',
    edits,
  );
  check(
    'E4-10 新的 Host View 已绑定（open +1，且不是旧 View）',
    opens >= 1 && typeof finalViewId === 'string' && finalViewId !== oldViewId,
    { opens, finalViewId, oldViewId },
  );
  check(
    'E4-11 /api/save 用同一个 View 且返回 COMMITTED',
    json(saveCall?.body)?.status === 'COMMITTED' && savePost?.viewId === finalViewId,
    { response: json(saveCall?.body) ?? null, saveViewId: savePost?.viewId ?? null, finalViewId },
  );
  check(
    'E4-12 磁盘内容与编辑器缓冲逐字节一致',
    typeof buffer === 'string' && buffer.includes('E4 关闭途中第一次输入') && fileText.split('\r\n').join('\n') === buffer,
    { buffer, fileText },
  );
  check(
    'E4-13 旧 View 没有参与任何请求（编辑/保存都不用旧 viewId）',
    edits.every((item) => item.viewId !== oldViewId) && savePost?.viewId !== oldViewId,
    { edits, saveViewId: savePost?.viewId ?? null },
  );
  check(
    'E4-14 没有 orphanViews，生命周期报告无问题',
    (afterSave?.orphanViews ?? []).length === 0 &&
      Array.isArray(afterSave?.report?.problems) &&
      afterSave.report.problems.length === 0,
    { orphans: afterSave?.orphanViews ?? null, report: afterSave?.report ?? null },
  );

  const shot = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e4-after-save.png'), Buffer.from(shot.data, 'base64'));
  report.screenshots = ['01-e4-after-save.png'];

  await gate.releaseAll();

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
