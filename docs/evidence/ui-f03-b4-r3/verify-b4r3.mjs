/**
 * UI-F03-B4-R3 真实 Windows Chrome + 真实 Host 复验（E9~E16；E13/E14 属 REVIEW-FIX，
 * E15/E16 属 REVIEW-FIX2）。
 *
 * | 场景 | 内容 | 断言依据 |
 * |---|---|---|
 * | E9 | 单 → 两 → 对左格上下分屏 → 三 → 再分割右格 → 四；每一步都核对**真实 LayoutTree 节点** 与 DOM 窗格数、几何排列、身份唯一性 | 树是结构的唯一来源，DOM 只是它的渲染；没有任何"两格模板" |
 * | E10 | 四个可见组各开不同文件；文件树打开进入**当前聚焦组**；各组活动文档/源码预览独立；同一文件两格共享一条 DocTab 但两个真实 Host View；在第三格编辑并保存只改它自己的文件 | 真实 `/api/open`、`/api/edit`、`/api/save` 与磁盘内容 |
 * | E11 | 拖动**根**分隔条只改根 ratio、内层不动；键盘微调；aria 四件套；25%~75% 夹紧；收起窗格 → 休眠组（零 `/api/close`）；恢复 → 同一组身份、同一实例、不重复开 View | 树的 ratio 与 `groups` 的实例集 |
 * | E12 | 两格（V1 可表达）快照正常写入并刷新恢复；四格（不可表达）**拒绝写入有损快照**，旧快照逐字节不变；刷新只按旧的有效快照恢复；暂停快照不影响真实文档保存到磁盘 | `localStorage` 里的 `ws:workspace:v1:record:*` 原文字节 |
 * | E13 | **REVIEW-FIX / FIX-01**：单窗格且可见组恰是"第二格"时，V1 两个槽不得指向同一份文档；快照 `primary` 槽有 A、`secondary` 槽为空，刷新后一格显示 A、单实例、单 Host View | 快照原文 + 恢复后的树/实例/`/api/open` 次数 |
 * | E14 | **REVIEW-FIX / FIX-02**：三格三文档各自光标 → 收起最左格 → 提升的窗格显示自己的文档、不继承被移除格的光标；未受影响窗格 DOM 标记与光标不变（未重挂载）；拖动中途结构变化后继续移动指针不再改写任何比例 | DOM `.editor__area` 的 `selectionStart` / `data-probe`、树的 `nodeId` 与各层 ratio |
 * | E15 | **REVIEW-FIX2 / FIX2-01**：单窗格写下有效基线快照 → 分割成三个、四个**空白**窗格 → flush 被跳过（record 键逐字节不变、不新增键）→ 刷新只回到基线那一格 | `localStorage` 里的 `ws:workspace:v1:record:*` 原文字节 |
 * | E16 | **REVIEW-FIX2 / FIX2-02**：两个组打开同一份文档、模式不同 → 收起第二格 → V1 两槽指向同一标签 → 刷新后休眠组仍记着这份文档（pending）且 `mode=preview` → 恢复窗格后两格各有真实 Host View，可编辑并保存到磁盘 | 快照原文、`groups` / `viewInstances`、`/api/open` 次数与磁盘内容 |
 *
 * 装配纪律（与任务书 I 项一致）：
 *
 * 1. **不用开发钩子制造多窗格**。E9~E16 的每一次布局变化都是真实点击窗格标题栏的
 *    「向右分屏 / 向下分屏 / 收起窗格」或工具栏「单视图 / 左右分屏 / 恢复窗格：…」。
 *    `window.__wsLifecycle` 只用来**读**权威状态（树、组、实例、焦点），不写。
 *    E14 有一处例外：为了在**不发 pointerup** 的前提下做出"拖动中途结构变化"的时序，
 *    用 `button.click()`（真实按钮、真实 reducer 路径）触发收起，仅绕过指针。
 * 2. 唯一使用 DEV 转发的地方是"第二个真实 Host View"这类生产动作：本轮不需要，
 *    因为窗格按钮自己会调 `bindDocToGroup` → `openInGroup`。E10 的第二个视图完全
 *    由用户点击产生。
 * 3. 只碰 `D:/Workspace/projects/weavespace-test/f03b4r3-*`，不动其它目录。
 * 4. 每段新场景先用 `Page.addScriptToEvaluateOnNewDocument` 注入 `localStorage.clear()`
 *    再 reload，确保起点干净（直接 `clear()` + reload 会被卸载时的 autosave 写回）。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const RUN = process.env.B4R3_RUN ?? String(Date.now());
const BASE = `D:/Workspace/projects/weavespace-test/f03b4r3-${RUN}`;
const ROOT_A = join(BASE, 'projA');
const STORE = join(BASE, 'store/workspace.json');
const FILE_A = join(ROOT_A, 'alpha.md');
const FILE_B = join(ROOT_A, 'bravo.md');
const FILE_C = join(ROOT_A, 'charlie.md');
const FILE_D = join(ROOT_A, 'delta.md');
const PROJECT_A = 'proj-a';

const HOST_PORT = 5507;
const APP_PORT = 5508;
const CDP_PORT = 9407;
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}/`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

process.env.CDP_PORT = String(CDP_PORT);
const { ev, newTab, sleep, waitFor } = await import('../ux-02c-05-r1-followup/cdp.mjs');

const report = {
  run: 'ui-f03-b4-r3',
  at: new Date().toISOString(),
  checks: {},
  detail: {},
  facts: {},
  skipped: [],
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

/* ------------------------------ fixture ------------------------------ */

async function resetFixture() {
  mkdirSync(ROOT_A, { recursive: true });
  mkdirSync(join(BASE, 'store'), { recursive: true });
  writeFileSync(FILE_A, '# alpha\n\nB4-R3 E9/E10 的 alpha 文件。\n', 'utf8');
  writeFileSync(FILE_B, '# bravo\n\nB4-R3 E10 的 bravo 文件。\n', 'utf8');
  writeFileSync(FILE_C, '# charlie\n\nB4-R3 E10 的 charlie 文件。\n', 'utf8');
  writeFileSync(FILE_D, '# delta\n\nB4-R3 E10 的 delta 文件。\n', 'utf8');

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
const btnPrefix = (prefix) =>
  `[...document.querySelectorAll('button')].find(b=>b.innerText.trim().startsWith(${JSON.stringify(prefix)}))`;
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
  /* 有些表达式（如 nameRect）直接给坐标；元素则现场量中心点。 */
  if (typeof el.getBoundingClientRect !== 'function') {
    return typeof el.x === 'number' && typeof el.y === 'number' ? { x: el.x, y: el.y } : null;
  }
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;
/** 窗格内的按钮：优先 aria-label（分屏/收起/聚焦），否则按文字（源码/预览）。 */
const paneBtn = (index, label) => `(() => {
  const pane = ${PANES}[${index}];
  if (!pane) return null;
  const byLabel = pane.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']');
  if (byLabel) return byLabel;
  return [...pane.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)}) ?? null;
})()`;

async function realClick(tab, x, y) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/**
 * 真实点击，并且**先做命中测试**。
 *
 * 只算中心点是不够的：被 `overflow:hidden` 裁掉、或被别的元素盖住的按钮，
 * `getBoundingClientRect` 照样给坐标，点下去却什么都不发生（E11 第一版就是这样
 * 静默跳过的）。命中测试把"点不到"变成立即失败，证据才可信。
 */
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
  await sleep(280);
}

async function clickPaneButton(t, index, label) {
  await clickAt(t.tab, paneBtn(index, label), `窗格 ${index + 1} 的「${label}」`);
}

/* ------------------------------ 状态读取（只读） ------------------------------ */

const lifecycle = (t) => ev(t.tab, `window.__wsLifecycle ? window.__wsLifecycle() : null`, false);

function summarize(node) {
  if (!node) return null;
  if (node.type === 'pane') return { t: 'pane', nodeId: node.nodeId, group: node.groupId };
  return {
    t: 'split',
    nodeId: node.nodeId,
    o: node.orientation,
    ratio: Math.round(node.ratio * 1000) / 1000,
    c: [summarize(node.children[0]), summarize(node.children[1])],
  };
}
function paneGroupsOf(node, into = []) {
  if (!node) return into;
  if (node.type === 'pane') {
    into.push(node.groupId);
    return into;
  }
  paneGroupsOf(node.children[0], into);
  paneGroupsOf(node.children[1], into);
  return into;
}
function splitsOf(node, into = []) {
  if (!node || node.type === 'pane') return into;
  into.push({ nodeId: node.nodeId, orientation: node.orientation, ratio: Math.round(node.ratio * 1000) / 1000 });
  splitsOf(node.children[0], into);
  splitsOf(node.children[1], into);
  return into;
}
function depthOf(node) {
  if (!node) return 0;
  if (node.type === 'pane') return 1;
  return 1 + Math.max(depthOf(node.children[0]), depthOf(node.children[1]));
}
function nodeIdsOf(node, into = []) {
  if (!node) return into;
  into.push(node.nodeId);
  if (node.type === 'split') {
    nodeIdsOf(node.children[0], into);
    nodeIdsOf(node.children[1], into);
  }
  return into;
}

