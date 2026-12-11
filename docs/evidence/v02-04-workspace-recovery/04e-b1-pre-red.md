# V0.2-04E-B1 — Read-only migration recovery planning PRE/RED

## Fixed ancestry and stage boundary

- Parent candidate: `feat/v02-workspace-recovery` at `e09d54aecc6de1c5568e1a64e3a2c937e2be4408` (04E-A-V review passed).
- New branch: `feat/v02-workspace-recovery-b1`.
- The initial PRE/RED commit contained no production source changes. The later GREEN stage adds only the isolated read-only recovery module; no runtime wiring or migration execution.
- This is a separate stacked stage after PR #18; it does not target `main`.

## B1 goal

Prove and then implement a read-only capability for migration delivery evidence, multi-hop chain inspection, seed-source inspection, and seven-source migration planning.

B1 is **inspection and planning only**. It must not:
- write or remove any storage key;
- create transaction IDs or append/update migration journal entries;
- adopt hints/carry into runtime state;
- claim or consume source records;
- write target records or pointers;
- delete source records;
- call `repairJournal`, `writeMarksRecord`, `writePointer`, `upsertMovingEntry`, `deleteUnsavedMarks`, `consumeConfirmedMark`, or any runtime mutation port.

The new module is planned as `apps/shell/src/state/unsaved-mark-recovery.ts`. It is not wired into autosave, restore, Provider, Host, or UI during B1.

## Read-only contract to freeze

### 1. Delivery evidence

`verifyDelivery(entry, target)` is true only when:
1. target is `present`;
2. `entry.digest` is non-null;
3. target commit exists;
4. `target.commit.digest === entry.digest`;
5. `target.commit.txn` equals `entry.txn` or `null`.

Digest must be compared before transaction identity. A matching txn with a different digest is not delivery.

### 2. Chain inspection

`resolveChain(startKey, entries, readRecord)` inspects at most `MAX_CHAIN = 12` verified edges:
- `done` edge: its source must now be `absent`;
- other phases: its target must satisfy strict delivery evidence;
- same `from` with one destination: prefer unfinished over `done`, then newest timestamp;
- multiple distinct destinations: ambiguous; no prefix is safe to return;
- unreadable storage: fail closed; do not return a partial candidate;
- broken edge after a verified prefix: return the verified prefix only;
- cycle: stop before the repeated node and retain the verified prefix;
- exactly 12 edges and no 13th: `end`; a 13th edge: `truncated` at hop 12.

The resolver is read-only and does not mutate journal phases or tombstones.

### 3. Seed-source inspection

Use `planSeedSources`, not an executable `seedSources` API that returns claims:
- own record unavailable → `own-unreadable`; non-writable invalid/future identity → `own-locked`;
- own writable corruption is reported as `rebuildOwn: true`, but B1 does not rebuild it;
- moving journal unavailable/future version → `journal-unavailable`;
- parse/shape/too-large journal corruption or a present quarantine sample → report `journalQuarantined: true`, return no source candidate, and do not repair;
- absent journal without quarantine → no source candidate;
- valid journal → inspect the chain; read the terminal record; unavailable is a hard failure; absent/invalid is not a claim;
- a candidate reports source key, verified hops, terminal record and partitioned marks/carry/deferred/drop buckets only. It contains no `claims`, txn, or write authorization.

**Additional fail-closed clarification:** `partitionMarks().deferred` must never be silently omitted. If membership is unknown and any source identity is deferred, the source candidate cannot be reported as retention-complete. `drop` remains an explicit policy bucket, not permission to delete the source in B1.

### 4. Seven-source migration planning

`planMarksMigration` is read-only and performs preflight reads of source, target and pointer before deriving a plan. It must:
- include both sides' disk marks and carry;
- include dirty tabs, current-key hints, only unclaimed/pending batches explicitly bound to `from`, and adopted carry;
- use the same identity-deduped candidate set for `sourceCount` and planning;
- suppress both `from` marks and `from` carry only when strict `verifyDelivery(entry, toDisk)` succeeds;
- re-run `fitToBudget` and compute retention from the final shrunk marks/carry;
- exclude only explicitly registered pending-consume identities from the transaction retention input;
- report deferred, dropped-by-policy, lost, and retained separately;
- return digest and diagnostics, but no transaction ID, claims, side-effect callback, or source-deletion permission.

The result is descriptive evidence for a later separately gated execution stage. It is not executable by B1.

## PRE/RED test design

File: `tests/native/v02-04-workspace-recovery-b1-red.test.mjs`

