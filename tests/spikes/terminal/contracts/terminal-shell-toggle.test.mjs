import assert from 'node:assert/strict';
import { test } from 'node:test';

const loadGuard = () => import('../../../../apps/shell/src/capabilities/terminal-guard.ts');
const loadDeactivation = () => import('../../../../apps/shell/src/capabilities/terminal-deactivation.ts');
const loadPreferences = () => import('../../../../apps/shell/src/preferences/workbench-preferences.ts');

const PLUGIN_ID = 'weavespace.terminal';
const SECRET = 'tok-t73-secret-value-123';
const RACE_CODE = 'ERR_TERMINAL_DEACTIVATE_RACE';
const RACE_REASON = '停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试';
const ROLLBACK_CODE = 'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED';
const ROLLBACK_REASON = '停用结果未确认，请刷新并核对插件状态与终端会话';
const IDLE = { pendingApprovals: 0, starting: 0, running: 0, closing: 0 };

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    failSet: false,
    writes: 0,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (this.failSet) throw Error('storage unavailable ' + SECRET);
      this.writes++;
      values.set(key, value);
    }
  };
}
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' }
  });
}
function guardServer(scripts) {
  let checkIndex = 0;
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? 'GET' });
    if (url === '/api/session-token') return json({ token: SECRET });
    if (url === '/api/terminal/guard') {
      const script = scripts[Math.min(checkIndex, scripts.length - 1)];
      checkIndex++;
      return script();
    }
    throw Error('unexpected URL ' + url);
  };
  return { calls, fetchImpl, checks: () => checkIndex };
}
const idle = () => json({ status: 'ok', state: 'known', activity: IDLE });
const busy = (field = 'running') => json({ status: 'ok', state: 'known', activity: { ...IDLE, [field]: 1 } });
const unavailable = () => json({ status: 'error', errorCode: 'ERR_TERMINAL_FORBIDDEN' }, 403);

function runtimeStub({ activateStatus = 'ACTIVE', activateThrows = false } = {}) {
  const calls = [];
  return {
    calls,
    async activate(pluginId) {
      calls.push(['activate', pluginId]);
      if (activateThrows) throw Error('activation failed ' + SECRET);
      return { status: activateStatus };
    }
  };
}

function assertNoSecret(value) {
  assert.equal(JSON.stringify(value).includes(SECRET), false, 'result must not leak token/exception details');
}

test('T73-T01 idle -> busy rollback restores preference and plugin with fixed race code', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  const storage = memoryStorage();
  const store = createPluginPreferenceStore(storage);
  assert.equal(store.set(PLUGIN_ID, true), true);
  const previousPreference = store.get(PLUGIN_ID);
  assert.equal(previousPreference, true);
  assert.equal(store.set(PLUGIN_ID, false), true, 'simulate registry writing enabled=false');

  // The first guard check belongs to the registry (validated by T73-T06 / real Chrome);
  // the helper only performs the post-deactivation confirmation.
  const server = guardServer([() => busy('pendingApprovals')]);
  const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
  const runtime = runtimeStub();

  const result = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID,
    wasActive: true,
    previousPreference,
    runtime,
    preferenceStore: store,
    guard
  });

  assert.deepEqual(result, { ok: false, errorCode: RACE_CODE, reason: RACE_REASON });
  assertNoSecret(result);
  assert.equal(server.checks(), 1, 'post-deactivation confirmation must call guard again');
  assert.deepEqual(runtime.calls, [['activate', PLUGIN_ID]], 'rollback must reactivate the terminal plugin');
  assert.equal(store.get(PLUGIN_ID), true, 'rollback must restore the previous preference');
  assert.equal(storage.failSet, false);
  assert.equal(guard.canDeactivate(), false, 'after rollback activation guard snapshot must stay conservative');
});

test('T73-T02 idle -> unavailable or throwing second check rolls back with race code and no leak', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  for (const second of [unavailable, () => { throw Error('transport exploded ' + SECRET); }]) {
    const storage = memoryStorage();
    const store = createPluginPreferenceStore(storage);
    assert.equal(store.set(PLUGIN_ID, true), true);
    const previousPreference = store.get(PLUGIN_ID);
    assert.equal(store.set(PLUGIN_ID, false), true);
    const server = guardServer([second]);
    const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
    const runtime = runtimeStub();

    const result = await confirmTerminalDeactivation({
      pluginId: PLUGIN_ID,
      wasActive: true,
      previousPreference,
      runtime,
      preferenceStore: store,
      guard
    });
    assert.deepEqual(result, { ok: false, errorCode: RACE_CODE, reason: RACE_REASON });
    assertNoSecret(result);
    assert.equal(server.checks(), 1);
    assert.deepEqual(runtime.calls, [['activate', PLUGIN_ID]]);
    assert.equal(store.get(PLUGIN_ID), true);
    assert.equal(guard.canDeactivate(), false);
  }
});

