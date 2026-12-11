# V0.2-04 Workspace Recovery — PRE / RED

## Fixed baseline and branch

- V0.2-03 accepted candidate / fixed parent: `e5e614401ce55a871fc4f8e3266d236b625dc1fb`
- Parent branch: `feat/v02-adaptive-toolbar`
- V0.2-04 branch: `feat/v02-workspace-recovery`
- Current stage: PRE / RED only. No production implementation is authorized in this stage.
- V0.1 personal baseline remains `24c15cb9b198a787169127b0cdadcecc31d7288f`.
- `main` remains `b1003e59d5ba7489c3b65898a04fd479fda7be38`.
- No merge to main, no release-channel movement, no DSH activation.

## Product boundary

The current V1 workspace snapshot is metadata-only:
- It stores UI/layout, project and file-tab metadata, and marker-only `hadUnsavedChanges`.
- It does not store editor body text, `sessionId`, `viewId`, `baseVersion`, or runtime editor state.
- The restorer intentionally skips dirty files and reports pending warnings; it must not open disk content and describe it as a restored draft.
- Quick File remains outside persistence.
- This stage does not add body autosave or claim crash-safe draft recovery.

The intended V0.2-04 roadmap area is workspace recovery: safe recovery prompts, marker preservation, and identity/multi-window coordination. It is not permission to rewrite V1 or infer a project/workspace identity from a path.

## Current implementation inventory (at fixed parent)

| Area | Current behavior / boundary |
|---|---|
| `workspace-persistence.ts` | V1 metadata snapshot only; explicit omission of body and runtime session/view identity. |
| `workspace-restore.ts` | Restores UI and clean tabs; dirty tabs are not automatically reopened; no draft-body persistence. |
| `unsaved-marks.ts` | Independent marker storage, digest, pointer, moving journal and quarantine primitives. |
| `unsaved-mark-plan.ts` | Pure marker collection, identity-bound batches, retention/capacity planning. |
| `unsaved-mark-writer.ts` | Normal autosave writer; explicitly leaves quarantine 0c monotone writes, migration-journal progression, migration commit/source deletion and actual cross-key claim for later work. |
| `unsaved-mark-consumption.ts` | Same-key receipt-checked consumption only; no cross-key CAS claim. |
| `workspace-identity-sync.ts` | Updates the Host workspace identity and write gate; does not itself migrate marker records between keys. |
| `tests/suites/126–130` | Storage, write, plan, writer and runtime integration contracts, including strict fail-closed behavior. |
| `tests/browser/167-release-mark-recovery.test.mjs` | Real two-page marker-only recovery/save behavior; does not restore unsaved body text. |
| `tests/suites/10-recovery.test.ts` | Confirms committed disk state after restart; uncommitted body edits are not recovered. |

## Why historical 04E evidence is not reused

The earlier REL-FINAL-04E RED/A/B1 work was performed on a different V0.1 release-candidate ancestry and is useful as a design/test reference only. It is not evidence for this V0.2 fixed parent.

At the old B1-GREEN SHA `1e20439e614846a4135d227a2083c5069cad2ade` compared with this parent:
- `unsaved-marks.ts` differs;
- `unsaved-mark-writer.ts` differs;
- `unsaved-mark-plan.ts`, `workspace-restore.ts`, `workspace-identity-sync.ts`, and `workspace-persistence.ts` have identical blob SHAs.

Therefore the old storage RED and GREEN results cannot be transferred to this new candidate. The current branch must rerun the storage controls and RED probes on its own fixed SHA. The test logic is ported as an isolated probe, not treated as a result.

## E01–E05 first RED matrix

The new test file is `tests/native/v02-04-workspace-recovery-red.test.mjs`. It contains 8 negative controls and 4 deliberately RED expectations.

| Case | Required contract | Expected current baseline |
|---|---|---|
| E01 / T90 | With a repaired quarantine journal and a valid existing `txn=null` record, a narrowly explicit record-only monotone addition may preserve all old marks and carry, add only new dirty marks, and leave txn/degraded/pointer/journal/V1 untouched. | RED: current production path is fail-closed and has no such opt-in. |
| E02 | Same-cardinality replacement, project-identity collision, carry loss, degraded/txn changes, or empty/removal plans must remain zero-write/zero-delete. | CONTROL PASS. |
| E03 | Transaction-owned, missing/invalid/future, unavailable, conflicting or unknown journal/record states must remain zero-write. | CONTROL PASS. |
| E04 | Incomplete retention and capacity must refuse; once an eligible plan exists, quota and silent-write/readback failures must be distinguished while old bytes and non-target keys remain unchanged. | Two RED expectations: current guard refuses before reaching quota/readback; controls must still pass. |
| E05 | Quarantine must remain active across a new storage instance/restart; ordinary writes, consumption, deletion, pointer mutation and journal repair stay blocked. | One RED expectation: the proposed explicit monotone addition is not yet supported across successive writes/restart; refusal controls must pass. |

