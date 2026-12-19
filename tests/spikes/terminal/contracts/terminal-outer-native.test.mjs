// H02 outer migration unit/integration controls: channel spec codec, opaque
// native launcher facade, missing launcher fail-closed, unsupported verdict,
// and no channel token leak into the inner worker environment.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
  createTerminalChannelSpec,
  encodeChannelEnvironment,
  decodeChannelEnvironment,
  workerEnvironment,
  TERMINAL_CHANNEL_ENV
} from '../../../../plugins/terminal/host/windows-owner-protocol.ts';
import {
  loadTerminalNativeLauncher,
  TERMINAL_NATIVE_LAUNCHER_ENTRY
} from '../../../../plugins/terminal/host/windows-native-launcher.ts';
import {createWindowsOwnerAdapter} from '../../../../plugins/terminal/host/windows-owner.ts';

const require = createRequire(import.meta.url);
const envWorker = fileURLToPath(new URL('../outer-env-worker-fixture.mjs', import.meta.url));
const handle = Object.freeze({sessionId: 'h02-outer', generation: 1});

async function freshDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ws-h02-outer-'));
  t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}));
  return dir;
}
function context(controller) {
  const notifications = [];
  return {
    notifications,
    value: Object.freeze({signal: controller.signal, notify(message) { notifications.push(message); return false; }})
  };
}

test('H02-O01 channel environment spec is strict and round-trips', () => {
  const spec = createTerminalChannelSpec();
  assert.match(spec.pipe, /^\\\\\.\\pipe\\weavespace-terminal-[0-9a-f]{32}$/);
  assert.match(spec.token, /^[0-9a-f]{64}$/);
  const encoded = encodeChannelEnvironment(spec);
  assert.deepEqual(decodeChannelEnvironment(encoded), spec);
  assert.ok(encoded.length < 256);
  for (const bad of [undefined, null, 42, {}, '', 'not-json', '[]', 'null',
    JSON.stringify({pipe: spec.pipe}), JSON.stringify({pipe: spec.pipe, token: spec.token, extra: 1}),
    JSON.stringify({pipe: '\\\\.\\pipe\\other-0000000000000000', token: spec.token}),
    JSON.stringify({pipe: '\\\\.\\pipe\\weavespace-terminal-../../x', token: spec.token}),
    JSON.stringify({pipe: spec.pipe, token: 'A'.repeat(64)}),
    JSON.stringify({pipe: spec.pipe, token: 'a'.repeat(63)}),
    'x'.repeat(1025)]) {
    assert.equal(decodeChannelEnvironment(bad), null, String(bad).slice(0, 60));
  }
  for (const badSpec of [null, {}, {...spec, token: 'short'}, {...spec, pipe: '\\\\.\\pipe\\other'},
    {...spec, extra: 1}]) {
    assert.throws(() => encodeChannelEnvironment(badSpec), /Invalid terminal channel specification/);
  }
  assert.equal(TERMINAL_CHANNEL_ENV, 'WEAVESPACE_TERMINAL_CHANNEL');
});

test('H02-O02 native launcher facade exposes opaque leases and refuses missing/malformed modules', async (t) => {
  const launcher = loadTerminalNativeLauncher();
  assert.ok(launcher, `built launcher required at ${TERMINAL_NATIVE_LAUNCHER_ENTRY}`);
  const job = launcher.createJob();
  try {
    assert.equal(Object.isFrozen(job), true);
    assert.equal(job.activeCount(), 0);
    const fakeJob = {activeCount: () => 0, close() {}};
    assert.throws(() => launcher.launch({
      application: process.execPath, args: [], cwd: process.cwd(),
      environment: {}, jobs: [fakeJob]
    }), /native Job lease/);
    assert.equal(launcher.measureCommandLine({application: 'C:\\x.exe', args: ['a']}) > 0, true);
  } finally {
    job.close();
    job.close();
  }
  const dir = await freshDir(t);
  assert.equal(loadTerminalNativeLauncher(join(dir, 'missing.node')), null);
  const bad = join(dir, 'bad.cjs');
  await writeFile(bad, 'module.exports={supported:true,createJob(){return {}},launch(){return {}},measureCommandLine(){return 1}};\n');
  const malformedLease = loadTerminalNativeLauncher(bad);
  assert.ok(malformedLease);
  assert.throws(() => malformedLease.createJob(), /Native terminal lease is malformed/);
  const badShape = join(dir, 'bad-shape.cjs');
  await writeFile(badShape, 'module.exports={supported:true,createJob(){return {}},launch(){return {}}};\n');
  assert.equal(loadTerminalNativeLauncher(badShape), null);
  const badSupported = join(dir, 'bad-supported.cjs');
  await writeFile(badSupported, 'module.exports={supported:false};\n');
  assert.equal(loadTerminalNativeLauncher(badSupported), null);
});

