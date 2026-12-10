/**
 * UI-F04-01-A11Y-01-RED · 命令面板键盘选中项的无障碍契约（真实浏览器 + AX Tree）
 *
 * 为什么不在 tests/suites：本套件必须连接**真实 Chrome**并读取
 * `Accessibility.getFullAXTree`，而 P0 运行器（tests/run-all.ts）在单进程内装载套件、
 * 不允许启动浏览器。因此这是一个独立浏览器套件，显式在已启动的 Host/Shell/Chrome
 * 环境上运行；不改变 P0 的门禁边界。
 *
 * 契约（本轮唯一采用的模式：Combobox + Listbox；仓库中未发现与之冲突的既有 a11y 规范）：
 *   - 搜索框：role=combobox，打开时 aria-expanded=true，aria-controls 指向 listbox；
 *   - 命令列表：role=listbox，id 与 aria-controls 一致；
 *   - 命令项：role=option，活动项 aria-selected=true；
 *   - 活动项由 aria-activedescendant 表达，且必须指向真实存在的元素；
 *   - 禁用命令：可访问性树中 disabled=true，方向键跳过；
 *   - 空结果：可被辅助技术识别的公告（role=status/alert 或 aria-live）；
 *   - Enter 执行的命令必须与 AX 所识别的活动项一致；
 *   - 关闭重开后不得保留指向已不存在元素的活动项。
 *
 * 运行：
 *   node tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs
 * 环境变量：
 *   WS_A11Y_APP_URL   默认 http://127.0.0.1:5178/
 *   WS_A11Y_CDP_PORT  默认 9225
 *   WS_A11Y_EVIDENCE  默认 docs/evidence/ui-f04-01-a11y-red
 *
 * 纪律：不修改生产代码；失败即真实 RED，首次输出写到 first-red.log，复跑另存。
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const APP = process.env.WS_A11Y_APP_URL ?? 'http://127.0.0.1:5178/';
const CDP = Number(process.env.WS_A11Y_CDP_PORT ?? '9225');
const EVIDENCE = resolve(REPO, process.env.WS_A11Y_EVIDENCE ?? 'docs/evidence/ui-f04-01-a11y-red');
const AX_DIR = join(EVIDENCE, 'ax');
const SHOT_DIR = join(EVIDENCE, 'screenshots');
mkdirSync(AX_DIR, { recursive: true });
mkdirSync(SHOT_DIR, { recursive: true });

const lines = [];
const log = (s = '') => { lines.push(s); process.stdout.write(s + '\n'); };
const started = new Date();

/* ---------------------------------- CDP ---------------------------------- */

const targets = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
const target = targets.find((t) => t.type === 'page' && t.url.includes(new URL(APP).host));
if (!target) {
  log(`# HARNESS_ERROR no page target on CDP ${CDP} for ${APP}`);
  process.exit(2);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve: r, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`)); else r(msg.result);
  }
};
const send = (method, params = {}) => new Promise((r, j) => {
  const id = ++seq;
  pending.set(id, { resolve: r, reject: j });
  ws.send(JSON.stringify({ id, method, params }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.text}`);
  return r.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Accessibility.enable');
await send('Log.enable');
try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch { /* 老版本无此域 */ }

await send('Page.navigate', { url: APP });
await sleep(1800);
await send('Page.bringToFront').catch(() => {});

const waitFor = async (expr, timeout = 8000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate(expr)) return true;
    await sleep(120);
  }
  return false;
};
if (!(await waitFor(`!!document.querySelector('button[aria-label="命令面板"]')`))) {
  log('# HARNESS_ERROR app shell did not mount (no palette trigger)');
  process.exit(2);
}

/* ------------------------------- 辅助观察层 ------------------------------- */

