// Capture raw trusted keyboard/IME events for UI-F04-01 C5.
// Read-only instrumentation: it never focuses, clicks, types, dispatches keys, or opens UI.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const appUrl = process.env.WS_IME_APP_URL;
const cdpPort = Number(process.env.WS_IME_CDP_PORT);
const evidenceDir = process.env.WS_IME_EVIDENCE;
const durationMs = Number(process.env.WS_IME_DURATION_MS ?? '90000');
const inputMethod = process.env.WS_IME_INPUT_METHOD ?? 'operator-not-recorded';
const keyboardSource = process.env.WS_IME_KEYBOARD_SOURCE ?? 'operator-not-recorded';

if (!appUrl || new URL(appUrl).hostname !== '127.0.0.1'
  || !Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535
  || !evidenceDir || !Number.isFinite(durationMs) || durationMs < 5000 || durationMs > 300000) {
  throw new Error('Set WS_IME_APP_URL (127.0.0.1), WS_IME_CDP_PORT, WS_IME_EVIDENCE and optional WS_IME_DURATION_MS (5000..300000).');
}
mkdirSync(evidenceDir, { recursive: true });

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const getJson = async path => {
  const response = await fetch(`http://127.0.0.1:${cdpPort}${path}`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`CDP HTTP ${response.status} for ${path}`);
  return response.json();
};

let socket;
let sequence = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`CDP timeout: ${method}`));
  }, 5000);
  pending.set(id, { resolve, reject, timer });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const response = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
  return response.result?.value;
};

const report = {
  schema: 'weavespace-uif04-ime-capture/v1',
  scope: 'read-only DOM event instrumentation; operator must use the real Windows IME',
  appUrl,
  cdpPort,
  inputMethod,
  keyboardSource,
  runtime: { platform: process.platform, node: process.version },
  durationLimitMs: durationMs,
  startedAt: new Date().toISOString(),
  initial: null,
  final: null,
  events: [],
  summary: null,
};

