import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const loadGuard = () => import('../../../../apps/shell/src/capabilities/terminal-guard.ts');

const IDLE = { pendingApprovals: 0, starting: 0, running: 0, closing: 0 };
const BUSY_CASES = [
  ['pendingApprovals', { ...IDLE, pendingApprovals: 1 }],
  ['starting', { ...IDLE, starting: 1 }],
  ['running', { ...IDLE, running: 1 }],
  ['closing', { ...IDLE, closing: 1 }]
];
const BLOCKED_CODE = 'ERR_TERMINAL_DEACTIVATE_BLOCKED';
const BLOCKED_REASON = '终端仍有会话或等待审批，请先在终端面板结束全部会话';
const UNAVAILABLE_CODE = 'ERR_TERMINAL_GUARD_UNAVAILABLE';
const UNAVAILABLE_REASON = '无法确认终端会话状态，已拒绝停用，请稍后重试';
const TOKEN = 'tok-t64-guard-secret-123';

function json(body, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' }
  });
}
function headerOf(headers, name) {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const hit = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return hit?.[1];
  }
  const hit = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return hit === undefined ? undefined : headers[hit];
}
function guardFetch(handler) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const call = {
      url: String(input), method: init.method ?? 'GET', init,
      token: headerOf(init.headers, 'x-ws-token'),
      contentType: headerOf(init.headers, 'content-type'),
      body: init.body
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, fetchImpl };
}
function tokenOk(call) {
  return call.url === '/api/session-token' && call.method === 'GET' && json({ token: TOKEN });
}
function guardResponse(body, status = 200) {
  return json(body, status);
}
function guardCallOk(call) {
  return call.url === '/api/terminal/guard' && call.method === 'POST';
}

test('T64-G01 idle guard allows deactivation and sends exact credentialed request', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const rec = guardFetch((call) => {
    if (call.url === '/api/session-token') return tokenOk(call);
    if (guardCallOk(call)) {
      return guardResponse({ status: 'ok', state: 'known', activity: IDLE });
    }
    throw Error('unexpected URL ' + call.url);
  });
  const guard = createTerminalDeactivationGuard({ fetchImpl: rec.fetchImpl });
  assert.equal(guard.canDeactivate(), true, 'never activated and inactive may deactivate');
  const result = await guard.check();
  assert.deepEqual(result, { ok: true, decision: 'allow', reason: 'idle' });
  assert.equal(rec.calls.length, 2);

  const [tokenCall, guardReq] = rec.calls;
  assert.equal(tokenCall.url, '/api/session-token');
  assert.equal(tokenCall.method, 'GET');
  assert.equal(tokenCall.token, undefined);
  assert.equal(tokenCall.init.credentials, 'same-origin');
  assert.equal(tokenCall.init.cache, 'no-store');
  assert.equal(tokenCall.init.redirect, 'error');

  assert.equal(guardReq.url, '/api/terminal/guard');
  assert.equal(guardReq.method, 'POST');
  assert.equal(guardReq.token, TOKEN);
  assert.equal(guardReq.contentType, 'application/json');
  assert.equal(guardReq.body, '{}');
  assert.equal(guardReq.init.credentials, 'same-origin');
  assert.equal(guardReq.init.cache, 'no-store');
  assert.equal(guardReq.init.redirect, 'error');
  assert.equal(JSON.stringify(result).includes(TOKEN), false, 'guard result leaked token');
  assert.equal(guard.canDeactivate(), true, 'known idle snapshot allows deactivation');

  // Real Host shape also carries `activity.state === 'known'`.
  const realShape = guardFetch((call) => {
    if (call.url === '/api/session-token') return tokenOk(call);
    if (guardCallOk(call)) {
      return guardResponse({ status: 'ok', state: 'known', activity: { state: 'known', ...IDLE } });
    }
    throw Error('unexpected URL');
  });
  const realResult = await createTerminalDeactivationGuard({ fetchImpl: realShape.fetchImpl }).check();
  assert.deepEqual(realResult, { ok: true, decision: 'allow', reason: 'idle' });
});

test('T64-G02 any active activity counter blocks deactivation with fixed code and reason', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  for (const [name, activity] of BUSY_CASES) {
    const rec = guardFetch((call) => {
      if (call.url === '/api/session-token') return tokenOk(call);
      if (guardCallOk(call)) return guardResponse({ status: 'ok', state: 'known', activity });
      throw Error('unexpected URL');
    });
    const guard = createTerminalDeactivationGuard({ fetchImpl: rec.fetchImpl });
    guard.noteActivated();
    assert.equal(guard.canDeactivate(), false, name + ': activated but guard snapshot unknown must be conservative');
    const result = await guard.check();
    assert.deepEqual(result, {
      ok: false, decision: 'busy', errorCode: BLOCKED_CODE, reason: BLOCKED_REASON
    }, name);
    assert.equal(guard.canDeactivate(), false, name + ': busy snapshot must not allow deactivation');
    assert.equal(JSON.stringify(result).includes(TOKEN), false, 'blocked result leaked token');
  }
});

test('T64-G03 guard 404 means terminal service not enabled and allows deactivation', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const rec = guardFetch((call) => {
    if (call.url === '/api/session-token') return tokenOk(call);
    if (guardCallOk(call)) return json({ status: 'unavailable' }, 404);
    throw Error('unexpected URL');
  });
  const guard = createTerminalDeactivationGuard({ fetchImpl: rec.fetchImpl });
  assert.deepEqual(await guard.check(), { ok: true, decision: 'allow', reason: 'disabled' });
  assert.equal(guard.canDeactivate(), true);
});

