# FIX-02B-F · Final joint acceptance

Status: ORIGINAL_F1_WINDOWS_CI_PASS / F2_ATTEMPT_01_BLOCKED / F2_R1_CLOUD_PASS / F2_ATTEMPT_02_BLOCKED_B5 / F2_R2_HARNESS_REPAIR / F2_R2_CLOUD_PASS / F2_R2_WORKBUDDY_PENDING / F3_OPEN.

- Parent E branch: `wip/fs-identity-fix-02b-e-fixture-mutation`.
- Parent E HEAD: `35cf75d7e0ddb04bcac5b31a0e5b7ceefdea38f4` (E code/test SHA `966766b445912e20919cca9a3d61611777db8ad4`, followed by E plan and independent-review documents).
- Frozen `main`: `79b99e53ed218e06ece85c49af70d4cd2385ac3a`.
- F branch: `wip/fs-identity-fix-02b-f-final-acceptance`.
- F scope: full Windows CI/P0, cross-layer owner/trash/restore acceptance, final independent review, and user's own WorkBuddy Windows NTFS validation.

## Frozen constraints

- Do not merge, rebase, or otherwise modify `main`; no release in this stage.
- No production implementation changes are planned in F. If any test exposes a defect, preserve the first failure and stop for a separately scoped fix; do not patch production in the acceptance branch.
- Do not weaken/delete assertions, add broad skips, or treat a rerun as erasing the first failure.
- Keep exact `wsid1` live identity, BigInt evidence, historical raw-key preservation, D7/A owner boundary, D8/A raw-key/no-auto-merge boundary, D9/A downgrade-safety boundary, and rootToken namespace exception.
- Distinguish cloud Windows CI from user's local WorkBuddy execution. Cloud NTFS evidence is not a substitute for local WorkBuddy evidence.
- Preserve the known FIX-03 exclusions: inode reuse, TOCTOU, and operation-eligibility guarantees are not claimed as solved by FIX-02B.

## F1 · Fixed-SHA Windows CI

- Checkout the exact workflow SHA; pin Node `v22.23.5` and record npm version.
- Establish an owned canonical TEMP on the same volume; verify actual NTFS ordinary roots and real junction negative controls (3/3 each).
- Install root and Shell dependencies with `npm ci`.
- Run core and application typechecks, Shell production build, and package check.
- Run focused cross-layer suites covering visibility/hidden, trash orchestration/concurrency/reconciliation, Provider owner/payload, metadata identity, and FIX-02B A00–A24/P05.
- Run the original `npm run test:p0` entry point, which discovers all `.test.ts` files. Require all discovered suites to load, a valid TAP summary, process exit 0, zero failures and zero cancellations. Record skip/TODO counts explicitly rather than silently treating them as passes or changing their status.
- Capture native process exit codes, full logs, exact SHA, runtime versions, volume/path facts, and identity-verified TEMP cleanup. No test mutation is performed in F; E already owns the two isolated mutation proofs.

## F2 · WorkBuddy local Windows NTFS verification

- After F1 is green, publish a WorkBuddy task bound to the final F SHA. WorkBuddy is the user's local Windows execution/verification endpoint; it must fetch that exact SHA and perform read-only verification only.
- Verify branch/HEAD and clean tracked working tree before execution; inspect `.workbuddy/` as local ignored/non-canonical material only, never commit or treat it as source evidence.
- Record Windows build, Node/npm versions, checkout path, actual volume filesystem, canonical TEMP, BigInt `dev`/`ino`/`birthtimeNs`, `reason`/status fields, NTFS ordinary-root controls, junction rejection controls, focused suites, typechecks/build, and full P0 exit/result.
- Preserve complete raw logs and native exit codes. No production/test source edits, no assertion changes, no merge. If local environment/version differs from the pinned CI runtime, record the difference explicitly; do not claim same-runtime equivalence.

## F3 · Final independent review and closure

- Re-read the final F SHA's critical production paths and compare the F diff against E: production files must remain unchanged.
- Reconcile A/B/C/D/E/F evidence and all first failures; check no workflow cancellation, incomplete artifact, skipped gate, or missing raw log is reported as PASS.
- Verify `main` remains the frozen SHA and no merge/release occurred.
- Close FIX-02B only if cloud Windows CI, focused cross-layer tests, full P0, WorkBuddy local NTFS validation, and independent review all pass. Otherwise report the exact blocking gate and keep F open.

