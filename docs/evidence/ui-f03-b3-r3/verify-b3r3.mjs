/**
 * UI-F03-B3-R3 真实 Windows Chrome + 真实 Host 复验（F 项）。
 *
 * R1（23 项）与 R2（11 项）的证据目录保持原样，这里只补 R3 要求的四个缺口：
 *
 * | 场景 | 做法 | 断言依据 |
 * |---|---|---|
 * | F1 恢复接管 | 按住恢复的**第二次** open，用户打开另一个文件后放行 | 那次响应自己的 viewId 未被任何实例持有；已释放，或在待清理表里 |
 * | F2 关闭途中编辑 | 按住 `/api/close`（Request 阶段），期间真实键入 | 草稿仍在、关闭结论真实、随后保存成功 |
 * | F3 关闭失败后继续 | `Fetch.failRequest` 制造一次确定性失败 | 文档仍在 → 可编辑 → 真实保存 → 重试关闭成功 |
 * | F4 项目门禁 | 有活动 View 时改名被挡，关闭全部后改名通过 | Host 自己算出的 `blockedBy: ACTIVE_VIEWS` |
 *
 * **注入点**：CDP `Fetch` 域，只拦 `/api/open` 与 `/api/close`。挂起 = 慢网络，
 * `failRequest` = 请求失败；两者都只改浏览器侧时序，不动产品代码。
 *
 * **状态观测**：开发构建里 Shell 暴露只读的 `window.__wsLifecycle()`（见
 * `DocumentActionsContext` 的 effect，`import.meta.env.DEV` 为假时不会出现在产物里）。
 * 它只返回快照——窗格标题证明不了"那个 View 有没有主人"，实例表可以。
 *
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b3r3`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
/*
 * 每次运行用**独立目录**：Chrome profile 里有几万个文件，清空整个目录会触发
 * 批量删除保护；独立目录也顺便避免上一轮残留的快照影响恢复。
 */
const RUN = process.env.R3_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b3r3-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5481;
const APP_PORT = 5482;
const CDP_PORT = 9381;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = { run: 'ui-f03-b3-r3', at: new Date().toISOString(), checks: {}, detail: {}, facts: {}, skipped: [] };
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
  writeFileSync(join(ROOT_A, 'note.md'), '# note\n\nB3-R3 复验用文件。\n', 'utf8');
  writeFileSync(join(ROOT_A, 'other.md'), '# other\n', 'utf8');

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
 * 确保有一个可编辑的源码视图。
 *
 * 恢复/激活会把窗格切回预览，而空窗格里根本没有模式按钮——所以要点的是
 * "**有标题的那个窗格**"里的「源码」。找不到就返回 false，让调用方明确失败，
 * 不要靠运气继续往下跑。
 */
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
  return (
    clicked === true &&
    (await ev(t.tab, `document.querySelectorAll('.editor__area').length`, false)) > 0
  );
}

/** 点某个标签的关闭按钮（按标题定位）。 */
const closeTabOf = (name) => `(() => {
  const tab = [...document.querySelectorAll('.tab')].find(t => t.innerText.includes(${JSON.stringify(name)}));
  const btn = tab?.querySelector('.tab__close');
  return btn ?? null;
})()`;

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
  const byRequest = new Map();
  tab.on('Network.requestWillBeSent', (params) => {
    if (!params.request.url.includes('/api/')) return;
    const entry = {
      url: params.request.url,
      path: new URL(params.request.url).pathname,
      method: params.request.method,
      postData: params.request.postData ?? null,
      status: null,
      body: null,
      requestId: params.requestId,
    };
    calls.push(entry);
    byRequest.set(params.requestId, entry);
  });
  tab.on('Network.responseReceived', async (params) => {
    const entry = byRequest.get(params.requestId);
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
      byRequest.clear();
    },
    lastResponse: (path) => {
      const list = calls.filter((item) => item.path === path && item.status !== null);
      return list.length > 0 ? list[list.length - 1] : null;
    },
    /** 精确取**某一次**请求（F1 必须拿到被挂住那一次的 viewId，不能靠顺序猜）。 */
    byRequest: (requestId) => calls.find((item) => item.requestId === requestId) ?? null,
  };
}

/**
 * `/api/open` 与 `/api/close` 的拦截器。
 *
 * - `holdOpenAt(n)`：只挂住第 n 次 open，其余照常放行（恢复流程会连续开多次）；
 * - `holdNextClose()`：挂住下一次 close；
 * - `failNextClose()`：让下一次 close 直接在浏览器侧失败（网络故障）。
 */
