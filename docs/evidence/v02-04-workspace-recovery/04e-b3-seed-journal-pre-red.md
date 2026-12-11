# V0.2-04E-B3 — Durable seed-claim journal reservation PRE/RED

## Fixed ancestry and stage boundary

- Parent branch: `feat/v02-workspace-recovery-b2-seed`.
- Fixed B2-V parent: `70b9db5c2596a1ae1e87d63c34e57d5bdbdf7b04`.
- New branch: `feat/v02-workspace-recovery-b3-seed-journal`.
- PRE/RED only: no production source changes, no runtime wiring, no mark-record writes, no pointer writes, no source deletion, and no migration execution.

## B3 goal

Persist the B2 in-memory `SeedClaim { from, txn }` as one durable `MovingEntry` of kind `seed`, targeting the new/current workspace key. This is a journal reservation only. It does not execute the transaction.

The new API target is:

```ts
persistSeedClaim(storage, to, claim, options?)
```

The initial entry shape is fixed:

- `kind: 'seed'`
- `from: claim.from`
- `to: to`
- `txn: claim.txn`
- `digest: null` (not delivered)
- `attempts: 0`
- `phase: 'planned'`
- `degraded: false`
- `ts: current ISO timestamp`

## Idempotency and collision contract

1. Validate both workspace keys, require `from !== to`, and validate the transaction ID against the existing persisted transaction schema.
2. Read quarantine and moving-journal state first. Unavailable, invalid/future-version, or quarantined state fails closed; B3 must not repair or clear it.
3. If the journal already contains an unfinished `kind:'seed'` entry for the same `(from,to)`, reuse and return that exact entry. Do not rewrite it, change its txn, reset attempts, clear a digest, or move its phase backwards.
4. If an unfinished `kind:'move'` entry already occupies the same `(from,to)`, refuse with an entry conflict. Also refuse if the source already has another unfinished outgoing destination, or the target already has another unfinished incoming source; either would conflict with the existing writer's transaction gate.
5. If the supplied txn already exists in any other entry or terminal tombstone, refuse as a transaction collision. Never resurrect `done` or `superseded` entries.
6. A new cycle after a `done` / `superseded` entry for the same direction must use a fresh txn and append a new entry; do not overwrite the old tombstone. The existing global MAX_MOVING / MAX_DONE policy may still evict safe terminal tombstones when capacity requires it.
7. If the journal is full of unfinished entries and no safe tombstone can be evicted, refuse. The existing `upsertMovingEntry` policy may evict only safe terminal entries.
8. New writes must use the existing `upsertMovingEntry` validation and read-back path. A true result is required before reporting the claim as persisted.

## Result contract

Success returns the exact journal entry and distinguishes:
- `persisted: true, reused: false`: this call created the new seed entry and verified it by read-back.
- `persisted: false, reused: true`: an existing unfinished seed entry for the same direction was reused without any write.

Failures are explicit and fail closed:
- `invalid-claim`
- `journal-unavailable`
- `journal-quarantined`
- `entry-conflict`
- `transaction-conflict`
- `journal-full`
- `journal-write-failed`

## Strict B3 boundary

B3 may write only `MARKS_MOVING_KEY`, through `upsertMovingEntry`. It must not:
- write or remove any `unsaved:<workspaceKey>` mark record;
- write or clear `MARKS_LAST_KEY` pointer;
- call `deleteUnsavedMarks`;
- call `writeMarksRecord` / `writeMarksForAutosave`;
- repair or clear quarantine;
- adopt or replace runtime hints/carry;
- execute migration, flush, consume, prune, or source deletion.

The journal entry is durable evidence that a seed operation is pending, not proof that any data has been delivered. `digest:null` must remain until a later, separately reviewed executor writes and verifies the target record.

## Concurrency limitation

`upsertMovingEntry` is synchronous read-modify-write with read-back, not a multi-key compare-and-swap. B3 does not claim cross-window atomic reservation. Concurrent writers to the same journal can still race between read and write. The later runtime gate must state this limit and must not claim cross-window uniqueness or exactly-once execution.