test('H02-O03 missing native launcher refuses before any owner process or inner worker starts', async (t) => {
  const dir = await freshDir(t);
  const report = join(dir, 'inner-report.json');
  const acquire = createWindowsOwnerAdapter({
    workerEntry: envWorker, workerArgs: [report],
    startupMs: 5000, cleanupMs: 5000
  }, undefined, undefined, join(dir, 'missing-launcher.node'));
  const controller = new AbortController();
  const ctx = context(controller);
  await assert.rejects(() => acquire(handle, ctx.value), /Native ownership unconfirmed/);
  assert.equal(existsSync(report), false, 'inner worker must never be started');
  assert.ok(ctx.notifications.some((m) => m.kind === 'fault'));
});

test('H02-O04 unsupported launch verdict returns not-acquired without notifying or spawning', async (t) => {
  const dir = await freshDir(t);
  const report = join(dir, 'inner-report.json');
  const acquire = createWindowsOwnerAdapter({
    workerEntry: envWorker, workerArgs: [report],
    startupMs: 5000, cleanupMs: 5000
  }, undefined, Object.freeze({supported: false, reason: 'unsupported-windows-build'}));
  const controller = new AbortController();
  const ctx = context(controller);
  assert.deepEqual(await acquire(handle, ctx.value), {status: 'not-acquired'});
  assert.deepEqual(ctx.notifications, []);
  assert.equal(existsSync(report), false);
});

test('H02-O05 inner worker receives only its own fresh channel credential, never another WEAVESPACE variable', async (t) => {
  const dir = await freshDir(t);
  const report = join(dir, 'inner-report.json');
  const acquire = createWindowsOwnerAdapter({
    workerEntry: envWorker, workerArgs: [report],
    startupMs: 8000, cleanupMs: 8000
  });
  const controller = new AbortController();
  const ctx = context(controller);
  const owned = await acquire(handle, ctx.value);
  try {
    assert.equal(owned.status, 'owned');
    assert.deepEqual(await owned.owner.release(), {status: 'released'});
  } finally {
    controller.abort();
  }
  const observed = JSON.parse(await readFile(report, 'utf8'));
  assert.deepEqual(observed.keys, [TERMINAL_CHANNEL_ENV]);
  assert.equal(observed.specValid, true);
  assert.equal(observed.tokenLength, 64);
  assert.equal(Object.prototype.hasOwnProperty.call(process.env, TERMINAL_CHANNEL_ENV), false);
  const inner = createTerminalChannelSpec();
  const outerCanary = JSON.stringify({pipe: '\\\\.\\pipe\\weavespace-terminal-' + 'a'.repeat(32), token: 'b'.repeat(64)});
  const built = workerEnvironment(false, inner, {
    SystemRoot: 'C:\\Windows',
    WEAVESPACE_TERMINAL_CHANNEL: outerCanary,
    WEAVESPACE_OUTER_SECRET: 'must-not-leak'
  });
  assert.deepEqual(Object.keys(built).filter((key) => /^WEAVESPACE_/i.test(key)), [TERMINAL_CHANNEL_ENV]);
  assert.deepEqual(decodeChannelEnvironment(built[TERMINAL_CHANNEL_ENV]), inner);
  assert.notEqual(decodeChannelEnvironment(built[TERMINAL_CHANNEL_ENV]).token, 'b'.repeat(64));
});

