# FIX-02B-D · Independent Store Review

Status: PASS — STORE SCOPE CLOSED; E/F remain open.

## Reviewed baseline

- Branch: `wip/fs-identity-fix-02b-d-store`
- Final reviewed and Windows-validated SHA: `45e38472b798d4a64baacd27a459cdd2c856cd34`
- C-stage parent: `c9630da13d9091a8ef943e96b07bf382ab5f3932`
- `main`: `79b99e53ed218e06ece85c49af70d4cd2385ac3a` (unchanged; no merge)
- Diff scope: Store implementation, Store tests, D-stage workflow/verifiers, D evidence/runbook. No Provider, Host, consumer, schema, or protocol production changes.

## Independent review findings and dispositions

### R-D-01 · Root identity namespace could delete unprovable history — FIXED

Initial read-only review of SHA `256fd1bc575879e7e4a52f1fad9cf06f67a84bb2` found that `commitMetadataClearStale` treated every root-path identity string unequal to `currentIdentity` as a proven stale mismatch. Root metadata is instead in the independent `rootToken` namespace; a malformed/opaque row is not a comparable entry identity and must not be discarded.

Correction:
- Root-path stale cleanup is now a safe no-op; rows in the same rootToken scope with a different identity string remain preserved as malformed/unprovable history.
- Root-path explicit object clear now accepts only `identity === rootToken`; a matching malformed raw string cannot be used to delete it.
- Added D16 and D17, including byte-for-byte config no-write assertions for rejected operations and a positive explicit clear using the correct rootToken.

### R-D-02 · Store test step did not enforce zero skips — FIXED

The original Store CI step relied on the Node test process exit code. A test suite with skipped cases can still exit successfully. Added `tools/dev/verify-fix02b-d-store.mjs` and wired it into the Windows workflow. The verifier now requires exactly 20 tests, 20 passes, zero failures, zero skips, zero TODOs, and runner exit code zero.

### Positive-operation preservation

Added D18–D20 to ensure the conservative rules do not disable legitimate work:
- A proven different object can be rebound after a successful save for hidden records.
- A proven different object can be rebound after a successful save for metadata while retaining existing fields.
- Editing metadata for a proven different object creates a separate row without inheriting the previous object's alias/tags.

All tests retain their assertions; no assertion was weakened or skipped.

## Final Windows evidence

- Workflow: Run #19, ID `47531605598`, conclusion `success`.
- Exact checkout SHA: `45e38472b798d4a64baacd27a459cdd2c856cd34`.
- Node `v22.23.5`; npm `10.9.9`; Windows runner; NTFS ordinary roots 3/3 READY; junction controls 3/3 REJECTED.
- Core and application typechecks: PASS.
- C-stage regression targets: 6/6 PASS.
- Host compatibility: 7/7 PASS.
- Host metadata-migration integration: 1/1 PASS.
- Store compatibility: exactly 20/20 PASS, zero failures/skips/TODOs; the new verifier reported PASS.
- Suite 143: exactly 25/25 PASS, zero failures/skips; matrix verifier PASS.
- Owned TEMP identity check and cleanup: PASS.
- Evidence artifact: ID `15937451716`, 10,557 bytes, SHA256 `082a342cdcf5799c57e3d65262ca09852b022a9471cbc86d7c9e8445c22dabd4`.

## E-stage follow-up (not a D blocker)

Host's current structure-move response maps every Store result with `moved === 0` to `metadataMigration: 'none'`. This also covers a non-empty candidate set for which Store conservatively blocked migration because of a destination collision or ambiguity. E should verify the user-visible response semantics and distinguish 'no metadata candidates' from 'candidate metadata retained because migration was blocked', without weakening Store's no-overwrite behavior. D intentionally does not modify Host or its consumer.

## Explicitly not claimed

- This is a Store-scoped stage closure, not a full FIX-02B release approval.
- Full `npm run test:p0`, WorkBuddy user NTFS verification, and final cross-layer owner/trash/restore validation remain deferred to F / the planned E integration scope.
- No downgrade compatibility is promised; retain `downgrade-safety.md`.