test('T64-G04 malformed, erroneous, aborted or timed-out guard fails closed with fixed reason', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  const tokenFailures = [
    () => json({ status: 'unavailable' }, 404),
    () => json('bad', 500),
    () => json({ token: '' }),
    () => json({ token: 123 }),
    () => {
      throw Error('network down ' + TOKEN);
    }
  ];
  for (const failure of tokenFailures) {
    const guard = createTerminalDeactivationGuard({ fetchImpl: async () => failure() });
    const result = await guard.check();
    assert.deepEqual(result, {
      ok: false, decision: 'unavailable', errorCode: UNAVAILABLE_CODE, reason: UNAVAILABLE_REASON
    });
    assert.equal(JSON.stringify(result).includes(TOKEN), false);
  }

  const guardFailures = [
    () => json({ status: 'error' }, 500),
    () => json({ status: 'error', errorCode: 'ERR_TERMINAL_FORBIDDEN' }, 403),
    () => json({ status: 'ok', state: 'unknown', activity: IDLE }),
    () => json({ status: 'ok', state: 'known' }),
    () => json({ status: 'ok', state: 'known', activity: { ...IDLE, running: -1 } }),
    () => json({ status: 'ok', state: 'known', activity: { ...IDLE, running: 1.5 } }),
    () => json({ status: 'ok', state: 'known', activity: { pendingApprovals: 0, starting: 0, running: 0 } }),
    () => json({ status: 'ok', state: 'known', activity: { ...IDLE, extra: 0 } }),
    () => json({ status: 'ok', state: 'known', activity: { state: 'unknown', ...IDLE } }),
    () => json('not-json-at-all'),
    () => {
      throw Error('guard transport exploded ' + TOKEN);
    }
  ];
  for (const failure of guardFailures) {
    const guard = createTerminalDeactivationGuard({
      fetchImpl: async (input) => {
        if (String(input) === '/api/session-token') return json({ token: TOKEN });
        return failure();
      }
    });
    const result = await guard.check();
    assert.deepEqual(result, {
      ok: false, decision: 'unavailable', errorCode: UNAVAILABLE_CODE, reason: UNAVAILABLE_REASON
    }, 'malformed guard must fail closed: ' + String(failure));
    assert.equal(JSON.stringify(result).includes(TOKEN), false);
  }

  // Timeout fail-closed: fetch waits until its AbortSignal fires.
  let aborted = false;
  const timeoutGuard = createTerminalDeactivationGuard({
    timeoutMs: 25,
    fetchImpl: (_input, init) => new Promise((_resolve, reject) => {
      const fail = () => { aborted = true; reject(Error('aborted')); };
      if (init?.signal?.aborted) fail();
      else init?.signal?.addEventListener('abort', fail, { once: true });
    })
  });
  const timedOut = await timeoutGuard.check();
  assert.equal(aborted, true, 'guard total timeout must abort fetch');
  assert.deepEqual(timedOut, {
    ok: false, decision: 'unavailable', errorCode: UNAVAILABLE_CODE, reason: UNAVAILABLE_REASON
  });

  // Caller cancellation also fails closed and aborts in-flight fetch.
  let outerAborted = false;
  const outer = new AbortController();
  const abortGuard = createTerminalDeactivationGuard({
    timeoutMs: 5000,
    fetchImpl: (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { outerAborted = true; reject(Error('outer abort')); }, { once: true });
    })
  });
  setTimeout(() => outer.abort(), 20);
  const cancelled = await abortGuard.check(outer.signal);
  assert.equal(outerAborted, true);
  assert.deepEqual(cancelled, {
    ok: false, decision: 'unavailable', errorCode: UNAVAILABLE_CODE, reason: UNAVAILABLE_REASON
  });
});

test('T64-G05 synchronous canDeactivate is conservative until a known idle snapshot', async () => {
  const { createTerminalDeactivationGuard } = await loadGuard();
  let activity = null;
  const guard = createTerminalDeactivationGuard({
    fetchImpl: async (input) => {
      if (String(input) === '/api/session-token') return json({ token: TOKEN });
      return json({ status: 'ok', state: 'known', activity });
    }
  });
  assert.equal(guard.canDeactivate(), true, 'fresh inactive guard may deactivate');
  guard.noteActivated();
  assert.equal(guard.canDeactivate(), false, 'activation without fresh idle proof blocks direct deactivate');
  activity = { ...IDLE, pendingApprovals: 1 };
  await guard.check();
  assert.equal(guard.canDeactivate(), false);
  activity = IDLE;
  await guard.check();
  assert.equal(guard.canDeactivate(), true);
  guard.noteActivated();
  assert.equal(guard.canDeactivate(), false, 're-activation resets known idle snapshot to unknown');

  const activeGuard = createTerminalDeactivationGuard({ fetchImpl: async () => { throw Error('unused'); } });
  assert.equal(activeGuard.canDeactivate(), true, 'never-enabled plugin stays allow');
});

test('T64-G06 guard source has no logging, storage, bridge or leaked secrets', () => {
  const source = readFileSync(join(root, 'apps/shell/src/capabilities/terminal-guard.ts'), 'utf8');
  for (const pattern of [/console\./, /\blocalStorage\b/, /\bsessionStorage\b/, /postMessage/,
    /window\.parent/, /document\.cookie/, /WebSocket/, /eval\s*\(/, /new\s+Function\b/]) {
    assert.doesNotMatch(source, pattern, 'terminal guard contains forbidden ' + pattern);
  }
  assert.match(source, /1500/, 'default timeout must freeze at 1500 ms');
  assert.match(source, /ERR_TERMINAL_DEACTIVATE_BLOCKED/);
  assert.match(source, /ERR_TERMINAL_GUARD_UNAVAILABLE/);
});