A valid RED run requires:
- All 8 CONTROL tests pass.
- Exactly the 4 named RED tests fail for their target assertions (not import, syntax, harness or environment errors).
- No skipped or TODO tests in the selected CONTROL/RED subsets beyond the expected name-pattern skips.
- Raw TAP, exact exit codes and artifact are preserved.
- Production source under `apps/` and `packages/` remains byte-identical to the fixed parent.

## Sequencing after RED

1. **04E-RED (this stage):** prove the storage capability gap with negative controls and first-run evidence. No production changes.
2. **04E-A:** if RED is confirmed, implement only a narrow storage-layer opt-in for a validated existing txn-null record plus repaired quarantine sample. Production default and ordinary autosave remain fail-closed. No pointer/log mutation, source deletion, V1 change or runtime activation.
3. **04E-A-V:** independently verify exact-SHA tests, failure paths, bytes and existing regressions.
4. **04E-B1:** read-only migration delivery/chain/plan capability; it must not authorize writes, claims or source deletion.
5. **04E-B2/B3:** only after B1 review, separately prove transaction execution and deferred consumption semantics. E08's race window must not be described as atomic CAS unless an actual single-writer protocol is proven.
6. **04E-C / browser integration:** only after isolated primitives and negative controls pass; preserve existing MR3/MR3F and strict V1 contracts.

No stage may silently restore draft bodies, claim cross-window atomicity, delete a source key from path equality, relax the V1 shape, or turn a marker into proof that content was saved.

## Safety invariants

- Historical records, carry, pointers, journal and quarantine evidence are preserved unless an exact, separately verified operation authorizes a change.
- Unknown, future-version, invalid, unavailable and conflicting states fail closed.
- No path-only workspace identity inference.
- No silent dirty-marker retirement or source deletion.
- The document body save path remains independent from marker bookkeeping.
- No changes to `main`, `release/v0.1-personal`, preview/stable refs or tags; no formal release; DSH remains disabled.


## First-run evidence — RED_CONFIRMED

Final fixed candidate:
- Branch: `feat/v02-workspace-recovery`
- Exact SHA: `a0042fc5392f2d2ae5fab076e1a92ba5414ac956`
- Fixed parent: `e5e614401ce55a871fc4f8e3266d236b625dc1fb`
- Windows workflow: [Run 48756738405](https://github.com/xiaoyu00615/weavespace/actions/runs/48756738405), attempt 1, Job `149885997123`, completed / success.
- Runtime: Windows Server 2025, Node v22.23.5.

Exact result:
- CONTROL: 8 tests / 8 pass / 0 fail / 0 skip; exit 0.
- RED: 4 tests / 0 pass / 4 fail / 0 skip; exit 1, with all four failures at the intended target assertions:
  - E01 actual refusal: `guarded` instead of the proposed monotone record-only plan.
  - E04 quota case actual refusal: `guarded` before the quota path.
  - E04 silent-write case actual refusal: `guarded` before write/readback verification.
  - E05 actual result: `false`; the proposed explicit monotone write is not supported across successive writes/restart.
- The eight controls confirm that ordinary production writes, unknown/owned/conflicting states, consumption, deletion, pointer mutation and quarantine remain fail-closed.
- Production source guard: `git diff --exit-code e5e6144... HEAD -- apps packages` passed. No production source was changed.
- Artifact `16507521351`, `v02-04-workspace-recovery-red.zip`, 2,010 bytes. Downloaded and verified locally: SHA-256 `78b3d31efe25b6f73fe5b945313241f59aeddf6e486a0faffb90fb4a1773385f`, ZIP integrity passed, exactly three entries: `recovery-control.tap`, `recovery-red.tap`, `recovery-red-exits.log`. Recorded exits are `control_exit=0` and `red_exit=1`.

Harness history retained (not treated as product failures):
- Run 48756131035: shallow checkout omitted the fixed parent; stopped before test execution, no valid RED evidence.
- Run 48756285220: tests executed (8/8 controls and 4/4 expected RED); the workflow validator incorrectly expected unselected tests in the TAP totals and treated owned TAP files as unexpected dirty files. Artifact 16507056513 retained.
- Run 48756585605: counts and owned-file handling corrected; tests again produced the expected 8/8 and 4/4 results, but PowerShell propagated the intentional native exit 1 as a step failure. Artifact 16507776848 retained.
- Run 48756738405: expected RED exit normalized only after exact TAP validation; all workflow steps completed successfully. No test assertion or production behavior was weakened.

Interpretation: RED is confirmed as a **missing, deliberately gated storage capability**, not evidence of existing data loss. The production writer's current `guarded` behavior remains safe. The next stage may implement only the narrow opt-in storage primitive from the frozen contract; ordinary autosave and all production callers must remain fail-closed until a later independent review explicitly authorizes any integration.
