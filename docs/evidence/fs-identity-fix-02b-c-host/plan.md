# FIX-02B-C · Host exact-identity consumer cutover

Status: HOST_SCOPED_PASS

- Parent baseline: 9a95717ba0dcfdbaac072de87d282d80796e1c21
- Branch: wip/fs-identity-fix-02b-c-host
- B Storage production baseline is immutable in this phase.
- main and all frozen branches remain untouched.

## Scope

1. Hidden classification: parse historical identity and use proof-based exact/legacy-safe comparison; unsafe or invalid history remains unverified and hidden.
2. Metadata classification and display: unprovable history is not displayed and cannot mint a resource anchor; only one provable matching candidate may be displayed.
3. Metadata save refresh: select only a unique provable pre-save candidate; never fall back to the first record when the path is ambiguous or unsupported.
4. Hidden refresh: accept a safe historical pre-save identity only when it proves a match to the current Provider identity; require usable save-side and post-save evidence.
5. Trash reconciliation: nonterminal records with unsafe/invalid identity remain conflicted; do not promote, abort, restore, or mark missing.
6. Metadata stale clear: an unsupported Provider identity capability is not evidence of absence and must return ERR_COMMAND_UNSUPPORTED without mutating Store state.
7. Structure-move metadata migration: compare historical identity to the target Provider identity by proof, while preserving the raw historical Store key.

## Explicit exclusions

- Store raw-key/CAS and historical record mutation: D stage.
- Storage Provider implementation: frozen B baseline.
- Schema, protocol, rootToken semantics, permission rules, and public response shape.
- FIX-03 inode reuse, TOCTOU, and operation-eligibility guarantees.
- Full P0 and user WorkBuddy NTFS verification: F stage.

## Stage gate

- Six C RED cases (A11, A12, A14, A16, A19, A21) must pass.
- New identity compatibility unit tests must pass.
- Full Suite 143 must show exactly four remaining D-stage RED cases (A13, A15, A17, A18), with no additional failures.
- Typecheck core and applications must pass on Windows.
- No main merge or release.

## Windows validation evidence

- Workflow run: 47527438072 (run #16), conclusion: success.
- Validated checkout SHA: c5ab664c9a977db0416777ab3e0831797223221b.
- Windows NTFS ordinary-root controls: 3/3 READY; junction controls: 3/3 REJECTED.
- Core and application typechecks: PASS.
- C-stage target RED cases: 6/6 PASS (A11, A12, A14, A16, A19, A21).
- Host identity compatibility suite: 7/7 PASS.
- Real Host metadata-migration integration: 1/1 PASS; safe legacy raw key remains unchanged after move.
- Full Suite 143: 21 PASS / exactly four expected D-stage RED (A13, A15, A17, A18).
- Owned TEMP identity verification and cleanup: PASS.
- Raw artifact ZIP: Artifact ID 15935971135; 9,905 bytes; SHA256 `ce6b36f4adc93a8b86aed705d5ea772058312bf01a2b3f535cc9ba0ffa202563`; ZIP CRC verified.
- Full P0 and WorkBuddy user NTFS verification: NOT RUN; deferred to FIX-02B-F.

C is a Host-scoped intermediate pass only. It is not a release approval and does not close D/E/F or FIX-03.
