// T5 gate 3 (independent Windows measurement of the production native launch chain).
// This Node process is the terminal Host supervisor: it drives the real production
// composition (windows-pty -> native owner -> inner native worker -> node-pty shell)
// with no fixtures, no test doubles and no Job of its own when run by the sandbox
// wrapper. External Job membership observations are exchanged through the evidence
// directory with that wrapper (Win32_Process + IsProcessInJob).
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {mkdtemp, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {release as osRelease, tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {plain, hasPowerShellPrompt} from './pty-prompt-fixture.mjs';
import {createWindowsPtyAdapter} from '../../../plugins/terminal/host/windows-pty.ts';
import {createSessionSupervisor} from '../../../plugins/terminal/host/session-supervisor.ts';
import {TERMINAL_NATIVE_LAUNCHER_ENTRY} from '../../../plugins/terminal/host/windows-native-launcher.ts';
import {currentWindowsLaunchSupport} from '../../../plugins/terminal/host/windows-launch-support.ts';

const require = createRequire(import.meta.url);
const arg = name => {
  const hit = process.argv.find(value => value.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : undefined;
};
const evidenceDir = arg('--evidence');
const localDryRun = process.env.T5_GATE3_LOCAL_DRY_RUN === '1';
const token = process.env.T5_GATE3_TOKEN ?? '';
if (!evidenceDir || !isAbsolute(evidenceDir) || !/^[0-9a-f]{32}$/.test(token)) {
  console.error('T5 gate 3 runner needs --evidence=<absolute dir> and T5_GATE3_TOKEN=<32 hex>');
  process.exit(2);
}
if (!localDryRun && (process.env.CI || process.env.GITHUB_ACTIONS)) {
  console.error('T5 gate 3 runner refuses CI');
  process.exit(2);
}

const tag = token.slice(0, 8).toUpperCase();
const startedAt = new Date().toISOString();
const observations = [];
let observationCounter = 0;
const deadline = ms => fn => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); };

function roleOf(entry) {
  const name = String(entry.name ?? '').toLowerCase();
  const command = String(entry.commandLine ?? '').toLowerCase();
  if (name === 'node.exe' && command.includes('windows-owner-process.ts')) return 'owner';
  if (name === 'node.exe' && command.includes('windows-pty-worker.ts')) return 'worker';
  if (name === 'cmd.exe') return 'shell';
  if (name === 'powershell.exe') return 'shell';
  if (name === 'conhost.exe') return 'conhost';
  return 'other';
}

function inspectObservation(reply, profile) {
  const problems = [];
  const entries = Array.isArray(reply?.descendants) ? reply.descendants : [];
  const roles = entries.map(entry => ({
    pid: entry.pid, parentPid: entry.parentPid, name: entry.name,
    role: roleOf(entry), inAnyJob: entry.inAnyJob
  }));
  if (!reply || typeof reply !== 'object') problems.push('observation reply is missing');
  else {
    if (reply.runnerPid !== process.pid) problems.push('observation runnerPid mismatch');
    if (!localDryRun && reply.supervisorInAnyJob !== false) {
      problems.push('supervisor is running under a Job');
    }
    const owners = roles.filter(role => role.role === 'owner');
    const workers = roles.filter(role => role.role === 'worker');
    const shells = roles.filter(role => role.role === 'shell');
    const expectedShell = profile === 'cmd' ? 'cmd.exe' : 'powershell.exe';
    if (owners.length !== 1) problems.push(`expected exactly one native owner process, saw ${owners.length}`);
    if (workers.length !== 1) problems.push(`expected exactly one inner worker process, saw ${workers.length}`);
    if (!shells.some(shell => String(shell.name).toLowerCase() === expectedShell)) {
      problems.push(`expected ${expectedShell} shell as a descendant`);
    }
    for (const role of roles) {
      if (role.inAnyJob !== true) problems.push(`${role.role} pid ${role.pid} is not running under a Job`);
    }
  }
  return {profile, supervisorInAnyJob: reply?.supervisorInAnyJob, roles, problems, ok: problems.length === 0};
}

async function observe(label, profile) {
  const id = `${label}-${++observationCounter}`;
  const requestPath = join(evidenceDir, 'observe-request.json');
  const replyPath = join(evidenceDir, `observe-reply-${id}.json`);
  const tmpPath = join(evidenceDir, `.observe-request-${id}.tmp`);
  await writeFile(tmpPath, JSON.stringify({id, label, profile, runnerPid: process.pid, at: new Date().toISOString()}));
  await rename(tmpPath, requestPath);
  const deadlineAt = Date.now() + 25000;
  while (!existsSync(replyPath) && Date.now() < deadlineAt) await delay(50);
  if (!existsSync(replyPath)) throw Error('external Job observation reply not received: ' + id);
  const reply = JSON.parse(await readFile(replyPath, 'utf8'));
  if (reply?.id !== id) throw Error('observation reply id mismatch: ' + id);
  const record = {id, ...inspectObservation(reply, profile)};
  observations.push(record);
  await writeFile(join(evidenceDir, `observation-${id}.json`), JSON.stringify(record, null, 2) + '\n');
  if (!record.ok) throw Error('Job observation failed: ' + record.problems.join('; '));
  return record;
}

function outputOf(adapter, handle) {
  let text = '';
  const drain = () => {
    const chunk = adapter.drainOutput(handle);
    if (typeof chunk === 'string') text = (text + chunk).slice(-131072);
    return text;
  };
  return {
    drain,
    async waitFor(predicate, ms, label) {
      const deadlineAt = Date.now() + ms;
      while (Date.now() < deadlineAt) {
        if (predicate(drain())) return;
        await delay(25);
      }
      throw Error('output condition not observed: ' + label);
    }
  };
}

async function psLine(adapter, handle, command) {
  assert.equal(adapter.write(handle, command), true);
  await delay(120);
  assert.equal(adapter.write(handle, '\r'), true);
}

async function withProductionSession(profile, body) {
  const cwd = await mkdtemp(join(tmpdir(), `ws-gate3-${profile}-`));
  const adapter = createWindowsPtyAdapter({
    ptyModuleEntry: require.resolve('node-pty'), cwd, profileId: profile,
    startupMs: 25000, cleanupMs: 8000
  });
  const supervisor = createSessionSupervisor({
    limits: {maxActive: 2, maxRecords: 4},
    acquire: adapter.acquire,
    scheduleStartupDeadline: deadline(30000),
    scheduleDeadline: deadline(15000)
  });
  const reserved = supervisor.reserve('gate3-client', 'gate3-root',
    {projectId: 'gate3-project', profileId: profile, operationId: 'op-' + tag});
  assert.equal(reserved.status, 'reserved');
  const read = () => supervisor.read('gate3-client', reserved.session.sessionId);
  try {
    return await body({adapter, supervisor, a: reserved, read, cwd, profile});
  } finally {
    try { await supervisor.shutdown(); } catch { /* the wrapper residual check records leaks */ }
    await rm(cwd, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  }
}

async function runCmdCase() {
  return withProductionSession('cmd', async ({adapter, supervisor, a, read}) => {
    const detail = {profile: 'cmd'};
    assert.equal(adapter.write(a.handle, 'echo before-start\r'), false);
    const started = await supervisor.start(a.handle);
    assert.equal(started.phase, 'running');
    detail.started = true;
    await delay(600);
    const output = outputOf(adapter, a.handle);
    const marker = `WS-GATE3-CMD-${tag}`;
    assert.equal(adapter.write(a.handle, `echo ${marker}\r`), true);
    await output.waitFor(text => plain(text).includes(marker), 20000, marker);
    detail.markerObserved = true;
    const observed = await observe('cmd', 'cmd');
    detail.observation = {id: observed.id, supervisorInAnyJob: observed.supervisorInAnyJob, roles: observed.roles};
    const closing = supervisor.close(a.handle);
    assert.equal(adapter.write(a.handle, 'echo late\r'), false);
    assert.equal(adapter.resize(a.handle, 80, 24), false);
    assert.equal(adapter.interrupt(a.handle), false);
    assert.deepEqual(await closing, {status: 'released'});
    detail.close = 'released';
    assert.equal(read().phase, 'closed');
    assert.equal(adapter.drainOutput(a.handle), null);
    assert.deepEqual(await supervisor.shutdown(), {status: 'released'});
    detail.shutdown = 'released';
    return detail;
  });
}

async function runPs51Case() {
  return withProductionSession('windows-powershell-5.1', async ({adapter, supervisor, a, read}) => {
    const detail = {profile: 'windows-powershell-5.1'};
    const started = await supervisor.start(a.handle);
    assert.equal(started.phase, 'running');
    detail.started = true;
    await delay(600);
    const output = outputOf(adapter, a.handle);
    await psLine(adapter, a.handle,
      "'WS-GATE3-'+'PS-'+$PSVersionTable.PSVersion.Major+'.'+$PSVersionTable.PSVersion.Minor");
    await output.waitFor(text => plain(text).includes('WS-GATE3-PS-5.1'), 20000, 'PowerShell 5.1 identity');
    detail.powershell51 = true;
    await psLine(adapter, a.handle, "$v='中文'; 'WS-GATE3-'+'UNICODE-'+$v[1]+$v[0]");
    await output.waitFor(text => plain(text).includes('WS-GATE3-UNICODE-文中'), 20000, 'Unicode round trip');
    detail.unicode = true;
    assert.equal(adapter.resize(a.handle, 101, 37), true);
    await delay(500);
    await psLine(adapter, a.handle,
      "'WS-GATE3-SIZE-'+[Console]::WindowWidth+'x'+[Console]::WindowHeight");
    await output.waitFor(text => plain(text).includes('WS-GATE3-SIZE-101x37'), 20000, 'resize 101x37');
    detail.resize = '101x37';
    await psLine(adapter, a.handle, "'WS-GATE3-'+'WAIT'; Start-Sleep -Seconds 30");
    await output.waitFor(text => plain(text).includes('WS-GATE3-WAIT'), 20000, 'blocked command marker');
    adapter.drainOutput(a.handle);
    assert.equal(adapter.interrupt(a.handle), true);
    await output.waitFor(text => hasPowerShellPrompt(text), 20000, 'PowerShell prompt after Ctrl+C');
    await delay(300);
    assert.equal(read().phase, 'running');
    adapter.drainOutput(a.handle);
    await psLine(adapter, a.handle, "'WS-GATE3-'+'AFTER-INTERRUPT'");
    await output.waitFor(text => plain(text).includes('WS-GATE3-AFTER-INTERRUPT'), 15000, 'input after interrupt');
    detail.interruptRecovered = true;
    const observed = await observe('ps51', 'windows-powershell-5.1');
    detail.observation = {id: observed.id, supervisorInAnyJob: observed.supervisorInAnyJob, roles: observed.roles};
    const closing = supervisor.close(a.handle);
    assert.equal(adapter.write(a.handle, 'echo late\r'), false);
    assert.equal(adapter.interrupt(a.handle), false);
    assert.deepEqual(await closing, {status: 'released'});
    detail.close = 'released';
    assert.equal(read().phase, 'closed');
    assert.deepEqual(await supervisor.shutdown(), {status: 'released'});
    detail.shutdown = 'released';
    return detail;
  });
}

async function main() {
  const launcherPresent = existsSync(TERMINAL_NATIVE_LAUNCHER_ENTRY);
  const launchSupport = currentWindowsLaunchSupport();
  const result = {
    kind: 'T5 gate 3 production native chain runner',
    independentMode: !localDryRun,
    localDryRun,
    runnerPid: process.pid,
    nodeVersion: process.version,
    nodePtyVersion: null,
    windowsBuild: Number((/^10\.0\.(\d+)/.exec(osRelease()) ?? [])[1] ?? 0),
    platform: process.platform,
    arch: process.arch,
    launcherEntry: TERMINAL_NATIVE_LAUNCHER_ENTRY,
    launcherPresent,
    launchSupport,
    tokenTag: tag,
    startedAt,
    finishedAt: null,
    status: 'fail',
    preflight: null,
    cases: []
  };
  const preflightProblems = [];
  if (process.platform !== 'win32') preflightProblems.push('not win32');
  if (process.arch !== 'x64') preflightProblems.push('not x64');
  if (!launchSupport.supported) preflightProblems.push('launch support refused: ' + launchSupport.reason);
  if (!launcherPresent) preflightProblems.push('native launcher module missing');
  if (preflightProblems.length > 0) {
    result.preflight = {ok: false, problems: preflightProblems};
    await mkdir(evidenceDir, {recursive: true});
    await writeFile(join(evidenceDir, 'runner-result.json'), JSON.stringify(result, null, 2) + '\n');
    console.error('T5 gate 3 runner preflight FAIL: ' + preflightProblems.join('; '));
    process.exitCode = 1;
    return;
  }
  result.nodePtyVersion = require('node-pty/package.json').version;
  result.preflight = {ok: true, problems: []};

  const cases = [
    ['cmd-production-session', runCmdCase],
    ['ps51-production-session', runPs51Case]
  ];
  for (const [name, run] of cases) {
    const entry = {case: name, status: 'fail', durationMs: 0};
    const beganAt = Date.now();
    try {
      entry.detail = await run();
      entry.status = 'pass';
      console.log(`CASE ${name} PASS (${Date.now() - beganAt} ms)`);
    } catch (error) {
      entry.error = String(error?.message ?? error);
      console.error(`CASE ${name} FAIL (${Date.now() - beganAt} ms): ${entry.error}`);
      if (error?.stack) console.error(error.stack);
    }
    entry.durationMs = Date.now() - beganAt;
    result.cases.push(entry);
  }
  result.observations = observations;
  result.finishedAt = new Date().toISOString();
  result.status = result.cases.length === cases.length && result.cases.every(entry => entry.status === 'pass')
    ? 'pass' : 'fail';
  await mkdir(evidenceDir, {recursive: true});
  await writeFile(join(evidenceDir, 'runner-result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('T5 gate 3 runner ' + result.status.toUpperCase());
  process.exitCode = result.status === 'pass' ? 0 : 1;
}

main().catch(async error => {
  console.error('T5 gate 3 runner crashed: ' + String(error?.message ?? error));
  if (error?.stack) console.error(error.stack);
  try {
    await writeFile(join(evidenceDir, 'runner-crash.txt'), String(error?.stack ?? error));
  } catch { /* ignore */ }
  process.exitCode = 1;
});
