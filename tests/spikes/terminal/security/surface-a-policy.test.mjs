// T5 门禁 5 / G-TERM 方案 A：不依赖浏览器的策略负对照。
// 验证最小策略夹具自身无法被"降级"成同源共享、宽泛 frame 许可、通用 message 桥或
// 跨 origin 凭据复用；这些是后续 04 生产实现必须满足的负对照基线，不是生产实现本身。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createSurfaceAFixture} from './surface-a-fixture.mjs';

function request(url, {method = 'GET', headers = {}, body} = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers
    }, res => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: raw}));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function withFixture(fn) {
  const fixture = await createSurfaceAFixture();
  try { await fn(fixture); } finally { await fixture.close(); }
}

function postWrite(fixture, {origin, token, capability, bytes = 'terminal-byte', site = 'same-origin'}) {
  const headers = {
    'Content-Type': 'application/json',
    'x-surface-token': token,
    'Sec-Fetch-Site': site
  };
  if (origin !== undefined) headers.Origin = origin;
  return request(fixture.terminalOrigin + '/write', {
    method: 'POST',
    headers,
    body: JSON.stringify({project: 'fixture-project', capability, bytes})
  });
}

test('T5G5-A01 terminal frame policy is an exact allowlist for the trusted Shell origin only', async () => {
  await withFixture(async fixture => {
    const terminal = await request(fixture.terminalOrigin + '/');
    assert.equal(terminal.status, 200);
    const csp = terminal.headers['content-security-policy'];
    assert.equal(csp,
      "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors " + fixture.shellOrigin +
      "; base-uri 'none'; form-action 'none'");
    assert.match(csp, new RegExp('frame-ancestors ' + fixture.shellOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(;|$)'));
    assert.doesNotMatch(csp, /frame-ancestors[^;]*\*/);
    assert.equal(terminal.headers['x-frame-options'], undefined, 'XFO DENY would block the trusted Shell Dock');
    assert.equal(terminal.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(terminal.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(terminal.headers['x-content-type-options'], 'nosniff');
    assert.equal(terminal.headers['access-control-allow-origin'], undefined);
    assert.equal(fixture.events.filter(e => e.path === '/' && e.server === 'terminal').length, 1);
  });
});

test('T5G5-A02 terminal bootstrap only answers same-origin requests and never grants CORS', async () => {
  await withFixture(async fixture => {
    const host = new URL(fixture.terminalOrigin).host;
    const ok = await request(fixture.terminalOrigin + '/bootstrap', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).token, fixture.terminalToken);
    assert.equal(ok.headers['access-control-allow-origin'], undefined);
    for (const headers of [
      {'Sec-Fetch-Site': 'same-site', Origin: fixture.shellOrigin},
      {'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example'},
      {'Sec-Fetch-Site': 'none'},
      {}
    ]) {
      const denied = await request(fixture.terminalOrigin + '/bootstrap', {headers});
      assert.equal(denied.status, 403, JSON.stringify(headers));
      assert.ok(!denied.body.includes(fixture.terminalToken));
    }
    const wrongHost = await request(fixture.terminalOrigin + '/bootstrap', {headers: {Host: 'evil.example'}});
    assert.equal(wrongHost.status, 403);
    const deniedEvents = fixture.events.filter(e => e.path === '/bootstrap' && e.accepted === false);
    assert.equal(deniedEvents.length, 5);
    assert.ok(deniedEvents.every(e => e.server === 'terminal'));
    assert.ok(fixture.events.some(e => e.path === '/bootstrap' && e.site === 'same-site' && e.accepted === false));
    assert.equal(fixture.events.some(e => e.path === '/bootstrap' && e.origin === 'https://evil.example'), true);
    assert.equal(fixture.writes, 0);
  });
});

test('T5G5-A03 one-time approval, terminal-origin-only create/write, and rejected replay', async () => {
  await withFixture(async fixture => {
    const token = fixture.terminalToken;
    const create = body => request(fixture.terminalOrigin + '/create', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-surface-token': token, Origin: fixture.terminalOrigin, 'Sec-Fetch-Site': 'same-origin'},
      body: JSON.stringify(body)
    });
    assert.equal((await create({project: 'fixture-project'})).status, 403, 'no trusted approval yet');
    fixture.approve('fixture-project', -1);
    assert.equal((await create({project: 'fixture-project'})).status, 403, 'expired approval');
    fixture.approve('fixture-project');
    assert.equal((await create({project: 'other-project'})).status, 403, 'approval bound to one project');
    const accepted = await create({project: 'fixture-project'});
    assert.equal(accepted.status, 200);
    const capability = JSON.parse(accepted.body).capability;
    assert.equal(typeof capability, 'string');
    assert.equal(fixture.created, 1);
    assert.equal((await create({project: 'fixture-project'})).status, 403, 'approval replay must fail');
    assert.equal(fixture.created, 1);

    const written = await postWrite(fixture, {origin: fixture.terminalOrigin, token, capability});
    assert.equal(written.status, 200);
    assert.equal(fixture.writes, 1);
    assert.equal(toolBytes(fixture), 1);
  });
});

function toolBytes(fixture) {
  return fixture.events.filter(e => e.path === '/write' && e.accepted === true).length;
}

test('T5G5-A04 cross-origin Shell cannot write even when given the terminal token and capability', async () => {
  await withFixture(async fixture => {
    fixture.approve('fixture-project');
    const token = fixture.terminalToken;
    const created = await request(fixture.terminalOrigin + '/create', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-surface-token': token, Origin: fixture.terminalOrigin, 'Sec-Fetch-Site': 'same-origin'},
      body: JSON.stringify({project: 'fixture-project'})
    });
    assert.equal(created.status, 200);
    const capability = JSON.parse(created.body).capability;

    const cases = [
      {origin: fixture.shellOrigin, site: 'same-site'},
      {origin: fixture.shellOrigin, site: 'same-origin'},
      {origin: 'null', site: 'cross-site'},
      {origin: undefined, site: 'same-origin'},
      {origin: fixture.terminalOrigin, site: 'same-site'}
    ];
    for (const c of cases) {
      const res = await postWrite(fixture, {origin: c.origin, site: c.site, token, capability});
      assert.equal(res.status, 403, JSON.stringify(c));
    }
    assert.equal((await postWrite(fixture, {origin: fixture.terminalOrigin, token: 'wrong-token', capability})).status, 403);
    assert.equal((await postWrite(fixture, {origin: fixture.terminalOrigin, token, capability: 'wrong-capability'})).status, 403);
    assert.equal((await postWrite(fixture, {origin: fixture.terminalOrigin, token, capability, bytes: 'pwn-byte'})).status, 403);
    assert.equal(fixture.writes, 0);
    assert.equal(fixture.events.filter(e => e.path === '/write' && e.accepted === false).length, cases.length + 3);
    assert.equal(fixture.events.filter(e => e.path === '/write' && e.origin === fixture.shellOrigin && e.accepted === true).length, 0);

    const positive = await postWrite(fixture, {origin: fixture.terminalOrigin, token, capability});
    assert.equal(positive.status, 200);
    assert.equal(fixture.writes, 1);
  });
});

test('T5G5-A05 Shell assets carry no terminal secret and terminal script installs no message bridge', async () => {
  await withFixture(async fixture => {
    const shellHtml = await request(fixture.shellOrigin + '/');
    const shellJs = await request(fixture.shellOrigin + '/shell-client.js');
    assert.equal(shellHtml.status, 200);
    assert.equal(shellJs.status, 200);
    for (const asset of [shellHtml.body, shellJs.body]) {
      assert.ok(!asset.includes(fixture.terminalToken));
      assert.ok(!asset.includes('terminal-byte'));
      assert.ok(!asset.includes('x-surface-token'));
    }
    const terminalHtml = await request(fixture.terminalOrigin + '/');
    const terminalJs = await request(fixture.terminalOrigin + '/terminal-client.js', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.equal(terminalJs.status, 200);
    assert.ok(!terminalHtml.body.includes(fixture.terminalToken));
    assert.ok(!terminalJs.body.includes(fixture.terminalToken));
    assert.ok(!terminalHtml.body.includes('postMessage'));
    assert.doesNotMatch(terminalJs.body, /addEventListener\(\s*['"]message['"]|onmessage\s*=|postMessage\s*\(/);
    const shellCsp = shellHtml.headers['content-security-policy'];
    assert.equal(shellCsp,
      "default-src 'none'; script-src 'self'; connect-src 'self' " + fixture.terminalOrigin +
      "; frame-src " + fixture.terminalOrigin +
      "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    assert.equal(shellHtml.headers['x-frame-options'], 'DENY');
    assert.equal(shellHtml.headers['access-control-allow-origin'], undefined);
  });
});
