/**
 * V0.2-04E-B2 GREEN semantic contracts.
 * Seed claims are in-memory intents only; every storage write method throws.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY, MARKS_VERSION,
  buildRecord, digestOf, readMoving, readUnsavedMarks, unsavedMarkKey,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import { newTxn, seedSources } from '../../apps/shell/src/state/unsaved-mark-seed.ts';

const at = '2026-12-11T00:00:00.000Z';
const K = 'a'.repeat(64);
const F = 'b'.repeat(64);
const G = 'c'.repeat(64);
const mark = (path, projectId = null) => ({ projectId, path });

class ReadOnlyStorage {
  constructor(entries = []) {
    this.map = new Map(entries);
    this.writes = [];
    this.unavailable = new Set();
  }
  getItem(key) {
    if (this.unavailable.has(key)) throw new Error('injected read failure');
    return this.map.get(key) ?? null;
  }
  setItem(key, value) {
    this.writes.push(['set', key, value]);
    throw new Error('seed planner attempted write');
  }
  removeItem(key) {
    this.writes.push(['remove', key]);
    throw new Error('seed planner attempted remove');
  }
}

function encodedRecord(key, marks = [], carry = [], txn = null, degraded = false) {
  const empty = readUnsavedMarks(new ReadOnlyStorage(), key);
  return buildRecord(
    key,
    { marks, carry, presentationDegraded: degraded },
    txn,
    empty,
    { now: () => at },
  ).encoded;
}

function putRecord(storage, key, marks = [], carry = [], txn = null, degraded = false) {
  storage.map.set(unsavedMarkKey(key), encodedRecord(key, marks, carry, txn, degraded));
}

function readRecord(storage, key) {
  return readUnsavedMarks(storage, key);
}

function edge(from, to, txn, digest, phase = 'record-verified', ts = at) {
  return {
    txn, kind: 'move', from, to, ts, digest,
    attempts: 0, phase, degraded: false,
  };
}

function putJournal(storage, entries) {
  storage.map.set(MARKS_MOVING_KEY, JSON.stringify({
    version: MARKS_VERSION, savedAt: at, entries,
  }));
}

function state(mode = 'legacy', alive = { kind: 'trusted', ids: new Set() }) {
  return { workspaceMode: mode, alive };
}

function options(txn = 'mv-test-000001') {
  return { createTxn: () => txn };
}

test('GREEN B01 newTxn uses base36 timestamp and six lowercase hex digits', () => {
  assert.equal(newTxn(36, 0.5), 'mv-10-800000');
  assert.match(newTxn(1700000000000, 0.25), /^mv-[0-9a-z]+-400000$/);
});

test('GREEN B02 newTxn clamps random boundary values and stays within transaction limit', () => {
  assert.equal(newTxn(0, 0), 'mv-0-000000');
  assert.equal(newTxn(1, 1), 'mv-1-ffffff');
  const bounded = newTxn(Number.MAX_VALUE, 0.999);
  assert.match(bounded, /^mv-[0-9a-z]+-[0-9a-f]{6}$/);
  assert.ok(bounded.length <= 64);
  const storage = new ReadOnlyStorage();
  putJournal(storage, [edge(K, F, bounded, digestOf([], [], false))]);
  assert.equal(readMoving(storage).kind, 'present');
});

test('GREEN B03 seedSources returns local marks and carry without a journal claim', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')], [mark('own-carry.md')]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.marks, [mark('own.md')]);
  assert.deepEqual(result.carry, [mark('own-carry.md')]);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
  assert.equal(result.rebuildOwn, false);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B04 seedSources reports writable own corruption for a later authorized rebuild', () => {
  const storage = new ReadOnlyStorage([[unsavedMarkKey(K), '{broken']]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.equal(result.rebuildOwn, true);
  assert.deepEqual(result.marks, []);
  assert.deepEqual(result.carry, []);
  assert.deepEqual(result.claims, []);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B05 seedSources fails closed on future-version own record', () => {
  const storage = new ReadOnlyStorage([[unsavedMarkKey(K), JSON.stringify({
    version: 99, workspaceKey: K, savedAt: at, marks: [], carry: [],
    degraded: false, commit: { txn: null, digest: '0'.repeat(16) },
  })]]);
  assert.deepEqual(seedSources(K, storage, state()), { ok: false, reason: 'own-locked' });
});

test('GREEN B06 seedSources fails closed when own record cannot be read', () => {
  const storage = new ReadOnlyStorage();
  storage.unavailable.add(unsavedMarkKey(K));
  assert.deepEqual(seedSources(K, storage, state()), { ok: false, reason: 'own-unreadable' });
});

test('GREEN B07 seedSources returns no claims while durable quarantine is present', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  storage.map.set(MARKS_MOVING_CORRUPT_KEY, '{"entries":');
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.equal(result.journalQuarantined, true);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(result.marks, [mark('own.md')]);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B08 seedSources fails closed on unknown future journal version', () => {
  const storage = new ReadOnlyStorage([[MARKS_MOVING_KEY, JSON.stringify({
    version: 99, savedAt: at, entries: [],
  })]]);
  assert.deepEqual(seedSources(K, storage, state()), {
    ok: false, reason: 'journal-unavailable',
  });
});

test('GREEN B09 seedSources emits one claim for a verified one-hop terminal source and carries data', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  putRecord(storage, F, [mark('source.md')], [mark('source-carry.md', 'project-x')], 'txn-9');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-9', target.commit.digest)]);
  let generated = 0;
  const result = seedSources(K, storage, state('legacy', {
    kind: 'trusted', ids: new Set(['project-x']),
  }), {
    createTxn: () => { generated += 1; return 'mv-test-000009'; },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.marks, [mark('own.md'), mark('source.md')]);
  assert.deepEqual(result.carry, [mark('source-carry.md', 'project-x')]);
  assert.deepEqual(result.claims, [{ from: F, txn: 'mv-test-000009' }]);
  assert.equal(generated, 1);
  assert.equal(result.sourceCandidate.sourceKey, F);
  assert.equal(Object.hasOwn(result.sourceCandidate.hops[0], 'txn'), false);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B10 seedSources claims only the terminal source of a verified multi-hop chain', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('middle.md')], [], 'txn-10a');
  putRecord(storage, G, [mark('terminal.md')], [], 'txn-10b');
  const middle = readRecord(storage, F), terminal = readRecord(storage, G);
  putJournal(storage, [
    edge(K, F, 'txn-10a', middle.commit.digest),
    edge(F, G, 'txn-10b', terminal.commit.digest),
  ]);
  const result = seedSources(K, storage, state(), options('mv-test-000010'));
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, [{ from: G, txn: 'mv-test-000010' }]);
  assert.deepEqual(result.marks, [mark('terminal.md')]);
  assert.equal(result.sourceCandidate.hops.length, 2);
  assert.ok(!result.marks.some((item) => item.path === 'middle.md'));
});

test('GREEN B11 seedSources does not claim when target digest mismatches despite matching txn', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  putRecord(storage, F, [mark('other.md')], [], 'txn-11');
  putJournal(storage, [edge(K, F, 'txn-11', '0'.repeat(16))]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(result.marks, [mark('own.md')]);
});

test('GREEN B12 seedSources does not claim an ambiguous multi-destination chain', () => {
  const storage = new ReadOnlyStorage();
  const digest = digestOf([], [], false);
  putJournal(storage, [
    edge(K, F, 'txn-12a', digest),
    edge(K, G, 'txn-12b', digest),
  ]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B13 seedSources treats unreadable chain evidence as a hard failure', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('source.md')], [], 'txn-13');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-13', target.commit.digest)]);
  storage.unavailable.add(unsavedMarkKey(F));
  assert.deepEqual(seedSources(K, storage, state()), {
    ok: false, reason: 'source-unreadable',
  });
});

test('GREEN B14 seedSources does not claim an absent terminal record', () => {
  const storage = new ReadOnlyStorage();
  putJournal(storage, [edge(K, F, 'txn-14', '0'.repeat(16), 'done')]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
});

test('GREEN B15 seedSources treats an invalid terminal record as no claim, not a repair', () => {
  const storage = new ReadOnlyStorage();
  storage.map.set(unsavedMarkKey(F), '{broken');
  putJournal(storage, [edge(K, F, 'txn-15', '0'.repeat(16), 'done')]);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, []);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B16 seedSources blocks claims when project membership is deferred', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('unknown.md', 'project-unknown')], [], 'txn-16');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-16', target.commit.digest)]);
  const result = seedSources(K, storage, state('multi', {
    kind: 'unknown', reason: 'loading',
  }), options());
  assert.equal(result.ok, true);
  assert.equal(result.blockedReason, 'alive-unknown');
  assert.deepEqual(result.claims, []);
  assert.deepEqual(result.marks, []);
  assert.deepEqual(result.carry, []);
  assert.deepEqual(result.sourceCandidate.deferred, [mark('unknown.md', 'project-unknown')]);
});

test('GREEN B17 seedSources exposes but never claims a truncated twelve-hop prefix', () => {
  const keys = Array.from({ length: 14 }, (_, i) => i.toString(16).padStart(64, '0'));
  const storage = new ReadOnlyStorage();
  const edges = [];
  const marks = [mark('terminal.md')];
  const digest = digestOf(marks, [], false);
  for (let i = 0; i < 13; i += 1) {
    const txn = 'chain-' + i;
    if (i < 12) putRecord(storage, keys[i + 1], marks, [], txn);
    edges.push(edge(keys[i], keys[i + 1], txn, digest));
  }
  putJournal(storage, edges);
  const result = seedSources(keys[0], storage, state(), options());
  assert.equal(result.ok, true);
  assert.equal(result.blockedReason, 'chain-truncated');
  assert.equal(result.sourceCandidate.truncated, true);
  assert.deepEqual(result.claims, []);
  assert.deepEqual(result.marks, []);
});

test('GREEN B18 seedSources may claim the last verified prefix after a broken later edge', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('verified-prefix.md')], [], 'txn-18a');
  putRecord(storage, G, [mark('unverified.md')], [], 'txn-18b');
  const first = readRecord(storage, F);
  putJournal(storage, [
    edge(K, F, 'txn-18a', first.commit.digest),
    edge(F, G, 'txn-18b', '0'.repeat(16)),
  ]);
  const result = seedSources(K, storage, state(), options('mv-test-000018'));
  assert.equal(result.ok, true);
  assert.equal(result.sourceCandidate.stop, 'broken');
  assert.deepEqual(result.claims, [{ from: F, txn: 'mv-test-000018' }]);
  assert.deepEqual(result.marks, [mark('verified-prefix.md')]);
  assert.ok(!result.marks.some((item) => item.path === 'unverified.md'));
});

test('GREEN B19 seedSources may claim the verified prefix before a cycle', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('cycle-prefix.md')], [], 'txn-19a');
  const first = readRecord(storage, F);
  putJournal(storage, [
    edge(K, F, 'txn-19a', first.commit.digest),
    edge(F, K, 'txn-19b', '0'.repeat(16)),
  ]);
  const result = seedSources(K, storage, state(), options('mv-test-000019'));
  assert.equal(result.ok, true);
  assert.equal(result.sourceCandidate.stop, 'cycle');
  assert.deepEqual(result.claims, [{ from: F, txn: 'mv-test-000019' }]);
});

test('GREEN B20 seedSources does not call txn generation when there is no verified source', () => {
  const storage = new ReadOnlyStorage();
  let generated = 0;
  const result = seedSources(K, storage, state(), {
    createTxn: () => { generated += 1; throw new Error('must not be called'); },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.claims, []);
  assert.equal(generated, 0);
});

test('GREEN B21 seedSources fails closed when injected txn is malformed', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('source.md')], [], 'txn-21');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-21', target.commit.digest)]);
  assert.deepEqual(seedSources(K, storage, state(), {
    createTxn: () => 'not-a-transaction',
  }), { ok: false, reason: 'txn-unavailable' });
  assert.deepEqual(storage.writes, []);
});

test('GREEN B22 seedSources fails closed when txn generation throws', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('source.md')], [], 'txn-22');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-22', target.commit.digest)]);
  assert.deepEqual(seedSources(K, storage, state(), {
    createTxn: () => { throw new Error('rng unavailable'); },
  }), { ok: false, reason: 'txn-unavailable' });
  assert.deepEqual(storage.writes, []);
});

test('GREEN B23 seedSources preserves quarantine and never repairs malformed journal bytes', () => {
  const storage = new ReadOnlyStorage([[MARKS_MOVING_KEY, '{broken']]);
  const before = new Map(storage.map);
  const result = seedSources(K, storage, state(), options());
  assert.equal(result.ok, true);
  assert.equal(result.journalQuarantined, true);
  assert.deepEqual(result.claims, []);
  assert.deepEqual(storage.map, before);
  assert.deepEqual(storage.writes, []);
});

test('GREEN B24 every seed path is read-only and claims remain in-memory only', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  putRecord(storage, F, [mark('source.md')], [], 'txn-24');
  const target = readRecord(storage, F);
  putJournal(storage, [edge(K, F, 'txn-24', target.commit.digest)]);
  const before = new Map(storage.map);
  const result = seedSources(K, storage, state(), options('mv-test-000024'));
  assert.equal(result.ok, true);
  assert.equal(result.claims.length, 1);
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.map, before);
});
