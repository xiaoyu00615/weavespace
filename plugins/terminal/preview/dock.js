'use strict';
// Entirely local UI state. No Host bindings, network, storage or command evaluation.
const el = id => document.getElementById(id);
const dock = el('terminal'), resize = el('resize'), input = el('input');
const transcript = el('transcript'), sessions = el('sessions');
const records = new Map();
const fixture = Object.freeze({
  help: '可试：help、dir、whoami、cls。仅展示固定示例。',
  dir: 'README.md        docs/        plugins/\n以上是固定示例，不是你的本机文件。',
  whoami: 'demo-user（模拟）',
});
let count = 0, active = null, height = 286, dragging = false;
const prefix = type => type === 'CMD' ? 'demo>' : 'PS demo>';
function setHeight(value) {
  const max = Math.max(150, Math.min(490, window.innerHeight - 153));
  height = Math.min(max, Math.max(146, value));
  dock.style.setProperty('--dock-h', height + 'px');
  resize.setAttribute('aria-valuemin', '146');
  resize.setAttribute('aria-valuemax', String(max));
  resize.setAttribute('aria-valuenow', String(height));
}
function line(text, style = '') { return { text, style }; }
function newSession(type) {
  const id = ++count;
  records.set(id, { id, type, draft: '', entries: [
    line(type + ' · 模拟会话 ' + id),
    line('输入 help 查看可用示例，所有输出均为模拟。', 'hint'),
  ]});
  active = id;
}
function unfold(open) {
  el('fold').setAttribute('aria-expanded', String(open));
  dock.classList.toggle('is-folded', !open);
  el('dock-body').hidden = !open;
  resize.tabIndex = open ? 0 : -1;
  resize.setAttribute('aria-disabled', String(!open));
}
function render({ focusInput = false, focusSession = false } = {}) {
  const current = records.get(active);
  const tabs = [];
  for (const record of records.values()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = record.type + ' ' + record.id;
    b.setAttribute('aria-pressed', String(record === current));
    b.addEventListener('click', () => {
      active = record.id; unfold(true); render({ focusSession: true });
    });
    tabs.push(b);
  }
  sessions.replaceChildren(...tabs);
  let selected = sessions.querySelector('[aria-pressed=true]');
  if (selected) selected.scrollIntoView({block:'nearest',inline:'nearest'});
  el('role').textContent = current?.type ?? '未打开会话';
  el('empty').hidden = !!current;
  el('composer').hidden = !current;
  el('end').disabled = !current;
  el('add').disabled = records.size >= 12;
  el('prompt').textContent = current ? prefix(current.type) : '';
  input.value = current?.draft ?? '';
  transcript.replaceChildren(...(current?.entries ?? []).map(({ text, style }) => {
    const p = document.createElement('p');
    p.className = style; p.textContent = text; return p;
  }));
  transcript.scrollTop = transcript.scrollHeight;
  if(focusSession) selected?.focus();
  if(focusInput && current) input.focus();
}
el('fold').addEventListener('click', () => unfold(el('fold').getAttribute('aria-expanded') === 'false'));
el('add').addEventListener('click', () => { newSession(el('profile').value); unfold(true); render({ focusInput:true }); });
el('end').addEventListener('click', () => {
  records.delete(active); active = [...records.keys()].at(-1) ?? null; render({ focusSession:true });
  if(active === null) el('add').focus();
});
input.addEventListener('input', () => { if (records.has(active)) records.get(active).draft = input.value; });
el('composer').addEventListener('submit', event => {
  event.preventDefault();
  const record = records.get(active), text = input.value.trim();
  if (!record || !text) return;
  record.draft = '';
  const key = text.toLowerCase();
  if (key === 'cls') record.entries = [];
  else {
    const response = Object.hasOwn(fixture, key) ? fixture[key] : '预览不运行这条输入。输入 help 查看示例。';
    record.entries.push(line(prefix(record.type) + ' ' + text, 'entry'), line(response));
    record.entries.splice(0, Math.max(0, record.entries.length - 80));
  }
  render({ focusInput:true });
});
resize.addEventListener('pointerdown', e => {
  if (dock.classList.contains('is-folded') || e.button !== 0) return;
  resize.setPointerCapture(e.pointerId); dragging = true;
});
resize.addEventListener('pointermove', e => {
  if (dragging) setHeight(window.innerHeight - e.clientY - document.querySelector('.status').offsetHeight - 4);
});
for (const event of ['pointerup','pointercancel','lostpointercapture']) resize.addEventListener(event, () => { dragging = false; });
resize.addEventListener('keydown', e => {
  if (dock.classList.contains('is-folded') || !['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
  e.preventDefault(); setHeight(e.key === 'Home' ? 146 : e.key === 'End' ? 800 : height + (e.key === 'ArrowUp' ? 20 : -20));
});
window.addEventListener('resize', () => setHeight(height));
newSession('PowerShell'); newSession('CMD'); active = 1;
records.get(1).entries.push(line('PS demo> dir','entry'), line(fixture.dir));
setHeight(height); render();