- 8 frozen CONTROL tests cover existing four-state readers, raw-byte preservation, quarantine persistence, identity semantics, unknown-membership deferral, and future-version refusal.
- 4 target RED assertions require the missing read-only exports: `verifyDelivery`, `resolveChain`, `planSeedSources`, `planMarksMigration`.
- The missing module is dynamically imported with the import error caught; RED must fail at the four explicit capability assertions, not at module loading or harness setup.
- Windows workflow runs CONTROL and RED subsets separately, preserves TAP and exit codes, and proves `apps/` and `packages/` are byte-identical to the fixed parent.
- The PRE/RED gate itself does not run P0, typecheck, build, browser, or unrelated suites. The later GREEN gate adds only a focused TypeScript check of the new module and its imported contracts.

## Sequencing

1. B1-RED: establish 8/8 controls and exactly 4 target RED failures.
2. B1-GREEN: implement only the read-only module and targeted tests; no runtime integration or storage writes.
3. B1-V: independently review exact SHA, read-only call graph, delivery ordering, chain boundaries, seven-source completeness, and deferred handling.
4. Only after B1-V may a later stage propose transaction execution, claim/adoption, pointer writes, or source deletion.

## Safety invariants

- `main`, `release/v0.1-personal`, PR #18 and its tested production source remain unchanged.
- V1 remains metadata-only; no editor body/session/view state is recovered.
- No cross-window atomic-CAS claim.
- No actual claim, source deletion, autosave integration, runtime integration, release movement, or DSH activation.


## Windows PRE/RED evidence

### First attempt — validator expectation defect, preserved

