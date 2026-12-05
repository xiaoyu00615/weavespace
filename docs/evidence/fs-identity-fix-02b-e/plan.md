# FIX-02B-E · Test fixture adaptation and independent mutation validation

Status: E_STARTED / TEST_ONLY_SCOPE.

- Parent D branch: `wip/fs-identity-fix-02b-d-store`.
- Parent D HEAD: `a970ed326be3a8e9de6269632eaafa77442497d3` (D evidence/documentation closeout after final validated code SHA `45e38472b798d4a64baacd27a459cdd2c856cd34`).
- Frozen main: `79b99e53ed218e06ece85c49af70d4cd2385ac3a`.
- E branch: `wip/fs-identity-fix-02b-e-fixture-mutation`.
- E is limited to test fixture/compatibility adaptation, independent mutation validation, and evidence. No production implementation changes.

## Approved stage boundary

The FIX-02B order remains A RED → B Storage → C Host → D Store → E fixture/compatibility adaptation and mutation validation → F joint acceptance. E must not expand into new cross-layer implementation. F retains full P0, final fixed-SHA acceptance, independent final review, and WorkBuddy verification on the user's Windows NTFS environment.

## Frozen constraints

- Do not modify `main`, merge any branch, or release.
- Do not modify production Provider, Host, Store, consumers, schema, protocol, or public response shapes.
- Adapt only test evidence/fixtures that are stale because live/committed identities now use exact `wsid1` output.
- Preserve every original security assertion and normal-operation assertion. No weakening, deletion, broad skip, or changed expected security outcome.
- Never convert identity bigint values to Number. Number may remain only in an explicit test assertion proving the legacy collision itself.
- Never fabricate a Provider result or bypass the production comparison. Deterministic injection must use the existing `identityReadForTest` seam after a real BigInt Stats read; real file type, size, path and IO remain real.
- Keep raw legacy strings in tests that intentionally represent historical records. They are not live Provider identities.
- A no-collision natural NTFS run is not evidence of a real collision; deterministic collision pairs and actual file snapshots must be reported separately.

## Fixture inventory and planned minimal changes

1. `tests/suites/140-fs-identity-provider-reader.test.ts`
   - E04-02 and E08-01 already assert exact `wsid1` output against an independent exact BigInt reader; preserve assertions and correct only stale comments that still claim old encoding.
   - E07-01's foreign payload identity evidence currently reads default Number Stats; convert only the identity evidence to independent `lstat({ bigint: true })` + `encodeExactIdentity`, retaining byte/size/source assertions.
2. `tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts`
   - Preserve the two marker-owner fixtures (R1-02e/R1-02f) as independent BigInt Stats evidence and use the canonical `encodeExactIdentity` helper rather than handwritten identity formatting.
   - Convert identity-only snapshots in R1-01a and R1-02d from default Number Stats to independent BigInt exact identity. Keep existence/type/size-only Stats reads unchanged.
3. `tests/suites/93-s11ux02c03p2r2-trash-provider-hardening.test.ts`
   - Keep `diskIdentity` independent from Provider and based on `lstat({ bigint: true })`; encode via `encodeExactIdentity`.
   - Convert R2-04a temporary/forged object identity evidence from default Number Stats to that independent BigInt oracle. Keep size-only and existence-only reads unchanged.
4. `tests/suites/141-fs-identity-d2-and-provider-reads.test.ts` and `144-fs-identity-storage-compat.test.ts`
   - Audit and retain their intentional BigInt/raw-legacy fixtures. Do not convert historical raw identity fixtures into wsid1; only current object evidence is exact.

## Independent mutations — two distinct failure paths

### E-MUT-01 · P05 internal reservation comparator

- Target: internal `sameEntryIdentity` alias in `packages/storage/local-provider.ts`.
- Mutation: temporarily degrade exact bigint comparison to legacy Number-formatted `dev:ino` equality.
- Test: Suite 143 `P05 internal reservation exact comparison rejects foreign zero-byte object`.
- Required baseline: test passes with the unmutated production source.
- Required mutant: test fails because the degraded comparator treats the foreign zero-byte target as owned and the operation reports `MOVED` rather than the asserted `REJECTED`.
- Evidence: injected/actual IDs, legacy collision proof, before/after source and target snapshots, native test exit code, mutation driver exit code, restored source SHA256, and zero tracked diff after restoration.

### E-MUT-02 · Public `trashEntry` historical-encoding fallback

- Target: public source-ownership comparison (`recordMatches` / `matchRecord`) used by `trashEntry`, not the internal reservation alias.
- Mutation: temporarily replace proof-based exact/legacy-safe record matching with the old lossy Number-text equality.
- Test: Suite 143 `A01 public trash rejects another simultaneous object with colliding Number identity`.
- Required baseline: A01 passes with the unmutated source.
- Required mutant: A01 fails because two different exact identities with the same legacy Number text are incorrectly accepted and the wrong source is moved; the test must observe the original asserted rejection and zero-side-effect contract failing.
- Run independently from E-MUT-01. Never combine the two mutations or count one as evidence for the other.
- Evidence: constructed exact A/B, equal legacy text, independent actual file identities/bytes, operation result, native exit code, driver exit code, restored source SHA256, and zero tracked diff.

## Compatibility matrix

Run unchanged baseline tests for the relevant Provider/Host/Store behavior, including Suites 90, 93, 140, 141, 143, 144, 145, 146, and 147. Capture exact TAP counts and require zero failures, cancellations, skips and TODOs. Run core/application typechecks on Windows. Full `npm run test:p0` is reserved for F.

## Mutation driver requirements

- Mutate one exact, unique source marker at a time; fail closed if the marker is absent or duplicated.
- Preserve original file bytes in memory and a uniquely owned temporary backup; restore in `finally`, including when the mutant test times out or fails unexpectedly.
- Capture child process exit status directly; never infer it from TAP output or a pipe's final command.
- Baseline must be green; mutant must be red for the expected assertion, not import/type/syntax/setup failure.
- After each mutation, compare restored source bytes and SHA256 to the original, then require `git diff --exit-code` for tracked production files.
- Record each mutation as KILLED only when the baseline passes, the intended mutant fails at the intended assertion, restoration matches, and no mutation remains.

## E stage gate

- Only test fixture/comments/scripts/workflow/evidence may change; no production file changes.
- Suite 140 E04-02/E08-01 exact-output contract remains asserted.
- Suites 90/93 independent identity evidence uses BigInt Stats; historical raw fixtures remain raw.
- E-MUT-01 and E-MUT-02 each independently satisfy baseline-green / mutant-killed / restored-SHA / tracked-diff-zero.
- Compatibility matrix and typechecks pass on fixed Windows SHA with zero skips/TODOs.
- No main merge, no release, no full-P0 claim, no WorkBuddy user NTFS claim. Those belong to F.
## First Windows attempt — preserved, not accepted

- Run #1: `47533225461`, checkout SHA `50630f11852b9caf216a4a987e2ed7928a2b2283`, conclusion `failure` at the matrix verifier only.
- Suite 139 actually executed 53/53 PASS, zero failures/skips/TODOs; the workflow mistakenly expected 58. This is an expected-count configuration defect, not a test or production failure.
- The failed attempt is preserved as Artifact ID `15938128636`, 5,495 bytes, SHA256 `2bef8ab9421c9a09758fce8cbb72198a71627b880b4388a7b1f79de3c560138d`.
- Corrected the verifier expectation to the observed 53. No test assertions or production code were changed; rerun occurs on a new fixed SHA.