test('T73-T03 idle -> idle confirms deactivation without rollback', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  const storage = memoryStorage();
  const store = createPluginPreferenceStore(storage);
  assert.equal(store.set(PLUGIN_ID, true), true);
  const previousPreference = store.get(PLUGIN_ID);
  assert.equal(store.set(PLUGIN_ID, false), true);
  const server = guardServer([idle]);
  const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
  const runtime = runtimeStub();

  const result = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID,
    wasActive: true,
    previousPreference,
    runtime,
    preferenceStore: store,
    guard
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(server.checks(), 1);
  assert.deepEqual(runtime.calls, [], 'successful deactivation must not reactivate');
  assert.equal(store.get(PLUGIN_ID), false, 'preference stays disabled after successful confirmation');
});

test('T73-T04 rollback preference failure reports rollback failed while still restoring plugin', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  const storage = memoryStorage();
  const store = createPluginPreferenceStore(storage);
  assert.equal(store.set(PLUGIN_ID, true), true);
  const previousPreference = store.get(PLUGIN_ID);
  assert.equal(store.set(PLUGIN_ID, false), true);
  storage.failSet = true;
  const server = guardServer([() => busy('closing')]);
  const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
  const runtime = runtimeStub();

  const result = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID,
    wasActive: true,
    previousPreference,
    runtime,
    preferenceStore: store,
    guard
  });

  assert.deepEqual(result, { ok: false, errorCode: ROLLBACK_CODE, reason: ROLLBACK_REASON });
  assertNoSecret(result);
  assert.deepEqual(runtime.calls, [['activate', PLUGIN_ID]], 'plugin restoration must still be attempted');
  assert.equal(store.get(PLUGIN_ID), false, 'failed preference restore leaves stored value disabled as observed');
});

test('T73-T05 rollback reactivation failure reports rollback failed without throwing', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  for (const mode of [{ activateStatus: 'INACTIVE' }, { activateThrows: true }]) {
    const storage = memoryStorage();
    const store = createPluginPreferenceStore(storage);
    assert.equal(store.set(PLUGIN_ID, true), true);
    const previousPreference = store.get(PLUGIN_ID);
    assert.equal(store.set(PLUGIN_ID, false), true);
    const server = guardServer([() => busy('running')]);
    const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
    const runtime = runtimeStub(mode);

    const result = await confirmTerminalDeactivation({
      pluginId: PLUGIN_ID,
      wasActive: true,
      previousPreference,
      runtime,
      preferenceStore: store,
      guard
    });

    assert.deepEqual(result, { ok: false, errorCode: ROLLBACK_CODE, reason: ROLLBACK_REASON });
    assertNoSecret(result);
    assert.equal(store.get(PLUGIN_ID), true, 'preference restore is independent from plugin restoration');
    assert.deepEqual(runtime.calls, [['activate', PLUGIN_ID]]);
  }
});

test('T73-T06 first-check denial keeps existing guard codes and rollback never runs; non-active previous state cannot claim race', async () => {
  const { createTerminalDeactivationGuard, TERMINAL_DEACTIVATE_BLOCKED_CODE, TERMINAL_DEACTIVATE_BLOCKED_REASON,
    TERMINAL_GUARD_UNAVAILABLE_CODE, TERMINAL_GUARD_UNAVAILABLE_REASON } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();

  const blocked = guardServer([() => busy('closing')]);
  const blockedResult = await createTerminalDeactivationGuard({ fetchImpl: blocked.fetchImpl }).check();
  assert.deepEqual(blockedResult, {
    ok: false, decision: 'busy', errorCode: TERMINAL_DEACTIVATE_BLOCKED_CODE,
    reason: TERMINAL_DEACTIVATE_BLOCKED_REASON
  });
  assert.equal(blocked.checks(), 1);

  const unavailableServer = guardServer([unavailable]);
  const unavailableResult = await createTerminalDeactivationGuard({ fetchImpl: unavailableServer.fetchImpl }).check();
  assert.deepEqual(unavailableResult, {
    ok: false, decision: 'unavailable', errorCode: TERMINAL_GUARD_UNAVAILABLE_CODE,
    reason: TERMINAL_GUARD_UNAVAILABLE_REASON
  });

  // Even if a second check fails, a pre-state that was not ACTIVE cannot be reported as a clean race rollback.
  const storage = memoryStorage();
  const { createPluginPreferenceStore, isPersistablePluginId } = await loadPreferences();
  assert.equal(isPersistablePluginId(PLUGIN_ID), true);
  const store = createPluginPreferenceStore(storage);
  assert.equal(store.set(PLUGIN_ID, false), true);
  const server = guardServer([() => busy('starting')]);
  const guard = createTerminalDeactivationGuard({ fetchImpl: server.fetchImpl });
  const runtime = runtimeStub();
  const result = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID,
    wasActive: false,
    previousPreference: store.get(PLUGIN_ID),
    runtime,
    preferenceStore: store,
    guard
  });
  assert.deepEqual(result, { ok: false, errorCode: ROLLBACK_CODE, reason: ROLLBACK_REASON });
  assert.equal(server.checks(), 1);
  assert.deepEqual(runtime.calls, [], 'non-active previous state must not be activated');
});

