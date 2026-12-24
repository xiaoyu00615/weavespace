// T5 gate 4 operator acceptance child: one real terminal approval request through the
// production gate + local approval dialog + native PTY chain. Prints one JSON result line.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {plain} from '../../spikes/terminal/pty-prompt-fixture.mjs';
import {createWindowsPtyAdapter} from '../../../plugins/terminal/host/windows-pty.ts';
import {createSessionSupervisor} from '../../../plugins/terminal/host/session-supervisor.ts';
import {createTerminalApprovalGate} from '../../../plugins/terminal/host/terminal-approval-gate.ts';
import {createTerminalLocalApproval} from '../../../plugins/terminal/host/terminal-local-approval.ts';

const require = createRequire(new URL('../../spikes/terminal/package.json', import.meta.url));
const arg = (name, fallback) => {
  const hit = process.argv.find(value => value.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const label = arg('label', 'approval');
const projectId = arg('project', 'project-gate4');
const rootIdentity = 'a'.repeat(64);
const contextId = 'ctx-gate4';
const clientKey = 'gate4-client';
const deadline = ms => fn => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); };

function emit(result) {
  process.stdout.write('GATE4_CHILD_RESULT ' + JSON.stringify(result) + '\n');
}

async function main() {
  const startedAt = Date.now();
  const cwd = await mkdtemp(join(tmpdir(), 'ws-gate4-' + label + '-'));
  const ptyModuleEntry = require.resolve('node-pty');
  const adapter = createWindowsPtyAdapter({ptyModuleEntry, cwd, profileId: 'cmd', startupMs: 25000, cleanupMs: 8000});
  const supervisor = createSessionSupervisor({
    limits: {maxActive: 2, maxRecords: 4},
    acquire: adapter.acquire,
    scheduleStartupDeadline: deadline(30000),
    scheduleDeadline: deadline(15000)
  });
  const local = createTerminalLocalApproval({
    resolveDetails: (client, project) => client === clientKey && project === projectId
      ? {rootIdentity, contextId, canonicalRoot: cwd} : null
  });
  const gate = createTerminalApprovalGate({
    supervisor,
    now: () => Date.now(),
    approvalTtlMs: 120000,
    resolveContext: () => ({rootIdentity, contextId, executionAllowed: true}),
    requestApproval: local.requestApproval,
    operations: {
      write: adapter.write, resize: adapter.resize, interrupt: adapter.interrupt, drainOutput: adapter.drainOutput
    },
    scheduleApprovalDeadline: (ms, fn) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); }
  });
  const token = Math.random().toString(16).slice(2, 10).toUpperCase();
  const result = {case: label, projectId, started: false, markerObserved: false, closeStatus: null,
    phaseFinal: null, dialogMs: null, durationMs: 0};
  try {
    const reservation = gate.begin(clientKey, {projectId, profileId: 'cmd', operationId: 'op-gate4-' + token});
    if (reservation.status !== 'reserved') {
      result.error = 'reservation rejected: ' + String(reservation.status);
      emit(result);
      process.exitCode = 1;
      return;
    }
    const sessionId = reservation.session.sessionId;
    const waitEnd = Date.now() + 100000;
    while (Date.now() < waitEnd) {
      const snapshot = gate.read(clientKey, sessionId);
      result.phaseFinal = snapshot?.phase ?? null;
      if (snapshot?.phase === 'running') {
        result.started = true;
        result.dialogMs = Date.now() - startedAt;
        const marker = 'WS-GATE4-' + token;
        const address = {sessionId, generation: snapshot.generation};
        const written = gate.operate(clientKey, {...address, kind: 'write', text: 'echo ' + marker + '\r'});
        assert.equal(written?.status, 'accepted');
        let text = '';
        const outputEnd = Date.now() + 20000;
        while (Date.now() < outputEnd) {
          const drained = gate.operate(clientKey, {...address, kind: 'drain'});
          if (drained?.status === 'output' && typeof drained.text === 'string') {
            text = (text + drained.text).slice(-65536);
          }
          if (plain(text).includes(marker)) { result.markerObserved = true; break; }
          await delay(25);
        }
        const closing = await gate.close(clientKey, sessionId);
        result.closeStatus = closing?.status ?? null;
        result.phaseFinal = gate.read(clientKey, sessionId)?.phase ?? null;
        break;
      }
      if (snapshot?.phase === 'closed' || snapshot?.phase === 'failed') {
        result.dialogMs = Date.now() - startedAt;
        break;
      }
      await delay(50);
    }
    if (result.dialogMs === null) result.dialogMs = Date.now() - startedAt;
  } catch (error) {
    result.error = String(error?.message ?? error);
    process.exitCode = 1;
  } finally {
    try { await gate.shutdown(); } catch { /* recorded above */ }
    try { await supervisor.shutdown(); } catch { /* best effort */ }
    try { await local.shutdown(); } catch { /* best effort */ }
    await rm(cwd, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  }
  result.durationMs = Date.now() - startedAt;
  emit(result);
}

main().catch(error => {
  emit({case: label, projectId, error: String(error?.message ?? error), stack: String(error?.stack ?? '')});
  process.exitCode = 1;
});
