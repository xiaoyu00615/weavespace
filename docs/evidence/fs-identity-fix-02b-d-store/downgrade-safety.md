# FIX-02B D9 · Downgrade safety runbook

Decision: D9=A. This release line does not promise an in-place downgrade to code that predates exact identity support.

## Never do this

- Do not start an older WeaveSpace build against a store or project recovery area that has been written by FIX-02B.
- Do not convert wsid1 strings back to dev:ino, use Number, or hand-edit hidden/metadata/trash/manifest/owner records.
- Do not delete .weavespace, owner markers, manifests, payloads, or historical rows to make an older build start.
- Do not treat a successful parse by an older build as proof that it can safely compare or preserve the newer identities.

## Required procedure before any rollback attempt

1. Stop all WeaveSpace processes and ensure no Host/Store writer remains active.
2. Make a byte-preserving backup of the complete workspace Store directory and each affected project's .weavespace recovery directory, including config, backups, revocation log, owner marker, manifests, and payloads.
3. Record the backup file list, byte sizes, timestamps, and SHA256 digests. Keep the original live directories untouched.
4. Inspect the backup read-only. If any wsid1 identity appears in hidden, metadata, trash, owner, manifest, or payload records, block the downgrade. The older build is not approved to write this state.
5. If rollback is unavoidable, restore a complete known-good backup created before exact identities were written, into an isolated copy first. Validate that copy with the exact older build and never experiment on the live store.
6. Re-enable writes only after the chosen version has passed compatibility checks against the restored copy. Otherwise remain stopped and preserve the current store for forward recovery.

## Scope

This is an operational guardrail, not an automatic migration or downgrade feature. It does not guarantee backward compatibility and does not rewrite any schema or record. FIX-02B-F must retain a copy of this runbook in the final handoff.
