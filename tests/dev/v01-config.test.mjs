import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDevArgs, childEnv, externalPath } from '../../tools/dev/v01-config.mjs';

test('development defaults isolate data by worktree and reserve release ports', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'ws-dev-config-'));
  try {
    const a = join(fixture, 'repo-a'), b = join(fixture, 'repo-b'), home = join(fixture, 'home');
    for (const p of [a,b,home]) mkdirSync(p);
    const x = parseDevArgs([], a, home), y = parseDevArgs([], b, home);
    assert.equal(x.mode, 'all');
    assert.equal(x.hostPort, 5197);
    assert.equal(x.shellPort, 5198);
    assert.notEqual(x.store, y.store);
    assert.equal(x.explicitStore, false);
    assert.equal(x.approvalMode,'strict');
    assert.equal(parseDevArgs(['ai','--approval-mode','personal'],a,home).approvalMode,'personal');
    assert.equal(parseDevArgs(['ai-host','--approval-mode','strict'],a,home).approvalMode,'strict');
    assert.throws(()=>parseDevArgs(['all','--approval-mode','personal'],a,home),/only/);
    assert.throws(()=>parseDevArgs(['ai','--approval-mode','unknown'],a,home),/strict or personal/);
    assert.throws(()=>parseDevArgs(['ai','--approval-mode','personal','--approval-mode','strict'],a,home),/duplicate/);
    assert.equal(parseDevArgs(['ai','--project-authorization'],a,home).projectAuthorization,true);
    assert.equal(parseDevArgs(['ai-host','--project-authorization'],a,home).projectAuthorization,true);
    assert.equal(parseDevArgs(['ai'],a,home).projectAuthorization,false);
    assert.throws(()=>parseDevArgs(['all','--project-authorization'],a,home),/only for dev:ai/);
    assert.throws(()=>parseDevArgs(['ai','--project-authorization','--project-authorization'],a,home),/Duplicate/);
    assert.throws(() => parseDevArgs(['all','--host-port','5177'], a, home), /Reserved/);
    assert.throws(() => parseDevArgs(['all','--shell-port','5178'], a, home), /Reserved/);
    assert.throws(() => parseDevArgs(['all','--host-port','5198'], a, home), /must differ/);
    assert.throws(() => parseDevArgs(['all','--host-port','0'], a, home), /Invalid/);
    assert.throws(() => parseDevArgs(['all','--store'], a, home), /incomplete/);
    assert.throws(() => parseDevArgs(['all','--store',home,'--store',home], a, home), /duplicate/);
    assert.throws(() => parseDevArgs(['all','--unknown','x'], a, home), /Unknown/);
    assert.throws(() => externalPath(a, join(a,'data')), /outside/);
    assert.throws(() => externalPath(a, fixture), /outside/);
    const custom = parseDevArgs(['host','--store',join(home,'explicit'),'--host-port','5297'], a, home);
    assert.equal(custom.hostPort, 5297);
    assert.equal(custom.explicitStore, true);
    assert.equal(custom.mode,'host');
    assert.throws(() => parseDevArgs(['shell','--ai-config',join(home,'ai.json')],a,home), /Host only/);
  } finally { rmSync(fixture,{recursive:true,force:true}); }
});

test('child environment ignores ambient AI, NODE_OPTIONS, port and proxy; only Host receives explicit AI config', () => {
  const original = { WS_AI_HOST_CONFIG:'old', NODE_OPTIONS:'--require unwanted', WS_PORT:'5177', WS_API_TARGET:'http://wrong', ws_api_target:'http://wrong-case', ws_ai_host_config:'old-case', OTHER:'keep' };
  const shell = childEnv(original,5297);
  assert.equal(shell.WS_AI_HOST_CONFIG,undefined);
  assert.equal(shell.NODE_OPTIONS,undefined);
  assert.equal(shell.WS_PORT,undefined);
  assert.equal(shell.WS_API_TARGET,'http://127.0.0.1:5297');
  assert.equal(shell.OTHER,'keep');
  assert.equal(shell.ws_api_target,undefined);
  assert.equal(shell.ws_ai_host_config,undefined);
  assert.equal(childEnv(original,5297,'{}').WS_AI_HOST_CONFIG,'{}');
  assert.equal(original.WS_AI_HOST_CONFIG,'old');
});

