/**
 * V0.2-04E-B3 PRE/RED: durable seed-claim journal reservation.
 * B2 returns only an in-memory {from, txn}; B3 adds the separately reviewed
 * journal persistence boundary. No migration execution is included.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const journal = await import('../../apps/shell/src/state/unsaved-mark-seed-journal.ts').catch(() => null);

test('RED B301 persistSeedClaim exports a journal-only durable seed reservation', () => {
  assert.equal(
    typeof journal?.persistSeedClaim,
    'function',
    'target capability missing: persistSeedClaim',
  );
});
