# V0.2-04E-B4 — Migration executor and journal retry engine PRE/RED

## Fixed ancestry and stage boundary

- Parent PR: #21, branch `feat/v02-workspace-recovery-b3-seed-journal`.
- Fixed B3-V parent: `bb6dd7e93127aa5a806156e447c42d2146a17d36`.
- New branch: `feat/v02-workspace-recovery-b4-migration-executor`.
- PRE/RED only: no production source changes, no Provider/React wiring, no pointer writes, no source deletion, and no migration execution.

## B4 goal

B1 supplies read-only chain and seven-source planning. B2 supplies read-only seed claims. B3 persists a seed claim as a journal-only reservation. B4 adds the first executor boundary:

- `runMarksMigration(args)`: preflight, create/reuse the transaction journal entry, then execute the guarded A → B → C → tombstone sequence.
- `flushMigrationJournal(currentKey, ctx, options?)`: restart-safe progression for existing unfinished entries, using storage facts rather than trusting the stored phase.

B4 adds exactly one production module: `apps/shell/src/state/unsaved-mark-migration.ts`. Existing B1/B2/B3 production modules and frozen tests remain unchanged.

## Execution contract

### 1. Preflight and transaction identity

1. Validate source/target workspace keys and require them to differ.
2. Read quarantine, moving journal, source record, target record and pointer before any migration side effect.
3. Unavailable, future-version, invalid pointer, unreadable source/target, quarantined journal or incomplete/ambiguous plan fails closed.
4. A preflight failure is zero-write and does not consume `attempts`.
5. Reuse the one unfinished entry for the same direction, preserving its original `txn` and `kind` (`seed` remains seed). Otherwise create a fresh `move` txn. Never overwrite a done/superseded tombstone.
6. Persist the updated planned entry through `upsertMovingEntry` before touching the target record. If the journal write/read-back fails, stop with no record, pointer or source write.

### 2. A — target record

- Recompute the seven-source plan from current storage and the injected state/port snapshot; never replay a stale persisted plan.
- The existing planner requires `state.workspaceKey === from`. B4 therefore accepts an explicitly source-bound state snapshot. If a retry has only a target-bound state and the target is not already verified, it must wait/fail closed rather than relabeling the state or inventing source identity.
- Require `planComplete`, `retention.complete`, no deferred membership and no lost identities.
- Write only the target record with the stable txn, `verify:true`, and `keepEmpty:true` (an empty record is still delivery evidence).
- A successful result must be verified by the existing record reader and `verifyDelivery`; `kind:'present'` alone is never proof.
- Update the journal digest/attempt count before the record write. The post-write `record-verified` phase update is best-effort only; the verified record itself is authoritative.
- `degraded` is presentation metadata, not a deletion veto. Source deletion depends on complete retention.

### 3. B — pointer

- Write the pointer only after the target record has verified.
- Pointer write/read-back is attempted at most once per executor invocation.
- The digest comes from the just-verified target record, not a stale pre-write snapshot.
- Re-read both target record and pointer after the pointer write. Any mismatch blocks source deletion.

### 4. C — source deletion and tombstone

- Reverify target delivery immediately before deleting the source.
- Delete only with the source record's exact digest/txn receipt and verify absence.
- If the source is already absent after verified target + pointer evidence, treat deletion as an already-completed step; do not rewrite target.
- Only after source absence is confirmed, upsert the same journal entry as `phase:'done'`. If tombstone persistence fails, report `journal-cleanup-pending`; the next retry must observe target/pointer/source facts and finish the tombstone without replaying A.
- Never remove the journal entry; the tombstone is required for chain recovery.

### 5. Retry, blocks and port settlement

- `planned`, `record-verified` and `blocked` are hints. Every retry rechecks `verifyDelivery`.
- A target session may replan only when a valid source-bound state snapshot is supplied. A source-only session may finish pointer/delete/tombstone only if target delivery is already verified; otherwise it blocks.
- A preflight failure does not increment attempts. A verified plan followed by an actual target-write attempt increments attempts. `force` may bypass `MAX_ATTEMPTS`; normal retry does not.
- The migration port exposes `pendingConsume()`. Those identities are excluded from the migration plan. A final atomic port settlement receives the exact plan marks/carry and the captured consumed identities only after the tombstone is durable. If settlement throws, durable completion remains true but the result reports memory-sync failure; the queue must not be silently cleared.
- Existing record/journal guards remain authoritative: no normal txn-null record write can overwrite an unfinished source/target, and consumption already refuses to write while an unfinished transaction or quarantine exists. Runtime pending-consume queuing and Provider scheduling are a later wiring gate, not part of this PRE/RED.

## Journal failure handling

