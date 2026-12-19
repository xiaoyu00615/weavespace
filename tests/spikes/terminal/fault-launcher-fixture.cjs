// Test-only fault injection on the native launcher facade. Real native Job and
// launch binding are always used; faults only wrap the owner's inner Job lease
// (detected by the private channel environment present in the owner process).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const real = require(path.join(__dirname, '../../../plugins/terminal/native/windows/build/Release/terminal_launcher.node'));
const ownerContext = typeof process.env.WEAVESPACE_TERMINAL_CHANNEL === 'string';
let mode = null;
if (ownerContext) {
  try {
    mode = fs.readFileSync(path.join(process.cwd(), 'fault-mode.txt'), 'utf8');
  } catch {
    mode = null;
  }
  if (mode !== null && !['blocked-close', 'blocked-host-crash', 'close-proof-failure'].includes(mode)) {
    throw Error('invalid fixture fault');
  }
}
function evidence(kind) {
  const file = path.join(process.cwd(), 'native-fault.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify({
    mode, kind, ownerPid: process.pid, enteredAt: Date.now(),
    ...(kind === 'terminate-block' ? {stallMs: 60000} : {})
  }));
  fs.renameSync(file + '.tmp', file);
}
const rawOf = new WeakMap();
function wrapJob(raw) {
  const wrapped = {
    activeCount() { return raw.activeCount(); },
    terminate(code) {
      if (mode === 'blocked-close' || mode === 'blocked-host-crash') {
        evidence('terminate-block');
        // Finite synchronous stall emulates a native call that cannot dispatch JS.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
        fs.writeFileSync(path.join(process.cwd(), 'stall-returned.json'),
          JSON.stringify({ownerPid: process.pid, returnedAt: Date.now()}));
      }
      return raw.terminate(code);
    },
    close() {
      raw.close();
      if (mode === 'close-proof-failure') {
        evidence('close-proof-failure');
        throw Error('fixture lost close proof after native close');
      }
    }
  };
  rawOf.set(wrapped, raw);
  return wrapped;
}
module.exports = {
  supported: true,
  createJob() { return wrapJob(real.createJob()); },
  launch(options) {
    const rawJobs = (options.jobs || []).map((job) => {
      const raw = rawOf.get(job);
      if (!raw) throw Error('job is not an instrumented Job lease');
      return raw;
    });
    const out = {...options};
    if (options.jobs) out.jobs = rawJobs;
    const rawLease = real.launch(out);
    return {
      inJob(job) {
        const raw = rawOf.get(job);
        if (!raw) throw Error('inJob argument is not an instrumented Job lease');
        return rawLease.inJob(raw);
      },
      resume() { return rawLease.resume(); },
      waitExit(timeoutMs) { return rawLease.waitExit(timeoutMs); },
      terminate(code) { return rawLease.terminate(code); },
      close() { rawLease.close(); }
    };
  },
  measureCommandLine(options) { return real.measureCommandLine(options); }
};
