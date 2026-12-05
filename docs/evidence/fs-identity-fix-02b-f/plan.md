# FIX-02B-F · Final joint acceptance

Status: F_STARTED / FINAL_ACCEPTANCE_ONLY.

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