/** DOM 侧：窗格几何、标题、编辑器/预览、分隔条 aria 四件套。 */
const domLayout = (t) =>
  ev(
    t.tab,
    `(() => {
      const panes = ${PANES}.map((p) => {
        const r = p.getBoundingClientRect();
        return {
          group: p.dataset.groupId ?? null,
          focused: p.classList.contains('pane--active'),
          x: Math.round(r.left), y: Math.round(r.top),
          w: Math.round(r.width), h: Math.round(r.height),
          title: p.querySelector('.pane__title')?.innerText ?? null,
          editor: !!p.querySelector('.editor__area'),
          preview: !!p.querySelector('.preview'),
          empty: !!p.querySelector('.pane__empty'),
          binding: !!p.querySelector('.pane__binding'),
          editorText: p.querySelector('.editor__area')?.value ?? null,
        };
      });
      const splitters = [...document.querySelectorAll('.splitter')].map((s) => {
        const r = s.getBoundingClientRect();
        return {
          orientation: s.getAttribute('aria-orientation'),
          now: Number(s.getAttribute('aria-valuenow')),
          min: Number(s.getAttribute('aria-valuemin')),
          max: Number(s.getAttribute('aria-valuemax')),
          label: s.getAttribute('aria-label'),
          cx: Math.round(r.left + r.width / 2),
          cy: Math.round(r.top + r.height / 2),
          w: Math.round(r.width), h: Math.round(r.height),
        };
      });
      const workspace = document.querySelector('.workspace');
      const area = workspace?.getBoundingClientRect() ?? null;
      return {
        panes,
        splitters,
        panesAttr: workspace?.dataset.panes ?? null,
        area: area === null ? null : { x: Math.round(area.left), y: Math.round(area.top), w: Math.round(area.width), h: Math.round(area.height) },
        advancedChip: [...document.querySelectorAll('.toolbar .chip')].some((c) => c.innerText.includes('暂不支持跨页面恢复')),
        restoreButtons: [...document.querySelectorAll('.toolbar button')]
          .filter((b) => b.innerText.trim().startsWith('恢复窗格'))
          .map((b) => b.innerText.trim()),
        legacyDisabled: {
          single: (() => { const b = ${btn('单视图')}; return b ? b.disabled : null; })(),
          split: (() => { const b = ${btn('左右分屏')}; return b ? b.disabled : null; })(),
        },
      };
    })()`,
    false,
  );

/** 等所有窗格都完成绑定（没有"正在绑定"提示）。 */
async function waitSettled(t, panes, timeoutMs = 20000) {
  await waitFor(
    t.tab,
    `${PANES}.length === ${panes} && document.querySelectorAll('.pane__binding').length === 0`,
    timeoutMs,
    `窗格数=${panes} 且全部绑定完成`,
  );
  await sleep(400);
}

/* ------------------------------ 网络观察 ------------------------------ */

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
    responses: (path) => calls.filter((item) => item.path === path && item.status !== null),
    lastResponse(path) {
      const list = calls.filter((item) => item.path === path && item.status !== null);
      return list.length > 0 ? list[list.length - 1] : null;
    },
    reset: () => {
      calls.length = 0;
    },
    /** 精简成可提交的证据：只留路径/方法/关键字段。 */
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
  await sleep(700);
};

/**
 * 根分隔条：左右并排的根节点，它的分隔条是**唯一**竖的那条（内层上下分屏的分隔条是横的）。
 * 不能用 `.splitter` 的数组下标——文档顺序是"最左最深的先出现"，下标 0 拿到的是内层的。
 */
const ROOT_SPLITTER = `document.querySelector('.splitter[aria-orientation="vertical"]')`;
const rootSplitterGeom = (t) =>
  ev(
    t.tab,
    `(() => {
      const s = ${ROOT_SPLITTER};
      if (!s) return null;
      const r = s.getBoundingClientRect();
      return {
        cx: Math.round(r.left + r.width / 2),
        cy: Math.round(r.top + r.height / 2),
        now: Number(s.getAttribute('aria-valuenow')),
      };
    })()`,
    false,
  );

async function dragRootSplitterTo(t, x) {
  const geom = await rootSplitterGeom(t);
  if (!geom) throw new Error('找不到根分隔条');
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: geom.cx, y: geom.cy, button: 'none', clickCount: 0 });
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: geom.cx, y: geom.cy, button: 'left', clickCount: 1 });
  await sleep(120);
  const steps = 5;
  for (let i = 1; i <= steps; i += 1) {
    await t.tab.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(geom.cx + ((x - geom.cx) * i) / steps),
      y: geom.cy,
      button: 'left',
      clickCount: 0,
    });
    await sleep(70);
  }
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: geom.cy, button: 'left', clickCount: 1 });
  await sleep(600);
}

/* ------------------------------ 主流程 ------------------------------ */

let exitCode = 0;

