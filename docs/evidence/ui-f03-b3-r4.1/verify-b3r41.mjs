/**
 * UI-F03-B3-R4.1 真实 Windows Chrome + 真实 Host 复验（E3）。
 *
 * R1～R4 的证据目录保持原样。本轮只补一个场景：**关闭中的首次编辑**。
 *
 * | 场景 | 做法 | 断言依据 |
 * |---|---|---|
 * | E3 | 干净文件 → 关最后一个 View（CDP 在 **Response** 阶段按住）→ 键入 → 放行 → 直接保存 | Host 真的 APPLIED；第一次输入没有发出 /api/edit；保存时新建队列并发出一条带新 viewId 的 applyEdit；save COMMITTED；磁盘与编辑器缓冲逐字节一致 |
 *
 * 与 R4 的 E2 的关键差别：E2 挂的是**请求**阶段（Host 还没收到），E3 必须挂
 * **响应**阶段——Host 已经执行 `closeDocument` 并算出 `APPLIED`，只是 Shell 还没
 * 拿到。那才是"旧 View 已经不存在，但 Shell 以为还在"的真实竞态。
 *
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b3r41`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.R41_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b3r41-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const NOTE = join(ROOT_A, 'note.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5493;
const APP_PORT = 5494;
const CDP_PORT = 9393;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = { run: 'ui-f03-b3-r4.1', at: new Date().toISOString(), checks: {}, detail: {}, facts: {}, skipped: [] };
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
  /* 全新干净文件：打开即可用，用户从未编辑过。 */
  writeFileSync(NOTE, '# note\n\nB3-R4.1 复验用文件（只此一行）。\n', 'utf8');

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
const tabOf = (name) => `(() => {
  const tab = [...document.querySelectorAll('.tab')].find(t => t.innerText.includes(${JSON.stringify(name)}));
  return tab ?? null;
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

/**
 * `/api/close` 的**响应阶段**拦截器。
 *
 * `requestStage: 'Response'` 意味着：Host 已经收下请求、执行了 `closeDocument`、
 * 把结论写进响应体，只是浏览器还没把它交给页面。这正是 E3 要的时序。
 * 被挂住时用 `Fetch.getResponseBody` 读结论——它可以证明 Host 那边真的 APPLIED。
 */
async function installResponseGate(tab) {
  const held = new Map();
  let disabled = false;
  let holdFor = null;

  tab.on('Fetch.requestPaused', async (params) => {
    if (disabled) return;
    const isClose = params.request.url.includes('/api/close');
    /* 非 close 的请求在 Response 阶段被拦下也要放行。 */
    if (!isClose) {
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
        at: Date.now(),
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
    /** 读 Host 已经写好的响应体（不改任何状态）。 */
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
  check('E3-00 fixture 就绪（全新干净文件）', readFileSync(NOTE, 'utf8').includes('B3-R4.1'), null);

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

  /* ================================================================== */
  /* E3：干净文件 → 关闭中首次输入 → 直接保存                              */
  /* ================================================================== */
  section('E3 关闭中首次输入：保存必须现建队列、真同步、真写盘');

  api.reset();
  await clickAt(t.tab, nameRect('note.md'), 'note.md（E3 打开）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);
  check('E3-01 前置：有可编辑的源码视图', await ensureEditor(t));

  const opened = await lifecycle();
  const openedInstance = Object.values(opened?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'));
  const oldViewId = openedInstance?.hostViewId ?? null;
  const initialBuffer = opened?.tabs?.[0]?.buffer ?? null;
  fact('e3Opened', { viewId: oldViewId, dirty: opened?.tabs?.[0]?.dirty ?? null, buffer: initialBuffer });
  check(
    'E3-02 前置：单视图、干净、且一次编辑都没发生过（0 个 /api/edit）',
    typeof oldViewId === 'string' &&
      opened?.tabs?.[0]?.dirty === false &&
      api.posts('/api/edit').length === 0,
    { viewId: oldViewId, dirty: opened?.tabs?.[0]?.dirty ?? null, edits: api.posts('/api/edit').length },
  );

  const gate = await installResponseGate(t.tab);
  api.reset();
  gate.holdCloseForView(oldViewId);
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（E3）');
  const held = await gate.waitHeld();
  const heldBody = await gate.bodyOf(held.requestId);
  fact('e3Held', { ...held, body: heldBody });

  check(
    'E3-03 Host 已经真的执行了 close（响应体 APPLIED），只是 Shell 还没收到',
    held.status === 200 && heldBody?.status === 'APPLIED' && api.responses('/api/close').length === 0,
    { status: held.status, body: heldBody, received: api.responses('/api/close').length },
  );

  const mid = await lifecycle();
  check(
    'E3-04 此刻 Shell 仍以为 View 在（关闭在途、文档还在、模式仍 live）',
    mid?.mode === 'live' &&
      (mid?.tabs ?? []).length === 1 &&
      Object.values(mid?.viewInstances ?? {}).some((item) => item.hostViewId === oldViewId),
    { mode: mid?.mode ?? null, tabs: mid?.tabs ?? null, instances: mid?.viewInstances ?? null },
  );

  /* 第一次输入：关闭事务在途 → 只更新缓冲，不建队列，不用旧 View 发编辑。 */
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器（E3）');
  await t.tab.send('Input.insertText', { text: '\nE3 关闭途中第一次输入\n' });
  await sleep(1000);
  const typed = await lifecycle();
  fact('e3Typed', {
    buffer: typed?.tabs?.[0]?.buffer ?? null,
    dirty: typed?.tabs?.[0]?.dirty ?? null,
    edits: api.posts('/api/edit').length,
  });
  check(
    'E3-05 第一次输入被接受（缓冲可见、标签转脏）',
    (typed?.tabs?.[0]?.buffer ?? '').includes('E3 关闭途中第一次输入') && typed?.tabs?.[0]?.dirty === true,
    typed?.tabs?.[0] ?? null,
  );
  check(
    'E3-06 第一次输入没有使用旧 View（关闭在途期间 0 个 /api/edit）',
    api.posts('/api/edit').length === 0,
    api.posts('/api/edit').map((call) => json(call.postData)?.viewId ?? null),
  );

  /* 放行：Shell 现在才收到 APPLIED，关闭因新输入中止。 */
  const continued = await gate.continueHeld(held.requestId);
  await sleep(2600);
  const afterAbort = await lifecycle();
  const closeResponse = api.lastResponse('/api/close');
  fact('e3AfterAbort', {
    continued,
    close: json(closeResponse?.body) ?? null,
    mode: afterAbort?.mode ?? null,
    tabs: afterAbort?.tabs ?? null,
    instances: afterAbort?.viewInstances ?? null,
    edits: api.posts('/api/edit').length,
  });
  check(
    'E3-07 关闭已中止：文档记录保留、旧 View 已解除绑定、草稿完整',
    (afterAbort?.tabs ?? []).length === 1 &&
      (afterAbort?.tabs?.[0]?.buffer ?? '').includes('E3 关闭途中第一次输入') &&
      !Object.values(afterAbort?.viewInstances ?? {}).some((item) => item.hostViewId === oldViewId),
    { tabs: afterAbort?.tabs ?? null, instances: afterAbort?.viewInstances ?? null },
  );
  check(
    'E3-08 中止之后仍然没有队列（没有人补建 → 保存必须自己建）',
    api.posts('/api/edit').length === 0,
    api.posts('/api/edit').map((call) => json(call.postData)?.viewId ?? null),
  );

  /*
   * 关闭被编辑打断后，那个已经被 Host 关掉的格子不会回滚（R2/R3 的既有语义：
   * "已经关掉的格子不再有 Host View"），于是窗格变空、`activeTab` 为 null、
   * 保存按钮随之为禁用。用户在这里的下一步只能是**点回那个标签**（不输入任何字符）。
   * 这是既有的可用性缺口，不在 R4.1 的范围内改动 ViewInstance 模型，但必须如实记录。
   */
  const reactivated = await ev(t.tab, `${tabOf('note.md')} ? true : false`, false);
  await clickAt(t.tab, tabOf('note.md'), '激活 note.md 标签（E3）');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor after activate');
  await sleep(900);
  const afterActivate = await lifecycle();
  fact('e3AfterActivate', {
    reactivated,
    tabs: afterActivate?.tabs ?? null,
    instances: afterActivate?.viewInstances ?? null,
    edits: api.posts('/api/edit').length,
  });
  check(
    'E3-09 重新激活后草稿原样还在，且仍然没有任何编辑请求（队列依旧不存在）',
    (afterActivate?.tabs?.[0]?.buffer ?? '').includes('E3 关闭途中第一次输入') &&
      afterActivate?.tabs?.[0]?.dirty === true &&
      api.posts('/api/edit').length === 0,
    { tabs: afterActivate?.tabs ?? null, edits: api.posts('/api/edit').length },
  );

  /* 直接点保存：不要求用户再敲任何字符。 */
  await clickAt(t.tab, btn('保存'), '保存（E3）');
  await sleep(3200);
  const edits = api.posts('/api/edit').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const saveCall = api.lastResponse('/api/save');
  const savePost = json(saveCall?.postData ?? null);
  const afterSave = await lifecycle();
  const finalViewId =
    Object.values(afterSave?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))?.hostViewId ?? null;
  const buffer = afterSave?.tabs?.[0]?.buffer ?? null;
  const fileText = readFileSync(NOTE, 'utf8');
  const opens = api.posts('/api/open').length;
  fact('e3Save', {
    edits,
    save: { status: saveCall?.status ?? null, result: json(saveCall?.body)?.status ?? null, viewId: savePost?.viewId ?? null },
    opens,
    finalViewId,
    dirty: afterSave?.tabs?.[0]?.dirty ?? null,
    buffer,
    fileText,
  });

  check(
    'E3-10 保存自动创建队列并把草稿发出去（一条 /api/edit，带新 viewId，APPLIED）',
    edits.length === 1 &&
      edits[0].viewId !== null &&
      edits[0].viewId !== oldViewId &&
      edits[0].status === 200 &&
      edits[0].result === 'APPLIED',
    edits,
  );
  check(
    'E3-11 applyEdit 用的就是保存时重新绑定的那个 View',
    finalViewId !== null && edits.length === 1 && edits[0].viewId === finalViewId && opens >= 1,
    { finalViewId, edits, opens },
  );
  check(
    'E3-12 saveDocument 用的是同一个 View，且返回 COMMITTED',
    json(saveCall?.body)?.status === 'COMMITTED' && savePost?.viewId === finalViewId,
    { response: json(saveCall?.body) ?? null, saveViewId: savePost?.viewId ?? null, finalViewId },
  );
  check(
    'E3-13 磁盘内容与编辑器缓冲逐字节一致（不是 Core 的旧内容）',
    typeof buffer === 'string' &&
      buffer.includes('E3 关闭途中第一次输入') &&
      fileText.split('\r\n').join('\n') === buffer,
    { buffer, fileText },
  );
  check(
    'E3-14 标签转干净的前提是真实 COMMITTED',
    afterSave?.tabs?.[0]?.dirty === false && json(saveCall?.body)?.status === 'COMMITTED',
    { dirty: afterSave?.tabs?.[0]?.dirty ?? null },
  );
  check(
    'E3-15 没有第二次输入（整轮只有一条编辑请求）',
    api.posts('/api/edit').length === 1,
    api.posts('/api/edit').length,
  );
  check(
    'E3-16 没有 orphanViews，生命周期报告无问题',
    (afterSave?.orphanViews ?? []).length === 0 &&
      Array.isArray(afterSave?.report?.problems) &&
      afterSave.report.problems.length === 0,
    { orphans: afterSave?.orphanViews ?? null, report: afterSave?.report ?? null },
  );

  const shot = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e3-after-save.png'), Buffer.from(shot.data, 'base64'));
  report.screenshots = ['01-e3-after-save.png'];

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