async function installGate(tab) {
  const held = new Map();
  /** 每一次被拦下的请求（用于事后核对"我们挂住的到底是哪一个"）。 */
  const pausedLog = [];
  /**
   * 这个拦截器是否已经退役。
   *
   * `tab.on` 注册的监听器**摘不掉**（同一个 tab 上后面还会装新的拦截器）：上一个
   * 拦截器的处理器如果没有这个开关，会继续对新拦截器挂住的请求执行
   * `continueRequest`——"我明明挂住了，请求却照样返回 200"就是这么来的。
   */
  let disabled = false;
  let openSeen = 0;
  let holdOpenIndex = 0;
  let holdCloseFor = null;
  let failCloseFor = null;

  tab.on('Fetch.requestPaused', async (params) => {
    if (disabled) return;
    const isOpen = params.request.url.includes('/api/open');
    const isClose = params.request.url.includes('/api/close');
    if (isOpen) {
      openSeen += 1;
      if (holdOpenIndex !== 0 && openSeen === holdOpenIndex) {
        holdOpenIndex = 0;
        held.set(params.requestId, {
          requestId: params.requestId,
          /* Fetch 与 Network 的 requestId **不是**同一套：必须用 networkId 关联响应体。 */
          networkId: params.networkId ?? null,
          url: params.request.url,
        });
        return;
      }
    }
    /*
     * 只对**目标 viewId** 的 close 下手：同一时间还有"临时刷新视图"的释放请求
     * （`refreshCleanTab` 的收尾），无条件挂住下一次会把它们误当成本次关闭。
     */
    const rawPost = params.request?.postData ?? null;
    const closeViewId = isClose ? (json(rawPost)?.viewId ?? null) : null;
    if (isClose) {
      pausedLog.push({ url: params.request.url, hasPostData: rawPost !== null, viewId: closeViewId });
    }
    /*
     * 精确匹配 viewId；若这个 Chrome 在 `Fetch.requestPaused` 里没有带 postData，
     * 退化为"挂住武装后的第一次 close"——并把 `fuzzy` 记进日志，证据里如实呈现。
     */
    const matched =
      isClose && holdCloseFor !== null && (closeViewId === holdCloseFor || closeViewId === null);
    if (matched) {
      holdCloseFor = null;
      held.set(params.requestId, {
        requestId: params.requestId,
        networkId: params.networkId ?? null,
        url: params.request.url,
        viewId: closeViewId,
        fuzzy: closeViewId === null,
      });
      return;
    }
    if (isClose && failCloseFor !== null && closeViewId === failCloseFor) {
      failCloseFor = null;
      await tab.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' });
      return;
    }
    try {
      await tab.send('Fetch.continueRequest', { requestId: params.requestId });
    } catch {
      /* 已经被页面取消 */
    }
  });
  await tab.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*/api/open*', requestStage: 'Request' },
      { urlPattern: '*/api/close*', requestStage: 'Request' },
    ],
  });

  return {
    pausedLog,
    resetCounter() {
      openSeen = 0;
    },
    openSeen() {
      return openSeen;
    },
    holdOpenAt(n) {
      holdOpenIndex = n;
    },
    holdCloseForView(viewId) {
      holdCloseFor = viewId;
    },
    failCloseForView(viewId) {
      failCloseFor = viewId;
    },
    async waitHeld(timeoutMs = 20000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (held.size > 0) return [...held.values()][0];
        await sleep(60);
      }
      throw new Error('timeout waiting for held request');
    },
    async continueHeld(id) {
      try {
        await tab.send('Fetch.continueRequest', { requestId: id });
        held.delete(id);
        return true;
      } catch {
        /* 页面已经取消（reload / 切模式会 abort） */
        held.delete(id);
        return false;
      }
    },
    async releaseAll() {
      disabled = true;
      for (const id of [...held.keys()]) {
        try {
          await tab.send('Fetch.continueRequest', { requestId: id });
        } catch {
          /* 已经结束 */
        }
        held.delete(id);
      }
      await tab.send('Fetch.disable');
    },
  };
}

/* ------------------------------ Host 直连 ------------------------------ */

