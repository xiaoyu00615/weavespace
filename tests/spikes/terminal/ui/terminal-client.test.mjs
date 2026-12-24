import assert from 'node:assert/strict';
import { test } from 'node:test';

const loadClient = () => import('../../../../apps/terminal/src/terminal-client.ts');

const ORIGIN = 'http://127.0.0.1:5196';
const session = {
  sessionId: 'session-1', profileId: 'cmd', projectId: 'project-a', projectLabel: '项目 A',
  profileLabel: 'CMD', phase: 'running', faulted: false, generation: 2
};
const profile = { profileId: 'cmd', label: 'CMD' };
const activity = { state: 'known', pendingApprovals: 0, starting: 0, running: 1, closing: 0 };
const released = { status: 'released', restartRequired: false };
const unconfirmed = { status: 'unconfirmed', restartRequired: true, code: 'terminal-cleanup-unconfirmed' };

function headerOf(headers, name) {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const hit = headers.find(([k]) => k.toLowerCase() === name);
    return hit?.[1];
  }
  const hit = Object.keys(headers).find(k => k.toLowerCase() === name);
  return hit === undefined ? undefined : headers[hit];
}
function jsonResponse(body, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' }
  });
}
function recordingFetch(handler) {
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
function ndjsonStream(byteChunks, hooks = {}) {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    start(controller) {
      hooks.controller = controller;
    },
    pull(controller) {
      if (index >= byteChunks.length) return new Promise(() => {});
      controller.enqueue(typeof byteChunks[index] === 'string' ? encoder.encode(byteChunks[index]) : byteChunks[index]);
      index++;
    },
    cancel() {
      hooks.cancelled = true;
    }
  });
}
function ndjsonResponse(chunks, hooks = {}) {
  return new Response(ndjsonStream(chunks, hooks), {
    status: 200, headers: { 'content-type': 'application/x-ndjson; charset=utf-8' }
  });
}

test('T63-C01 bootstrap stores token only in closure and calls fixed endpoints', async () => {
  const { createTerminalClient } = await loadClient();
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-secret-123' });
    if (call.url === '/api/extensions/terminal/status') {
      return jsonResponse({ status: 'ok', available: true, reason: 'ready', profiles: [profile], activity });
    }
    if (call.url === '/api/extensions/terminal/projects') return jsonResponse({ status: 'ok', projects: [] });
    if (call.url === '/api/extensions/terminal/sessions') return jsonResponse({ status: 'ok', sessions: [] });
    if (call.url === '/api/extensions/terminal/create') {
      return jsonResponse({ status: 'ok', outcome: 'pending', session });
    }
    if (call.url === '/api/extensions/terminal/write') return jsonResponse({ status: 'ok', accepted: true });
    if (call.url === '/api/extensions/terminal/resize') return jsonResponse({ status: 'ok', accepted: false });
    if (call.url === '/api/extensions/terminal/interrupt') return jsonResponse({ status: 'ok', accepted: true });
    if (call.url === '/api/extensions/terminal/close') return jsonResponse({ status: 'ok', cleanup: released });
    throw Error('unexpected URL ' + call.url);
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  assert.equal(JSON.stringify(client).includes('tok-secret'), false);
  assert.equal(Object.keys(client).some(k => /token/i.test(k)), false);

  await assert.rejects(() => client.status(), (e) => e.code === 'ERR_TERMINAL_DISABLED' && e.message === '终端服务未启用');
  await client.bootstrap();
  assert.equal(recorder.calls[0].url, '/api/session-token');
  assert.equal(recorder.calls[0].method, 'GET');
  assert.equal(recorder.calls[0].init.credentials, 'omit');
  assert.equal(recorder.calls[0].init.cache, 'no-store');
  assert.equal(recorder.calls[0].init.redirect, 'error');
  assert.equal(recorder.calls[0].token, undefined);

  const status = await client.status();
  assert.deepEqual(status, { available: true, reason: 'ready', profiles: [profile], activity });
  assert.equal(recorder.calls[1].url, '/api/extensions/terminal/status');
  assert.equal(recorder.calls[1].method, 'POST');
  assert.equal(recorder.calls[1].token, 'tok-secret-123');
  assert.equal(recorder.calls[1].contentType, 'application/json');
  assert.equal(recorder.calls[1].body, '{}');
  assert.equal(recorder.calls[1].init.credentials, 'omit');
  assert.equal(recorder.calls[1].init.cache, 'no-store');
  assert.equal(recorder.calls[1].init.redirect, 'error');

  assert.deepEqual(await client.projects(), []);
  assert.equal(recorder.calls.at(-1).body, '{}');
  assert.deepEqual(await client.sessions(), []);
  assert.equal(recorder.calls.at(-1).body, '{}');

  assert.deepEqual(await client.create({ projectId: 'project-a', profileId: 'cmd', operationId: 'op-1' }),
    { outcome: 'pending', session });
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { projectId: 'project-a', profileId: 'cmd', operationId: 'op-1' });

  assert.equal(await client.write({ sessionId: 's', generation: 2 }, 'echo ok\r'), true);
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { sessionId: 's', generation: 2, text: 'echo ok\r' });
  assert.equal(await client.resize({ sessionId: 's', generation: 2 }, 101, 37), false);
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { sessionId: 's', generation: 2, cols: 101, rows: 37 });
  assert.equal(await client.interrupt({ sessionId: 's', generation: 2 }), true);
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { sessionId: 's', generation: 2 });
  assert.deepEqual(await client.close('s'), released);
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { sessionId: 's' });

  for (const call of recorder.calls) {
    assert.equal(call.url.startsWith('/api/session-token') || call.url.startsWith('/api/extensions/terminal/'), true, call.url);
  }
});

