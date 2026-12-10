import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./source-inventory.mjs', import.meta.url));
function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ws-inventory-'));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  try {
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    for (const dir of ['apps/server', 'packages/storage', 'tests', 'tools']) mkdirSync(join(root, dir), { recursive: true });
    const source = '// identity comment\nconst identity = "中文";\nconst inode = s.ino;\n';
    writeFileSync(join(root, 'apps/server/文件.ts'), source);
    writeFileSync(join(root, 'packages/storage/same.ts'), source);
    writeFileSync(join(root, 'tests/test.ts'), 'const expectedIdentity = "x";\n');
    writeFileSync(join(root, 'tools/scan.mjs'), 'const n = s.dev;\n');
    writeFileSync(join(root, 'package.json'), '{}\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline');
    const ref = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'apps/server/文件.ts'), 'dirty working tree\n');
    writeFileSync(join(root, 'apps/server/untracked.ts'), 'const identity = 123;');
    fn({ root, ref, source, git });
  } finally { rmSync(root, { recursive: true, force: true }); }
}
function scan(root, ref, scope = 'production') {
  return spawnSync(process.execPath, [script, '--repo', root, '--ref', ref, '--scope', scope], { encoding: 'utf8' });
}

test('fixed commit, identical blobs, unicode paths, and dirty/untracked exclusion', () => fixture(({ root, ref, source, git }) => {
  const run = scan(root, ref);
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.commit, ref);
  assert.equal(report.tree, git('rev-parse', `${ref}^{tree}`));
  assert.equal(report.scanned, 2);
  assert.deepEqual(report.skipped, []);
  assert.deepEqual(report.files.map(f => f.path), ['apps/server/文件.ts', 'packages/storage/same.ts']);
  assert.equal(report.files[0].blob, report.files[1].blob);
  for (const f of report.files) {
    assert.equal(f.sha256, createHash('sha256').update(source).digest('hex'));
    assert.deepEqual(f.hitLines, [2, 3]);
  }
  assert.equal(git('status', '--porcelain').split('\n').length, 2);
}));

test('extended scope includes tests, tools and root configuration', () => fixture(({ root, ref }) => {
  const run = scan(root, ref, 'extended');
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.scanned, 5);
  assert.deepEqual(report.files.find(f => f.path === 'tests/test.ts').hitLines, [1]);
  assert.deepEqual(report.files.find(f => f.path === 'tools/scan.mjs').hitLines, [1]);
}));

test('reject mutable ref names and missing commits with nonzero exit', () => fixture(({ root }) => {
  assert.equal(scan(root, 'HEAD').status, 1);
  assert.equal(scan(root, '0'.repeat(40)).status, 1);
}));
