// H02 production launcher primitive: creation-time Job binding, retained original
// HANDLEs, explicit resume, bounded command line/environment. Inert marker fixtures only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const require = createRequire(import.meta.url);
const modulePath = fileURLToPath(new URL('../../../../plugins/terminal/native/windows/build/Release/terminal_launcher.node', import.meta.url));
const fixture = fileURLToPath(new URL('../handle-marker-fixture.cjs', import.meta.url));
const reportFixture = fileURLToPath(new URL('../native/async-marker-fixture.cjs', import.meta.url));
const native = require(modulePath);

async function freshDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ws-h02-native-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}
function launchOptions(dir, marker, extra = {}) {
  return {
    application: process.execPath,
    args: [fixture, marker, 'exit'],
    cwd: dir,
    environment: { SystemRoot: process.env.SystemRoot || 'C:\\Windows' },
    ...extra
  };
}

test('H02-N01 production launcher module loads on Windows x64', () => {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.equal(typeof native.createJob, 'function');
  assert.equal(typeof native.launch, 'function');
  assert.equal(typeof native.measureCommandLine, 'function');
});

test('H02-N02 job-list launch stays suspended, proves membership, resumes and exits with marker', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const job = native.createJob();
  try {
    const lease = native.launch(launchOptions(dir, marker, { jobs: [job] }));
    try {
      assert.equal(lease.inJob(job), true, 'original process HANDLE must prove Job membership before resume');
      assert.equal(existsSync(marker), false, 'suspended child must not execute before resume');
      lease.resume();
      const result = lease.waitExit(10000);
      assert.equal(result.exited, true);
      assert.equal(result.exitCode, 0);
      assert.equal(await readFile(marker, 'utf8'), 'started\n');
    } finally {
      lease.close();
    }
  } finally {
    job.close();
  }
});

test('H02-N03 closed Job is rejected before any process is created', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const job = native.createJob();
  job.close();
  assert.throws(() => native.launch(launchOptions(dir, marker, { jobs: [job] })), /job/i);
  assert.equal(existsSync(marker), false);
});

test('H02-N04 bounded command line: exact 32767 including NUL accepted, overflow rejected before create', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const application = 'C:\\n';
  const arg1 = 'C:\\s';
  const base = native.measureCommandLine({ application, args: [arg1] });
  const exactFiller = 'm'.repeat(32767 - base - 1 - 2);
  assert.equal(native.measureCommandLine({ application, args: [arg1, exactFiller] }), 32767);
  assert.throws(() => native.measureCommandLine({ application, args: [arg1, exactFiller + 'm'] }), /32767/);
  const overFiller = 'n'.repeat(32768);
  assert.throws(
    () => native.launch({ application: process.execPath, args: [overFiller], cwd: dir, environment: {} }),
    /32767/
  );
  assert.equal(existsSync(marker), false);
});

test('H02-N05 bounded environment: exact 32767 accepted, overflow and non-allowlisted keys rejected before create', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const valueLength = 32767 - sysRoot.length - 19; // SystemRoot + TEMP entries + separators + final NUL
  const exactValue = 'C:\\' + 'x'.repeat(valueLength - 3);
  assert.equal(exactValue.length, valueLength);
  const lease = native.launch({
    application: process.execPath, args: [reportFixture, marker], cwd: dir,
    environment: { SystemRoot: sysRoot, TEMP: exactValue }
  });
  try {
    lease.resume();
    assert.equal(lease.waitExit(10000).exited, true);
  } finally {
    lease.close();
  }
  const report = JSON.parse(await readFile(marker, 'utf8'));
  assert.equal(report.started, true);
  assert.equal(report.secretCanaryPresent, false);

  const marker2 = join(dir, 'marker2.txt');
  assert.throws(
    () => native.launch({
      application: process.execPath, args: [reportFixture, marker2], cwd: dir,
      environment: { SystemRoot: sysRoot, TEMP: exactValue + 'x' }
    }),
    /32767/
  );
  assert.throws(
    () => native.launch({
      application: process.execPath, args: [reportFixture, marker2], cwd: dir,
      environment: { SystemRoot: sysRoot, WEAVESPACE_H08_SECRET_CANARY: 'must-not-pass' }
    }),
    /environment/i
  );
  assert.equal(existsSync(marker2), false);
});