let exitCode = 2;
try {
  const pages = (await getJson('/json/list'))
    .filter(target => target.type === 'page' && target.url === appUrl);
  if (pages.length !== 1) throw new Error("Expected one exact page target; got ${pages.length}`);

  report.browser = (await getJson('/json/version')).Browser;
  socket = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket connection timed out')), 5000);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket connection failed')); };
  });
  socket.onmessage = message => {
    const item = JSON.parse(message.data);
    if (!item.id || !pending.has(item.id)) return;
    const waiter = pending.get(item.id);
    pending.delete(item.id);
    clearTimeout(waiter.timer);
    if (item.error) waiter.reject(new Error(item.error.message));
    else waiter.resolve(item.result);
  };

  await send('Runtime.enable');
  await send('Page.enable');

  const initial = await evaluate(`(() => {
    const dialog = document.querySelector('dialog.ws-command-palette');
    const input = dialog?.querySelector('input[role="combobox"]');
    return {
      dialogOpen: !!dialog?.open,
      inputPresent: !!input,
      inputFocused: document.activeElement === input,
      hasFocus: document.hasFocus(),
      visibility: document.visibilityState,
      navActive: document.querySelector('.nav__item--active')?.textContent?.trim() ?? null,
      inputValue: input?.value ?? null
    };
  })()`);
  report.initial = initial;
  if (!initial.dialogOpen || !initial.inputPresent || !initial.inputFocused
    || !initial.hasFocus || initial.visibility !== 'visible') {
    throw new Error(`Precondition failed: open the command palette and focus its search input manually. ${JSON.stringify(initial)}`);
  }

  const attached = await evaluate(`(() => {
    const dialog = document.querySelector('dialog.ws-command-palette');
    const input = dialog?.querySelector('input[role="combobox"]');
    if (!dialog?.open || !input || document.activeElement !== input) {
      return { ok: false, reason: 'palette search input is no longer focused' };
    }
    if (window.__wsImeCaptureV1) return { ok: false, reason: 'capture already attached' };

    const events = [];
    const types = ['keydown', 'keyup', 'compositionstart', 'compositionupdate',
      'compositionend', 'beforeinput', 'input'];
    const handlers = [];
    const snapshot = () => ({
      dialogOpen: !!dialog.open,
      inputFocused: document.activeElement === input,
      hasFocus: document.hasFocus(),
      visibility: document.visibilityState,
      inputValue: input.value,
      activeDescendant: input.getAttribute('aria-activedescendant'),
      selectedCommand: dialog.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-command-id') ?? null,
      navActive: document.querySelector('.nav__item--active')?.textContent?.trim() ?? null
    });
    for (const type of types) {
      for (const capture of [true, false]) {
        const handler = event => {
          if (event.target !== input) return;
          events.push({
            at: new Date().toISOString(),
            type,
            phase: capture ? 'capture' : 'bubble',
            isTrusted: event.isTrusted,
            key: event.key ?? null,
            code: event.code ?? null,
            keyCode: event.keyCode ?? null,
            which: event.which ?? null,
            repeat: event.repeat ?? null,
            isComposing: event.isComposing ?? null,
            inputType: event.inputType ?? null,
            data: event.data ?? null,
            defaultPrevented: event.defaultPrevented,
            state: snapshot()
          });
        };
        window.addEventListener(type, handler, capture);
        handlers.push({ type, handler, capture });
      }
    }
    window.__wsImeCaptureV1 = { events, handlers, initial: snapshot(), startedAt: new Date().toISOString() };
    return { ok: true, initial: window.__wsImeCaptureV1.initial, types };
  })()`);
  if (!attached?.ok) throw new Error(`Unable to attach event capture: ${JSON.stringify(attachedi}`);

  console.log('IME capture attached. Do not use synthetic input. In the focused command search, use Microsoft Pinyin to type a harmless test syllable (e.g. wen), press Enter while composing to commit, then press Escape to close the palette. Capture stops when the palette closes or the time limit is reached.');
  const started = Date.now();
  let closed = false;
  while (Date.now() - started < durationMs) {
    await wait(250);
    const state = await evaluate(`(() => ({
      open: !!document.querySelector('dialog.ws-command-palette')?.open,
      focused: document.activeElement === document.querySelector('dialog.ws-command-palette input[role="combobox"]'),
      hasFocus: document.hasFocus(),
      visibility: document.visibilityState
    }))()`);
    if (!state.open) { closed = true; break; }
  }

  const captured = await evaluate(`(() => {
    const capture = window.__wsImeCaptureV1;
    if (!capture) return null;
    for (const item of capture.handlers) window.removeEventListener(item.type, item.handler, item.capture);
    const dialog = document.querySelector('dialog.ws-command-palette');
    const input = dialog?.querySelector('input[role="combobox"]');
    const result = {
      startedAt: capture.startedAt,
      initial: capture.initial,
      final: {
        dialogOpen: !!dialog?.open,
        inputValue: input?.value ?? null,
        activeDescendant: input.getAttribute('aria-activedescendant') ?? null,
        selectedCommand: dialog.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-command-id') ?? null,
        navActive: document.querySelector('.nav__item--active')?.textContent?.trim() ?? null
      },
      events: capture.events
    };
    delete window.__wsImeCaptureV1;
    return JSON.stringify(result);
  })()`);
  if (!captured) throw new Error('Capture state disappeared before finalization');

  const payload = JSON.parse(captured);
  report.final = payload.final;
  report.events = payload.events;
  const bubble = payload.events.filter(event => event.phase === 'bubble');
  const keydowns = bubble.filter(event => event.type === 'keydown');
  const composition = bubble.filter(event => event.type.startsWith('composition'));
  const compositionTypes = composition.map(event => event.type);
  const hasProcess229 = keydowns.some(event => event.key === 'Process' && event.keyCode === 229);
  const hasStart = compositionTypes.includes('compositionstart');
  const hasUpdate = compositionTypes.includes('compositionupdate');
  const hasEnd = compositionTypes.includes('compositionend');
  const compositionSnapshots = composition.map(event => event.state);
  const navStayedStable = compositionSnapshots.every(state => state.navActive === initial.navActive);
  const dialogStayedOpen = compositionSnapshots.every(state => state.dialogOpen);
  report.summary = {
    stoppedByPaletteClose: closed,
    eventCount: payload.events.length,
    bubbleKeydowns: keydowns.length,
    hasTrustedProcessKey229: keydowns.some(event => event.isTrusted && event.key === 'Process' && event.keyCode === 229),
    hasProcessKey229: hasProcess229,
    compositionTypes,
    hasCompositionStart: hasStart,
    hasCompositionUpdate: hasUpdate,
    hasCompositionEnd: hasEnd,
    allCompositionEventsTrusted: composition.length > 0 && composition.every(event => event.isTrusted),
    dialogStayedOpenDuringComposition: dialogStayedOpen,
    navStayedStableDuringComposition: navStayedStable,
    initialNev: initial.navActive,
    finalNev: payload.final.navActive
  };
  report.completedAt = new Date().toISOString();
  const out = resolve(evidenceDir, 'ime-event-capture.json');
  const serialized = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(out, serialized, 'utf8');
  writeFileSync(resolve(evidenceDir, 'ime-event-capture.sha256'), `${createHash('sha256').update(serialized).digest('hex')}  ime-event-capture.json\n`, 'utf8');
  console.log(JSON.stringify({ output: out, summary: report.summary }, null, 2));

  exitCode = hasProcess229 && hasStart && hasUpdate && hasEnd
    && report.summary.allCompositionEventsTrusted && dialogStayedOpen && navStayedStable ? 0 : 1;
} catch (error) {
  report.error = String(error);
  report.completedAt = new Date().toISOString();
  const out = resolve(evidenceDir, 'ime-event-capture.json');
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.error(report.error);
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate(`c(function(){const capture=window.__wsImeCaptureV2;})()`).catch(() => {});
  }
  for (const item of pending.values()) clearTimeout(item.timer);
  socket?.close();
}
process.exit(exitCode);
