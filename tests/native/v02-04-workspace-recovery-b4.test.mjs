/**
 * V0.2-04E-B4 GREEN semantic contracts.
 * Only the target record, pointer, source record and moving journal may change.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_ATTEMPTS,
  MARKS_LAST_KEY,
  MARKS_MOVING_CORRUPT_KEY,
  MARKS_MOVING_KEY,
  readMoving,
  readPointer,
  readUnsavedMarks,
  unsavedMarkKey,
  upsertMovingEntry,
  writeMarksRecord,
  writePointer,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  flushMigrationJournal,
  runMarksMigration,
} from '../../apps/shell/src/state/unsaved-mark-migration.ts';

const FROM = 'a'.repeat(64);
const TO = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const FOURTH = 'd'.repeat(64);
const META = { mode: 'multi', projects: ['p1'] };
const MARK_A = { projectId: 'p1', path: 'src/a.md' };
const MARK_B = { projectId: 'p1', path: 'src/b.md' };
const at = '2026-12-11T00:00:00.000Z';
const txn = (n) => 'mv-b4-' + String(n).padStart(6, '0');

class MemoryStorage {
  constructor() {
    this.map = new Map();
    this.reads = [];
    this.writes = [];
    this.removes = [];
    this.failGet = new Set();
    this.failSet = new Set();
    this.ignoreSet = new Set();
    this.failRemove = new Set();
    this.ignoreRemove = new Set();
    this.failSetAt = new Map();
  }
  getItem(key) {
    this.reads.push(key);
    if (this.failGet.has(key)) throw new Error('injected read failure');
    return this.map.get(key) ?? null;
  }
  setItem(key, value) {
    const count = this.writes.filter(([written]) => written === key).length + 1;
    this.writes.push([key, value]);
    if (this.failSet.has(key) || this.failSetAt.get(key)?.has(count)) {
      throw new Error('injected write failure');
    }
    if (!this.ignoreSet.has(key)) this.map.set(key, value);
  }
  removeItem(key) {
    this.removes.push(key);
    if (this.failRemove.has(key)) throw new Error('injected remove failure');
    if (!this.ignoreRemove.has(key)) this.map.delete(key);
  }
}

function makePort({ consumed = [], failCommit = false } = {}) {
  const commits = [];
  const queue = consumed.map((item) => ({ ...item }));
  const keyOf = (item) => JSON.stringify([item.projectId, item.path]);
  const port = {
    unsavedHints: () => [],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => [],
    pendingConsume: () => queue.map((item) => ({ ...item })),
    commitMigration(next) {
      commits.push(next);
      if (failCommit) throw new Error('injected memory settlement failure');
      const retired = new Set(next.consumed.map(keyOf));
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (retired.has(keyOf(queue[i]))) queue.splice(i, 1);
      }
    },
  };
  return {
    port, commits,
    pendingConsume: () => queue.map((item) => ({ ...item })),
    enqueue: (item) => queue.push({ ...item }),
  };
}

function makeState(workspaceKey = FROM, alive = { kind: 'trusted', ids: new Set(['p1']) }, tabs = []) {
  return { workspaceKey, tabs, workspaceMode: 'multi', alive };
}

function putRecord(storage, key, marks = [], carry = [], recordTxn = null) {
  const result = writeMarksRecord(
    storage,
    key,
    { marks, carry, degraded: false },
    { txn: recordTxn, keepEmpty: true },
  );
  assert.equal(result.ok, true, 'fixture record must be valid and verified');
  return readUnsavedMarks(storage, key);
}

function putEntry(storage, options = {}) {
  const {
    id = txn(1), from = FROM, to = TO, digest = '1'.repeat(16),
    attempts = 0, phase = 'planned', kind = 'move', degraded = false,
    legacyReceipt = false,
  } = options;
  const source = readUnsavedMarks(storage, from);
  const sourceDigest = Object.prototype.hasOwnProperty.call(options, 'sourceDigest')
    ? options.sourceDigest
    : (source.kind === 'present' ? source.commit?.digest ?? null : null);
  const sourceTxn = Object.prototype.hasOwnProperty.call(options, 'sourceTxn')
    ? options.sourceTxn
    : (source.kind === 'present' ? source.commit?.txn ?? null : null);
  const entry = {
    txn: id, kind, from, to, ts: at, digest, attempts, phase, degraded,
    ...(legacyReceipt ? {} : { sourceDigest, sourceTxn }),
  };
  assert.equal(upsertMovingEntry(storage, entry), true, 'fixture journal entry must be valid');
  return entry;
}

function makeArgs(storage, port = makePort().port, state = makeState()) {
  return { storage, state, port, pointerMetaFor: () => META };
}

function writesFor(storage, key) {
  return storage.writes.filter(([written]) => written === key).length;
}

function assertOnlyMigrationKeys(storage) {
  const allowed = new Set([
    MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY, MARKS_LAST_KEY,
    unsavedMarkKey(FROM), unsavedMarkKey(TO), unsavedMarkKey(OTHER), unsavedMarkKey(FOURTH),
  ]);
  assert.ok(storage.writes.every(([key]) => allowed.has(key)));
  assert.ok(storage.removes.every((key) => allowed.has(key)));
}

test('GREEN B401 runMarksMigration performs journal → target → pointer → source delete → done tombstone', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const { port, commits } = makePort();
  const result = runMarksMigration({
    ...makeArgs(storage, port),
    from: FROM, to: TO, createTxn: () => txn(401),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.completed, 1);
  assert.deepEqual(result.blocks, []);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  const target = readUnsavedMarks(storage, TO);
  assert.equal(target.kind, 'present');
  assert.deepEqual(target.marks, [MARK_A]);
  assert.equal(target.commit.txn, txn(401));
  const pointer = readPointer(storage);
  assert.equal(pointer.kind, 'present');
  assert.equal(pointer.workspaceKey, TO);
  assert.equal(pointer.digest, target.commit.digest);
  const journal = readMoving(storage);
  assert.equal(journal.kind, 'present');
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].phase, 'done');
  assert.equal(journal.entries[0].txn, txn(401));
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0].marks, [MARK_A]);
  assert.deepEqual(commits[0].carry, []);
  assertOnlyMigrationKeys(storage);
});

test('GREEN B402 empty migration keeps an empty target record as delivery evidence', () => {
  const storage = new MemoryStorage();
  const { port } = makePort();
  const result = runMarksMigration({
    ...makeArgs(storage, port),
    from: FROM, to: TO, createTxn: () => txn(402),
  });
  assert.equal(result.status, 'completed');
  const target = readUnsavedMarks(storage, TO);
  assert.equal(target.kind, 'present');
  assert.deepEqual(target.marks, []);
  assert.deepEqual(target.carry, []);
  assert.equal(target.commit.txn, txn(402));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
});

test('GREEN B403 an existing B3 seed reservation keeps its original txn and kind', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const seed = putEntry(storage, { id: txn(403), digest: null, kind: 'seed' });
  const { port } = makePort();
  const result = runMarksMigration({
    ...makeArgs(storage, port),
    from: FROM, to: TO, createTxn: () => txn(999),
  });
  assert.equal(result.status, 'completed');
  const journal = readMoving(storage);
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].txn, seed.txn);
  assert.equal(journal.entries[0].kind, 'seed');
  assert.equal(journal.entries[0].phase, 'done');
});

test('GREEN B404 an existing unfinished move reservation reuses its txn', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const move = putEntry(storage, { id: txn(404), digest: '2'.repeat(16), kind: 'move' });
  const result = runMarksMigration({
    ...makeArgs(storage),
    from: FROM, to: TO, createTxn: () => txn(998),
  });
  assert.equal(result.status, 'completed');
  assert.equal(readMoving(storage).entries[0].txn, move.txn);
});

test('GREEN B405 a new cycle after done appends a fresh txn and preserves the old tombstone', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(405), phase: 'done', digest: '3'.repeat(16) });
  const result = runMarksMigration({
    ...makeArgs(storage),
    from: FROM, to: TO, createTxn: () => txn(406),
  });
  assert.equal(result.status, 'completed');
  const journal = readMoving(storage);
  assert.equal(journal.entries.length, 2);
  assert.ok(journal.entries.some((item) => item.txn === old.txn && item.phase === 'done'));
  assert.ok(journal.entries.some((item) => item.txn === txn(406) && item.phase === 'done'));
});

test('GREEN B406 preflight source-unavailable is zero-write and does not create a journal entry', () => {
  const storage = new MemoryStorage();
  storage.failGet.add(unsavedMarkKey(FROM));
  const before = new Map(storage.map);
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(407),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'preflight-failed');
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.removes, []);
});

test('GREEN B407 preflight target-unavailable is zero-write', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failGet.add(unsavedMarkKey(TO));
  const beforeWrites = storage.writes.length;
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(408),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'preflight-failed');
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B408 preflight pointer-unavailable is zero-write', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failGet.add(MARKS_LAST_KEY);
  const beforeWrites = storage.writes.length;
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(409),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'preflight-failed');
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B409 incomplete membership refuses before journal or target writes', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const beforeWrites = storage.writes.length;
  const result = runMarksMigration({
    ...makeArgs(storage, makePort().port, makeState(FROM, { kind: 'unknown', reason: 'loading' })),
    from: FROM, to: TO, createTxn: () => txn(410),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'preflight-failed');
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B410 journal reservation failure prevents target, pointer and source writes', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failSet.add(MARKS_MOVING_KEY);
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(411),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'journal-write-failed');
  assert.equal(writesFor(storage, unsavedMarkKey(TO)), 0);
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 0);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B411 target write exception keeps source and pointer untouched', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failSet.add(unsavedMarkKey(TO));
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(412),
  });
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('target-unverified'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 0);
  assert.equal(readMoving(storage).entries[0].attempts, 1);
});

test('GREEN B412 a silent target write is not delivery proof', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.ignoreSet.add(unsavedMarkKey(TO));
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(413),
  });
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('target-unverified'));
  assert.equal(readUnsavedMarks(storage, TO).kind, 'absent');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 0);
});

test('GREEN B413 pointer failure preserves verified target and source; next flush finishes', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failSetAt.set(MARKS_LAST_KEY, new Set([1]));
  const args = makeArgs(storage);
  const first = runMarksMigration({
    ...args, from: FROM, to: TO, createTxn: () => txn(414),
  });
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('pointer-pending'));
  assert.equal(readUnsavedMarks(storage, TO).kind, 'present');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
  const second = flushMigrationJournal(TO, args);
  assert.equal(second.status, 'completed');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 2);
});

test('GREEN B414 a silent pointer write is not accepted without read-back', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.ignoreSet.add(MARKS_LAST_KEY);
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(415),
  });
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('pointer-pending'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
});

test('GREEN B415 source deletion exception leaves verified target and retries deletion only', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const sourceKey = unsavedMarkKey(FROM);
  storage.failRemove.add(sourceKey);
  const args = makeArgs(storage);
  const first = runMarksMigration({
    ...args, from: FROM, to: TO, createTxn: () => txn(416),
  });
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('source-delete-pending'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
  const targetWrites = writesFor(storage, unsavedMarkKey(TO));
  const pointerWrites = writesFor(storage, MARKS_LAST_KEY);
  storage.failRemove.delete(sourceKey);
  const second = flushMigrationJournal(FROM, args);
  assert.equal(second.status, 'completed');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(writesFor(storage, unsavedMarkKey(TO)), targetWrites);
  assert.equal(writesFor(storage, MARKS_LAST_KEY), pointerWrites);
});

test('GREEN B416 a silent source deletion is detected by read-back', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.ignoreRemove.add(unsavedMarkKey(FROM));
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(417),
  });
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-delete-pending'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
});

test('GREEN B417 tombstone write failure after source deletion retries tombstone without rewriting target', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.failSetAt.set(MARKS_MOVING_KEY, new Set([3]));
  const args = makeArgs(storage);
  const first = runMarksMigration({
    ...args, from: FROM, to: TO, createTxn: () => txn(418),
  });
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('journal-cleanup-pending'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
  const targetWrites = writesFor(storage, unsavedMarkKey(TO));
  const second = flushMigrationJournal(TO, args);
  assert.equal(second.status, 'completed');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
  assert.equal(writesFor(storage, unsavedMarkKey(TO)), targetWrites);
});

test('GREEN B418 a planned phase with a verified target finishes without replaying A', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], txn(419));
  putEntry(storage, { id: txn(419), digest: target.commit.digest, phase: 'planned' });
  const args = makeArgs(storage);
  const targetWrites = writesFor(storage, unsavedMarkKey(TO));
  const result = flushMigrationJournal(FROM, args);
  assert.equal(result.status, 'completed');
  assert.equal(writesFor(storage, unsavedMarkKey(TO)), targetWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
});

test('GREEN B419 a source-only session cannot re-plan an unverified target', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putEntry(storage, { id: txn(420), digest: '4'.repeat(16) });
  const beforeWrites = storage.writes.length;
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-of-pending-move'));
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B420 target retry re-plans only with an explicitly source-bound snapshot', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putEntry(storage, { id: txn(421), digest: '5'.repeat(16) });
  const result = flushMigrationJournal(TO, makeArgs(storage));
  assert.equal(result.status, 'completed');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
});

test('GREEN B421 target-bound state is never relabelled as the source', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putEntry(storage, { id: txn(422), digest: '6'.repeat(16) });
  const beforeWrites = storage.writes.length;
  const result = flushMigrationJournal(
    TO,
    makeArgs(storage, makePort().port, makeState(TO)),
  );
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('target-unverified'));
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B422 preflight failure does not consume attempts or write journal', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putEntry(storage, { id: txn(423), digest: '7'.repeat(16), attempts: 2 });
  const beforeWrites = storage.writes.length;
  const result = flushMigrationJournal(
    TO,
    makeArgs(storage, makePort().port, makeState(FROM, { kind: 'unknown', reason: 'loading' })),
  );
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'preflight-failed');
  assert.equal(storage.writes.length, beforeWrites);
  assert.equal(readMoving(storage).entries[0].attempts, 2);
});

test('GREEN B423 retry budget blocks until force is explicitly supplied', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putEntry(storage, { id: txn(424), digest: '8'.repeat(16), attempts: MAX_ATTEMPTS });
  const args = makeArgs(storage);
  const beforeWrites = storage.writes.length;
  const blocked = flushMigrationJournal(TO, args);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'retry-budget');
  assert.equal(storage.writes.length, beforeWrites);
  const forced = flushMigrationJournal(TO, args, { force: true });
  assert.equal(forced.status, 'completed');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
});

test('GREEN B424 pendingConsume identities are excluded and settled only after done tombstone', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const { port, commits } = makePort({ consumed: [MARK_A] });
  const result = runMarksMigration({
    ...makeArgs(storage, port), from: FROM, to: TO, createTxn: () => txn(425),
  });
  assert.equal(result.status, 'completed');
  const target = readUnsavedMarks(storage, TO);
  assert.equal(target.kind, 'present');
  assert.deepEqual(target.marks, []);
  assert.deepEqual(target.carry, []);
  assert.equal(readMoving(storage).entries[0].phase, 'done');
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0].consumed, [MARK_A]);
  assert.deepEqual(commits[0].marks, []);
});

test('GREEN B425 memory settlement failure is reported after durable completion', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const { port } = makePort({ failCommit: true });
  const result = runMarksMigration({
    ...makeArgs(storage, port), from: FROM, to: TO, createTxn: () => txn(426),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.memorySyncFailed, true);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
});

test('GREEN B426 repairable journal corruption is quarantined and halts migration', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.map.set(MARKS_MOVING_KEY, '{broken');
  const beforeSource = readUnsavedMarks(storage, FROM).raw;
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(427),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.journalQuarantined, true);
  assert.equal(result.journalUnavailable, false);
  assert.equal(storage.map.get(MARKS_MOVING_CORRUPT_KEY), '{broken');
  assert.equal(readMoving(storage).kind, 'present');
  assert.equal(readMoving(storage).entries.length, 0);
  assert.equal(readUnsavedMarks(storage, FROM).raw, beforeSource);
  assert.equal(readUnsavedMarks(storage, TO).kind, 'absent');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 0);
});

test('GREEN B427 future journal version is unavailable and remains untouched', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const raw = JSON.stringify({ version: 99, savedAt: at, entries: [] });
  storage.map.set(MARKS_MOVING_KEY, raw);
  const before = new Map(storage.map);
  const beforeWrites = storage.writes.length;
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(428),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.journalUnavailable, true);
  assert.deepEqual(storage.map, before);
  assert.equal(storage.writes.length, beforeWrites);
});

test('GREEN B428 an existing quarantine halts migration without touching any record', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  storage.map.set(MARKS_MOVING_CORRUPT_KEY, 'preserved sample');
  const before = new Map(storage.map);
  const beforeWrites = storage.writes.length;
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(429),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.journalQuarantined, true);
  assert.deepEqual(storage.map, before);
  assert.equal(storage.writes.length, beforeWrites);
});

test('GREEN B429 a unique verified successor supersedes an old edge without deleting its source', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(430), digest: '9'.repeat(16) });
  const nextTarget = putRecord(storage, OTHER, [MARK_A], [], txn(431));
  putEntry(storage, {
    id: txn(431), from: TO, to: OTHER, digest: nextTarget.commit.digest, phase: 'record-verified',
  });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'completed');
  assert.equal(result.superseded, 1);
  const journal = readMoving(storage);
  assert.equal(journal.entries.find((item) => item.txn === old.txn).phase, 'superseded');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B430 ambiguous successors do not supersede an old edge', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(432), digest: 'a'.repeat(16) });
  putEntry(storage, { id: txn(433), from: TO, to: OTHER, digest: 'b'.repeat(16) });
  putEntry(storage, { id: txn(434), from: TO, to: FOURTH, digest: 'c'.repeat(16) });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-of-pending-move'));
  assert.equal(readMoving(storage).entries.find((item) => item.txn === old.txn).phase, 'planned');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B431 unrelated current key leaves other transactions untouched', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(435), digest: 'd'.repeat(16) });
  const before = new Map(storage.map);
  const result = flushMigrationJournal(OTHER, makeArgs(storage));
  assert.equal(result.status, 'idle');
  assert.deepEqual(storage.map, before);
  assert.equal(readMoving(storage).entries[0].txn, old.txn);
});

test('GREEN B432 migration merges existing target marks with source marks', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  putRecord(storage, TO, [MARK_B]);
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(436),
  });
  assert.equal(result.status, 'completed');
  const target = readUnsavedMarks(storage, TO);
  assert.deepEqual(new Set(target.marks.map((item) => item.path)), new Set(['src/a.md', 'src/b.md']));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
});

test('GREEN B433 a matching pointer is not rewritten when finishing a verified entry', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], txn(437));
  const entry = putEntry(storage, { id: txn(437), digest: target.commit.digest });
  assert.equal(writePointer(storage, TO, target.commit.digest, META), true);
  const pointerWrites = writesFor(storage, MARKS_LAST_KEY);
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'completed');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), pointerWrites);
  assert.equal(readMoving(storage).entries[0].txn, entry.txn);
});

test('GREEN B434 a verified target with txn null is accepted only with the matching digest', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], null);
  putEntry(storage, { id: txn(438), digest: target.commit.digest });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'completed');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
});

test('GREEN B435 source already absent after target and pointer proof finishes the tombstone', () => {
  const storage = new MemoryStorage();
  const target = putRecord(storage, TO, [MARK_A], [], txn(439));
  putEntry(storage, { id: txn(439), digest: target.commit.digest });
  assert.equal(writePointer(storage, TO, target.commit.digest, META), true);
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'completed');
  assert.equal(readMoving(storage).entries[0].phase, 'done');
  assert.equal(writesFor(storage, unsavedMarkKey(TO)), 1);
});

test('GREEN B436 invalid workspace keys are rejected before storage mutation', () => {
  const storage = new MemoryStorage();
  const result = runMarksMigration({
    ...makeArgs(storage), from: 'bad', to: TO, createTxn: () => txn(440),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'invalid-key');
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.removes, []);
});


test('GREEN B437 an existing transaction with no source, target or live candidates cannot become an empty success', () => {
  const storage = new MemoryStorage();
  putEntry(storage, { id: txn(441), digest: 'e'.repeat(16) });
  const before = storage.writes.length;
  const result = flushMigrationJournal(TO, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('target-unverified'));
  assert.equal(storage.writes.length, before);
  assert.equal(readUnsavedMarks(storage, TO).kind, 'absent');
  assert.equal(readMoving(storage).entries[0].phase, 'planned');
});

test('GREEN B438 a consume queued after target verification remains queued for the next ordinary write', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const { port, commits, pendingConsume, enqueue } = makePort();
  storage.failSetAt.set(MARKS_LAST_KEY, new Set([1]));
  const args = makeArgs(storage, port);
  const first = runMarksMigration({
    ...args, from: FROM, to: TO, createTxn: () => txn(442),
  });
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('pointer-pending'));
  assert.deepEqual(readUnsavedMarks(storage, TO).marks, [MARK_A]);
  // A clean-save consume arrives after the verified target record was written.
  // Finishing the old transaction must not silently retire this later consume.
  enqueue(MARK_A);
  const retry = flushMigrationJournal(TO, args);
  assert.equal(retry.status, 'completed');
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0].consumed, []);
  assert.deepEqual(pendingConsume(), [MARK_A]);
});

test('GREEN B439 a null-digest seed reservation is not superseded by a successor edge', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(443), digest: null, kind: 'seed' });
  const nextTarget = putRecord(storage, OTHER, [MARK_A], [], txn(444));
  putEntry(storage, {
    id: txn(444), from: TO, to: OTHER, digest: nextTarget.commit.digest, phase: 'record-verified',
  });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-of-pending-move'));
  assert.equal(readMoving(storage).entries.find((item) => item.txn === old.txn).phase, 'planned');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B440 a durable done tombstone can rehydrate memory after an ambiguous tombstone read-back', () => {
  const storage = new MemoryStorage();
  const target = putRecord(storage, TO, [MARK_A], [], txn(445));
  putEntry(storage, {
    id: txn(445), digest: target.commit.digest, phase: 'done',
  });
  const { port, commits } = makePort();
  const result = flushMigrationJournal(TO, makeArgs(storage, port));
  assert.equal(result.status, 'completed');
  assert.equal(result.memorySyncFailed, false);
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0].marks, [MARK_A]);
  assert.deepEqual(commits[0].consumed, []);
  assert.equal(readUnsavedMarks(storage, TO).kind, 'present');
});

test('GREEN B441 a multi-edge journal flush writes the global pointer at most once per invocation', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const middle = putRecord(storage, TO, [MARK_A], [], txn(446));
  const final = putRecord(storage, OTHER, [MARK_A], [], txn(447));
  putEntry(storage, {
    id: txn(446), from: FROM, to: TO, digest: middle.commit.digest, phase: 'record-verified',
  });
  putEntry(storage, {
    id: txn(447), from: TO, to: OTHER, digest: final.commit.digest, phase: 'record-verified',
  });
  const args = makeArgs(storage);
  const first = flushMigrationJournal(TO, args);
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('pointer-pending'));
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 1);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
  assert.equal(readUnsavedMarks(storage, TO).kind, 'present');
  assert.equal(readMoving(storage).entries.find((item) => item.txn === txn(447)).phase, 'record-verified');
  const second = flushMigrationJournal(TO, args);
  assert.equal(second.status, 'completed');
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 2);
  assert.equal(readUnsavedMarks(storage, TO).kind, 'absent');
  assert.equal(readUnsavedMarks(storage, OTHER).kind, 'present');
});

test('GREEN B442 a done successor without its verified target record cannot supersede its predecessor', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const old = putEntry(storage, { id: txn(448), digest: 'f'.repeat(16) });
  putEntry(storage, {
    id: txn(449), from: TO, to: OTHER, digest: 'e'.repeat(16), phase: 'done',
  });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-of-pending-move'));
  assert.equal(readMoving(storage).entries.find((item) => item.txn === old.txn).phase, 'planned');
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
});

test('GREEN B443 pointer metadata is resolved for the target key and corrected before source deletion', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], txn(450));
  putEntry(storage, { id: txn(450), digest: target.commit.digest, phase: 'record-verified' });
  assert.equal(writePointer(storage, TO, target.commit.digest, { mode: 'multi', projects: ['p2'] }), true);
  const requested = [];
  const args = {
    ...makeArgs(storage),
    pointerMetaFor: (key) => { requested.push(key); return META; },
  };
  const result = flushMigrationJournal(FROM, args);
  assert.equal(result.status, 'completed');
  assert.ok(requested.includes(TO));
  const pointer = readPointer(storage);
  assert.equal(pointer.kind, 'present');
  assert.deepEqual(pointer.projects, ['p1']);
  assert.equal(writesFor(storage, MARKS_LAST_KEY), 2);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
});

test('GREEN B444 a done migration never hydrates target hints into the old source-key session', () => {
  const storage = new MemoryStorage();
  const target = putRecord(storage, TO, [MARK_A], [], txn(451));
  putEntry(storage, { id: txn(451), digest: target.commit.digest, phase: 'done' });
  const { port, commits } = makePort();
  const result = flushMigrationJournal(FROM, makeArgs(storage, port));
  assert.equal(result.status, 'idle');
  assert.equal(commits.length, 0);
  assert.equal(readUnsavedMarks(storage, TO).kind, 'present');
});

test('GREEN B445 a source changed after target verification is retained instead of deleted', () => {
  const storage = new MemoryStorage();
  const original = putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], txn(452));
  putEntry(storage, {
    id: txn(452), digest: target.commit.digest, phase: 'record-verified',
    sourceDigest: original.commit.digest, sourceTxn: original.commit.txn,
  });
  const replacement = new MemoryStorage();
  const changed = putRecord(replacement, FROM, [MARK_B]);
  storage.map.set(unsavedMarkKey(FROM), changed.raw);
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-delete-pending'));
  assert.deepEqual(readUnsavedMarks(storage, FROM).marks, [MARK_B]);
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
});

test('GREEN B446 a new migration persists the exact source digest and txn receipt before target delivery', () => {
  const storage = new MemoryStorage();
  const source = putRecord(storage, FROM, [MARK_A]);
  const result = runMarksMigration({
    ...makeArgs(storage), from: FROM, to: TO, createTxn: () => txn(453),
  });
  assert.equal(result.status, 'completed');
  const entry = readMoving(storage).entries[0];
  assert.equal(entry.sourceDigest, source.commit.digest);
  assert.equal(entry.sourceTxn, source.commit.txn);
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'absent');
});

test('GREEN B447 a source created after an absent-source plan is not deleted', () => {
  const storage = new MemoryStorage();
  storage.failSetAt.set(MARKS_LAST_KEY, new Set([1]));
  const args = makeArgs(storage);
  const first = runMarksMigration({
    ...args, from: FROM, to: TO, createTxn: () => txn(454),
  });
  assert.equal(first.status, 'blocked');
  assert.ok(first.blocks.includes('pointer-pending'));
  assert.equal(readMoving(storage).entries[0].sourceDigest, null);
  const staleWriter = new MemoryStorage();
  const newSource = putRecord(staleWriter, FROM, [MARK_A]);
  storage.map.set(unsavedMarkKey(FROM), newSource.raw);
  const retry = flushMigrationJournal(TO, args);
  assert.equal(retry.status, 'blocked');
  assert.ok(retry.blocks.includes('source-delete-pending'));
  assert.deepEqual(readUnsavedMarks(storage, FROM).marks, [MARK_A]);
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
});

test('GREEN B448 a legacy entry without source receipt cannot delete a still-present source', () => {
  const storage = new MemoryStorage();
  putRecord(storage, FROM, [MARK_A]);
  const target = putRecord(storage, TO, [MARK_A], [], txn(455));
  putEntry(storage, {
    id: txn(455), digest: target.commit.digest, phase: 'record-verified',
    legacyReceipt: true,
  });
  const result = flushMigrationJournal(FROM, makeArgs(storage));
  assert.equal(result.status, 'blocked');
  assert.ok(result.blocks.includes('source-delete-pending'));
  assert.equal(readUnsavedMarks(storage, FROM).kind, 'present');
  assert.equal(readMoving(storage).entries[0].phase, 'record-verified');
});