test('H02-O07 failed membership proof terminates and closes without ever resuming the owner', async (t) => {
  const dir = await freshDir(t);
  const marker = join(dir, 'calls.log');
  const fake = join(dir, 'fake-launcher.cjs');
  await writeFile(fake, `const fs=require('node:fs');
const mark=(name)=>fs.appendFileSync(${JSON.stringify(marker)},name+'\\n');
module.exports={supported:true,
  createJob(){mark('createJob');return {
    close(){mark('job.close');},
    activeCount(){return 0;},
    terminate(){mark('job.terminate');return true;}
  };},
  launch(){mark('launch');return {
    inJob(){mark('inJob');return false;},
    resume(){mark('resume');return true;},
    waitExit(){return {exited:false,exitCode:null};},
    terminate(){mark('terminate');return true;},
    close(){mark('owner.close');}
  };},
  measureCommandLine(){return 1;}};\n`);
  const acquire = createWindowsOwnerAdapter({
    workerEntry: envWorker, workerArgs: [join(dir, 'unused.json')],
    startupMs: 5000, cleanupMs: 5000
  }, undefined, undefined, fake);
  const controller = new AbortController();
  const ctx = context(controller);
  await assert.rejects(() => acquire(handle, ctx.value), /Native ownership unconfirmed/);
  const calls = (await readFile(marker, 'utf8')).trim().split(/\r?\n/);
  assert.ok(calls.includes('launch'));
  assert.ok(calls.includes('inJob'));
  assert.equal(calls.includes('resume'), false, 'owner must never resume before membership proof');
  assert.ok(calls.includes('terminate'));
  assert.ok(calls.includes('job.close') || calls.includes('owner.close'));
  assert.equal(existsSync(join(dir, 'unused.json')), false);
});

test('H02-O08 owner process refuses to boot without a valid private channel environment', async (t) => {
  const dir = await freshDir(t);
  const ownerEntry = fileURLToPath(new URL('../../../../plugins/terminal/host/windows-owner-process.ts', import.meta.url));
  const baseEnv = {SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: process.env.PATH || ''};
  const runs = [
    baseEnv,
    {...baseEnv, WEAVESPACE_TERMINAL_CHANNEL: 'not-json'},
    {...baseEnv, WEAVESPACE_TERMINAL_CHANNEL: JSON.stringify({pipe: '\\\\.\\pipe\\weavespace-terminal-0123456789abcdef', token: 'a'.repeat(64)})}
  ];
  for (const env of runs) {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', ownerEntry], {
      env, cwd: dir, encoding: 'utf8', timeout: 8000, windowsHide: true
    });
    assert.equal(result.signal, null, 'owner must exit on its own, not hang');
    assert.equal(result.status, 1, `owner must fail closed without a usable channel: ${result.stderr?.slice(0, 120)}`);
  }
});

test('H02-O06 adapter rejects malformed trusted configuration without invoking getters', () => {
  const good = {workerEntry: envWorker, workerArgs: ['ready'], startupMs: 5000, cleanupMs: 5000};
  assert.throws(() => createWindowsOwnerAdapter({...good, jobModuleEntry: 'legacy-field-is-gone'}));
  assert.throws(() => createWindowsOwnerAdapter({...good, extra: true}));
  assert.throws(() => createWindowsOwnerAdapter({...good, workerArgs: 'x'}));
  assert.throws(() => createWindowsOwnerAdapter({...good, pty: true}), /Invalid native owner configuration/);
  let reads = 0;
  assert.throws(() => createWindowsOwnerAdapter({...good, get workerEntry() { reads++; return envWorker; }}));
  assert.equal(reads, 0);
  for (const badEntry of ['', 'relative.node', 'C:\\' + 'x'.repeat(40000), 'C:\\bad\0.node']) {
    assert.throws(() => createWindowsOwnerAdapter(good, undefined, undefined, badEntry), /launcher entry/);
  }
});
