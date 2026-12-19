// Test-only: the Host process loads the real launcher; the owner process sees a
// launcher whose inner launch always reports a failed membership proof and
// records whether resume was ever called.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const real = require(path.join(__dirname, '../../../plugins/terminal/native/windows/build/Release/terminal_launcher.node'));
const ownerContext = typeof process.env.WEAVESPACE_TERMINAL_CHANNEL === 'string';
if (!ownerContext) {
  module.exports = real;
} else {
  const mark = (name) => {
    try { fs.appendFileSync(path.join(process.cwd(), 'inner-membership-calls.log'), name + '\n'); } catch { /* best effort */ }
  };
  module.exports = {
    supported: true,
    createJob() {
      mark('createJob');
      let closed = false;
      return {
        activeCount() { return 0; },
        terminate() { mark('job.terminate'); return true; },
        close() { if (!closed) { closed = true; mark('job.close'); } }
      };
    },
    launch() {
      mark('launch');
      return {
        inJob() { mark('inJob-false'); return false; },
        resume() { mark('resume'); return true; },
        waitExit() { return {exited: false, exitCode: null}; },
        terminate() { mark('lease.terminate'); return true; },
        close() { mark('lease.close'); }
      };
    },
    measureCommandLine(options) { return real.measureCommandLine(options); }
  };
}
