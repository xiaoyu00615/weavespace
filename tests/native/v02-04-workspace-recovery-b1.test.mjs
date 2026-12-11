/**
 * V0.2-04E-B1 GREEN semantic contracts.
 * Exercises only read-only inspection/planning. Every storage adapter throws on writes.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MARKS_LAST_KEY, MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY,
  MARKS_VERSION, buildRecord, digestOf, readUnsavedMarks, unsavedMarkKey,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  verifyDelivery, resolveChain, planSeedSources, planMarksMigration,
} from '../../apps/shell/src/state/unsaved-mark-recovery.ts';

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
    throw new Error('planner attempted storage write');
  }
  removeItem(key) {
    this.writes.push(['remove', key]);
    throw new Error('planner attempted storage remove');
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

function recordRead(storage, key) {
  return readUnsavedMarks(storage, key);
}

function entry(from, to, txn, digest, phase = 'record-verified', ts = at) {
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

function putPointer(storage, key = K) {
  storage.map.set(MARKS_LAST_KEY, JSON.stringify({
    version: MARKS_VERSION, workspaceKey: key, savedAt: at,
    digest: '0'.repeat(16), mode: 'legacy', projects: [],
  }));
}

function trusted(ids = []) {
  return { kind: 'trusted', ids: new Set(ids) };
}

function seedState(alive = trusted()) {
  return { workspaceMode: 'legacy', alive };
}

function planState(from, tabs = [], mode = 'legacy', alive = trusted()) {
  return { workspaceKey: from, tabs, workspaceMode: mode, alive };
}

function emptyPort() {
  return {
    unsavedHints: () => [],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => [],
    pendingConsume: () => [],
  };
}

test('GREEN E01 verifyDelivery requires matching digest before transaction identity', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('target.md')], [], 'txn-1');
  const target = recordRead(storage, F);
  const good = entry(K, F, 'txn-1', target.commit.digest);
  assert.equal(verifyDelivery(good, target), true);
  assert.equal(verifyDelivery({ ...good, digest: '0'.repeat(16) }, target), false);
  assert.equal(verifyDelivery({ ...good, txn: 'other-txn' }, target), false);
});

test('GREEN E02 verifyDelivery accepts null target txn only after digest match', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('target.md')], [], null);
  const target = recordRead(storage, F);
  const e = entry(K, F, 'txn-2', target.commit.digest);
  assert.equal(verifyDelivery(e, target), true);
  assert.equal(verifyDelivery({ ...e, digest: 'f'.repeat(16) }, target), false);
});

test('GREEN E03 verifyDelivery rejects absent, invalid, unavailable and null-digest targets', () => {
  const storage = new ReadOnlyStorage();
  const absent = recordRead(storage, F);
  const e = entry(K, F, 'txn-3', '0'.repeat(16));
  assert.equal(verifyDelivery(e, absent), false);
  assert.equal(verifyDelivery({ ...e, digest: null }, {
    kind: 'present', commit: { txn: 'txn-3', digest: '0'.repeat(16) },
  }), false);
  assert.equal(verifyDelivery(e, { kind: 'unavailable' }), false);
  assert.equal(verifyDelivery(e, { kind: 'invalid' }), false);
});

test('GREEN E04 resolveChain returns no-edge without inventing a candidate', () => {
  assert.deepEqual(resolveChain(K, [], () => {
    throw new Error('no read expected');
  }), { ok: false, reason: 'no-edge' });
});

test('GREEN E05 resolveChain verifies one record-verified edge', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('target.md')], [], 'txn-4');
  const target = recordRead(storage, F);
  const e = entry(K, F, 'txn-4', target.commit.digest);
  const result = resolveChain(K, [e], (key) => recordRead(storage, key));
  assert.equal(result.ok, true);
  assert.equal(result.terminalKey, F);
  assert.deepEqual(result.hops, [{ kind: 'move', from: K, to: F, ts: at, phase: 'record-verified' }]);
  assert.equal(result.stop, 'end');
  assert.equal(result.truncated, false);
});

test('GREEN E06 resolveChain requires a done edge source to be absent', () => {
  const storage = new ReadOnlyStorage();
  const e = entry(K, F, 'txn-5', '0'.repeat(16), 'done');
  const result = resolveChain(K, [e], (key) => recordRead(storage, key));
  assert.equal(result.ok, true);
  assert.equal(result.terminalKey, F);
  assert.equal(result.hops.length, 1);
  const occupied = new ReadOnlyStorage();
  putRecord(occupied, K, [mark('old.md')]);
  assert.deepEqual(resolveChain(K, [e], (key) => recordRead(occupied, key)), {
    ok: false, reason: 'broken',
  });
});

test('GREEN E07 resolveChain fails closed on multiple distinct destinations', () => {
  const a = entry(K, F, 'txn-6a', '0'.repeat(16));
  const b = entry(K, G, 'txn-6b', '0'.repeat(16));
  assert.deepEqual(resolveChain(K, [a, b], () => {
    throw new Error('ambiguous edge must not read');
  }), { ok: false, reason: 'ambiguous' });
});

test('GREEN E08 resolveChain prefers unfinished over done, then newest same-destination edge', () => {
  const done = entry(K, F, 'txn-7a', '0'.repeat(16), 'done', '2026-12-01T00:00:00.000Z');
  const unfinished = entry(K, F, 'txn-7c', '0'.repeat(16), 'planned', '2026-12-03T00:00:00.000Z');
  const result = resolveChain(K, [done, unfinished], () => ({
    kind: 'present', commit: { txn: 'txn-7c', digest: '0'.repeat(16) },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.hops[0].phase, 'planned');
  assert.equal(result.hops[0].ts, '2026-12-03T00:00:00.000Z');
  assert.equal(Object.hasOwn(result.hops[0], 'txn'), false);

  const doneOlder = entry(K, F, 'txn-7d', '0'.repeat(16), 'done', '2026-12-01T00:00:00.000Z');
  const doneNewer = entry(K, F, 'txn-7e', '0'.repeat(16), 'done', '2026-12-04T00:00:00.000Z');
  const newestDone = resolveChain(K, [doneOlder, doneNewer], () => ({ kind: 'absent' }));
  assert.equal(newestDone.ok, true);
  assert.equal(newestDone.hops[0].ts, '2026-12-04T00:00:00.000Z');
  assert.equal(newestDone.hops[0].phase, 'done');
});

test('GREEN E09 resolveChain returns only the verified prefix after a broken later edge', () => {
  const first = entry(K, F, 'txn-8a', '1'.repeat(16));
  const second = entry(F, G, 'txn-8b', '2'.repeat(16));
  const result = resolveChain(K, [first, second], (key) => ({
    kind: 'present',
    commit: { txn: 'txn-8a', digest: '1'.repeat(16) },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.terminalKey, F);
  assert.deepEqual(result.hops, [{ kind: 'move', from: K, to: F, ts: at, phase: 'record-verified' }]);
  assert.equal(result.stop, 'broken');
});

test('GREEN E10 resolveChain rejects the whole prefix if a later read is unavailable', () => {
  const first = entry(K, F, 'txn-9a', '1'.repeat(16));
  const second = entry(F, G, 'txn-9b', '2'.repeat(16));
  const result = resolveChain(K, [first, second], (key) => key === F
    ? { kind: 'present', commit: { txn: 'txn-9a', digest: '1'.repeat(16) } }
    : { kind: 'unavailable' });
  assert.deepEqual(result, { ok: false, reason: 'unreadable' });
});

test('GREEN E11 resolveChain stops before a repeated cycle node', () => {
  const first = entry(K, F, 'txn-10a', '1'.repeat(16));
  const cycle = entry(F, K, 'txn-10b', '2'.repeat(16));
  const result = resolveChain(K, [first, cycle], () => ({
    kind: 'present', commit: { txn: 'txn-10a', digest: '1'.repeat(16) },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.terminalKey, F);
  assert.deepEqual(result.hops, [{ kind: 'move', from: K, to: F, ts: at, phase: 'record-verified' }]);
  assert.equal(result.stop, 'cycle');
});

test('GREEN E12 resolveChain distinguishes exact twelve-hop end from a thirteenth edge', () => {
  const keys = Array.from({ length: 14 }, (_, i) => i.toString(16).padStart(64, '0'));
  const digest = digestOf([], [], false);
  const twelve = Array.from({ length: 12 }, (_, i) =>
    entry(keys[i], keys[i + 1], 'twelve-' + i, digest));
  const reads = new Map(twelve.map((e) => [
    e.to,
    { kind: 'present', commit: { txn: e.txn, digest } },
  ]));
  const read = (key) => reads.get(key) ?? { kind: 'absent' };
  const exact = resolveChain(keys[0], twelve, read);
  assert.equal(exact.ok, true);
  assert.equal(exact.hops.length, 12);
  assert.equal(exact.stop, 'end');
  const thirteen = [...twelve, entry(keys[12], keys[13], 'thirteen-12', digest)];
  const truncated = resolveChain(keys[0], thirteen, read);
  assert.equal(truncated.ok, true);
  assert.equal(truncated.hops.length, 12);
  assert.equal(truncated.terminalKey, keys[12]);
  assert.equal(truncated.stop, 'truncated');
  assert.equal(truncated.truncated, true);
});

test('GREEN E13 planSeedSources returns own record unchanged when journal is absent', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')], [mark('own-carry.md')]);
  const result = planSeedSources(K, storage, seedState());
  assert.equal(result.ok, true);
  assert.deepEqual(result.ownMarks, [mark('own.md')]);
  assert.deepEqual(result.ownCarry, [mark('own-carry.md')]);
  assert.equal(result.sourceCandidate, null);
  assert.equal(result.rebuildOwn, false);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E14 planSeedSources reports a writable corrupt own record as rebuildOwn without writing', () => {
  const storage = new ReadOnlyStorage([[unsavedMarkKey(K), '{broken']]);
  const result = planSeedSources(K, storage, seedState());
  assert.equal(result.ok, true);
  assert.equal(result.rebuildOwn, true);
  assert.deepEqual(result.ownMarks, []);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E15 planSeedSources locks future-version own records', () => {
  const storage = new ReadOnlyStorage([[unsavedMarkKey(K), JSON.stringify({
    version: 99, workspaceKey: K, savedAt: at, marks: [], carry: [],
    degraded: false, commit: { txn: null, digest: '0'.repeat(16) },
  })]]);
  const result = planSeedSources(K, storage, seedState());
  assert.deepEqual(result, { ok: false, reason: 'own-locked' });
});

test('GREEN E16 planSeedSources refuses unreadable own storage', () => {
  const storage = new ReadOnlyStorage();
  storage.unavailable.add(unsavedMarkKey(K));
  assert.deepEqual(planSeedSources(K, storage, seedState()), {
    ok: false, reason: 'own-unreadable',
  });
});

test('GREEN E17 planSeedSources reports quarantine without repairing or choosing a source', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  storage.map.set(MARKS_MOVING_CORRUPT_KEY, '{"entries":');
  const result = planSeedSources(K, storage, seedState());
  assert.equal(result.ok, true);
  assert.equal(result.journalQuarantined, true);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E18 planSeedSources exposes a verified terminal source and all membership buckets', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  putRecord(storage, F, [
    mark('eligible.md', 'project-live'),
  ], [mark('legacy-carry.md')], 'txn-18');
  const target = recordRead(storage, F);
  putJournal(storage, [entry(K, F, 'txn-18', target.commit.digest)]);
  const result = planSeedSources(K, storage, {
    workspaceMode: 'multi',
    alive: { kind: 'trusted', ids: new Set(['project-live']) },
  });
  assert.equal(result.ok, true);
  assert.equal(result.sourceCandidate.sourceKey, F);
  assert.deepEqual(result.sourceCandidate.marks, [mark('eligible.md', 'project-live')]);
  assert.deepEqual(result.sourceCandidate.carry, [mark('legacy-carry.md')]);
  assert.deepEqual(result.sourceCandidate.droppedByPolicy, []);
  assert.deepEqual(result.sourceCandidate.terminalRecord, {
    savedAt: at, degraded: false, digest: target.commit.digest, marksCount: 1, carryCount: 1,
  });
  assert.equal(Object.hasOwn(result.sourceCandidate.hops[0], 'txn'), false);
  assert.equal(Object.hasOwn(result.sourceCandidate, 'txn'), false);
  assert.equal(Object.hasOwn(result, 'claims'), false);
  assert.deepEqual(result.sourceCandidate.deferred, []);
  assert.equal(result.sourceCandidate.retentionComplete, true);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E19 planSeedSources surfaces deferred identities and blocks retention completeness', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('unknown-project.md', 'project-unknown')], [], 'txn-19');
  const target = recordRead(storage, F);
  putJournal(storage, [entry(K, F, 'txn-19', target.commit.digest)]);
  const result = planSeedSources(K, storage, {
    workspaceMode: 'multi',
    alive: { kind: 'unknown', reason: 'loading' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.blockedReason, 'alive-unknown');
  assert.deepEqual(result.sourceCandidate.deferred, [mark('unknown-project.md', 'project-unknown')]);
  assert.equal(result.sourceCandidate.retentionComplete, false);
  assert.deepEqual(result.proposedMarks, []);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E20 planSeedSources treats terminal source read failure as a hard failure', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('source.md')], [], 'txn-20');
  const target = recordRead(storage, F);
  putJournal(storage, [entry(K, F, 'txn-20', target.commit.digest)]);
  storage.unavailable.add(unsavedMarkKey(F));
  assert.deepEqual(planSeedSources(K, storage, seedState()), {
    ok: false, reason: 'source-unreadable',
  });
});

test('GREEN E21 planSeedSources does not claim a source when the delivery digest is wrong', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, F, [mark('source.md')], [], 'txn-21');
  putJournal(storage, [entry(K, F, 'txn-21', '0'.repeat(16))]);
  const result = planSeedSources(K, storage, seedState());
  assert.equal(result.ok, true);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(storage.writes, []);
});

test('GREEN E22 planMarksMigration includes exactly the seven authorized source groups', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('from-disk.md')], [mark('from-carry.md')]);
  putRecord(storage, F, [mark('to-disk.md')], [mark('to-carry.md')]);
  putPointer(storage, F);
  const port = {
    unsavedHints: () => [
      { workspaceKey: K, tabs: [mark('current-hint.md')] },
      { workspaceKey: G, tabs: [mark('foreign-hint.md')] },
    ],
    unclaimedBatch: () => ({
      workspaceKey: K,
      tabs: [{ mode: 'live', projectId: null, path: 'from-unclaimed.md', hadUnsavedChanges: true }],
    }),
    pendingBatch: () => ({
      workspaceKey: K,
      tabs: [{ mode: 'live', projectId: null, path: 'from-pending.md', hadUnsavedChanges: true }],
    }),
    adoptedCarry: () => [mark('adopted-carry.md')],
    pendingConsume: () => [],
  };
  const state = planState(K, [{
    mode: 'live', projectId: null, path: 'dirty-tab.md', dirty: true, saving: false,
  }]);
  const result = planMarksMigration({
    from: K, to: F, storage, state, port, entry: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.sourceCount, 9);
  assert.equal(Object.hasOwn(result.plan, 'txn'), false);
  assert.equal(Object.hasOwn(result.plan, 'claims'), false);
  assert.equal(result.plan.planComplete, true);
  assert.deepEqual(result.plan.deferred, []);
  assert.deepEqual(result.plan.lost, []);
  assert.equal(result.plan.retained.length, 9);
  const paths = result.plan.retained.map((item) => item.path);
  for (const expected of [
    'from-disk.md', 'from-carry.md', 'to-disk.md', 'to-carry.md',
    'dirty-tab.md', 'current-hint.md', 'from-unclaimed.md',
    'from-pending.md', 'adopted-carry.md',
  ]) assert.ok(paths.includes(expected), 'missing ' + expected);
  assert.ok(!paths.includes('foreign-hint.md'));
  assert.deepEqual(storage.writes, []);
});

test('GREEN E23 planMarksMigration excludes foreign unclaimed and pending batches', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('from.md')]);
  putRecord(storage, F, []);
  const port = {
    ...emptyPort(),
    unclaimedBatch: () => ({
      workspaceKey: G,
      tabs: [{ mode: 'live', projectId: null, path: 'foreign-unclaimed.md', hadUnsavedChanges: true }],
    }),
    pendingBatch: () => ({
      workspaceKey: G,
      tabs: [{ mode: 'live', projectId: null, path: 'foreign-pending.md', hadUnsavedChanges: true }],
    }),
  };
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(K), port, entry: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.sourceCount, 1);
  assert.deepEqual(result.plan.retained, [mark('from.md')]);
});

test('GREEN E24 planMarksMigration excludes explicitly pending-consume identities from all inputs', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('disk.md')]);
  putRecord(storage, F, []);
  const port = {
    ...emptyPort(),
    pendingBatch: () => ({
      workspaceKey: K,
      tabs: [{ mode: 'live', projectId: null, path: 'consumed.md', hadUnsavedChanges: true }],
    }),
    pendingConsume: () => [mark('consumed.md')],
  };
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(K), port, entry: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.sourceCount, 1);
  assert.deepEqual(result.plan.retained, [mark('disk.md')]);
});

test('GREEN E25 planMarksMigration suppresses both source marks and carry only on strict delivery proof', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('source.md')], [mark('source-carry.md')]);
  putRecord(storage, F, [mark('target.md')], [], 'txn-25');
  const target = recordRead(storage, F);
  putJournal(storage, [entry(K, F, 'txn-25', target.commit.digest)]);
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.fromSuppressed, true);
  assert.equal(result.plan.sourceCount, 1);
  assert.deepEqual(result.plan.retained, [mark('target.md')]);
});

test('GREEN E26 planMarksMigration does not suppress on txn match with digest mismatch', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('source.md')], [mark('source-carry.md')]);
  putRecord(storage, F, [mark('target.md')], [], 'txn-26');
  putJournal(storage, [entry(K, F, 'txn-26', '0'.repeat(16))]);
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.fromSuppressed, false);
  const paths = result.plan.retained.map((item) => item.path);
  assert.ok(paths.includes('source.md'));
  assert.ok(paths.includes('source-carry.md'));
});

test('GREEN E27 planMarksMigration reports deferred, dropped, lost and retained separately', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [
    mark('deferred.md', 'unknown-project'),
    mark('legacy-unscoped.md'),
  ]);
  putRecord(storage, F, []);
  const result = planMarksMigration({
    from: K,
    to: F,
    storage,
    state: planState(K, [], 'multi', {
      kind: 'unknown', reason: 'loading',
    }),
    port: emptyPort(),
    entry: null,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.plan.deferred, [mark('deferred.md', 'unknown-project')]);
  assert.deepEqual(result.plan.droppedByPolicy, []);
  assert.deepEqual(result.plan.retained, []);
  assert.deepEqual(result.plan.lost, [mark('legacy-unscoped.md')]);
  assert.equal(result.plan.retention.lost, 1);
  assert.equal(result.plan.planComplete, false);
});

test('GREEN E28 planMarksMigration reports trusted removed projects as policy drops', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [
    mark('removed.md', 'project-removed'),
    mark('live.md', 'project-live'),
  ]);
  putRecord(storage, F, []);
  const result = planMarksMigration({
    from: K,
    to: F,
    storage,
    state: planState(K, [], 'multi', trusted(['project-live'])),
    port: emptyPort(),
    entry: null,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.plan.droppedByPolicy, [mark('removed.md', 'project-removed')]);
  assert.deepEqual(result.plan.retained, [mark('live.md', 'project-live')]);
  assert.deepEqual(result.plan.lost, []);
  assert.equal(result.plan.retention.droppedByPolicy, 1);
  assert.equal(result.plan.planComplete, true);
});

test('GREEN E29 planMarksMigration fails closed when pointer or journal reads are unavailable', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, []);
  putRecord(storage, F, []);
  storage.unavailable.add(MARKS_LAST_KEY);
  assert.deepEqual(planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  }), { ok: false, reason: 'pointer-unreadable' });
  storage.unavailable.delete(MARKS_LAST_KEY);
  storage.unavailable.add(MARKS_MOVING_KEY);
  assert.deepEqual(planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  }), { ok: false, reason: 'journal-unavailable' });
});

test('GREEN E30 every B1 planner remains read-only on normal and exceptional paths', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('own.md')]);
  putRecord(storage, F, [mark('source.md')], [], 'txn-30');
  const target = recordRead(storage, F);
  putJournal(storage, [entry(K, F, 'txn-30', target.commit.digest)]);
  const before = new Map(storage.map);
  planSeedSources(K, storage, seedState());
  planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  });
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.map, before);
});

test('GREEN E31 planMarksMigration refuses runtime tabs and hints bound to a different current key', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('from.md')]);
  putRecord(storage, F, []);
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(G, [{
      mode: 'live', projectId: null, path: 'foreign-dirty.md', dirty: true, saving: false,
    }]), port: emptyPort(), entry: null,
  });
  assert.deepEqual(result, { ok: false, reason: 'entry-stale' });
  assert.deepEqual(storage.writes, []);
});

test('GREEN E32 planMarksMigration refuses a competing unfinished destination from the same source', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, [mark('from.md')]);
  putRecord(storage, F, []);
  putJournal(storage, [entry(K, G, 'txn-32', null, 'planned')]);
  const result = planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  });
  assert.deepEqual(result, { ok: false, reason: 'entry-stale' });
  assert.deepEqual(storage.writes, []);
});

test('GREEN E33 planMarksMigration rejects even writable-corrupt pointer evidence', () => {
  const storage = new ReadOnlyStorage();
  putRecord(storage, K, []);
  putRecord(storage, F, []);
  storage.map.set(MARKS_LAST_KEY, '{broken');
  assert.deepEqual(planMarksMigration({
    from: K, to: F, storage, state: planState(K), port: emptyPort(), entry: null,
  }), { ok: false, reason: 'pointer-unreadable' });
  assert.deepEqual(storage.writes, []);
});

test('GREEN E34 planSeedSources distinguishes future journal versions from repairable corruption', () => {
  const future = new ReadOnlyStorage();
  future.map.set(MARKS_MOVING_KEY, JSON.stringify({ version: 99, savedAt: at, entries: [] }));
  assert.deepEqual(planSeedSources(K, future, seedState()), {
    ok: false, reason: 'journal-unavailable',
  });
  const corrupt = new ReadOnlyStorage();
  corrupt.map.set(MARKS_MOVING_KEY, '{broken');
  const result = planSeedSources(K, corrupt, seedState());
  assert.equal(result.ok, true);
  assert.equal(result.journalQuarantined, true);
  assert.equal(result.sourceCandidate, null);
  assert.deepEqual(corrupt.writes, []);
});

test('GREEN E35 planSeedSources never proposes an absent or invalid terminal record', () => {
  const absent = new ReadOnlyStorage();
  putJournal(absent, [entry(K, F, 'txn-35a', '0'.repeat(16), 'done')]);
  const noRecord = planSeedSources(K, absent, seedState());
  assert.equal(noRecord.ok, true);
  assert.equal(noRecord.sourceCandidate, null);
  const invalid = new ReadOnlyStorage([[unsavedMarkKey(F), '{broken']]);
  putJournal(invalid, [entry(K, F, 'txn-35b', '0'.repeat(16), 'done')]);
  const locked = planSeedSources(K, invalid, seedState());
  assert.equal(locked.ok, true);
  assert.equal(locked.sourceCandidate, null);
  assert.deepEqual(locked.proposedMarks, []);
  assert.deepEqual(locked.proposedCarry, []);
  assert.deepEqual(absent.writes, []);
  assert.deepEqual(invalid.writes, []);
});

test('GREEN E36 planSeedSources exposes but does not propose a truncated twelve-hop prefix', () => {
  const keys = Array.from({ length: 14 }, (_, i) => i.toString(16).padStart(64, '0'));
  const storage = new ReadOnlyStorage();
  const edges = [];
  for (let i = 0; i < 13; i += 1) {
    const txn = 'chain-' + i;
    if (i < 12) putRecord(storage, keys[i + 1], [mark('terminal.md')], [], txn);
    edges.push(entry(keys[i], keys[i + 1], txn,
      digestOf([mark('terminal.md')], [], false)));
  }
  putJournal(storage, edges);
  const result = planSeedSources(keys[0], storage, seedState());
  assert.equal(result.ok, true);
  assert.equal(result.sourceCandidate.sourceKey, keys[12]);
  assert.equal(result.sourceCandidate.hops.length, 12);
  assert.equal(result.sourceCandidate.truncated, true);
  assert.equal(result.blockedReason, 'chain-truncated');
  assert.deepEqual(result.proposedMarks, []);
  assert.deepEqual(result.proposedCarry, []);
  assert.deepEqual(storage.writes, []);
});
