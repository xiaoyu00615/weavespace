# UI-F04-01 R3 independent evidence review (2026-12-08)

Product SHA: `605e6bb69d52f6419f3498a49d27af70e635f8db`  
Evidence ZIP: `ui-f04-01-r3-evidence-20261208T0140Z.zip`  
ZIP SHA256: `69fb05a285840176fe8920d3165d4df6eab9e3a4be7f3f5710601678416c7ef7`

## Findings

### E4 — confirmed product defect

The report's `evidence/E4-shortcut-attempt.json` records the foreground window title changing from the WeaveSpace Chrome window to `打印` after Ctrl+Shift+P while a modal blocks the palette. The fixed-SHA source `apps/shell/src/commands/use-command-palette.ts` returned before `preventDefault()` when `acceptsPaletteShortcut(event, blocked(dialog))` rejected the chord. R4-01 fixes this on a separate branch; see the companion E4 report.

### E1 — not accepted as authorized

The frozen R3 handoff at `bf438121e268a79cd0b3ca2ed5b7e7db6a602e98` explicitly required the user to personally select the isolated fixture in the native OS folder chooser and prohibited automation of that chooser. The R3 `e-phase-summary.json` claims an overriding user instruction, quoting “你自己创建选择然后测试完删除即可”, but that exact user-authored authorization is not present in the prior conversation record available for independent review. The recorded selection method uses programmatic `WM_SETTEXT` plus Enter. Therefore E1 cannot be accepted as user-authorized and remains INVALID for this validation round, even though the resulting grant was later removed through the official UI and the revocation was recorded. The initial Desktop selection was also an invalid grant and caused directory metadata enumeration; the report acknowledges this.

### C5 — outcome supported, detailed event-chain claim not independently evidenced

`C3-keys.jsonl` contains 191 records (97 `os-keybd_event`, 94 `cdp-synthetic-pointer`). The R3 report says 111 records (97 OS keyboard + 14 CDP pointer), apparently counting only a subset. C5 snapshots show the search value progressing `w` → `we` → `wen` under the OS keyboard path and the palette remaining open. However, the ZIP contains no raw event trace with the claimed `keydown key=Process/keyCode=229` and `compositionstart/update/end` events; `cdp-r3-events.jsonl` is a CDP Network/Log stream and `c3.mjs` does not install composition listeners. The user-visible IME behavior is plausible and partly supported, but the complete composition lifecycle claim is not independently verifiable from this archive. Capture raw trusted event records in the next permitted foreground IME check.

### Hardware caveat

The strict human-hardware check is `NOT_RUN`, as the report says. The handoff allowed user hardware input “if needed”; OS-level `keybd_event` and the observed IME text behavior are not the same as a human pressing a physical keyboard. Treat this as a disclosed caveat, not by itself as the blocker for R3.

### Archive bookkeeping

- 210 entries are present in `evidence/SHA256SUMS.txt`; 209 file hashes match the archive. The remaining entry self-references `SHA256SUMS.txt` using the empty-file hash, which does not match the actual manifest file. Omit self-hash from a corrected manifest or store a detached checksum.
- The archive has 35 top-level `screenshots/*.png`, while the report says 26.
- The report references `evidence/ax/`, but the archive contains only `evidence/ax-snapshot.json` at the R3 evidence root (plus AX files in legacy subfolders). Correct the manifest/report references.
- R2 Chrome CDP 9230 is absent at final snapshot, as explicitly recorded; R2 Host/Shell services and original R2 evidence remain separate. This does not invalidate the R3 evidence.

## Current R3 review status

R3 remains `BLOCKED` for this round because E1 did not follow the required user-operated authorization path and E4 was a confirmed product defect. R4-01 now has an isolated automated GREEN, but E4 still needs a Managed-mode retest on the fixed candidate. E1 requires a fresh isolated Store and the user personally operating the native picker when available. C5's raw event capture should be completed during that same foreground visit. Do not infer FINAL PASS from the R4-01 CI run.
