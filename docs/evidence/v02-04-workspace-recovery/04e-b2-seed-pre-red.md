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


## Final Windows PRE/RED evidence

- Fixed B1 parent: `ff8677f32ef95413b16f9de478de5cfcc688e34d`.
- Tested workflow/test SHA: `f4d0346f8fdc4a98067d918e91f8edf03f0abffe`.
- [Windows Run 48776898843](https://github.com/xiaoyu00615/weavespace/actions/runs/48776898843): completed / success.
- Job `149954981526`: all steps passed on Windows Server 2025 / Node `v22.23.5`.
- Frozen B1 controls: 8 tests / 8 pass / 0 fail / 0 skip / 0 todo.
- B2 target RED: exactly 2 tests / 0 pass / 2 fail / 0 skip / 0 todo — the only missing exports are `newTxn` and `seedSources`.
- Fixed-parent ancestry, no production diff, frozen B1 baseline identity, worktree ownership and artifact upload: pass.
- Artifact `16518257629`, `v02-04e-b2-seed-pre-red`, 1,715 bytes; GitHub SHA-256 `3b3816a57d21539deac4c7a1527f6e8fee59cbe17161c2d909cee1931dd76fdf`.

The RED failures are target capability failures, not import or harness errors. No assertions were weakened and no production code was changed.


## B2-GREEN final validation

- Final tested implementation / GREEN workflow SHA: `eac73afcef881c0b8fdafd1c809dcd9dce891711`.
- [Windows Run 48781550266](https://github.com/xiaoyu00615/weavespace/actions/runs/48781550266): completed / success.
- Job `149970994790`: all steps passed on Windows Server 2025 / Node `v22.23.5`.
- Focused strict TypeScript check of `unsaved-mark-seed.ts` and imported contracts: exit 0.
- Frozen B1 controls: 8 / 8 pass / 0 fail / 0 skip / 0 todo.
- B2 API + semantic suite: 26 / 26 pass / 0 fail / 0 skip / 0 todo.
  - 2 frozen B2 API assertions (`newTxn`, `seedSources`).
  - 24 B2 semantic tests covering timestamp/random boundaries, journal-schema compatibility, local base preservation, rebuild diagnostics, future/locked/unavailable records, quarantine, one-hop and multi-hop claims, digest mismatch, ambiguous chains, source read failure, absent/invalid terminal, deferred membership, truncated chain, verified-prefix rules, malformed transaction IDs, generator failure, and zero-write behavior.
- Fixed B1 parent ancestry, one-file production scope, frozen B1 controls and B2 RED identity, whitespace check, worktree ownership and artifact upload: pass.
- Artifact `16520977142`, `v02-04e-b2-seed-green`, 2,453 bytes; GitHub SHA-256 `611a9bc622a423d0b3173ae18558b3e3f1c5cbe0a81b116f27720bbd7a6db81b`.

## Preserved intermediate failures and workflow correction

- [Run 48777330510](https://github.com/xiaoyu00615/weavespace/actions/runs/48777330510) was an early PRE/RED rerun on the production-module commit `1be3236...`; the no-production-diff guard correctly rejected it. The run was triggered because the PRE/RED workflow incorrectly watched production source paths while several initial files were being committed. It is not the frozen RED evidence.
- The authoritative PRE/RED result remains [Run 48776898843](https://github.com/xiaoyu00615/weavespace/actions/runs/48776898843), which passed 8/8 controls and the exact 2/2 target RED assertions at the fixed PRE/RED SHA above.
- [Initial GREEN Run 48777680850](https://github.com/xiaoyu00615/weavespace/actions/runs/48777680850) exposed one B09 fixture error: a project absent from a trusted Legacy membership set is correctly dropped by policy, not carried. The fixture was corrected to include that project in the trusted set; no production assertion was weakened.
- [Run 48780683366](https://github.com/xiaoyu00615/weavespace/actions/runs/48780683366) then passed 26/26. A further hardening pass bounded caller-supplied timestamps to `Number.MAX_SAFE_INTEGER`, reused the persisted `MAX_TXN_LENGTH` constant, and added a test that the generated ID is accepted by the actual moving-journal reader.
- [Run 48781550256](https://github.com/xiaoyu00615/weavespace/actions/runs/48781550256) was another PRE/RED false rerun on a production-code change, caused by the same path-filter defect. The PRE/RED workflow was corrected in commit `253b95d028da1714b0c07242607170c0168d6524`: it no longer watches production paths and its job is frozen to the authoritative PRE/RED evidence SHA. The workflow-only follow-up run `48781696741` was correctly skipped. The original successful PRE/RED evidence remains unchanged.

## B2-V independent review — PASS

Reviewed implementation SHA `eac73afcef881c0b8fdafd1c809dcd9dce891711`, final branch diff, frozen RED test, GREEN workflow, B1 reviewed parent and raw Windows job logs.

- Production diff from fixed B1 parent is exactly one new file: `apps/shell/src/state/unsaved-mark-seed.ts` (133 lines). No existing production module was modified.
- Imports only the reviewed B1 `planSeedSources` adapter, its types, and the shared `MAX_TXN_LENGTH` / `UnsavedMark` contract.
- Static call-site scan found no `setItem`, `removeItem`, record writer, pointer writer, journal writer, repair, adoption, consume, or deletion calls in the B2 production module.
- `newTxn` emits `mv-<base36 timestamp>-<six lowercase hex digits>`; timestamps are clamped to `Number.MAX_SAFE_INTEGER`; suffix input is clamped to the valid 24-bit range; output is checked against the shared persisted transaction length limit. A GREEN test confirms generated IDs are accepted by the real moving-journal reader.
- `seedSources` delegates evidence and eligibility to B1. It returns zero or one in-memory `{from, txn}` claim, and only when a source candidate exists, quarantine is absent, no blocked reason exists, retention is complete, and the chain is not truncated.
- Invalid generated IDs and generator exceptions fail closed as `txn-unavailable`; no ID is generated when no eligible source exists.
- Public source diagnostics remain sanitized: the candidate does not expose a source transaction ID. The newly returned claim contains only the intended `from` and generated `txn`.
- Verified-prefix behavior after a broken later edge or before a cycle is explicit and tested; ambiguous chains, digest mismatch, invalid/absent terminal records, quarantine, deferred membership and truncated chains do not produce a claim.
- All semantic tests use a storage adapter whose write/remove methods throw; zero-write assertions verify storage bytes remain unchanged.
- The claim is **not durable and is not a reservation**. The six-hex suffix is probabilistic, not a cross-process uniqueness guarantee. The later journal writer must check transaction-ID collisions, handle retries/idempotency, and use its own concurrency-safe ownership protocol before persisting any claim.
- No Provider/Host/runtime wiring, autosave/restore integration, journal write, pointer update, source deletion, migration execution, document-body recovery, full P0, application-wide typecheck, build, or browser acceptance was claimed or run.

**Conclusion: 04E-B2-V PASS.** B2 is a read-only seed-result adapter and in-memory claim-intent generator only. It does not authorize durable claim persistence, source adoption, migration execution, pointer mutation, or deletion.

## Final branch and release boundary

- B2 final tested code/GREEN workflow SHA: `eac73afcef881c0b8fdafd1c809dcd9dce891711`.
- Current B2 branch head after PRE/RED workflow-only freeze: `253b95d028da1714b0c07242607170c0168d6524`.
- PR #20 remains open Draft, stacked on PR #19 at fixed B1-V parent `ff8677f32ef95413b16f9de478de5cfcc688e34d`.
- PR #19 remains open Draft; neither PR targets `main`.
- `main` remains `b1003e59d5ba7489c3b65898a04fd479fda7be38`.
- `release/v0.1-personal` remains `24c15cb9b198a787169127b0cdadcecc31d7288f`.
- No merge, release movement, or DSH activation occurred.

## Next independent gate

B2-V authorizes a separate PRE/RED stage for durable seed-claim journal integration. That stage must separately specify and test: collision-safe transaction reservation, journal write ordering, destination identity, idempotent retry/recovery, failure rollback/quarantine behavior, and cross-window concurrency limits. It must not combine pointer update or source deletion into the first persistence step. Pointer publication and source deletion remain later, separately gated operations.
