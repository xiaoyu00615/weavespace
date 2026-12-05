import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = process.cwd();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const probes = [
  {
    name: 'P05 internal Provider comparator Number fallback',
    file: 'packages/storage/local-provider.ts',
    patches: [{
      before: 'const sameEntryIdentity = sameExactIdentity;',
      after: "const sameEntryIdentity = (left: EntryIdentity, right: EntryIdentity): boolean =>\n  String(Number(left.dev)) + ':' + String(Number(left.ino)) === String(Number(right.dev)) + ':' + String(Number(right.ino));",
    }],
    tests: ['tests/suites/143-fs-identity-cutover-red.test.ts'],
    expectedFailure: 'P05 internal reservation exact comparison rejects foreign zero-byte object',
  },
  {
    name: 'Host raw-string equality fallback',
    file: 'apps/server/src/identity-compat.ts',
    patches: [{
      before: 'return matchRecord(parseStoredIdentity(storedIdentity), {\n    dev: current.dev,\n    ino: current.ino,\n  });',
      after: "return storedIdentity === currentIdentity ? { kind: 'match' } : { kind: 'mismatch' };",
    }],
    tests: ['tests/suites/145-fs-identity-host-compat.test.ts'],
    expectedFailure: 'legacy-safe stored identity matches an exact current Provider identity',
  },
  {
    name: 'Store raw-string equality fallback',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: 'return matchRecord(parseStoredIdentity(stored), { dev: currentParsed.dev, ino: currentParsed.ino });',
      after: "return stored === current ? { kind: 'match' } : { kind: 'mismatch' };",
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D01 explicit object clear uses logical match and preserves unrelated raw history',
  },
  {
    name: 'Confirmed missing stale clear deletes unsafe history',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: 'doomed = scoped.filter((entry) => isUsableStoredIdentity(entry.identity));',
      after: 'doomed = scoped;',
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D02 confirmed missing stale-clear removes usable history but preserves unsafe and invalid keys',
  },
  {
    name: 'Stale clear treats unprovable as mismatch',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: "(entry) => matchStoredIdentity(entry.identity, input.currentIdentity).kind === 'mismatch',",
      after: "(entry) => matchStoredIdentity(entry.identity, input.currentIdentity).kind !== 'match',",
    }],
    tests: ['tests/suites/143-fs-identity-cutover-red.test.ts'],
    expectedFailure: 'A15 explicit stale clear preserves safe matching and unsafe records, removes proven mismatch',
  },
  {
    name: 'Relocation ignores destination collision',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{ before: 'if (destinationBlocked) continue;', after: 'if (false) continue;' }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D05 relocation blocks a logical destination collision across legacy and exact encodings',
  },
  {
    name: 'Metadata rebind ignores unprovable target collision',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: "matchStoredIdentity(entry.identity, input.identity).kind !== 'mismatch',",
      after: "matchStoredIdentity(entry.identity, input.identity).kind === 'match',",
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D06 metadata save rebind refuses an unprovable destination row',
  },
  {
    name: 'Hidden upsert automatically takes over unprovable history',
    file: 'apps/server/src/store/file-store.ts',
    patches: [
      { before: 'if (!isUsableStoredIdentity(existing.identity)) {', after: 'if (false) {' },
      { before: "if (comparison.kind === 'unprovable') {", after: 'if (false) {' },
    ],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D07 hidden upsert cannot overwrite an unprovable historical identity',
  },
  {
    name: 'Metadata refresh normalizes raw-key CAS',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: 'entry.identity === input.expectIdentity,',
      after: "matchStoredIdentity(entry.identity, input.expectIdentity).kind === 'match',",
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D13 metadata refresh keeps raw-key CAS strict even when another encoding is logically equivalent',
  },
  {
    name: 'Opaque current identity accepted for new metadata',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: "requireExactCurrentIdentity(input.identity, '当前 Provider 未提供精确对象身份，不能登记资源元数据');",
      after: '// deliberate mutation: omit exact current identity guard',
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D15 new metadata writes reject opaque current Provider identity',
  },
  {
    name: 'Hidden refresh normalizes raw-key CAS',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: 'if (existing.rootToken !== input.rootToken || existing.identity !== input.expectIdentity) {',
      after: "if (existing.rootToken !== input.rootToken || matchStoredIdentity(existing.identity, input.expectIdentity).kind !== 'match') {",
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D14 hidden refresh keeps raw-key CAS strict even when another encoding is logically equivalent',
  },
  {
    name: 'Opaque current identity accepted for new hidden record',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: "requireExactCurrentIdentity(identity, '当前 Provider 未提供可用的精确对象身份，不能登记隐藏记录');",
      after: '// deliberate mutation: omit exact current identity guard',
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D16 new hidden records reject opaque current Provider identity',
  },
  {
    name: 'Ambiguous Host metadata candidates choose first record',
    file: 'apps/server/src/identity-compat.ts',
    patches: [{ before: 'if (found !== undefined) return undefined;', after: 'if (found !== undefined) return found;' }],
    tests: ['tests/suites/143-fs-identity-cutover-red.test.ts'],
    expectedFailure: 'A14 ambiguous safe/exact metadata candidates must not choose first or display either',
  },
  {
    name: 'Trash reconciliation treats unsafe history as ordinary state',
    file: 'apps/server/src/trash.ts',
    patches: [{ before: 'if (!isUsableIdentityText(record.identity)) {', after: 'if (false) {' }],
    tests: ['tests/suites/143-fs-identity-cutover-red.test.ts'],
    expectedFailure: 'A19 unsafe nonterminal trash cannot promote or claim missing',
  },
  {
    name: 'Metadata edit selects first of multiple logical candidates',
    file: 'apps/server/src/store/file-store.ts',
    patches: [{
      before: 'if (matches.length > 1) {',
      after: 'if (false) {',
    }],
    tests: ['tests/suites/147-fs-identity-store-compat.test.ts'],
    expectedFailure: 'D04 ambiguous safe and exact metadata candidates are not selected or merged',
  },
];