test('T6-1 development terminal flags are opt-in and validated', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'ws-dev-terminal-config-'));
  try {
    const repo = join(fixture, 'repo'), home = join(fixture, 'home');
    for (const p of [repo, home]) mkdirSync(p);
    const off = parseDevArgs([], repo, home);
    assert.equal(off.terminalEnabled, false);
    assert.equal(off.terminalPort, 5196);
    const on = parseDevArgs(['all', '--terminal'], repo, home);
    assert.equal(on.terminalEnabled, true);
    assert.equal(on.terminalPort, 5196);
    const custom = parseDevArgs(['all', '--terminal', '--terminal-port', '5296'], repo, home);
    assert.equal(custom.terminalEnabled, true);
    assert.equal(custom.terminalPort, 5296);
    assert.equal(parseDevArgs(['preview', '--terminal'], repo, home).terminalEnabled, true);
    assert.throws(() => parseDevArgs(['host', '--terminal'], repo, home), /only for dev/);
    assert.throws(() => parseDevArgs(['shell', '--terminal'], repo, home), /only for dev/);
    assert.throws(() => parseDevArgs(['ai', '--terminal'], repo, home), /only for dev/);
    assert.throws(() => parseDevArgs(['all', '--terminal-port', '5296'], repo, home), /requires --terminal/);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port', '5196', '--terminal-port', '5296'], repo, home), /duplicate/i);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal'], repo, home), /duplicate/i);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port'], repo, home), /incomplete/);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port', '5177'], repo, home), /Reserved/);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port', '5197'], repo, home), /must differ/);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port', '5198'], repo, home), /must differ/);
    assert.throws(() => parseDevArgs(['all', '--terminal', '--terminal-port', '1023'], repo, home), /Invalid/);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

test('T6-1 child env strips ambient terminal origins and only injects trusted values', () => {
  const ambient = { WS_TERMINAL_ORIGIN: 'http://127.0.0.1:5999', ws_terminal_origin: 'old', WS_SHELL_ORIGIN: 'http://127.0.0.1:5998', ws_shell_origin: 'old', OTHER: 'keep' };
  const base = childEnv(ambient, 5297);
  assert.equal(base.WS_TERMINAL_ORIGIN, undefined);
  assert.equal(base.ws_terminal_origin, undefined);
  assert.equal(base.WS_SHELL_ORIGIN, undefined);
  assert.equal(base.ws_shell_origin, undefined);
  assert.equal(base.OTHER, 'keep');
  assert.equal(ambient.WS_TERMINAL_ORIGIN, 'http://127.0.0.1:5999');
  const shell = childEnv(ambient, 5297, undefined, { terminalOrigin: 'http://127.0.0.1:5296', shellOrigin: 'http://127.0.0.1:5298' });
  assert.equal(shell.WS_TERMINAL_ORIGIN, 'http://127.0.0.1:5296');
  assert.equal(shell.WS_SHELL_ORIGIN, 'http://127.0.0.1:5298');
  assert.equal(shell.WS_API_TARGET, 'http://127.0.0.1:5297');
  const terminal = childEnv(ambient, 5297, undefined, { shellOrigin: 'http://127.0.0.1:5298' });
  assert.equal(terminal.WS_TERMINAL_ORIGIN, undefined);
  assert.equal(terminal.WS_SHELL_ORIGIN, 'http://127.0.0.1:5298');
  assert.equal(terminal.WS_API_TARGET, 'http://127.0.0.1:5297');
});
