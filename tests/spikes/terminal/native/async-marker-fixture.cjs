'use strict';

const fs = require('node:fs');

const markerPath = process.argv[2];
if (!markerPath) process.exit(2);

const environmentKeys = Object.keys(process.env).sort((a, b) =>
  a.toLowerCase().localeCompare(b.toLowerCase())
);
const report = {
  started: true,
  environmentKeys,
  secretCanaryPresent: Object.prototype.hasOwnProperty.call(process.env, 'WEAVESPACE_H08_SECRET_CANARY')
};

fs.writeFileSync(markerPath, JSON.stringify(report), { flag: 'wx' });
