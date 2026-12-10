/**
 * UI-F03-B3-R1 真实浏览器 + 真实 Host 复验。
 *
 * 目的不是再跑一遍套件 117（那是纯状态层的证据），而是证明**用户真的能走到**
 * 本次修复的四条路径上，且 Host 侧看到的东西与界面一致：
 *
 * | 场景 | 用户动作 | 要看的事实 |
 * |---|---|---|
 * | G1 | 打开文档 → 分屏 → 聚焦右格 → 再点同一文件 | 两次 `/api/open` 响应：**同一个 sessionId、两个不同 viewId** |
 * | G2 | 在右格输入 | 同一份记录变脏（两格共用缓冲），保存成功 |
 * | G3 | 切单视图 | 右格消失，但**没有**任何 `/api/close`——关窗格不等于关文档 |
 * | G4 | 单视图下弄脏再关标签（此时 Host 只有一个 View） | Host 拒绝关闭，文档与草稿都还在 |
 * | G5 | 保存回干净 → 分屏出第二个 View → 关标签 | 两个 View 都被释放，文档消失 |
 *
 * 只碰 `D:/Workspace/projects/weavespace-test/f03b3r1`。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const BASE = 'D:/Workspace/projects/weavespace-test/f03b3r1';
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const NOTE = join(ROOT_A, 'note.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5451;
const APP_PORT = 5452;
const CDP_PORT = 9377;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

/* ------------------------------ 报告 ------------------------------ */

const report = { run: 'ui-f03-b3-r1', at: new Date().toISOString(), checks: {}, detail: {}, facts: {} };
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
  /*
   * 只清理自己产出的**单个文件**，不做目录级递归删除：
   * 沙箱的删除守卫会把"一次删掉几百项"当成批量删除拦下来，而那一大堆项
   * 几乎全是上一次运行的 Chrome profile，与 fixture 无关。
   * 每次运行用新的 profile 目录，从根上避免需要删除它们。
   */
  mkdirSync(ROOT_A, { recursive: true });
  mkdirSync(join(BASE, 'store'), { recursive: true });
  writeFileSync(NOTE, '# note\n\nB3-R1 复验用文件。\n', 'utf8');

  const { serializeConfig } = await import(`file:///${REPO}/apps/server/src/store/config.ts`);
  const { rootTokenOf } = await import(`file:///${REPO}/packages/storage/path-safety.ts`);

  mkdirSync(join(BASE, 'store'), { recursive: true });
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
        grantedAt: '2026-11-29T00:00:00.000Z',
        grantSource: 'os-dialog',
      },
    ],
    hidden: [],
    trash: [],
    metadata: [],
  };
  writeFileSync(STORE, serializeConfig(config));
  rmSync(join(BASE, 'store/workspace.lock'), { force: true });
  return config;
}

/* ------------------------------ 进程 ------------------------------ */

const children = new Set();

