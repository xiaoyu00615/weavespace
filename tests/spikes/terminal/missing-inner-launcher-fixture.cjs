// Test-only: the Host process loads the real launcher, while the spawned owner
// process sees a launcher whose inner Job creation is unavailable.
'use strict';
const path = require('node:path');
const real = require(path.join(__dirname, '../../../plugins/terminal/native/windows/build/Release/terminal_launcher.node'));
if (typeof process.env.WEAVESPACE_TERMINAL_CHANNEL === 'string') {
  module.exports = {
    supported: true,
    createJob() { throw Error('inner native Job binding unavailable'); },
    launch() { throw Error('inner native Job binding unavailable'); },
    measureCommandLine(options) { return real.measureCommandLine(options); }
  };
} else {
  module.exports = real;
}
