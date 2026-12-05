# FIX-02B-C · Host exact-identity consumer cutover

Status: IMPLEMENTATION_IN_PROGRESS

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
