# DEV-CI-03 — first PRE integration run, 2026-12-05

Status: PRE_TRANSPLANT_PASS / FIRST_FULL_P0_PASS. This is CI integration acceptance only; FIX-02B design exit, production cutover, and identity safety acceptance are NOT granted.

## Fixed scope
Parent 6ca5feea425e8902765b4c694bb194015819a97c; source 4834a55971cbeab246a69ce53382aaf70b66772f; executed candidate 58389839f1eca2ed494174a6930fd1a318550a58; single parent, no merge. Full trees untruncated; 78 PRE/source differences; 29 CI delta paths, of which 28 exact blob/mode copies and one workflow with only branch/display/artifact labels adapted. Added plan and transplant inventory. 31 candidate delta paths, 7 existing test infrastructure files modified and 24 additions; 1415 of 1422 PRE blobs unchanged. 49 excluded difference paths retained. Production, contracts, manifests, lockfiles, tests/run-all.ts, Suite 141 and source-inventory tools preserved exactly. Suite141 blob a5d93abc20ba90c4f402a74a1bd15339cbc2460f. No old production overwrite. Prior CI records and real NTFS failure evidence retained.

## Actual first run
Run 47509907773 attempt 1, job 145642570648, conclusion success. Node v22.23.5, npm 10.9.9, Windows 10.0.26100; checkout D: NTFS, owned canonical C: NTFS TEMP. Actual os.tmpdir/native/owned match. Three ordinary roots READY, three genuine junctions rejected, failures=0/notObserved=0.
Native command exits: temp-check=0, root-controls=0, npm-root=0, npm-shell=0, typecheck-core=0, typecheck-apps=0, build-shell=0, bounded-waits=0, test-p0=0, tracked-diff=0, cleanup=0. Root and Shell npm ci, Core and Apps typecheck, Shell build completed. Focused suite142 10/10, 0 fail/cancelled/skipped/todo, 644.1773 ms. Original npm run test:p0: 143 suites loaded; tests 2641/pass 2638/fail 0/cancelled 0/skipped 2/todo 1; 41079.1198 ms; native exit 0. No first-run failure; no rerun. Tracked diff zero, identity-checked cleanup success, upload success.
Exact TAP status/name multiset comparison against archived Workbuddy passing run2 (target 6cc54c0, preserved PRE evidence blob 0790d9e6502d7340963ba34b9a27b704d49f7875): all 2631 original records present; 10 added W01-W10; no additional SKIP/TODO. Existing PRE T1-02 title and assertion version retained; B2-F04, R1-B03, P2-01t all passed this time.

## Boundaries
The prior real NTFS validation was FAILED (2/7 full runs, including P2-01t twice and R1-B03 once; old Number collision publicly reproduced). One passing CI run on this candidate does not invalidate that evidence, establish deterministic safety, or replace Workbuddy real NTFS/desktop tests. No new production repair. Remaining separate async wait families, non-atomic cleanup identity/delete and forced-cancellation limitations remain. The same assistant verified source and log evidence; independent reviewer acceptance is separate. Source-inventory Node .mjs tests and independent B2 diagnostic tool were preserved, not separately executed by this workflow (bounded-wait suite was executed). No global CI integration or main merge. Next: PRE-FINAL semantic review and deterministic red tests after approval.

## Evidence
Full raw 13-file artifact: https://github.com/xiaoyu00615/weavespace/actions/runs/47509907773/artifacts/15928456292 ; 131976 bytes; GitHub-reported sha256:799e8c3b05ff54782a3f9536e0ff3a5a5b30fd607b5ceef0eda1c8c026730a63; expires 2026-12-19T10:34:07Z; not independently rehashed.
Job log: https://github.com/xiaoyu00615/weavespace/actions/runs/47509907773/job/145642570648. Selected exact output lines and TAP comparison retained in Git; archive commit is evidence-only, not an executed SHA.
Frozen refs verified:
- main 79b99e53ed218e06ece85c49af70d4cd2385ac3a
- wip/fs-identity-fix-02b-pre 6ca5feea425e8902765b4c694bb194015819a97c
- wip/fs-identity-ci-windows 63ace94492329258c196def54b8c694b3e347a99
- wip/dev-ci-01ab-diagnostics 36fc9d449a9236892764aa3cd5b2b60e2da6c999
- wip/dev-ci-02ab-full-gate 4ef6ca9e552158888cfef2596c8c1b6699718a7c
- wip/dev-ci-02c-bounded-waits 4834a55971cbeab246a69ce53382aaf70b66772f
