// Read-only raw IME event capture for UI-F04-01 C5.
// Does not focus, click, type, dispatch keys, open/close UI, or operate the native picker.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const appUrl = process.env.WS_IME_APP_URL;
const port = Number(process.env.WS_IME_CDP_PORT);
const evidenceDir = process.env.WS_IME_EVIDENCE;
const durationMs = Number(process.env.WS_IME_DURATION_MS ?? '90000');
if (!appUrl || new URL(appUrl).hostname !== '127.0.0.1' ||
    !Number.isInteger(port) || port < 1 || port > 65535 ||
    !evidenceDir || !Number.isFinite(durationMs) || durationMs < 5000 || durationMs > 300000) {
  throw new Error('Set WS_IME_APP_URL (127.0.0.1), WS_IME_CDP_PORT, WS_IME_EVIDENCE and optional WS_IME_DURATION_MS (5000..300000).');
}
mkdirSync(evidenceDir, { recursive: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const getJson = async path => {
  const response = await fetch('http://127.0.0.1:' + port + path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('CDP HTTP ' + response.status + ' for ' + path);
  return response.json();
};

let socket;
let seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 5000);
  pending.set(id, { resolve, reject, timer });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result?.value;
};

const report = {
  schema: 'weavespace-uif04-ime-capture/v1',
  scope: 'read-only DOM event instrumentation; operator must use the real Windows IME',
  appUrl,
  cdpPort: port,
  browser: null,
  inputMethod: process.env.WS_IME_INPUT_METHOD ?? 'operator-not-recorded',
  keyboardSource: process.env.WS_IME_KEYBOARD_SOURCE ?? 'operator-not-recorded',
  runtime: { platform: process.platform, node: process.version },
  startedAt: new Date().toISOString(),
  initial: null,
  final: null,
  events: [],
  summary: null
};
let exitCode = 2;

try {
  const pages = (await getJson('/json/list')).filter(x => x.type === 'page' && x.url === appUrl);
  if (pages.length !== 1) throw new Error('Expected exactly one page target; got ' + pages.length);
  report.browser = (await getJson('/json/version')).Browser;
  socket = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 5000);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('CDP connect failed')); };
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

  const initial = await evaluate("(() => { const d=document.querySelector('dialog.ws-command-palette'); const i=d?.querySelector('input[role=\"combobox\"]'); return {dialogOpen:!!d?.open,inputPresent:!!i,inputFocused:document.activeElement===i,hasFocus:document.hasFocus(),visibility:document.visibilityState,navActive:document.querySelector('.nav__item--active')?.textContent?.trim()??null,inputValue:i?.value??null}; })()");
  report.initial = initial;
  if (!initial.dialogOpen || !initial.inputPresent || !initial.inputFocused || !initial.hasFocus || initial.visibility !== 'visible') {
    throw new Error('Precondition failed: manually open the palette and focus its search input. ' + JSON.stringify(initial));
  }

  const attached = await evaluate("(() => { const d=document.querySelector('dialog.ws-command-palette'); const i=d?.querySelector('input[role=\"combobox\"]'); if(!d?.open||!i||document.activeElement!==i)return {ok:false,reason:'search input is no longer focused'}; if(window.__wsImeCaptureV1)return {ok:false,reason:'capture already attached'}; const events=[]; const handlers=[]; const types=['keydown','keyup','compositionstart','compositionupdate','compositionend','beforeinput','input']; const snapshot=()=>({dialogOpen:!!d.open,inputFocused:document.activeElement===i,hasFocus:document.hasFocus(),visibility:document.visibilityState,inputValue:i.value,activeDescendant:i.getAttribute('aria-activedescendant'),selectedCommand:d.querySelector('[role=\"option\"][aria-selected=\"true\"]')?.getAttribute('data-command-id')??null,navActive:document.querySelector('.nav__item--active')?.textContent?.trim()??null}); for(const type of types){for(const capture of [true,false]){const handler=e=>{if(e.target!==i)return;events.push({at:new Date().toISOString(),type,phase:capture?'capture':'bubble',isTrusted:e.isTrusted,key:e.key??null,code:e.code??null,keyCode:e.keyCode??null,which:e.which??null,repeat:e.repeat??null,isComposing:e.isComposing??null,inputType:e.inputType??null,data:e.data??null,defaultPrevented:e.defaultPrevented,state:snapshot()});};window.addEventListener(type,handler,capture);handlers.push({type,handler,capture});}} window.__wsImeCaptureV1={events,handlers,initial:snapshot(),startedAt:new Date().toISOString()};return {ok:true,types}; })()");
  if (!attached?.ok) throw new Error('Could not attach IME event capture: ' + JSON.stringify(attached));

  console.log('Capture is attached. Use the real Microsoft Pinyin IME in the focused search input: type a harmless syllable such as wen, press Enter while composing to commit, then press Escape to close the palette. No synthetic input is sent by this script.');
  const deadline = Date.now() + durationMs;
  let closed = false;
  while (Date.now() < deadline) {
    await wait(250);
    const state = await evaluate("(() => ({open:!!document.querySelector('dialog.ws-command-palette')?.open,focused:document.activeElement===document.querySelector('dialog.ws-command-palette input[role=\"combobox\"]'),hasFocus:document.hasFocus(),visibility:document.visibilityState}))()");
    if (!state.open) { closed = true; break; }
  }

  const captured = await evaluate("(() => { const c=window.__wsImeCaptureV1; if(!c)return null; for(const h of c.handlers)window.removeEventListener(h.type,h.handler,h.capture); const d=document.querySelector('dialog.ws-command-palette'); const i=d?.querySelector('input[role=\"combobox\"]'); const result={startedAt:c.startedAt,initial:c.initial,final:{dialogOpen:!!d?.open,inputValue:i?.value??null,activeDescendant:i?.getAttribute('aria-activedescendant')??null,selectedCommand:d?.querySelector('[role=\"option\"][aria-selected=\"true\"]')?.getAttribute('data-command-id')??null,navActive:document.querySelector('.nav__item--active')?.textContent?.trim()??null},events:c.events}; delete window.__wsImeCaptureV1; return JSON.stringify(result); })()");
  if (!captured) throw new Error('Capture state disappeared before finalization');
  const payload = JSON.parse(captured);
  report.final = payload.final;
  report.events = payload.events;
  const bubble = payload.events.filter(e => e.phase === 'bubble');
  const keydowns = bubble.filter(e => e.type === 'keydown');
  const composition = bubble.filter(e => e.type.startsWith('composition'));
  const compositionTypes = composition.map(e => e.type);
  const snapshots = composition.map(e => e.state);
  const hasProcess229 = keydowns.some(e => e.key === 'Process' && e.keyCode === 229);
  const hasTrustedProcess229 = keydowns.some(e => e.isTrusted && e.key === 'Process' && e.keyCode === 229);
  const hasStart = compositionTypes.includes('compositionstart');
  const hasUpdate = compositionTypes.includes('compositionupdate');
  const hasEnd = compositionTypes.includes('compositionend');
  const dialogStayedOpen = snapshots.length > 0 && snapshots.every(s => s.dialogOpen);
  const navStayedStable = snapshots.length > 0 && snapshots.every(s => s.navActive === initial.navActive);
  report.summary = {
    stoppedByPaletteClose: closed,
    eventCount: payload.events.length,
    bubbleKeydowns: keydowns.length,
    hasProcessKey229: hasProcess229,
    hasTrustedProcessKey229: hasTrustedProcess229,
    compositionTypes,
    hasCompositionStart: hasStart,
    hasCompositionUpdate: hasUpdate,
    hasCompositionEnd: hasEnd,
    allCompositionEventsTrusted: composition.length > 0 && composition.every(e => e.isTrusted),
    dialogStayedOpenDuringComposition: dialogStayedOpen,
    navStayedStableDuringComposition: navStayedStable,
    initialNav: initial.navActive,
    finalNav: payload.final.navActive
  };
  report.completedAt = new Date().toISOString();
  const serialized = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(resolve(evidenceDir, 'ime-event-capture.json'), serialized, 'utf8');
  writeFileSync(resolve(evidenceDir, 'ime-event-capture.sha256'), createHash('sha256').update(serialized).digest('hex') + '  ime-event-capture.json\n', 'utf8');
  console.log(JSON.stringify({ summary: report.summary, evidenceDir }, null, 2));
  exitCode = hasProcess229 && hasTrustedProcess229 && hasStart && hasUpdate && hasEnd
    && report.summary.allCompositionEventsTrusted && dialogStayedOpen && navStayedStable ? 0 : 1;
} catch (error) {
  report.error = String(error);
  report.completedAt = new Date().toISOString();
  writeFileSync(resolve(evidenceDir, 'ime-event-capture.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.error(report.error);
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate("(() => { const c=window.__wsImeCaptureV1; if(!c)return false; for(const h of c.handlers)window.removeEventListener(h.type,h.handler,h.capture); delete window.__wsImeCaptureV1; return true; })()").catch(() => {});
  }
  for (const item of pending.values()) clearTimeout(item.timer);
  socket?.close();
}
process.exit(exitCode);
