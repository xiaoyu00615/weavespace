// T5 gate 3 hard-kill holder: starts one real production PTY session (same composition
// as the Host) and then waits to be terminated abruptly by the sandbox wrapper.
// It deliberately performs no cleanup of its own: the only thing that can remove the
// owner/worker/shell tree is the OS Job cascade when this supervisor dies.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, rename, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {plain} from './pty-prompt-fixture.mjs';
import {createWindowsPtyAdapter} from '../../../plugins/terminal/host/windows-pty.ts';
import {createSessionSupervisor} from '../../../plugins/terminal/host/session-supervisor.ts';

const require = createRequire(import.meta.url);
const arg = name => {
  const hit = process.argv.find(value => value.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : undefined;
};
const evidenceDir = arg('--evidence');
const token = process.env.T5_GATE3_TOKEN ?? '';
if (!evidenceDir || !isAbsolute(evidenceDir) || !/^[0-9a-f]{32}$/.test(token)) {
  console.error('T5 gate 3 holder needs --evidence=<absolute dir> and T5_GATE3_TOKEN=<32 hex>');
  process.exit(2);
}
const tag = token.slice(0, 8).toUpperCase();
const deadline = ms => fn => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); };

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'ws-gate3-kill-'));
  const adapter = createWindowsPtyAdapter({
    ptyModuleEntry: require.resolve('node-pty'), cwd, profileId: 'cmd',
    startupMs: 25000, cleanupMs: 8000
  });
  const supervisor = createSessionSupervisor({
    limits: {maxActive: 2, maxRecords: 4},
    acquire: adapter.acquire,
    scheduleStartupDeadline: deadline(30000),
    scheduleDeadline: deadline(15000)
  });
  const reserved = supervisor.reserve('gate3-kill-client', 'gate3-kill-root',
    {projectId: 'gate3-project', profileId: 'cmd', operationId: 'op-kill-' + tag});
  assert.equal(reserved.status, 'reserved');
  const started = await supervisor.start(reserved.handle);
  assert.equal(started.phase, 'running');
  await delay(600);
  const marker = `WS-GATE3-KILL-${tag}`;
  assert.equal(adapter.write(reserved.handle, `echo ${marker}\r`), true);
  let text = '';
  const deadlineAt = Date.now() + 20000;
  while (Date.now() < deadlineAt) {
    const chunk = adapter.drainOutput(reserved.handle);
    if (typeof chunk === 'string') text = (text + chunk).slice(-131072);
    if (plain(text).includes(marker)) break;
    await delay(25);
  }
  if (!plain(text).includes(marker)) throw Error('kill-scenario marker not observed');
  const ready = {
    pid: process.pid,
    profile: 'cmd',
    marker,
    sessionId: reserved.session.sessionId,
    readyAt: new Date().toISOString()
  };
  const tmp = join(evidenceDir, '.kill-holder-ready.tmp');
  await writeFile(tmp, JSON.stringify(ready, null, 2) + '\n');
  await rename(tmp, join(evidenceDir, 'kill-holder-ready.json'));
  console.log(`HOLDER_READY pid=${process.pid}`);
  // The wrapper hard-kills this process after snapshotting the tree. If that does not
  // happen within 120 s (for example the wrapper window was closed), exit non-zero so
  // an abort cannot be mistaken for a propagated kill.
  await delay(120000);
  console.error('HOLDER_NOT_KILLED_WITHIN_DEADLINE');
  process.exit(3);
}

main().catch(error => {
  console.error('HOLDER_FAIL ' + String(error?.message ?? error));
  if (error?.stack) console.error(error.stack);
  process.exit(1);
});
