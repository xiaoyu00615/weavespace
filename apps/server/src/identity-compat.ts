import { matchRecord, parseStoredIdentity, type RecordMatch } from '../../../packages/storage/exact-identity.ts';

/**
 * Compare a persisted identity string with a current Provider identity string.
 * Historical strings are parsed, never normalized or rewritten. The current
 * value must itself be a parseable exact or legacy-safe identity; opaque or
 * legacy-unsafe strings are not evidence of object equality.
 */
export function isUsableIdentityText(value: unknown): value is string {
  const parsed = parseStoredIdentity(value);
  return parsed.kind === 'exact' || parsed.kind === 'legacy-safe';
}

export function matchIdentityText(storedIdentity: unknown, currentIdentity: unknown): RecordMatch {
  const current = parseStoredIdentity(currentIdentity);
  if (current.kind !== 'exact' && current.kind !== 'legacy-safe') {
    return { kind: 'unprovable', reason: 'current-identity-unusable' };
  }
  return matchRecord(parseStoredIdentity(storedIdentity), {
    dev: current.dev,
    ino: current.ino,
  });
}

/** Return a record only when exactly one persisted candidate proves a match. */
export function findUniqueIdentityMatch<T extends { readonly identity: unknown }>(
  records: readonly T[],
  currentIdentity: unknown,
): T | undefined {
  let found: T | undefined;
  for (const record of records) {
    if (matchIdentityText(record.identity, currentIdentity).kind !== 'match') continue;
    if (found !== undefined) return undefined;
    found = record;
  }
  return found;
}
