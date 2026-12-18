import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const addon = require('./windows/build/Release/terminal_async_probe.node');
const scriptPath = fileURLToPath(new URL('./async-marker-fixture.cjs', import.meta.url));
const nodePath = process.execPath;
const evidencePath = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'h08-launch-bounds'));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavespace-h08-bounds-'));
const results = [];
const active = new Set();
const watchdog = setTimeout(() => {
  for (const operation of active) addon.cancel(operation.token);
  process.stderr.write('H08-RED-04C watchdog expired\n');
  process.exit(124);
}, 30000);

function makeCase(name) {
  const directory = path.join(tempRoot, name);
  fs.mkdirSync(directory);
  return {
    directory,
    markerPath: path.join(directory, 'marker.json'),
    startedSignalPath: path.join(directory, 'started.signal'),
    createdSignalPath: path.join(directory, 'created.signal')
  };
}

function start(paths, environmentOverride) {
  const options = {
    nodePath,
    scriptPath,
    markerPath: paths.markerPath,
    startedSignalPath: paths.startedSignalPath,
    createdSignalPath: paths.createdSignalPath,
    delayBeforeMs: 0,
    delayAfterCreateMs: 0
  };
  if (environmentOverride) options.environmentOverride = environmentOverride;
  const operation = addon.start(options);
  active.add(operation);
  operation.promise.finally(() => active.delete(operation));
  return operation;
}

async function runCase(name, action) {
  try {
    const details = await action();
    results.push({ name, pass: true, ...details });
  } catch (error) {
    results.push({ name, pass: false, error: error?.stack || String(error) });
    throw error;
  }
}

function exactEnvironment(windIRLength) {
  return {
    SystemRoot: 'C:\\Windows',
    TEMP: 'C:\\Temp',
    TMP: 'C:\\Temp',
    WINDIR: 'W'.repeat(windIRLength),
    WEAVESPACE_H08_SECRET_CANARY: 'H08-SECRET-CANARY-MUST-NOT-COPY'
  };
}

try {
  await fs.promises.mkdir(evidencePath, { recursive: true });

  await runCase('command-line-exact-32767-including-nul', async () => {
    const node = 'C:\\n';
    const script = 'C:\\s';
    const exactMarker = 'C:\\' + 'm'.repeat(32747);
    const exactCharacters = addon.measureCommandLine({
      nodePath: node,
      scriptPath: script,
      markerPath: exactMarker
    });
    assert.equal(exactCharacters, 32767);
    const overMarker = 'C:\\' + 'm'.repeat(32748);
    assert.throws(() => addon.measureCommandLine({
      nodePath: node,
      scriptPath: script,
      markerPath: overMarker
    }), /command line exceeds 32767 UTF-16 characters including NUL/);
    return { exactBoundaryIncludingNul: exactCharacters, oneCharacterOverflowRejected: true };
  });

  await runCase('command-line-overflow-rejected-before-native-queue', async () => {
    const paths = makeCase('command-line-overflow');
    const markerLength = 32759 - nodePath.length - scriptPath.length;
    const fileNameLength = markerLength - paths.directory.length - 1;
    assert.ok(fileNameLength > 0);
    const markerPath = path.join(paths.directory, 'M'.repeat(fileNameLength));
    assert.equal(markerPath.length, markerLength);
    assert.ok(Buffer.byteLength(markerPath, 'utf8') <= 32760);
    assert.throws(() => addon.start({
      nodePath,
      scriptPath,
      markerPath,
      startedSignalPath: paths.startedSignalPath,
      createdSignalPath: paths.createdSignalPath,
      delayBeforeMs: 0,
      delayAfterCreateMs: 0
    }), /command line exceeds 32767 UTF-16 characters including NUL/);
    assert.equal(fs.existsSync(paths.startedSignalPath), false);
    assert.equal(fs.existsSync(paths.createdSignalPath), false);
    assert.equal(fs.existsSync(markerPath), false);
    return { combinedLengthRejectedSynchronously: true, nativeWorkQueued: false, processCreated: false };
  });

  await runCase('environment-exact-32767-and-secret-canary-excluded', async () => {
    const paths = makeCase('environment-exact-boundary');
    const operation = start(paths, exactEnvironment(32711));
    const result = await operation.promise;
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.created, true);
    assert.equal(result.markerWritten, true);
    assert.equal(result.environmentCharacters, 32767);
    const report = JSON.parse(fs.readFileSync(paths.markerPath, 'utf8'));
    assert.equal(report.started, true);
    assert.equal(report.secretCanaryPresent, false);
    const allowed = new Set(['systemroot', 'temp', 'tmp', 'windir']);
    assert.ok(report.environmentKeys.every(key => allowed.has(key.toLowerCase())));
    assert.deepEqual(new Set(report.environmentKeys.map(key => key.toLowerCase())), allowed);
    return {
      environmentBlockCharacters: result.environmentCharacters,
      exactBoundaryAccepted: true,
      secretCanaryCopied: false,
      childEnvironmentKeys: report.environmentKeys
    };
  });

  await runCase('environment-one-character-overflow-rejected-before-create', async () => {
    const paths = makeCase('environment-overflow');
    const operation = start(paths, exactEnvironment(32712));
    const result = await operation.promise;
    assert.equal(result.status, 'failed');
    assert.match(result.error, /environment block exceeds 32767 UTF-16 characters/);
    assert.equal(result.created, false);
    assert.equal(result.markerWritten, false);
    assert.equal(fs.existsSync(paths.startedSignalPath), true);
    assert.equal(fs.existsSync(paths.createdSignalPath), false);
    assert.equal(fs.existsSync(paths.markerPath), false);
    return {
      environmentBlockOverflowRejected: true,
      createProcessCalled: false,
      createdSignalAbsent: true,
      markerAbsent: true
    };
  });

  const summary = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    napiVersion: process.versions.napi,
    osVersion: os.version(),
    commandLineLimitIncludingNul: 32767,
    environmentBlockLimit: 32767,
    cases: results,
    passed: results.filter(item => item.pass).length,
    failed: results.filter(item => !item.pass).length,
    targetOpenedByPid: false,
    targetTerminatedByPid: false,
    nativeHandlesExportedToJs: false
  };
  fs.writeFileSync(path.join(evidencePath, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  process.stdout.write('H08-RED-04C PASS ' + summary.passed + '/' + (summary.passed + summary.failed) + '\n');
} catch (error) {
  const summary = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    napiVersion: process.versions.napi,
    osVersion: os.version(),
    commandLineLimitIncludingNul: 32767,
    environmentBlockLimit: 32767,
    cases: results,
    passed: results.filter(item => item.pass).length,
    failed: results.filter(item => !item.pass).length + 1,
    error: error?.stack || String(error),
    targetOpenedByPid: false,
    targetTerminatedByPid: false,
    nativeHandlesExportedToJs: false
  };
  fs.writeFileSync(path.join(evidencePath, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  process.stderr.write('H08-RED-04C FAIL: ' + (error?.stack || String(error)) + '\n');
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  for (const operation of active) addon.cancel(operation.token);
  await Promise.allSettled([...active].map(operation => operation.promise));
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
