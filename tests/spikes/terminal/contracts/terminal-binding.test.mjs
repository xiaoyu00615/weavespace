import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TERMINAL_PROJECT_HINT_MAX,
  normalizeTerminalProjectHint,
  terminalProjectHash,
  parseTerminalProjectHash
} from '../../../../packages/contracts/terminal-binding.ts';

test('T71-H01 normalizeTerminalProjectHint accepts strict opaque project hints only', () => {
  assert.equal(TERMINAL_PROJECT_HINT_MAX, 128);
  for (const valid of ['project-a', 'project_b.123', 'a'.repeat(128), '项目乙', 'id-with-dash']) {
    assert.equal(normalizeTerminalProjectHint(valid), valid, 'valid hint rejected: ' + valid);
  }
  for (const invalid of [
    '', ' project-a', 'project-a ', 'a'.repeat(129), 'a/b', 'a\\b', 'a:b',
    'a\u0000b', 'a\nb', 'a\u007fb', 42, true, null, undefined, {}, [], ['project-a']
  ]) {
    assert.equal(normalizeTerminalProjectHint(invalid), null, 'invalid hint accepted: ' + JSON.stringify(invalid));
  }
});

test('T71-H02 terminalProjectHash / parseTerminalProjectHash round-trip canonical only', () => {
  assert.equal(terminalProjectHash('project-b'), '#project=project-b');
  assert.equal(terminalProjectHash('a b'), '#project=a%20b');
  assert.equal(terminalProjectHash('项目乙'), '#project=' + encodeURIComponent('项目乙'));
  for (const bad of ['', ' project-a', 'a/b', 'a:b', null, undefined, 7]) {
    assert.equal(terminalProjectHash(bad), '', 'invalid hint produced a fragment: ' + JSON.stringify(bad));
  }
  assert.equal(parseTerminalProjectHash('#project=project-b'), 'project-b');
  assert.equal(parseTerminalProjectHash('#project=a%20b'), 'a b');
  assert.equal(parseTerminalProjectHash('#project=' + encodeURIComponent('项目乙')), '项目乙');
  for (const invalid of [
    '', '#', '#project=', '?project=project-b', '#other=1', '#Project=project-b',
    '#project=project-b&x=1', '#project=x?y=1', '#project=a%2Fb', '#project=a%5Cb',
    '#project=a%3Ab', '#project=%20project', '#project=project%2Db', '#project=%E0%A4%A',
    '#project=a#b', '#project= a', 'project-b', null, undefined, 12
  ]) {
    assert.equal(parseTerminalProjectHash(invalid), null, 'non-canonical hash accepted: ' + JSON.stringify(invalid));
  }
});
