import assert from 'node:assert/strict';
import { test } from 'node:test';

const load = () => import('../../../../apps/terminal/src/terminal-input.ts');

const bytes = s => new TextEncoder().encode(s).length;

test('T63-I01 splitInputChunks keeps every chunk within 4096 UTF-8 bytes and code-point safe', async () => {
  const { splitInputChunks, TERMINAL_INPUT_CHUNK_BYTES } = await load();
  assert.equal(TERMINAL_INPUT_CHUNK_BYTES, 4096);
  assert.deepEqual(splitInputChunks(''), []);
  assert.deepEqual(splitInputChunks('abc'), ['abc']);
  assert.deepEqual(splitInputChunks('abc', 2), ['ab', 'c']);

  const ascii = 'a'.repeat(5000);
  const asciiChunks = splitInputChunks(ascii);
  assert.deepEqual(asciiChunks.map(c => bytes(c)), [4096, 904]);
  assert.equal(asciiChunks.join(''), ascii);

  const chinese = '测'.repeat(2000);
  const chineseChunks = splitInputChunks(chinese);
  assert.equal(chineseChunks.length, 2);
  assert.equal(chineseChunks.join(''), chinese);
  for (const chunk of chineseChunks) {
    assert.ok(bytes(chunk) <= 4096);
    assert.equal(chunk.isWellFormed(), true);
  }

  const emoji = '😀'.repeat(1100);
  const emojiChunks = splitInputChunks(emoji);
  assert.equal(emojiChunks.join(''), emoji);
  for (const chunk of emojiChunks) {
    assert.ok(bytes(chunk) <= 4096);
    assert.equal(chunk.isWellFormed(), true);
  }

  const mixed = 'a😀b';
  assert.deepEqual(splitInputChunks(mixed, 5), ['a😀', 'b']);
  assert.deepEqual(splitInputChunks('中文abc', 4), ['中', '文a', 'bc']);
  for (let i = 0; i < 200; i++) {
    const random = Array.from({ length: 120 }, (_, index) => {
      const code = index % 5 === 0 ? 0x1f600 + (i % 4) : 0x4e00 + ((i * 13 + index) % 200);
      return String.fromCodePoint(code);
    }).join('');
    const chunks = splitInputChunks(random);
    assert.equal(chunks.join(''), random);
    for (const chunk of chunks) {
      assert.ok(bytes(chunk) <= 4096);
      assert.equal(chunk.isWellFormed(), true);
    }
  }
});

test('T63-I02 per-session queue bounds pending input at 64 KiB, rejects overflow and clears', async () => {
  const { TerminalInputQueue, TERMINAL_PENDING_INPUT_BYTES } = await load();
  assert.equal(TERMINAL_PENDING_INPUT_BYTES, 65536);
  const queue = new TerminalInputQueue();
  assert.equal(queue.peek(), null);
  assert.equal(queue.pendingBytes(), 0);
  assert.equal(queue.size(), 0);

  assert.deepEqual(queue.enqueue('ab'), { accepted: true });
  assert.equal(queue.peek(), 'ab');
  assert.equal(queue.pendingBytes(), 2);
  assert.deepEqual(queue.enqueue('cd'), { accepted: true });
  assert.equal(queue.peek(), 'ab');
  assert.equal(queue.size(), 2);
  assert.equal(queue.pendingBytes(), 4);
  queue.ack();
  assert.equal(queue.peek(), 'cd');
  assert.equal(queue.pendingBytes(), 2);
  queue.ack();
  assert.equal(queue.peek(), null);
  assert.equal(queue.pendingBytes(), 0);

  const big = '中'.repeat(21845);
  assert.equal(bytes(big), 65535);
  assert.deepEqual(queue.enqueue(big), { accepted: true });
  assert.equal(queue.pendingBytes(), 65535);
  assert.deepEqual(queue.enqueue('a'), { accepted: true });
  assert.equal(queue.pendingBytes(), 65536);
  assert.deepEqual(queue.enqueue('b'), { accepted: false, reason: 'limit' });
  assert.equal(queue.pendingBytes(), 65536);
  const first = queue.peek();
  assert.equal(typeof first, 'string');
  assert.ok(bytes(first) <= 4096);
  assert.equal(bytes(first) % 3, 0, 'chunk must not split a 3-byte code point');
  queue.clear();
  assert.equal(queue.pendingBytes(), 0);
  assert.equal(queue.peek(), null);
  assert.equal(queue.size(), 0);
  assert.deepEqual(queue.enqueue('after-clear'), { accepted: true });

  const empty = new TerminalInputQueue();
  assert.deepEqual(empty.enqueue(''), { accepted: true });
  assert.equal(empty.peek(), null);
  assert.equal(empty.pendingBytes(), 0);
});