const domState = () => evaluate(`(() => {
  const d = document.querySelector('dialog.ws-command-palette');
  if (!d) return { open: false };
  const input = d.querySelector('input');
  const list = d.querySelector('ul');
  const buttons = [...d.querySelectorAll('[data-command-id]')];
  return {
    open: d.open,
    input: input && {
      role: input.getAttribute('role'),
      label: input.getAttribute('aria-label'),
      controls: input.getAttribute('aria-controls'),
      expanded: input.getAttribute('aria-expanded'),
      activeDescendant: input.getAttribute('aria-activedescendant'),
      autocomplete: input.getAttribute('aria-autocomplete'),
      value: input.value,
    },
    list: list && { id: list.id, role: list.getAttribute('role'), label: list.getAttribute('aria-label') },
    options: buttons.map((b) => ({
      id: b.id,
      commandId: b.getAttribute('data-command-id'),
      role: b.getAttribute('role'),
      ariaSelected: b.getAttribute('aria-selected'),
      ariaDisabled: b.getAttribute('aria-disabled'),
      dataSelected: b.getAttribute('data-selected'),
      disabled: b.disabled === true || b.getAttribute('aria-disabled') === 'true',
      name: (b.innerText || '').trim().split('\\n')[0],
    })),
    empty: d.querySelector('.ws-command-palette__empty')?.textContent ?? null,
    liveRegions: [...d.querySelectorAll('[role=status],[role=alert],[aria-live]')].map((e) => ({
      role: e.getAttribute('role'), live: e.getAttribute('aria-live'), text: (e.textContent || '').trim(),
    })),
    activeElement: document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName,
  };
})()`);

const axTree = async () => {
  const { nodes } = await send('Accessibility.getFullAXTree');
  return nodes ?? [];
};
const axSummary = (nodes) => nodes.map((n) => ({
  role: n.role?.value ?? null,
  name: n.name?.value ?? null,
  ignored: !!n.ignored,
  properties: Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value?.value ?? p.value?.relatedNodes ?? null])),
  childIds: n.childIds ?? [],
  nodeId: n.nodeId,
}));
const saveAx = (label, nodes) => {
  writeFileSync(join(AX_DIR, `${label}.json`), JSON.stringify({ at: new Date().toISOString(), url: APP, nodes: axSummary(nodes) }, null, 2));
};
const shot = async (label) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(SHOT_DIR, `${label}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  return { path: p, bytes: statSync(p).size };
};

/* ------------------------------- 交互（真实浏览器） ------------------------------- */

const keyInfo = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
let inputMode = 'cdp';
const press = async (key) => {
  const vk = keyInfo[key];
  try {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(120);
    return;
  } catch {
    inputMode = 'dom-synthetic';
  }
  // 降级：把同一按键派发到当前焦点控件（记录在案，不改变断言）
  await evaluate(`(() => {
    const t = document.activeElement || document.querySelector('dialog.ws-command-palette input');
    t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
  })()`);
  await sleep(120);
};
const typeText = async (text) => {
  const focused = await evaluate(`(() => {
    const d = document.querySelector('dialog.ws-command-palette');
    const i = d?.querySelector('input');
    if (!i) return false;
    i.focus();
    return document.activeElement === i;
  })()`);
  if (!focused) throw new Error('search input not focusable');
  try {
    await send('Input.insertText', { text });
  } catch {
    inputMode = 'dom-synthetic';
    await evaluate(`(() => {
      const i = document.querySelector('dialog.ws-command-palette input');
      i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  await sleep(200);
};
const clearText = async () => {
  await evaluate(`(() => {
    const i = document.querySelector('dialog.ws-command-palette input');
    i.focus(); i.setSelectionRange(0, i.value.length);
  })()`);
  try { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 }); }
  catch { /* 下面的 DOM 兜底 */ }
  await evaluate(`(() => {
    const i = document.querySelector('dialog.ws-command-palette input');
    if (i.value !== '') { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); }
  })()`);
  await sleep(150);
};
const openPalette = async () => {
  await evaluate(`(() => { document.querySelector('button[aria-label="命令面板"]').click(); })()`);
  await sleep(250);
  await evaluate(`(() => { document.querySelector('dialog.ws-command-palette input')?.focus(); })()`);
};
const closePalette = async () => {
  await evaluate(`(() => { const d = document.querySelector('dialog.ws-command-palette'); if (d?.open) d.close(); })()`);
  await sleep(200);
};

