/** Pure terminal input queueing, sizing and fixed copy. No DOM, network or storage. */

export const TERMINAL_INPUT_CHUNK_BYTES = 4096;
export const TERMINAL_PENDING_INPUT_BYTES = 65536;

const encoder = new TextEncoder();

export type TerminalUiPhase =
  | 'pendingApproval' | 'starting' | 'running' | 'closing' | 'closed' | 'failed';

/** Split text into UTF-8 byte-bounded chunks without breaking code points or surrogate pairs. */
export function splitInputChunks(text: string, maxBytes: number = TERMINAL_INPUT_CHUNK_BYTES): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const limit = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : TERMINAL_INPUT_CHUNK_BYTES;
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const point of text) {
    const size = encoder.encode(point).length;
    if (currentBytes + size > limit && current.length > 0) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += point;
    currentBytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export type InputEnqueueResult =
  | Readonly<{ accepted: true }>
  | Readonly<{ accepted: false; reason: 'limit' }>;

const ACCEPTED: InputEnqueueResult = Object.freeze({ accepted: true as const });
const LIMIT: InputEnqueueResult = Object.freeze({ accepted: false as const, reason: 'limit' as const });

/** Per-session bounded pending-input queue. In-flight chunk stays at the front until acked. */
export class TerminalInputQueue {
  readonly #chunks: { text: string; bytes: number }[] = [];
  #bytes = 0;

  enqueue(text: string): InputEnqueueResult {
    if (typeof text !== 'string' || text.length === 0) return ACCEPTED;
    const total = encoder.encode(text).length;
    if (this.#bytes + total > TERMINAL_PENDING_INPUT_BYTES) return LIMIT;
    for (const chunk of splitInputChunks(text)) {
      const bytes = encoder.encode(chunk).length;
      this.#chunks.push({ text: chunk, bytes });
      this.#bytes += bytes;
    }
    return ACCEPTED;
  }

  peek(): string | null {
    return this.#chunks[0]?.text ?? null;
  }

  ack(): void {
    const first = this.#chunks.shift();
    if (first) this.#bytes -= first.bytes;
  }

  clear(): void {
    this.#chunks.length = 0;
    this.#bytes = 0;
  }

  pendingBytes(): number {
    return this.#bytes;
  }

  size(): number {
    return this.#chunks.length;
  }
}

export function normalizeTerminalSize(cols: unknown, rows: unknown): Readonly<{ cols: number; rows: number }> {
  const c = typeof cols === 'number' && Number.isFinite(cols) ? Math.trunc(cols) : 80;
  const r = typeof rows === 'number' && Number.isFinite(rows) ? Math.trunc(rows) : 24;
  return Object.freeze({
    cols: Math.min(500, Math.max(2, c)),
    rows: Math.min(200, Math.max(2, r))
  });
}

export function terminalPhaseLabel(phase: unknown, _faulted = false): string {
  switch (phase) {
    case 'pendingApproval': return '等待本机确认';
    case 'starting': return '启动中';
    case 'running': return '运行中';
    case 'closing': return '正在结束';
    case 'closed': return '会话已结束';
    case 'failed': return '会话启动或清理失败';
    default: return '状态未知';
  }
}

export function canWritePhase(phase: unknown): boolean {
  return phase === 'running';
}

export function canInterruptPhase(phase: unknown): boolean {
  return phase === 'running';
}

export function canRequestClose(phase: unknown): boolean {
  return phase === 'pendingApproval' || phase === 'starting' || phase === 'running';
}

export function closeButtonLabel(phase: unknown): string {
  return phase === 'pendingApproval' ? '取消' : '结束会话';
}

export const TERMINAL_COPY = Object.freeze({
  emptyTitle: '暂无终端会话',
  emptyHint: '点击“新建终端”选择项目与配置，本机确认后即可开始。',
  shortcutsHint: '快捷键：Ctrl+C 中断当前命令，Ctrl+V 粘贴，Ctrl+Shift+C 复制选中文本。',
  pageOwnedHint: '会话由应用持有，关闭页面不会自动结束。',
  externalChangeHint: '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。',
  newButton: '新建终端',
  projectDefaultHint: '默认选中第一项，可更改',
  projectFollowHint: '默认跟随当前项目，可更改',
  pendingNotice: '请在本机弹出的确认窗口中操作。',
  gapNotice: '仅显示最近输出，更早内容可能未显示。',
  backpressureNotice: '输入过于频繁，已限制。',
  approvalClosedNotice: '本机审批未通过、已取消或超时，会话未启动。',
  cleanupWarning: '终端清理未确认，请重启应用。',
  reconnectNotice: '连接已断开，正在重新接入…',
  projectRevokedNotice: '项目已不可用或授权已撤销，会话已关闭。',
  sessionLostNotice: '会话已不存在（应用可能已重启），请移除该标签后重新新建。',
  disabledNotice: '终端服务未启用',
  noProjects: '没有可用的授权项目，暂时无法新建会话。',
  noProfiles: '没有可用的终端配置。',
  submitting: '正在请求本机确认…',
  cancelButton: '取消',
  closeButton: '结束会话',
  interruptButton: '中断',
  newPanelTitle: '新建终端会话',
  projectLabel: '项目',
  profileLabel: '配置',
  createButton: '确认新建',
  settingsButton: '设置',
  settingsTitle: '终端设置',
  settingsDefaultProfileLabel: '默认配置',
  settingsProfileAuto: '自动选择第一项',
  settingsFollowLabel: '新建会话跟随当前项目',
  settingsFontSizeLabel: '字号（12–20）',
  settingsCursorBlinkLabel: '光标闪烁',
  settingsSaveButton: '保存',
  settingsCloseButton: '关闭',
  settingsSaving: '正在保存…',
  settingsReadWarning: '终端设置读取失败，已使用默认设置。',
  defaultOperationError: '操作未完成，请稍后重试'
});
