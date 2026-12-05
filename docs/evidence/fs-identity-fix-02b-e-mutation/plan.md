# FIX-02B-E · Integration and independent mutation closure

Status: IMPLEMENTATION_IN_PROGRESS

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
