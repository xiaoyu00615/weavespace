/**
 * UI-F03-B4-R4-01 真实 Windows Chrome + 真实 Host 复验（E17~E20）。
 *
 * | 场景 | 内容 | 断言依据 |
 * |---|---|---|
 * | E17 | 三格各有**自己的**标签栏：每格的标签集合/顺序严格等于 `viewInstanceIds → ViewInstance → DocTab`、每格恰好一个活动标签且等于 `activeViewInstanceId`、点某格标签只改这一格的活动实例与全局焦点、全局标签栏 `.tabs` 已消失 | DOM `.gtabs` / `.gtab` 与 `__wsLifecycle()` 的 `groups` / `viewInstances` **逐项对照** |
 * | E18 | 同一份文档在两个组各有一个**真实 Host View**；点某一格标签上的 ×（正式入口）只释放那一格：恰好一个 `/api/close`、另一格的 View 与标签原样、仍是一条 DocTab、剩余那格能继续编辑并保存到磁盘 | 真实 `/api/open` `/api/close` `/api/edit` `/api/save` + `viewInstances` |
 * | E19 | 关掉**最后一个**脏标签：被拒绝（零 `/api/close`、草稿与标签都在）→ 直接保存成功（磁盘写入）→ 保存后可正常关闭（窗格留空状态）；Host 保存失败时标签与草稿同样保留 | 网络请求、`tabs[].dirty`、磁盘内容 |
 * | E20 | 休眠组里的文档在「已打开文档」里可见并可**重新放回聚焦组**（走生产绑定动作，真的新开一个 View），随后可编辑保存；同格出现第二个标签后，V1 快照仍然记录**全部文档**（版本 1、白名单 8 字段不变），界面出现"组内标签不跨页面恢复"的披露，刷新后没有任何一份文档凭空消失 | 快照原文、`/api/open` 次数、刷新前后 `tabs` 集合、磁盘 |
 *
 * 装配纪律（与任务书 I 项一致）：
 *
 * 1. **不依赖任何 DEV-only 控制入口**。每一次布局变化、每一次标签激活/关闭、每一次
 *    "重新放回"都是真实点击界面上的正式入口（窗格标题栏的分屏/收起、组内标签的
 *    label 与 ×、工具栏的保存、「已打开文档」的行与按钮）。
 *    `window.__wsLifecycle` 只用来**读**权威状态（树、组、实例、焦点），不写。
 * 2. 只碰 `D:/Workspace/projects/weavespace-test/f03b4r4-01-*`，不动其它目录。
 * 3. 每段新场景先用 `Page.addScriptToEvaluateOnNewDocument` 注入 `localStorage.clear()`
 *    再 reload（直接 `clear()` + reload 会被卸载时的 autosave 写回），随后移除注入。
 * 4. 端口与夹具目录与 B4-R3 的脚本完全分开，两个脚本可以同时存在而不互相干扰。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.B4R4_01_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b4r4-01-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const FILE_A = join(ROOT_A, 'alpha.md');
const FILE_B = join(ROOT_A, 'bravo.md');
const FILE_C = join(ROOT_A, 'charlie.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5517;
const APP_PORT = 5518;
const CDP_PORT = 9417;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = {
  run: 'ui-f03-b4-r4-01',
  at: new Date().toISOString(),
  checks: {},
  detail: {},
  facts: {},
  skipped: [],
  dialogs: [],
};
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
/** 阶段日志：卡在哪一步要能立刻看出来（第一次跑就是靠它定位到 beforeunload 挂起）。 */
const step = (text) => console.log(`  · ${text}`);

/* ------------------------------ fixture ------------------------------ */

const SEED = {
  [FILE_A]: '# alpha\n\nR4-01 场景用的 alpha 文件。\n',
  [FILE_B]: '# bravo\n\nR4-01 场景用的 bravo 文件。\n',
  [FILE_C]: '# charlie\n\nR4-01 场景用的 charlie 文件。\n',
};