test('T63-C02 fixed error mapping never leaks raw exceptions, bodies or token', async () => {
  const { createTerminalClient, TerminalClientFailure } = await loadClient();
  let next = jsonResponse({ token: 'tok-secret-999' });
  const recorder = recordingFetch(() => next);
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();
  recorder.calls.length = 0;

  const cases = [
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_FORBIDDEN' }, 403), 'ERR_TERMINAL_FORBIDDEN', '请求被拒绝'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_PROJECT_UNAVAILABLE' }, 403), 'ERR_TERMINAL_PROJECT_UNAVAILABLE', '项目已不可用或授权已撤销'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_NOT_FOUND' }, 404), 'ERR_TERMINAL_NOT_FOUND', '会话不存在或不可用'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_NOT_RUNNING' }, 409), 'ERR_TERMINAL_NOT_RUNNING', '会话当前无法操作'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_CONFLICT' }, 409), 'ERR_TERMINAL_CONFLICT', '操作编号存在冲突'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_CAPACITY' }, 409), 'ERR_TERMINAL_CAPACITY', '终端会话数量已达上限'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_BUSY' }, 409), 'ERR_TERMINAL_BUSY', '已有待确认的终端请求，请先完成本机确认'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_UNAVAILABLE' }, 503), 'ERR_TERMINAL_UNAVAILABLE', '终端当前不可用'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_INVALID' }, 400), 'ERR_TERMINAL_INVALID', '请求参数无效'],
    [jsonResponse({ status: 'unavailable' }, 404), 'ERR_TERMINAL_DISABLED', '终端服务未启用'],
    [jsonResponse('<html>secret stack tok-secret-999</html>', 500), 'ERR_TERMINAL_UNAVAILABLE', '终端当前不可用'],
    [jsonResponse({ status: 'error', errorCode: 'ERR_UNKNOWN', extra: 'tok-secret-999' }, 500), 'ERR_TERMINAL_UNAVAILABLE', '终端当前不可用'],
    [jsonResponse({ status: 'ok', available: 'yes' }), 'ERR_TERMINAL_UNAVAILABLE', '终端当前不可用']
  ];
  for (const [response, code, message] of cases) {
    next = response;
    await assert.rejects(() => client.projects(), (error) => {
      assert.ok(error instanceof TerminalClientFailure);
      assert.equal(error.code, code);
      assert.equal(error.message, message);
      assert.equal(String(error.stack).includes('tok-secret-999'), false);
      assert.equal(error.message.includes('tok-secret-999'), false);
      return true;
    });
  }

  const failing = createTerminalClient({ fetchImpl: async () => { throw Error('network exploded tok-secret-999'); } });
  await assert.rejects(() => failing.bootstrap(), (error) => {
    assert.equal(error.code, 'ERR_TERMINAL_UNAVAILABLE');
    assert.equal(error.message, '终端当前不可用');
    return true;
  });
  const badToken = createTerminalClient({ fetchImpl: async () => jsonResponse({ token: '' }) });
  await assert.rejects(() => badToken.bootstrap(), (error) => error.code === 'ERR_TERMINAL_DISABLED');
});

