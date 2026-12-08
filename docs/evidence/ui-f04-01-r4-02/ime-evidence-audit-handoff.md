# TASK UI-F04-01-R4-02 — R3 IME and evidence reconciliation (READ_ONLY)

Product source baseline: 605e6bb69d52f6419f3498a49d27af70e635f8db. This is a documentation/evidence audit only. No product/test/source edits, no Git merge, no browser interaction, no native picker interaction, no process stop/restart, no Store mutation, no directory grant.

## Why this task is independent of the user being home

The R3 report claims C5 Microsoft Pinyin composition PASS, but ChatGPT has not yet independently inspected the raw event trace. The user is away. This task is read-only: inspect the already-produced R3 evidence on disk and reconcile report counts. Do not rerun IME or ask the OS for input.

## Exact existing evidence

Expected R3 evidence root (verify actual path before reading):
D:\Workspace\validation\ui-f04-01-r3-20261207\

R3 ZIP reported SHA256 prefix/suffix: 69fb05a2…c7ef7. Prior review computed full SHA256 69fb05a285840176fe8920d3165d4df6eab9e3a4be7f3f5710601678416c7ef7; recompute from actual archive before trusting. Do not alter or replace the original archive/report.

## A. Preserve and identify sources

1. Read-only list evidence directory, report, archive and SHA256SUMS. Confirm file size, mtime and SHA256.
2. Verify original ZIP hash against the full expected digest above. If not found or mismatch, stop and report.
3. Extract a copy into a new sibling directory named r3-evidence-audit-20261208; never extract over or edit original files.
4. Save a complete file inventory (relative path, byte size, SHA256) and identify all candidate C5/IME traces. Include cdp-r3-events.jsonl, C3-keys.jsonl, any IME-specific JSON/JSONL, screenshots and environment metadata.

## B. C5 actual Microsoft Pinyin evidence

The report claims real Microsoft Pinyin and this sequence: keydown 229/Process + compositionstart/update/end, with zero command dispatch during composition. Validate from raw, timestamped, unmodified events only.

Required proof:
- identify the exact focused command-palette search input and its DOM/backend node across the event sequence;
- show OS keyboard injection source (keybd_event/SendInput) separately from CDP/synthetic input; do not call OS injection a physical hardware keyboard;
- show keydown with keyCode 229 or key Process and isComposing true where available;
- show compositionstart, one or more compositionupdate events, and compositionend in chronological order, with data/value transitions;
- show no Arrow/Enter command action, palette execution, navigation dispatch, or unexpected preventDefault/shortcut action during composition;
- show committed text after compositionend and only then normal Enter behavior if tested;
- cross-correlate timestamps, target URL, Chrome/CDP target, input mode and screenshots;
- identify any synthetic composition events or direct DOM value writes. They do not count as real IME evidence.

Verdict C5 = PASS only if the complete raw chain and zero-dispatch claim are supported. If raw events are absent, incomplete, synthetic, or uncorrelated, mark C5 NOT_VERIFIED/BLOCKED; do not reconstruct missing events from the report. Do not rerun IME while the user is away.

Code context (for correlation, not as a substitute for real input evidence):
- apps/shell/src/commands/workbench-commands.ts lines 45–46: acceptsPaletteShortcut rejects isComposing and keyCode 229.
- apps/shell/src/commands/command-palette.tsx line 63: input onKeyDown returns during native isComposing/keyCode 229.
- Existing R4-01 fix is on a separate branch; this task must inspect immutable product SHA 605e6bb only.

## C. Reconcile report inventory discrepancies

The R3 report currently states:
- C3-keys.jsonl: 111 records (97 OS keyboard + 14 CDP pointer);
- screenshots: 26;
- evidence/ax/ snapshots;
- SHA256SUMS manifest.

Prior independent review observed possible mismatches (must recompute; do not assume):
- C3-keys.jsonl may contain 191 records, including 80 additional E-phase pointer records;
- screenshots directory may contain 35 images;
- report lists evidence/ax/ but ZIP may contain only ax-snapshot.json;
- SHA256SUMS may contain an incorrect empty-file/self-hash entry while other entries match.

Produce exact actual counts and per-category breakdown. Explain report count differences with a reproducible script/query. Generate a corrected manifest for the audit copy only. Never rewrite original ZIP, original manifest or original R3-FINAL-REPORT.md.

## D. Managed E1 authorization incident — preserve boundary

R3 report states first attempt registered Desktop and was removed via official UI, then second attempt succeeded. Prior independent review of the E-phase trace found programmatic WM_SETTEXT/path entry and Enter sent to the native FolderBrowserDialog. This conflicts with the R3 handoff requirement that the user personally selects the canonical fixture in the native OS picker and explicitly prohibits automation of that picker.

Read-only inspect and document the exact evidence:
- WM_SETTEXT/UIAutomation/keyboard injection events and their target window/process;
- first Desktop selection, metadata enumeration scope, immediate official-UI revoke, commitSeq/hash evidence;
- second project-a selection method and canonicalRoot;
- durable store/revocation chain and fixture hashes.

Do not touch Desktop or any other real user path; do not recreate requests, re-open picker, grant/revoke anything, or modify Store. Mark E1 INVALID as an authorization-method failure if the automated interaction is confirmed, even if the subsequent official revoke and second registration were durable. The only acceptable future revalidation is a fresh user-operated selection when the user is home. Do not represent the Desktop metadata enumeration as “no touch”; state exactly what was enumerated and what was not read.

## E. R2 / runtime

Read-only verify current reported listeners only if safely available. R2 Chrome CDP 9230 was reported exited; do not relaunch it, do not switch Shell proxy, do not stop or restart R2/R3 services. The loss of the R2 browser process does not erase the R2 evidence and is not itself a reason to rerun R2.

## F. Deliverables

Create a new additive directory:
D:\Workspace\validation\ui-f04-01-r3-20261207\r3-evidence-audit-20261208\

Include:
- R3-EVIDENCE-RECONCILIATION.md with PASS/NOT_VERIFIED/INVALID labels per item;
- ime-event-audit.json (raw source file names, event counts, timestamps, correlation keys, no invented values);
- inventory.json and corrected SHA256SUMS.txt for the audit copy;
- audit-script.mjs or .py used to reproduce counts;
- screenshots list and AX inventory;
- exact read-only evidence for E1 automation and revocation chain;
- audit ZIP and SHA256.

Keep originals immutable. Upload the actual report and ZIP to ChatGPT for independent review. No FINAL verdict, no code fix, no native UI action, no user authorization claim. Stop if the evidence root or archive is unavailable; report UNKNOWN rather than guessing.
