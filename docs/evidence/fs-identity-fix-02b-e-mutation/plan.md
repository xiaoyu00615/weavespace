# FIX-02B-E · Integration and independent mutation closure

Status: MUTATION_PASS

- Parent baseline: 256fd1bc575879e7e4a52f1fad9cf06f67a84bb2 (D Store-scoped pass).
- Branch: wip/fs-identity-fix-02b-e-mutation.
- No production implementation changes are planned in E unless a mutation or integration test exposes a real defect.
- main remains frozen at 79b99e53ed218e06ece85c49af70d4cd2385ac3a.

## Objectives

1. Verify suites 145/146/147 are auto-discovered by tests/run-all.ts and remain part of the P0 suite inventory.
2. Independently mutate the internal Provider sameEntryIdentity comparator to a Number-based lossy fallback; P05 must KILL it.
3. Mutate Host raw-string comparison, ambiguous first-candidate selection, and unsafe trash fail-closed handling; the corresponding C RED tests must KILL each mutation.
4. Mutate Store raw-key comparison, stale-clear handling, relocation collision protection, metadata rebind collision checks, hidden upsert guards, raw-key CAS, and exact-new-identity gates; the corresponding D tests must KILL each mutation.
5. For every mutation, restore original source bytes in finally, verify SHA256 before/after equality, and verify git diff is clean. A mutation that merely causes import/runtime failure is not counted as KILLED; the named expected assertion must fail.
6. Preserve all original A11–A24/P05 assertions; do not weaken or skip them.

## E gate

- All planned mutations are KILLED by their named tests.
- Every mutated source file is restored byte-for-byte after each probe.
- Core/app typechecks and targeted C/D suites pass on Windows after mutation restoration.
- Suite 143 remains 25/25 PASS, zero skips.
- Full P0, shell build, WorkBuddy user NTFS validation, and final risk closure remain deferred to F.

## Safety boundary

Mutation execution occurs only in an isolated GitHub Actions checkout on owned temporary fixtures. It must not touch user project data, the live workspace, main, or the accepted C/D branches. Any failed restoration aborts the stage and preserves the artifact.

## Windows mutation validation evidence

- Final workflow run: 47530666271 (run #7), conclusion: success.
- Validated checkout SHA: 035f8e0b1666bc31efa835ed8450f250a25648b0.
- Suite registration check: PASS; tests/run-all.ts auto-discovers 143/145/146/147.
- Core and application typechecks: PASS; NTFS ordinary-root controls 3/3 READY; junction controls 3/3 REJECTED.
- Host compatibility: 7/7 PASS; Host metadata move integration: 1/1 PASS; Store compatibility: 16/16 PASS.
- Suite 143 before mutation: 25/25 PASS, zero skips. After all mutations and restoration: 25/25 PASS, zero skips.
- Independent mutations: 15/15 KILLED by their named expected assertions, including P05 Number fallback, Host/Store raw equality fallbacks, stale-clear, relocation, rebind, hidden takeover, raw-key CAS, exact-current identity gates, ambiguous candidate selection, and trash fail-closed behavior.
- Each mutated source file restored byte-for-byte; per-probe SHA256 before/after equal; final git diff check clean.
- First E attempt (run 47530447605) is retained as a harness-targeting failure: 12/13 probes killed because the A15 probe was pointed at Suite 147 rather than Suite 143. The probe was corrected, and final run #7 killed all 15; no production source remained modified.
- Final raw artifact ZIP: Artifact ID 15936574580; 18,466 bytes; SHA256 `908f2d84ffc53c9fec632e043e3402eb3bfd4f7eab9e3a4190d7d4f205bd6a60`; ZIP CRC verified.
- Full P0, shell build, and WorkBuddy user NTFS verification: NOT RUN; deferred to FIX-02B-F.