test('T63-C03 attach decodes split NDJSON frames in order and stops at closed', async () => {
  const { createTerminalClient } = await loadClient();
  const events = [
    { type: 'attached', session, gap: true },
    { type: 'buffer', text: '旧输出' },
    { type: 'output', seq: 1, text: '第一段' },
    { type: 'state', phase: 'running', faulted: false },
    { type: 'output', seq: 2, text: '第二段\n' },
    { type: 'closed', phase: 'closed', cleanup: released }
  ];
  const full = Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const cuts = [1, 7, 40, 113, full.length];
  const chunks = [];
  let start = 0;
  for (const cut of cuts) {
    if (cut > start) chunks.push(full.subarray(start, cut));
    start = cut;
  }
  const hooks = {};
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
    if (call.url === '/api/extensions/terminal/attach') return ndjsonResponse(chunks, hooks);
    throw Error('unexpected ' + call.url);
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();
  const seen = [];
  const faults = [];
  await client.attach({ sessionId: 'session-1', generation: 2 }, e => seen.push(e), undefined, code => faults.push(code));
  assert.deepEqual(seen, events);
  assert.deepEqual(faults, []);
  assert.equal(hooks.cancelled, true);
  assert.deepEqual(JSON.parse(recorder.calls.at(-1).body), { sessionId: 'session-1', generation: 2 });
  assert.equal(recorder.calls.at(-1).token, 'tok-1');
});

test('T63-C04 attach rejects malformed, oversized and over-buffer frames with fixed errors', async () => {
  const { createTerminalClient } = await loadClient();
  async function attachWith(streamText, options = {}) {
    const recorder = recordingFetch((call) => {
      if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
      if (call.url === '/api/extensions/terminal/attach') {
        return ndjsonResponse([streamText], options.hooks ?? {});
      }
      throw Error('unexpected ' + call.url);
    });
    const client = createTerminalClient({ fetchImpl: recorder.fetchImpl, ...options.client });
    await client.bootstrap();
    const seen = [];
    await assert.rejects(
      () => client.attach({ sessionId: 's', generation: 1 }, e => seen.push(e), undefined, () => {}),
      (error) => error.code === 'ERR_TERMINAL_UNAVAILABLE' && error.message === '终端当前不可用'
    );
    return seen;
  }
  assert.deepEqual(await attachWith('{not-json}\n'), []);
  assert.deepEqual(await attachWith(JSON.stringify({ type: 'output', seq: 1, text: 1 }) + '\n'), []);
  assert.deepEqual(await attachWith(JSON.stringify({ type: 'output', seq: 1, text: 'x', extra: true }) + '\n'), []);
  assert.deepEqual(await attachWith(JSON.stringify({ type: 'closed', phase: 'closed', cleanup: { status: 'released', restartRequired: true } }) + '\n'), []);
  assert.deepEqual(await attachWith(JSON.stringify({ type: 'output', seq: 1, text: 'x'.repeat(300) }) + '\n', { client: { maxFrameBytes: 200 } }), []);
  assert.deepEqual(await attachWith(JSON.stringify({ type: 'buffer', text: 'a'.repeat(65537) }) + '\n'), []);
});