## Acceptance language

- `WINDOWS_CI_PASS` means only the hosted Windows runner passed.
- `WORKBUDDY_LOCAL_PASS` means the user's own Windows machine completed the fixed-SHA task and supplied inspectable evidence.
- `FIX_02B_FINAL_PASS` requires both plus independent review. Never infer local success from hosted CI.
## F0 · Evidence-driven test-fixture contract corrections (test-only)

F0 may correct a stale fixture only when the existing assertion is still testing the same behavior and the fixture violates the now-frozen exact-identity input contract. No expected result, security assertion, production implementation, schema, or protocol is changed.

- Suite 86 R1-03a–d: Store-only CAS tests previously passed legacy `1:100`-style strings into write APIs that now require current exact `wsid1` identities. The test inputs now use `encodeExactIdentity`; the update-only/CAS/persistence assertions are unchanged. The pure-function R1-02d historical `1:100` fixture remains legacy-safe and unchanged.
- Suite 103 H1-B04: direct Store writes used malformed `dev:1:2` strings as current identities. The fixture now uses exact identities for the two distinct objects; the collision/no-overwrite/restart assertions are unchanged. Intentional malformed historical/client-input fixtures elsewhere in Suite 103 remain raw.
- Suite 89 P2-01q and Suite 92 R1-06e/R1-06g/R1-06j: live disk identities were read from default Number Stats. On Windows NTFS, the resulting inode text may be legacy-unsafe, which correctly forces `conflicted` under D7 before the test reaches its intended branch. These live-object fixtures now use `lstat({ bigint: true })` plus `encodeExactIdentity`; expected `aborted`, `conflicted`, and `missing` outcomes remain unchanged.
- Suite 82 P1-01o: a Store-only persistence-failure test passed `1:1`, so the new exact-identity guard rejected it before the injected rename failure. The fixture now supplies an exact `wsid1` identity; the original `ERR_PERSIST_FAILED` assertion and zero-memory-write assertion remain unchanged.

## F-stage attempt ledger (first failures preserved)

| Run | SHA | Result | Evidence |
|---|---|---|---|
| #1 `47535638252` | `7957052cf99d25a21421013830dcb74dc4f83cf2` | Failed before tests: TEMP probe imported `realpathSync` from `node:os` instead of `node:fs`; owned TEMP cleanup passed. | Artifact `15938863989`, 1,588 bytes, SHA256 `7ca24dc09a30a7c7cf115202bee8c752c13831f6c65cd4cd8e8e76bd47611a14` |
| #4 `47535842330` | `edbb3cc5d0bb73a48a2285386a02910acaab9101` | Focused suites: 229 tests, 222 pass / 7 fail, zero skip/TODO. Failures were stale exact-identity fixtures described above. | Artifact `15938992753`, 22,427 bytes, SHA256 `e9814f929c412a0e769e6417698eb0564cf78c7cc84ab9d7d225a5cbd6c173f5` |
| #5 `47536261075` | `c0be791fa39e0f19c1975f2f096b494cc8f63b02` | Intermediate fixture-adaptation attempt; focused gate failed; preserved. | Artifact `15939144559`, 22,321 bytes, SHA256 `978cbca1c8c25961b419df4b8408d68c853ee8bb4e9825175023e11b7efd2b9f` |
| #6 `47536326953` | `7e96ed9539218d508f9b34f18ea6c5b13ade3607` | Intermediate fixture-adaptation attempt; focused gate failed; preserved. | Artifact `15939492240`, 22,062 bytes, SHA256 `01ec90075178380a1aff5c2e0aa8fcdb019815bcb1b41aa2072da145063a8b1a` |
| #7 `47536353911` | `746a1699b7806fa75451beabca01b036a90e4672` | Intermediate fixture-adaptation attempt; focused gate failed; preserved. | Artifact `15939651572`, 21,740 bytes, SHA256 `a17726f008362dd7874fb0b6da1250141e2172f8bcb6a4f672e9169ffc815aa5` |
| #8 `47536381134` | `7b583aa3e47a2e57aef954c1c6542276a5c0ca91` | Intermediate fixture-adaptation attempt; focused gate failed; preserved. | Artifact `15939790857`, 21,590 bytes, SHA256 `749b692f99d6e842a176fc42d26df168394ca532e498c959c863ee163b4d7499` |
| #9 `47536405927` | `2f125ee6b00f382c413da77f8f54e52774a39f1c` | Focused cross-layer: 229/229 pass, zero skip/TODO. Full P0 loaded all 148 suites but failed one test: Suite 82 P1-01o used legacy `1:1`, so identity rejection occurred before the intended persistence-failure path. P0: 2,708 tests, 2,704 pass, 1 fail, 2 skipped, 1 TODO. | Artifact `15938669064`, 157,326 bytes, SHA256 `e075e406fd58516d91a5f66e52eb41476db5dd09550c2691193cf79bdbd1dca6` |

