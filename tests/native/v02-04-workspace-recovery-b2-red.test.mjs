/**
 * V0.2-04E-B2 PRE/RED: seed claim result and transaction-id generation.
 * The B1 read-only planner is already present; B2 exposes the frozen SeedResult API.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const seed = await import('../../apps/shell/src/state/unsaved-mark-seed.ts').catch(() => null);

test('RED B01 newTxn exports bounded timestamp + six-hex transaction identity', () => {
  assert.equal(typeof seed?.newTxn, 'function', 'target capability missing: newTxn');
});

test('RED B02 seedSources exports read-only seed result with journal-backed claim intents', () => {
  assert.equal(typeof seed?.seedSources, 'function', 'target capability missing: seedSources');
});
