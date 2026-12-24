import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { normalizeTerminalSize } from './terminal-input.ts';

export interface XtermControllerOptions {
  readonly container: HTMLElement;
  readonly onInput: (text: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onCopyError?: () => void;
  readonly fontSize?: number;
  readonly cursorBlink?: boolean;
}

export interface XtermController {
  write(text: string): void;
  reset(): void;
  setInteractive(interactive: boolean): void;
  applySettings(settings: Readonly<{fontSize: number; cursorBlink: boolean}>): void;
  fit(): void;
  focus(): void;
  size(): Readonly<{ cols: number; rows: number }>;
  dispose(): void;
}

const RESIZE_DEBOUNCE_MS = 150;
const FONT_SIZE_MIN = 12;
const FONT_SIZE_MAX = 20;
const FONT_SIZE_DEFAULT = 13;

function normalizeFontSize(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= FONT_SIZE_MIN && value <= FONT_SIZE_MAX
    ? value
    : FONT_SIZE_DEFAULT;
}

export function createXtermController(options: XtermControllerOptions): XtermController {
  const fitAddon = new FitAddon();
  const terminal = new Terminal({
    allowProposedApi: false,
    cursorBlink: options.cursorBlink ?? false,
    scrollback: 500,
    convertEol: false,
    disableStdin: true,
    fontFamily: 'Consolas, "Cascadia Mono", "Microsoft YaHei UI", monospace',
    fontSize: options.fontSize ?? 13,
    lineHeight: 1.15,
    theme: {
      background: '#fbfbfc',
      foreground: '#1f2933',
      cursor: '#374151',
      cursorAccent: '#fbfbfc',
      selectionBackground: '#cbd5e1',
      selectionForeground: '#1f2933'
    }
  });
  terminal.loadAddon(fitAddon);
  terminal.open(options.container);

  let interactive = false;
  let disposed = false;
  let resizeTimer: number | null = null;
  let lastCols = 0;
  let lastRows = 0;

  terminal.onData((data) => {
    if (!disposed && interactive && data.length > 0) options.onInput(data);
  });

  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    if (event.ctrlKey && event.shiftKey && !event.altKey && (event.key === 'C' || event.key === 'c')) {
      if (terminal.hasSelection()) {
        const selection = terminal.getSelection();
        if (selection.length > 0) {
          try {
            const area = document.createElement('textarea');
            area.value = selection;
            area.setAttribute('readonly', '');
            area.className = 'ws-terminal__clipboard-proxy';
            document.body.appendChild(area);
            area.select();
            let copied = false;
            try {
              copied = document.execCommand('copy');
            } finally {
              area.remove();
              terminal.focus();
            }
            if (!copied) options.onCopyError?.();
          } catch {
            options.onCopyError?.();
          }
        }
      }
      return false;
    }
    return true;
  });

  function emitResize(): void {
    if (disposed) return;
    const size = normalizeTerminalSize(terminal.cols, terminal.rows);
    if (size.cols === lastCols && size.rows === lastRows) return;
    lastCols = size.cols;
    lastRows = size.rows;
    options.onResize(size.cols, size.rows);
  }

  function fitNow(): void {
    if (disposed) return;
    if (options.container.clientWidth <= 0 || options.container.clientHeight <= 0) return;
    const proposed = fitAddon.proposeDimensions();
    if (!proposed) return;
    const clamped = normalizeTerminalSize(proposed.cols, proposed.rows);
    if (clamped.cols !== proposed.cols || clamped.rows !== proposed.rows) {
      terminal.resize(clamped.cols, clamped.rows);
    } else {
      fitAddon.fit();
    }
    emitResize();
  }

  function scheduleFit(): void {
    if (disposed) return;
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      fitNow();
    }, RESIZE_DEBOUNCE_MS) as unknown as number;
  }

  const observer = new ResizeObserver(() => scheduleFit());
  observer.observe(options.container);

  return {
    write(text: string): void {
      if (!disposed && text.length > 0) terminal.write(text);
    },
    reset(): void {
      if (!disposed) terminal.reset();
    },
    setInteractive(enabled: boolean): void {
      if (disposed) return;
      interactive = enabled;
      terminal.options.disableStdin = !enabled;
    },
    applySettings(settings: Readonly<{fontSize: number; cursorBlink: boolean}>): void {
      if (disposed) return;
      terminal.options.fontSize = normalizeFontSize(settings.fontSize);
      terminal.options.cursorBlink = settings.cursorBlink === true;
      fitNow();
    },
    fit(): void {
      fitNow();
    },
    focus(): void {
      if (!disposed) terminal.focus();
    },
    size(): Readonly<{ cols: number; rows: number }> {
      return normalizeTerminalSize(terminal.cols, terminal.rows);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      observer.disconnect();
      terminal.dispose();
    }
  };
}
