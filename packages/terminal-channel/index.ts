import net from 'node:net';
import {createHash, timingSafeEqual} from 'node:crypto';
import {exactData} from '../contracts/terminal.ts';

/** Bounded JSON frame over a private named pipe (control and PTY envelope messages). */
export const TERMINAL_CHANNEL_MAX_FRAME = 256 * 1024;
const HELLO_KIND = 'terminal-channel-hello';

export type ChannelMessage = Readonly<Record<string, unknown>>;
export type ChannelFault = 'closed' | 'protocol-fault';

export interface TerminalChannel {
  send(message: unknown): boolean;
  /** Resolves when all frames handed to `send` have been flushed to the OS pipe. */
  flush(timeoutMs?: number): Promise<void>;
  onMessage(listener: (message: ChannelMessage) => void): void;
  onFault(listener: (reason: ChannelFault) => void): void;
  close(): void;
}

export interface ChannelServer {
  accept(timeoutMs: number): Promise<TerminalChannel>;
  close(): void;
}

function parseOptions(raw: unknown): {path: string; token: string} {
  const o = exactData(raw, ['path', 'token']);
  if (!o) throw Error('Invalid channel options');
  if (typeof o.path !== 'string' || o.path.length < 3 || o.path.length > 256 || o.path.includes('\0')) {
    throw Error('Invalid channel path');
  }
  if (typeof o.token !== 'string' || o.token.length < 32 || o.token.length > 256 || o.token.includes('\0')) {
    throw Error('Invalid channel token');
  }
  return {path: o.path, token: o.token};
}

