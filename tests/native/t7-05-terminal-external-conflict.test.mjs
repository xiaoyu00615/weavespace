// T7-4 integration: real Windows Host + real Windows PowerShell 5.1
// terminal session + production Shell createLiveClient document flow.
// Verifies that terminal-driven file changes cause the existing Shell
// save CONFLICT path (disk stays terminal content), explicit reload reads
// the terminal version, and terminal-created/deleted files never enter trash.
// The test wrapper only adds browser-equivalent Origin / Sec-Fetch-Site
// headers to Host requests; it does not modify production client or Host checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createShellServer } from '../../apps/server/src/server.ts';
import { createTerminalHostStartup } from '../../apps/server/src/terminal-startup.ts';
import { inspectProjectRoot } from '../../packages/project-registry/index.ts';
import { rootTokenOf } from '../../packages/storage/path-safety.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { createLiveClient } from '../../apps/shell/src/client/client-api.ts';

const nodeFetch = globalThis.fetch;
const terminalOrigin = 'http://127.0.0.1:5196';
const shellOrigin = 'http://127.0.0.1:5998';
const projectId = 'project-a';

async function until(fn, ms = 15000, label = 'condition') {
  const end = Date.now() + ms;
  let lastError = null;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch (error) { lastError = error; }
    await delay(25);
  }
  assert.fail('expected ' + label + ' not observed' + (lastError ? ': ' + lastError.message : ''));
}

function streamReader(response) {
  const events = [];
  const decoder = new TextDecoder();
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
  })();
  return { events, read };
}