test('H02-N07 Job activeCount observes a live member, empties after exit and rejects closed Job', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const job = native.createJob();
  try {
    assert.equal(job.activeCount(), 0);
    const lease = native.launch(launchOptions(dir, marker, { jobs: [job] }));
    try {
      assert.equal(lease.inJob(job), true);
      assert.ok(job.activeCount() >= 1, 'suspended child is an active Job member');
      lease.resume();
      assert.equal(lease.waitExit(10000).exited, true);
      let count = job.activeCount();
      for (let i = 0; i < 100 && count !== 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        count = job.activeCount();
      }
      assert.equal(count, 0);
    } finally {
      lease.close();
    }
  } finally {
    job.close();
  }
  assert.throws(() => job.activeCount(), /closed/i);
});

test('H02-N09 Job terminate stops live members via the Job HANDLE, empties activeCount and rejects closed', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'hold-marker.txt');
  const job = native.createJob();
  try {
    const options = launchOptions(dir, marker, {jobs: [job]});
    const lease = native.launch({...options, args: [fixture, marker, 'hold']});
    try {
      lease.resume();
      for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(existsSync(marker), true);
      assert.ok(job.activeCount() >= 1);
      assert.equal(job.terminate(7), true);
      const exited = lease.waitExit(10000);
      assert.equal(exited.exited, true);
      assert.equal(exited.exitCode, 7);
      let count = job.activeCount();
      for (let i = 0; i < 100 && count !== 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        count = job.activeCount();
      }
      assert.equal(count, 0);
    } finally {
      lease.close();
    }
  } finally {
    job.close();
  }
  assert.throws(() => job.terminate(1), /closed/i);
});

test('H02-N08 channel environment key is allowlisted for the owner; other WEAVESPACE keys stay rejected', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const channel = JSON.stringify({ pipe: '\\\\.\\pipe\\weavespace-terminal-0123456789abcdef', token: 'a'.repeat(64) });
  const fixture = fileURLToPath(new URL('../native/async-marker-fixture.cjs', import.meta.url));
  const lease = native.launch({
    application: process.execPath, args: [fixture, marker], cwd: dir,
    environment: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', WEAVESPACE_TERMINAL_CHANNEL: channel }
  });
  try {
    lease.resume();
    assert.equal(lease.waitExit(10000).exited, true);
  } finally {
    lease.close();
  }
  const report = JSON.parse(await readFile(marker, 'utf8'));
  assert.equal(report.started, true);
  assert.ok(report.environmentKeys.includes('WEAVESPACE_TERMINAL_CHANNEL'));
  assert.equal(report.secretCanaryPresent, false);

  assert.throws(
    () => native.launch({
      application: process.execPath, args: [fixture, join(dir, 'm2.txt')], cwd: dir,
      environment: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', WEAVESPACE_OTHER_SECRET: 'x' }
    }),
    /environment/i
  );
});

test('H02-N06 malformed launch input and double close are rejected deterministically', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'marker.txt');
  const ok = launchOptions(dir, marker);
  assert.throws(() => native.launch({ ...ok, application: 'relative\\node.exe' }), /application/i);
  assert.throws(() => native.launch({ ...ok, args: ok.args.map((a) => a + '"') }), /quote|argument/i);
  assert.throws(() => native.launch({ ...ok, cwd: 'relative' }), /cwd/i);
  assert.throws(() => native.launch({ ...ok, environment: { 'BAD=KEY': 'x' } }), /environment/i);
  assert.throws(() => native.launch({ ...ok, jobs: 'not-a-job' }), /job/i);
  const job = native.createJob();
  const lease = native.launch(ok);
  lease.close();
  lease.close();
  job.close();
  job.close();
});
