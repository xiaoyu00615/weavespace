import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';
import { legacyIdentityText } from '../../packages/storage/exact-identity-reader.ts';
import { findUniqueIdentityMatch, isUsableIdentityText, matchIdentityText } from '../../apps/server/src/identity-compat.ts';

const S = { dev: 42n, ino: 12345n };
const T = { dev: 42n, ino: 12346n };
const A = { dev: 42n, ino: 9007199254740992n };
const B = { dev: 42n, ino: 9007199254740993n };
const exactS = encodeExactIdentity(S);
const exactT = encodeExactIdentity(T);
const safeS = legacyIdentityText(S);
const unsafeA = legacyIdentityText(A);
const unsafeB = legacyIdentityText(B);

test('legacy-safe stored identity matches an exact current Provider identity', () => {
  assert.equal(matchIdentityText(safeS, exactS).kind, 'match');
  assert.equal(isUsableIdentityText(safeS), true);
  assert.equal(isUsableIdentityText(exactS), true);
});

test('unsafe legacy text remains unprovable even when the raw text is identical', () => {
  assert.equal(unsafeA, unsafeB);
  assert.equal(matchIdentityText(unsafeA, unsafeA).kind, 'unprovable');
  assert.equal(isUsableIdentityText(unsafeA), false);
});

test('different provable identities remain a mismatch', () => {
  assert.equal(matchIdentityText(safeS, exactT).kind, 'mismatch');
});

test('a single provable metadata candidate may be selected', () => {
  const candidate = { identity: safeS, label: 'historical-safe' };
  assert.equal(findUniqueIdentityMatch([candidate], exactS), candidate);
});

test('multiple provable candidates are ambiguous and none is selected', () => {
  const legacy = { identity: safeS, label: 'legacy' };
  const exact = { identity: exactS, label: 'exact' };
  assert.equal(findUniqueIdentityMatch([legacy, exact], exactS), undefined);
});

test('unprovable candidates and opaque Provider strings never qualify', () => {
  const unsafe = { identity: unsafeA, label: 'unsafe' };
  assert.equal(findUniqueIdentityMatch([unsafe], unsafeA), undefined);
  assert.equal(findUniqueIdentityMatch([{ identity: safeS }], 'provider-token-v1'), undefined);
  assert.equal(isUsableIdentityText('provider-token-v1'), false);
});

test('legacy-safe identity used by metadata relocation matches exact Provider identity without rewriting raw key', () => {
  const historical = { identity: safeS, label: 'metadata-row' };
  const providerIdentity = exactS;
  assert.equal(matchIdentityText(historical.identity, providerIdentity).kind, 'match');
  assert.equal(historical.identity, safeS);
});
