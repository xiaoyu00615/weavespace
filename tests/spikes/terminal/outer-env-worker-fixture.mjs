// Synthetic inner worker: records which WEAVESPACE_* variables reached it, then
// completes the private channel handshake without shell, files or network.
import {writeFileSync} from 'node:fs';
import {connectChannel} from '../../../packages/terminal-channel/index.ts';
import {decodeChannelEnvironment, TERMINAL_CHANNEL_ENV} from '../../../plugins/terminal/host/windows-owner-protocol.ts';

const reportPath = process.argv[2];
const keys = Object.keys(process.env).filter((key) => /^WEAVESPACE_/i.test(key)).sort();
const spec = decodeChannelEnvironment(process.env[TERMINAL_CHANNEL_ENV]);
if (reportPath) {
  writeFileSync(reportPath, JSON.stringify({
    keys,
    specValid: Boolean(spec),
    tokenLength: spec ? spec.token.length : 0
  }), 'utf8');
}
if (!spec) process.exit(2);
let admitted = false;
let channel;
try {
  channel = await connectChannel({path: spec.pipe, token: spec.token});
} catch {
  process.exit(2);
}
channel.onFault(() => process.exit(0));
channel.onMessage((raw) => {
  if (admitted || !raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 || raw.kind !== 'go') {
    process.exit(3);
  }
  admitted = true;
  channel.send({kind: 'ready'});
});
