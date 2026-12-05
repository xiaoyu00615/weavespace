# FIX-02B-D · Store historical identity compatibility cutover

Status: STORE_SCOPED_PASS

- Parent baseline: c9630da13d9091a8ef943e96b07bf382ab5f3932 (C Host-scoped pass; documentation-only closeout after validated code SHA c5ab664c9a977db0416777ab3e0831797223221b)
- Branch: wip/fs-identity-fix-02b-d-store
- Storage Provider implementation remains frozen at B.
- Host C implementation remains frozen at its accepted parent; D changes Store semantics only, plus tests/evidence.
- main remains frozen at 79b99e53ed218e06ece85c49af70d4cd2385ac3a.

## Approved decisions

- D7=A: unprovable historical trash/owner state is not auto-claimed; preserve marker, records, and payload. Manual re-claim is out of scope.
- D8=A: preserve raw historical record keys; use proof-based logical identity comparison for ownership; do not auto-merge.
- D9=A: no downgrade guarantee. Backup, stop writes, and compatibility verification; never allow known-lossy code to rewrite newer identities.
- No schema/protocol expansion; rootToken remains a separate identity namespace.

## Store scope

1. commitMetadata: select exactly one logically matching historical row by full project/root/path scope; preserve its raw identity key and merge existing fields. Multiple matches are conflict, not first-match.
2. commitMetadataClear: delete only the unique provable row for the current object; preserve unrelated history.
3. commitMetadataClearStale: remove only proven mismatches, or usable historical identities after confirmed missing; preserve unsafe/invalid rows. Unprovable current identity is a no-op.
4. commitMetadataRelocate: locate source by original raw key, then block relocation if destination contains a logically matching or unprovable candidate; preserve both sides and never deduplicate history.
5. commitMetadataUpdateIdentity: retain raw-key CAS; require an exact new commit identity; block logical or unprovable target collisions.
6. commitHidden: preserve a matching safe legacy raw key; reject unprovable old records rather than silently replacing them; explicit unhide remains independent.
7. commitHiddenUpdate: retain raw expectIdentity CAS and reject unprovable historical source identities or non-exact new save identities.

## RED targets

- A13 unique legacy-safe metadata edit preserves raw key and fields.
- A15 stale clear keeps safe match and unsafe history, removes only proven mismatch.
- A17 relocation collision preserves source and destination history.
- A18 save rebind logical collision preserves both raw records.

## Additional regression coverage

- Explicit object clear of a safe legacy record using exact current Provider identity.
- Confirmed missing cleanup preserves unsafe/invalid historical keys.
- Unprovable current identity cannot trigger stale cleanup.
- Relocation collision across legacy-safe/exact encodings is blocked.
- Hidden upsert cannot take over an unprovable historical record; matching safe raw key is retained.
- Save rebind cannot overwrite a logically matching or unprovable target record.

## Stage gate

- All four D RED cases pass without changing their assertions.
- New Store compatibility suite passes.
- Suite 143 reaches 25/25 PASS (including all pre-existing positive/security controls).
- Core and application typechecks pass on Windows.
- No Host/Provider/Store consumer changes outside this D scope, no main merge, no release.
- Full P0 and WorkBuddy NTFS verification remain deferred to F.
## Windows validation evidence

- Workflow run: 47529338735 (run #10), conclusion: success.
- Validated checkout SHA: 4d0688e55b5589510ea3f9a83727938947f2e24e.
- Windows NTFS ordinary-root controls: 3/3 READY; junction controls: 3/3 REJECTED.
- Core and application typechecks: PASS.
- C-stage regression targets: 6/6 PASS.
- Host identity compatibility suite: 7/7 PASS.
- Real Host metadata-migration integration: 1/1 PASS.
- Store historical identity compatibility suite: 12/12 PASS.
- Full Suite 143: 25/25 PASS, zero failures, zero skips; A13, A15, A17, A18 are green without editing their original assertions.
- Owned TEMP identity verification and cleanup: PASS.
- Raw artifact ZIP: Artifact ID 15936013648; 10,138 bytes; SHA256 `2351079659a4eb74c5f2e1a183e24fa56851a141e9bfaad59bf1e0d9ac30bf1e`; ZIP CRC verified.
- D9 no-downgrade operational procedure: `downgrade-safety.md`.
- Full P0 and WorkBuddy user NTFS verification: NOT RUN; deferred to FIX-02B-F.

D is a Store-scoped intermediate pass only. It is not a release approval and does not close E/F or FIX-03.

## Final D gate after raw-key CAS regression expansion

- Workflow run: 47529776150 (run #12), conclusion: success.
- Validated checkout SHA: 51252765c7f534cc745cd3e003a51944c8c3adf8.
- Store historical identity suite expanded to 15/15 PASS, including raw-key CAS strictness for both metadata and hidden refresh, and rejection of opaque identities on new metadata writes.
- Suite 143 remains 25/25 PASS, zero failures and zero skips.
- Core/app typechecks, C-stage regressions, Host suites, real move integration, NTFS controls, and owned TEMP cleanup all PASS.
- Raw artifact ZIP: Artifact ID 15936797535; 10,313 bytes; SHA256 `80046d2b3fd65cddd27f1fb9e9a39ac60507cf72dbcb2b9ed90958475f9dcaa1`; ZIP CRC verified.
