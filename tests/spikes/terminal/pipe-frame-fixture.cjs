'use strict';

const { TextDecoder } = require('node:util');

const MAX_CONTROL_BYTES = 256 * 1024;
const MAX_PTY_BYTES = 4096;
const MAX_PENDING_OUTPUT_BYTES = 128 * 1024;
const MAX_OUTSTANDING = 16;
const EXPECTED_SESSION = process.argv[2];
const EXPECTED_GENERATION = Number(process.argv[3]);
const decoder = new TextDecoder('utf-8', { fatal: true });

let input = Buffer.alloc(0);
let lastInputSequence = 0;
let exiting = false;
let outputSequence = 0;
let outstanding = 0;
let pendingOutput = [];
let pendingBytes = 0;

function frameSize(value) {
  return 4 + Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function send(value, callback) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  process.stdout.write(frame, callback);
}

function fail(code, exitCode) {
  if (exiting) return;
  exiting = true;
  input = Buffer.alloc(0);
  send({ kind: 'error', code }, () => process.exit(exitCode));
}

function exactKeys(value, expected) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = expected.slice().sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function validateIdentityAndSequence(value, keys) {
  if (!exactKeys(value, keys)) {
    fail('SCHEMA_MISMATCH', 4);
    return false;
  }
  if (value.sessionId !== EXPECTED_SESSION || value.generation !== EXPECTED_GENERATION) {
    fail('IDENTITY_MISMATCH', 5);
    return false;
  }
  if (!Number.isSafeInteger(value.seq) || value.seq <= lastInputSequence) {
    fail('SEQUENCE_REPLAY', 6);
    return false;
  }
  lastInputSequence = value.seq;
  return true;
}

function queueOutput(message) {
  const bytes = frameSize(message);
  if (outstanding < MAX_OUTSTANDING) {
    outstanding++;
    send(message);
    return true;
  }
  if (pendingBytes + bytes > MAX_PENDING_OUTPUT_BYTES) {
    fail('QUEUE_LIMIT_EXCEEDED', 10);
    return false;
  }
  pendingOutput.push({ message, bytes });
  pendingBytes += bytes;
  return true;
}

function flushBurst() {
  while (!exiting && pendingOutput.length > 0 && outstanding < MAX_OUTSTANDING) {
    const next = pendingOutput.shift();
    pendingBytes -= next.bytes;
    outstanding++;
    send(next.message);
  }
}

function handle(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.kind !== 'string') {
    fail('SCHEMA_MISMATCH', 4);
    return false;
  }
  if (value.kind === 'echo') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq', 'text'])) return false;
    if (typeof value.text !== 'string') { fail('SCHEMA_MISMATCH', 4); return false; }
    send({ kind: 'ack', sessionId: EXPECTED_SESSION, generation: EXPECTED_GENERATION, seq: value.seq, text: value.text });
    return true;
  }
  if (value.kind === 'pty-data') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq', 'text'])) return false;
    if (typeof value.text !== 'string') { fail('SCHEMA_MISMATCH', 4); return false; }
    if (Buffer.byteLength(value.text, 'utf8') > MAX_PTY_BYTES) { fail('PTY_FRAME_TOO_LARGE', 7); return false; }
    send({ kind: 'pty-ack', sessionId: EXPECTED_SESSION, generation: EXPECTED_GENERATION, seq: value.seq });
    return true;
  }
  if (value.kind === 'burst') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq', 'count'])) return false;
    if (value.count !== 17) { fail('SCHEMA_MISMATCH', 4); return false; }
    for (let i = 0; i < value.count; i++) {
      if (!queueOutput({
        kind: 'pty-output',
        sessionId: EXPECTED_SESSION,
        generation: EXPECTED_GENERATION,
        seq: ++outputSequence,
        text: 'frame-' + (i + 1)
      })) return false;
    }
    flushBurst();
    return true;
  }
  if (value.kind === 'queue-probe') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq', 'count', 'frameBytes'])) return false;
    if (value.count !== 33 || value.frameBytes !== 8192) { fail('SCHEMA_MISMATCH', 4); return false; }
    for (let i = 0; i < value.count; i++) {
      const seq = ++outputSequence;
      const base = { kind: 'pty-output', sessionId: EXPECTED_SESSION, generation: EXPECTED_GENERATION, seq, text: '' };
      const textBytes = value.frameBytes - frameSize(base);
      if (textBytes < 0) { fail('FRAME_SIZE_MISMATCH', 11); return false; }
      const message = { ...base, text: 'x'.repeat(textBytes) };
      if (frameSize(message) !== value.frameBytes) { fail('FRAME_SIZE_MISMATCH', 11); return false; }
      if (!queueOutput(message)) return false;
    }
    return true;
  }
  if (value.kind === 'credit') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq', 'credits'])) return false;
    if (!Number.isInteger(value.credits) || value.credits < 1 || value.credits > MAX_OUTSTANDING) {
      fail('SCHEMA_MISMATCH', 4);
      return false;
    }
    outstanding = Math.max(0, outstanding - value.credits);
    flushBurst();
    return true;
  }
  if (value.kind === 'close') {
    if (!validateIdentityAndSequence(value, ['kind', 'sessionId', 'generation', 'seq'])) return false;
    exiting = true;
    send({ kind: 'bye' }, () => process.exit(0));
    return false;
  }
  fail('UNKNOWN_KIND', 8);
  return false;
}

function parseAvailableFrames() {
  while (!exiting && input.length >= 4) {
    const length = input.readUInt32LE(0);
    if (length === 0 || length > MAX_CONTROL_BYTES) {
      fail('FRAME_TOO_LARGE', 2);
      return;
    }
    if (input.length < 4 + length) return;
    const payload = input.subarray(4, 4 + length);
    input = input.subarray(4 + length);
    let value;
    try {
      value = JSON.parse(decoder.decode(payload));
    } catch {
      fail('INVALID_UTF8_OR_JSON', 3);
      return;
    }
    if (!handle(value)) return;
  }
}

process.stdin.on('data', chunk => {
  if (exiting) return;
  input = input.length === 0 ? Buffer.from(chunk) : Buffer.concat([input, chunk]);
  parseAvailableFrames();
});

process.stdin.on('end', () => {
  if (exiting) return;
  if (input.length !== 0) {
    fail('TRUNCATED_FRAME', 9);
    return;
  }
  exiting = true;
  send({ kind: 'eof' }, () => process.exit(0));
});

send({ kind: 'ready', sessionId: EXPECTED_SESSION, generation: EXPECTED_GENERATION, nodeVersion: process.version });