## Repository reference correction (audit trail)

During F tooling setup, two helper-only verifier files were accidentally created on the default branch because the optional `branch` argument was omitted. The `main` ref briefly advanced to `965c2d3301bf5f2b7a14e55403736a522a373a00`; it was immediately restored with a force-with-lease update requiring that exact observed head, back to frozen `79b99e53ed218e06ece85c49af70d4cd2385ac3a`. The `main` ref was re-read and verified at the frozen SHA. The two helper commits (`40fcdb9b82ff6b3b3300b5e71d8f83ad3644c4aa`, `965c2d3301bf5f2b7a14e55403736a522a373a00`) contained only F verifier scripts and are not referenced by `main`; no production code was committed to `main`. All F files are now explicitly written to the F branch.

## Next F gate

- Re-run focused suites and complete `npm run test:p0` on one new fixed SHA after the Suite 82 fixture correction. The P0 verifier records existing skip/TODO counts but requires zero failures/cancellations and all 148 suites loaded.
- If cloud Windows CI is green, publish the WorkBuddy local task below and wait for the user's own Windows NTFS evidence. No final FIX-02B pass before that local result and independent review.
## F1 · Final hosted Windows result

- Workflow Run #10: `47537237547`, conclusion `success`, exact checkout SHA `d2e30119c09faf15956e8f7912f7f2abdb17147e`.
- Node `v22.23.5`; npm `10.9.9`; Windows runner.
- NTFS ordinary roots: 3/3 READY. Real junction/reparse negative controls: 3/3 REJECTED.
- Core typecheck, apps typecheck, Shell build, and package-boundary check: all exit 0.
- Focused cross-layer suite: 229 tests, 229 pass, zero failures/cancellations/skips/TODOs.
- Full `npm run test:p0`: 2,708 tests; 2,705 pass; zero failures/cancellations; 2 skipped; 1 TODO; all 148/148 suites loaded.
- Tracked source diff: zero. Owned TEMP identity verification and cleanup: pass.
- Evidence artifact ID `15940380250`, 156,757 bytes, SHA256 `44ee067f97cf41316ac582ae8203488c6a8c9e08bdd888997b081bed0af3faf7`.
- This is `WINDOWS_CI_PASS` only. WorkBuddy local Windows NTFS validation has not yet run.

## Current stage disposition

- F1 hosted Windows CI: PASS.
- F2 WorkBuddy local Windows NTFS validation: PENDING user execution on exact SHA `d2e30119c09faf15956e8f7912f7f2abdb17147e` using `workbuddy-task.md` and `tools/dev/verify-fix02b-f-local.ps1`.
- F3 final closure: OPEN until the local evidence is returned and reviewed.
- Do not describe FIX-02B as finally accepted or released before F2 and F3 pass.


## F2 attempt 01 · WorkBuddy local result — BLOCKED (2026-12-06)

- Target SHA: `d2e30119c09faf15956e8f7912f7f2abdb17147e`; WorkBuddy confirmed exact detached HEAD, clean tracked/untracked worktree, no staged changes, `main == origin/main == 79b99e53`.
- Result: `BLOCKED`; the local script crashed at line 21 before evidenceRoot creation. No formal gate ran; `npm ci`, typechecks, build, package check, 16 focused suites, full P0, and NTFS positive/negative controls are all `NOT_RUN`.
- B1: `git branch --show-current` returns empty output in the task-required detached state; direct `.Trim()` invocation throws `InvokeMethodOnNull`.
- B2: the local script did not establish an owned canonical TEMP/TMP. Default TEMP resolved through an 8.3 path while `realpathSync.native` returned the long path. WorkBuddy's diagnostic A/B experiment reported Suite 103: short-path TEMP 3/22 pass and 19 fail; canonical long-path TEMP 22/22 pass. This is harness/environment normalization evidence, not a production-code failure result.
- Local runtime: Node `v22.22.2` / npm `10.9.7`; hosted F1 runtime: Node `v22.23.5` / npm `10.9.9`. Any retry must report the mismatch; it must not claim same-runtime equivalence.
- WorkBuddy-reported ZIP: `C:\Users\Administrator\AppData\Local\Temp\ws-fix02b-f-workbuddy-blocked-20261206T113631.zip`; 29,539 bytes; SHA256 `0b5244e8e6c81e7d126616d90e96d582c91dd022ef0c9412fd0e0264f501e067`. The archive was retained locally; raw ZIP was not attached to this review conversation at the time this record was written.
- Final Git state reported by WorkBuddy: HEAD unchanged at target SHA, clean worktree, zero commits, zero pushes, no merge, main untouched. Repository left detached at the target SHA.
- This attempt is a harness `BLOCKED`, not a FIX-02B production validation failure and not a local PASS.

