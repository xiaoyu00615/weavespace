/**
 * V0.2-04E-B3 GREEN semantic contracts.
 * The only permitted durable side effect is a verified moving-journal upsert.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_MOVING, MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY, MARKS_VERSION,
  readMoving,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import { persistSeedClaim } from '../../apps/shell/src/state/unsaved-mark-seed-journal.ts';

const at = '2026-12-11T00:00:00.000Z';
const keys = Array.from({ length: 80 }, (_, i) => i.toString(16).padStart(64, '0'));
const K = keys[0], F = keys[1], G = keys[2], H = keys[3];
const txn = (suffix) => 'mv-seed-' + String(suffix).padStart(6, '0');
const claim = (from = F, id = txn(1)) => ({ from, txn: id });

class MemoryStorage {
  constructor(entries = []) {
    this.map = new Map(entries);
    this.writes = [];
    this.removes = [];
    this.reads = [];
    this.unavailable = new Set();
    this.throwOnSet = new Set();
    this.ignoreSet = new Set();
    this.failReadAfterWrite = new Set();
  }
  getItem(key) {
    this.reads.push(key);
    if (this.unavailable.has(key)
        || (this.failReadAfterWrite.has(key) && this.writes.some(([written]) => written === key))) {
      throw new Error('injected read failure');
    }
    return this.map.get(key) ?? null;
  }
  setItem(key, value) {
    this.writes.push([key, value]);
    if (this.throwOnSet.has(key)) throw new Error('injected quota/write failure');
    if (!this.ignoreSet.has(key)) this.map.set(key, value);
  }
  removeItem(key) {
    this.removes.push(key);
    this.map.delete(key);
  }
}

function entry(from, to, id, {
  kind = 'move', phase = 'planned', digest = null, attempts = 0, ts = at,
} = {}) {
  return { txn: id, kind, from, to, ts, digest, attempts, phase, degraded: false };
}

function putJournal(storage, entries) {
  storage.map.set(MARKS_MOVING_KEY, JSON.stringify({
    version: MARKS_VERSION, savedAt: at, entries,
  }));
}

function expectOnlyJournalAccess(storage) {
  assert.ok(storage.reads.every((key) =>
    key === MARKS_MOVING_KEY || key === MARKS_MOVING_CORRUPT_KEY));
  assert.ok(storage.writes.every(([key]) => key === MARKS_MOVING_KEY));
  assert.deepEqual(storage.removes, []);
}

test('GREEN B301 persistSeedClaim writes one planned seed entry and reads it back', () => {
  const storage = new MemoryStorage();
  const result = persistSeedClaim(storage, K, claim(F, txn(301)));
  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  assert.equal(result.reused, false);
  assert.deepEqual(result.entry, {
    txn: txn(301), kind: 'seed', from: F, to: K,
    ts: result.entry.ts, digest: null, attempts: 0, phase: 'planned', degraded: false,
  });
  assert.equal(new Date(result.entry.ts).toISOString(), result.entry.ts);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.deepEqual(stored.entries, [result.entry]);
  assert.deepEqual(storage.writes.map(([key]) => key), [MARKS_MOVING_KEY]);
  expectOnlyJournalAccess(storage);
});

test('GREEN B302 persistSeedClaim creates an entry when the journal already exists empty', () => {
  const storage = new MemoryStorage();
  putJournal(storage, []);
  const result = persistSeedClaim(storage, K, claim(F, txn(302)));
  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  assert.equal(result.reused, false);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].txn, txn(302));
  expectOnlyJournalAccess(storage);
});

test('GREEN B303 persistSeedClaim reuses an unfinished seed for the same direction without writing', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(303), {
    kind: 'seed', phase: 'record-verified', digest: 'a'.repeat(16), attempts: 2,
  });
  putJournal(storage, [prior]);
  const result = persistSeedClaim(storage, K, claim(F, txn(304)));
  assert.deepEqual(result, { ok: true, entry: prior, persisted: false, reused: true });
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(readMoving(storage).entries, [prior]);
  expectOnlyJournalAccess(storage);
});

test('GREEN B304 persistSeedClaim preserves the exact txn, digest, attempts and blocked phase on retry', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(305), {
    kind: 'seed', phase: 'blocked', digest: null, attempts: 5,
  });
  putJournal(storage, [prior]);
  const result = persistSeedClaim(storage, K, claim(F, txn(306)));
  assert.deepEqual(result, { ok: true, entry: prior, persisted: false, reused: true });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B305 persistSeedClaim refuses an unfinished move occupying the same direction', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(307), { kind: 'move', phase: 'record-verified', digest: 'b'.repeat(16) });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(308))), {
    ok: false, reason: 'entry-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B306 persistSeedClaim rejects a txn collision with a different direction', () => {
  const storage = new MemoryStorage();
  const prior = entry(G, H, txn(309), { kind: 'move', phase: 'planned' });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(309))), {
    ok: false, reason: 'transaction-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B307 persistSeedClaim never resurrects a done tombstone with the same txn', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(310), { kind: 'seed', phase: 'done', digest: 'c'.repeat(16) });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(310))), {
    ok: false, reason: 'transaction-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B308 persistSeedClaim never resurrects a superseded tombstone with the same txn', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(311), { kind: 'seed', phase: 'superseded', digest: 'd'.repeat(16) });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(311))), {
    ok: false, reason: 'transaction-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B309 a new cycle after done appends a fresh seed txn and preserves the old tombstone', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(312), { kind: 'seed', phase: 'done', digest: 'e'.repeat(16) });
  putJournal(storage, [prior]);
  const result = persistSeedClaim(storage, K, claim(F, txn(313)));
  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.deepEqual(stored.entries, [prior, result.entry]);
  assert.equal(stored.entries[1].txn, txn(313));
  assert.equal(stored.entries[1].digest, null);
  expectOnlyJournalAccess(storage);
});

test('GREEN B310 a new cycle after superseded appends a fresh seed txn', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(314), { kind: 'seed', phase: 'superseded', digest: 'f'.repeat(16) });
  putJournal(storage, [prior]);
  const result = persistSeedClaim(storage, K, claim(F, txn(315)));
  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.deepEqual(stored.entries, [prior, result.entry]);
  expectOnlyJournalAccess(storage);
});

test('GREEN B311 persistSeedClaim allows an independent direction while preserving unrelated entries', () => {
  const storage = new MemoryStorage();
  const prior = entry(G, H, txn(316), { kind: 'move', phase: 'planned' });
  putJournal(storage, [prior]);
  const result = persistSeedClaim(storage, K, claim(F, txn(317)));
  assert.equal(result.ok, true);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.deepEqual(stored.entries, [prior, result.entry]);
  expectOnlyJournalAccess(storage);
});

test('GREEN B312 persistSeedClaim rejects invalid, equal or malformed workspace identities', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(persistSeedClaim(storage, 'not-a-key', claim(F, txn(318))), {
    ok: false, reason: 'invalid-claim',
  });
  assert.deepEqual(persistSeedClaim(storage, K, claim(K, txn(319))), {
    ok: false, reason: 'invalid-claim',
  });
  assert.deepEqual(persistSeedClaim(storage, K, claim('bad-key', txn(320))), {
    ok: false, reason: 'invalid-claim',
  });
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.reads, []);
});

test('GREEN B313 persistSeedClaim rejects malformed transaction identities before storage access', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, 'bad txn')), {
    ok: false, reason: 'invalid-claim',
  });
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.reads, []);
});

test('GREEN B314 persistSeedClaim refuses while durable journal quarantine is present', () => {
  const storage = new MemoryStorage([[MARKS_MOVING_CORRUPT_KEY, '{broken']]);
  const before = new Map(storage.map);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(321))), {
    ok: false, reason: 'journal-quarantined',
  });
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B315 persistSeedClaim fails closed when quarantine state is unreadable', () => {
  const storage = new MemoryStorage();
  storage.unavailable.add(MARKS_MOVING_CORRUPT_KEY);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(322))), {
    ok: false, reason: 'journal-unavailable',
  });
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B316 persistSeedClaim fails closed when moving journal cannot be read', () => {
  const storage = new MemoryStorage();
  storage.unavailable.add(MARKS_MOVING_KEY);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(323))), {
    ok: false, reason: 'journal-unavailable',
  });
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B317 persistSeedClaim refuses an unknown future journal version', () => {
  const storage = new MemoryStorage([[MARKS_MOVING_KEY, JSON.stringify({
    version: 99, savedAt: at, entries: [],
  })]]);
  const before = new Map(storage.map);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(324))), {
    ok: false, reason: 'journal-unavailable',
  });
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B318 persistSeedClaim does not repair malformed journal bytes', () => {
  const storage = new MemoryStorage([[MARKS_MOVING_KEY, '{broken']]);
  const before = new Map(storage.map);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(325))), {
    ok: false, reason: 'journal-unavailable',
  });
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B319 persistSeedClaim refuses a journal full of unfinished entries without evicting any', () => {
  const storage = new MemoryStorage();
  const entries = Array.from({ length: MAX_MOVING }, (_, i) =>
    entry(keys[i * 2 + 10], keys[i * 2 + 11], txn(400 + i), { kind: 'move', phase: 'planned' }));
  putJournal(storage, entries);
  const before = new Map(storage.map);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(430))), {
    ok: false, reason: 'journal-full',
  });
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B320 at capacity persistSeedClaim may evict one safe tombstone but preserves all unfinished entries', () => {
  const storage = new MemoryStorage();
  const active = Array.from({ length: MAX_MOVING - 1 }, (_, i) =>
    entry(keys[i * 2 + 10], keys[i * 2 + 11], txn(500 + i), { kind: 'move', phase: 'planned' }));
  const tombstone = entry(keys[70], keys[71], txn(599), {
    kind: 'move', phase: 'done', digest: '9'.repeat(16),
  });
  putJournal(storage, [...active, tombstone]);
  const result = persistSeedClaim(storage, K, claim(F, txn(600)));
  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  const stored = readMoving(storage);
  assert.equal(stored.kind, 'present');
  assert.equal(stored.entries.length, MAX_MOVING);
  assert.ok(active.every((item) => stored.entries.some((current) => current.txn === item.txn)));
  assert.ok(!stored.entries.some((current) => current.txn === tombstone.txn));
  assert.ok(stored.entries.some((current) => current.txn === txn(600)));
  expectOnlyJournalAccess(storage);
});

test('GREEN B321 persistSeedClaim reports a journal write exception without other writes', () => {
  const storage = new MemoryStorage();
  storage.throwOnSet.add(MARKS_MOVING_KEY);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(601))), {
    ok: false, reason: 'journal-write-failed',
  });
  assert.deepEqual(storage.writes.map(([key]) => key), [MARKS_MOVING_KEY]);
  assert.deepEqual(storage.removes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B322 persistSeedClaim reports a silent journal write that fails read-back', () => {
  const storage = new MemoryStorage();
  storage.ignoreSet.add(MARKS_MOVING_KEY);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(602))), {
    ok: false, reason: 'journal-write-failed',
  });
  assert.deepEqual(storage.map, new Map());
  assert.deepEqual(storage.removes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B323 persistSeedClaim does not claim success when read-back becomes unavailable after set', () => {
  const storage = new MemoryStorage();
  storage.failReadAfterWrite.add(MARKS_MOVING_KEY);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(603))), {
    ok: false, reason: 'journal-write-failed',
  });
  assert.ok(storage.map.has(MARKS_MOVING_KEY));
  assert.deepEqual(storage.writes.map(([key]) => key), [MARKS_MOVING_KEY]);
  assert.deepEqual(storage.removes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B324 persistSeedClaim fails closed for a null storage instance', () => {
  assert.deepEqual(persistSeedClaim(null, K, claim(F, txn(604))), {
    ok: false, reason: 'journal-unavailable',
  });
});

test('GREEN B325 persistSeedClaim rejects a competing unfinished destination from the same source', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, G, txn(605), { kind: 'seed', phase: 'planned' });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(606))), {
    ok: false, reason: 'entry-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B326 persistSeedClaim rejects another unfinished source already targeting the destination', () => {
  const storage = new MemoryStorage();
  const prior = entry(G, K, txn(607), { kind: 'move', phase: 'planned' });
  putJournal(storage, [prior]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(608))), {
    ok: false, reason: 'entry-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B327 an existing same-direction seed is not reused while a competing incoming target exists', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(609), { kind: 'seed', phase: 'record-verified', digest: 'a'.repeat(16) });
  const other = entry(G, K, txn(610), { kind: 'move', phase: 'planned' });
  putJournal(storage, [prior, other]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(611))), {
    ok: false, reason: 'entry-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior, other]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B328 an existing same-direction seed is not reused while its source has another outgoing destination', () => {
  const storage = new MemoryStorage();
  const prior = entry(F, K, txn(612), { kind: 'seed', phase: 'planned' });
  const other = entry(F, G, txn(613), { kind: 'move', phase: 'planned' });
  putJournal(storage, [prior, other]);
  assert.deepEqual(persistSeedClaim(storage, K, claim(F, txn(614))), {
    ok: false, reason: 'entry-conflict',
  });
  assert.deepEqual(readMoving(storage).entries, [prior, other]);
  assert.deepEqual(storage.writes, []);
  expectOnlyJournalAccess(storage);
});

test('GREEN B329 an ambiguous read-back failure is safely reused on the next retry', () => {
  const storage = new MemoryStorage();
  storage.failReadAfterWrite.add(MARKS_MOVING_KEY);
  const first = persistSeedClaim(storage, K, claim(F, txn(615)));
  assert.deepEqual(first, { ok: false, reason: 'journal-write-failed' });
  assert.ok(storage.map.has(MARKS_MOVING_KEY));
  storage.failReadAfterWrite.delete(MARKS_MOVING_KEY);
  const beforeWrites = storage.writes.length;
  const second = persistSeedClaim(storage, K, claim(F, txn(616)));
  assert.equal(second.ok, true);
  assert.equal(second.persisted, false);
  assert.equal(second.reused, true);
  assert.equal(second.entry.txn, txn(615));
  assert.equal(storage.writes.length, beforeWrites);
  expectOnlyJournalAccess(storage);
});