async function resetFixture() {
  mkdirSync(ROOT_A, { recursive: true });
  mkdirSync(join(BASE, 'store'), { recursive: true });
  for (const [path, text] of Object.entries(SEED)) {
    /* E19 会故意把某个文件换成目录，重置时先清掉再写回正本 */
    rmSync(path, { recursive: true, force: true });
    writeFileSync(path, text, 'utf8');
  }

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

const PANES = `[...document.querySelectorAll('.pane')]`;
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
const paneBtn = (index, label) => `(() => {
  const pane = ${PANES}[${index}];
  if (!pane) return null;
  const byLabel = pane.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']');
  if (byLabel) return byLabel;
  return [...pane.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)}) ?? null;
})()`;
/** 某格标签栏里第 n 个标签的某个按钮（label = 标签正文按钮 / × 关闭按钮）。 */
const paneTab = (paneIndex, tabIndex, kind) => `(() => {
  const pane = ${PANES}[${paneIndex}];
  const strip = pane?.querySelector('.gtabs');
  if (!strip) return null;
  const tab = [...strip.querySelectorAll('.gtab')][${tabIndex}];
  if (!tab) return null;
  return tab.querySelector(${JSON.stringify(kind === 'close' ? '.gtab__close' : '.gtab__label')});
})()`;
const paneTabCount = (paneIndex) => `(() => {
  const pane = ${PANES}[${paneIndex}];
  return pane ? [...pane.querySelectorAll('.gtab')].length : -1;
})()`;

async function realClick(tab, x, y) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/** 真实点击 + 命中测试（点不到立刻失败，不静默跳过）。 */
async function clickAt(tab, expr, label) {
  const probe = await ev(
    tab,
    `(() => {
      const el = ${expr};
      if (!el) return { ok: false, reason: 'not-found' };
      if (typeof el.getBoundingClientRect !== 'function') {
        return typeof el.x === 'number' ? { ok: true, x: el.x, y: el.y } : { ok: false, reason: 'no-point' };
      }
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return { ok: false, reason: 'zero-size', rect: { w: r.width, h: r.height } };
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      const covered = hit !== null && el !== hit && !el.contains(hit);
      return {
        ok: !covered,
        reason: covered ? 'covered' : null,
        x, y,
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        hit: hit === null ? null : (hit.className || hit.tagName) + ' | ' + (hit.innerText ?? '').slice(0, 24),
        text: (el.innerText ?? '').slice(0, 24),
      };
    })()`,
    false,
  );
  if (!probe || !probe.ok) {
    throw new Error(`点击目标不可达（${label}）：${JSON.stringify(probe)}`);
  }
  await realClick(tab, probe.x, probe.y);
  await sleep(300);
  return probe;
}

async function clickPaneButton(t, index, label) {
  return clickAt(t.tab, paneBtn(index, label), `窗格 ${index + 1} 的「${label}」`);
}

/* ------------------------------ 状态读取（只读） ------------------------------ */

const lifecycle = (t) => ev(t.tab, `window.__wsLifecycle ? window.__wsLifecycle() : null`, false);

function paneGroupIds(node, into = []) {
  if (!node) return into;
  if (node.type === 'pane') {
    into.push(node.groupId);
    return into;
  }
  paneGroupIds(node.children[0], into);
  paneGroupIds(node.children[1], into);
  return into;
}

/**
 * DOM 侧：每一格的标签栏内容 + 全局标签栏是否还存在 + 披露提示文案。
 *
 * `pane.group` 来自 `data-group-id`：DOM 顺序与树的左→右/上→下顺序一致，而"这一格
 * 是哪个组"必须从 DOM 自己读出来，不能靠下标推断（否则"标签栏接到别的组上"这类
 * 缺陷会被掩盖）。
 */
const domTabs = (t) =>
  ev(
    t.tab,
    `(() => {
      const panes = ${PANES}.map((p, i) => {
        const strip = p.querySelector('.gtabs');
        const tabs = [...p.querySelectorAll('.gtab')].map((el) => ({
          docId: el.dataset.docId ?? null,
          viewInstanceId: el.dataset.viewInstanceId ?? null,
          title: (el.querySelector('.gtab__label')?.innerText ?? '').replace(/\\s+/g, ' ').trim(),
          active: el.classList.contains('gtab--active'),
          selected: el.querySelector('.gtab__label')?.getAttribute('aria-selected') ?? null,
          dirty: !!el.querySelector('.tab__dirty'),
          saving: !!el.querySelector('.gtab__saving'),
          pending: !!el.querySelector('.gtab__pending'),
        }));
        return {
          index: i,
          group: p.dataset.groupId ?? null,
          focused: p.classList.contains('pane--active'),
          hasStrip: !!strip,
          emptyStrip: !!p.querySelector('.gtabs--empty'),
          stripWidth: strip === null ? null : Math.round(strip.getBoundingClientRect().width),
          scrollable: strip === null ? null : strip.scrollWidth > strip.clientWidth + 1,
          tabs,
          editorText: p.querySelector('.editor__area')?.value ?? null,
          empty: !!p.querySelector('.pane__empty'),
        };
      });
      const chips = [...document.querySelectorAll('.toolbar .chip')].map((c) => ({
        text: c.innerText.trim(),
        title: c.getAttribute('title') ?? '',
      }));
      const docbar = document.querySelector('.docbar');
      const docbarBtn = docbar ? [...docbar.querySelectorAll('button')].find((b) => b.innerText.includes('已打开文档')) : null;
      return {
        panes,
        legacyTabBar: !!document.querySelector('.tabs'),
        chips,
        advancedChip: chips.some((c) => c.text.includes('暂不支持跨页面恢复')),
        advancedTitle: chips.find((c) => c.text.includes('暂不支持跨页面恢复'))?.title ?? null,
        docbar: docbarBtn ? docbarBtn.innerText.trim() : null,
        docbarHint: docbar?.querySelector('.docbar__hint')?.innerText.trim() ?? null,
      };
    })()`,
    false,
  );

/** 「已打开文档」菜单的行（打开菜单后再读）。 */
const domDocMenu = (t) =>
  ev(
    t.tab,
    `(() => {
      const menu = document.querySelector('.docmenu');
      if (!menu) return null;
      return {
        rows: [...menu.querySelectorAll('.docmenu__row')].map((row) => ({
          docId: row.dataset.docId ?? null,
          title: (row.querySelector('.docmenu__title')?.innerText ?? '').replace(/\\s+/g, ' ').trim(),
          where: (row.querySelector('.docmenu__where')?.innerText ?? '').trim(),
          orphan: !!row.querySelector('.docmenu__where--orphan'),
          dirty: !!row.querySelector('.tab__dirty'),
          hasClose: !!row.querySelector('.docmenu__close'),
        })),
        empty: !!menu.querySelector('.docmenu__empty'),
      };
    })()`,
    false,
  );

/**
 * 把 DOM 的标签栏与权威状态**逐项对照**。
 *
 * 这是 E17 的核心：不是"看起来有三条标签栏"，而是"每一格的标签集合、顺序、活动标签
 * 都与 `groups`/`viewInstances` 完全一致"。任何"再读一次全局 tabs"的实现都会在这里
 * 露出（每格会得到同一份列表）。
 */
function stripMismatches(state, dom) {
  const problems = [];
  const visible = paneGroupIds(state.tree.root);
  if (visible.length !== dom.panes.length) {
    problems.push({ kind: 'pane-count', tree: visible.length, dom: dom.panes.length });
  }
  for (const pane of dom.panes) {
    const group = state.groups[pane.group];
    if (!group) {
      problems.push({ kind: 'unknown-group', group: pane.group });
      continue;
    }
    const expectedDocs = group.viewInstanceIds.map((id) => state.viewInstances[id]?.docId ?? '<missing>');
    const actualDocs = pane.tabs.map((tab) => tab.docId);
    if (expectedDocs.join('|') !== actualDocs.join('|')) {
      problems.push({ kind: 'members-or-order', group: pane.group, expectedDocs, actualDocs });
    }
    const expectedIds = group.viewInstanceIds;
    const actualIds = pane.tabs.map((tab) => tab.viewInstanceId);
    if (expectedIds.join('|') !== actualIds.join('|')) {
      problems.push({ kind: 'instance-identity', group: pane.group, expectedIds, actualIds });
    }
    const activeInDom = pane.tabs.filter((tab) => tab.active);
    if (group.activeViewInstanceId === null) {
      if (activeInDom.length !== 0) problems.push({ kind: 'active-should-be-none', group: pane.group, activeInDom });
    } else if (activeInDom.length !== 1 || activeInDom[0].viewInstanceId !== group.activeViewInstanceId) {
      problems.push({
        kind: 'active',
        group: pane.group,
        expected: group.activeViewInstanceId,
        actual: activeInDom.map((tab) => tab.viewInstanceId),
      });
    }
  }
  return problems;
}

/* ------------------------------ 网络 ------------------------------ */

function watchApi(tab) {
  const calls = [];
  tab.on('Network.requestWillBeSent', (params) => {
    if (!params.request.url.includes('/api/')) return;
    calls.push({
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
    lastResponse(path) {
      const list = calls.filter((item) => item.path === path && item.status !== null);
      return list.length > 0 ? list[list.length - 1] : null;
    },
    reset: () => {
      calls.length = 0;
    },
    digest() {
      return calls
        .filter((item) => item.method === 'POST')
        .map((item) => ({
          path: item.path,
          status: item.status,
          viewId: json(item.postData)?.viewId ?? null,
          docId: json(item.postData)?.docId ?? null,
          bodyStatus: json(item.body)?.status ?? null,
        }));
    },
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

/* ------------------------------ localStorage ------------------------------ */

const snapshotDump = (t) =>
  ev(
    t.tab,
    `(() => {
      const out = {};
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.startsWith('ws:workspace:v1:')) out[key] = localStorage.getItem(key);
      }
      return out;
    })()`,
    false,
  );
const recordKeyOf = (dump) => Object.keys(dump ?? {}).find((key) => key.includes(':record:')) ?? null;
const flushSnapshot = async (t) => {
  await ev(t.tab, `(window.dispatchEvent(new Event('pagehide')), true)`, false);
  await sleep(800);
};

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;

try {
  section('环境');
  await resetFixture();
  check(
    'E17-00 fixture 就绪（三份真实文件，内容各自唯一）',
    readFileSync(FILE_A, 'utf8').includes('alpha') &&
      readFileSync(FILE_B, 'utf8').includes('bravo') &&
      readFileSync(FILE_C, 'utf8').includes('charlie'),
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
  await t.tab.send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1000, deviceScaleFactor: 1, mobile: false });
  await t.tab.send('Network.enable');

  /*
   * 两条**证据脚本自身**的纪律（不是产品行为）：
   *
   * 1. **自动接受原生对话框**。E19 结束时故意留着未保存的真实草稿，导航/刷新会触发
   *    浏览器的 `beforeunload` 确认框。无头 Chrome 下这个框没人点，`Page.navigate`
   *    就永久挂住（第一次跑就是这样卡在 E20 起点的）。这里把它记下来并接受，
   *    同时把"发生过几次"记进证据——它恰好也是"离开页防护确实存在"的反证。
   * 2. **每个 CDP 命令 45s 上限**。任何一条命令不返回都立刻抛错并落到 finally 的
   *    报告里，而不是让整次复验没有结论。
   */
  t.tab.on('Page.javascriptDialogOpening', (params) => {
    report.dialogs.push({ type: params.type, message: params.message });
    void t.tab.send('Page.handleJavaScriptDialog', { accept: true });
  });
  const rawSend = t.tab.send.bind(t.tab);
  t.tab.send = (method, params) =>
    Promise.race([
      rawSend(method, params),
      sleep(45000).then(() => {
        throw new Error(`CDP 超时（45s）：${method}`);
      }),
    ]);

  const api = watchApi(t.tab);

  async function boot() {
    step('boot: navigate ' + APP);
    await t.tab.send('Page.navigate', { url: APP });
    await sleep(2600);
    await ev(t.tab, `${btn('真实文件')}?.click()`);
    await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
    await sleep(900);
  }
  await boot();

  /**
   * 干净的起点：注入"新文档先清 localStorage"、reload、再移除注入。
   * 直接 `localStorage.clear()` + reload 会被卸载时的自动保存写回（B4-R3 踩过）。
   */
  async function hardReset(label) {
    step(`hardReset(${label})`);
    const { identifier } = await t.tab.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'try { localStorage.clear(); } catch (e) {}',
    });
    await boot();
    await t.tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await sleep(500);
    const dump = await snapshotDump(t);
    fact(`reset:${label}`, { keys: Object.keys(dump) });
  }

  /** 打开一份文件到当前聚焦组，并等编辑器可用。 */
  async function openFile(name) {
    step(`openFile(${name})`);
    await clickAt(t.tab, nameRect(name), `${name}（打开）`);
    await waitFor(t.tab, `${PANES}.length >= 1 && document.querySelector('.editor__area')`, 15000, `编辑器 ${name}`);
    await sleep(900);
  }

  /* ================================================================== */
  /* E17：三组独立标签栏                                                 */
  /* ================================================================== */
  section('E17 三格各有自己的标签栏：集合/顺序/活动标签都来自本组');

  await hardReset('e17');
  await openFile('alpha.md');
  let state = await lifecycle(t);
  let dom = await domTabs(t);
  check(
    'E17-01 开局：一格一标签栏，旧的全局面板标签栏已经不存在',
    dom.panes.length === 1 &&
      dom.panes[0].hasStrip === true &&
      dom.panes[0].tabs.length === 1 &&
      dom.legacyTabBar === false &&
      (dom.docbar ?? '').includes('已打开文档'),
    { panes: dom.panes.length, legacyTabBar: dom.legacyTabBar, docbar: dom.docbar },
  );

  /* 分屏：右格复制当前文档（新窗格的既有行为），成为第二个组 */
  await clickAt(t.tab, btn('左右分屏'), '左右分屏（E17）');
  await waitFor(t.tab, `${PANES}.length === 2`, 15000, '两格');
  await sleep(900);
  /* 点右格标签 → 走生产绑定动作，右格拿到自己的真实 Host View */
  await clickAt(t.tab, paneTab(1, 0, 'label'), '第 2 格的标签');
  await waitFor(t.tab, `${paneTabCount(1)} >= 1`, 15000, '第 2 格标签');
  await sleep(900);
  state = await lifecycle(t);
  const paneIds17 = paneGroupIds(state.tree.root);
  fact('e17Groups', {
    visible: paneIds17,
    groups: Object.fromEntries(
      Object.entries(state.groups).map(([id, group]) => [
        id,
        { ids: group.viewInstanceIds, active: group.activeViewInstanceId },
      ]),
    ),
  });

  /* 右格再开一份 bravo：右格变成两个标签，左格仍是一个 */
  await openFile('bravo.md');
  state = await lifecycle(t);
  dom = await domTabs(t);
  check(
    'E17-02 右格两个标签、左格一个标签：两格不是同一份全局列表',
    dom.panes.length === 2 && dom.panes[0].tabs.length === 1 && dom.panes[1].tabs.length === 2,
    { left: dom.panes[0].tabs.map((x) => x.title), right: dom.panes[1].tabs.map((x) => x.title) },
  );

  /* 第三格：在左格上再分屏，然后开 charlie */
  await clickPaneButton(t, 0, '向右分屏');
  await waitFor(t.tab, `${PANES}.length === 3`, 15000, '三格');
  await sleep(900);
  await openFile('charlie.md');
  state = await lifecycle(t);
  dom = await domTabs(t);
  const mismatches17 = stripMismatches(state, dom);
  fact('e17Strips', {
    panes: dom.panes.map((pane) => ({
      group: pane.group,
      focused: pane.focused,
      tabs: pane.tabs.map((tab) => ({ docId: tab.docId, active: tab.active, title: tab.title })),
    })),
    mismatches: mismatches17,
  });
  check(
    'E17-03 三格各有标签栏，且每格的标签集合/顺序/实例身份与 viewInstanceIds 逐项一致',
    dom.panes.length === 3 && dom.panes.every((pane) => pane.hasStrip) && mismatches17.length === 0,
    { mismatches: mismatches17 },
  );
  check(
    'E17-04 每格恰好一个活动标签，且等于该组的 activeViewInstanceId',
    dom.panes.every((pane) => pane.tabs.filter((tab) => tab.active).length === 1),
    { active: dom.panes.map((pane) => pane.tabs.filter((tab) => tab.active).map((tab) => tab.viewInstanceId)) },
  );
  check(
    'E17-05 三格的标签集合互不相同（同一文档允许出现在多格，但成员关系是各自的）',
    new Set(dom.panes.map((pane) => pane.tabs.map((tab) => tab.docId).join('|'))).size === 3,
    { sets: dom.panes.map((pane) => pane.tabs.map((tab) => tab.docId)) },
  );

  /* 点第 1 格里的**非活动**标签：只改这一格的活动实例，其他格一个字都不动 */
  const beforeSwitch = await lifecycle(t);
  const beforeSwitchDom = await domTabs(t);
  const activeBefore = Object.fromEntries(
    Object.entries(beforeSwitch.groups).map(([id, group]) => [id, group.activeViewInstanceId]),
  );
  const targetPane = beforeSwitchDom.panes.findIndex((pane) => pane.tabs.length > 1);
  const inactiveIndex = beforeSwitchDom.panes[targetPane].tabs.findIndex((tab) => !tab.active);
  api.reset();
  await clickAt(t.tab, paneTab(targetPane, inactiveIndex, 'label'), `第 ${targetPane + 1} 格的非活动标签`);
  await sleep(1200);
  const afterSwitch = await lifecycle(t);
  const afterSwitchDom = await domTabs(t);
  const activeAfter = Object.fromEntries(
    Object.entries(afterSwitch.groups).map(([id, group]) => [id, group.activeViewInstanceId]),
  );
  const touchedGroup = beforeSwitchDom.panes[targetPane].group;
  const othersUnchanged = Object.keys(activeBefore)
    .filter((id) => id !== touchedGroup)
    .every((id) => activeBefore[id] === activeAfter[id]);
  fact('e17Switch', {
    targetPane,
    touchedGroup,
    activeBefore,
    activeAfter,
    focusedGroup: afterSwitch.focusedGroupId,
    opens: api.posts('/api/open').length,
    mismatches: stripMismatches(afterSwitch, afterSwitchDom),
  });
  const clickedInstance = beforeSwitchDom.panes[targetPane].tabs[inactiveIndex].viewInstanceId;
  check(
    'E17-06 点某格的非活动标签：这一格的活动实例变成被点的那一个',
    activeAfter[touchedGroup] === clickedInstance &&
      afterSwitchDom.panes[targetPane].tabs.find((tab) => tab.active)?.viewInstanceId === clickedInstance,
    {
      clickedInstance,
      activeAfter,
      domActive: afterSwitchDom.panes[targetPane].tabs.map((tab) => ({ id: tab.viewInstanceId, active: tab.active })),
    },
  );
  check('E17-07 切换不影响其他格的活动标签', othersUnchanged, { activeBefore, activeAfter, touchedGroup });
  check(
    'E17-08 切换之后工作区逻辑焦点落在这一格（focusedGroupId 唯一，且不是"两格二选一"）',
    afterSwitch.focusedGroupId === touchedGroup &&
      afterSwitchDom.panes.filter((pane) => pane.focused).length === 1,
    { focusedGroupId: afterSwitch.focusedGroupId, touchedGroup, focusedPanes: afterSwitchDom.panes.filter((p) => p.focused).map((p) => p.group) },
  );
  check(
    'E17-09 已绑定的标签激活不产生重复 Host open（零 /api/open）',
    api.posts('/api/open').length === 0,
    { opens: api.digest() },
  );
  check(
    'E17-10 三格标签栏与状态仍然逐项一致（切换后没有错位）',
    stripMismatches(afterSwitch, afterSwitchDom).length === 0,
    { mismatches: stripMismatches(afterSwitch, afterSwitchDom) },
  );

  const shot17 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e17-three-group-tab-strips.png'), Buffer.from(shot17.data, 'base64'));

  /* ================================================================== */
  /* E18：真实单实例关闭                                                 */
  /* ================================================================== */
  section('E18 同一份文档两个真实 Host View：关掉其中一格只释放那一格');

  await hardReset('e18');
  await openFile('alpha.md');
  await clickAt(t.tab, btn('左右分屏'), '左右分屏（E18）');
  await waitFor(t.tab, `${PANES}.length === 2`, 15000, '两格');
  await sleep(900);
  /* 右格标签此刻是 pending（新窗格还没绑），点一下走生产绑定动作开第二个真实 View */
  api.reset();
  await clickAt(t.tab, paneTab(1, 0, 'label'), '第 2 格的 alpha 标签');
  await waitFor(t.tab, `${paneTabCount(1)} === 1`, 15000, '第 2 格一个标签');
  await sleep(1600);
  state = await lifecycle(t);
  dom = await domTabs(t);
  const alphaInstances = Object.values(state.viewInstances).filter((item) => item.docId === state.tabs[0].docId);
  fact('e18TwoViews', {
    opens: api.digest(),
    tabs: state.tabs.length,
    instances: alphaInstances.map((item) => ({ id: item.viewInstanceId, group: item.groupId, hostViewId: item.hostViewId })),
    panes: dom.panes.map((pane) => ({ group: pane.group, tabs: pane.tabs.map((tab) => ({ id: tab.viewInstanceId, pending: tab.pending })) })),
  });
  check(
    'E18-01 同一份文档两个组两个真实 Host View：一条 DocTab、两个实例、两个不同的 viewId',
    state.tabs.length === 1 &&
      alphaInstances.length === 2 &&
      alphaInstances.every((item) => item.hostViewId !== null) &&
      new Set(alphaInstances.map((item) => item.hostViewId)).size === 2 &&
      alphaInstances[0].sessionId === alphaInstances[1].sessionId,
    { tabs: state.tabs.length, instances: alphaInstances },
  );
  check(
    'E18-02 两格标签栏都显示这份文档，且各有自己的活动标签',
    dom.panes.length === 2 &&
      dom.panes.every((pane) => pane.tabs.length === 1 && pane.tabs[0].active) &&
      dom.panes[0].tabs[0].viewInstanceId !== dom.panes[1].tabs[0].viewInstanceId,
    { panes: dom.panes.map((pane) => pane.tabs) },
  );

  /* 关掉**右格**的标签：正式入口 = 标签上的 × */
  const leftInstance = alphaInstances.find((item) => item.groupId === dom.panes[0].group);
  const rightInstance = alphaInstances.find((item) => item.groupId === dom.panes[1].group);
  const diskBefore18 = readFileSync(FILE_A, 'utf8');
  api.reset();
  await clickAt(t.tab, paneTab(1, 0, 'close'), '第 2 格标签上的 ×');
  await sleep(1800);
  state = await lifecycle(t);
  dom = await domTabs(t);
  const closes18 = api.posts('/api/close');
  fact('e18Close', {
    requests: api.digest(),
    closeViewIds: closes18.map((item) => json(item.postData)?.viewId ?? null),
    rightViewId: rightInstance?.hostViewId ?? null,
    panes: dom.panes.map((pane) => ({ group: pane.group, tabs: pane.tabs.length, empty: pane.emptyStrip })),
    tabs: state.tabs.length,
    instancesLeft: Object.values(state.viewInstances).map((item) => item.viewInstanceId),
  });
  check(
    'E18-03 只发了一个 /api/close，且释放的是**右格**自己的 View',
    closes18.length === 1 && (json(closes18[0].postData)?.viewId ?? null) === rightInstance?.hostViewId,
    { count: closes18.length, closers: closes18.map((item) => json(item.postData)?.viewId), rightViewId: rightInstance?.hostViewId },
  );
  check(
    'E18-04 右格标签栏变空但窗格仍在（不是把整格删掉），左格标签与 View 身份原样',
    dom.panes.length === 2 &&
      dom.panes[1].tabs.length === 0 &&
      dom.panes[1].emptyStrip === true &&
      dom.panes[0].tabs.length === 1 &&
      dom.panes[0].tabs[0].viewInstanceId === leftInstance?.viewInstanceId &&
      state.viewInstances[leftInstance?.viewInstanceId ?? '']?.hostViewId === leftInstance?.hostViewId,
    {
      panes: dom.panes.map((pane) => ({ tabs: pane.tabs.length, empty: pane.emptyStrip })),
      left: leftInstance,
      leftNow: state.viewInstances[leftInstance?.viewInstanceId ?? ''] ?? null,
    },
  );
  check(
    'E18-05 关一格不等于关整份文档：仍是一条 DocTab，右格实例已摘除',
    state.tabs.length === 1 &&
      state.viewInstances[rightInstance?.viewInstanceId ?? ''] === undefined &&
      Object.values(state.viewInstances).filter((item) => item.docId === state.tabs[0].docId).length === 1,
    { tabs: state.tabs.length, instances: Object.keys(state.viewInstances) },
  );

  /* 左格还能正常编辑并保存：身份没有混用到一个已经被释放的 View 上 */
  const MARKER18 = 'R4-01-E18-左格保存';
  api.reset();
  await clickAt(t.tab, `${PANES}[0].querySelector('.editor__area')`, '第 1 格编辑器');
  await t.tab.send('Input.insertText', { text: `\n${MARKER18}\n` });
  await sleep(1600);
  await clickAt(t.tab, btn('保存'), '保存（E18）');
  await sleep(2000);
  state = await lifecycle(t);
  const diskAfter18 = readFileSync(FILE_A, 'utf8');
  fact('e18Save', {
    requests: api.digest(),
    dirty: state.tabs[0]?.dirty ?? null,
    moved: diskAfter18 !== diskBefore18,
  });
  check(
    'E18-06 剩余那一格照常编辑并保存到磁盘（真实 /api/edit + /api/save，COMMITTED）',
    diskAfter18.includes(MARKER18) && state.tabs[0]?.dirty === false,
    { dirty: state.tabs[0]?.dirty, requests: api.digest() },
  );

  const shot18 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '02-e18-close-one-view.png'), Buffer.from(shot18.data, 'base64'));

  /* ================================================================== */
  /* E19：关闭最后一个脏标签                                             */
  /* ================================================================== */
  section('E19 最后一个脏标签：先拒绝，保存后可正常关闭；保存失败仍保留');

  await hardReset('e19');
  await openFile('alpha.md');
  const MARKER19 = 'R4-01-E19-草稿';
  await clickAt(t.tab, `${PANES}[0].querySelector('.editor__area')`, '第 1 格编辑器（E19）');
  await t.tab.send('Input.insertText', { text: `\n${MARKER19}\n` });
  await sleep(1600);
  state = await lifecycle(t);
  dom = await domTabs(t);
  check(
    'E19-01 编辑后唯一的标签显示未保存（dirty）',
    state.tabs.length === 1 && state.tabs[0].dirty === true && dom.panes[0].tabs[0].dirty === true,
    { dirty: state.tabs[0]?.dirty, domDirty: dom.panes[0].tabs[0]?.dirty },
  );

  api.reset();
  await clickAt(t.tab, paneTab(0, 0, 'close'), '唯一标签上的 ×（应被拒绝）');
  await sleep(1600);
  const afterRefuse = await lifecycle(t);
  const afterRefuseDom = await domTabs(t);
  const notice19 = afterRefuse.notice ?? '';
  fact('e19Refuse', {
    requests: api.digest(),
    tabs: afterRefuse.tabs.length,
    dirty: afterRefuse.tabs[0]?.dirty ?? null,
    bufferHasMarker: (afterRefuse.tabs[0]?.buffer ?? '').includes(MARKER19),
    notice: notice19,
    domTabs: afterRefuseDom.panes[0]?.tabs.length ?? null,
  });
  check(
    'E19-02 最后一份 Live 草稿被拒绝关闭：零 /api/close，标签与草稿都还在',
    api.posts('/api/close').length === 0 &&
      afterRefuse.tabs.length === 1 &&
      afterRefuse.tabs[0].dirty === true &&
      (afterRefuse.tabs[0].buffer ?? '').includes(MARKER19) &&
      afterRefuseDom.panes[0].tabs.length === 1,
    { requests: api.digest(), tabs: afterRefuse.tabs.length, domTabs: afterRefuseDom.panes[0]?.tabs.length },
  );
  check(
    'E19-03 界面给出了"未保存"的明确说明（不是静默失败）',
    /未保存|草稿/.test(notice19),
    { notice: notice19 },
  );

  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E19）');
  await sleep(2200);
  state = await lifecycle(t);
  const diskAfter19 = readFileSync(FILE_A, 'utf8');
  fact('e19Save', { requests: api.digest(), dirty: state.tabs[0]?.dirty ?? null, wroteMarker: diskAfter19.includes(MARKER19) });
  check(
    'E19-04 直接保存成功：磁盘里出现这次编辑，脏标记清掉',
    diskAfter19.includes(MARKER19) && state.tabs[0]?.dirty === false,
    { dirty: state.tabs[0]?.dirty, wroteMarker: diskAfter19.includes(MARKER19), requests: api.digest() },
  );

  api.reset();
  await clickAt(t.tab, paneTab(0, 0, 'close'), '唯一标签上的 ×（保存后）');
  await sleep(2000);
  state = await lifecycle(t);
  dom = await domTabs(t);
  fact('e19Close', {
    requests: api.digest(),
    tabs: state.tabs.length,
    panes: dom.panes.length,
    emptyStrip: dom.panes[0]?.emptyStrip ?? null,
  });
  check(
    'E19-05 保存后同一个 × 正常关闭：窗格还在、显示"这一格还没有文档"的空状态',
    state.tabs.length === 0 && dom.panes.length === 1 && dom.panes[0].emptyStrip === true && dom.panes[0].tabs.length === 0,
    { tabs: state.tabs.length, panes: dom.panes.length, emptyStrip: dom.panes[0]?.emptyStrip },
  );

  /* 失败路径：让保存真的失败（把目标文件换成同名目录），标签与草稿必须保留 */
  await openFile('bravo.md');
  const MARKER19B = 'R4-01-E19-保存失败';
  await clickAt(t.tab, `${PANES}[0].querySelector('.editor__area')`, '第 1 格编辑器（E19 失败路径）');
  await t.tab.send('Input.insertText', { text: `\n${MARKER19B}\n` });
  await sleep(1600);
  const savedBravo = readFileSync(FILE_B, 'utf8');
  rmSync(FILE_B, { force: true });
  mkdirSync(FILE_B, { recursive: true });
  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E19 失败路径）');
  await sleep(2400);
  const afterFailSave = await lifecycle(t);
  const saveResp = api.lastResponse('/api/save');
  fact('e19FailSave', {
    status: saveResp?.status ?? null,
    body: json(saveResp?.body ?? null),
    dirty: afterFailSave.tabs[0]?.dirty ?? null,
    tabs: afterFailSave.tabs.length,
    notice: afterFailSave.notice ?? '',
  });
  api.reset();
  await clickAt(t.tab, paneTab(0, 0, 'close'), '唯一标签上的 ×（保存失败后）');
  await sleep(1600);
  const afterFailClose = await lifecycle(t);
  const afterFailDom = await domTabs(t);
  fact('e19FailClose', {
    requests: api.digest(),
    tabs: afterFailClose.tabs.length,
    dirty: afterFailClose.tabs[0]?.dirty ?? null,
    domTabs: afterFailDom.panes[0]?.tabs.length ?? null,
  });
  check(
    'E19-06 保存失败后仍是脏的：标签与草稿都保留，× 依旧被拒绝',
    afterFailSave.tabs.length === 1 &&
      afterFailSave.tabs[0].dirty === true &&
      afterFailClose.tabs.length === 1 &&
      api.posts('/api/close').length === 0,
    {
      saveStatus: saveResp?.status ?? null,
      dirtyAfterSave: afterFailSave.tabs[0]?.dirty ?? null,
      tabsAfterClose: afterFailClose.tabs.length,
      closeRequests: api.posts('/api/close').length,
    },
  );

  /* 复原夹具文件（后面的场景要用它） */
  rmSync(FILE_B, { recursive: true, force: true });
  writeFileSync(FILE_B, savedBravo, 'utf8');

  const shot19 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '03-e19-dirty-close.png'), Buffer.from(shot19.data, 'base64'));

  /* ================================================================== */
  /* E20：记录仍在的文档重新放回 + V1 保护                                */
  /* ================================================================== */
  section('E20 「已打开文档」重新放回聚焦组 + V1 快照不丢文档');

  await hardReset('e20');
  await openFile('alpha.md');
  /* 分屏：新窗格会**复制**当前文档，所以此刻两格各自都有一份 alpha */
  await clickAt(t.tab, btn('左右分屏'), '左右分屏（E20）');
  await waitFor(t.tab, `${PANES}.length === 2`, 15000, '两格');
  await sleep(900);
  await clickAt(t.tab, paneTab(1, 0, 'label'), '第 2 格的 alpha 标签');
  await sleep(1600);

  /*
   * 关键一步：**关掉左格的 alpha 标签**。
   *
   * 直接收起右格是不够的——分屏复制过一份，左格自己也还握着这份文档的实例，可见
   * 窗格根本没有"失去它"。必须先把这个视图关掉（单实例关闭，记录因右格仍在引用
   * 而保留），再收起右格，文档才真正落到"只在休眠组里、可见窗格里一份视图都没有"
   * 的状态。这正是「已打开文档」要负责的情形。
   */
  api.reset();
  await clickAt(t.tab, paneTab(0, 0, 'close'), '第 1 格标签上的 ×（让文档只剩右格）');
  await sleep(1600);
  const beforeDormant = await lifecycle(t);
  fact('e20AfterCloseLeft', {
    requests: api.digest(),
    tabs: beforeDormant.tabs.map((tab) => tab.docId),
    instances: Object.values(beforeDormant.viewInstances).map((item) => ({ group: item.groupId, host: item.hostViewId })),
  });
  check(
    'E20-00 关掉左格视图后：仍是一条 DocTab，只剩右格一个实例（记录不因关一格而消失）',
    beforeDormant.tabs.length === 1 &&
      Object.values(beforeDormant.viewInstances).filter((item) => item.docId === beforeDormant.tabs[0].docId).length === 1,
    { tabs: beforeDormant.tabs.length, instances: Object.values(beforeDormant.viewInstances) },
  );

  /* 先写一份**有效**快照作为基线（单格可见 + 一格休眠，V1 写得出来） */
  await flushSnapshot(t);
  const dump20a = await snapshotDump(t);
  const recordKey20 = recordKeyOf(dump20a);
  const baseline20 = recordKey20 === null ? null : dump20a[recordKey20];
  const parsed20a = json(baseline20);
  fact('e20Baseline', {
    key: recordKey20,
    version: parsed20a?.version ?? null,
    panes: parsed20a?.panes ?? null,
    tabs: (parsed20a?.tabs ?? []).map((tab) => tab.path),
    bytes: (baseline20 ?? '').length,
  });
  check(
    'E20-01 基线快照写下来了（版本 1，一条文档记录）',
    recordKey20 !== null && parsed20a?.version === 1 && (parsed20a?.tabs ?? []).length === 1,
    { key: recordKey20, version: parsed20a?.version ?? null, tabs: (parsed20a?.tabs ?? []).length },
  );

  /* 收起右格 → 休眠组：文档的记录与实例都在，但可见窗格里一份视图都没有 */
  await clickPaneButton(t, 1, '收起窗格');
  await waitFor(t.tab, `${PANES}.length === 1`, 15000, '收起后一格');
  await sleep(1200);
  state = await lifecycle(t);
  dom = await domTabs(t);
  const visible20 = paneGroupIds(state.tree.root);
  const dormant20 = Object.keys(state.groups).find((id) => !visible20.includes(id));
  fact('e20Dormant', {
    visible: visible20,
    dormant: dormant20,
    dormantInstances: state.groups[dormant20]?.viewInstanceIds ?? null,
    visibleTabCount: dom.panes[0]?.tabs.length ?? null,
    docbar: dom.docbar,
  });
  check(
    'E20-02 收起后文档只在休眠组里：可见窗格零标签，记录与休眠组实例都还在',
    dormant20 !== undefined &&
      (state.groups[dormant20]?.viewInstanceIds.length ?? 0) === 1 &&
      dom.panes[0].tabs.length === 0 &&
      state.tabs.length === 1,
    {
      dormant: dormant20,
      dormantInstances: state.groups[dormant20]?.viewInstanceIds ?? null,
      visibleTabs: dom.panes[0]?.tabs.length ?? null,
      tabs: state.tabs.length,
    },
  );

  /* 打开「已打开文档」：必须能看到它（并说明在收起的窗格里） */
  await clickAt(t.tab, `document.querySelector('.docbar button')`, '「已打开文档」');
  await sleep(700);
  let menu = await domDocMenu(t);
  fact('e20Menu', menu);
  check(
    'E20-03 「已打开文档」列出了它，并说明它在收起的窗格里（它是文档管理列表，不是第二套标签栏）',
    menu !== null &&
      menu.rows.length === 1 &&
      menu.rows[0].docId === state.tabs[0].docId &&
      menu.rows[0].where.includes('收起') &&
      menu.rows[0].hasClose === true,
    { rows: menu?.rows ?? null },
  );

  /* 点这一行 → 放回**当前聚焦组**，走生产绑定动作（这里会真的新开一个 View） */
  api.reset();
  await clickAt(t.tab, `document.querySelector('.docmenu__row .docmenu__label')`, '已打开文档里的一行');
  await waitFor(t.tab, `${paneTabCount(0)} === 1`, 15000, '聚焦组出现标签');
  await sleep(1800);
  state = await lifecycle(t);
  dom = await domTabs(t);
  const focused20 = state.focusedGroupId;
  const instance20 = Object.values(state.viewInstances).filter(
    (item) => item.docId === state.tabs[0].docId && item.groupId === focused20,
  );
  fact('e20Reactivate', {
    requests: api.digest(),
    focused: focused20,
    panes: dom.panes.map((pane) => ({ group: pane.group, tabs: pane.tabs.map((tab) => tab.title) })),
    instances: Object.values(state.viewInstances).map((item) => ({ group: item.groupId, host: item.hostViewId })),
  });
  check(
    'E20-04 重新放回聚焦组：聚焦格里出现该文档标签，休眠组那一个实例原样保留，仍是一条 DocTab',
    dom.panes.length === 1 &&
      dom.panes[0].group === focused20 &&
      dom.panes[0].tabs.length === 1 &&
      instance20.length === 1 &&
      (state.groups[dormant20]?.viewInstanceIds.length ?? 0) === 1 &&
      state.tabs.length === 1,
    { panes: dom.panes.map((pane) => ({ group: pane.group, tabs: pane.tabs.length })), instance20, tabs: state.tabs.length },
  );
  check(
    'E20-05 重新激活走的是生产绑定动作：真的发了一次 /api/open，新实例拿到自己的真实 View',
    api.posts('/api/open').length === 1 && (instance20[0]?.hostViewId ?? null) !== null,
    { opens: api.digest(), instance20 },
  );

  /* 放回来的文档必须真的能用：编辑 + 保存到磁盘 */
  const MARKER20 = 'R4-01-E20-放回后保存';
  api.reset();
  await clickAt(t.tab, `${PANES}[0].querySelector('.editor__area')`, '聚焦格编辑器（E20）');
  await t.tab.send('Input.insertText', { text: `\n${MARKER20}\n` });
  await sleep(1600);
  await clickAt(t.tab, btn('保存'), '保存（E20）');
  await sleep(2000);
  state = await lifecycle(t);
  const diskAfter20 = readFileSync(FILE_A, 'utf8');
  check(
    'E20-06 放回来的文档可编辑并保存到磁盘（记录不是"死"的）',
    diskAfter20.includes(MARKER20) && state.tabs[0]?.dirty === false,
    { wrote: diskAfter20.includes(MARKER20), dirty: state.tabs[0]?.dirty ?? null, requests: api.digest() },
  );

  /*
   * V1 保护：在同一格里再开一份 charlie → 组内两个标签，属于 V1 **记不下**的成员关系。
   *
   * 这里**不用** bravo：E19 的最后一步故意让 bravo 的保存失败，Host 会把那份文档的
   * 会话留在 `FAILED` + 脏（用户内容仍在 Host 侧）。同一个 Host 进程里再打开它，
   * 拿回来的就是脏文档——那是 Host 文档生命周期的正确行为，但会让本场景变成
   * "测试 DR-01"而不是"测试 V1 保护"。换一个 E19 没碰过的文件，两个标签才都是
   * `CLEAN`，快照里的 `hadUnsavedChanges` 才不会干扰恢复。
   *
   * 必须做到两件事：(1) 记录仍包含**全部**文档（一份都不能少）；(2) 界面如实披露。
   */
  await openFile('charlie.md');
  /*
   * 落快照前必须等**所有**标签都落定。
   *
   * `hasUnconfirmedEdits` 把 `saving` / `documentState=SAVING|OUTCOME_UNKNOWN` 也算成
   * "有未确认内容"，那样写出来的记录下次启动**不会自动重开**（DR-01，这是正确的：
   * 正文没持久化，不能假装恢复）。E20 要验证的是"记录里的文档一份不少"，所以要在
   * 全部落定之后才 flush，否则测到的是 DR-01 而不是 V1 保护。
   */
  let settle = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const snapshot = await lifecycle(t);
    settle = (snapshot?.tabs ?? []).map((tab) => ({
      docId: tab.docId,
      dirty: tab.dirty,
      documentState: tab.documentState,
    }));
    if (
      settle.length >= 2 &&
      settle.every((tab) => tab.dirty === false && tab.documentState !== 'SAVING' && tab.documentState !== 'OUTCOME_UNKNOWN')
    ) {
      break;
    }
    await sleep(250);
  }
  fact('e20Settle', settle);

  state = await lifecycle(t);
  dom = await domTabs(t);
  const docIdsBefore = state.tabs.map((tab) => tab.docId).sort();
  const pathOfDocId = (docId) => docId.replace(/^doc:[^/]+\//, '');
  const pathsBefore = docIdsBefore.map(pathOfDocId);
  api.reset();
  await flushSnapshot(t);
  const dump20b = await snapshotDump(t);
  const recordKey20b = recordKeyOf(dump20b);
  const record20b = recordKey20b === null ? null : dump20b[recordKey20b];
  const parsed20b = json(record20b);
  fact('e20Crowded', {
    tabStates: state.tabs.map((tab) => ({ docId: tab.docId, dirty: tab.dirty, documentState: tab.documentState })),
    docIdsBefore,
    recordPaths: (parsed20b?.tabs ?? []).map((tab) => tab.path),
    panes: parsed20b?.panes ?? null,
    version: parsed20b?.version ?? null,
    keys: parsed20b === null ? null : Object.keys(parsed20b).sort(),
    chip: dom.advancedChip,
    chipTitle: dom.advancedTitle,
  });
  check(
    'E20-07 V1 保护（一）：组内两个标签时，快照仍记录**全部**文档，一份都不少',
    parsed20b !== null &&
      (parsed20b.tabs ?? []).length === pathsBefore.length &&
      parsed20b.tabs.map((tab) => tab.path).sort().join('|') === pathsBefore.slice().sort().join('|'),
    { pathsBefore, recordPaths: (parsed20b?.tabs ?? []).map((tab) => tab.path) },
  );
  check(
    'E20-08 V1 保护（二）：记录仍是版本 1、白名单字段未扩张（没有偷偷变成 V2）',
    parsed20b?.version === 1 &&
      Object.keys(parsed20b ?? {}).sort().join() ===
        ['activeProjectId', 'expandedByProject', 'panes', 'savedAt', 'tabs', 'ui', 'version', 'workspaceKey'].join() &&
      !JSON.stringify(parsed20b).includes('viewInstance'),
    { version: parsed20b?.version ?? null, keys: parsed20b === null ? null : Object.keys(parsed20b).sort() },
  );
  check(
    'E20-09 V1 保护（三）：界面明确披露"组内标签不跨页面恢复"，不是静默保存',
    dom.advancedChip === true && /组内标签/.test(dom.advancedTitle ?? ''),
    { chip: dom.advancedChip, title: dom.advancedTitle },
  );
  check(
    'E20-10 两个槽分别指向"可见格的活动标签"与"休眠格的文档"（槽位由计划给出，不按位置猜）',
    (() => {
      const paths = (parsed20b?.tabs ?? []).map((tab) => tab.path);
      const focusedGroup = state.groups[state.focusedGroupId];
      const activeDocId = state.viewInstances[focusedGroup?.activeViewInstanceId ?? '']?.docId ?? null;
      const activeIndex = activeDocId === null ? -1 : paths.indexOf(pathOfDocId(activeDocId));
      const alphaIndex = paths.indexOf('alpha.md');
      return (
        activeIndex >= 0 &&
        alphaIndex >= 0 &&
        parsed20b?.panes?.primary?.tabIndex === activeIndex &&
        parsed20b?.panes?.secondary?.tabIndex === alphaIndex
      );
    })(),
    {
      panes: parsed20b?.panes ?? null,
      paths: (parsed20b?.tabs ?? []).map((tab) => tab.path),
      focused: state.groups[state.focusedGroupId]?.activeViewInstanceId ?? null,
    },
  );

  /*
   * 刷新：没有任何一份文档凭空消失。
   *
   * 注意刷新后**不要**再点「真实文件」——启动就会自己连 Host 并跑恢复，中途点模式
   * 按钮会把恢复变成 `mode-changed` 中断（第一次跑就是这样只回来一份文档）。
   */
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, '刷新后窗格');
  await sleep(4500);
  const afterReload20 = await lifecycle(t);
  const afterReloadDom = await domTabs(t);
  const docIdsAfter = afterReload20.tabs.map((tab) => tab.docId).sort();
  fact('e20Reload', {
    mode: afterReload20.mode,
    report: afterReload20.report,
    notice: afterReload20.notice,
    docIdsBefore,
    docIdsAfter,
    panes: afterReloadDom.panes.map((pane) => ({ group: pane.group, tabs: pane.tabs.map((tab) => tab.title) })),
    docbar: afterReloadDom.docbar,
  });
  check(
    'E20-11 刷新后文档记录一份不少（组内标签的成员关系不恢复，但文档都还在「已打开文档」里）',
    docIdsAfter.join('|') === docIdsBefore.join('|'),
    { docIdsBefore, docIdsAfter },
  );

  await clickAt(t.tab, `document.querySelector('.docbar button')`, '「已打开文档」（刷新后）');
  await sleep(700);
  const menuAfter = await domDocMenu(t);
  fact('e20MenuAfter', menuAfter);
  check(
    'E20-12 刷新后「已打开文档」列出恢复出来的全部文档',
    menuAfter !== null && menuAfter.rows.length === docIdsBefore.length,
    { rows: menuAfter?.rows ?? null, expected: docIdsBefore.length },
  );

  const shot20 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '04-e20-reactivated-and-v1-guard.png'), Buffer.from(shot20.data, 'base64'));
} catch (error) {
  exitCode = 1;
  console.error('\n!! 证据脚本中断：', error?.stack ?? error);
  report.error = String(error?.stack ?? error);
} finally {
  /* 汇总 */
  const names = Object.keys(report.checks);
  const failed = names.filter((name) => report.checks[name] === false);
  const summary = {
    total: names.length,
    pass: names.length - failed.length,
    fail: failed.length,
    failed,
  };
  report.summary = summary;
  writeFileSync(join(HERE, 'report-b4r4-01.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log('\n=== 汇总 ===', JSON.stringify(summary));
  if (failed.length > 0) exitCode = 1;

  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  /* 只清理无头 Chrome 的临时用户目录与锁，保留夹具文件便于人工核对 */
  try {
    for (const entry of readdirSync(BASE)) {
      if (entry.startsWith('chrome-profile-')) rmSync(join(BASE, entry), { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
  process.exit(exitCode);
}