## F2-R1 · Harness-only repair

- Repair branch: `wip/fs-identity-fix-02b-f2-harness-repair`.
- Parent: `c1e899a8be0573c2b6a18f782bbbf53150a7e4b2`.
- Scope is limited to the local verification harness, F2 task/evidence documentation, and the Windows acceptance workflow trigger. No Storage, Provider, Host, Store, Shell, schema, protocol, or production identity implementation changes are permitted.
- B1 correction: identify detached state using `git rev-parse --abbrev-ref HEAD`, which returns `HEAD` instead of an empty branch name.
- B2 correction: resolve the original TEMP parent through `realpathSync.native`; create owned canonical TEMP/TMP and a separate owned RUNNER_TEMP on the same volume; verify exact canonical paths and BigInt identities before running probes.
- B3 correction: stop all subsequent gates at the first non-zero result while still preserving logs, native exit codes, final read-only Git checks, manifest, and ZIP.
- B4 correction: set RUNNER_TEMP so the shared probe produces all three required contexts and explicitly assert 3/3 ordinary NTFS roots READY and 3/3 real junction controls REJECTED. Two controls must never be accepted as three.
- Cleanup correction: remove only the owned TEMP/RUNNER_TEMP directories after rechecking lstat BigInt dev/ino/birthtimeNs tokens and canonical paths. Evidence directory and ZIP remain outside those owned directories.
- The repaired branch must pass a new hosted Windows F1 workflow on its exact final SHA before a new WorkBuddy F2 task is issued. The original F2 BLOCKED attempt and its hash remain preserved above.


## F2-R1 · Repaired harness hosted Windows F1 — PASS

- Exact hosted validation SHA: `9ab10109273724a4b8701947c83b775ba1df3270`.
- Workflow Run #15: `47607964432`, conclusion `success`, job `145950817522`.
- Artifact: `15970745002`, 156,203 bytes, SHA256 `5dd0cea7f260db354d41443eeec3c91ad7f5940f400a3bf97e704938b0776809`.
- Detached fixed-SHA checkout assertion: PASS; `git rev-parse --abbrev-ref HEAD` returned `HEAD`.
- PowerShell parser validation of `tools/dev/verify-fix02b-f-local.ps1`: PASS.
- Canonical TEMP and real NTFS/junction checks: `default-temp`, `checkout`, `runner-temp` all observed; 3/3 ordinary NTFS roots READY and 3/3 actual junction controls REJECTED.
- Core/apps typecheck, Shell build, package check: PASS.
- Focused cross-layer: 229/229 pass, zero failures/cancellations/skips/TODOs.
- Full P0: 2,708 tests; 2,705 pass; zero failures/cancellations; 2 skipped; 1 TODO; all 148/148 suites loaded.
- Tracked source diff: zero. Owned TEMP cleanup: exit 0.
- This proves the repaired F1 hosted workflow and PowerShell syntax. It does not execute the local WorkBuddy script and does not replace F2.

The evidence-record update itself is documentation-only. The resulting branch HEAD must receive its own hosted F1 run; WorkBuddy F2 must use the exact `head_sha` from that latest successful run, not the preceding SHA above.


## F2 attempt 02 · WorkBuddy local result — BLOCKED by B5 (2026-12-06)

