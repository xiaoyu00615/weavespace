// Synthetic inner owner worker: records whether any WEAVESPACE_* environment
// key crossed into the worker, then follows the private Worker IPC handshake.
// No shell, filesystem reads, network or commands.
'use strict';
const fs = require('node:fs');
if (!process.send) process.exit(2);
const reportPath = process.argv[2];
if (reportPath) {
  const keys = Object.keys(process.env).filter((key) => /^WEAVESPACE_/i.test(key)).sort();
  fs.writeFileSync(reportPath, JSON.stringify({keys}), 'utf8');
}
let admitted = false;
process.once('disconnect', () => process.exit(0));
process.on('message', (message) => {
  if (admitted || !message || typeof message !== 'object' || message.kind !== 'go') process.exit(3);
  admitted = true;
  process.send({kind: 'ready'});
});
