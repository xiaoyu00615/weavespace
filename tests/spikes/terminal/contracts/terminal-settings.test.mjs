import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TERMINAL_SETTINGS_LIMITS, TERMINAL_SETTINGS_DEFAULTS, TERMINAL_SETTINGS_FILE_MAX_BYTES,
  TERMINAL_ERROR_MESSAGES, decodeTerminalSettings, decodeTerminalSettingsSaveRequest,
  terminalErrorMessage
} from '../../../../packages/contracts/terminal.ts';

const DEFAULTS = { defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false };
const valid = { ...DEFAULTS, defaultProfileId: 'cmd', followActiveProject: false, fontSize: 16, cursorBlink: true };
const loadWire = () => import('../../../../plugins/terminal/host/terminal-wire.ts');
const loadStore = () => import('../../../../plugins/terminal/host/terminal-settings.ts');

function makeIo(initial = {}) {
  const files = new Map(Object.entries(initial));
  const calls = { read: [], write: [], rename: [], unlink: [] };
  let activeWrites = 0;
  let maxActiveWrites = 0;
  const io = {
    async readFile(path) {
      calls.read.push(path);
      if (!files.has(path)) {
        const error = new Error('missing');
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(path);
    },
    async writeFile(path, data) {
      calls.write.push(path);
      activeWrites++;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      await new Promise((resolve) => setTimeout(resolve, 8));
      files.set(path, String(data));
      activeWrites--;
    },
    async rename(from, to) {
      calls.rename.push([from, to]);
      if (!files.has(from)) {
        const error = new Error('missing tmp');
        error.code = 'ENOENT';
        throw error;
      }
      files.set(to, files.get(from));
      files.delete(from);
    },
    async unlink(path) {
      calls.unlink.push(path);
      files.delete(path);
    }
  };
  return { io, files, calls, maxActiveWrites: () => maxActiveWrites };
}

test('T72-SET-01 settings contract defaults, limits and fixed error copy', async () => {
  assert.deepEqual(TERMINAL_SETTINGS_DEFAULTS, DEFAULTS);
  assert.equal(Object.isFrozen(TERMINAL_SETTINGS_DEFAULTS), true);
  assert.deepEqual(TERMINAL_SETTINGS_LIMITS, { fontSizeMin: 12, fontSizeMax: 20 });
  assert.equal(Object.isFrozen(TERMINAL_SETTINGS_LIMITS), true);
  assert.equal(TERMINAL_SETTINGS_FILE_MAX_BYTES, 512);
  assert.equal(TERMINAL_ERROR_MESSAGES.ERR_TERMINAL_SETTINGS_SAVE_FAILED, '终端设置无法保存，请稍后重试');
  assert.equal(terminalErrorMessage('ERR_TERMINAL_SETTINGS_SAVE_FAILED'), '终端设置无法保存，请稍后重试');
  const { terminalHttpStatus } = await loadWire();
  assert.equal(terminalHttpStatus('ERR_TERMINAL_SETTINGS_SAVE_FAILED'), 503);
});

test('T72-SET-02 save request decoder is exact and strict', () => {
  for (const value of [DEFAULTS, valid, { ...DEFAULTS, fontSize: 12 }, { ...DEFAULTS, fontSize: 20 },
    { ...DEFAULTS, defaultProfileId: 'windows-powershell-5.1' }]) {
    const decoded = decodeTerminalSettingsSaveRequest(value);
    assert.deepEqual(decoded, value);
    assert.equal(Object.isFrozen(decoded), true);
    assert.deepEqual(decodeTerminalSettings(value), value);
  }
  for (const bad of [
    null, undefined, [], 'text', 13, true,
    { ...valid, extra: true },
    { defaultProfileId: null, followActiveProject: true, fontSize: 13 },
    { ...valid, defaultProfileId: 'powershell-7' },
    { ...valid, defaultProfileId: '' },
    { ...valid, defaultProfileId: 1 },
    { ...valid, followActiveProject: 'true' },
    { ...valid, followActiveProject: 1 },
    { ...valid, fontSize: 11 },
    { ...valid, fontSize: 21 },
    { ...valid, fontSize: 13.5 },
    { ...valid, fontSize: '13' },
    { ...valid, fontSize: Number.NaN },
    { ...valid, cursorBlink: 'false' },
    Object.assign(Object.create({ inherited: true }), valid)
  ]) {
    assert.equal(decodeTerminalSettingsSaveRequest(bad), null, 'must reject ' + String(JSON.stringify(bad)));
    assert.equal(decodeTerminalSettings(bad), null);
  }
  let getterReads = 0;
  const withGetter = {
    defaultProfileId: null, followActiveProject: true, fontSize: 13,
    get cursorBlink() { getterReads++; return false; }
  };
  assert.equal(decodeTerminalSettingsSaveRequest(withGetter), null);
  assert.equal(getterReads, 0, 'decoder must not invoke getters');
  const withSymbol = { ...valid, [Symbol('hidden')]: 1 };
  assert.equal(decodeTerminalSettingsSaveRequest(withSymbol), null, 'symbol keys must be rejected');
});

test('T72-SET-03 settings store reads and writes the fixed bounded file', async () => {
  const { createTerminalSettingsStore, TERMINAL_SETTINGS_FILE } = await loadStore();
  assert.equal(TERMINAL_SETTINGS_FILE, 'terminal-preferences-v1.json');
  const dir = mkdtempSync(join(tmpdir(), 'ws-t72-store-'));
  try {
    const store = createTerminalSettingsStore({ storeDir: dir });
    const file = join(dir, TERMINAL_SETTINGS_FILE);
    assert.deepEqual(await store.read(), DEFAULTS, 'missing file must read defaults');
    assert.equal(existsSync(file), false, 'reading must not create the file');
    assert.equal(await store.save(valid), true);
    assert.equal(existsSync(file), true);
    const raw = readFileSync(file, 'utf8');
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 512, 'file must stay within 512 bytes');
    assert.deepEqual(JSON.parse(raw), { version: 1, ...valid });
    assert.deepEqual(Object.keys(JSON.parse(raw)), ['version', 'defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink']);
    assert.deepEqual(await store.read(), valid);
    assert.equal(await store.save({ ...DEFAULTS, fontSize: 12 }), true);
    assert.deepEqual(await store.read(), { ...DEFAULTS, fontSize: 12 });
    assert.deepEqual(readdirSync(dir), [TERMINAL_SETTINGS_FILE], 'no temporary file may remain');
    assert.equal(await store.save({ ...valid, fontSize: 21 }), false, 'invalid settings must not write');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, ...DEFAULTS, fontSize: 12 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T72-SET-04 corrupt, oversized or foreign file falls back to defaults without rewriting', async () => {
  const { createTerminalSettingsStore, TERMINAL_SETTINGS_FILE } = await loadStore();
  const cases = [
    '{not-json',
    JSON.stringify({ version: 2, ...DEFAULTS }),
    JSON.stringify({ version: 1, ...DEFAULTS, extra: true }),
    JSON.stringify({ version: 1, defaultProfileId: null, followActiveProject: true, fontSize: 13 }),
    JSON.stringify({ version: 1, ...DEFAULTS, fontSize: 21 }),
    JSON.stringify({ version: 1, ...DEFAULTS, defaultProfileId: 'powershell-7' }),
    JSON.stringify({ version: 1, ...DEFAULTS, cursorBlink: 'false' }),
    JSON.stringify([DEFAULTS]),
    'x'.repeat(600)
  ];
  for (const content of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'ws-t72-bad-'));
    try {
      const file = join(dir, TERMINAL_SETTINGS_FILE);
      writeFileSync(file, content, 'utf8');
      const store = createTerminalSettingsStore({ storeDir: dir });
      assert.deepEqual(await store.read(), DEFAULTS, 'bad file must fall back to defaults: ' + content.slice(0, 60));
      assert.equal(readFileSync(file, 'utf8'), content, 'reading bad file must not rewrite it');
      assert.equal(statSync(file).size, Buffer.byteLength(content, 'utf8'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('T72-SET-05 concurrent saves are serialized and failures keep the previous file intact', async () => {
  const { createTerminalSettingsStore, TERMINAL_SETTINGS_FILE } = await loadStore();
  const path = 'F:\\trusted-store\\' + TERMINAL_SETTINGS_FILE;
  const mem = makeIo();
  const store = createTerminalSettingsStore({ storeDir: 'F:\\trusted-store', io: mem.io });
  const versions = [12, 14, 16, 18, 20];
  const results = await Promise.all(versions.map((fontSize) => store.save({ ...DEFAULTS, fontSize })));
  assert.deepEqual(results, [true, true, true, true, true]);
  assert.equal(mem.maxActiveWrites(), 1, 'writes must be serialized');
  assert.deepEqual(JSON.parse(mem.files.get(path)), { version: 1, ...DEFAULTS, fontSize: 20 });
  assert.equal(mem.files.has(path + '.tmp'), false);
  assert.deepEqual(await store.read(), { ...DEFAULTS, fontSize: 20 });

  const old = JSON.stringify({ version: 1, ...DEFAULTS, fontSize: 15 });
  const failing = makeIo({ [path]: old });
  failing.io.rename = async (from, to) => {
    failing.calls.rename.push([from, to]);
    throw new Error('rename denied tok-secret-rename');
  };
  const failingStore = createTerminalSettingsStore({ storeDir: 'F:\\trusted-store', io: failing.io });
  assert.equal(await failingStore.save({ ...DEFAULTS, fontSize: 17 }), false);
  assert.notEqual(await failingStore.save({ ...DEFAULTS, fontSize: 17 }), true);
  assert.equal(failing.files.get(path), old, 'failed replace must keep the previous file');
  assert.equal(failing.files.has(path + '.tmp'), false, 'failed save must clean the temp file');
  assert.ok(failing.calls.unlink.includes(path + '.tmp'));

  const unwritable = makeIo({ [path]: old });
  unwritable.io.writeFile = async (target) => {
    unwritable.calls.write.push(target);
    throw new Error('disk full tok-secret-write');
  };
  const unwritableStore = createTerminalSettingsStore({ storeDir: 'F:\\trusted-store', io: unwritable.io });
  assert.equal(await unwritableStore.save({ ...DEFAULTS, fontSize: 18 }), false);
  assert.equal(unwritable.files.get(path), old);
  assert.equal(unwritable.calls.rename.length, 0, 'write failure must not attempt rename');
});

test('T72-SET-06 absent or invalid storeDir uses an in-memory store only', async () => {
  const { createTerminalSettingsStore } = await loadStore();
  for (const options of [{}, { storeDir: '' }, { storeDir: 'relative/store' }, { storeDir: 'C:\\bad\0dir' }]) {
    const io = makeIo();
    const store = createTerminalSettingsStore({ ...options, io });
    assert.deepEqual(await store.read(), DEFAULTS);
    assert.equal(await store.save(valid), true);
    assert.deepEqual(await store.read(), valid);
    assert.equal(io.calls.read.length + io.calls.write.length + io.calls.rename.length + io.calls.unlink.length, 0,
      'memory store must not touch the filesystem');
    const again = createTerminalSettingsStore({ ...options, io });
    assert.deepEqual(await again.read(), DEFAULTS, 'memory store is per-instance and never persists');
  }
});

test('T72-SET-07 stored file never includes terminal data or foreign fields', async () => {
  const { createTerminalSettingsStore, TERMINAL_SETTINGS_FILE } = await loadStore();
  const dir = mkdtempSync(join(tmpdir(), 'ws-t72-clean-'));
  try {
    const store = createTerminalSettingsStore({ storeDir: dir });
    assert.equal(await store.save(valid), true);
    const raw = readFileSync(join(dir, TERMINAL_SETTINGS_FILE), 'utf8');
    for (const forbidden of ['projectId', 'projectLabel', 'command', 'output', 'token', 'cwd', 'root', 'path', 'sessionId']) {
      assert.equal(raw.includes(forbidden), false, 'settings file leaked ' + forbidden);
    }
    assert.equal(/\b(?:console|process\.stdout|process\.stderr)\b/.test(raw), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
