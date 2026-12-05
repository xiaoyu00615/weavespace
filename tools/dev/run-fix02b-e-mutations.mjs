import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const sourcePath = 'packages/storage/local-provider.ts';
const suitePath = 'tests/suites/143-fs-identity-cutover-red.test.ts';
const original = readFileSync(sourcePath);
const originalText = original.toString('utf8');
const originalSha = sha256(original);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function runSuite(logPath) {
  const child = spawnSync(process.execPath, ['--test', '--test-timeout=30000', suitePath], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${child.stdout ?? ''}${child.stderr ?? ''}`;
  writeFileSync(logPath, output, 'utf8');
  return { status: child.status, signal: child.signal, error: child.error?.message, output };
}

function assertFullGreen(result, label) {
  assert.equal(result.error, undefined, `${label}: process spawn failed`);
  assert.equal(result.signal, null, `${label}: process was signalled`);
  assert.equal(result.status, 0, `${label}: baseline suite must exit 0`);
  assert.match(result.output, /^# tests 25\s*$/m, `${label}: expected 25 tests`);
  assert.match(result.output, /^# pass 25\s*$/m, `${label}: expected 25 passes`);
  assert.match(result.output, /^# fail 0\s*$/m, `${label}: expected zero failures`);
  assert.match(result.output, /^# skipped 0\s*$/m, `${label}: no skips allowed`);
  assert.match(result.output, /^# todo 0\s*$/m, `${label}: no TODOs allowed`);
}

function assertOnlyTargetKilled(result, label, targetName) {
  assert.equal(result.error, undefined, `${label}: process spawn failed`);
  assert.equal(result.signal, null, `${label}: process was signalled`);
  assert.equal(result.status, 1, `${label}: mutant must exit 1`);
  assert.match(result.output, /^# tests 25\s*$/m, `${label}: expected all 25 tests to execute`);
  assert.match(result.output, /^# pass 24\s*$/m, `${label}: expected 24 unaffected tests to pass`);
  assert.match(result.output, /^# fail 1\s*$/m, `${label}: expected exactly one failure`);
  assert.match(result.output, /^# skipped 0\s*$/m, `${label}: no skips allowed`);
  assert.match(result.output, /^# todo 0\s*$/m, `${label}: no TODOs allowed`);
  const failed = [...result.output.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(failed, [targetName], `${label}: only the intended assertion may fail`);
  assert.match(result.output, /actual: 'MOVED'/, `${label}: wrong object must be moved under the lossy mutant`);
}

function restoreAndVerify(label) {
  writeFileSync(sourcePath, original);
  const restored = readFileSync(sourcePath);
  assert.ok(restored.equals(original), `${label}: restored source bytes differ`);
  assert.equal(sha256(restored), originalSha, `${label}: restored source SHA256 differs`);
  const diff = spawnSync('git', ['diff', '--exit-code', '--', sourcePath], { encoding: 'utf8' });
  assert.equal(diff.status, 0, `${label}: tracked production diff remains after restoration: ${diff.stdout}${diff.stderr}`);
  const staged = spawnSync('git', ['diff', '--cached', '--exit-code', '--', sourcePath], { encoding: 'utf8' });
  assert.equal(staged.status, 0, `${label}: staged production diff remains after restoration`);
  const status = spawnSync('git', ['status', '--porcelain', '--', sourcePath], { encoding: 'utf8' });
  assert.equal(status.status, 0, `${label}: git status failed`);
  assert.equal(status.stdout.trim(), '', `${label}: production file remains modified`);
  console.log(`${label} RESTORED SHA256 ${originalSha}; tracked diff=0`);
}

function runMutation({ label, marker, replacement, targetName, baselineLog, mutantLog }) {
  const current = readFileSync(sourcePath);
  assert.ok(current.equals(original), `${label}: source is not at the captured baseline before mutation`);
  const baseline = runSuite(baselineLog);
  assertFullGreen(baseline, `${label} baseline`);
  console.log(`${label} BASELINE PASS 25/25; exit=0`);
  const count = originalText.split(marker).length - 1;
  assert.equal(count, 1, `${label}: mutation marker must occur exactly once`);
  try {
    writeFileSync(sourcePath, originalText.replace(marker, replacement), 'utf8');
    const mutant = runSuite(mutantLog);
    assertOnlyTargetKilled(mutant, `${label} mutant`, targetName);
    console.log(`${label} KILLED: target='${targetName}', mutant exit=1, unrelated tests=24/24`);
  } finally {
    restoreAndVerify(label);
  }
}

const internalMarker = 'const sameEntryIdentity = sameExactIdentity;';
const internalReplacement = 'const sameEntryIdentity = (left: EntryIdentity, right: EntryIdentity): boolean => `${Number(left.dev)}:${Number(left.ino)}` === `${Number(right.dev)}:${Number(right.ino)}`;';
runMutation({
  label: 'E-MUT-01 P05 internal sameEntryIdentity',
  marker: internalMarker,
  replacement: internalReplacement,
  targetName: 'P05 internal reservation exact comparison rejects foreign zero-byte object (normal baseline green)',
  baselineLog: 'ci-e-mut-p05-baseline.log',
  mutantLog: 'ci-e-mut-p05-mutant.log',
});

const publicMarker = "      const sourceIdentity = sourceStats.text;\n      if (!recordMatches(expectedIdentity, sourceStats.identity)) return reject('ERR_ENTRY_SOURCE_CHANGED');";
const publicReplacement = "      const sourceIdentity = sourceStats.text;\n      const parsedExpected = parseStoredIdentity(expectedIdentity);\n      const legacyMatch = (parsedExpected.kind === 'exact' || parsedExpected.kind === 'legacy-safe') &&\n        `${Number(parsedExpected.dev)}:${Number(parsedExpected.ino)}` === `${Number(sourceStats.identity.dev)}:${Number(sourceStats.identity.ino)}`;\n      if (!legacyMatch) return reject('ERR_ENTRY_SOURCE_CHANGED');";
runMutation({
  label: 'E-MUT-02 public trashEntry recordMatches legacy fallback',
  marker: publicMarker,
  replacement: publicReplacement,
  targetName: 'A01 public trash rejects another simultaneous object with colliding Number identity',
  baselineLog: 'ci-e-mut-trash-baseline.log',
  mutantLog: 'ci-e-mut-trash-mutant.log',
});

assert.ok(readFileSync(sourcePath).equals(original), 'final source restoration check failed');
console.log(JSON.stringify({
  p05: 'KILLED',
  publicTrashEntry: 'KILLED',
  sourceSha256Restored: originalSha,
  trackedProductionDiff: 0,
}));