- `parse` / `shape` / `too-large`: call the existing `repairJournal` only from the executor; require verified quarantine + empty-journal rebuild, then halt in quarantined state.
- `version` / `unavailable` / quarantine-read unavailable / sample conflict / repair failure: halt with journal unavailable and zero migration writes.
- Never infer an empty journal from a read failure or failed repair.

## Explicit limits

- No multi-key transaction, compare-and-swap, cross-window atomic reservation, or exactly-once claim is made. localStorage read-modify-write can race across windows.
- No Provider/React/autosave/identity-sync integration, no runtime pendingConsume queue, no application-wide typecheck, full P0, build or browser acceptance is claimed in B4.
- No DSH activation, main merge or release movement.

## PRE/RED test design

- Freeze B1 controls: 8/8.
- Freeze B2 API + semantic baseline: 26/26.
- Freeze B3 API + semantic baseline: 30/30.
- Add exactly two B4 target RED assertions: `runMarksMigration` and `flushMigrationJournal` are missing.
- Prove no production diff from the fixed B3-V parent; preserve raw TAP, exact exits and artifact.

## Sequencing

1. B4-RED: freeze the two missing executor APIs.
2. B4-GREEN: add the isolated executor module and focused semantic tests for every storage boundary and retry transition.
3. B4-V: independently review write ordering, delivery proof, pointer read-back, source deletion, tombstones, preflight/attempt behavior, restart paths and zero-write failures.
4. B5: integrate the reviewed executor with identity sync, Provider/autosave scheduling, write barriers, and a real pendingConsume queue. B4 does not silently wire itself into the UI.

## Release boundary

- B1/B2/B3 reviewed production modules and frozen tests remain unchanged.
- `main` and `release/v0.1-personal` remain unchanged.
- PR #19, #20 and #21 remain Draft; B4 is stacked on PR #21.


## Final Windows PRE/RED evidence

- Fixed B3-V parent: `bb6dd7e93127aa5a806156e447c42d2146a17d36`.
- Tested PRE/RED SHA: `de5c88d007e747fc0e3536115f3fa72c8d7bfdf7`.
- [Windows Run 48791321237](https://github.com/xiaoyu00615/weavespace/actions/runs/48791321237): completed / success.
- Job `150004847706`: every step passed on Windows Server 2025 / Node `v22.23.5`.
- Frozen B1 controls: 8 / 8 pass / 0 fail / 0 skip / 0 todo.
- Frozen B2 API + semantic baseline: 26 / 26 pass / 0 fail / 0 skip / 0 todo.
- Frozen B3 API + semantic baseline: 30 / 30 pass / 0 fail / 0 skip / 0 todo.
- B4 target RED: exactly 2 / 2 expected failures, 0 pass / 0 skip / 0 todo — missing `runMarksMigration` and `flushMigrationJournal`.
- Fixed-parent ancestry, no production diff, frozen B1/B2/B3 test identities, whitespace, worktree ownership and artifact upload: pass.
- Artifact `16525516763`, `v02-04e-b4-migration-pre-red`, 4,579 bytes; GitHub SHA-256 `2f8b41b73d3a89c9cf286b5c317cdcb1963344932f06493b59789a8c84f53f4b`.
- The PRE/RED workflow is frozen to the authoritative evidence SHA in follow-up workflow-only commit `a4ee1cba5f56ef5268b82670482e3406e1b06b6a`; follow-up run [48791870368](https://github.com/xiaoyu00615/weavespace/actions/runs/48791870368) was correctly skipped. Later B4 production changes cannot accidentally rerun the no-production-diff gate.

The two RED failures are the intended missing API assertions. No production code changed, no B1/B2/B3 baseline test was edited, and no assertion was weakened.

## Final branch and release boundary

- Current B4 branch head: `a4ee1cba5f56ef5268b82670482e3406e1b06b6a`.
- Tested PRE/RED SHA: `de5c88d007e747fc0e3536115f3fa72c8d7bfdf7`.
- B4 is stacked on PR #21 at fixed B3-V parent `bb6dd7e93127aa5a806156e447c42d2146a17d36`.
- PR #19, #20 and #21 remain open Draft; no PR targets `main`.
- `main` remains `b1003e59d5ba7489c3b65898a04fd479fda7be38`.
- `release/v0.1-personal` remains `24c15cb9b198a787169127b0cdadcecc31d7288f`.
- No merge, release movement, Provider wiring, migration execution or DSH activation occurred.

## Next action

B4-GREEN may now add only `apps/shell/src/state/unsaved-mark-migration.ts` plus its focused semantic tests and GREEN workflow. B1/B2/B3 production modules and frozen tests remain immutable. B4-V must independently review exact write ordering, retry and restart transitions, delivery proof, pointer read-back, source deletion, tombstone persistence, attempt accounting, quarantine and zero-write failure cases.
