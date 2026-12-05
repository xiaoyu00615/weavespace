import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withHeldStart, withFixtureCleanup } from '../helpers/bounded-waits.ts';
import { makeHarness, makeRoots, MemoryStorage, nodeOf, startHost } from '../helpers/s11c-harness.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Independent outer guard: RED must terminate without waiting for a missing signal.
async function guard<T>(p: Promise<T>, ms = 500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('OUTER_GUARD: implementation failed to settle')), ms);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

test('CI-W01 operation returns before started: fail with actual error and release once', async () => {
  const signal = deferred<void>();
  let releases = 0;
  let entered = false;
  await assert.rejects(guard(withHeldStart('W01', signal.promise,
    Promise.resolve({ ok: false, errorCode: 'ERR_PROJECT_UNAVAILABLE' }),
    () => { releases++; }, async () => { entered = true; }, 50)),
    /W01.*settled before started.*ERR_PROJECT_UNAVAILABLE/);
  assert.equal(entered, false);
  assert.equal(releases, 1);
});

test('CI-W02 operation rejects before started: preserve original error and release once', async () => {
  const signal = deferred<void>();
  const operation = deferred<void>();
  void operation.promise.catch(() => undefined);
  let releases = 0;
  const p = withHeldStart('W02', signal.promise, operation.promise,
    () => { releases++; }, async () => { assert.fail('unexpected body'); }, 50);
  operation.reject(new Error('sentinel rejection'));
  await assert.rejects(guard(p), /W02.*rejected before started.*sentinel rejection/);
  assert.equal(releases, 1);
});

test('CI-W03 missing signal: bounded timeout releases and drains operation', async () => {
  const signal = deferred<void>();
  const operation = deferred<void>();
  let releases = 0;
  await assert.rejects(guard(withHeldStart('W03', signal.promise, operation.promise,
    () => { releases++; operation.resolve(); }, async () => { assert.fail('unexpected body'); }, 30)),
    /W03.*started timeout/);
  assert.equal(releases, 1);
  await operation.promise;
});

test('CI-W04 normal signal preserves hold until explicit release', async () => {
  const signal = deferred<void>();
  const operation = deferred<void>();
  let releases = 0;
  const p = withHeldStart('W04', signal.promise, operation.promise,
    () => { releases++; operation.resolve(); }, async release => {
      assert.equal(releases, 0);
      release();
      await operation.promise;
      return 'done';
    }, 50);
  signal.resolve();
  assert.equal(await guard(p), 'done');
  assert.equal(releases, 1);
});

test('CI-W05 assertion after signal: release and drain without masking original failure', async () => {
  const signal = deferred<void>();
  const operation = deferred<void>();
  let releases = 0;
  const p = withHeldStart('W05', signal.promise, operation.promise,
    () => { releases++; operation.resolve(); }, async () => {
      assert.fail('original business assertion');
    }, 50);
  signal.resolve();
  await assert.rejects(guard(p), /original business assertion/);
  assert.equal(releases, 1);
  await operation.promise;
});

test('CI-W06 real Host unavailable project: opener returns before Client signal', async () => {
  const roots = await makeRoots('ws-ci-w06-');
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    const release = h.holdNextOpen();
    const started = h.nextOpenStarted();
    const pending = h.opener.openNode(nodeOf('a.md', 'project-c'), 'project-c');
    try {
      await assert.rejects(guard(withHeldStart('W06', started, pending, release,
        async () => { assert.fail('unavailable project entered body'); }, 100)),
        /W06.*settled before started.*ERR_PROJECT_UNAVAILABLE/);
      assert.equal(h.callCount('openDocument'), 0);
      const outcome = await pending;
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.errorCode, 'ERR_PROJECT_UNAVAILABLE');
    } finally { release(); }
  } finally {
    try { await host.close(); } finally { await roots.cleanup(); }
  }
});

test('CI-W07 operation still pending after release: report drain timeout and preserve original error', async () => {
  const operation = deferred<void>();
  let releases = 0;
  await assert.rejects(guard(withHeldStart('W07', Promise.resolve(), operation.promise,
    () => { releases++; }, async () => { assert.fail('original failure W07'); }, 30)),
    /original failure W07.*drain timeout after release/);
  assert.equal(releases, 1);
});

test('CI-W08 cleanup orders Host close before root removal and preserves original assertion', async () => {
  const order: string[] = [];
  await assert.rejects(withFixtureCleanup('W08',
    { async close() { order.push('close'); } },
    { async cleanup() { order.push('roots'); } },
    async () => { assert.fail('original failure W08'); }), /original failure W08/);
  assert.deepEqual(order, ['close', 'roots']);
});

test('CI-W09 close timeout retains roots and reports original failure plus cleanup error', async () => {
  let removed = false;
  await assert.rejects(guard(withFixtureCleanup('W09',
    { close: () => new Promise<void>(() => undefined) },
    { async cleanup() { removed = true; } },
    async () => { assert.fail('original failure W09'); }, 30)),
    /original failure W09.*host close timeout; roots retained/);
  assert.equal(removed, false);
});

test('CI-W10 root cleanup rejection is not swallowed', async () => {
  await assert.rejects(withFixtureCleanup('W10',
    { async close() {} },
    { async cleanup() { throw new Error('root cleanup sentinel'); } },
    async () => 'success'), /root cleanup sentinel/);
});
