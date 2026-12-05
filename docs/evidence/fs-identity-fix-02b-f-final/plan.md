# FIX-02B-F · Final Windows CI and WorkBuddy NTFS acceptance

Status: FINAL_CI_PASS_USER_NTFS_PENDING

- Parent baseline: 0485bf26cc1bde0f1ee42434bd9b67a79c1ec360 (E mutation-scoped pass).
- Branch: wip/fs-identity-fix-02b-f-final.
- This phase freezes production source while running final verification.
- main remains frozen at 79b99e53ed218e06ece85c49af70d4cd2385ac3a.

## Final CI gate

1. Windows Server 2022/NTFS runner, pinned Node 22.23.5, exact checkout SHA.
2. Verify canonical NTFS roots and reject junction/reparse-point controls.
3. Run core/app typechecks and shell production build.
4. Run targeted C/D suites and verify 143/145/146/147 are included in P0 auto-discovery.
5. Run npm run test:p0 seven times sequentially against the same exact SHA and unchanged worktree. Preserve every run log; any failed run makes the gate fail. Do not retry-and-mask or alter assertions between runs.
6. Verify source SHA, git status, and worktree remain unchanged before and after each run.
7. Upload all seven P0 logs, environment evidence, build/typecheck logs, exit matrix, and owned TEMP cleanup proof.

## WorkBuddy user NTFS gate

- GitHub-hosted Windows CI does not substitute for the user's actual WorkBuddy process and local NTFS workspace.
- A disposable local NTFS project must be exercised in WorkBuddy using the exact final SHA; follow workbuddy-ntfs-acceptance.md.
- Capture the final SHA, volume/file-system evidence, operation outcomes, and relevant Store/recovery state before and after each operation.
- Do not use real project data; do not delete or manually rewrite owner markers, manifests, payloads, or raw identity keys.

## Release rule

F is not complete until both the seven-run Windows P0 gate and the user WorkBuddy NTFS gate pass. A CI-only pass is FINAL_CI_PASS_USER_NTFS_PENDING, not release approval. No main merge before both are independently reviewed.

FIX-03 inode reuse, TOCTOU, and operation-eligibility closure remain separate and are not silently declared solved by FIX-02B.

## Final Windows CI result

- Workflow run #8: 47532049238, conclusion: success.
- Exact validated source SHA: `20593f5fb3e1d73bb6bec1d7871028e556dca418`.
- Seven full P0 runs on the same SHA and clean worktree: all 7 PASS.
- Every run: 2,704 tests; 2,701 pass; 0 fail; 2 skipped; 1 TODO.
- Matrix evidence confirms identical SHA and clean worktree for all seven runs.
- Core typecheck, application typecheck, Shell production build, targeted FIX-02B suites, P0 auto-discovery, NTFS root/junction controls, final git status, and owned TEMP cleanup: PASS.
- Final artifact: ID 15937981724; 957,478 bytes; SHA256 `3500114cbc9bcdae0c3e08043425e36c7cac5e9d82bb07a902b7f49b524a3a09`; ZIP CRC verified.

## Preserved first failures and fixture corrections

- Initial Windows volume probe run 47531279575 failed because PowerShell volume inspection timed out once (Artifact 15937043293, SHA256 `99eb48dcaf1af96e4e79c7c16a1575568572b778e2305f7ecfeae11fc5b73ec6`). The probe now retries only ETIMEDOUT with a bounded 30-second timeout and caches per-drive results; it retains all NTFS and reparse-point assertions.
- Initial P0 run 47531486673 reported eight fixture failures: H1-B04, P1-01o, R1-03a–d, P2-01q, R1-06j. The fixtures supplied legacy/unsafe strings where the operation under test represents a current Provider/save identity. They were updated to encode exact identities; disk-derived test identities now use bigint stats and `encodeExactIdentity`. Original assertions were not changed.
- Preserved P0 first-failure artifact: ID 15938111270; 968,246 bytes; SHA256 `7052c8357fb9eec6c1a49380cbd923587f358be222ac89326d59c9cad87fbbe6`; ZIP CRC verified.
- No production implementation changes were made during the F fixture correction; only test fixtures and the Windows environment probe's transient-timeout handling changed.

## Remaining release gate

- WorkBuddy local NTFS gate: NOT RUN. It requires the actual local WorkBuddy process and a disposable NTFS project; follow `workbuddy-ntfs-acceptance.md` on the exact SHA above.
- Therefore this is FINAL_CI_PASS_USER_NTFS_PENDING, not release approval. Do not merge main until local WorkBuddy evidence is reviewed.
- FIX-03 inode reuse, TOCTOU, and operation-eligibility closure remain separate; FIX-02B does not declare them solved.
