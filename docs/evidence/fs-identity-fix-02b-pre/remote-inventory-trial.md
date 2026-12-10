# FIX-02B-PRE · Remote source inventory trial

Status: SOURCE_READ_TRIAL_PASS / TOOL_FIXTURE_PASS / PRODUCTION_CUTOVER_NOT_STARTED.
Baseline: f9f81dea6188006dabd5657f18852e45064d3d43
Tree: 6f415a15a7471e8ad0c833b47f52c4b3a1303ce7
Frozen main: 79b99e53ed218e06ece85c49af70d4cd2385ac3a

## Actual remote screening
The connector returned the recursive tree without truncation. Selected all tracked TS/TSX blobs below apps/, packages/, plugins/; sorted by path. 168/168 fetch_file requests succeeded at the exact baseline, grouped into 14 batches of 12 (first batch also re-read with the uniform matcher). Returned blob SHA matched the tree entry for every file. This is connector metadata equality, not an independently computed digest of all retrieved bytes. The whole corpus was screened for /identity|\.ino\b|\.dev\b|entryFacts|trashPayloadFacts|metadataAnchor/i, excluding lines beginning with // or *. This is a textual candidate scan, not AST analysis or a proof of consumer completeness.

| Group | Files | Successfully fetched |
|---|---:|---:|
| apps/server | 25 | 25 |
| apps/shell | 104 | 104 |
| packages | 32 | 32 |
| plugins | 7 | 7 |
| Total | 168 | 168 |

Batch ranges 1–12, 13–24, 25–36, 37–48, 49–60, 61–72, 73–84, 85–96, 97–108, 109–120, 121–132, 133–144, 145–156, 157–168 each returned 12 matching SHAs.
Core candidates: storage/local-provider.ts (170 matching lines), exact-identity-reader.ts (29), exact-identity.ts (48); server.ts (173), store/file-store.ts (44), store/config.ts (17), hidden.ts (8), hidden-refresh.ts (14), metadata.ts (18), structure-change.ts (20), trash.ts (8), tree.ts (3). Counts are lexical hits, not call-site counts. Shell identity hits include workspace/session/view/activation and unsaved-mark namespaces; root-status/path-safety root identity is separate. No evidence from this scan authorizes changing those namespaces. Contract types and opaque string fields still require semantic inspection.
Test fixtures, non-TS scripts, configuration/schema, indirect aliases and dependency boundaries are not yet fully audited. See prior approved-decisions-and-store-contract.md for cutover obligations. D7/D8/D9 remain A.

## Small reusable tool
tools/dev/source-inventory.mjs: read-only CLI for a locally available Git commit (full SHA required), reads committed blobs using ls-tree and cat-file --batch, verifies Git blob digest and emits SHA-256, path and hit line numbers. Production scope matches this trial; extended scope adds selected test/tool/config file types. Reports skipped non-regular entries; refuses invalid refs, invalid UTF-8 or truncated blobs. 64 MiB buffer ceiling fails explicitly. No dependency installation or project data reads; no product runtime integration. Text matcher is heuristic, not complete semantic coverage. Output to stdout only.

Usage on a machine with the repository objects:
node tools/dev/source-inventory.mjs --ref f9f81dea6188006dabd5657f18852e45064d3d43 --scope production
node tools/dev/source-inventory.mjs --ref f9f81dea6188006dabd5657f18852e45064d3d43 --scope extended

Actual execution in the GPT Linux container, Node v22.16.0, Git 2.47.3:
- git ls-remote https://github.com/xiaoyu00615/weavespace.git refs/heads/wip/fs-identity-fix-02b-pre: exit 128, DNS could not resolve github.com.
- node --test source-inventory.test.mjs: tests 3 / pass 3 / fail 0 / skip 0 / todo 0, exit 0. Temporary real Git repositories exercised pinned commit versus dirty/untracked working tree, duplicate blobs, Unicode paths, SHA-256 and hit lines, extended scope, rejection of mutable/missing refs.
- Source SHA-256: 1c7a5c56b0457d673d2b85d7e27b3801640cf9dd2f0ddb77009f367bca92f71f
- Test SHA-256: d380b314b5d611aec02ace2601ec03cca4ebb9d43dfcaf5887c531654d261979

The CLI has not been run on the actual WeaveSpace repository or Windows. Remote 168-file screening was through the connector, independently of the fixture-tested CLI. No full engineering test or production cutover performed. This is a minimal trial, not a new mandatory platform or a claim that PRE is complete. Next: finish PRE semantic consumer and fixture inventory, then prepare complete cutover.
