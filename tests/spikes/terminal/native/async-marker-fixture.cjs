'use strict';

const fs = require('node:fs');
const markerPath = process.argv[2];
if (typeof markerPath !== 'string' || markerPath.length === 0) process.exit(21);
fs.writeFileSync(markerPath, 'started', { flag: 'wx' });
