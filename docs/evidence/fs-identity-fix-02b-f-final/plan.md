# FIX-02B-F · Final Windows CI and WorkBuddy NTFS acceptance

Status: FINAL_CI_PENDING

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