const axRoles = (nodes, role) => nodes.filter((n) => n.role?.value === role && !n.ignored);
const axOption = (nodes, name) => axRoles(nodes, 'option').find((n) => (n.name?.value ?? '').startsWith(name));
const prop = (node, key) => (node?.properties ?? []).find((p) => p.name === key)?.value?.value;

/* --------------------------------- 断言集合 --------------------------------- */

const results = [];
const check = async (id, name, fn) => {
  try {
    await fn();
    results.push({ id, name, ok: true });
    log(`ok ${id} - ${name}`);
  } catch (error) {
    results.push({ id, name, ok: false, error: error.message });
    log(`not ok ${id} - ${name}`);
    log(`  ---`);
    log(`  message: ${String(error.message).replace(/\n/g, '\n  ')}`);
  }
};

await closePalette();
await openPalette();

// A01 搜索框角色与展开状态
await check('A01', 'search field exposes combobox role with aria-expanded=true', async () => {
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A01-combobox', nodes);
  assert.equal(dom.input.role, 'combobox', 'input[role] must be combobox');
  assert.equal(dom.input.expanded, 'true', 'aria-expanded must be true while open');
  const combo = axRoles(nodes, 'combobox')[0];
  assert.ok(combo, 'AX tree must contain a combobox node');
  assert.equal(combo.name?.value, '搜索命令', 'combobox accessible name must be 搜索命令');
  assert.equal(prop(combo, 'expanded'), true, 'AX combobox expanded must be true');
});

// A02 搜索框与命令列表关联
await check('A02', 'combobox controls a listbox that owns the command options', async () => {
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A02-listbox', nodes);
  assert.equal(dom.list.role, 'listbox', 'ul[role] must be listbox');
  assert.equal(dom.input.controls, dom.list.id, 'aria-controls must equal listbox id');
  const listbox = axRoles(nodes, 'listbox')[0];
  assert.ok(listbox, 'AX tree must contain a listbox node');
  assert.equal(listbox.name?.value, '可用命令', 'listbox accessible name must be 可用命令');
  const combo = axRoles(nodes, 'combobox')[0];
  const controls = (combo?.properties ?? []).find((p) => p.name === 'controls')?.value?.relatedNodes ?? [];
  assert.ok(controls.length > 0, 'AX combobox must expose a controls relation');
});

// A03 初始活动命令的可访问性表达
await check('A03', 'initial active command is exposed via aria-activedescendant and option selected state', async () => {
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A03-initial-active', nodes);
  const enabled = dom.options.filter((o) => !o.disabled);
  assert.ok(enabled.length > 0, 'there must be at least one enabled command');
  assert.equal(dom.input.activeDescendant, enabled[0].id, 'aria-activedescendant must point at the first enabled option');
  const option = axRoles(nodes, 'option').find((n) => n.name?.value?.startsWith(enabled[0].name));
  assert.ok(option, `AX option for ${enabled[0].name} must exist`);
  assert.equal(prop(option, 'selected'), true, 'AX option must report selected=true for the active command');
});

// A04 ArrowDown 后活动命令变化
await check('A04', 'ArrowDown moves the active command and updates aria-activedescendant', async () => {
  const before = await domState();
  // Use the existing visual active marker as the independent starting-state oracle.
  // Do not derive the expected target from aria-activedescendant, which is the contract under test.
  const current = before.options.find((o) => o.dataSelected);
  assert.ok(current, 'there must be a visually active command before ArrowDown');
  const enabled = before.options.filter((o) => !o.disabled);
  const startIndex = enabled.findIndex((o) => o.id === current.id);
  assert.ok(startIndex >= 0, 'visual active command must be enabled');
  const expected = enabled[(startIndex + 1) % enabled.length];
  await press('ArrowDown');
  const after = await domState();
  const nodes = await axTree();
  saveAx('A04-arrow-down', nodes);
  const internal = after.options.find((o) => o.dataSelected);
  assert.equal(internal?.id, expected.id, 'ArrowDown must move the visual active command to the next enabled item');
  assert.equal(
    after.input.activeDescendant,
    expected.id,
    `aria-activedescendant must follow ArrowDown (keyboard moved data-selected to ${internal?.commandId ?? 'none'})`,
  );
  const option = axRoles(nodes, 'option').find((n) => n.name?.value?.startsWith(expected.name));
  assert.ok(option, `AX option for ${expected.name} must exist`);
  assert.equal(prop(option, 'selected'), true, 'AX selected option must move with ArrowDown');
});

