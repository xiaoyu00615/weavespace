// Terminal private channel transport: named pipe + random token handshake +
// length-prefixed JSON frames. No Node private internals, no PID identity checks.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {openChannelServer, connectChannel, TERMINAL_CHANNEL_MAX_FRAME}
  from '../../../../packages/terminal-channel/index.ts';

const pipePath = () => '\\\\.\\pipe\\ws-channel-' + randomBytes(8).toString('hex');
const token = () => randomBytes(32).toString('hex');
const frame = (value) => {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await delay(10); }
  assert.fail('channel observation deadline');
}
async function rawConnect(path, hello) {
  const socket = net.connect(path);
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.write(frame(hello));
  return socket;
}

test('H02-C01 authenticated server and client exchange messages both ways', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    const client = await connectChannel({path, token: secret});
    const serverEnd = await accepted;
    const gotServer = [], gotClient = [];
    serverEnd.onMessage((m) => gotServer.push(m));
    client.onMessage((m) => gotClient.push(m));
    assert.equal(client.send({kind: 'from-client', n: 1}), true);
    await until(() => gotServer.length === 1);
    assert.deepEqual(gotServer[0], {kind: 'from-client', n: 1});
    assert.equal(serverEnd.send({kind: 'from-server', ok: true}), true);
    await until(() => gotClient.length === 1);
    assert.deepEqual(gotClient[0], {kind: 'from-server', ok: true});
    client.close(); serverEnd.close(); server.close();
  } finally { server.close(); }
});

test('H02-C02 wrong token is rejected by the server handshake', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    accepted.then((end) => end.close(), () => {});
    const client = await connectChannel({path, token: token()}).catch(() => null);
    await assert.rejects(accepted, /handshake/i);
    client?.close();
  } finally { server.close(); }
});

test('H02-C03 declared frame above the 256 KiB limit is a protocol fault', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    const socket = await rawConnect(path, {kind: 'terminal-channel-hello', token: secret});
    const end = await accepted;
    const faults = [];
    end.onFault((reason) => faults.push(reason));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(TERMINAL_CHANNEL_MAX_FRAME + 1, 0);
    socket.write(head);
    await until(() => faults.length === 1);
    assert.deepEqual(faults, ['protocol-fault']);
    assert.equal(end.send({kind: 'after-fault'}), false);
    socket.destroy(); server.close();
  } finally { server.close(); }
});

test('H02-C04 invalid JSON and non-object frames are protocol faults', async () => {
  for (const payload of ['not-json', '[1,2,3]', 'null', '42']) {
    const path = pipePath(), secret = token();
    const server = await openChannelServer({path, token: secret});
    try {
      const accepted = server.accept(5000);
      const socket = await rawConnect(path, {kind: 'terminal-channel-hello', token: secret});
      const end = await accepted;
      const faults = [];
      end.onFault((reason) => faults.push(reason));
      socket.write(frame(payload));
      await until(() => faults.length === 1);
      assert.deepEqual(faults, ['protocol-fault'], `payload ${payload}`);
      socket.destroy(); server.close();
    } finally { server.close(); }
  }
});

test('H02-C05 accept times out when no peer connects', async () => {
  const path = pipePath();
  const server = await openChannelServer({path, token: token()});
  try {
    await assert.rejects(server.accept(250), /timeout/i);
  } finally { server.close(); }
});

test('H02-C06 close is idempotent and each end observes one closed event', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    const client = await connectChannel({path, token: secret});
    const serverEnd = await accepted;
    const clientFaults = [], serverFaults = [];
    client.onFault((r) => clientFaults.push(r));
    serverEnd.onFault((r) => serverFaults.push(r));
    client.close(); client.close();
    await until(() => serverFaults.length === 1);
    await until(() => clientFaults.length === 1);
    assert.deepEqual(serverFaults, ['closed']);
    assert.equal(client.send({kind: 'after-close'}), false);
    assert.equal(serverEnd.send({kind: 'after-close'}), false);
    serverEnd.close(); serverEnd.close();
    await delay(30);
    assert.deepEqual(serverFaults, ['closed']);
    assert.deepEqual(clientFaults, ['closed']);
    server.close();
  } finally { server.close(); }
});

test('H02-C07 fragmented frames arrive intact and exact max frame is accepted', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    const socket = await rawConnect(path, {kind: 'terminal-channel-hello', token: secret});
    const end = await accepted;
    const got = [];
    end.onMessage((m) => got.push(m));
    const base = JSON.stringify({kind: 'x', pad: ''}).length;
    const pad = 'a'.repeat(TERMINAL_CHANNEL_MAX_FRAME - base);
    const bytes = frame({kind: 'x', pad});
    assert.equal(bytes.length - 4, TERMINAL_CHANNEL_MAX_FRAME);
    socket.write(bytes.subarray(0, 7));
    await delay(20);
    socket.write(bytes.subarray(7, 1024));
    await delay(20);
    socket.write(bytes.subarray(1024));
    await until(() => got.length === 1);
    assert.equal(got[0].pad.length, pad.length);
    socket.destroy(); server.close();
  } finally { server.close(); }
});

test('H02-C09 flush waits until queued frames are written and rejects once closed', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  let client, end;
  try {
    const accepted = server.accept(5000);
    client = await connectChannel({path, token: secret}).catch(() => null);
    if (!client) { accepted.catch(() => {}); assert.fail('client connect failed'); }
    end = await accepted;
    const got = [];
    end.onMessage((m) => got.push(m));
    assert.equal(typeof client.flush, 'function', 'channel exposes bounded flush');
    await client.flush(2000);
    for (let i = 0; i < 5; i++) assert.equal(client.send({ kind: 'seq', i }), true);
    await client.flush(2000);
    await until(() => got.length === 5);
    assert.deepEqual(got.map((m) => m.i), [0, 1, 2, 3, 4]);
    client.close();
    await assert.rejects(() => client.flush(100), /closed/i);
    await assert.rejects(() => end.flush(0), /timeout/i);
  } finally {
    client?.close(); end?.close(); server.close();
  }
});

test('H02-C08 sender refuses an oversized frame and malformed options', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  try {
    const accepted = server.accept(5000);
    const client = await connectChannel({path, token: secret});
    const end = await accepted;
    const base = JSON.stringify({kind: 'x', pad: ''}).length;
    assert.throws(() => client.send({kind: 'x', pad: 'a'.repeat(TERMINAL_CHANNEL_MAX_FRAME - base + 1)}), /256|frame/i);
    await assert.rejects(openChannelServer({path: pipePath(), token: 'short'}), /token/i);
    await assert.rejects(openChannelServer({path: pipePath(), token: secret, extra: 1}), /options/i);
    client.close(); end.close(); server.close();
  } finally { server.close(); }
});

test('H02-C10 send accepts frames beyond socket high-water mark, returns true and flush delivers all', async () => {
  const path = pipePath(), secret = token();
  const server = await openChannelServer({path, token: secret});
  let client, end;
  try {
    const accepted = server.accept(5000);
    client = await connectChannel({path, token: secret});
    end = await accepted;
    const got = [];
    end.onMessage((m) => got.push(m));
    const pad = 'a'.repeat(8000);
    const replies = [];
    for (let i = 0; i < 8; i++) replies.push(client.send({kind: 'burst', i, pad}));
    assert.deepEqual(replies, [true, true, true, true, true, true, true, true]);
    await client.flush(5000);
    await until(() => got.length === 8);
    assert.deepEqual(got.map((m) => m.i), [0, 1, 2, 3, 4, 5, 6, 7]);
  } finally {
    client?.close(); end?.close(); server.close();
  }
});