test('T63-C05 attach drops out-of-order output frames, reports fixed faults and keeps stream alive', async () => {
  const { createTerminalClient } = await loadClient();
  const lines = [
    { type: 'attached', session, gap: false },
    { type: 'output', seq: 1, text: 'one' },
    { type: 'output', seq: 1, text: 'dup' },
    { type: 'output', seq: 3, text: 'skip' },
    { type: 'output', seq: 2, text: 'two' },
    { type: 'closed', phase: 'closed', cleanup: unconfirmed }
  ].map(e => JSON.stringify(e)).join('\n') + '\n';
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
    if (call.url === '/api/extensions/terminal/attach') return ndjsonResponse([lines]);
    throw Error('unexpected');
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();
  const seen = [];
  const faults = [];
  await client.attach({ sessionId: 'session-1', generation: 2 }, e => seen.push(e), undefined, code => faults.push(code));
  assert.deepEqual(seen.filter(e => e.type === 'output').map(e => e.text), ['one', 'two']);
  assert.deepEqual(seen.at(-1), { type: 'closed', phase: 'closed', cleanup: unconfirmed });
  assert.deepEqual(faults, ['ERR_TERMINAL_UNAVAILABLE', 'ERR_TERMINAL_UNAVAILABLE']);
});

test('T10-C01 attach accepts a per-stream baseline seq above 1 then enforces contiguous output', async () => {
  const { createTerminalClient } = await loadClient();
  const lines = [
    { type: 'attached', session, gap: false },
    { type: 'buffer', text: '刷新前的输出' },
    { type: 'output', seq: 41, text: '续传一' },
    { type: 'output', seq: 42, text: '续传二' },
    { type: 'output', seq: 42, text: '重复帧' },
    { type: 'output', seq: 44, text: '跳号帧' },
    { type: 'output', seq: 43, text: '续传三' },
    { type: 'closed', phase: 'closed', cleanup: released }
  ].map(e => JSON.stringify(e)).join('\n') + '\n';
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
    if (call.url === '/api/extensions/terminal/attach') return ndjsonResponse([lines]);
    throw Error('unexpected');
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();
  const seen = [];
  const faults = [];
  await client.attach({ sessionId: 'session-1', generation: 2 }, e => seen.push(e), undefined, code => faults.push(code));
  assert.deepEqual(seen.filter(e => e.type === 'output').map(e => e.text), ['续传一', '续传二', '续传三']);
  assert.deepEqual(seen.filter(e => e.type === 'buffer').map(e => e.text), ['刷新前的输出']);
  assert.deepEqual(faults, ['ERR_TERMINAL_UNAVAILABLE', 'ERR_TERMINAL_UNAVAILABLE']);
  assert.deepEqual(seen.at(-1), { type: 'closed', phase: 'closed', cleanup: released });
});

