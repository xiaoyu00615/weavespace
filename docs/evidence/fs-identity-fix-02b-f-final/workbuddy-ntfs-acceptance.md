# FIX-02B-F · WorkBuddy local NTFS acceptance checklist

Purpose: validate the accepted FIX-02B final SHA inside the actual WorkBuddy Windows process. Run only against a disposable test project on a local NTFS volume.

## Before starting

1. Check out the exact final branch and SHA recorded in the F workflow artifact.
2. Stop other WorkBuddy instances and confirm no background Host/Store writer is using the disposable workspace.
3. Create a new disposable NTFS directory with no junctions or reparse-point ancestors. Do not use a real project or irreplaceable data.
4. Record `git rev-parse HEAD`, `git status --porcelain`, volume drive letter, and `Get-Volume -DriveLetter <letter> | Select-Object DriveLetter,FileSystem,FileSystemLabel`.
5. Start WorkBuddy from that exact checkout and open the disposable project.

## Operations to exercise

1. Create two distinct files with similar names and save distinct contents.
2. Set different aliases/tags on each file; close and reopen the project and confirm metadata does not cross-inherit.
3. Rename one file and move it into a subdirectory; confirm its metadata follows only the same object and the other file remains unchanged.
4. Save edits to the moved file; confirm the document save succeeds and any identity refresh either commits with the exact save identity or safely reports a skipped conflict.
5. Hide one file, close/reopen, unhide it explicitly, and confirm the other file's hidden state is unaffected.
6. Trash one file, close/reopen, restore it, and confirm the original payload and metadata are preserved.
7. Replace a file externally at the same path with a different file; confirm old metadata is not inherited and stale/unknown history is not silently deleted.
8. If a test fixture can safely represent an unsafe/unknown legacy identity, confirm WorkBuddy preserves it as unverified/conflicted rather than claiming, clearing, or migrating it.

## Evidence to capture

- Exact final SHA and clean `git status` before and after.
- NTFS volume evidence and confirmation that the test root is not a junction/reparse point.
- WorkBuddy screenshots or logs showing the operations and their results.
- Before/after raw Store records for the disposable project, including unchanged raw identity strings.
- Before/after `.weavespace` owner marker, manifest, and payload file list with SHA256 digests.
- Any skipped/conflicted result and its reason; do not hide or retry away a first failure.

## Pass criteria

- All operations complete without data loss or cross-file metadata inheritance.
- Exact identities remain exact; historical raw keys remain unchanged unless a proven save rebind is committed.
- Unknown/unsafe history remains preserved and unclaimed.
- Owner marker, manifest, and payload ownership remain consistent.
- No unexplained `MOVED`, `RESTORED`, or `CLEARED` result occurs when identity proof is missing.

Any failure blocks release. Preserve the complete workspace copy and logs for investigation; do not repair the evidence by hand-editing records.
