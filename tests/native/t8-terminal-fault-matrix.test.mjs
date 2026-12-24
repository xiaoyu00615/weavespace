import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { createShellServer } from '../../apps/server/src/server.ts';
import { createProjectRuntime } from '../../apps/server/src/project-runtime.ts';
import { inspectProjectRoot } from '../../packages/project-registry/index.ts';
import { createTerminalHostStartup } from '../../apps/server/src/terminal-startup.ts';
import {
  prepareWorkspaceFixture, startRealTerminalHost
} from '../spikes/terminal/ui/t8-integration-helpers.mjs';

const terminalOrigin = 'http://127.0.0.1:5196';
const SETTINGS_FILE = 'terminal-preferences-v1.json';
const DEFAULTS = { defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false };

async function until(fn, ms = 15000, label = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await delay(50);
  }
  assert.fail('expected ' + label + ' not observed');
}
async function tokenOf(host) {
  const r = await fetch(host.url + '/api/session-token', { signal: AbortSignal.timeout(5000) });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}
async function call(host, path, body, token) {
  const r = await fetch(host.url + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-ws-token': token,
      origin: terminalOrigin, 'sec-fetch-site': 'same-origin'
    },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
  });
  const text = await r.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: r.status, body: parsed };
}
function streamReader(response) {
  const events = [];
  const decoder = new TextDecoder();
  const state = { readError: null };
  const read = (async () => {
    let buf = '';
    for await (const chunk of response.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) events.push(JSON.parse(line));
      }
    }
    if (buf.trim()) events.push(JSON.parse(buf));
  })().catch(error => { state.readError = String(error?.message ?? error); });
  return { events, read, state };
}
async function attach(host, token, session) {
  const res = await fetch(host.url + '/api/extensions/terminal/attach', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-ws-token': token,
      origin: terminalOrigin, 'sec-fetch-site': 'same-origin'
    },
    body: JSON.stringify({ sessionId: session.sessionId, generation: session.generation }),
    signal: AbortSignal.timeout(60000)
  });
  assert.equal(res.status, 200);
  return streamReader(res);
}
async function sessionsOf(host, token) {
  const r = await call(host, '/api/extensions/terminal/sessions', {}, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.sessions;
}
async function guardOf(host, token) {
  const r = await call(host, '/api/terminal/guard', {}, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.activity;
}
async function startMemoryHost({ base, projects, runConfirmation, settingsDir }) {
  const records = [];
  for (const project of projects) {
    const root = join(base, project.id);
    await mkdir(root, { recursive: true });
    const inspected = inspectProjectRoot(root);
    assert.equal(inspected.status, 'READY');
    records.push({
      projectId: project.id,
      name: project.name ?? project.id,
      rootDir: root,
      canonicalRoot: inspected.canonicalRoot,
      rootToken: inspected.rootToken,
      grantedAt: new Date().toISOString(),
      grantSource: 'os-dialog'
    });
  }
  const store = {
    durability: 'memory',
    load: () => records.map(item => ({ ...item })),
    async commitAdd() { throw Error('unexpected commitAdd'); },
    async commitRename() { throw Error('unexpected commitRename'); },
    async commitRevoke() { return undefined; }
  };
  const captured = {};
  const startup = createTerminalHostStartup({
    terminalOrigin,
    ...(settingsDir ? { storeDir: settingsDir } : {}),
    runConfirmation: runConfirmation ?? (() => true),
    pumpIntervalMs: 10
  });
  assert.equal(startup.availability, 'ready', 'native launcher and root node-pty must be built/installed');
  const host = await createShellServer({
    port: 0,
    managed: {
      create: deps => {
        captured.actorId = deps.actorId;
        captured.permission = deps.permission;
        return createProjectRuntime({
          ...deps, store, grantSource: 'os-dialog', allowEphemeralRevocation: true
        });
      }
    },
    localExtensionFactories: [startup.factory],
    terminalGuard: startup.guard,
    allowedOrigins: [terminalOrigin]
  });
  return { host, startup, captured, records };
}
async function createSession(host, token, projectId, profileId, waitPhase = 'running') {
  const opId = 't8-' + randomUUID();
  const created = await call(host, '/api/extensions/terminal/create', {
    projectId, profileId, operationId: opId
  }, token);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const session = created.body.session;
  await until(async () => {
    const found = (await sessionsOf(host, token)).find(x => x.sessionId === session.sessionId);
    return found && found.phase === waitPhase;
  }, 40000, profileId + ' session ' + waitPhase);
  return session;
}
async function closeSession(host, token, session, expectReleased = true) {
  const closed = await call(host, '/api/extensions/terminal/close', { sessionId: session.sessionId }, token);
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  if (expectReleased) {
    assert.deepEqual(closed.body.cleanup, { status: 'released', restartRequired: false });
  }
}

test('T8-F01-capacity real Host enforces 8 active sessions and allows a slot after close', {
  timeout: 240000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f01-'));
  const { host } = await startMemoryHost({ base, projects: [{ id: 'project-a', name: '项目 A' }] });
  try {
    const token = await tokenOf(host);
    const created = [];
    for (let i = 0; i < 8; i++) {
      const profileId = i % 2 === 0 ? 'cmd' : 'windows-powershell-5.1';
      created.push(await createSession(host, token, 'project-a', profileId));
    }
    assert.equal((await guardOf(host, token)).running, 8);
    const ninth = await call(host, '/api/extensions/terminal/create', {
      projectId: 'project-a', profileId: 'cmd', operationId: 't8-fer01-' + randomUUID()
    }, token);
    assert.equal(ninth.status, 409, JSON.stringify(ninth.body));
    assert.deepEqual(ninth.body, { status: 'error', errorCode: 'ERR_TERMINAL_CAPACITY' });

    await closeSession(host, token, created[0]);
    await until(async () => (await guardOf(host, token)).running === 7, 10000, 'running 7 after close');
    const replacement = await createSession(host, token, 'project-a', 'cmd');
    assert.ok(replacement.sessionId);
    assert.equal((await guardOf(host, token)).running, 8);

    for (const session of [...created.slice(1), replacement]) {
      await closeSession(host, token, session);
    }
    await until(async () => {
      const g = await guardOf(host, token);
      return g.pendingApprovals === 0 && g.starting === 0 && g.running === 0 && g.closing === 0;
    }, 15000, 'guard idle after closing all sessions');
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F02-large-output-backpressure real PS5.1 output stays bounded and oversized input is rejected', {
  timeout: 150000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f02-'));
  const { host } = await startMemoryHost({ base, projects: [{ id: 'project-a', name: '项目 A' }] });
  try {
    const token = await tokenOf(host);
    const session = await createSession(host, token, 'project-a', 'windows-powershell-5.1');
    const reader = await attach(host, token, session);
    await until(() => reader.events.length >= 2, 8000, 'attach frames');
    assert.equal(reader.events[0].type, 'attached');
    assert.equal(reader.events[1].type, 'buffer');
    assert.ok(Buffer.byteLength(reader.events[1].text ?? '', 'utf8') <= 65536, 'initial buffer must stay within 64 KiB');

    const command = "1..4000 | ForEach-Object { Write-Output ('T8B-' + $_ + '-' + ('x' * 40)) }; Write-Output ('T8-B-LARGE-' + 'DONE')\r";
    const write = await call(host, '/api/extensions/terminal/write', {
      sessionId: session.sessionId, generation: session.generation, text: command
    }, token);
    assert.deepEqual(write.body, { status: 'ok', accepted: true });
    await until(() => reader.events.some(e => e.type === 'output' && e.text.includes('T8-B-LARGE-DONE')),
      60000, 'large output completion marker');
    const outputEvents = reader.events.filter(e => e.type === 'output');
    const totalOutputBytes = outputEvents.reduce((sum, e) => sum + Buffer.byteLength(e.text, 'utf8'), 0);
    assert.ok(totalOutputBytes > 120000, 'large output must exceed the 64 KiB buffer window: ' + totalOutputBytes);
    for (const event of reader.events) {
      assert.ok(Buffer.byteLength(JSON.stringify(event), 'utf8') <= 512 * 1024, 'NDJSON frame must stay <= 512 KiB');
    }
    const stillRunning = (await sessionsOf(host, token)).find(x => x.sessionId === session.sessionId);
    assert.equal(stillRunning?.phase, 'running', 'session must survive large output');

    // A fresh attach sees bounded buffer + gap disclosure (total output exceeded retained buffer).
    const second = await fetch(host.url + '/api/extensions/terminal/attach', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-ws-token': token,
        origin: terminalOrigin, 'sec-fetch-site': 'same-origin'
      },
      body: JSON.stringify({ sessionId: session.sessionId, generation: session.generation }),
      signal: AbortSignal.timeout(60000)
    });
    assert.equal(second.status, 200);
    const secondReader = streamReader(second);
    await until(() => secondReader.events.length >= 2, 8000, 'second attach frames');
    assert.equal(secondReader.events[0].type, 'attached');
    assert.equal(secondReader.events[0].gap, true, 'bounded buffer attach must disclose gap');
    assert.ok(Buffer.byteLength(secondReader.events[1].text ?? '', 'utf8') <= 65536, 'retained buffer <= 64 KiB');

    const tooBig = await call(host, '/api/extensions/terminal/write', {
      sessionId: session.sessionId, generation: session.generation, text: 'a'.repeat(4097)
    }, token);
    assert.equal(tooBig.status, 400, JSON.stringify(tooBig.body));
    assert.deepEqual(tooBig.body, { status: 'error', errorCode: 'ERR_TERMINAL_INVALID' });
    const badResize = await call(host, '/api/extensions/terminal/resize', {
      sessionId: session.sessionId, generation: session.generation, cols: 1, rows: 24
    }, token);
    assert.equal(badResize.status, 400, JSON.stringify(badResize.body));
    assert.deepEqual(badResize.body, { status: 'error', errorCode: 'ERR_TERMINAL_INVALID' });

    await closeSession(host, token, session);
    await reader.read;
    await secondReader.read;
    assert.equal(reader.events.at(-1).type, 'closed');
    assert.equal(reader.events.at(-1).cleanup.status, 'released');
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F03-host-close-active host close cancels approval, stops owned shells and releases the store lock', {
  timeout: 180000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f03-'));
  const settingsDir = join(base, 'settings');
  await mkdir(settingsDir, { recursive: true });
  const fixture = await prepareWorkspaceFixture(base, [{
    id: 'project-a', name: '项目 A', files: { 'README.md': '# A\n' }
  }]);
  const markerPath = join(base, 't8-f03-marker.txt').replace(/\\/g, '/');
  let approvalCalls = 0;
  let pendingSignal = null;
  let pendingAborted = false;
  const runConfirmation = (_script, _text, signal) => {
    approvalCalls++;
    if (approvalCalls <= 2) return Promise.resolve(true);
    return new Promise(resolve => {
      pendingSignal = signal;
      signal.addEventListener('abort', () => {
        pendingAborted = true;
        resolve(false);
      }, { once: true });
    });
  };
  let running = await startRealTerminalHost({
    port: 0, shellOrigin: 'http://127.0.0.1:5198', terminalOrigin,
    workspaceDir: fixture.workspaceDir, settingsDir, runConfirmation
  });
  try {
    let host = running.server;
    let token = await tokenOf(host);
    const ps = await createSession(host, token, 'project-a', 'windows-powershell-5.1');
    const markerCommand = `while($true){ Add-Content -LiteralPath '${markerPath}' -Value 'tick'; Start-Sleep -Milliseconds 200 }\r`;
    const started = await call(host, '/api/extensions/terminal/write', {
      sessionId: ps.sessionId, generation: ps.generation, text: markerCommand
    }, token);
    assert.deepEqual(started.body, { status: 'ok', accepted: true });
    await until(() => existsSync(markerPath), 15000, 'marker file creation');
    const cmd = await createSession(host, token, 'project-a', 'cmd');
    const pending = await createSession(host, token, 'project-a', 'cmd', 'pendingApproval');
    assert.ok(pending.sessionId);
    assert.equal(approvalCalls, 3);
    assert.ok(pendingSignal && pendingSignal.aborted === false);

    await host.close();
    await until(() => pendingAborted || (pendingSignal && pendingSignal.aborted), 10000, 'pending approval cancellation on close');
    await delay(800);
    const before = await readFile(markerPath, 'utf8');
    await delay(1200);
    const after = await readFile(markerPath, 'utf8');
    assert.equal(after, before, 'owned PowerShell child must stop writing after Host close');

    // Store lock released: a fresh Host can start on the same managed workspace store.
    const restarted = await startRealTerminalHost({
      port: 0, shellOrigin: 'http://127.0.0.1:5198', terminalOrigin,
      workspaceDir: fixture.workspaceDir, settingsDir, runConfirmation: () => true
    });
    try {
      const health = await fetch(restarted.server.url + '/api/health', { signal: AbortSignal.timeout(5000) });
      assert.equal(health.status, 200);
    } finally {
      await restarted.server.close().catch(() => {});
    }
    void cmd;
  } finally {
    await running.server.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F04-project-revoke runtime permission revoke closes only the revoked project session', {
  timeout: 150000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f04-'));
  const { host, captured } = await startMemoryHost({
    base,
    projects: [{ id: 'project-a', name: '项目 A' }, { id: 'project-b', name: '项目 B' }]
  });
  try {
    const token = await tokenOf(host);
    const markerPath = join(base, 't8-f04-marker.txt').replace(/\\/g, '/');
    const a = await createSession(host, token, 'project-a', 'windows-powershell-5.1');
    const markerCommand = `while($true){ Add-Content -LiteralPath '${markerPath}' -Value 'tick'; Start-Sleep -Milliseconds 200 }\r`;
    assert.deepEqual((await call(host, '/api/extensions/terminal/write', {
      sessionId: a.sessionId, generation: a.generation, text: markerCommand
    }, token)).body, { status: 'ok', accepted: true });
    await until(() => existsSync(markerPath), 15000, 'project-a marker file');
    const b = await createSession(host, token, 'project-b', 'cmd');
    const bReader = await attach(host, token, b);

    const actorId = captured.actorId;
    const permission = captured.permission;
    assert.equal(typeof actorId, 'string');
    for (const action of ['read', 'write']) {
      permission.revoke({ actorId, action, scope: '', providerId: 'local:project-a' });
    }
    await until(async () => {
      const snap = (await sessionsOf(host, token)).find(x => x.sessionId === a.sessionId);
      return !snap || snap.phase === 'closed' || snap.phase === 'failed';
    }, 15000, 'revoked project session close');
    await delay(600);
    const before = await readFile(markerPath, 'utf8');
    await delay(1000);
    assert.equal(await readFile(markerPath, 'utf8'), before, 'revoked session child must stop writing');

    const lateWrite = await call(host, '/api/extensions/terminal/write', {
      sessionId: a.sessionId, generation: a.generation, text: 'echo late\r'
    }, token);
    assert.ok([404, 409].includes(lateWrite.status), 'late write to revoked session status ' + lateWrite.status);
    assert.ok(['ERR_TERMINAL_NOT_FOUND', 'ERR_TERMINAL_NOT_RUNNING'].includes(lateWrite.body.errorCode));

    // Unrelated project session remains alive and interactive.
    assert.equal((await call(host, '/api/extensions/terminal/write', {
      sessionId: b.sessionId, generation: b.generation, text: 'echo T8-F04-PROJECT-B-ALIVE\r'
    }, token)).status, 200);
    await until(() => bReader.events.some(e => e.type === 'output' && e.text.includes('T8-F04-PROJECT-B-ALIVE')),
      15000, 'project-b output after project-a revoke');
    assert.equal((await sessionsOf(host, token)).find(x => x.sessionId === b.sessionId)?.phase, 'running');

    const denied = await call(host, '/api/extensions/terminal/create', {
      projectId: 'project-a', profileId: 'cmd', operationId: 't8-f04-revoked-' + randomUUID()
    }, token);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.deepEqual(denied.body, { status: 'error', errorCode: 'ERR_TERMINAL_PROJECT_UNAVAILABLE' });

    await closeSession(host, token, b);
    await bReader.read;
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F05-abrupt-shell-exit abrupt shell death fails only its session without auto-revive', {
  timeout: 150000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f05-'));
  const { host } = await startMemoryHost({ base, projects: [{ id: 'project-a', name: '项目 A' }] });
  try {
    const token = await tokenOf(host);
    const ps = await createSession(host, token, 'project-a', 'windows-powershell-5.1');
    const cmd = await createSession(host, token, 'project-a', 'cmd');
    const psReader = await attach(host, token, ps);
    const cmdReader = await attach(host, token, cmd);

    assert.deepEqual((await call(host, '/api/extensions/terminal/write', {
      sessionId: ps.sessionId, generation: ps.generation, text: 'Stop-Process -Id $PID -Force\r'
    }, token)).body, { status: 'ok', accepted: true });
    await until(async () => {
      const snap = (await sessionsOf(host, token)).find(x => x.sessionId === ps.sessionId);
      // 'closing' is an expected transient phase while the dead PTY is cleaned up; wait for the terminal state.
      return snap && (snap.phase === 'failed' || snap.phase === 'closed');
    }, 20000, 'PS session failed/closed after abrupt exit');
    const failed = (await sessionsOf(host, token)).find(x => x.sessionId === ps.sessionId);
    assert.ok(['failed', 'closed'].includes(failed.phase), 'unexpected failed session phase ' + failed.phase);
    await delay(1000);
    const still = (await sessionsOf(host, token)).find(x => x.sessionId === ps.sessionId);
    assert.notEqual(still?.phase, 'running', 'abruptly exited session must not auto-revive');
    const late = await call(host, '/api/extensions/terminal/write', {
      sessionId: ps.sessionId, generation: ps.generation, text: 'echo late\r'
    }, token);
    assert.ok([404, 409].includes(late.status));
    assert.ok(['ERR_TERMINAL_NOT_FOUND', 'ERR_TERMINAL_NOT_RUNNING'].includes(late.body.errorCode));

    // Control session continues interacting.
    assert.equal((await call(host, '/api/extensions/terminal/write', {
      sessionId: cmd.sessionId, generation: cmd.generation, text: 'echo T8-F05-CMD-ALIVE\r'
    }, token)).status, 200);
    await until(() => cmdReader.events.some(e => e.type === 'output' && e.text.includes('T8-F05-CMD-ALIVE')),
      15000, 'control CMD output');
    assert.equal((await sessionsOf(host, token)).find(x => x.sessionId === cmd.sessionId)?.phase, 'running');
    await until(async () => (await guardOf(host, token)).running === 1, 15000, 'guard running drops to 1');

    await closeSession(host, token, cmd);
    await cmdReader.read;
    await psReader.read.catch(() => {});
    await until(async () => {
      const g = await guardOf(host, token);
      return g.running === 0 && g.pendingApprovals === 0 && g.starting === 0 && g.closing === 0;
    }, 15000, 'guard idle after abrupt exit cleanup');
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F06-approval-cancel-deny rejected and cancelled approvals close cleanly with idle guard', {
  timeout: 150000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f06-'));
  let mode = 'deny';
  let approvalCalls = 0;
  let pendingResolve = null;
  let pendingAborted = false;
  const runConfirmation = (_script, _text, signal) => {
    approvalCalls++;
    if (mode === 'allow') return Promise.resolve(true);
    if (mode === 'deny') return Promise.resolve(false);
    return new Promise(resolve => {
      pendingResolve = resolve;
      signal.addEventListener('abort', () => {
        pendingAborted = true;
        resolve(false);
      }, { once: true });
    });
  };
  const { host } = await startMemoryHost({
    base, projects: [{ id: 'project-a', name: '项目 A' }], runConfirmation
  });
  try {
    const token = await tokenOf(host);
    const denied = await createSession(host, token, 'project-a', 'windows-powershell-5.1', 'closed');
    assert.ok(denied.sessionId);
    assert.equal(approvalCalls, 1);
    assert.deepEqual(await guardOf(host, token), {
      state: 'known', pendingApprovals: 0, starting: 0, running: 0, closing: 0
    });
    assert.equal(existsSync(join(base, 'project-a', 'T8-F06-never-created')), false);

    mode = 'hold';
    const pendingSession = await createSession(host, token, 'project-a', 'cmd', 'pendingApproval');
    assert.equal(approvalCalls, 2);
    assert.equal((await guardOf(host, token)).pendingApprovals, 1);
    const cancelled = await call(host, '/api/extensions/terminal/close', { sessionId: pendingSession.sessionId }, token);
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    await until(() => pendingAborted || (typeof pendingResolve === 'function' && pendingAborted), 8000, 'approval abort on cancel');
    await until(async () => {
      const snap = (await sessionsOf(host, token)).find(x => x.sessionId === pendingSession.sessionId);
      return !snap || snap.phase === 'closed' || snap.phase === 'failed';
    }, 10000, 'cancelled pending session closed');
    await until(async () => {
      const g = await guardOf(host, token);
      return g.pendingApprovals === 0 && g.starting === 0 && g.running === 0 && g.closing === 0;
    }, 10000, 'guard idle after cancel');

    mode = 'allow';
    const allowed = await createSession(host, token, 'project-a', 'cmd', 'running');
    assert.equal(approvalCalls, 3);
    await closeSession(host, token, allowed);
    await until(async () => {
      const g = await guardOf(host, token);
      return g.pendingApprovals === 0 && g.running === 0;
    }, 10000, 'guard idle after allowed session');
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('T8-F07-settings-resilience corrupt/oversize fallback, concurrent saves and save failure keep old file', {
  timeout: 90000, skip: process.platform !== 'win32'
}, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t8-f07-'));
  const settingsDir = join(base, 'settings');
  await mkdir(settingsDir, { recursive: true });
  const { host } = await startMemoryHost({
    base, projects: [{ id: 'project-a', name: '项目 A' }], settingsDir
  });
  try {
    const token = await tokenOf(host);
    const file = join(settingsDir, SETTINGS_FILE);
    await writeFile(file, '{not-json', 'utf8');
    const corrupted = await call(host, '/api/extensions/terminal/settings', {}, token);
    assert.equal(corrupted.status, 200);
    assert.deepEqual(corrupted.body, { status: 'ok', settings: DEFAULTS });

    await writeFile(file, JSON.stringify({ version: 1, padding: 'x'.repeat(600) }), 'utf8');
    const oversize = await call(host, '/api/extensions/terminal/settings', {}, token);
    assert.equal(oversize.status, 200);
    assert.deepEqual(oversize.body, { status: 'ok', settings: DEFAULTS });

    const payloads = [14, 15, 16, 17, 18].map((fontSize, index) => ({
      defaultProfileId: index % 2 === 0 ? 'cmd' : null,
      followActiveProject: index % 2 === 0,
      fontSize,
      cursorBlink: index % 2 === 1
    }));
    const responses = await Promise.all(payloads.map(settings =>
      call(host, '/api/extensions/terminal/settings-save', settings, token)));
    for (let i = 0; i < responses.length; i++) {
      assert.equal(responses[i].status, 200, JSON.stringify(responses[i].body));
      assert.deepEqual(responses[i].body, { status: 'ok', settings: payloads[i] });
    }
    const raw = await readFile(file, 'utf8');
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 512);
    const parsed = JSON.parse(raw);
    assert.deepEqual(Object.keys(parsed), ['version', 'defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink']);
    assert.equal(parsed.version, 1);
    const { version: _version, ...parsedSettings } = parsed;
    assert.ok(payloads.some(p => JSON.stringify(p) === JSON.stringify(parsedSettings)),
      'final file must equal one complete valid save payload');
    assert.equal(existsSync(file + '.tmp'), false, 'temporary file must not remain after saves');

    // Block the fixed temp path with a directory so the next save must fail closed.
    const tmpBlocker = file + '.tmp';
    await mkdir(tmpBlocker);
    const beforeFailedSave = raw;
    const blocked = await call(host, '/api/extensions/terminal/settings-save', {
      defaultProfileId: 'windows-powershell-5.1', followActiveProject: false, fontSize: 20, cursorBlink: true
    }, token);
    assert.equal(blocked.status, 503, JSON.stringify(blocked.body));
    assert.deepEqual(blocked.body, { status: 'error', errorCode: 'ERR_TERMINAL_SETTINGS_SAVE_FAILED' });
    assert.equal(await readFile(file, 'utf8'), beforeFailedSave, 'failed save must preserve old file');
    const serialized = JSON.stringify(blocked.body);
    assert.equal(serialized.includes(base), false, 'error body must not leak paths');
    assert.equal(serialized.includes(token), false, 'error body must not leak token');

    await rm(tmpBlocker, { recursive: true, force: true });
    const recovered = await call(host, '/api/extensions/terminal/settings-save', payloads[0], token);
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, ...payloads[0] });
  } finally {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
