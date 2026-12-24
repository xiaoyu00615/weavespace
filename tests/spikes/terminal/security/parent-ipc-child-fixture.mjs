// T5 gate 4 fixture: real Node IPC child exercising the production Host-side
// parent prompt (approvePersonalInTerminal) without renderer or native dialog.
import {writeFileSync} from 'node:fs';
import {approvePersonalInTerminal} from '../../../../apps/server/src/ai-terminal-approval.ts';

const [mode, out] = process.argv.slice(2);
const modes = new Set(['approve-after-junk', 'abort', 'disconnect', 'no-ipc', 'concurrent']);
if (!out || !modes.has(mode)) process.exit(2);

function save(value) {
  writeFileSync(out, JSON.stringify(value));
}

async function main() {
  if (mode === 'no-ipc') {
    save({mode, outcome: await approvePersonalInTerminal(false, new AbortController().signal)});
    return;
  }
  if (mode === 'abort') {
    const controller = new AbortController();
    const pending = approvePersonalInTerminal(false, controller.signal);
    setTimeout(() => controller.abort(), 150);
    save({mode, outcome: await pending});
    return;
  }
  if (mode === 'disconnect') {
    const pending = approvePersonalInTerminal(false, new AbortController().signal);
    setTimeout(() => { try { process.disconnect(); } catch { /* already closed */ } }, 150);
    save({mode, outcome: await pending});
    return;
  }
  if (mode === 'approve-after-junk') {
    save({mode, outcome: await approvePersonalInTerminal(true, new AbortController().signal)});
    return;
  }
  if (mode === 'concurrent') {
    const first = approvePersonalInTerminal(false, new AbortController().signal);
    const second = approvePersonalInTerminal(true, new AbortController().signal);
    const [a, b] = await Promise.all([first, second]);
    save({mode, first: a, second: b});
  }
}

main().catch(error => {
  save({mode, error: String(error?.stack ?? error)});
  process.exitCode = 1;
});