function encodeFrame(message: unknown): Buffer {
  let json: string | undefined;
  try { json = JSON.stringify(message); } catch { throw Error('channel message is not JSON-serializable'); }
  if (typeof json !== 'string') throw Error('channel message is not JSON-serializable');
  const body = Buffer.from(json, 'utf8');
  if (body.length === 0 || body.length > TERMINAL_CHANNEL_MAX_FRAME) {
    throw Error('channel frame exceeds 256 KiB limit');
  }
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

function tokenMatches(expected: string, actual: string): boolean {
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(actual, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function attachReader(
  socket: net.Socket,
  initial: Buffer,
  onFrame: (message: ChannelMessage) => void,
  onFault: () => void
): void {
  let buffer: Buffer<ArrayBufferLike> = initial;
  let stopped = false;
  const processBuffer = (): void => {
    while (!stopped) {
      if (buffer.length < 4) return;
      const length = buffer.readUInt32BE(0);
      if (length === 0 || length > TERMINAL_CHANNEL_MAX_FRAME) { stopped = true; onFault(); return; }
      if (buffer.length < 4 + length) return;
      const text = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = Buffer.from(buffer.subarray(4 + length));
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { stopped = true; onFault(); return; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { stopped = true; onFault(); return; }
      onFrame(parsed as ChannelMessage);
    }
  };
  socket.on('data', (chunk: Buffer) => {
    if (stopped) return;
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    processBuffer();
  });
  if (buffer.length > 0) processBuffer();
}

function createChannel(socket: net.Socket, initial: Buffer): TerminalChannel {
  let closed = false;
  let faultReason: ChannelFault | undefined;
  let messageListener: ((message: ChannelMessage) => void) | undefined;
  let faultListener: ((reason: ChannelFault) => void) | undefined;
  const pending: ChannelMessage[] = [];
  let pendingWrites = 0;
  const flushWaiters: Array<{resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout}> = [];

  function resolveFlushWaiters(): void {
    const waiters = flushWaiters.splice(0, flushWaiters.length);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  function rejectFlushWaiters(error: Error): void {
    const waiters = flushWaiters.splice(0, flushWaiters.length);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  function finish(reason: ChannelFault): void {
    if (closed) return;
    closed = true;
    faultReason = reason;
    rejectFlushWaiters(Error('channel closed'));
    socket.destroy();
    if (faultListener) faultListener(reason);
  }

  socket.on('error', () => { /* close event carries the outcome */ });
  socket.on('close', () => finish('closed'));
  attachReader(socket, initial, (message) => {
    if (closed) return;
    if (messageListener) messageListener(message);
    else if (pending.length < 64) pending.push(message);
    else finish('protocol-fault');
  }, () => finish('protocol-fault'));

  return {
    send(message) {
      if (closed) return false;
      const frame = encodeFrame(message);
      pendingWrites++;
      try {
        // A queued write below or above the socket high-water mark was accepted.
        // Callers bound in-flight frames with their own credits and use flush()
        // to await OS-pipe drainage; false means closed or faulted, never a
        // merely buffered frame (returning socket.write's boolean would make
        // callers misread backpressure as failure and retry/duplicate input).
        socket.write(frame, (error) => {
          pendingWrites--;
          if (error) {
            if (!closed) finish('closed');
            return;
          }
          if (!closed && pendingWrites === 0) resolveFlushWaiters();
        });
      } catch {
        pendingWrites--;
        finish('protocol-fault');
        return false;
      }
      return true;
    },
    flush(timeoutMs = 5000) {
      if (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
        return Promise.reject(Error('Invalid channel flush timeout'));
      }
      if (closed) return Promise.reject(Error('channel closed'));
      if (pendingWrites === 0) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const waiter = {resolve, reject, timer: setTimeout(() => {
          const index = flushWaiters.indexOf(waiter);
          if (index >= 0) flushWaiters.splice(index, 1);
          reject(Error('channel flush timeout'));
        }, timeoutMs)};
        flushWaiters.push(waiter);
      });
    },
    onMessage(listener) {
      messageListener = listener;
      while (pending.length > 0 && !closed) listener(pending.shift()!);
    },
    onFault(listener) {
      faultListener = listener;
      if (closed && faultReason) {
        const reason = faultReason;
        queueMicrotask(() => { if (faultListener === listener) listener(reason); });
      }
    },
    close() { finish('closed'); },
  };
}

export function openChannelServer(raw: unknown): Promise<ChannelServer> {
  let options: {path: string; token: string};
  try { options = parseOptions(raw); } catch (error) { return Promise.reject(error); }
  return new Promise((resolveListen, rejectListen) => {
    let listening = false;
    let handshakeDone = false;
    let activeSocket: net.Socket | null = null;
    let pendingChannel: TerminalChannel | null = null;
    let handshakeFailure: Error | null = null;
    let waiting: {resolve: (c: TerminalChannel) => void; reject: (e: Error) => void; timer: NodeJS.Timeout} | null = null;

    const rejectHandshake = (): void => {
      if (activeSocket) { activeSocket.destroy(); activeSocket = null; }
      handshakeFailure = Error('channel handshake failed');
      if (waiting) {
        const w = waiting;
        waiting = null;
        clearTimeout(w.timer);
        w.reject(handshakeFailure);
      }
    };

    const server = net.createServer((socket) => {
      if (handshakeDone || activeSocket) { socket.destroy(); return; }
      activeSocket = socket;
      socket.on('error', () => { /* handled by close/reject paths */ });
      let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
        if (buffer.length < 4) return;
        const length = buffer.readUInt32BE(0);
        if (length === 0 || length > TERMINAL_CHANNEL_MAX_FRAME) { socket.removeListener('data', onData); rejectHandshake(); return; }
        if (buffer.length < 4 + length) return;
        socket.removeListener('data', onData);
        const text = buffer.subarray(4, 4 + length).toString('utf8');
        const rest = Buffer.from(buffer.subarray(4 + length));
        let hello: unknown;
        try { hello = JSON.parse(text); } catch { rejectHandshake(); return; }
        const ok = !!hello && typeof hello === 'object' && !Array.isArray(hello) &&
          (hello as Record<string, unknown>).kind === HELLO_KIND &&
          typeof (hello as Record<string, unknown>).token === 'string' &&
          tokenMatches(options.token, (hello as Record<string, unknown>).token as string);
        if (!ok) { rejectHandshake(); return; }
        handshakeDone = true;
        activeSocket = null;
        server.close();
        const channel = createChannel(socket, rest);
        if (waiting) {
          const w = waiting;
          waiting = null;
          clearTimeout(w.timer);
          w.resolve(channel);
        } else {
          pendingChannel = channel;
        }
      };
      socket.on('data', onData);
      socket.on('close', () => { if (activeSocket === socket && !handshakeDone) activeSocket = null; });
    });

    server.on('error', () => {
      if (!listening) rejectListen(Error('channel server failed to listen'));
    });
    server.listen(options.path, () => {
      listening = true;
      const api: ChannelServer = {
        accept(timeoutMs) {
          if (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
            return Promise.reject(Error('Invalid channel accept timeout'));
          }
          if (pendingChannel) {
            const channel = pendingChannel;
            pendingChannel = null;
            return Promise.resolve(channel);
          }
          if (handshakeFailure) {
            const failure = handshakeFailure;
            handshakeFailure = null;
            return Promise.reject(failure);
          }
          if (waiting) return Promise.reject(Error('channel accept already pending'));
          return new Promise<TerminalChannel>((resolve, reject) => {
            const timer = setTimeout(() => {
              if (waiting && waiting.timer === timer) waiting = null;
              reject(Error('channel accept timeout'));
            }, timeoutMs);
            waiting = {resolve, reject, timer};
          });
        },
        close() {
          try { server.close(); } catch { /* already closed */ }
          if (activeSocket) { activeSocket.destroy(); activeSocket = null; }
          if (pendingChannel) { pendingChannel.close(); pendingChannel = null; }
          if (waiting) {
            const w = waiting;
            waiting = null;
            clearTimeout(w.timer);
            w.reject(Error('channel server closed'));
          }
        },
      };
      resolveListen(api);
    });
  });
}

export function connectChannel(raw: unknown): Promise<TerminalChannel> {
  let options: {path: string; token: string};
  try { options = parseOptions(raw); } catch (error) { return Promise.reject(error); }
  return new Promise((resolve, reject) => {
    const socket = net.connect(options.path);
    let settled = false;
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      try { socket.write(encodeFrame({kind: HELLO_KIND, token: options.token})); }
      catch (error) { socket.destroy(); reject(error); return; }
      resolve(createChannel(socket, Buffer.alloc(0)));
    });
    socket.once('error', () => {
      if (settled) return;
      settled = true;
      reject(Error('channel connect failed'));
    });
  });
}
