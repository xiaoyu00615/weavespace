import { useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { terminalErrorMessage } from '../../../../packages/contracts/terminal.ts';
import type {
  TerminalAttachEvent, TerminalClient, TerminalCleanup, TerminalSession
} from '../terminal-client.ts';
import { TerminalClientFailure } from '../terminal-client.ts';
import {
  TERMINAL_COPY, TerminalInputQueue, canWritePhase, normalizeTerminalSize,
  type TerminalUiPhase
} from '../terminal-input.ts';
import { createXtermController, type XtermController } from '../xterm-controller.ts';

export interface TerminalViewportProps {
  readonly empty: boolean;
  readonly children?: ReactNode;
}

export function TerminalViewport(props: TerminalViewportProps) {
  return (
    <section className="ws-terminal__viewport" data-testid="terminal-viewport" aria-label="终端输出">
      {props.empty ? (
        <div className="ws-terminal__empty" data-testid="terminal-empty">
          <p className="ws-terminal__empty-title">{TERMINAL_COPY.emptyTitle}</p>
          <p className="ws-terminal__empty-hint">{TERMINAL_COPY.emptyHint}</p>
          <p className="ws-terminal__empty-hint">{TERMINAL_COPY.shortcutsHint}</p>
          <p className="ws-terminal__empty-hint">{TERMINAL_COPY.pageOwnedHint}</p>
        </div>
      ) : props.children}
    </section>
  );
}

export interface SessionUpdate {
  readonly snapshot?: TerminalSession;
  readonly phase?: TerminalUiPhase;
  readonly faulted?: boolean;
  readonly generation?: number;
  readonly gap?: boolean;
  readonly cleanup?: TerminalCleanup;
  readonly reconnecting?: boolean;
  readonly everActive?: boolean;
}

export interface SessionTerminalProps {
  readonly client: TerminalClient;
  readonly session: TerminalSession;
  readonly active: boolean;
  readonly onUpdate: (sessionId: string, update: SessionUpdate) => void;
  readonly onNotice: (message: string | null) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export function SessionTerminal(props: SessionTerminalProps) {
  const { client } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<XtermController | null>(null);
  const queueRef = useRef<TerminalInputQueue | null>(null);
  const pumpingRef = useRef(false);
  const aliveRef = useRef(true);
  const sessionRef = useRef(props.session);
  sessionRef.current = props.session;
  const updateRef = useRef(props.onUpdate);
  updateRef.current = props.onUpdate;
  const noticeRef = useRef(props.onNotice);
  noticeRef.current = props.onNotice;

  const getQueue = useCallback((): TerminalInputQueue => {
    if (queueRef.current === null) queueRef.current = new TerminalInputQueue();
    return queueRef.current;
  }, []);

  const pump = useCallback(async (): Promise<void> => {
    if (pumpingRef.current) return;
    pumpingRef.current = true;
    try {
      for (;;) {
        const current = sessionRef.current;
        if (!aliveRef.current || !canWritePhase(current.phase)) {
          getQueue().clear();
          return;
        }
        const queue = getQueue();
        const chunk = queue.peek();
        if (chunk === null) return;
        let accepted: boolean;
        try {
          accepted = await client.write(
            { sessionId: current.sessionId, generation: current.generation },
            chunk
          );
        } catch (error) {
          queue.clear();
          if (aliveRef.current && error instanceof TerminalClientFailure &&
              error.code !== 'ERR_TERMINAL_NOT_RUNNING' && error.code !== 'ERR_TERMINAL_NOT_FOUND' &&
              error.code !== 'ERR_TERMINAL_UNAVAILABLE' && error.code !== 'ERR_TERMINAL_FORBIDDEN' &&
              error.code !== 'ERR_TERMINAL_DISABLED') {
            noticeRef.current(error.message);
          }
          return;
        }
        const latest = sessionRef.current;
        if (!aliveRef.current || latest.sessionId !== current.sessionId ||
            latest.generation !== current.generation) {
          queue.clear();
          return;
        }
        if (!canWritePhase(latest.phase)) {
          queue.clear();
          return;
        }
        if (accepted) {
          queue.ack();
          continue;
        }
        noticeRef.current(TERMINAL_COPY.backpressureNotice);
        await delay(60);
      }
    } finally {
      pumpingRef.current = false;
    }
  }, [client, getQueue]);

  const sendResize = useCallback(async (cols: number, rows: number): Promise<void> => {
    const current = sessionRef.current;
    if (!aliveRef.current || !canWritePhase(current.phase)) return;
    const size = normalizeTerminalSize(cols, rows);
    try {
      await client.resize(
        { sessionId: current.sessionId, generation: current.generation },
        size.cols,
        size.rows
      );
    } catch (error) {
      if (aliveRef.current && error instanceof TerminalClientFailure &&
          error.code !== 'ERR_TERMINAL_NOT_RUNNING' && error.code !== 'ERR_TERMINAL_NOT_FOUND' &&
          error.code !== 'ERR_TERMINAL_UNAVAILABLE' && error.code !== 'ERR_TERMINAL_FORBIDDEN' &&
          error.code !== 'ERR_TERMINAL_DISABLED') {
        noticeRef.current(error.message);
      }
    }
  }, [client]);

  useEffect(() => {
    aliveRef.current = true;
    const container = containerRef.current;
    if (!container) return;
    const controller = createXtermController({
      container,
      onInput: (text) => {
        if (!canWritePhase(sessionRef.current.phase)) return;
        const result = getQueue().enqueue(text);
        if (!result.accepted) {
          noticeRef.current(TERMINAL_COPY.backpressureNotice);
          return;
        }
        void pump();
      },
      onResize: (cols, rows) => {
        void sendResize(cols, rows);
      },
      onCopyError: () => {
        noticeRef.current(TERMINAL_COPY.defaultOperationError);
      }
    });
    controllerRef.current = controller;
    controller.setInteractive(canWritePhase(sessionRef.current.phase));
    controller.fit();
    return () => {
      aliveRef.current = false;
      controllerRef.current = null;
      pumpingRef.current = false;
      queueRef.current?.clear();
      controller.dispose();
    };
  }, [getQueue, pump, sendResize]);

  useEffect(() => {
    const sessionId = props.session.sessionId;
    if (sessionRef.current.phase === 'closed' || sessionRef.current.phase === 'failed') return;
    let stopped = false;
    let sawClosed = false;
    let generation = sessionRef.current.generation;
    const abort = new AbortController();

    const handleEvent = (event: TerminalAttachEvent): void => {
      if (stopped) return;
      switch (event.type) {
        case 'attached': {
          const snapshot = event.session;
          const activeNow = snapshot.phase === 'starting' || snapshot.phase === 'running' ||
            snapshot.phase === 'closing';
          generation = snapshot.generation;
          updateRef.current(sessionId, {
            snapshot,
            gap: event.gap,
            phase: snapshot.phase,
            faulted: snapshot.faulted,
            generation: snapshot.generation,
            reconnecting: false,
            ...(activeNow ? { everActive: true } : {})
          });
          break;
        }
        case 'buffer':
          controllerRef.current?.write(event.text);
          break;
        case 'output':
          controllerRef.current?.write(event.text);
          break;
        case 'state': {
          const activeNow = event.phase === 'starting' || event.phase === 'running' ||
            event.phase === 'closing';
          updateRef.current(sessionId, {
            phase: event.phase,
            faulted: event.faulted,
            reconnecting: false,
            ...(activeNow ? { everActive: true } : {})
          });
          if (event.phase !== 'running') queueRef.current?.clear();
          break;
        }
        case 'closed':
          sawClosed = true;
          queueRef.current?.clear();
          updateRef.current(sessionId, {
            phase: event.phase,
            cleanup: event.cleanup,
            reconnecting: false
          });
          break;
      }
    };

    const run = async (): Promise<void> => {
      for (;;) {
        if (stopped || abort.signal.aborted) return;
        try {
          await client.attach(
            { sessionId, generation },
            handleEvent,
            abort.signal,
            () => {
              if (!stopped) noticeRef.current(terminalErrorMessage('ERR_TERMINAL_UNAVAILABLE'));
            }
          );
          if (stopped || abort.signal.aborted || sawClosed) return;
        } catch (error) {
          if (stopped || abort.signal.aborted) return;
          const code = error instanceof TerminalClientFailure ? error.code : 'ERR_TERMINAL_UNAVAILABLE';
          if (code === 'ERR_TERMINAL_NOT_FOUND') {
            try {
              const list = await client.sessions();
              if (stopped || abort.signal.aborted) return;
              const found = list.find((item) => item.sessionId === sessionId);
              if (found) {
                generation = found.generation;
                updateRef.current(sessionId, {
                  snapshot: found,
                  phase: found.phase,
                  faulted: found.faulted,
                  generation: found.generation,
                  reconnecting: false
                });
                if (found.phase !== 'closed' && found.phase !== 'failed') continue;
              }
            } catch {
              // Fall through to stop reconnecting.
            }
            updateRef.current(sessionId, { reconnecting: false });
            return;
          }
          if (code === 'ERR_TERMINAL_DISABLED' || code === 'ERR_TERMINAL_FORBIDDEN') {
            if (!stopped) noticeRef.current(terminalErrorMessage(code));
            updateRef.current(sessionId, { reconnecting: false });
            return;
          }
        }
        updateRef.current(sessionId, { reconnecting: true });
        await delay(800);
        if (stopped || abort.signal.aborted) return;
        try {
          const list = await client.sessions();
          if (stopped || abort.signal.aborted) return;
          const found = list.find((item) => item.sessionId === sessionId);
          if (!found || found.phase === 'closed' || found.phase === 'failed') {
            if (found) {
              updateRef.current(sessionId, {
                snapshot: found,
                phase: found.phase,
                faulted: found.faulted,
                reconnecting: false
              });
            } else {
              updateRef.current(sessionId, { reconnecting: false });
            }
            return;
          }
          generation = found.generation;
          updateRef.current(sessionId, {
            snapshot: found,
            phase: found.phase,
            faulted: found.faulted,
            generation: found.generation,
            reconnecting: false
          });
        } catch {
          // Retry on the next loop after the delay.
        }
      }
    };
    void run();
    return () => {
      stopped = true;
      abort.abort();
    };
  }, [client, props.session.sessionId]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    const interactive = canWritePhase(props.session.phase);
    controller.setInteractive(interactive);
    if (!interactive) {
      queueRef.current?.clear();
      return;
    }
    controller.fit();
    const size = controller.size();
    void sendResize(size.cols, size.rows);
    void pump();
  }, [props.session.phase, props.session.generation, pump, sendResize]);

  useEffect(() => {
    if (!props.active) return;
    const controller = controllerRef.current;
    if (!controller) return;
    controller.fit();
    const size = controller.size();
    void sendResize(size.cols, size.rows);
  }, [props.active, sendResize]);

  return (
    <div
      className="ws-terminal__pane"
      data-session-id={props.session.sessionId}
      data-active={props.active ? 'true' : 'false'}
      hidden={!props.active}
    >
      <div ref={containerRef} className="ws-terminal__xterm" data-testid="terminal-xterm" />
    </div>
  );
}