test('T63-I03 normalizeTerminalSize clamps to legal ranges and falls back for invalid input', async () => {
  const { normalizeTerminalSize } = await load();
  assert.deepEqual(normalizeTerminalSize(80, 24), { cols: 80, rows: 24 });
  assert.deepEqual(normalizeTerminalSize(101, 37), { cols: 101, rows: 37 });
  assert.deepEqual(normalizeTerminalSize(0, 0), { cols: 2, rows: 2 });
  assert.deepEqual(normalizeTerminalSize(-5, 1), { cols: 2, rows: 2 });
  assert.deepEqual(normalizeTerminalSize(501, 201), { cols: 500, rows: 200 });
  assert.deepEqual(normalizeTerminalSize(80.9, 24.9), { cols: 80, rows: 24 });
  assert.deepEqual(normalizeTerminalSize(Number.NaN, 24), { cols: 80, rows: 24 });
  assert.deepEqual(normalizeTerminalSize(Infinity, -Infinity), { cols: 80, rows: 24 });
  assert.deepEqual(normalizeTerminalSize('80', 24), { cols: 80, rows: 24 });
  for (const [cols, rows] of [[0, 0], [500.4, 200.9], [80, 24], [2, 2]]) {
    const size = normalizeTerminalSize(cols, rows);
    assert.ok(Number.isInteger(size.cols) && size.cols >= 2 && size.cols <= 500);
    assert.ok(Number.isInteger(size.rows) && size.rows >= 2 && size.rows <= 200);
  }
});

test('T63-I04 phase labels, interaction gates and fixed Chinese copy match the frozen contract', async () => {
  const {
    TERMINAL_COPY, terminalPhaseLabel, canWritePhase, canInterruptPhase, canRequestClose, closeButtonLabel
  } = await load();
  const labels = {
    pendingApproval: '等待本机确认',
    starting: '启动中',
    running: '运行中',
    closing: '正在结束',
    closed: '会话已结束',
    failed: '会话启动或清理失败'
  };
  for (const [phase, label] of Object.entries(labels)) {
    assert.equal(terminalPhaseLabel(phase), label);
    assert.equal(terminalPhaseLabel(phase, true), label);
  }
  for (const phase of ['pendingApproval', 'starting', 'running', 'closing', 'closed', 'failed', 'unknown']) {
    assert.equal(canWritePhase(phase), phase === 'running');
    assert.equal(canInterruptPhase(phase), phase === 'running');
  }
  for (const phase of ['pendingApproval', 'starting', 'running']) {
    assert.equal(canRequestClose(phase), true);
  }
  for (const phase of ['closing', 'closed', 'failed', 'unknown']) {
    assert.equal(canRequestClose(phase), false);
  }
  assert.equal(closeButtonLabel('pendingApproval'), '取消');
  for (const phase of ['starting', 'running', 'closing', 'closed', 'failed']) {
    assert.equal(closeButtonLabel(phase), '结束会话');
  }
  assert.equal(TERMINAL_COPY.emptyTitle, '暂无终端会话');
  assert.match(TERMINAL_COPY.emptyHint, /新建终端/);
  assert.equal(TERMINAL_COPY.pageOwnedHint, '会话由应用持有，关闭页面不会自动结束。');
  assert.equal(TERMINAL_COPY.pendingNotice, '请在本机弹出的确认窗口中操作。');
  assert.equal(TERMINAL_COPY.gapNotice, '仅显示最近输出，更早内容可能未显示。');
  assert.equal(TERMINAL_COPY.backpressureNotice, '输入过于频繁，已限制。');
  assert.equal(TERMINAL_COPY.approvalClosedNotice, '本机审批未通过、已取消或超时，会话未启动。');
  assert.equal(TERMINAL_COPY.cleanupWarning, '终端清理未确认，请重启应用。');
  assert.equal(TERMINAL_COPY.reconnectNotice, '连接已断开，正在重新接入…');
  assert.equal(TERMINAL_COPY.disabledNotice, '终端服务未启用');
  assert.equal(TERMINAL_COPY.newButton, '新建终端');
  assert.equal(TERMINAL_COPY.projectDefaultHint, '默认选中第一项，可更改');
  assert.equal(TERMINAL_COPY.shortcutsHint, '快捷键：Ctrl+C 中断当前命令，Ctrl+V 粘贴，Ctrl+Shift+C 复制选中文本。');
  assert.equal(Object.isFrozen(TERMINAL_COPY), true);
});
