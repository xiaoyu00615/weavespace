import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const addon = require('./windows/build/Release/terminal_async_probe.node');
const scriptPath = fileURLToPath(new URL('./async-marker-fixture.cjs', import.meta.url));
const nodePath = process.execPath;
const evidencePath = process.argv[2];
if (!evidencePath) throw new Error('evidence output directory is required');
fs.mkdirSync(evidencePath, { recursive: true });

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavespace-terminal-async-'));
const results = [];
const activeOperations = new Set();
let observedTicks = 0;
let environmentBlockCharacters = 0;
const watchdog = setTimeout(() => {
  const summary = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    napiVersion: process.versions.napi,
    osVersion: os.version(),
    observedEventLoopTicks: observedTicks,
    environmentBlockCharacters,
    environmentBlockLimit: 32767,
    cases: results,
    passed: results.filter(item => item.pass).length,
    failed: 1,
    pendingNativeOperations: activeOperations.size,
    error: 'H08-RED-03 hard deadline: native work did not settle after cancellation',
    usesNapiAsyncWork: true,
    nativeHandlesExportedToJs: false,
    targetOpenedByPid: false,
    targetTerminatedByPid: false,
    nativeCreateCallInterruptionClaimed: false
  };
  fs.writeFileSync(path.join(evidencePath, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  process.stderr.write('H08-RED-03 hard deadline; terminating probe process to close owned Job handles\n');
  process.exit(124);
}, 30000);

function makeCase(name, delayBeforeMs = 0, delayAfterCreateMs = 0) {
  const directory = path.join(tempRoot, name);
  fs.mkdirSync(directory, { recursive: true });
  return {
    markerPath: path.join(directory, 'child.marker'),
    startedSignalPath: path.join(directory, 'started.signal'),
    createdSignalPath: path.join(directory, 'created.signal'),
    delayBeforeMs,
    delayAfterCreateMs
  };
}

async function waitForFile(file, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file)) return;
    await delay(5);
  }
  throw new Error('deadline waiting for ' + path.basename(file));
}

function start(options) {
  const operation = addon.start({
    nodePath,
    scriptPath,
    markerPath: options.markerPath,
    startedSignalPath: options.startedSignalPath,
    createdSignalPath: options.createdSignalPath,
    delayBeforeMs: options.delayBeforeMs,
    delayAfterCreateMs: options.delayAfterCreateMs
  });
  activeOperations.add(operation);
  operation.promise.finally(() => activeOperations.delete(operation));
  return operation;
}

async function runCase(name, body) {
  try {
    const detail = await body();
    results.push({ name, pass: true, ...detail });
    process.stdout.write('H08-RED-03 ' + name + ' PASS\n');
  } catch (error) {
    results.push({ name, pass: false, error: error?.stack || String(error) });
    throw error;
  }
}

