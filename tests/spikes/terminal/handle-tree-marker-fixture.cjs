// Fixed inert process-tree fixture for TERMINAL H08 crash cleanup.
// The root starts exactly one same-script Node child; neither runs a shell,
// accepts commands, accesses projects, or uses the network.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function requireMarker(value) {
  if (!value || !path.isAbsolute(value)) process.exit(2);
  return value;
}

function keepAlive(marker) {
  fs.writeFileSync(marker, 'started\n', { flag: 'wx' });
  setInterval(() => {
    try {
      fs.appendFileSync(marker, 'tick\n');
    } catch {
      process.exit(21);
    }
  }, 100);
}

const args = process.argv.slice(2);
if (args.length === 3 && args[2] === 'root') {
  const rootMarker = requireMarker(args[0]);
  const childMarker = requireMarker(args[1]);
  if (rootMarker.toLowerCase() === childMarker.toLowerCase()) process.exit(2);
  keepAlive(rootMarker);
  const child = spawn(process.execPath, [__filename, childMarker, 'leaf'], {
    // A Windows child sharing the worker's console can be torn down with that
    // console when the worker is force-terminated. Give the inert descendant
    // its own process group/console so this test isolates Job containment from
    // console lifetime. It still inherits both non-breakaway Job memberships.
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
  child.on('error', () => process.exit(20));
} else if (args.length === 2 && args[1] === 'leaf') {
  keepAlive(requireMarker(args[0]));
} else {
  process.exit(2);
}
