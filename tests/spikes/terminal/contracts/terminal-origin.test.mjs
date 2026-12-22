import assert from 'node:assert/strict';
import { test } from 'node:test';

const load = () => import('../../../../packages/contracts/terminal-origin.ts');

test('T61-P01 parseLoopbackOrigin accepts only exact 127.0.0.1 http origins', async () => {
  const { parseLoopbackOrigin } = await load();
  for (const port of [1024, 5196, 65535]) {
    assert.deepEqual(parseLoopbackOrigin('http://127.0.0.1:' + port), { origin: 'http://127.0.0.1:' + port, port });
  }
  const invalid = [
    undefined, null, 5196, {}, [], '',
    'http://localhost:5196', 'http://[::1]:5196', 'http://127.0.0.2:5196', 'http://0.0.0.0:5196',
    'https://127.0.0.1:5196', 'HTTP://127.0.0.1:5196', 'http://127.0.0.1', 'http://127.0.0.1:',
    'http://127.0.0.1:1023', 'http://127.0.0.1:65536', 'http://127.0.0.1:05196',
    'http://127.0.0.1:5196/', 'http://127.0.0.1:5196/a', 'http://127.0.0.1:5196?x=1', 'http://127.0.0.1:5196#x',
    'http://user@127.0.0.1:5196', ' http://127.0.0.1:5196', 'http://127.0.0.1:5196 ',
    'http://127.0.0.1:5196\n', 'http://127.000.000.001:5196', 'http://127.0.0.1:+5196'
  ];
  for (const raw of invalid) assert.equal(parseLoopbackOrigin(raw), null, JSON.stringify(raw));
});

test('T61-P02 resolveTerminalOrigin rejects the Shell origin and malformed values', async () => {
  const { resolveTerminalOrigin } = await load();
  const shell = 'http://127.0.0.1:5198';
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5196', shell), 'http://127.0.0.1:5196');
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5196/', shell), null);
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5198', shell), null);
  assert.equal(resolveTerminalOrigin('', shell), null);
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5196', 'not-an-origin'), null);
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5196', undefined), null);
  assert.equal(resolveTerminalOrigin('http://127.0.0.1:5196', ''), null);
});

test('T61-P03 terminalSecurityHeaders is the exact frozen header set', async () => {
  const { terminalSecurityHeaders } = await load();
  const shell = 'http://127.0.0.1:5198';
  const headers = terminalSecurityHeaders(shell);
  assert.deepEqual(Object.keys(headers).sort(), [
    'Cache-Control', 'Content-Security-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy',
    'Referrer-Policy', 'X-Content-Type-Options'
  ]);
  assert.equal(headers['Content-Security-Policy'],
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors http://127.0.0.1:5198");
  assert.equal(headers['Cross-Origin-Opener-Policy'], 'same-origin');
  assert.equal(headers['Cross-Origin-Resource-Policy'], 'same-origin');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(headers['X-Frame-Options'], undefined);
  assert.equal(headers['Access-Control-Allow-Origin'], undefined);
  for (const bad of [undefined, '', 'http://localhost:5198', 'http://127.0.0.1:5198/', 'https://127.0.0.1:5198']) {
    assert.throws(() => terminalSecurityHeaders(bad), /Invalid shell origin/);
  }
});

test('T61-P04 shellSecurityHeaders enables only an exact terminal frame-src', async () => {
  const { shellSecurityHeaders } = await load();
  const enabled = shellSecurityHeaders('http://127.0.0.1:5196');
  assert.deepEqual(enabled, {
    'Content-Security-Policy': "frame-ancestors 'none'; frame-src http://127.0.0.1:5196",
    'X-Frame-Options': 'DENY'
  });
  assert.deepEqual(shellSecurityHeaders(undefined), {
    'Content-Security-Policy': "frame-ancestors 'none'; frame-src 'none'",
    'X-Frame-Options': 'DENY'
  });
  assert.deepEqual(shellSecurityHeaders(''), {
    'Content-Security-Policy': "frame-ancestors 'none'; frame-src 'none'",
    'X-Frame-Options': 'DENY'
  });
  for (const bad of ['http://localhost:5196', 'http://127.0.0.1:5196/', '*', 'http://127.0.0.1:5196 http://127.0.0.1:5197']) {
    assert.throws(() => shellSecurityHeaders(bad), /Invalid terminal origin/);
  }
});
