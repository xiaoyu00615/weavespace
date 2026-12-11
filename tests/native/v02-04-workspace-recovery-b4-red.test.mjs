/**
 * V0.2-04E-B4 PRE/RED: migration execution and journal retry engine.
 * B1 is read-only planning, B2 creates in-memory seed intents, and B3 persists
 * a journal-only seed reservation. B4 is the missing executor boundary.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const migration = await import('../../apps/shell/src/state/unsaved-mark-migration.ts').catch(() => null);

test('RED B401 runMarksMigration exports the guarded one-shot A→B→C executor', () => {
  assert.equal(
    typeof migration?.runMarksMigration,
    'function',
    'target capability missing: runMarksMigration',
  );
});

test('RED B402 flushMigrationJournal exports the restart-safe retry engine', () => {
  assert.equal(
    typeof migration?.flushMigrationJournal,
    'function',
    'target capability missing: flushMigrationJournal',
  );
});
