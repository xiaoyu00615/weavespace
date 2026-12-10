# DEV-CI-02AB — first complete Windows gate, 2026-12-05

Status: ENVIRONMENT_PASS / FIRST_FULL_P0_PASS. Scope: historical production baseline only; no FS-IDENTITY-FIX-02B acceptance.

- Branch: wip/dev-ci-02ab-full-gate; executed SHA bb2b8467b3bdbb1764a6bb9a387f071c4b9c5586; parent 36fc9d449a9236892764aa3cd5b2b60e2da6c999; unchanged production/test baseline 63ace94492329258c196def54b8c694b3e347a99.
- Run 47504750575, attempt 1, job 145626390996; run completed/success, job completed/success. First attempt; no rerun.
- Node v22.23.5, npm 10.9.9, Windows 10.0.26100. C: and D: NTFS. Default TEMP short path C:\Users\RUNNER~1\AppData\Local\Temp; native canonical owned same-volume TEMP C:\Users\runneradmin\AppData\Local\Temp\ws-full-gate-T7WIoM. Actual os.tmpdir matches exact owned/native path. Root probe: 3/3 ordinary READY, 3/3 genuine junction REPARSE_POINT rejection, failures=0, notObserved=0.
- Native recorded exits: temp-check=0, root-controls=0, npm-root=0, npm-shell=0, typecheck-core=0, typecheck-apps=0, build-shell=0, test-p0=0, tracked-diff=0. Owned TEMP cleanup and artifact upload success.
- Original npm run test:p0: all 142 suite files loaded, 2631 tests, 2628 pass, 0 fail, 0 cancelled, 2 skipped, 1 TODO, 32757.8454 ms. No not-ok lines. Native exit 0. No test filters or retries.
- Original skip/TODO records: S4R2-08 ACL/EACCES not authorized; C-04 POSIX-only inode semantics; T3B-F1 step 0c not implemented. No change to tests.
- Historical 80 not-ok names matched 80/80 against this full-run passing names; B2-F04 passed (#520); P2-01t passed (#2389). Single green run does NOT close previous demonstrated NTFS collision or continuity/TOCTOU risks, nor validate current PRE SHA.
- Original P0 remains unchanged; independent diagnostics and original failure artifacts preserved on DEV-CI-01AB. General asynchronous fixture hardening (02C) not performed. CI workflow is scoped to this experiment branch; general CI integration remains separate.
- First-run raw 11-file artifact: https://github.com/xiaoyu00615/weavespace/actions/runs/47504750575/artifacts/15926088963 (130166 bytes; GitHub digest sha256:4f5a05b0a79b008d85efcec6cfb07e35f4d3442bd698c513a366c6fe49bedb80; expires 2026-12-19T09:33:24Z). Server-reported digest not independently downloaded/rehashed. Complete job log available at https://github.com/xiaoyu00615/weavespace/actions/runs/47504750575/job/145626390996. Selected exact lines retained in repository; not a full raw log copy.
- Evidence-only archive commit is not a new executed SHA. No production/test changes, no merge. Main/PRE/old CI/diagnostic branches checked unchanged. Next recommended: independent review of CI safety and 02C; then PRE-FINAL and FIX-02B implementation with fixed-SHA gates.