const allFiles = [...new Set(probes.map((probe) => probe.file))];
let failed = 0;
for (const probe of probes) {
  const absolute = resolve(root, probe.file);
  const original = await readFile(absolute);
  const beforeSha = digest(original);
  let mutated = original.toString('utf8').replace(/\r\n/g, '\n');
  for (const patch of probe.patches) {
    const count = mutated.split(patch.before).length - 1;
    if (count !== 1) throw new Error(probe.name + ': expected one mutation marker, found ' + count);
    mutated = mutated.replace(patch.before, patch.after);
  }
  let execution;
  try {
    await writeFile(absolute, mutated, 'utf8');
    execution = spawnSync(process.execPath, ['--test', '--test-timeout=30000', ...probe.tests], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    });
  } finally {
    await writeFile(absolute, original);
  }
  const restored = await readFile(absolute);
  const afterSha = digest(restored);
  if (beforeSha !== afterSha) {
    console.error(JSON.stringify({ name: probe.name, restoration: 'FAILED', beforeSha, afterSha }));
    throw new Error(probe.name + ': source bytes were not restored');
  }
  const output = String(execution?.stdout ?? '') + '\n' + String(execution?.stderr ?? '');
  const failureLine = output.split(/\r?\n/).find((line) => line.startsWith('not ok ') && line.includes(probe.expectedFailure));
  const killed = !execution?.error && execution?.status !== 0 && Boolean(failureLine);
  const row = {
    name: probe.name, result: killed ? 'KILLED' : 'SURVIVED_OR_INVALID',
    exitCode: execution?.status ?? null, expectedFailure: probe.expectedFailure,
    failureLine: failureLine ?? null, sourceSha256Restored: afterSha,
  };
  console.log(JSON.stringify(row));
  if (!killed) failed++;
}
const diff = spawnSync('git', ['diff', '--exit-code', '--', ...allFiles], { cwd: root, encoding: 'utf8' });
if (diff.status !== 0) {
  console.error('Mutation cleanup left a tracked source diff: ' + String(diff.stdout ?? '') + String(diff.stderr ?? ''));
  failed++;
}
console.log(JSON.stringify({ mutationCount: probes.length, killed: probes.length - failed, failed, workingTreeRestored: diff.status === 0 }));
process.exitCode = failed === 0 ? 0 : 1;