// A05 ArrowUp 首尾循环
await check('A05', 'ArrowUp from the first enabled command wraps to the last enabled command', async () => {
  const dom = await domState();
  const enabled = dom.options.filter((o) => !o.disabled);
  const first = enabled[0];
  const last = enabled[enabled.length - 1];
  assert.ok(first && last, 'there must be enabled commands for the wrap assertion');
  // Position by the existing visual marker, not by aria-activedescendant under test.
  let visualActive = dom.options.find((o) => o.dataSelected);
  assert.ok(visualActive, 'there must be a visually active command before wrap positioning');
  for (let i = 0; i < enabled.length && visualActive.id !== first.id; i += 1) {
    await press('ArrowUp');
    visualActive = (await domState()).options.find((o) => o.dataSelected);
  }
  assert.equal(visualActive?.id, first.id, 'precondition: keyboard navigation must reach the first enabled command');
  await press('ArrowUp');
  const after = await domState();
  const nodes = await axTree();
  saveAx('A05-wrap', nodes);
  const wrapped = after.options.find((o) => o.dataSelected);
  assert.equal(wrapped?.id, last.id, 'ArrowUp from first must visually wrap to the last enabled option');
  assert.equal(after.input.activeDescendant, last.id, 'aria-activedescendant must follow the wrapped option');
  const selected = axRoles(nodes, 'option').filter((n) => prop(n, 'selected') === true);
  assert.equal(selected.length, 1, 'exactly one AX option must be selected after wrap');
  assert.ok((selected[0].name?.value ?? '').startsWith(last.name), 'AX selected option must be the wrapped last option');
});

// A06 禁用命令跳过与不可用语义
await check('A06', 'disabled command is skipped by arrow keys and exposed as disabled', async () => {
  const dom = await domState();
  const disabled = dom.options.filter((o) => o.disabled);
  assert.ok(disabled.length > 0, 'current page must have a disabled command for this assertion');
  // First prove the existing keyboard behavior skips disabled rows without depending on ARIA.
  for (let i = 0; i < dom.options.length + 2; i += 1) {
    await press('ArrowDown');
    const cur = await domState();
    const active = cur.options.find((o) => o.dataSelected);
    assert.ok(active && !active.disabled, `visual active command must skip disabled rows (got ${active?.name})`);
    if (cur.input.activeDescendant !== null) {
      assert.equal(cur.input.activeDescendant, active.id, 'ARIA active descendant must follow the visual active command');
    }
  }
  const nodes = await axTree();
  saveAx('A06-disabled', nodes);
  for (const d of disabled) {
    const option = axRoles(nodes, 'option').find((n) => n.name?.value?.startsWith(d.name));
    assert.ok(option, `AX option for disabled ${d.name} must exist`);
    assert.equal(prop(option, 'disabled'), true, `disabled option ${d.name} must expose disabled=true`);
  }
});

// A07 搜索过滤后活动项更新
await check('A07', 'filtering updates the active option to the first match', async () => {
  await clearText();
  await typeText('插件');
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A07-filter', nodes);
  assert.equal(dom.options.length, 1, 'filter 插件 must leave exactly one command');
  assert.equal(dom.options[0].commandId, 'navigate.plugins', 'filtered command must be navigate.plugins');
  assert.equal(dom.options.find((o) => o.dataSelected)?.id, dom.options[0].id, 'filtered match must become the visual active command');
  assert.equal(dom.input.activeDescendant, dom.options[0].id, 'aria-activedescendant must point at the filtered match');
  assert.equal(dom.options[0].ariaSelected, 'true', 'filtered match must expose aria-selected=true');
});