## PRE/RED test design

- Freeze the B1 CONTROL subset: 8/8 pass.
- Freeze the B2 API + semantic baseline: 26/26 pass.
- Add exactly one target RED assertion: `persistSeedClaim` is absent.
- Prove no production diff from the fixed B2-V parent.
- Preserve raw TAP, exact exits and artifact.
- No P0, app-wide typecheck, build, browser suite, runtime integration, migration execution or source deletion in PRE/RED.

## Sequencing

1. B3-RED: freeze the missing journal-reservation capability.
2. B3-GREEN: add only the journal reservation adapter and focused semantic tests.
3. B3-V: independently review idempotency, transaction collision, terminal tombstones, journal capacity, exact write scope and concurrency wording.
4. A later stage may implement migration execution (target record → pointer → source deletion → tombstone), with its own PRE/RED, GREEN and independent review. B3 does not authorize that execution.

## Safety invariants

- B1 and B2 production code and tests remain unchanged.
- `main` and `release/v0.1-personal` remain unchanged.
- PR #19 and PR #20 remain Draft; B3 is stacked on PR #20.
- No pointer publication, source deletion, migration execution, release movement or DSH activation.


## Final Windows PRE/RED evidence

- Fixed B2-V parent: `70b9db5c2596a1ae1e87d63c34e57d5bdbdf7b04`.
- Tested workflow/test SHA: `3ff25bfe8e15322c0f5e61e039712e73470f3818`.
- [Windows Run 48783164375](https://github.com/xiaoyu00615/weavespace/actions/runs/48783164375): completed / success.
- Job `149976578435`: every step passed on Windows Server 2025 / Node `v22.23.5`.
- Frozen B1 CONTROL: 8 / 8 pass / 0 fail / 0 skip / 0 todo.
- Frozen B2 API + semantic baseline: 26 / 26 pass / 0 fail / 0 skip / 0 todo.
- B3 target RED: exactly 1 / 1 expected failure, 0 pass / 0 skip / 0 todo — `persistSeedClaim` is the only missing capability.
- Fixed-parent ancestry, no production diff, frozen B1/B2 baseline identity, whitespace, worktree ownership and artifact upload: pass.
- Artifact `16521598352`, `v02-04e-b3-seed-journal-pre-red`, 2,961 bytes; GitHub SHA-256 `530c82d5c2d5091584f7724621e435f5ea80d157e7a71f720163d109686655b2`.
- The PRE/RED job is frozen to the authoritative evidence SHA in follow-up workflow-only commit `4fe18dd21c0cdc8d0e03f3e9c3a5755093cee608`; follow-up run `48783478433` was correctly skipped. Later B3 production changes cannot accidentally rerun the no-production-diff gate.

The RED failure is the intended missing API assertion. No production code changed, no baseline test was edited, and no assertion was weakened.


## B3-GREEN final validation

- Final tested implementation / GREEN workflow SHA: 11341ea61379966bbdb9956efc11ac9baab339a9.
- Windows Run 48785477810: completed / success.
- Job 149984580209: all steps passed on Windows Server 2025 / Node v22.23.5.
- Focused strict TypeScript check of unsaved-mark-seed-journal.ts and imported contracts: exit 0.
- Frozen B1 controls: 8 / 8 pass / 0 fail / 0 skip / 0 todo.
- Frozen B2 API + semantic baseline: 26 / 26 pass / 0 fail / 0 skip / 0 todo.
- B3 API + semantic suite: 30 / 30 pass / 0 fail / 0 skip / 0 todo (one frozen RED API assertion now GREEN + 29 semantic tests).
- Fixed-parent ancestry, one-file production scope, frozen B1/B2 baselines and B3 RED identity, whitespace, worktree ownership and artifact upload: pass.
- Artifact 16522504543, v02-04e-b3-seed-journal-green, 3,971 bytes; GitHub SHA-256 5f5c09e61aec38d432654df31a3c2b598a1d66fd8f71be6d2405323f36182473.

## Preserved B3-GREEN review iteration

- Initial GREEN Run 48784446370 passed the initial 25-test B3 suite.
- Independent review then identified an important coordination gap: the wrapper needed to reject a second unfinished outgoing destination from the same source and a second unfinished incoming source to the same target. Otherwise the existing writer's transaction gate could reject both pending operations.
- Added fail-closed checks for those competing directions, including the case where an otherwise reusable same-direction seed entry coexists with a competing source/target edge.
- Added B325–B328 for the conflict cases and B329 for safe retry after an ambiguous write/read-back failure. The final 30-test run above includes these fixes; no production assertions were weakened.

## B3-V independent review — PASS

Reviewed final implementation SHA 11341ea61379966bbdb9956efc11ac9baab339a9, complete production module, B1/B2 dependencies, all 29 semantic tests plus the frozen RED assertion, exact branch diff and raw Windows logs.

- Production diff from fixed B2-V parent is exactly one new file: apps/shell/src/state/unsaved-mark-seed-journal.ts (159 lines). No existing production module was modified.
- The module imports only workspace-key validation, the B2 SeedClaim type, and the existing moving-journal reader/quarantine/upsert primitives.
- Static call-site scan found no direct setItem / removeItem, mark-record writer, pointer writer, source deletion, repair, quarantine mutation, consumption, or runtime-adoption call.
- The only durable write path is upsertMovingEntry, which validates the moving-journal schema and verifies the written journal by reading it back.
- Initial entries are kind seed, digest null, phase planned, attempts 0, degraded false. This is pending intent only, never delivery proof.
- Same-direction unfinished seed retries return the exact existing entry without changing txn, digest, attempts or phase. An unfinished move in the same direction blocks the seed.
- The wrapper rejects competing unfinished outgoing destinations from the same source and competing incoming sources to the same target, matching the existing plan/writer transaction-conflict boundaries.
- A transaction ID already present in any journal entry, including a terminal tombstone, is rejected. Done/superseded entries are not resurrected. A new cycle uses a fresh txn and appends a new entry; the existing global tombstone eviction policy remains authoritative under capacity pressure.
- A journal full of unfinished entries is rejected before writing. Safe terminal entries may be evicted only through the existing upsertMovingEntry policy.
- Write exceptions, silent writes and read-back unavailability never report success. An ambiguous write that did reach storage is safely reused on the next call, preserving the original txn without a second write.
- Tests assert only MARKS_MOVING_KEY is written, no keys are removed, and no pointer or mark-record storage is touched.
- No cross-window atomic reservation is claimed. The existing synchronous read-modify-write journal remains non-CAS; simultaneous windows may still race.
- No migration execution, target record write, pointer publication, source deletion, autosave/restore integration, runtime adoption, consumption, full P0, app-wide typecheck, build or browser acceptance was run.

Conclusion: 04E-B3-V PASS. B3 provides only a durable seed-journal reservation. It does not execute or complete the migration.

## Final branch and release boundary

- Final tested B3 implementation / GREEN workflow SHA: 11341ea61379966bbdb9956efc11ac9baab339a9.
- Current B3 branch head: 11341ea61379966bbdb9956efc11ac9baab339a9.
- PR #21 remains open Draft, stacked on PR #20 at fixed B2-V parent 70b9db5c2596a1ae1e87d63c34e57d5bdbdf7b04.
- PR #20 and PR #19 remain open Draft; none target main.
- main remains b1003e59d5ba7489c3b65898a04fd479fda7be38.
- release/v0.1-personal remains 24c15cb9b198a787169127b0cdadcecc31d7288f.
- No merge, release movement or DSH activation occurred.

## Next gate

B3-V authorizes a separate PRE/RED stage for migration execution and retry progression: plan from the live seven-source set, persist the target record with txn/digest verification, publish and read back the pointer, reverify delivery, delete the source only after the final proof, and write a terminal tombstone. The executor must be restart-safe, re-plan rather than replay stale snapshots, preserve pendingConsume, and honor write barriers. This is a distinct gate; B3 itself does none of these operations.