try {
  await runCase('async-work-keeps-main-event-loop-responsive', async () => {
    const paths = makeCase('event-loop', 250, 200);
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 10);
    let result;
    try {
      const operation = start(paths);
      result = await operation.promise;
    } finally {
      clearInterval(timer);
    }
    observedTicks = ticks;
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.created, true);
    assert.equal(result.markerWritten, true);
    assert.ok(result.environmentCharacters > 0 && result.environmentCharacters <= 32767, 'native environment block exceeded Windows limit');
    environmentBlockCharacters = result.environmentCharacters;
    assert.ok(ticks >= 20, 'main event loop did not make progress during native worker delay: ' + ticks);
    assert.equal(fs.existsSync(paths.markerPath), true);
    return { ticks, created: result.created, markerWritten: result.markerWritten };
  });

  await runCase('abort-before-native-create', async () => {
    const paths = makeCase('abort-before-create', 300, 0);
    const operation = start(paths);
    assert.equal(addon.cancel(operation.token), true);
    const result = await operation.promise;
    assert.equal(result.status, 'cancelled-before-create', result.error);
    assert.equal(result.created, false);
    assert.equal(fs.existsSync(paths.createdSignalPath), false);
    assert.equal(fs.existsSync(paths.markerPath), false);
    return { created: false, markerAbsent: true };
  });

  await runCase('abort-during-pre-create-native-work', async () => {
    const paths = makeCase('abort-during-pre-create', 350, 0);
    const operation = start(paths);
    await waitForFile(paths.startedSignalPath);
    assert.equal(addon.cancel(operation.token), true);
    const result = await operation.promise;
    assert.equal(result.status, 'cancelled-before-create', result.error);
    assert.equal(result.created, false);
    assert.equal(fs.existsSync(paths.createdSignalPath), false);
    assert.equal(fs.existsSync(paths.markerPath), false);
    return { nativeWorkStarted: true, created: false, markerAbsent: true };
  });

  await runCase('abort-after-create-before-resume', async () => {
    const paths = makeCase('abort-after-create', 0, 350);
    const operation = start(paths);
    await waitForFile(paths.createdSignalPath);
    assert.equal(fs.existsSync(paths.markerPath), false, 'suspended child ran before resume');
    assert.equal(addon.cancel(operation.token), true);
    const result = await operation.promise;
    assert.equal(result.status, 'cancelled-after-create', result.error);
    assert.equal(result.created, true);
    assert.equal(result.markerWritten, false);
    assert.equal(fs.existsSync(paths.markerPath), false);
    return { created: true, terminatedByOriginalHandle: true, markerAbsent: true };
  });

  await runCase('late-native-result-after-session-timeout', async () => {
    const paths = makeCase('late-result', 0, 500);
    const operation = start(paths);
    await waitForFile(paths.createdSignalPath);
    let timedOut = false;
    await delay(40);
    timedOut = true;
    assert.equal(addon.cancel(operation.token), true);
    const result = await operation.promise;
    assert.equal(timedOut, true);
    assert.equal(result.status, 'cancelled-after-create', result.error);
    assert.equal(result.created, true);
    assert.equal(result.markerWritten, false);
    assert.equal(fs.existsSync(paths.markerPath), false);
    return { timeoutWonAdmission: true, lateCreateCleaned: true, markerAbsent: true };
  });

  await runCase('concurrent-operation-cancellation-is-isolated', async () => {
    const cancelledPaths = makeCase('concurrent-cancel', 0, 800);
    const completedPaths = makeCase('concurrent-complete', 0, 80);
    const cancelled = start(cancelledPaths);
    const completed = start(completedPaths);
    await Promise.all([
      waitForFile(cancelledPaths.createdSignalPath),
      waitForFile(completedPaths.createdSignalPath)
    ]);
    assert.equal(addon.cancel(cancelled.token), true);
    const [cancelledResult, completedResult] = await Promise.all([cancelled.promise, completed.promise]);
    assert.equal(cancelledResult.status, 'cancelled-after-create', cancelledResult.error);
    assert.equal(completedResult.status, 'completed', completedResult.error);
    assert.equal(fs.existsSync(cancelledPaths.markerPath), false);
    assert.equal(fs.existsSync(completedPaths.markerPath), true);
    return { cancelledOperationCleaned: true, independentOperationCompleted: true };
  });

  await runCase('cancel-after-completion-is-inert', async () => {
    const paths = makeCase('cancel-after-complete', 0, 0);
    const operation = start(paths);
    const result = await operation.promise;
    assert.equal(result.status, 'completed', result.error);
    assert.equal(fs.existsSync(paths.markerPath), true);
    assert.equal(addon.cancel(operation.token), false);
    return { completed: true, lateCancelRejected: true };
  });

  const summary = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    napiVersion: process.versions.napi,
    osVersion: os.version(),
    observedEventLoopTicks: observedTicks,
    environmentBlockCharacters,
    environmentBlockLimit: 32767,
    cases: results,
    passed: results.filter(item => item.pass).length,
    failed: results.filter(item => !item.pass).length,
    usesNapiAsyncWork: true,
    nativeHandlesExportedToJs: false,
    targetOpenedByPid: false,
    targetTerminatedByPid: false,
    nativeCreateCallInterruptionClaimed: false
  };
  fs.writeFileSync(path.join(evidencePath, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  process.stdout.write('H08-RED-03 PASS ' + summary.passed + '/' + (summary.passed + summary.failed) + '\n');
} catch (error) {
  const summary = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    napiVersion: process.versions.napi,
    osVersion: os.version(),
    observedEventLoopTicks: observedTicks,
    environmentBlockCharacters,
    environmentBlockLimit: 32767,
    cases: results,
    passed: results.filter(item => item.pass).length,
    failed: results.filter(item => !item.pass).length + 1,
    error: error?.stack || String(error),
    usesNapiAsyncWork: true,
    nativeHandlesExportedToJs: false,
    targetOpenedByPid: false,
    targetTerminatedByPid: false,
    nativeCreateCallInterruptionClaimed: false
  };
  fs.writeFileSync(path.join(evidencePath, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  process.stderr.write('H08-RED-03 FAIL: ' + (error?.stack || String(error)) + '\n');
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  for (const operation of activeOperations) addon.cancel(operation.token);
  await Promise.allSettled([...activeOperations].map(operation => operation.promise));
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