// A08 无匹配结果的公告
await check('A08', 'empty result is announced to assistive technology', async () => {
  await clearText();
  await typeText('zzz-no-command');
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A08-empty', nodes);
  assert.equal(dom.options.length, 0, 'no command may match');
  assert.equal(dom.list.role, 'listbox', 'listbox must remain present when empty');
  const announced = (await axRoles(nodes, 'status')).some((n) => (n.name?.value ?? '').includes('没有匹配'))
    || (await axRoles(nodes, 'alert')).some((n) => (n.name?.value ?? '').includes('没有匹配'))
    || dom.liveRegions.some((r) => r.text.includes('没有匹配'));
  assert.ok(announced, 'empty state text must be in a status/alert/live region');
  assert.equal(dom.input.activeDescendant, null, 'aria-activedescendant must be removed when nothing matches');
});

// A09 Enter 执行与 AX 活动项一致
await check('A09', 'Enter executes exactly the command exposed as active in the AX tree', async () => {
  await clearText();
  await typeText('诊断');
  const before = await domState();
  const nodes = await axTree();
  saveAx('A09-before-enter', nodes);
  const active = before.options.find((o) => o.id === before.input.activeDescendant);
  assert.ok(active, 'there must be an active option before Enter');
  const axSelected = axRoles(nodes, 'option').filter((n) => prop(n, 'selected') === true);
  assert.equal(axSelected.length, 1, 'exactly one option may be selected in the AX tree');
  assert.ok((axSelected[0].name?.value ?? '').startsWith(active.name), 'AX selected name must equal DOM active name');
  await press('Enter');
  await sleep(350);
  const page = await evaluate(`(() => document.querySelector('.nav__item[aria-current=page]')?.getAttribute('title') || null)()`);
  assert.equal(page, '诊断', 'Enter must execute the active command (navigate to 诊断)');
});

// A10 关闭重开后不保留无效活动项
await check('A10', 'reopening resets the active descendant to a live option', async () => {
  await closePalette();
  await openPalette();
  const dom = await domState();
  const nodes = await axTree();
  saveAx('A10-reopen', nodes);
  assert.equal(dom.input.value, '', 'query must reset on reopen');
  assert.ok(dom.input.activeDescendant, 'reopen must set aria-activedescendant');
  assert.ok(dom.options.some((o) => o.id === dom.input.activeDescendant), 'aria-activedescendant must reference an existing option');
  const selected = axRoles(nodes, 'option').filter((n) => prop(n, 'selected') === true);
  assert.equal(selected.length, 1, 'exactly one option may be selected after reopen');
});

await shot('156-a11y-final-state');

/* --------------------------------- 收尾 --------------------------------- */

const failed = results.filter((r) => !r.ok);
log('');
log(`# summary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
log(`# input-mode: ${inputMode}`);
log(`# app: ${APP}  cdp: ${CDP}`);

const gitValue = (args) => {
  try { return execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim(); }
  catch (error) { return `ERROR: ${error.message}`; }
};
const env = {
  task: 'UI-F04-01-A11Y-01-RED',
  source: {
    head: gitValue(['rev-parse', 'HEAD']),
    branch: gitValue(['branch', '--show-current']),
    status: gitValue(['status', '--porcelain']),
  },
  at: started.toISOString(),
  app: APP,
  cdpPort: CDP,
  inputMode,
  node: process.version,
  target: { id: target.id, title: target.title, url: target.url },
  browser: (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).Browser,
};
writeFileSync(join(EVIDENCE, 'environment.json'), JSON.stringify(env, null, 2));
writeFileSync(join(EVIDENCE, 'assertions.json'), JSON.stringify({ at: started.toISOString(), results }, null, 2));

const firstPath = join(EVIDENCE, 'first-red.log');
const body = `# ${env.task} @ ${env.at}\n# app=${APP} cdp=${CDP} node=${process.version} browser=${env.browser}\n# input-mode=${inputMode}\n\n${lines.join('\n')}\n`;
if (!existsSync(firstPath)) writeFileSync(firstPath, body);
else writeFileSync(join(EVIDENCE, `rerun-${Date.now()}.log`), body);

ws.close();
process.exit(failed.length === 0 ? 0 : 1);
