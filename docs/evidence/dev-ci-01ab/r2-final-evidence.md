# DEV-CI-01AB R2 — observed diagnostic acceptance

Date 2026-12-05. Status DIAGNOSIS_CONFIRMED / CONTROL_PASS / FULL_P0_NOT_RUN.

- Historical production/CI base: 63ace94492329258c196def54b8c694b3e347a99.
- R1 diagnostic execution SHA: 6cef84f86dd94d7cf09a6e51477d9f84d68a098e; run 47503713389, job 145623196742, artifact 15925198367 (3 files, 2433 bytes, GitHub digest sha256:13a298cf3be1e7915f7ddd8e61640d603da32c047e2a4ffd04cf6a87c7644567).
- R2 execution SHA: 083e3fbf58eef1b402c3acc20167d2a90a20313c; run 47503961984, job 145623959571, artifact 15926201622 (9 files, 13699 bytes, GitHub digest sha256:e0edf9c074cfea23557a0345abf34469bc8895c84e1b14ac9a13c77c2692a827).
- Runs both failure intentionally preserve default environment failures. R2 canonical control step success; six exit codes 0.
- Root cause observed on Runner: default C: temporary path RUNNER~1 differs from native runneradmin long path. Same directory and bigint identity, different production classification. Native ordinary directory READY; all three junction controls rejected. No production relaxation.
- Independent B2-F04 diagnostic in default environment: early settle ERR_PROJECT_UNAVAILABLE, client open calls 0 -> 0. Original filtered test timed out 15000ms (cancelled=1, exit 1). In canonical same-volume TEMP/TMP: A/B READY, C MISSING, started reached (1 -> 2 calls), original filtered B2-F04 pass 1/1.
- Original unchanged isolated suites in canonical environment: 101 33/33; 103 22/22; 110 43/43; 111 49/49. Total 147/147; including B2-F04 148/148, fail/cancelled/skipped zero. All 80 historical not-ok names appear among controlled ok names (see mapping). Name matching does not prove identical runtime order or full-P0 interaction coverage.
- Evidence files retain exact log output lines selected from decoded GitHub Job logs. Full uploaded diagnostic artifacts are linked below, expire 2026-12-19. Artifact digests are server-reported, not locally rehashed.
- No production files, original test assertions, or test:p0 entry changed. This evidence-only commit is not a newly executed SHA. Next: dedicated CI environment normalization + full P0 using fixed production SHA; async fixture bounded diagnostic design remains separate, no change to original assertion in this task. Product short-path behavior is separate security decision, not relaxed.

R1: https://github.com/xiaoyu00615/weavespace/actions/runs/47503713389/artifacts/15925198367
R2: https://github.com/xiaoyu00615/weavespace/actions/runs/47503961984/artifacts/15926201622