function spawnLogged(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', (d) => chunks.push(d.toString()));
  child.stderr.on('data', (d) => chunks.push(d.toString()));
  child.collected = () => chunks.join('');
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

const rectCenter = (elExpr) => `(() => {
  const el = ${elExpr};
  if (!el) return null;
  // 允许直接传一个已经算好的坐标（例如 nameRect 的返回值）
  if (typeof el.getBoundingClientRect !== 'function') {
    return typeof el.x === 'number' && typeof el.y === 'number' ? { x: el.x, y: el.y } : null;
  }
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;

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

async function realClick(tab, x, y, clickCount = 1) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
}

async function clickAt(tab, expr, label) {
  const pos = await ev(tab, rectCenter(expr), false);
  if (!pos) throw new Error(`找不到可点击目标：${label}`);
  await realClick(tab, pos.x, pos.y);
  await sleep(260);
  return pos;
}

/* ------------------------------ 网络观察 ------------------------------ */

function watchApi(tab) {
  const calls = [];
  const byRequest = new Map();
  tab.on('Network.requestWillBeSent', (params) => {
    if (!params.request.url.includes('/api/')) return;
    const entry = {
      url: params.request.url,
      method: params.request.method,
      postData: params.request.postData ?? null,
      status: null,
      body: null,
      requestId: params.requestId,
      initiator: (params.initiator?.stack?.callFrames ?? []).slice(0, 6).map((frame) => ({
        fn: frame.functionName,
        url: frame.url.split('/').slice(-2).join('/'),
        line: frame.lineNumber,
      })),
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
    path: (name) => calls.filter((item) => new URL(item.url).pathname === name),
    posts: (name) => calls.filter((item) => new URL(item.url).pathname === name && item.method === 'POST'),
    count: () => calls.length,
  };
}

const json = (text) => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;

try {
  section('环境');
  const config = await resetFixture();
  check('E-01 fixture 就绪（单个真实项目 / note.md）', config.projects.length === 1);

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
  await t.tab.send('Emulation.setDeviceMetricsOverride', {
    width: 1400,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await t.tab.send('Network.enable');
  const api = watchApi(t.tab);
  await t.tab.send('Page.navigate', { url: APP });
  await sleep(2200);
  await ev(t.tab, `${btn('真实文件')}?.click()`);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
  await sleep(800);

  /* ================= G1：第二个 View 必须真的存在 ================= */
  section('G1 分屏后右格打开同一文档');

  const treeRows = await ev(t.tab, `document.querySelectorAll('button.tree__row--file').length`, false);
  check('G1-01 文件树已加载', treeRows > 0, { treeRows });

  await clickAt(t.tab, nameRect('note.md'), 'note.md');
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length === 1`, 15000, 'left editor');
  const openAfterFirst = api.posts('/api/open').length;
  check('G1-02 第一次打开只发一次 /api/open', openAfterFirst === 1, { openAfterFirst });

  await clickAt(t.tab, btn('左右分屏'), '左右分屏');
  await waitFor(t.tab, `document.querySelectorAll('.pane').length === 2`, 15000, 'two panes');
  const opensBeforeSecond = api.posts('/api/open').length;
  const closesBeforeSecond = api.posts('/api/close').length;
  check('G1-03 分屏本身不新开 Host View（右格先是 pending）', opensBeforeSecond === openAfterFirst, {
    opensBeforeSecond,
  });

  // 聚焦右格，再点同一个文件：这才是"在另一格打开同一份文档"的真实入口
  await clickAt(t.tab, `document.querySelector('button.pane__title[aria-label="聚焦右窗格"]')`, '聚焦右窗格');
  await sleep(300);
  await clickAt(t.tab, nameRect('note.md'), 'note.md(右格)');
  await waitFor(t.tab, `document.querySelectorAll('.pane').length === 2`, 20000, 'two panes');
  await sleep(1200);

  const openCalls = api.posts('/api/open');
  fact(
    'openRaw',
    openCalls.map((call) => ({ status: call.status, body: (call.body ?? '').slice(0, 240) })),
  );
  const openBodies = openCalls.map((call) => json(call.body)).filter(Boolean);
  const opened = openBodies.filter((body) => body.status === 'APPLIED' && body.document?.viewId);
  fact('openResponses', opened.map((body) => ({ sessionId: body.document?.sessionId, viewId: body.document?.viewId })));
  check('G1-04 两次 open 都成功', opened.length >= 2, { count: opened.length });
  const sessions = new Set(opened.map((body) => body.document?.sessionId));
  const views = new Set(opened.map((body) => body.document?.viewId));
  check('G1-05 两个 View 共享同一个 Session（没有并发建出第二个会话）', sessions.size === 1, {
    sessions: [...sessions],
  });
  check('G1-06 两个 View 的 viewId 不同（各自一次真实 open）', views.size >= 2, { views: [...views] });
  /*
   * 前两次 open 是用户两次点击各自的绑定结果；之后多出来的 open 是
   * `refreshCleanTab` 的临时视图——它本来就该在读完盘后被释放，不算实例的 View。
   */
  const managedViews = new Set(opened.slice(0, 2).map((body) => body.document?.viewId).filter(Boolean));
  const closesSoFar = api.posts('/api/close').map((call) => ({
    status: call.status,
    viewId: json(call.postData)?.viewId ?? null,
    body: (call.body ?? '').slice(0, 120),
    initiator: call.initiator,
  }));
  fact('closesSoFar', closesSoFar);
  check(
    'G1-07 分屏期间没有关掉任何实例自己的 View（只允许释放临时刷新视图）',
    closesSoFar.every((item) => !managedViews.has(item.viewId)),
    { managed: [...managedViews], closesSoFar },
  );
  const bothPanes = await ev(
    t.tab,
    `[...document.querySelectorAll('.pane')].map(p=>({
      label: p.getAttribute('aria-label'),
      title: p.querySelector('.pane__title')?.innerText ?? null,
      body: p.querySelector('.pane__empty') ? 'empty' : 'document',
      editor: !!p.querySelector('.editor__area'),
    }))`,
    false,
  );
  fact('panes', bothPanes);
  check(
    'G1-08 两格都显示同一份文档（右格默认预览，不是空窗格）',
    bothPanes.length === 2 && bothPanes.every((p) => p.body === 'document' && p.title?.includes('note.md')),
    bothPanes,
  );

  /* ================= G2：同一份缓冲 ================= */
  section('G2 右格输入 → 同一份记录变脏 → 保存');

  // 右格默认是预览：切到源码才能输入
  await clickAt(
    t.tab,
    `[...document.querySelectorAll('.pane')[1].querySelectorAll('.pane__modes button')].find(b=>b.innerText.trim()==='源码')`,
    '右格源码',
  );
  await waitFor(t.tab, `document.querySelectorAll('.editor__area').length === 2`, 15000, 'two editors');
  await clickAt(t.tab, `document.querySelectorAll('.editor__area')[1]`, '右格编辑器');
  await t.tab.send('Input.insertText', { text: '\n### 右格输入\n' });
  await sleep(600);

  const dirtyTexts = await ev(
    t.tab,
    `[...document.querySelectorAll('.editor__footer')].map(el=>el.innerText)`,
    false,
  );
  fact('footers', dirtyTexts);
  check('G2-01 输入后同一记录变脏（两格显示同一条文档状态）', dirtyTexts.length === 2 && dirtyTexts.every((text) => text.includes('有未保存修改')), dirtyTexts);

  const buffersEqual = await ev(
    t.tab,
    `(() => { const a=[...document.querySelectorAll('.editor__area')]; return a.length===2 && a[0].value===a[1].value; })()`,
    false,
  );
  check('G2-02 两格共享同一份正文（没有复制缓冲）', buffersEqual === true, { buffersEqual });

  const savesBefore = api.posts('/api/save').length;
  await clickAt(t.tab, btn('保存'), '保存');
  await sleep(1600);
  const saveBodies = api.posts('/api/save').slice(savesBefore).map((call) => json(call.body)).filter(Boolean);
  fact('saveResponses', saveBodies.map((body) => ({ status: body.status, errorCode: body.errorCode })));
  check('G2-03 保存成功（拿的是当前焦点的真实 View）', saveBodies.some((body) => body.status === 'APPLIED' || body.status === 'COMMITTED'), saveBodies);
  const diskAfterSave = await ev(t.tab, `document.querySelectorAll('.editor__footer')[0].innerText`, false);
  check('G2-04 保存后回到干净状态', diskAfterSave.includes('已与磁盘一致'), diskAfterSave);

  /* ================= G3：关窗格 ≠ 关文档 ================= */
  section('G3 切单视图：右格消失，Host View 不动');

  const closesBeforeMerge = api.posts('/api/close').length;
  await clickAt(t.tab, btn('单视图'), '单视图');
  await waitFor(t.tab, `document.querySelectorAll('.pane').length === 1`, 15000, 'single pane');
  await sleep(700);
  check('G3-01 右格从布局里消失', (await ev(t.tab, `document.querySelectorAll('.pane').length`, false)) === 1);
  check('G3-02 没有发出任何 /api/close（休眠组不释放 View）', api.posts('/api/close').length === closesBeforeMerge, {
    closes: api.posts('/api/close').length - closesBeforeMerge,
  });
  check(
    'G3-03 文档仍然打开且可编辑',
    (await ev(t.tab, `!!document.querySelector('.editor__area')`, false)) === true,
  );

  /* ================= G4：最后一个脏 View 受保护 ================= */
  section('G4 单视图下弄脏再关标签：Host 拒绝');

  await clickAt(t.tab, `document.querySelector('.editor__area')`, '编辑器');
  await t.tab.send('Input.insertText', { text: '\n### 未保存\n' });
  await sleep(500);

  const closesBeforeReject = api.posts('/api/close').length;
  await clickAt(t.tab, `document.querySelector('.tab__close')`, '关闭标签');
  await sleep(1800);
  const closeCalls = api.posts('/api/close').slice(closesBeforeReject);
  fact('closeRejectRaw', closeCalls.map((call) => ({ status: call.status, req: call.postData })));
  const closeBodies = closeCalls.map((call) => json(call.body)).filter(Boolean);
  fact('closeRejectResponses', closeBodies.map((body) => ({ status: body.status, errorCode: body.errorCode })));
  /*
   * 两条正当的拒绝路径，都要接受，且必须说清楚是哪一条：
   * - 产品的既有契约：live 标签有未保存修改时**根本不允许关闭**（没有 discard 语义），
   *   于是请求没发出去就被界面挡住；
   * - 若请求真的到了 Host，则必须是 REJECTED（最后一个脏视图拒绝关闭）。
   * 这里不允许出现第三种情况：请求发了、Host 也说 APPLIED——那才是丢草稿。
   */
  const refusedLocally = closeCalls.length === 0;
  check(
    refusedLocally
      ? 'G4-01 关闭被拒绝（live 脏标签：界面先行拒绝，不发请求）'
      : 'G4-01 关闭被拒绝（Host 拒绝最后一个脏视图）',
    refusedLocally || closeBodies.every((body) => body.status !== 'APPLIED'),
    { closeCalls: closeCalls.length, closeBodies },
  );
  const notice = await ev(t.tab, `document.querySelector('.notice, [role="status"]')?.innerText ?? document.body.innerText.slice(0,400)`, false);
  fact('closeNotice', notice.slice(0, 200));
  const stillOpen = await ev(t.tab, `!!document.querySelector('.editor__area')`, false);
  const stillDirty = await ev(t.tab, `document.querySelector('.editor__footer')?.innerText ?? ''`, false);
  check('G4-02 文档仍留在界面上', stillOpen === true);
  check('G4-03 草稿仍在（没有被当成已关闭而丢弃）', stillDirty.includes('有未保存修改'), stillDirty);

  /* ================= G5：关整份文档 → 两个 View 都释放 ================= */
  section('G5 恢复干净 → 再开第二个 View → 关整份文档');

  await clickAt(t.tab, btn('保存'), '保存');
  await sleep(1600);
  await clickAt(t.tab, btn('左右分屏'), '左右分屏');
  await waitFor(t.tab, `document.querySelectorAll('.pane').length === 2`, 15000, 'two panes again');
  // 休眠组回来时右格已经有自己的实例；重新点一次确保 Live 下真的绑定
  await clickAt(t.tab, `document.querySelector('button.pane__title[aria-label="聚焦右窗格"]')`, '聚焦右窗格');
  await sleep(300);
  await clickAt(t.tab, nameRect('note.md'), 'note.md(右格二次)');
  await sleep(1500);

  const opensBeforeClose = api.posts('/api/open').length;
  check('G5-01 恢复分屏后确实又开了一次 View', opensBeforeClose > openCalls.length, {
    before: openCalls.length,
    now: opensBeforeClose,
  });

  const closesBeforeDoc = api.posts('/api/close').length;
  await clickAt(t.tab, `document.querySelector('.tab__close')`, '关闭标签');
  await sleep(2200);
  const docCloseCalls = api.posts('/api/close').slice(closesBeforeDoc);
  fact('closeDocRaw', docCloseCalls.map((call) => ({ status: call.status, req: call.postData })));
  const docCloses = docCloseCalls.map((call) => json(call.body)).filter(Boolean);
  fact('closeDocResponses', docCloses.map((body) => ({ status: body.status, errorCode: body.errorCode })));
  check('G5-02 关闭整份文档时至少释放了一个 View', docCloses.length >= 1, { count: docCloses.length });
  check('G5-03 所有关闭都成功', docCloses.every((body) => body.status === 'APPLIED'), docCloses);

  const gone = await ev(
    t.tab,
    `({ editors: document.querySelectorAll('.editor__area').length, tabs: document.querySelectorAll('.tab__close').length })`,
    false,
  );
  fact('afterCloseDoc', gone);
  check('G5-04 文档与标签都消失了', gone.editors === 0 && gone.tabs === 0, gone);

  await t.tab.send('Page.captureScreenshot', { format: 'png' }).then((shot) =>
    writeFileSync(join(HERE, '01-after-close-doc.png'), Buffer.from(shot.data, 'base64')),
  );
} catch (error) {
  console.error('\n验证中断：', error?.stack ?? error);
  report.error = String(error?.message ?? error);
  exitCode = 1;
} finally {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* 忽略 */
    }
  }
  const failed = Object.entries(report.checks).filter(([, ok]) => !ok);
  report.summary = {
    total: Object.keys(report.checks).length,
    passed: Object.keys(report.checks).length - failed.length,
    failed: failed.map(([name]) => name),
  };
  writeFileSync(join(HERE, 'browser-verification.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n=== 汇总 === ${report.summary.passed}/${report.summary.total} 通过`);
  if (failed.length) console.log('失败：', failed.map(([name]) => name).join(', '));
  process.exitCode = failed.length ? 1 : exitCode;
}
