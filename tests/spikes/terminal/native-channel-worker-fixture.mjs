// Synthetic inner worker over the private channel: no shell, user files, commands or network.
import {connectChannel} from '../../../packages/terminal-channel/index.ts';
import {decodeChannelEnvironment, TERMINAL_CHANNEL_ENV} from '../../../plugins/terminal/host/windows-owner-protocol.ts';

const mode = process.argv[2];
if (!['ready', 'early-exit', 'wait', 'bad-ready', 'natural-exit'].includes(mode)) process.exit(2);
const spec = decodeChannelEnvironment(process.env[TERMINAL_CHANNEL_ENV]);
if (!spec) process.exit(2);
if (mode === 'early-exit') process.exit(17);

let admitted = false, ended = false;
let channel;
try {
  channel = await connectChannel({path: spec.pipe, token: spec.token});
} catch {
  process.exit(2);
}
channel.onFault(() => { if (!ended) { ended = true; process.exit(0); } });
channel.onMessage((raw) => {
  if (ended) return;
  if (admitted || !raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 || raw.kind !== 'go') {
    process.exit(3);
  }
  admitted = true;
  if (mode === 'wait') return;
  if (mode === 'bad-ready') {
    channel.send({kind: 'ready', unexpected: true});
    return;
  }
  if (!channel.send({kind: 'ready'})) process.exit(4);
  if (mode === 'natural-exit') {
    setTimeout(async () => {
      try { await channel.flush(1000); } catch { /* closing */ }
      ended = true;
      process.exit(0);
    }, 500);
  }
});
