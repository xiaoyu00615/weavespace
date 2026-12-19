import assert from 'node:assert/strict';
import {test} from 'node:test';
import {release} from 'node:os';
import {fileURLToPath} from 'node:url';
import {
  MIN_SUPPORTED_WINDOWS_BUILD,
  evaluateWindowsLaunchSupport,
  parseWindowsBuild
} from '../../plugins/terminal/host/windows-launch-support.ts';
import {createWindowsOwnerAdapter} from '../../plugins/terminal/host/windows-owner.ts';

const supportInput = (over: Record<string, unknown> = {}) => ({
  platform: 'win32', arch: 'x64', osRelease: '10.0.26100', ...over
});

test('H09-01 unsupported platform and architecture fail closed', () => {
  assert.equal(MIN_SUPPORTED_WINDOWS_BUILD, 26100);
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({platform: 'linux'})),
    {supported: false, reason: 'unsupported-platform'});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({platform: 'darwin'})),
    {supported: false, reason: 'unsupported-platform'});
  // Platform wins over architecture when both are unsupported.
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({platform: 'linux', arch: 'arm64'})),
    {supported: false, reason: 'unsupported-platform'});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({arch: 'arm64'})),
    {supported: false, reason: 'unsupported-architecture'});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({arch: 'ia32'})),
    {supported: false, reason: 'unsupported-architecture'});
});

test('H09-02 windows build below the declared matrix or malformed fails closed', () => {
  assert.equal(parseWindowsBuild('10.0.26100'), 26100);
  assert.equal(parseWindowsBuild('10.0.26200'), 26200);
  assert.equal(parseWindowsBuild('10.0.26200.9999'), 26200);
  for (const bad of ['', '10.0', '10.0.', '10.0.abc', '11.0.26100', '10.1.26100',
    '10.0.26100.1.2', ' 10.0.26100', '10.0.26100 ', null, undefined, 26100, {}, []]) {
    assert.equal(parseWindowsBuild(bad), null, `expected malformed release rejected: ${String(bad)}`);
    assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: bad})),
      {supported: false, reason: 'unsupported-windows-build'});
  }
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: '10.0.19045'})),
    {supported: false, reason: 'unsupported-windows-build'});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: '10.0.22631'})),
    {supported: false, reason: 'unsupported-windows-build'});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: '10.0.26099'})),
    {supported: false, reason: 'unsupported-windows-build'});
});

test('H09-03 declared supported builds are accepted', () => {
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: '10.0.26100'})),
    {supported: true, windowsBuild: 26100});
  assert.deepEqual(evaluateWindowsLaunchSupport(supportInput({osRelease: '10.0.26200'})),
    {supported: true, windowsBuild: 26200});
  const actual = evaluateWindowsLaunchSupport({
    platform: process.platform, arch: process.arch, osRelease: release()
  });
  assert.equal(actual.supported,
    process.platform === 'win32' && process.arch === 'x64' &&
    (parseWindowsBuild(release()) ?? 0) >= MIN_SUPPORTED_WINDOWS_BUILD);
});

test('H09-04 malformed support input is rejected, never silently admitted', () => {
  for (const bad of [null, undefined, [], 'win32', {}, {platform: 'win32'},
    supportInput({extra: true}), {...supportInput(), path: 'C:\\x'}]) {
    assert.throws(() => evaluateWindowsLaunchSupport(bad), /Invalid launch support input/);
  }
  assert.throws(() => evaluateWindowsLaunchSupport(supportInput({platform: 1})), /Invalid launch support input/);
  assert.throws(() => evaluateWindowsLaunchSupport(supportInput({arch: 1})), /Invalid launch support input/);
});

test('H09-05 refused support verdict returns not-acquired without starting an owner', async () => {
  const missing = fileURLToPath(new URL('./__h09_missing_fixture__.cjs', import.meta.url));
  const config = {
    workerEntry: missing, workerArgs: ['ready'], jobModuleEntry: missing,
    startupMs: 5000, cleanupMs: 5000
  };
  const guard = {jobModuleEntry: missing, deadlineMs: 5000};
  let created = 0;
  const refused = Object.freeze({supported: false as const, reason: 'unsupported-windows-build' as const});
  const acquire = createWindowsOwnerAdapter(config, guard, undefined, refused);
  assert.equal(typeof acquire, 'function');
  const controller = new AbortController();
  const handle = Object.freeze({sessionId: 'fixture-h09', generation: 1});
  const context = Object.freeze({
    signal: controller.signal,
    notify() { created++; return true; }
  });
  const result = await acquire(handle, context);
  assert.deepEqual(result, {status: 'not-acquired'});
  assert.equal(created, 0);
  assert.equal(controller.signal.aborted, false);
});

test('H09-06 admitted support verdict keeps the existing aborted-context refusal', async () => {
  const missing = fileURLToPath(new URL('./__h09_missing_fixture__.cjs', import.meta.url));
  const config = {
    workerEntry: missing, workerArgs: ['ready'], jobModuleEntry: missing,
    startupMs: 5000, cleanupMs: 5000
  };
  const guard = {jobModuleEntry: missing, deadlineMs: 5000};
  const admitted = Object.freeze({supported: true as const, windowsBuild: 26200});
  const acquire = createWindowsOwnerAdapter(config, guard, undefined, admitted);
  const controller = new AbortController();
  controller.abort();
  const result = await acquire(Object.freeze({sessionId: 'fixture-h09', generation: 1}),
    Object.freeze({signal: controller.signal, notify() { throw Error('unexpected notification'); }}));
  assert.deepEqual(result, {status: 'not-acquired'});
});
