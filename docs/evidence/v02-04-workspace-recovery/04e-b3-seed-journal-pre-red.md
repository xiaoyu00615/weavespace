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
4. If an unfinished `kind:'move'` entry already occupies the same `(from,to)`, refuse with an entry conflict.
5. If the supplied txn already exists in any other entry or terminal tombstone, refuse as a transaction collision. Never resurrect `done` or `superseded` entries.
6. A new cycle after a `done` / `superseded` entry for the same direction must use a fresh txn and append a new entry; do not overwrite the old tombstone.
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