test('T72-C01 settings client uses fixed endpoints, exact four-field bodies and strict decoding', async () => {
  const { createTerminalClient, TerminalClientFailure } = await loadClient();
  const defaults = { defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false };
  let nextBody = { defaultProfileId: 'windows-powershell-5.1', followActiveProject: false, fontSize: 16, cursorBlink: true };
  let failure = null;
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-settings-1' });
    if (call.url === '/api/extensions/terminal/settings') return jsonResponse({ status: 'ok', settings: defaults });
    if (call.url === '/api/extensions/terminal/settings-save') {
      if (failure) return failure;
      return jsonResponse({ status: 'ok', settings: JSON.parse(call.body) });
    }
    throw Error('unexpected URL ' + call.url);
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();

  assert.deepEqual(await client.settings(), defaults);
  const readCall = recorder.calls.at(-1);
  assert.equal(readCall.url, '/api/extensions/terminal/settings');
  assert.equal(readCall.method, 'POST');
  assert.equal(readCall.token, 'tok-settings-1');
  assert.equal(readCall.contentType, 'application/json');
  assert.equal(readCall.body, '{}');
  assert.equal(readCall.init.credentials, 'omit');
  assert.equal(readCall.init.cache, 'no-store');
  assert.equal(readCall.init.redirect, 'error');

  assert.deepEqual(await client.saveSettings(nextBody), nextBody);
  const saveCall = recorder.calls.at(-1);
  assert.equal(saveCall.url, '/api/extensions/terminal/settings-save');
  assert.equal(saveCall.method, 'POST');
  assert.equal(saveCall.token, 'tok-settings-1');
  assert.deepEqual(JSON.parse(saveCall.body), nextBody);
  assert.deepEqual(Object.keys(JSON.parse(saveCall.body)), ['defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink']);

  failure = jsonResponse({ status: 'error', errorCode: 'ERR_TERMINAL_SETTINGS_SAVE_FAILED' }, 503);
  await assert.rejects(() => client.saveSettings(nextBody), (error) => {
    assert.ok(error instanceof TerminalClientFailure);
    assert.equal(error.code, 'ERR_TERMINAL_SETTINGS_SAVE_FAILED');
    assert.equal(error.message, '终端设置无法保存，请稍后重试');
    assert.equal(error.message.includes('tok-settings-1'), false);
    return true;
  });

  for (const badResponse of [
    { status: 'ok', settings: { ...defaults, extra: true } },
    { status: 'ok', settings: { ...defaults, fontSize: 21 } },
    { status: 'ok', settings: { ...defaults, defaultProfileId: 'powershell-7' } },
    { status: 'ok', settings: { defaultProfileId: null, followActiveProject: true, fontSize: 13 } },
    { status: 'ok', settings: defaults, extra: true },
    { status: 'ok' }
  ]) {
    failure = null;
    const badClient = createTerminalClient({
      fetchImpl: async (input) => {
        if (input === '/api/session-token') return jsonResponse({ token: 'tok-1' });
        return jsonResponse(badResponse);
      }
    });
    await badClient.bootstrap();
    await assert.rejects(() => badClient.settings(),
      (error) => error instanceof TerminalClientFailure && error.code === 'ERR_TERMINAL_UNAVAILABLE');
  }
  assert.equal(JSON.stringify(client).includes('tok-settings-1'), false);
  for (const call of recorder.calls) {
    assert.equal(call.url === '/api/session-token' || call.url.startsWith('/api/extensions/terminal/'), true, call.url);
  }
});

test('T63-C06 attach respects external abort without fault and attach HTTP errors map to codes', async () => {
  const { createTerminalClient } = await loadClient();
  let controllerRef;
  const hooks = {};
  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'attached', session, gap: false }) + '\n'));
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'output', seq: 1, text: 'hello' }) + '\n'));
    },
    cancel() { hooks.cancelled = true; }
  });
  const recorder = recordingFetch((call) => {
    if (call.url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
    if (call.url === '/api/extensions/terminal/attach') {
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
    }
    throw Error('unexpected');
  });
  const client = createTerminalClient({ fetchImpl: recorder.fetchImpl });
  await client.bootstrap();
  const seen = [];
  const faults = [];
  const abort = new AbortController();
  const promise = client.attach({ sessionId: 'session-1', generation: 2 }, e => seen.push(e), abort.signal, code => faults.push(code));
  for (let i = 0; i < 200 && seen.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(seen.length, 2);
  abort.abort();
  await promise;
  assert.equal(hooks.cancelled, true);
  assert.deepEqual(faults, []);
  assert.equal(seen.length, 2);
  assert.ok(controllerRef);

  for (const [status, code, message] of [
    [404, 'ERR_TERMINAL_NOT_FOUND', '会话不存在或不可用'],
    [409, 'ERR_TERMINAL_NOT_RUNNING', '会话当前无法操作'],
    [403, 'ERR_TERMINAL_FORBIDDEN', '请求被拒绝']
  ]) {
    const errorClient = createTerminalClient({
      fetchImpl: async (url) => {
        if (url === '/api/session-token') return jsonResponse({ token: 'tok-1' });
        return jsonResponse({ status: 'error', errorCode: code }, status);
      }
    });
    await errorClient.bootstrap();
    await assert.rejects(
      () => errorClient.attach({ sessionId: 's', generation: 1 }, () => {}),
      (error) => error.code === code && error.message === message
    );
  }
});
