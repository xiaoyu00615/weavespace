# DEV-CI-01AB R1 — actual Windows evidence (2026-12-05)

Diagnostic commit: 6cef84f86dd94d7cf09a6e51477d9f84d68a098e; production parent: 63ace94492329258c196def54b8c694b3e347a99.
Run: https://github.com/xiaoyu00615/weavespace/actions/runs/47503713389
Job 145623196742. Artifact 15925198367, 2433 bytes, digest sha256:13a298cf3be1e7915f7ddd8e61640d603da32c047e2a4ffd04cf6a87c7644567.
Artifact link: https://github.com/xiaoyu00615/weavespace/actions/runs/47503713389/artifacts/15925198367
Artifact expires 2026-12-19T09:20:52Z. Digest is GitHub-reported, not independently downloaded/rehashed.

## Observed
- Node 22.23.5; Windows 10.0.26100. C: and D: both NTFS.
- Default os.tmpdir(): C:\Users\RUNNER~1\AppData\Local\Temp. Native resolves to C:\Users\runneradmin\AppData\Local\Temp.
- Ordinary short-path fixture: UNAVAILABLE / REPARSE_POINT; same object's native path READY. Both stat identity triples equal: 1289416398:844424930169597:1796462428064001900.
- Checkout and RUNNER_TEMP ordinary fixtures READY; all three junction negative controls rejected; notObserved=0.
- Real B2-F04 harness project-a/b UNAVAILABLE / REPARSE_POINT, project-c MISSING as expected. First open returned ERR_PROJECT_UNAVAILABLE. Race settled-before-started, before=0, after=0, same error. Cleanup completed.
- Original unchanged filtered B2-F04 timed out after 15000ms; file result cancelled=1, exit 1. No full P0 run. All three diagnostic steps failed as observed, artifact upload passed. Root cause of observed short-path rejection and B2-F04 early settlement reproduced; not yet proof all historical 80 failures share it.

## R2 controlled comparison
Run the same original B2-F04 and affected suites 101/103/110/111 with a newly owned temp directory beneath the native long path of the same default volume. Change only TEMP/TMP for the diagnostic step, restore and clean in finally. Original failing default steps remain, so workflow failure is expected regardless of control outcome. Report individual exits; never equate targeted results with P0.
