# FIX-03-E · Independent security review — BLOCKED
Date: 2026-12-06. Verdict: E_REVIEW_BLOCKED_P1_TARGET_VERSION_CAS. This is an independent review/characterization stage, not a release approval. No production source was modified in this branch.

## 1. Independent evidence re-opened
The actual Windows artifacts were downloaded, rehashed, ZIP CRC-tested and TAP summaries parsed:
- A first RED: 3,018 bytes, SHA256 3ce241216fbf4edddf4152596222d1674b6abba8f6f7266c27a0333cd5703f58, 7 entries; 5 tests, 2 pass / 3 assertion failures.
- A supplemental: 12,958 bytes, SHA256 141632b661b180abe63c206a8c5e93c9160f9fe1e83eaf58db1dea988e2d0764, 14 entries; 4 characterization tests pass and 105 existing regression tests pass.
- B save GREEN: 22,427 bytes, SHA256 c364f33ec6741a1f707a64714f995d2403398bd636a32b249d3718bf6fbf9f0a, 20 entries; Suite148 10/10 and 13 existing suites 175/175.
- B mutations: 3,446 bytes, SHA256 d9a3882ee05e065a36d78fff12cef63e0c536fd73f2e01291a5e10fb1d1adb10; four independent mutations M01–M04 killed and exact provider bytes restored.
- C cross-layer: 30,074 bytes, SHA256 25c692f9c7aa65f8a0497a6b6b0721b11d956d579e9377c5aa70308aa9d2695a, 25 entries; Suite149 5/5, existing suites 247/247; D6 diagnostic observed exactly once.
- D joint: 170,901 bytes, SHA256 114402d7d880fade0230d0fa90dda46e935c7841571f1583ac10ef2d4f21e56b, 22 entries; 150 suites / 2723 tests, 2720 pass, 0 fail/cancel, historical 2 skip / 1 todo; focused 244/244; supplement 4/4; B mutations 4/4 and P05 killed; all 18 exit-ledger entries zero; final HEAD exact and TRACKED_DIFF_EMPTY exit 0.
All listed ZIPs passed CRC. D evidence is a real hosted Windows 11 / NTFS run with Node22.23.5/npm10.9.9. These green results are valid for their exact tested scope but do not cover the newly discovered schedule.

## 2. P1 finding E01/E02 — expectedVersion is not revalidated at publication
Reviewed packages/storage/local-provider.ts writeEstablished. The initial inspectExisting() reads the target and compares currentVersion to expectedVersion before creating the temporary file. After the temp is written, C3 checks the root/parent, target path resolution and temp-file ownership, but does not re-read the target content version before rename(tempPath, absolutePath). On Windows rename replaces the current target.

Independent deterministic Windows run 47663646516, job 146126612067, exact SHA 043b94112b5ba8eb6b57c09da82cf65f3a9cee70. Artifact 15993218485, 2,220 bytes, SHA256 29aad28816e69d829f7be4e0d1fa60bee3f865ba57cfe43661e4d048843a6736, 6 entries, CRC valid. Windows NT10.0.26100.0, Node22.23.5/npm10.9.9. Both actual tests failed only on the preservation assertion, with native TAP exit 1; expected-red verifier, production diff and Git-state checks passed.
- E01: after the old version was read and the new temp fully written, an external distinct file B was moved onto the target path. Save returned COMMITTED, installed draft C, and the external B object disappeared from its original path. Exact identities and bytes were recorded.
- E02: the external writer modified the same target object in place after the old version read. Its exact identity remained unchanged but bytes changed to B. Save still returned COMMITTED and replaced it with C. This proves the issue is not limited to path replacement or inode change.
The test-only helper and workflow are in this branch; no production source change. This is a P1 lost-update/data-loss defect. D's 2723 green tests do not refute it because the exact C3 schedule was absent. FIX-03 cannot be FINAL until a deterministic green regression is added to P0 and a scoped fix is validated.

## 3. Other residuals reviewed and disposition
- Path check/use races remain after final observation in save publication, moveEntry, trashEntry and restoreEntry. Existing source comments correctly state these are not atomic filesystem transactions. The code uses ownership and parent checks to narrow windows, but a foreign actor can still race after the final check. D/E must not claim atomic CAS or absolute no-overwrite.
- NTFS identity reuse / ABA: A supplemental run observed 256 delete/recreate pairs with distinct exact IDs, but that is finite sampling, not proof reuse is impossible. wsid1 dev+ino is an object identifier, not a generation/continuity proof. Equality alone cannot rule out future ID reuse.
- D6 trash residuals: the new warning is emitted only after manifest write completes and a later move rejection; it is not a complete orphan inventory. The aborted note warns that transaction residue may remain. No scanner, journal, or automatic cleanup was added. Partial manifest-write failures and historical unknown directories are outside this diagnostic. Preserve this limitation; do not add broad cleanup without an explicit safe ownership contract.
- Post-commit replacement: C04 shows COMMITTED means the publication occurred, not that the target remains that object. Host skips identity refresh when post-identity differs, but the document remains CLEAN for the successful commit. This semantic boundary must remain explicit in final risk/UX disposition; no claim that the current path still contains the committed bytes.
- Store hidden/metadata/trash CAS was reviewed: update-only operations compare project/root/path/raw expected identity; trash state changes compare full deed and expected state. No evidence in this review justifies changing those CAS consumers.
- B mutations M01–M04 and P05 cover named guards only, not exhaustive mutation coverage. Add a dedicated mutation for the target-version recheck after remediation.
- No native local user-device FIX-03 validation has been performed; hosted Windows evidence must not be described as a user-machine run.

## 4. E1 remediation gate
Keep all existing D1–D9, identity encoding, raw historical keys, Store schema and API result shapes. The minimal candidate is to re-read the target's current content version immediately before publication and compare it to the version originally checked:
- expectedVersion null: target must still be absent;
- expectedVersion non-null: target must still exist and its current contentVersion must still equal expectedVersion;
- mismatch: clean only the verified owned temp and return CONFLICT / ERR_DOCUMENT_VERSION_CONFLICT with the latest version when available; never publish over the changed target;
- read/type/root/parent uncertainty: fail closed and preserve unknown/foreign residue;
- explicitly retain the remaining non-atomic check/use window; do not claim a perfect OS-level compare-and-swap.
Add E01 distinct-object replacement and E02 same-object in-place mutation as green P0 tests; add mutation M05 that removes the final version recheck and must be killed. Then run the full D joint gate with updated exact counts and perform a fresh independent review. If a stronger atomic guarantee is required, that is a separate platform-capability design (native OS primitive/locking contract), not something this minimal recheck can promise.

## 5. Boundary
No main merge, no production code change, no test assertion relaxation, no UI schedule change. D remains hosted-joint-green for its tested SHA, but E is blocked. Proceed to E1 remediation before FINAL; keep UI-F03/UI-F01/UI-F02/UI-F04/UI-F05 order unchanged.