- Target SHA: `70751f82d46d5db6c4b079c6d1b6e7c995fb694f`; WorkBuddy confirmed exact detached HEAD, clean tracked/untracked worktree, frozen `main == origin/main == 79b99e53`.
- Result: `BLOCKED` during PREFLIGHT, before any formal gate. The 14 acceptance gates are all `NOT_RUN`; no P0, focused TAP, typecheck, build, package check, or NTFS 3/3 result was produced in this attempt.
- B5: `Invoke-LoggedStep` created each log with `Set-Content -Encoding UTF8` and then appended process output through `Tee-Object -Append`. On Windows PowerShell 5.1, Tee-Object's default append encoding is UTF-16LE, producing a mixed UTF-8-BOM/UTF-16LE file. Reading the setup log through `Get-Content` produced NUL-interleaved JSON; `ConvertFrom-Json` failed at line 212.
- Independent evidence reported by WorkBuddy: 101-byte minimal reproduction under host `5.1.26100.9818`; script `manifest.json` failure text contained 611 NUL characters; cloud F1 workflow step was explicitly named `Parse local WorkBuddy verifier without executing it` and used `shell: pwsh`, so it had not exercised the logger under target PowerShell 5.1.
- Local runtime: Windows 11 build 26200, NTFS C: and D:, Node `v22.22.2`, npm `10.9.7`; hosted runtime remains Node `v22.23.5` / npm `10.9.9`. Runtime parity remains false.
- Evidence ZIP: `C:\Users\Administrator\AppData\Local\Temp\ws-f2-r1-workbuddy-blocked-20261206T124210.zip`; 18,571 bytes; SHA256 `587422b72dc897b641462bdd9a6771df44b260828947a688bfcfc9418c888423`; 20 entries. WorkBuddy reports it was provided as a downloadable artifact in its local execution context; raw ZIP was not attached to this review context.
- Two owned temporary directories were created but not registered in `ownedDirectories` before the JSON parse exception. WorkBuddy verified their lstat identities still matched creation tokens and left them untouched rather than deleting by path alone. Final Git checks all returned 0; no commits, pushes, or merges.
- This is a harness `BLOCKED`, not a production validation failure and not a local PASS. Preserve this attempt and ZIP hash.

## F2-R2 · B5 logging repair

- New repair branch: `wip/fs-identity-fix-02b-f2-harness-repair-r2`.
- Parent SHA: `70751f82d46d5db6c4b079c6d1b6e7c995fb694f`; the R1 branch and its cloud result remain unchanged.
- Scope: local verification harness, a small shared logging helper, a PowerShell 5.1 logger regression, WorkBuddy task instructions, and the Windows acceptance workflow. No production implementation or test assertions change.
- B5 fix: replace mixed `Set-Content` + `Tee-Object -Append` logging with a single `System.IO.StreamWriter` per process log, using one explicit UTF-8-with-BOM encoding for header and all merged stdout/stderr lines.
- The main verifier dot-sources `tools/dev/fix02b-f-local-logging.ps1`; all native-step logs use the shared helper.
- New regression: `tools/dev/test-fix02b-f-local-logging.ps1`. It must run in Windows PowerShell 5.1, parse the main verifier and helper, test UTF-8 BOM and strict decoding/no NULs, re-read JSON using the same `Get-Content` / `ConvertFrom-Json` path, preserve merged stdout/stderr, and preserve native exit codes 0 and 17.
- The GitHub Actions workflow now explicitly executes this regression using `shell: powershell` before the full F1 gates. The existing `pwsh` parse-only check is not treated as a substitute.
- New F1 must pass on its exact final SHA before issuing another WorkBuddy F2 task. Keep F3 OPEN until the new local evidence is independently reviewed.


## F2-R2 cloud regression attempt · Native stderr handling — FAILED (preserved)

- Workflow Run #21: `47611423642`, exact SHA `91b625a835473998a7c98e8d43657a8aafeee20a`, job `145961745023`.
- The explicit Windows PowerShell 5.1 regression executed. Its child process wrote the expected JSON stdout, then emitted `STDERR-ENCODING-CHECK` to stderr.
- The helper's caller had `$ErrorActionPreference = 'Stop'`. Windows PowerShell 5.1 converted redirected native stderr into a `NativeCommandError` record and treated it as terminating, so the logger exited before completing the stdout/stderr and exit-code assertions.
- The run correctly skipped TEMP setup, installs, typechecks, build, package, focused tests, and P0 after the regression gate failed. Tracked diff was 0; cleanup found no owned TEMP; evidence artifact `15971173301` was uploaded (156 bytes; SHA256 `48b63671eaaa4fec4be13248512845e02bed8c73efc545013d4b18a3d92ffc5a`). The tiny artifact contains only early-run logs because the preflight stopped before environment collection.
- This failure is not an encoding regression. It exposed a second PowerShell 5.1 process-capture behavior and is retained as a separate failed attempt.