test('T73-T07 two Shell pages share Host guard counts and keep independent preferences', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const { confirmTerminalDeactivation } = await loadDeactivation();
  const { createPluginPreferenceStore } = await loadPreferences();

  let running = 1;
  const makeServer = () => {
    const calls = [];
    const fetchImpl = async (input, init = {}) => {
      const url = String(input);
      calls.push({ url, method: init.method ?? 'GET' });
      if (url === '/api/session-token') return json({ token: SECRET });
      if (url === '/api/terminal/guard') {
        return running > 0
          ? json({ status: 'ok', state: 'known', activity: { ...IDLE, running } })
          : idle();
      }
      throw Error('unexpected URL ' + url);
    };
    return { calls, fetchImpl };
  };

  const storageA = memoryStorage();
  const storageB = memoryStorage();
  const storeA = createPluginPreferenceStore(storageA);
  const storeB = createPluginPreferenceStore(storageB);
  assert.equal(storeA.set(PLUGIN_ID, true), true);
  assert.equal(storeB.set(PLUGIN_ID, true), true);

  const serverA = makeServer();
  const serverB = makeServer();
  const guardA = createTerminalDeactivationGuard({ fetchImpl: serverA.fetchImpl });
  const guardB = createTerminalDeactivationGuard({ fetchImpl: serverB.fetchImpl });

  const blockedA = await guardA.check();
  const blockedB = await guardB.check();
  assert.equal(blockedA.ok, false);
  assert.equal(blockedB.ok, false);
  assert.equal(blockedA.errorCode, 'ERR_TERMINAL_DEACTIVATE_BLOCKED');
  assert.equal(blockedB.errorCode, 'ERR_TERMINAL_DEACTIVATE_BLOCKED');
  assert.equal(storeA.get(PLUGIN_ID), true);
  assert.equal(storeB.get(PLUGIN_ID), true);

  // Page A succeeds while idle; page B hits a new busy proof on its second check and rolls back in its own store.
  running = 0;
  assert.equal(storeA.set(PLUGIN_ID, false), true);
  const runtimeA = runtimeStub();
  const resultA = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID, wasActive: true, previousPreference: true,
    runtime: runtimeA, preferenceStore: storeA, guard: guardA
  });
  assert.deepEqual(resultA, { ok: true });
  assert.equal(storeA.get(PLUGIN_ID), false);

  assert.equal(storeB.set(PLUGIN_ID, false), true);
  const serverB2 = makeServer();
  let secondCall = 0;
  const racyFetch = async (input, init = {}) => {
    const url = String(input);
    if (url === '/api/terminal/guard') {
      secondCall++;
      return json({ status: 'ok', state: 'known', activity: { ...IDLE, running: 1 } });
    }
    return serverB2.fetchImpl(input, init);
  };
  const racyGuard = createTerminalDeactivationGuard({ fetchImpl: racyFetch });
  const runtimeB = runtimeStub();
  const resultB = await confirmTerminalDeactivation({
    pluginId: PLUGIN_ID, wasActive: true, previousPreference: true,
    runtime: runtimeB, preferenceStore: storeB, guard: racyGuard
  });
  assert.equal(secondCall, 1, 'page B second check must observe the new shared busy count');
  assert.deepEqual(resultB, { ok: false, errorCode: RACE_CODE, reason: RACE_REASON });
  assert.equal(storeB.get(PLUGIN_ID), true, 'page B must restore its own previous preference');
  assert.deepEqual(runtimeB.calls, [['activate', PLUGIN_ID]]);
  assertNoSecret(resultB);
});