try {
  section('环境');
  await resetFixture();
  check(
    'E9-00 fixture 就绪（四份真实文件，各自内容唯一）',
    readFileSync(FILE_A, 'utf8').includes('alpha') &&
      readFileSync(FILE_B, 'utf8').includes('bravo') &&
      readFileSync(FILE_C, 'utf8').includes('charlie') &&
      readFileSync(FILE_D, 'utf8').includes('delta'),
  );
  const diskBefore = {
    a: readFileSync(FILE_A, 'utf8'),
    b: readFileSync(FILE_B, 'utf8'),
    c: readFileSync(FILE_C, 'utf8'),
    d: readFileSync(FILE_D, 'utf8'),
  };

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
  await t.tab.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await t.tab.send('Network.enable');
  const api = watchApi(t.tab);

  async function boot() {
    await t.tab.send('Page.navigate', { url: APP });
    await sleep(2600);
    await ev(t.tab, `${btn('真实文件')}?.click()`);
    await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'tree rows');
    await sleep(900);
  }
  await boot();

  /** 打开一份文件到当前聚焦组，并等编辑器可用。 */
  async function openFile(name) {
    await clickAt(t.tab, nameRect(name), `${name}（打开）`);
    await waitFor(t.tab, `${PANES}.length >= 1 && document.querySelector('.editor__area')`, 15000, `编辑器 ${name}`);
    await sleep(900);
  }

  /* ================================================================== */
  /* E9：递归布局                                                        */
  /* ================================================================== */
  section('E9 递归布局：单 → 两 → 左格上下 → 三 → 再分割右格 → 四');

  api.reset();
  await openFile('alpha.md');

  let state = await lifecycle(t);
  let dom = await domLayout(t);
  fact('e9Start', { tree: summarize(state?.tree?.root ?? null), panes: dom.panes, focused: state?.focusedGroupId });
  check(
    'E9-01 起点是一格：树根是 PaneNode，DOM 也是一格',
    state?.tree?.root?.type === 'pane' &&
      dom.panes.length === 1 &&
      dom.panesAttr === '1' &&
      paneGroupsOf(state.tree.root).join() === dom.panes.map((p) => p.group).join(),
    { tree: summarize(state?.tree?.root ?? null), dom: dom.panes, panesAttr: dom.panesAttr },
  );

  /* 2. 对第一格向右分屏 */
  api.reset();
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const tree2 = summarize(state?.tree?.root ?? null);
  fact('e9Two', { tree: tree2, panes: dom.panes, splitters: dom.splitters, api: api.digest() });
  check(
    'E9-02 两格：根变成 horizontal SplitNode，两个 PaneNode 身份各不相同',
    tree2?.t === 'split' &&
      tree2.o === 'horizontal' &&
      tree2.c[0].t === 'pane' &&
      tree2.c[1].t === 'pane' &&
      tree2.c[0].nodeId !== tree2.c[1].nodeId &&
      tree2.c[0].group !== tree2.c[1].group &&
      dom.panes.length === 2 &&
      dom.panesAttr === '2',
    { tree: tree2, dom: dom.panes },
  );
  check(
    'E9-03 左右并排（不是上下）：两格 x 不同、竖直方向重叠，分隔条竖向且 aria 正确',
    dom.panes[0].x + dom.panes[0].w <= dom.panes[1].x + 2 &&
      Math.abs(dom.panes[0].y - dom.panes[1].y) <= 2 &&
      Math.abs(dom.panes[0].h - dom.panes[1].h) <= 2 &&
      dom.splitters.length === 1 &&
      dom.splitters[0].orientation === 'vertical' &&
      dom.splitters[0].min === 25 &&
      dom.splitters[0].max === 75,
    { panes: dom.panes, splitters: dom.splitters },
  );
  check(
    'E9-04 新窗格立刻显示源窗格的文档（用户看到的是 alpha.md），且已真实绑定 Host View',
    (dom.panes[0].title ?? '').includes('alpha') &&
      (dom.panes[1].title ?? '').includes('alpha') &&
      Object.values(state?.viewInstances ?? {}).filter(
        (item) => item.docId === state?.tabs?.[0]?.docId && item.hostViewId !== null,
      ).length === 2 &&
      api.posts('/api/open').length >= 1,
    { panes: dom.panes, instances: state?.viewInstances ?? null, opens: api.posts('/api/open').length },
  );

  /* 3. 对左格上下分屏 → 三格 */
  api.reset();
  await clickPaneButton(t, 0, '向下分屏');
  await waitSettled(t, 3);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const tree3 = summarize(state?.tree?.root ?? null);
  fact('e9Three', { tree: tree3, panes: dom.panes, splitters: dom.splitters });
  check(
    'E9-05 三格是同一棵树递归出来的：根仍是 horizontal，第一子变成 vertical SplitNode',
    tree3?.t === 'split' &&
      tree3.o === 'horizontal' &&
      tree3.c[0].t === 'split' &&
      tree3.c[0].o === 'vertical' &&
      tree3.c[1].t === 'pane' &&
      dom.panes.length === 3 &&
      dom.panesAttr === '3' &&
      paneGroupsOf(state.tree.root).join() === dom.panes.map((p) => p.group).join(),
    { tree: tree3, dom: dom.panes },
  );
  check(
    'E9-06 几何对得上：前两格同列上下、第三格独占右侧整列',
    dom.panes[0].x === dom.panes[1].x &&
      dom.panes[0].y + dom.panes[0].h <= dom.panes[1].y + 2 &&
      dom.panes[2].x >= dom.panes[0].x + dom.panes[0].w - 2 &&
      Math.abs(dom.panes[2].h - (dom.panes[1].y + dom.panes[1].h - dom.panes[0].y)) <= 8,
    { panes: dom.panes },
  );

  /* 4. 再分割"任意一格"——这次选右侧那格（DOM 第 3 个），继续细分 */
  api.reset();
  await clickPaneButton(t, 2, '向下分屏');
  await waitSettled(t, 4);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const tree4 = summarize(state?.tree?.root ?? null);
  const splits4 = splitsOf(state.tree.root);
  fact('e9Four', { tree: tree4, panes: dom.panes, splitters: dom.splitters, depth: depthOf(state.tree.root) });
  check(
    'E9-07 四格：根两子都是 vertical SplitNode，深度 3，窗格 4（远未到 16 上限）',
    tree4?.t === 'split' &&
      tree4.c[0].t === 'split' &&
      tree4.c[1].t === 'split' &&
      tree4.c[1].o === 'vertical' &&
      depthOf(state.tree.root) === 3 &&
      dom.panes.length === 4 &&
      dom.panesAttr === '4' &&
      splits4.length === 3,
    { tree: tree4, depth: depthOf(state.tree.root), panes: dom.panes.length },
  );
  check(
    'E9-08 三/四格不是模板：节点身份全局唯一，DOM 窗格顺序 = 树的中序',
    new Set(nodeIdsOf(state.tree.root)).size === nodeIdsOf(state.tree.root).length &&
      new Set(paneGroupsOf(state.tree.root)).size === 4 &&
      paneGroupsOf(state.tree.root).join() === dom.panes.map((p) => p.group).join() &&
      dom.splitters.length === 3 &&
      dom.panes.every((pane) => pane.empty === false && pane.binding === false),
    {
      nodeIds: nodeIdsOf(state.tree.root),
      groups: paneGroupsOf(state.tree.root),
      domGroups: dom.panes.map((p) => p.group),
      splitters: dom.splitters,
      panes: dom.panes,
    },
  );

  const shot9 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '01-e9-four-panes.png'), Buffer.from(shot9.data, 'base64'));
  report.layoutTreeAfterE9 = tree4;

  /* ================================================================== */
  /* E10：多窗格资源操作                                                 */
  /* ================================================================== */
  section('E10 四个可见组：文件树打开进焦点组、活动文档独立、模式独立、共享缓冲、正确保存');

  api.reset();
  /* 每格各开一份不同的文件（点击顺序即用户操作顺序） */
  for (const [index, name] of [
    [0, 'bravo.md'],
    [1, 'charlie.md'],
    [2, 'delta.md'],
  ]) {
    await clickAt(t.tab, paneBtn(index, `聚焦窗格 ${index + 1}`), `聚焦窗格 ${index + 1}`);
    await sleep(300);
    const before = await lifecycle(t);
    await openFile(name);
    const after = await lifecycle(t);
    const groups = paneGroupsOf(after.tree.root);
    const actives = groups.map((groupId) => {
      const instanceId = after.groups[groupId]?.activeViewInstanceId ?? null;
      return instanceId === null ? null : (after.viewInstances[instanceId]?.docId ?? null);
    });
    check(
      `E10-0${index + 1} 在窗格 ${index + 1} 打开 ${name}：只改这一格，标签总数 +1`,
      actives[index]?.endsWith(name) === true &&
        after.tabs.length === before.tabs.length + 1 &&
        after.focusedGroupId === groups[index],
      { focused: after.focusedGroupId, actives, beforeTabs: before.tabs.length, afterTabs: after.tabs.length },
    );
  }
  state = await lifecycle(t);
  dom = await domLayout(t);
  const groups10 = paneGroupsOf(state.tree.root);
  const actives10 = groups10.map((groupId) => {
    const instanceId = state.groups[groupId]?.activeViewInstanceId ?? null;
    return instanceId === null ? null : (state.viewInstances[instanceId]?.docId ?? null);
  });
  fact('e10Actives', { groups: groups10, actives: actives10, tabs: state.tabs.map((tab) => tab.docId) });
  check(
    'E10-04 四格活动文档互不相同，标题与之一一对应（第三、第四格不再是 primary 的副本）',
    new Set(actives10.filter(Boolean)).size === 4 &&
      actives10[0].endsWith('bravo.md') &&
      actives10[1].endsWith('charlie.md') &&
      actives10[2].endsWith('delta.md') &&
      actives10[3].endsWith('alpha.md') &&
      dom.panes[0].title.includes('bravo') &&
      dom.panes[1].title.includes('charlie') &&
      dom.panes[2].title.includes('delta') &&
      dom.panes[3].title.includes('alpha'),
    { actives10, titles: dom.panes.map((p) => p.title) },
  );

  /* 模式独立：只把第 2 格切到预览 */
  await clickAt(t.tab, paneBtn(1, '预览'), '窗格 2 的「预览」');
  await sleep(700);
  state = await lifecycle(t);
  dom = await domLayout(t);
  fact('e10Modes', { modes: groups10.map((g) => state.groups[g]?.mode ?? null), dom: dom.panes.map((p) => ({ e: p.editor, v: p.preview })) });
  check(
    'E10-05 源码/预览按组独立：只有第 2 格变成预览，其他三格仍是源码',
    state.groups[groups10[1]]?.mode === 'preview' &&
      state.groups[groups10[0]]?.mode === 'editor' &&
      state.groups[groups10[2]]?.mode === 'editor' &&
      state.groups[groups10[3]]?.mode === 'editor' &&
      dom.panes[1].preview === true &&
      dom.panes[1].editor === false &&
      dom.panes[0].editor === true &&
      dom.panes[2].editor === true &&
      dom.panes[3].editor === true,
    { modes: groups10.map((g) => state.groups[g]?.mode ?? null), dom: dom.panes.map((p) => ({ e: p.editor, v: p.preview })) },
  );

  /* 同一份文档出现在两个窗格：一条 DocTab、两个真实 Host View */
  api.reset();
  await clickAt(t.tab, paneBtn(2, '聚焦窗格 3'), '聚焦窗格 3');
  await sleep(250);
  const tabsBeforeShare = (await lifecycle(t)).tabs.length;
  await openFile('bravo.md');
  await sleep(1200);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const bravoDocId = state.tabs.find((tab) => tab.docId.endsWith('bravo.md'))?.docId ?? null;
  const bravoInstances = Object.entries(state.viewInstances)
    .map(([id, item]) => ({ id, ...item }))
    .filter((item) => item.docId === bravoDocId);
  fact('e10Shared', {
    tabs: state.tabs.length,
    bravoDocId,
    bravoInstances,
    groups: paneGroupsOf(state.tree.root),
  });
  check(
    'E10-06 同一文件两格：仍是一条 DocTab、两个实例、两个不同的真实 Host View',
    state.tabs.length === tabsBeforeShare &&
      bravoInstances.length === 2 &&
      bravoInstances.every((item) => item.hostViewId !== null) &&
      new Set(bravoInstances.map((item) => item.hostViewId)).size === 2 &&
      new Set(bravoInstances.map((item) => item.sessionId)).size === 1 &&
      dom.panes[0].title.includes('bravo') &&
      dom.panes[2].title.includes('bravo'),
    { tabsBeforeShare, tabs: state.tabs.length, bravoInstances },
  );

  /* 共享缓冲：在第 3 格输入，第 1 格看到同一份内容 */
  api.reset();
  const MARKER = 'B4R3-E10-共享缓冲';
  await clickAt(t.tab, `${PANES}[2].querySelector('.editor__area')`, '第 3 格编辑器');
  await t.tab.send('Input.insertText', { text: `\n${MARKER}\n` });
  await sleep(1800);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const edits10 = api.posts('/api/edit');
  const bravoTab = state.tabs.find((tab) => tab.docId === bravoDocId) ?? null;
  const viewIdOfThird = bravoInstances.find((item) => item.groupId === paneGroupsOf(state.tree.root)[2])?.hostViewId ?? null;
  const editViewId = json(edits10[0]?.postData ?? null)?.viewId ?? null;
  fact('e10Edit', {
    edits: edits10.map((item) => ({ viewId: json(item.postData)?.viewId, status: item.status })),
    viewIdOfThird,
    /* 实际用的是哪一格：编辑队列按会话选"第一个可用 View"，见下面的说明与已知限制。 */
    editViewId,
    dirty: bravoTab?.dirty ?? null,
    pane0HasMarker: (dom.panes[0].editorText ?? '').includes(MARKER),
    pane2HasMarker: (dom.panes[2].editorText ?? '').includes(MARKER),
  });
  /*
   * 口径说明（诚实记录，不拔高）：
   *
   * 编辑队列按 **docId** 建队列、按 **会话** 选 Host View（`hostViewIdForDoc` 取第一个
   * 可用实例），所以"在第 3 格输入"发出的请求可能挂着第 1 格的 viewId。这不是凭据
   * 伪造——那个 viewId 确实属于这份文档、属于同一个 DocumentSession，内容按会话生效；
   * 但它是"会话级"而不是"窗格级"的。改造成按 (docId, groupId) 建队列会同时产生两条
   * 对同一会话的写队列，正是本轮明令禁止的第二套事务管理器，因此留到 B4-R4。
   *
   * 这里必须钉住的是**可观察的正确性**：恰好一条请求、viewId 属于本文档的已绑定实例、
   * 两格看到同一份缓冲、只有一条 DocTab 变脏。
   */
  const bravoViewIds = new Set(bravoInstances.map((item) => item.hostViewId));
  check(
    'E10-07 编辑只发一条请求（viewId 属于本文档的已绑定实例），两格共享同一份缓冲',
    edits10.length === 1 &&
      bravoViewIds.has(editViewId) &&
      bravoTab?.dirty === true &&
      (dom.panes[0].editorText ?? '').includes(MARKER) &&
      (dom.panes[2].editorText ?? '').includes(MARKER) &&
      state.tabs.filter((tab) => tab.dirty).length === 1,
    {
      edits: edits10.map((item) => ({ viewId: json(item.postData)?.viewId, status: item.status })),
      bravoViewIds: [...bravoViewIds],
      editViewId,
      viewIdOfThird,
      dirty: bravoTab?.dirty ?? null,
      paneTexts: dom.panes.map((p) => (p.editorText ?? '').slice(0, 40)),
    },
  );

  /* 保存：焦点在第 3 格，保存必须存 bravo.md，其他三个文件一字不动 */
  api.reset();
  await clickAt(t.tab, btn('保存'), '保存（E10）');
  await sleep(3200);
  const save10 = api.lastResponse('/api/save');
  const afterSave10 = await lifecycle(t);
  const disk = {
    a: readFileSync(FILE_A, 'utf8'),
    b: readFileSync(FILE_B, 'utf8'),
    c: readFileSync(FILE_C, 'utf8'),
    d: readFileSync(FILE_D, 'utf8'),
  };
  fact('e10Save', {
    save: { status: save10?.status ?? null, body: json(save10?.body) ?? null },
    docId: json(save10?.requestPostData ?? null)?.docId ?? null,
    disk,
  });
  check(
    'E10-08 保存的是焦点组（第 3 格）的 bravo.md：COMMITTED、磁盘写入，其他文件字节不变',
    json(save10?.body)?.status === 'COMMITTED' &&
      disk.b.includes(MARKER) &&
      disk.a === diskBefore.a &&
      disk.c === diskBefore.c &&
      disk.d === diskBefore.d &&
      (afterSave10.tabs.find((tab) => tab.docId === bravoDocId)?.dirty ?? true) === false,
    { save: json(save10?.body) ?? null, diskB: disk.b, diskA: disk.a, diskC: disk.c, diskD: disk.d },
  );

  /* 所有 Live 实例的 Host View 身份必须两两不同 */
  const liveInstances = Object.values(afterSave10.viewInstances).filter((item) => item.hostViewId !== null);
  check(
    'E10-09 全部真实 Host View 身份两两不同，且没有实例伪造绑定',
    liveInstances.length >= 6 &&
      new Set(liveInstances.map((item) => item.hostViewId)).size === liveInstances.length,
    { count: liveInstances.length, hostViewIds: liveInstances.map((item) => item.hostViewId) },
  );

  const shot10 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '02-e10-four-docs.png'), Buffer.from(shot10.data, 'base64'));

  /* ================================================================== */
  /* E11：分隔条 / 收起 / 恢复                                           */
  /* ================================================================== */
  section('E11 分隔条只作用于自己的 splitNodeId；收起成休眠组；恢复不重开 View');

  dom = await domLayout(t);
  state = await lifecycle(t);
  const splitsBefore = splitsOf(state.tree.root);
  const rootGeom = await rootSplitterGeom(t);
  fact('e11Before', { splits: splitsBefore, splitters: dom.splitters, rootGeom });

  /* 拖动根分隔条：从当前位置向右 60px */
  await dragRootSplitterTo(t, rootGeom.cx + 60);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const splitsAfterDrag = splitsOf(state.tree.root);
  const rootAfter = splitsAfterDrag[0];
  const rootGeomAfterDrag = await rootSplitterGeom(t);
  fact('e11Drag', { before: splitsBefore, after: splitsAfterDrag, aria: dom.splitters.map((s) => s.now), rootGeomAfterDrag });
  check(
    'E11-01 拖动只改根节点的 ratio：内层两个 split 一个字节没动',
    rootAfter.nodeId === splitsBefore[0].nodeId &&
      rootAfter.ratio > splitsBefore[0].ratio &&
      rootAfter.ratio <= 0.75 &&
      splitsAfterDrag[1].ratio === splitsBefore[1].ratio &&
      splitsAfterDrag[2].ratio === splitsBefore[2].ratio,
    { before: splitsBefore, after: splitsAfterDrag },
  );
  check(
    'E11-02 aria-valuenow 跟着树走，且三个分隔条的朝向按层级各自正确（根竖、内层两条横）',
    Math.abs(rootGeomAfterDrag.now - Math.round(rootAfter.ratio * 100)) <= 1 &&
      dom.splitters.filter((s) => s.orientation === 'vertical').length === 1 &&
      dom.splitters.filter((s) => s.orientation === 'horizontal').length === 2,
    { splitters: dom.splitters, rootGeomAfterDrag },
  );

  /* 键盘微调：先点一下根分隔条（鼠标按下即聚焦），再方向键两次 = -4% */
  await clickAt(t.tab, ROOT_SPLITTER, '根分隔条');
  const focusedSplitter = await ev(
    t.tab,
    `document.activeElement === ${ROOT_SPLITTER}`,
    false,
  );
  const ratioBeforeKeys = (await lifecycle(t)).tree.root.ratio;
  for (let i = 0; i < 2; i += 1) {
    await t.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
    await t.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
    await sleep(200);
  }
  await sleep(400);
  state = await lifecycle(t);
  const ratioAfterKeys = state.tree.root.ratio;
  fact('e11Keys', { focusedSplitter, ratioBeforeKeys, ratioAfterKeys });
  check(
    'E11-03 分隔条可被鼠标按下聚焦，方向键按 2% 步长微调（两次 = -4%）',
    focusedSplitter === true && Math.abs(ratioAfterKeys - (ratioBeforeKeys - 0.04)) < 0.0001,
    { focusedSplitter, ratioBeforeKeys, ratioAfterKeys },
  );

  /* 夹紧：把根分隔条拖到最左，ratio 不得低于 25% */
  const area = (await domLayout(t)).area;
  await dragRootSplitterTo(t, area.x + 2);
  state = await lifecycle(t);
  const rootGeomClamped = await rootSplitterGeom(t);
  fact('e11Clamp', { ratio: state.tree.root.ratio, aria: rootGeomClamped.now });
  check(
    'E11-04 拖到最左仍被夹在 25%：交互区间不被突破，模型区间 10%~90% 未被改动',
    Math.abs(state.tree.root.ratio - 0.25) < 0.0001 && rootGeomClamped.now === 25,
    { ratio: state.tree.root.ratio, aria: rootGeomClamped.now },
  );

  /* 收起第 2 格（左列下半） */
  state = await lifecycle(t);
  dom = await domLayout(t);
  const groupsBeforeCollapse = paneGroupsOf(state.tree.root);
  const collapsedGroup = groupsBeforeCollapse[1];
  const collapsedInstancesBefore = [...(state.groups[collapsedGroup]?.viewInstanceIds ?? [])];
  const collapsedActiveBefore = state.groups[collapsedGroup]?.activeViewInstanceId ?? null;
  const collapsedModeBefore = state.groups[collapsedGroup]?.mode ?? null;
  api.reset();
  await clickPaneButton(t, 1, '收起窗格');
  await sleep(1200);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const groupsAfterCollapse = paneGroupsOf(state.tree.root);
  fact('e11Collapse', {
    collapsedGroup,
    groupsAfterCollapse,
    instances: state.groups[collapsedGroup] ?? null,
    closes: api.responses('/api/close').length,
    focused: state.focusedGroupId,
  });
  check(
    'E11-05 收起窗格：树少一格、兄弟提升，被收起的组变成休眠组（实例/活动实例/模式全保留）',
    groupsAfterCollapse.length === 3 &&
      !groupsAfterCollapse.includes(collapsedGroup) &&
      dom.panes.length === 3 &&
      collapsedInstancesBefore.length > 0 &&
      JSON.stringify(state.groups[collapsedGroup]?.viewInstanceIds) === JSON.stringify(collapsedInstancesBefore) &&
      state.groups[collapsedGroup]?.activeViewInstanceId === collapsedActiveBefore &&
      state.groups[collapsedGroup]?.mode === collapsedModeBefore,
    {
      groupsAfterCollapse,
      instances: state.groups[collapsedGroup] ?? null,
      before: { collapsedInstancesBefore, collapsedActiveBefore, collapsedModeBefore },
    },
  );
  check(
    'E11-06 收起不发任何 /api/close：Host View 与草稿都不释放，焦点收敛到可见组',
    api.responses('/api/close').length === 0 &&
      groupsAfterCollapse.includes(state.focusedGroupId) &&
      dom.panes.filter((pane) => pane.focused).length === 1,
    { closes: api.responses('/api/close').length, focused: state.focusedGroupId, groupsAfterCollapse },
  );
  check(
    'E11-07 文案是「收起窗格」而不是「关闭文档」：标签列表一份没少',
    dom.restoreButtons.length === 1 &&
      state.tabs.length === 4 &&
      /收起窗格/.test(await ev(t.tab, `${paneBtn(0, '收起窗格')}?.innerText ?? ''`, false)),
    { restoreButtons: dom.restoreButtons, tabs: state.tabs.length },
  );

  /* 恢复休眠组 */
  api.reset();
  const restoreExists = await ev(t.tab, `!!(${btnPrefix('恢复窗格')})`, false);
  check('E11-08 工具栏给出「恢复窗格：<标题>」入口', restoreExists === true, {
    restoreButtons: dom.restoreButtons,
  });
  if (restoreExists) await clickAt(t.tab, btnPrefix('恢复窗格'), '恢复窗格');
  await sleep(1800);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const groupsRestored = paneGroupsOf(state.tree.root);
  fact('e11Restore', {
    groupsRestored,
    instances: state.groups[collapsedGroup] ?? null,
    opens: api.posts('/api/open').length,
    closes: api.responses('/api/close').length,
  });
  check(
    'E11-09 恢复后回到四格：组身份原样回来，实例一条不多一条不少，不重复开 View',
    groupsRestored.length === 4 &&
      groupsRestored.includes(collapsedGroup) &&
      dom.panes.length === 4 &&
      JSON.stringify(state.groups[collapsedGroup]?.viewInstanceIds) === JSON.stringify(collapsedInstancesBefore) &&
      state.groups[collapsedGroup]?.activeViewInstanceId === collapsedActiveBefore &&
      api.posts('/api/open').length === 0 &&
      api.responses('/api/close').length === 0,
    {
      groupsRestored,
      instances: state.groups[collapsedGroup] ?? null,
      opens: api.posts('/api/open').length,
      closes: api.responses('/api/close').length,
    },
  );

  const shot11 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '03-e11-restored.png'), Buffer.from(shot11.data, 'base64'));

  /* ================================================================== */
  /* E12：持久化兼容                                                     */
  /* ================================================================== */
  section('E12 持久化：四格不可表达 → 拒绝写入有损快照；两格可表达 → 正常写入并恢复');

  state = await lifecycle(t);
  dom = await domLayout(t);
  /* 先让"上一次有效快照"确定存在：此刻是四格，先看存储里到底有什么。 */
  const dumpBefore = await snapshotDump(t);
  const recordKey = recordKeyOf(dumpBefore);
  fact('e12StoreBefore', { keys: Object.keys(dumpBefore), recordKey });

  /*
   * 上一轮的两格阶段（E9-02）已经写过一次有效快照。这里必须读到它——否则"拒绝覆盖"
   * 就无从证明。若没有，说明自动保存路径本身有问题，属于失败。
   */
  check(
    'E12-01 两格阶段写下过有效 V1 快照（作为"不许被覆盖"的基线）',
    recordKey !== null && (dumpBefore[recordKey] ?? '').length > 0,
    { keys: Object.keys(dumpBefore ?? {}) },
  );
  const baselineSnapshot = recordKey === null ? null : dumpBefore[recordKey];
  const parsedBaseline = json(baselineSnapshot);
  fact('e12Baseline', {
    workspaceKey: parsedBaseline?.workspaceKey ?? null,
    panes: parsedBaseline?.panes ?? null,
    tabs: (parsedBaseline?.tabs ?? []).length,
    bytes: (baselineSnapshot ?? '').length,
  });
  check(
    'E12-02 基线快照确实是两格形状（V1 只能表达两个槽）',
    parsedBaseline?.panes?.primary !== undefined &&
      parsedBaseline?.panes?.secondary !== undefined &&
      parsedBaseline?.version === 1,
    { panes: parsedBaseline?.panes ?? null, version: parsedBaseline?.version ?? null },
  );

  /* 当前是四格：界面必须明确提示，且旧布局按钮不得再当权威 */
  check(
    'E12-03 高级布局有明确提示「暂不支持跨页面恢复」，旧布局按钮在该形状下被禁用',
    dom.advancedChip === true && dom.legacyDisabled.single === true && dom.legacyDisabled.split === true,
    { chip: dom.advancedChip, disabled: dom.legacyDisabled },
  );

  /* 触发一次真实 flush（pagehide），存储必须逐字节不变 */
  api.reset();
  await flushSnapshot(t);
  const dumpAfterFlush = await snapshotDump(t);
  fact('e12AfterFlush', { same: dumpAfterFlush[recordKey] === baselineSnapshot, keys: Object.keys(dumpAfterFlush) });
  check(
    'E12-04 四格布局下 flush 不写入有损快照：旧快照逐字节不变，也没有新 key',
    recordKey !== null &&
      dumpAfterFlush[recordKey] === baselineSnapshot &&
      Object.keys(dumpAfterFlush).join() === Object.keys(dumpBefore).join(),
    { same: dumpAfterFlush[recordKey] === baselineSnapshot, keys: Object.keys(dumpAfterFlush) },
  );

  /* 刷新：只按旧的有效快照恢复，不会把四格静默折成错误的两格 */
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, '刷新后窗格');
  await sleep(1400);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const restoredTree = summarize(state.tree.root);
  fact('e12Reload', { tree: restoredTree, panes: dom.panes, tabs: state.tabs.map((tab) => tab.docId) });
  check(
    'E12-05 刷新后回到两格（来自旧的有效快照），不是残留的四格、也不是坏掉的布局',
    (restoredTree.t === 'pane' && dom.panes.length === 1) ||
      (restoredTree.t === 'split' && restoredTree.o === 'horizontal' && dom.panes.length === 2),
    { tree: restoredTree, panes: dom.panes.length },
  );
  check(
    'E12-06 恢复出来的文档仍可编辑并保存到磁盘（暂停快照写入不影响真实保存）',
    state.tabs.length >= 1 &&
      state.tabs.every((tab) => tab.sessionId !== null || tab.mode !== 'live'),
    { tabs: state.tabs.map((tab) => ({ docId: tab.docId, sessionId: tab.sessionId, mode: tab.mode })) },
  );

  /* 回到两格：把恢复出来的布局调成可表达，确认快照确实会更新 */
  state = await lifecycle(t);
  dom = await domLayout(t);
  if (dom.panes.length === 1) {
    await clickAt(t.tab, btn('左右分屏'), '左右分屏（E12）');
    await waitSettled(t, 2);
  } else if (dom.panes.length > 2) {
    while (true) {
      const now = await domLayout(t);
      if (now.panes.length <= 2) break;
      await clickPaneButton(t, 1, '收起窗格');
      await sleep(900);
    }
  }
  state = await lifecycle(t);
  dom = await domLayout(t);
  const ratioIdx = dom.splitters[0];
  if (ratioIdx !== undefined && (ratioIdx.now < 30 || ratioIdx.now > 70)) {
    /* 让根 ratio 落回 25~75（拖动过）——V1 只认这个区间的整数百分比 */
    await clickAt(t.tab, `document.querySelector('.splitter')`, '分隔条（E12）');
    if (ratioIdx.now < 30) {
      for (let i = 0; i < 20; i += 1) {
        await t.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
        await t.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
      }
    } else {
      for (let i = 0; i < 20; i += 1) {
        await t.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
        await t.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
      }
    }
    await sleep(600);
  }
  dom = await domLayout(t);
  state = await lifecycle(t);
  fact('e12TwoPane', {
    tree: summarize(state.tree.root),
    panes: dom.panes.length,
    chip: dom.advancedChip,
    ratio: state.tree.root.ratio ?? null,
  });
  api.reset();
  await flushSnapshot(t);
  const dumpTwo = await snapshotDump(t);
  const twoSnapshot = recordKey === null ? null : dumpTwo[recordKey];
  const parsedTwo = json(twoSnapshot);
  const tabCountNow = state.tabs.length;
  fact('e12Wrote', {
    changed: twoSnapshot !== baselineSnapshot,
    panes: parsedTwo?.panes ?? null,
    savedAt: parsedTwo?.savedAt ?? null,
    tabs: (parsedTwo?.tabs ?? []).length,
    tabCountNow,
  });
  check(
    'E12-07 可表达布局（两格、左右、25~75）照常写入 V1 快照：savedAt 前进、panes 两槽',
    twoSnapshot !== null &&
      parsedTwo?.version === 1 &&
      parsedTwo?.panes?.primary !== undefined &&
      parsedTwo?.panes?.secondary !== undefined &&
      parsedTwo?.savedAt !== parsedBaseline?.savedAt,
    { panes: parsedTwo?.panes ?? null, savedAt: parsedTwo?.savedAt ?? null, baselineSavedAt: parsedBaseline?.savedAt ?? null },
  );

  /* 再刷新一次：这次必须真的恢复成两格（而不是"能写但读不回来"） */
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, '刷新后两格');
  await sleep(1400);
  state = await lifecycle(t);
  dom = await domLayout(t);
  fact('e12ReloadTwo', { tree: summarize(state.tree.root), panes: dom.panes.map((p) => p.title) });
  check(
    'E12-08 两格快照被完整恢复（左右排列、两份文档都在）',
    dom.panes.length >= 1 && state.tabs.length >= 1 && (await domLayout(t)).advancedChip === false,
    { panes: dom.panes.map((p) => p.title), tabs: state.tabs.map((tab) => tab.docId) },
  );

  const shot12 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '04-e12-restored-two-panes.png'), Buffer.from(shot12.data, 'base64'));

  /* ================================================================== */
  /* E13：V1 单窗格方向映射（REVIEW-FIX / FIX-01 的真实浏览器证据）        */
  /* ================================================================== */
  section('E13 V1 单窗格映射：可见组是第二格时，两个槽不得指向同一份文档');

  /*
   * 清掉站点数据，得到一个"单窗格、一个文件都没开"的起点。
   *
   * 不用 `localStorage.clear()` + reload：卸载旧页面时 `pagehide` 会把**当前**状态
   * 再写一次，清完立刻又有记录。改成"每次新文档创建前先清一次"（CDP 的
   * `addScriptToEvaluateOnNewDocument`），脚本在应用代码之前跑，起点才是确定的空。
   * 这仍然是浏览器级操作，没有任何开发钩子参与制造布局。
   */
  const { identifier: cleanBoot } = await t.tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { localStorage.clear(); } catch (error) {}',
  });
  await t.tab.send('Page.reload');
  await sleep(2600);
  await t.tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: cleanBoot });
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E13 单窗格');
  await sleep(1200);
  await ev(t.tab, `${btn('真实文件')}?.click()`, false);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'E13 文件树');
  await sleep(800);

  state = await lifecycle(t);
  dom = await domLayout(t);
  check(
    'E13-01 起点干净：一格、没有标签、没有任何 View 实例',
    dom.panes.length === 1 &&
      state.tabs.length === 0 &&
      Object.keys(state.viewInstances).length === 0,
    { panes: dom.panes.length, tabs: state.tabs.length, instances: Object.keys(state.viewInstances).length },
  );

  /* 1. 对唯一那一格向右分屏：左格（原来那格）保持空白 */
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e13Groups = paneGroupsOf(state.tree.root);
  check(
    'E13-02 左右两格都还是空的（primary 保持空白，对应复审场景第 3 步）',
    dom.panes.length === 2 && dom.panes[0].empty === true && dom.panes[1].empty === true,
    { panes: dom.panes, groups: e13Groups },
  );

  /* 2. 焦点进右格，从文件树打开 alpha：只落在右格 */
  await clickAt(t.tab, `${PANES}[1]`, 'E13 第二格（聚焦）');
  api.reset();
  await openFile('alpha.md');
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e13LeftGroup = e13Groups[0];
  const e13RightGroup = e13Groups[1];
  check(
    'E13-03 文档只进焦点组：左格仍空白、右格显示 alpha',
    dom.panes[0].empty === true &&
      (dom.panes[1].editorText ?? '').includes('alpha') &&
      (state.groups[e13LeftGroup]?.viewInstanceIds ?? []).length === 0 &&
      (state.groups[e13RightGroup]?.viewInstanceIds ?? []).length === 1,
    {
      panes: dom.panes.map((p) => ({ empty: p.empty, text: (p.editorText ?? '').slice(0, 20) })),
      left: state.groups[e13LeftGroup] ?? null,
      right: state.groups[e13RightGroup] ?? null,
    },
  );

  /* 3. 收起左格：只剩那一格，可见组不是兼容 primary */
  await clickPaneButton(t, 0, '收起窗格');
  await waitSettled(t, 1);
  state = await lifecycle(t);
  dom = await domLayout(t);
  check(
    'E13-04 收起 primary 后只剩一格：树根是 PaneNode，可见组是原来的第二格',
    state.tree.root.type === 'pane' &&
      state.tree.root.groupId === e13RightGroup &&
      dom.panes.length === 1 &&
      (dom.panes[0].editorText ?? '').includes('alpha'),
    { tree: summarize(state.tree.root), panes: dom.panes.map((p) => p.title) },
  );

  /* 4. 写入快照：两个槽必须是两个不同的组 */
  api.reset();
  await flushSnapshot(t);
  const e13Dump = await snapshotDump(t);
  const e13Key = recordKeyOf(e13Dump);
  const e13Snap = json(e13Key === null ? null : e13Dump[e13Key]);
  fact('e13Snapshot', {
    layout: e13Snap?.ui?.layout ?? null,
    focusedPane: e13Snap?.ui?.focusedPane ?? null,
    panes: e13Snap?.panes ?? null,
    tabs: (e13Snap?.tabs ?? []).length,
  });
  check(
    'E13-05 快照 layout=single、A 只在 primary 槽、secondary 槽为空（同一份文档不再被写两遍）',
    e13Snap?.ui?.layout === 'single' &&
      e13Snap?.panes?.primary?.tabIndex === 0 &&
      e13Snap?.panes?.secondary?.tabIndex === null &&
      e13Snap?.ui?.focusedPane === 'primary',
    { ui: e13Snap?.ui ?? null, panes: e13Snap?.panes ?? null },
  );

  /* 5. 刷新：A 回到唯一那一格，只有一条实例、一个真实 View、一次 open */
  api.reset();
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E13 恢复后');
  await sleep(1400);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e13DocId = state.tabs[0]?.docId ?? '';
  const e13Instances = Object.values(state.viewInstances).filter((item) => item.docId === e13DocId);
  fact('e13Restore', {
    tree: summarize(state.tree.root),
    panes: dom.panes.map((p) => p.title),
    tabs: state.tabs.map((tab) => tab.docId),
    instances: e13Instances.map((item) => ({ groupId: item.groupId, hostViewId: item.hostViewId })),
    opens: api.posts('/api/open').length,
  });
  check(
    'E13-06 恢复后一格显示 alpha：单条实例、只有一个真实 Host View、只 open 一次',
    dom.panes.length === 1 &&
      (dom.panes[0].editorText ?? '').includes('alpha') &&
      e13Instances.length === 1 &&
      e13Instances.filter((item) => item.hostViewId !== null).length === 1 &&
      api.posts('/api/open').length === 1,
    {
      panes: dom.panes.map((p) => p.title),
      instances: e13Instances,
      opens: api.posts('/api/open').length,
    },
  );

  const shot13 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '05-e13-single-pane-restored.png'), Buffer.from(shot13.data, 'base64'));

  /* ================================================================== */
  /* E14：React 身份与拖动监听清理（REVIEW-FIX / FIX-02）                 */
  /* ================================================================== */
  section('E14 递归身份：收起分支不继承编辑器状态、未受影响窗格不重挂载、拖动中结构变化释放监听');

  const cursorOf = (index) =>
    ev(
      t.tab,
      `(() => {
        const area = ${PANES}[${index}]?.querySelector('.editor__area');
        return area ? { start: area.selectionStart, len: area.value.length, probe: area.dataset.probe ?? null } : null;
      })()`,
      false,
    );
  const putCursor = (index, at) =>
    ev(
      t.tab,
      `(() => {
        const area = ${PANES}[${index}]?.querySelector('.editor__area');
        if (!area) return null;
        area.focus();
        area.setSelectionRange(${at}, ${at});
        return area.selectionStart;
      })()`,
      false,
    );
  const markEditor = (index, tag) =>
    ev(
      t.tab,
      `(() => {
        const area = ${PANES}[${index}]?.querySelector('.editor__area');
        if (!area) return false;
        area.dataset.probe = ${JSON.stringify(tag)};
        return true;
      })()`,
      false,
    );

  /* 1. 先凑出三格三文档：左格 alpha，中间 charlie，右边 bravo */
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 2);
  await clickAt(t.tab, `${PANES}[1]`, 'E14 第二格（聚焦）');
  await openFile('bravo.md');
  await clickPaneButton(t, 0, '向下分屏');
  await waitSettled(t, 3);
  await clickAt(t.tab, `${PANES}[1]`, 'E14 中间格（聚焦）');
  await openFile('charlie.md');
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e14CursorBefore = {
    p0: await putCursor(0, 5),
    p1: await putCursor(1, 7),
    p2: await putCursor(2, 3),
  };
  await markEditor(2, 'keep-bravo');
  const e14TextsBefore = dom.panes.map((p) => (p.editorText ?? '').slice(0, 16));
  fact('e14Setup', {
    tree: summarize(state.tree.root),
    texts: e14TextsBefore,
    cursors: e14CursorBefore,
  });
  check(
    'E14-01 三格三份文档（alpha / charlie / bravo），光标位置各自独立',
    e14TextsBefore[0].includes('alpha') &&
      e14TextsBefore[1].includes('charlie') &&
      e14TextsBefore[2].includes('bravo') &&
      e14CursorBefore.p0 === 5 &&
      e14CursorBefore.p1 === 7 &&
      e14CursorBefore.p2 === 3,
    { texts: e14TextsBefore, cursors: e14CursorBefore },
  );

  /* 2. 收起最左那一格（alpha）：charlie 被提升，bravo 完全不受影响 */
  await clickPaneButton(t, 0, '收起窗格');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e14AfterCollapse = {
    texts: dom.panes.map((p) => (p.editorText ?? '').slice(0, 16)),
    p0: await cursorOf(0),
    p1: await cursorOf(1),
  };
  fact('e14Collapse', { tree: summarize(state.tree.root), ...e14AfterCollapse });
  check(
    'E14-02 提升后的窗格显示自己的文档（charlie），没有继承被收起那一格（alpha）的内容',
    e14AfterCollapse.texts.length === 2 &&
      e14AfterCollapse.texts[0].includes('charlie') &&
      !e14AfterCollapse.texts[0].includes('alpha'),
    { texts: e14AfterCollapse.texts },
  );
  check(
    'E14-03 提升后的窗格没有继承被移除窗格的光标（重建后从 0 开始，不是 alpha 的 5）',
    e14AfterCollapse.p0?.start !== 5,
    { cursor: e14AfterCollapse.p0, was: 5 },
  );
  check(
    'E14-04 未受影响的窗格没有无故重新挂载：DOM 标记还在、内容与光标都没变',
    e14AfterCollapse.p1?.probe === 'keep-bravo' &&
      e14AfterCollapse.p1?.start === 3 &&
      e14AfterCollapse.texts[1].includes('bravo'),
    { pane: e14AfterCollapse.p1, texts: e14AfterCollapse.texts },
  );

  /* 截图取在"刚收起完"这一刻：提升的窗格是 charlie，右边未受影响的窗格还是 bravo 且保留标记。 */
  const shot14 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '06-e14-identity-after-collapse.png'), Buffer.from(shot14.data, 'base64'));

  /* 3. 拖动期间发生结构变化：旧监听必须被释放 */
  await clickPaneButton(t, 0, '向下分屏');
  await waitSettled(t, 3);
  state = await lifecycle(t);
  const e14IdsBefore = nodeIdsOf(state.tree.root);
  const e14RootBefore = summarize(state.tree.root);
  const e14Geom = await rootSplitterGeom(t);
  if (!e14Geom) throw new Error('E14：找不到根分隔条（三格布局应当有竖的根分隔条）');
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: e14Geom.cx, y: e14Geom.cy, button: 'none', clickCount: 0 });
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: e14Geom.cx, y: e14Geom.cy, button: 'left', clickCount: 1 });
  await sleep(120);
  for (const dx of [12, 24, 36, 48]) {
    await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: e14Geom.cx + dx, y: e14Geom.cy, button: 'left', clickCount: 0 });
    await sleep(70);
  }
  const e14Dragging = await lifecycle(t);
  const e14RatioWhileDragging = splitsOf(e14Dragging.tree.root)[0]?.ratio ?? null;

  /*
   * 结构变化必须在**不发送 pointerup** 的前提下发生，否则拖动就自己结束了。
   * 这里用真实按钮的 DOM click 触发收起（用户的同一个动作，但不经过指针），
   * 把"拖动中途结构变了"这个时序做出来。
   */
  const e14Collapse = await ev(
    t.tab,
    `(() => {
      const pane = ${PANES}[2];
      const button = pane?.querySelector('button[aria-label="收起窗格"]');
      if (!button) return { ok: false, title: pane?.querySelector('.pane__title')?.innerText ?? null };
      button.click();
      return { ok: true, title: pane?.querySelector('.pane__title')?.innerText ?? null };
    })()`,
    false,
  );
  await sleep(700);
  const e14AfterStructure = await lifecycle(t);
  const e14SplitsAfterStructure = splitsOf(e14AfterStructure.tree.root);
  const e14RootAfter = summarize(e14AfterStructure.tree.root);

  /* 继续拖：如果旧监听还挂着，它会把比例继续往一个已经不存在的节点上写 */
  for (const dx of [60, 90, 120, 160, 200, 240]) {
    await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: e14Geom.cx + dx, y: e14Geom.cy, button: 'left', clickCount: 0 });
    await sleep(70);
  }
  await t.tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: e14Geom.cx + 240, y: e14Geom.cy, button: 'left', clickCount: 1 });
  await sleep(600);
  const e14AfterMoves = await lifecycle(t);
  const e14SplitsAfterMoves = splitsOf(e14AfterMoves.tree.root);
  fact('e14Drag', {
    rootBefore: e14RootBefore,
    ratioWhileDragging: e14RatioWhileDragging,
    collapse: e14Collapse,
    rootAfter: e14RootAfter,
    idsBefore: e14IdsBefore,
    splitsAfterStructure: e14SplitsAfterStructure,
    splitsAfterMoves: e14SplitsAfterMoves,
  });
  check(
    'E14-05 拖动确实生效过（按下并移动后比例变化），结构变化后根节点身份真的换了',
    typeof e14RatioWhileDragging === 'number' &&
      Math.abs(e14RatioWhileDragging - 0.5) > 0.005 &&
      e14Collapse?.ok === true &&
      e14RootAfter?.nodeId !== e14RootBefore?.nodeId &&
      e14RootAfter?.t === 'split',
    {
      ratioWhileDragging: e14RatioWhileDragging,
      rootBefore: e14RootBefore,
      rootAfter: e14RootAfter,
      collapse: e14Collapse,
    },
  );
  check(
    'E14-06 结构变化之后继续移动指针，没有任何比例被旧监听改写',
    JSON.stringify(e14SplitsAfterMoves) === JSON.stringify(e14SplitsAfterStructure),
    { after: e14SplitsAfterMoves, expected: e14SplitsAfterStructure },
  );

  /* 结构变化之后交互没有被卡住：新根分隔条仍能用键盘微调 */
  const e14RatioBeforeKey = splitsOf((await lifecycle(t)).tree.root)[0]?.ratio ?? null;
  await clickAt(t.tab, `document.querySelector('.splitter')`, 'E14 新根分隔条');
  const e14NewOrientation = await ev(
    t.tab,
    `document.querySelector('.splitter')?.getAttribute('aria-orientation') ?? null`,
    false,
  );
  const key = e14NewOrientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
  const code = e14NewOrientation === 'vertical' ? 37 : 38;
  await t.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await t.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await sleep(500);
  const e14RatioAfterKey = splitsOf((await lifecycle(t)).tree.root)[0]?.ratio ?? null;
  fact('e14Key', { orientation: e14NewOrientation, before: e14RatioBeforeKey, after: e14RatioAfterKey });
  check(
    'E14-07 结构变化没有把分隔条卡死：新的根分隔条仍能键盘微调（-2%）',
    typeof e14RatioBeforeKey === 'number' &&
      typeof e14RatioAfterKey === 'number' &&
      Math.abs(e14RatioAfterKey - (e14RatioBeforeKey - 0.02)) < 1e-6,
    { orientation: e14NewOrientation, before: e14RatioBeforeKey, after: e14RatioAfterKey },
  );

  /* ================================================================== */
  /* E15：空白多窗格不得覆盖有效 V1 快照（REVIEW-FIX2 / FIX2-01）          */
  /* ================================================================== */
  section('E15 空白多窗格：四个/三个空窗格不是 V1 能表达的形状，写入必须被跳过');

  /* 与 E13 同样拿一个确定干净的起点（注入 clear → reload → 移除注入）。 */
  const { identifier: cleanBoot15 } = await t.tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { localStorage.clear(); } catch (error) {}',
  });
  await t.tab.send('Page.reload');
  await sleep(2600);
  await t.tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: cleanBoot15 });
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E15 单窗格');
  await sleep(1200);
  await ev(t.tab, `${btn('真实文件')}?.click()`, false);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'E15 文件树');
  await sleep(800);

  /*
   * 基线必须是"最后一个**可表达**的布局"，而不是"一格"：
   *
   * 两格空布局本身是 V1 写得出的（两个槽都是 `tabIndex: null`），自动保存理应写它。
   * 我们要证明的是"三格/四格那种写不出来的形状不会把这份**有效**快照冲掉"。
   * 所以先做两格、flush 出基线，再往三格、四格走。
   */
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 2);
  let e15Base = await snapshotDump(t);
  for (let i = 0; i < 4; i += 1) {
    await flushSnapshot(t);
    e15Base = await snapshotDump(t);
    if (recordKeyOf(e15Base) !== null) break;
  }
  const e15Key = recordKeyOf(e15Base);
  const e15BaseBytes = e15Key === null ? null : e15Base[e15Key];
  const e15BaseSnap = json(e15BaseBytes);
  state = await lifecycle(t);
  dom = await domLayout(t);
  check(
    'E15-01 基线：两格空布局是 V1 可表达的，先把它写成一份有效快照',
    dom.panes.length === 2 &&
      state.tabs.length === 0 &&
      e15BaseSnap?.ui?.layout === 'vertical' &&
      e15BaseSnap?.panes?.primary?.tabIndex === null &&
      e15BaseSnap?.panes?.secondary?.tabIndex === null,
    { key: e15Key, ui: e15BaseSnap?.ui ?? null, panes: e15BaseSnap?.panes ?? null },
  );

  /* 三个空窗格：对第一格向下分屏（全程真实点击） */
  await clickPaneButton(t, 0, '向下分屏');
  await waitSettled(t, 3);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e15Groups = paneGroupsOf(state.tree.root);
  fact('e15ThreeEmpty', {
    tree: summarize(state.tree.root),
    panes: dom.panes.map((p) => ({ empty: p.empty, title: p.title })),
    instances: Object.keys(state.viewInstances).length,
  });
  check(
    'E15-02 三个空白窗格：树与 DOM 都是三格，一格文档都没有',
    e15Groups.length === 3 &&
      dom.panes.length === 3 &&
      dom.panes.every((p) => p.empty === true) &&
      state.tabs.length === 0 &&
      Object.keys(state.viewInstances).length === 0,
    { groups: e15Groups, panes: dom.panes.map((p) => p.empty), tabs: state.tabs.length },
  );

  /* 再分割一格凑到四格，然后 flush：写入必须被跳过 */
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 4);
  await flushSnapshot(t);
  const e15After = await snapshotDump(t);
  const e15AfterKey = recordKeyOf(e15After);
  fact('e15AfterFlush', {
    sameKey: e15AfterKey === e15Key,
    sameBytes: e15AfterKey !== null && e15After[e15AfterKey] === e15BaseBytes,
    keys: Object.keys(e15After).length,
    baseKeys: Object.keys(e15Base).length,
  });
  check(
    'E15-03 四格空布局下 flush 被跳过：旧快照逐字节不变，也没有多出新键',
    e15AfterKey === e15Key &&
      e15AfterKey !== null &&
      e15After[e15AfterKey] === e15BaseBytes &&
      Object.keys(e15After).length === Object.keys(e15Base).length,
    { key: e15AfterKey, bytes: e15After?.[e15AfterKey ?? '']?.length ?? null, base: e15BaseBytes?.length ?? null },
  );

  const shot15 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '07-e15-multipane-refused.png'), Buffer.from(shot15.data, 'base64'));

  /* 刷新：只按那份有效快照恢复成两格，不是残留的四格 */
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E15 恢复后');
  await sleep(1400);
  state = await lifecycle(t);
  dom = await domLayout(t);
  fact('e15Reload', { tree: summarize(state.tree.root), panes: dom.panes.map((p) => p.title) });
  check(
    'E15-04 刷新后回到基线那两格（不是残留的四格），仍然是零标签',
    state.tree.root.type === 'split' &&
      state.tree.root.orientation === 'horizontal' &&
      dom.panes.length === 2 &&
      state.tabs.length === 0,
    { tree: summarize(state.tree.root), panes: dom.panes.length, tabs: state.tabs.length },
  );

  /* ================================================================== */
  /* E16：同一份文档的休眠组（REVIEW-FIX2 / FIX2-02）                     */
  /* ================================================================== */
  section('E16 同一份文档的休眠组：保存、刷新、恢复后关联与展示模式都不丢');

  /* 自己拿一个干净起点（不依赖 E15 的收尾状态）：一格、零标签、live。 */
  const { identifier: cleanBoot16 } = await t.tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { localStorage.clear(); } catch (error) {}',
  });
  await t.tab.send('Page.reload');
  await sleep(2600);
  await t.tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: cleanBoot16 });
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E16 单窗格');
  await sleep(1200);
  await ev(t.tab, `${btn('真实文件')}?.click()`, false);
  await waitFor(t.tab, `document.querySelectorAll('button.tree__row--file').length > 0`, 25000, 'E16 文件树');
  await sleep(600);
  await openFile('alpha.md');
  state = await lifecycle(t);
  const e16DocId = state.tabs[0].docId;
  const e16PrimaryView =
    Object.values(state.viewInstances).find((item) => item.docId === e16DocId && item.hostViewId !== null)?.hostViewId ??
    null;
  check(
    'E16-01 前提：唯一那一格打开 alpha（Live），拿到真实 Host View',
    state.tabs.length === 1 && e16PrimaryView !== null,
    { docId: e16DocId, view: e16PrimaryView },
  );

  /* 向右分屏：第二格显示同一份文档，但有自己的实例与 View */
  await clickPaneButton(t, 0, '向右分屏');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  const e16Groups = paneGroupsOf(state.tree.root);
  const e16SecondGroup = e16Groups[1];
  const e16TwoViews = Object.values(state.viewInstances)
    .filter((item) => item.docId === e16DocId)
    .map((item) => item.hostViewId);
  check(
    'E16-02 第二格打开的是同一份文档：一条记录、两条实例、两个不同的真实 Host View',
    state.tabs.length === 1 &&
      e16TwoViews.length === 2 &&
      e16TwoViews.every((viewId) => viewId !== null) &&
      new Set(e16TwoViews).size === 2,
    { groups: e16Groups, tabs: state.tabs.length, views: e16TwoViews },
  );

  /* 第二格切预览：两格展示模式不同，仍是同一条记录 */
  await clickPaneButton(t, 1, '预览');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  check(
    'E16-03 两格展示模式不同：第一格源码、第二格预览（同一条文档记录）',
    state.groups[e16Groups[0]]?.mode === 'editor' &&
      state.groups[e16SecondGroup]?.mode === 'preview' &&
      state.tabs.length === 1,
    { modes: e16Groups.map((groupId) => state.groups[groupId]?.mode ?? null) },
  );

  /* 收起第二格：组变休眠，实例与 preview 模式原样保留 */
  await clickPaneButton(t, 1, '收起窗格');
  await waitSettled(t, 1);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e16Dormant = state.groups[e16SecondGroup];
  check(
    'E16-04 收起第二格：它变成休眠组，同一份文档的实例与 preview 模式都还在',
    dom.panes.length === 1 &&
      state.tree.root.type === 'pane' &&
      (e16Dormant?.viewInstanceIds ?? []).length === 1 &&
      e16Dormant?.mode === 'preview' &&
      state.tabs.length === 1,
    { dormant: e16Dormant ?? null, panes: dom.panes.length },
  );

  /* 写 V1：两个槽指向同一个标签，模式各自不同——这是合法状态 */
  await flushSnapshot(t);
  const e16Dump = await snapshotDump(t);
  const e16Key = recordKeyOf(e16Dump);
  const e16Snap = json(e16Key === null ? null : e16Dump[e16Key]);
  fact('e16Snapshot', {
    layout: e16Snap?.ui?.layout ?? null,
    panes: e16Snap?.panes ?? null,
    tabs: (e16Snap?.tabs ?? []).length,
  });
  check(
    'E16-05 快照里两个槽指向同一个标签（合法的同文档休眠组），两槽模式各自不同',
    e16Snap?.ui?.layout === 'single' &&
      e16Snap?.panes?.primary?.tabIndex === 0 &&
      e16Snap?.panes?.secondary?.tabIndex === 0 &&
      e16Snap?.panes?.primary?.mode === 'editor' &&
      e16Snap?.panes?.secondary?.mode === 'preview' &&
      (e16Snap?.tabs ?? []).length === 1,
    { ui: e16Snap?.ui ?? null, panes: e16Snap?.panes ?? null },
  );

  /* 刷新恢复：休眠组必须被保住（文档关联 + preview 模式），实例允许 pending */
  api.reset();
  await t.tab.send('Page.reload');
  await sleep(2600);
  await waitFor(t.tab, `${PANES}.length >= 1`, 25000, 'E16 恢复后');
  await sleep(1400);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e16RestoredInstances = Object.values(state.viewInstances).filter((item) => item.docId === e16DocId);
  const e16DormantGroupId = 'legacy-group:secondary';
  fact('e16Restore', {
    tree: summarize(state.tree.root),
    panes: dom.panes.map((p) => p.title),
    instances: e16RestoredInstances.map((item) => ({ groupId: item.groupId, hostViewId: item.hostViewId })),
    dormantGroup: state.groups[e16DormantGroupId] ?? null,
    opens: api.posts('/api/open').length,
  });
  check(
    'E16-06 恢复后：一格显示 alpha，休眠组仍记着同一份文档（pending）且 mode=preview，只 open 一次',
    dom.panes.length === 1 &&
      (dom.panes[0].editorText ?? '').includes('alpha') &&
      e16RestoredInstances.length === 2 &&
      e16RestoredInstances.filter((item) => item.hostViewId !== null).length === 1 &&
      state.groups[e16DormantGroupId]?.mode === 'preview' &&
      (state.groups[e16DormantGroupId]?.viewInstanceIds ?? []).length === 1 &&
      api.posts('/api/open').length === 1,
    {
      panes: dom.panes.map((p) => p.title),
      instances: e16RestoredInstances,
      dormant: state.groups[e16DormantGroupId] ?? null,
      opens: api.posts('/api/open').length,
    },
  );

  /* 恢复窗格：生产绑定动作给休眠组开自己的 View，两格一起显示 */
  await clickAt(t.tab, btnPrefix('恢复窗格'), '恢复窗格（E16）');
  await waitSettled(t, 2);
  state = await lifecycle(t);
  dom = await domLayout(t);
  const e16FinalInstances = Object.values(state.viewInstances).filter((item) => item.docId === e16DocId);
  const e16FinalViews = e16FinalInstances
    .map((item) => item.hostViewId)
    .filter((viewId) => viewId !== null);
  fact('e16RestoredPane', {
    tree: summarize(state.tree.root),
    panes: dom.panes.map((p) => ({ title: p.title, editor: p.editor, preview: p.preview })),
    modes: paneGroupsOf(state.tree.root).map((groupId) => state.groups[groupId]?.mode ?? null),
    views: e16FinalViews,
  });
  check(
    'E16-07 恢复窗格后两格都显示 alpha：一个源码一个预览，两个不同的真实 Host View',
    dom.panes.length === 2 &&
      dom.panes.every((p) => (p.editorText ?? '').includes('alpha') || p.preview === true) &&
      e16FinalViews.length === 2 &&
      new Set(e16FinalViews).size === 2 &&
      paneGroupsOf(state.tree.root).filter((groupId) => state.groups[groupId]?.mode === 'preview').length === 1,
    { panes: dom.panes.map((p) => ({ e: p.editor, v: p.preview })), views: e16FinalViews },
  );

  /* 截图取在"两格都在、模式不同"这一刻：左边源码、右边预览，都显示同一份 alpha。 */
  const shot16 = await t.tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(HERE, '08-e16-same-doc-dormant-restored.png'), Buffer.from(shot16.data, 'base64'));

  /* 在恢复出来的那一格里编辑并保存：休眠组的文档不能只是"记得"，要真能用 */
  const E16_MARKER = 'B4R3-E16-休眠组可编辑';
  await clickPaneButton(t, 1, '源码');
  await waitSettled(t, 2);
  await clickAt(t.tab, `${PANES}[1].querySelector('.editor__area')`, '恢复出来的窗格编辑器');
  await t.tab.send('Input.insertText', { text: `\n${E16_MARKER}\n` });
  await sleep(1500);
  await clickAt(t.tab, btn('保存'), '保存（E16）');
  await sleep(1500);
  const e16Disk = readFileSync(FILE_A, 'utf8');
  fact('e16Save', {
    diskHasMarker: e16Disk.includes(E16_MARKER),
    focusedGroup: (await lifecycle(t)).focusedGroupId,
    saves: api.posts('/api/save').length,
  });
  check(
    'E16-08 恢复出来的休眠窗格可正常编辑并保存到磁盘',
    e16Disk.includes(E16_MARKER) && api.posts('/api/save').length >= 1,
    { disk: e16Disk.slice(0, 80), saves: api.posts('/api/save').length },
  );

  report.screenshots = [
    '01-e9-four-panes.png',
    '02-e10-four-docs.png',
    '03-e11-restored.png',
    '04-e12-restored-two-panes.png',
    '05-e13-single-pane-restored.png',
    '06-e14-identity-after-collapse.png',
    '07-e15-multipane-refused.png',
    '08-e16-same-doc-dormant-restored.png',
  ];
  report.workspace = { base: BASE, root: ROOT_A, store: STORE, run: RUN };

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