## F2-R2 · Native stderr correction

- The shared logger now temporarily sets its function-local `$ErrorActionPreference = 'Continue'` only while collecting the child process's merged output. It restores the caller's original preference in `finally`.
- Native process exit code remains the authoritative gate result; a nonzero process exit is still returned to the caller and causes fail-fast unless `-AllowFailure` is explicitly used.
- The regression now also asserts that the caller's `ErrorActionPreference` is restored after both success and nonzero child-process executions.
- The next hosted run must prove the full Windows PowerShell 5.1 round trip before any new WorkBuddy attempt.


## F2-R2 cloud regression attempt · Expected child exit-code leak — FAILED (preserved)

- Workflow Run #25: `47611605659`, exact SHA `f9f8f2094e03b24c0a7b694d874314a7f6713a02`, job `145962319485`.
- All five logger regression assertions passed under Windows PowerShell 5.1: UTF-8/BOM, `Get-Content` / `ConvertFrom-Json`, merged stdout/stderr, child exit codes 0 and 17, and restoration of caller `ErrorActionPreference`.
- The workflow step nevertheless returned exit code 1 because the intentionally executed child process exited 17 and left that value in the test script's `$LASTEXITCODE`. GitHub's PowerShell shell propagated the final nonzero native exit code despite the regression assertions printing PASS.
- The workflow correctly skipped all downstream acceptance gates, recorded tracked diff 0, and uploaded artifact `15971152409` (156 bytes; SHA256 `c6f2ceaa084497573169ab2d75e203228a6a4fe0ce1759273ed458b671e45962`). No TEMP was created; cleanup had nothing to remove.
- This is a test-wrapper exit-code leak, not a logger failure. It remains recorded as a failed F1 attempt.

## F2-R2 · Regression runner exit-code correction

- After the negative-control child exit code 17 is captured and asserted, the regression script now resets only its own `$global:LASTEXITCODE` to 0 before printing success and returning to GitHub Actions.
- The expected child exit code remains independently asserted as 17 in the returned helper result and is not masked.
- A new hosted Windows run on the final task/document SHA must pass this regression and all subsequent F1 gates before any WorkBuddy retry.


## F2-R2 · Hosted Windows F1 — PASS

- Workflow Run #28: `47611752833`, conclusion `success`; job `145962783470`.
- Exact validated SHA: `05e0dd8dd5d3e7d57372cb64ef0b9f002a71671e`.
- Windows runner: Windows Server 2022 / Windows 10.0.26100; Node `v22.23.5`; npm `10.9.9`.
- Explicit Windows PowerShell 5.1 execution: PASS. The logger regression passed UTF-8 BOM/strict decoding/no-NUL, `Get-Content` / `ConvertFrom-Json`, merged stdout/stderr, child exit codes 0 and 17, and caller `ErrorActionPreference` restoration.
- Canonical TEMP setup: PASS. Three ordinary NTFS roots `default-temp`, `checkout`, `runner-temp`: 3/3 READY. Three real junction controls: 3/3 REJECTED with `REPARSE_POINT`.
- Root and Shell `npm ci`: PASS. Core/apps typecheck, Shell build, package boundary: PASS.
- Focused cross-layer: 229/229 pass; zero failures/cancellations/skips/TODOs.
- Full P0: 2,708 tests; 2,705 pass; zero failures/cancellations; 2 skipped; 1 TODO; all 148/148 suites loaded.
- Tracked source diff: 0. Owned TEMP identity verification and cleanup: PASS (exit 0).
- Evidence artifact ID `15971073025`, 156,764 bytes, SHA256 `d5c1d85b7900d16bfa313871a602ffcc624c1d93ff5755e3c228118771e9c3d3`.
- GitHub Actions emitted a post-job npm cache reservation warning because another job was creating the same cache; this occurred after all gates, artifact upload, and cleanup, and the workflow conclusion remained `success`. It does not change the gate results.
- This is hosted F1 PASS only. WorkBuddy local F2-R2 has not yet run on this SHA; F3 remains OPEN.

The plan update itself is documentation-only. The final F2-R2 task must use the exact `head_sha` of the latest successful Windows workflow run on the final branch HEAD.
