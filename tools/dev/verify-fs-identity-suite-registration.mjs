import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const runner = await readFile('tests/run-all.ts', 'utf8');
const suites = new Set(await readdir('tests/suites'));
const required = [
  '143-fs-identity-cutover-red.test.ts',
  '145-fs-identity-host-compat.test.ts',
  '146-fs-identity-host-migration.test.ts',
  '147-fs-identity-store-compat.test.ts',
];
assert.match(runner, /readdir\\(suitesDir\\)/);
assert.match(runner, /name\\.endsWith\\('\\.test\\.ts'\\)/);
for (const name of required) assert.ok(suites.has(name), 'P0 auto-discovery missing ' + name);
console.log(JSON.stringify({ runner: 'tests/run-all.ts', discovery: 'all *.test.ts in tests/suites', required, status: 'PASS' }));
