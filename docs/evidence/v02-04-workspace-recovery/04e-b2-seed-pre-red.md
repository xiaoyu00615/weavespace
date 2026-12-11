# V0.2-04E-B2 — Seed claim result PRE/RED

## Fixed ancestry and stage boundary

- Parent branch: `feat/v02-workspace-recovery-b1`.
- Fixed B1-V parent: `ff8677f32ef95413b16f9de478de5cfcc688e34d`.
- New branch: `feat/v02-workspace-recovery-b2-seed`.
- PRE/RED only: no production source changes, no runtime wiring, no storage writes, no pointer updates, and no source deletion.

## B2 goal

Expose the architecture's read-only `seedSources` result on top of the already-reviewed B1 `planSeedSources` planner, plus a stable transaction-id generator `newTxn`.

### `newTxn`

- Format: `mv-<base36 timestamp>-<six lowercase hex digits>`.
- One new ID per newly generated seed claim.
- A retry/reuse decision belongs to the later journal/transaction stage; B2 does not persist or reuse transaction IDs.

### `seedSources`

Input: next workspace key, read-only storage, and explicit workspace mode / alive-membership state.

Success result:
- `marks`: the local base plus only fully eligible source marks.
- `carry`: the local base plus mode-mismatched source carry.
- `claims`: zero or one `{ from, txn }` intent for the verified terminal source.
- `rebuildOwn`: whether the caller may report/rebuild its own writable-corrupt record on a later authorized write.
- `journalQuarantined`: quarantine is a durable stop signal; no claim may be returned.
- diagnostics preserve the B1 source candidate, blocked reason, chain stop and truncation facts without exposing a transaction ID in the candidate itself.

Failure conditions:
- own record unavailable / future or non-writable identity;
- moving journal unavailable / unknown future version;
- any source record read unavailable;
- invalid next key;
- transaction ID generation failure.

No-claim conditions:
- no journal edge, no verified terminal source, absent or invalid terminal record;
- broken initial edge, ambiguous chain, or durable journal quarantine;
- membership-deferred source identities;
- truncated chain (the verified prefix remains diagnostic only and is not proposed);
- any result with `journalQuarantined === true`.

## Strict read-only contract

B2's `seedSources` must not call:
- `upsertMovingEntry` or any other journal writer;
- `writeMarksRecord`, `writePointer`, `deleteUnsavedMarks`;
- `repairJournal`, `quarantineMoving`, or `rebuildMovingFromScratch`;
- any runtime adoption / replacement / consume callback.

The `claims` array is an in-memory intent for a later caller. It is not a durable claim and does not authorize deletion. The provider/runtime wiring that persists seed entries is a separate later gate.

## PRE/RED test design

- Reuse the frozen B1 CONTROL subset (8 tests) to prove the read-only planner's storage and membership baseline remains intact.
- Add exactly two target RED assertions: `newTxn` and `seedSources`.
- The Windows workflow must report 8/8 CONTROL pass and exactly 2/2 target RED failures.
- The workflow must prove no production diff from the fixed B1 parent and preserve the first RED artifact.
- No P0, app-wide typecheck, build, browser suite, runtime integration, or migration execution in PRE/RED.

## Sequencing

1. B2-RED: freeze the missing API surface and prove the 8/8 controls.
2. B2-GREEN: add only the read-only seed result module and focused semantic tests.
3. B2-V: independently review claim eligibility, transaction ID uniqueness/format, chain boundaries, quarantine behavior, and zero-write call graph.
4. Only after B2-V may a later stage wire adoption and journal persistence. Transaction execution, pointer writes, and source deletion remain a separate stage.

## Safety invariants

- B1 production module and tests remain unchanged.
- `main` and `release/v0.1-personal` remain unchanged.
- PR #19 remains Draft; B2 is stacked on its branch.
- No cross-window atomic-CAS claim.