- Run [48766149489](https://github.com/xiaoyu00615/weavespace/actions/runs/48766149489) on `277c42b649989c98c42f4080ae2951a2142a6c1d`.
- CONTROL was 8/8 pass. The RED process correctly produced four target assertion failures.
- The workflow validator incorrectly expected the filtered Node test run to report 12 tests with 8 skipped. Node's `--test-name-pattern=RED` reports only the four selected tests: 4 total / 0 pass / 4 fail / 0 skipped. The run therefore failed in the summary validator, not in the target assertions.
- Artifact `16513542365`, SHA-256 `9e44c0cceee5638cfeae08d66625ec16c37c23ad0860d91b720ab12514f762cb`.

### Second attempt — expected native exit propagation, preserved

- Run [48766313072](https://github.com/xiaoyu00615/weavespace/actions/runs/48766313072) on `30d9da1b0a41118c1072c75d4d5a14d78c218ed6`.
- CONTROL 8/8 and target RED 4/4 were correct, with the expected TAP totals.
- PowerShell propagated Node's expected exit code 1 after the assertion checks, causing the step to be marked failed. The validator now explicitly exits 0 only after confirming the exact four expected RED failures and rejecting import/harness errors.
- Artifact `16512806867`, SHA-256 `5bd021bd3e68323cbca25b18cdda1b2b3a896b5643f2294acd0563dd97f9fe92`.

### Final PRE/RED run — GREEN workflow, RED target

- Run [48766498225](https://github.com/xiaoyu00615/weavespace/actions/runs/48766498225) on `a41235a617aa50d665b4d1b007769d4dadd8bd40`: completed / success.
- Windows job `149919448976`: all steps successful.
- CONTROL: 8 tests / 8 pass / 0 fail / 0 skip / 0 todo.
- Target RED: 4 tests / 0 pass / 4 fail / 0 skip / 0 todo — exactly the expected missing exports: `verifyDelivery`, `resolveChain`, `planSeedSources`, `planMarksMigration`.
- Fixed parent ancestry, no production diff under `apps/` or `packages/`, whitespace check, worktree ownership and artifact upload all passed.
- Artifact `16513537951`, `v02-04e-b1-read-only-red`, 1,858 bytes; GitHub SHA-256 `6094c94d6228e2a9b77d1b6dba65a5eb93695bcab5228c0885dd096bded3187a`.

The two validator failures remain preserved as first-attempt evidence. No test assertion was weakened, no production code was changed, and no full P0/typecheck/build/browser suite was run.


## B1-GREEN focused Windows validation

- Initial B1-GREEN run: [48774795004](https://github.com/xiaoyu00615/weavespace/actions/runs/48774795004), completed / success.
- Final revalidation after the terminal-invalid clarification: tested code/workflow SHA `1c8ac4b369ba29687abd0b4db875fda6396346c5`.
- [Final Windows Run 48776350141](https://github.com/xiaoyu00615/weavespace/actions/runs/48776350141): completed / success.
- Job `149953099512`: every step passed on Windows Server 2025 with Node `v22.23.5`.
- Focused TypeScript check of `unsaved-mark-recovery.ts` and its imported contracts: exit 0.
- Combined frozen controls, four capability assertions and semantic suite: 48 tests / 48 pass / 0 fail / 0 skipped / 0 todo.
  - 8 frozen CONTROL tests.
  - 4 API presence assertions that were the four first-RED targets.
  - 36 B1 semantic tests covering delivery proof, chain selection/bounds/cycles, seed planning, seven-source planning, retention buckets, stale source binding, pointer corruption, competing migration edges, and zero-write behavior.
- Fixed-parent ancestry, one-file production scope, frozen RED file identity, whitespace check, worktree ownership and artifact upload: pass.
- Superseding artifact `16518337070`, `v02-04e-b1-read-only-green`, 2,771 bytes; GitHub SHA-256 `506b7baa287a31b71fd89b43434cbf2f254ce48e570ae43e40057970b11bb1a4`.
- Revalidation clarifies that an invalid terminal record is not a seed claim: the read-only planner keeps the local base, returns no source candidate, and performs no repair or write. The 48-test count remains unchanged.

## B1-V independent review — PASS

Reviewed the final tested SHA `1c8ac4b369ba29687abd0b4db875fda6396346c5`, the complete new production module, its imported contracts, exact branch diff, frozen RED file, and raw Windows job logs.

- Production diff from the fixed parent is exactly one new file: `apps/shell/src/state/unsaved-mark-recovery.ts` (604 lines). No existing production module was modified.
- The storage adapter exposes only `getItem`; `setItem` and `removeItem` throw. Static call-site scan found no storage-write or runtime mutation calls in the new module.
- Delivery verification compares digest before transaction identity.
- Chain resolution implements done-source absence, strict delivery verification for other phases, destination ambiguity refusal, unfinished/newest selection, unreadable fail-closed behavior, verified-prefix behavior for broken edges, cycle stopping, and the exact 12/13-hop boundary.
- Public chain hops and seed candidates are sanitized: no txn ID, claims, mutation callback, or deletion authorization is returned.
- Seed planning distinguishes own-record repairability, quarantine, future journal versions, unavailable terminal reads, absent/invalid terminal records, deferred membership, and truncated chains. A truncated chain is visible as a diagnostic but is not included in proposed marks/carry.
- Migration planning binds runtime state and current-key hints to `from`, admits unclaimed/pending batches only when explicitly bound to `from`, rejects competing unfinished destinations and invalid pointer evidence, and suppresses source marks/carry only after strict delivery proof.
- The same deduplicated candidate pool feeds planning and `sourceCount`. Deferred, dropped-by-policy, lost and retained identities are separately exposed; pending-consume identities are excluded before planning.
- No full P0, application-wide typecheck, build, browser acceptance, runtime integration, or migration execution was claimed or run.

**Conclusion: 04E-B1-V PASS.** B1 is a read-only inspection/planning capability only. It is not wired into runtime and does not authorize transaction execution, claim/adoption, pointer writes, source deletion, autosave, restore, or DSH.

## Fixed branch and release boundary

- PR #19 remains Draft and stacked on PR #18; both are open Draft PRs.
- PR #19 base remains `feat/v02-workspace-recovery` at `e09d54aecc6de1c5568e1a64e3a2c937e2be4408`.
- B1 branch tested head: `26dda8128edf763a9cfb01df994c029830260a56`.
- `main` remains `b1003e59d5ba7489c3b65898a04fd479fda7be38`.
- `release/v0.1-personal` remains `24c15cb9b198a787169127b0cdadcecc31d7288f`.
- PR #18's parent branch remains at the fixed reviewed parent; no merge or release movement occurred.


## B1-V final revalidation

- Final tested SHA `1c8ac4b369ba29687abd0b4db875fda6396346c5` includes the clarification that an invalid terminal record yields no source candidate rather than a claim or a hard failure that discards the local base.
- [Run 48776350141](https://github.com/xiaoyu00615/weavespace/actions/runs/48776350141) completed / success; focused typecheck exit 0; 48/48 tests passed; 0 fail / 0 skip / 0 todo.
- Artifact `16518337070`, SHA-256 `506b7baa287a31b71fd89b43434cbf2f254ce48e570ae43e40057970b11bb1a4`.
- This is the authoritative B1-GREEN revalidation; prior successful run `48774795004` remains preserved as historical evidence.