test('T74-CONFLICT-01 real terminal file change triggers Shell save conflict, explicit reload reads disk, trash excludes terminal files', { timeout: 150000, skip: process.platform !== 'win32' || process.arch !== 'x64' }, async () => {
  assert.equal(process.arch, 'x64');
  const base = await mkdtemp(join(realpathSync.native(tmpdir()), 'ws-t74-process-'));
  const root = join(base, 'project');
  const storeDir = join(base, 'store');
  const settingsDir = join(base, 'settings');
  await mkdir(root);
  await mkdir(storeDir);
  await mkdir(settingsDir);
  await writeFile(join(root, 'conflict.txt'), 'BASE-CONTENT\n', 'utf8');
  await writeFile(join(root, 'removed-by-terminal.txt'), 'REMOVE-ME\n', 'utf8');

  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const draftText = `SHELL-DRAFT-${suffix}`;
  const terminalMarker = `TERMINAL-WRITE-${suffix}`;
  let approvalCalls = 0;
  const runConfirmation = () => {
    approvalCalls++;
    return Promise.resolve(true);
  };

  const inspected = inspectProjectRoot(root);
  assert.equal(inspected.status, 'READY');
  const entry = {
    projectId,
    name: '真实终端项目',
    rootDir: root,
    canonicalRoot: inspected.canonicalRoot,
    rootToken: inspected.rootToken ?? rootTokenOf(root),
    grantedAt: new Date().toISOString(),
    grantSource: 'os-dialog'
  };
  await writeFile(
    join(storeDir, 'workspace.json'),
    serializeConfig({
      version: 4,
      commitSeq: 0,
      issuedIds: [projectId],
      revoked: [],
      projects: [entry],
      hidden: [],
      trash: []
    }),
    'utf8'
  );

  const startup = createTerminalHostStartup({
    terminalOrigin,
    storeDir: settingsDir,
    runConfirmation,
    pumpIntervalMs: 10
  });
  assert.equal(startup.availability, 'ready', 'native launcher and root node-pty must be built/installed');

  let host = null;
  let originalFetch = null;
  let stream = null;
  let token = '';
  let terminalSessionId = '';
  let terminalGeneration = 0;
  try {
    host = await createShellServer({
      port: 0,
      managedStore: { dir: storeDir, picker: createFakePicker([]) },
      localExtensionFactories: [startup.factory],
      terminalGuard: startup.guard,
      allowedOrigins: [terminalOrigin, shellOrigin]
    });

    async function terminalCall(path, body) {
      const r = await nodeFetch(host.url + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ws-token': token,
          origin: terminalOrigin,
          'sec-fetch-site': 'same-origin'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000)
      });
      const text = await r.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
      return { status: r.status, body: parsed };
    }

    const tokenRes = await nodeFetch(host.url + '/api/session-token', { signal: AbortSignal.timeout(3000) });
    assert.equal(tokenRes.status, 200);
    token = (await tokenRes.json()).token;
    assert.equal(typeof token, 'string');

    // Real Windows PowerShell 5.1 terminal session.
    const created = await terminalCall('/api/extensions/terminal/create', {
      projectId,
      profileId: 'windows-powershell-5.1',
      operationId: 'op-t74-' + randomUUID().slice(0, 8)
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    terminalSessionId = created.body.session.sessionId;
    terminalGeneration = created.body.session.generation;
    assert.ok(terminalSessionId && terminalGeneration > 0);

    await until(async () => {
      const list = await terminalCall('/api/extensions/terminal/sessions', {});
      return list.body.sessions?.find(item => item.sessionId === terminalSessionId)?.phase === 'running';
    }, 30000, 'real PowerShell session running');

    const attachRes = await nodeFetch(host.url + '/api/extensions/terminal/attach', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ws-token': token,
        origin: terminalOrigin,
        'sec-fetch-site': 'same-origin'
      },
      body: JSON.stringify({ sessionId: terminalSessionId, generation: terminalGeneration }),
      signal: AbortSignal.timeout(90000)
    });
    assert.equal(attachRes.status, 200);
    stream = streamReader(attachRes);
    await until(() => stream.events.length >= 1 && stream.events[0].type === 'attached', 10000, 'attached frame');
    const outputSoFar = () => stream.events
      .filter(event => event.type === 'output' || event.type === 'buffer')
      .map(event => event.text).join('');
    await until(() => outputSoFar().includes('PS ') && outputSoFar().includes('>'), 45000, 'PowerShell prompt');

    // Shell production live client with browser-equivalent Origin headers injected at the transport edge.
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
      if (url.startsWith(host.url)) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (!headers.has('origin')) headers.set('origin', shellOrigin);
        if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
        return originalFetch(input, { ...init, headers });
      }
      return originalFetch(input, init);
    };
    const client = createLiveClient(host.url);

    const opened = await client.openDocument('conflict.txt', projectId);
    assert.equal(opened.status, 'APPLIED', JSON.stringify(opened));
    const snapshot = opened.document;
    assert.ok(snapshot && typeof snapshot.sessionId === 'string' && typeof snapshot.viewId === 'string');
    assert.ok(typeof snapshot.baseVersion === 'string' && snapshot.baseVersion.startsWith('sha256:'));
    assert.equal(snapshot.projectId, projectId);
    assert.equal(snapshot.content, 'BASE-CONTENT\n');
    assert.equal(snapshot.dirty, false);
    const { sessionId, viewId, baseVersion } = snapshot;

    const edited = await client.applyEdit(sessionId, draftText, baseVersion, viewId);
    assert.equal(edited.status, 'APPLIED', JSON.stringify(edited));
    assert.equal(edited.document?.content, draftText);
    assert.equal(edited.document?.dirty, true);

    // Real terminal writes/creates/deletes inside the project directory.
    const command = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Set-Content -LiteralPath 'conflict.txt' -Value '${terminalMarker}' -Encoding ASCII; Set-Content -LiteralPath 'created-by-terminal.txt' -Value '${terminalMarker}' -Encoding ASCII; Remove-Item -LiteralPath 'removed-by-terminal.txt' -Force; Write-Output 'OPS-${suffix}'`;
    const written = await terminalCall('/api/extensions/terminal/write', {
      sessionId: terminalSessionId,
      generation: terminalGeneration,
      text: command + '\r'
    });
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.deepEqual(written.body, { status: 'ok', accepted: true });

    await until(async () => {
      const content = await readFile(join(root, 'conflict.txt'), 'utf8');
      return content.includes(terminalMarker) &&
        existsSync(join(root, 'created-by-terminal.txt')) &&
        !existsSync(join(root, 'removed-by-terminal.txt'));
    }, 30000, 'terminal filesystem changes');

    const guardRunning = await terminalCall('/api/terminal/guard', {});
    assert.equal(guardRunning.status, 200);
    assert.equal(guardRunning.body.activity.running, 1, 'terminal session must still be running during conflict check');
    assert.equal(approvalCalls, 1, 'only terminal creation may request approval');

    // Save must conflict and preserve disk contents + dirty draft.
    const saved = await client.saveDocument(sessionId, baseVersion, viewId);
    assert.equal(saved.status, 'CONFLICT', JSON.stringify(saved));
    assert.equal(saved.errorCode, 'ERR_DOCUMENT_VERSION_CONFLICT');
    const diskAfterSave = await readFile(join(root, 'conflict.txt'), 'utf8');
    assert.ok(diskAfterSave.includes(terminalMarker), 'disk must keep terminal-written content');
    assert.equal(diskAfterSave.includes(draftText), false, 'shell draft must not overwrite terminal changes');
    const afterConflict = await client.readDocument(sessionId, viewId);
    assert.equal(afterConflict.status, 'APPLIED', JSON.stringify(afterConflict));
    assert.equal(afterConflict.document?.content, draftText, 'draft must remain intact');
    assert.equal(afterConflict.document?.dirty, true, 'session must remain dirty after conflict');

    // Explicit read/reload paths see the terminal version.
    const disk = await client.readDisk(sessionId, viewId);
    assert.equal(disk.status, 'APPLIED', JSON.stringify(disk));
    assert.ok(disk.status === 'APPLIED' && disk.content.includes(terminalMarker));
    assert.equal(disk.status === 'APPLIED' && disk.content.includes(draftText), false);
    assert.match(disk.status === 'APPLIED' ? disk.contentVersion : '', /^sha256:/);

    const reloaded = await client.reloadDocument(sessionId, viewId);
    assert.equal(reloaded.status, 'APPLIED', JSON.stringify(reloaded));
    assert.ok(reloaded.document && reloaded.document.content.includes(terminalMarker),
      'reload must read terminal-written disk content');
    assert.equal(reloaded.document?.dirty, false);
    assert.equal(reloaded.previousDraft, draftText, 'reload must return the discarded draft');
    const afterReload = await client.readDocument(sessionId, viewId);
    assert.equal(afterReload.status, 'APPLIED');
    assert.equal(afterReload.document?.dirty, false);
    assert.ok(afterReload.document?.content.includes(terminalMarker));

    const closedDoc = await client.closeDocument(sessionId, viewId);
    assert.equal(closedDoc.status, 'APPLIED', JSON.stringify(closedDoc));

    // Terminal-created/deleted files never enter the trash area.
    const trash = await client.listTrash(projectId);
    assert.equal(trash.status, 'APPLIED', JSON.stringify(trash));
    if (trash.status === 'APPLIED') {
      assert.equal(trash.count, 0, 'no trash entries expected: ' + JSON.stringify(trash.entries));
      assert.deepEqual(trash.entries, []);
      const names = trash.entries.map(item => String(item.originalPath ?? item.path ?? item.name ?? ''));
      assert.equal(names.some(name => name.includes('created-by-terminal') || name.includes('removed-by-terminal')), false);
    }
    assert.ok(existsSync(join(root, 'created-by-terminal.txt')), 'terminal-created file stays on disk');
    assert.equal(existsSync(join(root, 'removed-by-terminal.txt')), false, 'terminal-deleted file stays deleted');

    const sessionListBeforeClose = await terminalCall('/api/extensions/terminal/sessions', {});
    assert.equal(sessionListBeforeClose.status, 200);
    assert.equal(sessionListBeforeClose.body.sessions.length, 1, 'Shell document operations must not create extra terminal sessions');
    assert.equal(sessionListBeforeClose.body.sessions[0].sessionId, terminalSessionId);

    // Close terminal session and verify guarded release.
    const closed = await terminalCall('/api/extensions/terminal/close', { sessionId: terminalSessionId });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.deepEqual(closed.body, { status: 'ok', cleanup: { status: 'released', restartRequired: false } });
    await stream.read;
    assert.equal(stream.events.at(-1)?.type, 'closed');
    assert.equal(stream.events.at(-1)?.cleanup?.status, 'released');
    await until(async () => {
      const guard = await terminalCall('/api/terminal/guard', {});
      return guard.status === 200 && guard.body.state === 'known' &&
        guard.body.activity.pendingApprovals === 0 && guard.body.activity.starting === 0 &&
        guard.body.activity.running === 0 && guard.body.activity.closing === 0;
    }, 15000, 'terminal guard idle');
    const guardIdle = await terminalCall('/api/terminal/guard', {});
    assert.deepEqual(guardIdle.body.activity, {
      state: 'known', pendingApprovals: 0, starting: 0, running: 0, closing: 0
    });
    assert.equal(approvalCalls, 1);
  } finally {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (host) await host.close().catch(() => {});
    try { stream?.read?.catch?.(() => {}); } catch { /* ignore */ }
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