let hostToken = null;
async function hostGet(path) {
  if (hostToken === null) {
    const token = await (await fetch(`${HOST}/api/session-token`)).json();
    hostToken = token.token;
  }
  const response = await fetch(`${HOST}${path}`, { headers: { 'x-ws-token': hostToken } });
  return { status: response.status, body: json(await response.text()) };
}

/** 取某个文件的身份锚（结构变更必须带它，Host 不接受"只给路径"）。 */
async function sourceAnchorOf(name, dir = '') {
  const tree = await hostGet(`/api/tree?projectId=${encodeURIComponent(PROJECT_A)}&dir=${encodeURIComponent(dir)}`);
  const anchor = tree.body?.anchors?.[name] ?? null;
  if (typeof anchor !== 'string') {
    throw new Error(`取不到 ${name} 的身份锚：${JSON.stringify(tree.body).slice(0, 300)}`);
  }
  return anchor;
}

async function hostPost(path, body) {
  if (hostToken === null) {
    const token = await (await fetch(`${HOST}/api/session-token`)).json();
    hostToken = token.token;
  }
  const response = await fetch(`${HOST}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ws-token': hostToken, origin: HOST },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: json(text) };
}

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;
const tabRef = { tab: null, api: null };

try {
  section('环境');
  await resetFixture();
  check('E-01 fixture 就绪', true);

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
  tabRef.tab = t.tab;
  await t.tab.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await t.tab.send('Network.enable');
  const api = watchApi(t.tab);
  tabRef.api = api;

  const lifecycle = async () => ev(t.tab, `window.__wsLifecycle ? window.__wsLifecycle() : null`, false);
  const bootLive = async () => {
    await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
    await sleep(700);
  };

  await t.tab.send('Page.navigate', { url: APP });
  await sleep(2400);
  await ev(t.tab, `${btn('真实文件')}?.click()`);
  await bootLive();
  check(
    'E-02 开发构建暴露只读诊断入口（生产构建里被常量折叠）',
    (await ev(t.tab, `typeof window.__wsLifecycle === 'function'`, false)) === true,
  );

  /* ================= F4a 有活动 View 时项目门禁是关着的 ================= */
  section('F4a 有活动 View：Host 拒绝结构变更');
  await clickAt(t.tab, nameRect('note.md'), 'note.md');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length >= 1`, 15000, 'editor');
  await sleep(900);

  const stateWithView = await lifecycle();
  fact('f4aState', { instances: stateWithView?.viewInstances ?? null });

  const noteAnchor = await sourceAnchorOf('note.md');
  fact('f4aAnchor', noteAnchor);
  const blockedRename = await hostPost('/api/files/rename', {
    projectId: PROJECT_A,
    sourcePath: 'note.md',
    name: 'note-blocked.md',
    sourceAnchor: noteAnchor,
  });
  fact('f4aRename', { status: blockedRename.status, blockedBy: blockedRename.body?.blockedBy ?? null });
  check(
    'F4-01 有活动 View 时改名被 Host 挡下（blockedBy 含 ACTIVE_VIEWS）',
    blockedRename.status === 409 && (blockedRename.body?.blockedBy ?? []).includes('ACTIVE_VIEWS'),
    blockedRename,
  );

  /* ================= F1 恢复接管：迟到的 View 必须有确定去处 ================= */
  section('F1 双窗格恢复期间用户接管');
  await clickAt(t.tab, btn('左右分屏'), '左右分屏');
  await waitFor(t.tab, `document.querySelectorAll('.pane').length === 2`, 15000, 'two panes');
  /* 方案：把第二格切到源码，确保两格都是同一份文档。 */
  await clickAt(
    t.tab,
    `[...document.querySelectorAll('.pane')[1].querySelectorAll('.pane__modes button')].find(b=>b.innerText.trim()==='源码')`,
    '右格源码',
  );
  await sleep(2400); // 等自动保存写入快照

  const gate1 = await installGate(t.tab);
  api.reset();
  gate1.resetCounter();
  /*
   * 恢复会连续开两次（两个格子）。**在 reload 之前**就挂住第二次：它就是
   * "迟到的第二视图"。第一次照常放行，否则连文档记录都建不出来。
   */
  gate1.holdOpenAt(2);
  await t.tab.send('Page.reload');
  await sleep(2600);
  await bootLive();
  const heldOpen = await gate1.waitHeld();
  fact('f1HeldOpen', { url: heldOpen.url, opens: gate1.openSeen() });

  /* 用户接管：打开另一个文件（恢复 token 立刻失效）。 */
  await clickAt(t.tab, nameRect('other.md'), 'other.md（接管）');
  await sleep(500);
  const restored = await gate1.continueHeld(heldOpen.requestId);
  await sleep(1800);

  const f1State = await lifecycle();
  /* 精确到**被挂住的那一次**请求：顺序猜不出"哪个响应对应哪个 open"。 */
  const heldKey = heldOpen.networkId ?? heldOpen.requestId;
  let heldCall = api.byRequest(heldKey);
  for (let i = 0; i < 40 && (heldCall === null || heldCall.body === null); i += 1) {
    await sleep(150);
    heldCall = api.byRequest(heldKey);
  }
  const heldBody = json(heldCall?.body ?? null);
  const lateViewId = heldBody?.document?.viewId ?? null;
  const lateSessionId = heldBody?.document?.sessionId ?? null;
  const closes = api.posts('/api/close').map((call) => ({
    viewId: json(call.postData)?.viewId ?? null,
    status: call.status,
    result: json(call.body)?.status ?? null,
  }));
  const orphans = (f1State?.orphanViews ?? []).map((item) => item.hostViewId);
  const owned =
    lateViewId === null
      ? []
      : Object.values(f1State?.viewInstances ?? {}).filter((instance) => instance.hostViewId === lateViewId);

  fact('f1Facts', {
    heldOpenStatus: heldCall?.status ?? null,
    heldOpenResult: heldBody?.status ?? null,
    continued: restored,
    lateViewId,
    lateSessionId,
    closes,
    orphans,
    ownedInstances: owned,
    panes: await ev(t.tab, `document.querySelectorAll('.pane').length`, false),
    title: await ev(t.tab, `document.querySelector('.pane__title')?.innerText ?? ''`, false),
  });

  /*
   * 三个合法去处，必须命中**恰好一个**（用实例表与待清理表判定，不看窗格标题）：
   * 1) 已释放：该 viewId 有过一次成功的 close；
   * 2) 合法归属：某个实例持有它；
   * 3) 释放失败：它在 orphanViews 里。
   */
  const f1Released = closes.some((item) => item.viewId === lateViewId && item.result === 'APPLIED');
  const f1Owned = owned.length === 1;
  const f1Orphan = orphans.includes(lateViewId);
  check(
    'F1-01 迟到的 View 有且只有一种确定去处（释放 / 合法归属 / 待清理）',
    lateViewId !== null && [f1Released, f1Owned, f1Orphan].filter(Boolean).length === 1,
    { lateViewId, f1Released, f1Owned, f1Orphan },
  );
  const paneTitles = await ev(
    t.tab,
    `[...document.querySelectorAll('.pane__title')].map(el=>el.innerText)`,
    false,
  );
  fact('f1PaneTitles', paneTitles);
  check(
    'F1-02 用户接管后至少一个窗格显示用户选的那份文档，且迟到结果没顶掉它',
    Array.isArray(paneTitles) &&
      paneTitles.some((text) => text.includes('other.md')) &&
      paneTitles.some((text) => text.includes('note.md')),
    paneTitles,
  );
  /* 若"释放"是那个去处，用 Host 再关一次来交叉验证：已经不在 → 403。 */
  if (f1Released) {
    const again = await hostPost('/api/close', { sessionId: lateSessionId, viewId: lateViewId });
    fact('f1CloseAgain', { status: again.status, body: again.body });
    check(
      'F1-03 已释放的迟到 View 再关一次得到 403（Host 里确实没有了）',
      again.status === 403,
      again,
    );
  } else {
    report.skipped.push('F1-03');
  }
  const f1Report = f1State?.report ?? null;
  check(
    'F1-04 生命周期不变量自洽（无重复 View / 无悬空待清理）',
    Array.isArray(f1Report?.problems) && f1Report.problems.length === 0,
    f1Report,
  );
  await gate1.releaseAll();

  /* 收尾：只留一份文档，且是干净的 */
  for (const name of ['other.md']) {
    const has = await ev(t.tab, `!!${closeTabOf(name)}`, false);
    if (has) {
      await clickAt(t.tab, closeTabOf(name), `关闭 ${name}`);
      await sleep(1200);
    }
  }

  /* ================= F2 关闭途中编辑 ================= */
  section('F2 关闭响应延迟期间继续输入');
  /* 确保 note.md 是干净的单视图 */
  const opened = await ev(t.tab, `!!document.querySelector('.editor__area')`, false);
  if (!opened) {
    await clickAt(t.tab, nameRect('note.md'), 'note.md（F2）');
    await sleep(1200);
  }
  check('F2-00 前置：确实有一个可编辑的源码视图', await ensureEditor(t));
  const beforeF2 = await lifecycle();
  if (beforeF2?.tabs?.[0]?.dirty) {
    await clickAt(t.tab, btn('保存'), '保存（F2 前置）');
    await sleep(1500);
  }

  const beforeF2Detail = await lifecycle();
  fact('f2Before', {
    tabs: beforeF2Detail?.tabs?.map((item) => ({ docId: item.docId, dirty: item.dirty })),
    instances: beforeF2Detail?.viewInstances ?? null,
  });
  const noteViewId =
    Object.values(beforeF2Detail?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))
      ?.hostViewId ?? null;
  fact('f2TargetViewId', noteViewId);

  const gate2 = await installGate(t.tab);
  api.reset();
  gate2.holdCloseForView(noteViewId);
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（F2）');
  const heldClose = await gate2.waitHeld();
  fact('f2HeldClose', heldClose);
  fact('f2PausedLog', gate2.pausedLog);

  /*
   * 点标签的关闭按钮会顺带激活该标签，窗格可能因此切回预览：
   * 输入之前必须重新确认有可编辑的 textarea（请求仍挂住，不受影响）。
   */
  fact(
    'f2AfterClickState',
    await lifecycle(),
  );
  fact(
    'f2CloseCalls',
    api.posts('/api/close').map((call) => ({ post: json(call.postData), status: call.status, body: json(call.body) })),
  );
  fact(
    'f2DomAfterCloseClick',
    await ev(
      t.tab,
      `({
        panes: [...document.querySelectorAll('.pane')].map(p => ({
          title: p.querySelector('.pane__title')?.innerText ?? null,
          modes: [...p.querySelectorAll('.pane__modes button')].map(b=>b.innerText.trim()),
          empty: !!p.querySelector('.pane__empty'),
          editor: !!p.querySelector('.editor__area'),
          preview: !!p.querySelector('.preview'),
        })),
        tabs: [...document.querySelectorAll('.tab')].map(el=>el.innerText),
        text: document.body.innerText.slice(0, 240),
      })`,
      false,
    ),
  );
  check('F2-00b 按住 close 之后编辑器仍可用', await ensureEditor(t));

  /* 关闭请求被挂住：真实键入。 */
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器');
  await t.tab.send('Input.insertText', { text: '\n关闭途中敲进去的一行\n' });
  await sleep(900);
  const duringClose = await lifecycle();
  fact('f2During', { buffer: duringClose?.tabs?.[0]?.buffer ?? null, dirty: duringClose?.tabs?.[0]?.dirty ?? null });
  check(
    'F2-01 关闭在途时输入被接受（缓冲里能看到）',
    typeof duringClose?.tabs?.[0]?.buffer === 'string' &&
      duringClose.tabs[0].buffer.includes('关闭途中敲进去的一行'),
    duringClose?.tabs?.[0]?.buffer ?? null,
  );

  await gate2.continueHeld(heldClose.requestId);
  await sleep(2000);
  const closeResponse = api.lastResponse('/api/close');
  const afterClose = await lifecycle();
  fact('f2Close', {
    status: closeResponse?.status ?? null,
    result: json(closeResponse?.body)?.status ?? null,
    errorCode: json(closeResponse?.body)?.errorCode ?? null,
  });
  fact('f2After', { tabs: afterClose?.tabs ?? null, instances: afterClose?.viewInstances ?? null });
  check(
    'F2-02 已接受的编辑未丢失（文档记录还在，且缓冲完整）',
    (afterClose?.tabs ?? []).some(
      (item) => item.docId.includes('note.md') && item.buffer.includes('关闭途中敲进去的一行'),
    ),
    afterClose?.tabs ?? null,
  );
  check(
    'F2-03 关闭结论是真实的（Host 拒绝，或界面因新输入中止）',
    (json(closeResponse?.body)?.status ?? null) === 'REJECTED' ||
      (afterClose?.tabs ?? []).length > 0,
    { response: json(closeResponse?.body) ?? null },
  );

  /* 草稿最终能保存：真实写盘。 */
  await clickAt(t.tab, btn('保存'), '保存（F2）');
  await sleep(2200);
  const saveCall = api.lastResponse('/api/save');
  const afterSave = await lifecycle();
  fact('f2Save', {
    status: saveCall?.status ?? null,
    result: json(saveCall?.body)?.status ?? null,
    dirty: afterSave?.tabs?.[0]?.dirty ?? null,
  });
  check(
    'F2-04 草稿最终保存成功（Host COMMITTED 且标签转为干净）',
    ['COMMITTED', 'APPLIED'].includes(json(saveCall?.body)?.status ?? '') &&
      afterSave?.tabs?.[0]?.dirty === false,
    { response: json(saveCall?.body) ?? null, dirty: afterSave?.tabs?.[0]?.dirty ?? null },
  );
  await gate2.releaseAll();

  /* ================= F3 关闭失败后继续操作 ================= */
  section('F3 关闭失败后：文档仍在、可编辑、可保存、可重关');
  const beforeF3 = await lifecycle();
  const f3ViewId =
    Object.values(beforeF3?.viewInstances ?? {}).find((item) => item.docId.includes('note.md'))
      ?.hostViewId ?? null;
  const gate3 = await installGate(t.tab);
  api.reset();
  gate3.failCloseForView(f3ViewId);
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（F3 故障注入）');
  await sleep(1600);
  const afterFail = await lifecycle();
  fact('f3AfterFail', { tabs: afterFail?.tabs?.map((item) => item.docId) ?? null, closeCalls: api.posts('/api/close').length });
  check(
    'F3-01 关闭请求失败后文档仍在（标签没消失）',
    (afterFail?.tabs ?? []).some((item) => item.docId.includes('note.md')),
    afterFail?.tabs ?? null,
  );

  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[0]`, '编辑器');
  await t.tab.send('Input.insertText', { text: '\n关闭失败后继续写\n' });
  await sleep(800);
  await clickAt(t.tab, btn('保存'), '保存（F3）');
  await sleep(2200);
  const saveAfterFail = api.lastResponse('/api/save');
  fact('f3Save', { status: saveAfterFail?.status ?? null, result: json(saveAfterFail?.body)?.status ?? null });
  check(
    'F3-02 失败后真实保存成功',
    json(saveAfterFail?.body)?.status === 'COMMITTED',
    json(saveAfterFail?.body) ?? null,
  );

  api.reset();
  await clickAt(t.tab, closeTabOf('note.md'), '关闭 note.md（F3 重试）');
  await sleep(2200);
  const retryClose = api.posts('/api/close').map((call) => ({ status: call.status, body: json(call.body) }));
  const afterRetry = await lifecycle();
  fact('f3Retry', { calls: retryClose, tabs: afterRetry?.tabs ?? null });
  check(
    'F3-03 故障解除后重试关闭成功（Host APPLIED 且标签与实例都清空）',
    retryClose.some((item) => item.body?.status === 'APPLIED') && (afterRetry?.tabs ?? []).length === 0,
    { calls: retryClose, tabs: afterRetry?.tabs ?? null },
  );
  await gate3.releaseAll();

  /* ================= F4b 全部 View 关掉后门禁解除 ================= */
  section('F4b 全部 View 关闭后：项目结构变更门禁解除');
  const stateAfterClose = await lifecycle();
  fact('f4bState', { instances: stateAfterClose?.viewInstances ?? null, orphans: stateAfterClose?.orphanViews ?? null });
  const allowedAnchor = await sourceAnchorOf('note.md');
  const allowedRename = await hostPost('/api/files/rename', {
    projectId: PROJECT_A,
    sourcePath: 'note.md',
    name: 'note-renamed.md',
    sourceAnchor: allowedAnchor,
  });
  fact('f4bRename', { status: allowedRename.status, body: allowedRename.body ?? null });
  check(
    'F4-02 全部 View 关闭后改名通过（Host 不再报 ACTIVE_VIEWS）',
    allowedRename.status === 200 && !(allowedRename.body?.blockedBy ?? []).includes('ACTIVE_VIEWS'),
    allowedRename,
  );
  if (allowedRename.status === 200) {
    const backAnchor = await sourceAnchorOf('note-renamed.md');
    const back = await hostPost('/api/files/rename', {
      projectId: PROJECT_A,
      sourcePath: 'note-renamed.md',
      name: 'note.md',
      sourceAnchor: backAnchor,
    });
    check('F4-03 改回原名成功（夹具可重复使用）', back.status === 200, back);
  }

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
