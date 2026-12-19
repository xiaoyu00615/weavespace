# NATIVE-HANDLE-08 RED-04A — exact bounds, pending queue, HANDLE_LIST canary

Status: **PASS** — fixed candidate `e22196b3ddc77f387aa4a200155901a7bc24f46c`; Windows native Run 50102412940 / job 154477232771 passed. Evidence is test-only; no production launcher, package startup, or main merge.

## Verified cases

The same 13-case pipe/protocol suite passed independently under pwsh 7.6.11 and Windows PowerShell 5.1 on Windows x64:

1. Partial header/body reads and coalesced frames.
2. Exact accepted 262,144-byte control-frame boundary.
3. Exact accepted 4,096-byte PTY-input boundary.
4. Oversized control frame rejected before body allocation.
5. Invalid UTF-8 and malformed JSON rejected.
6. Wrong session and wrong generation rejected.
7. Sequence replay rejected.
8. Oversized PTY input rejected.
9. Sixteen-credit output backpressure and ordered release.
10. Pending output queue capped at 131,072 encoded bytes; the next frame returns `QUEUE_LIMIT_EXCEEDED`.
11. Parent input disconnect observed as EOF and child exits.
12. Inheritable unnamed-event canary excluded by the exact three-entry `HANDLE_LIST`.
13. Minimal allowlisted environment block remains within the 32,767 UTF-16-character `CreateProcessW` ceiling.

The existing native async/abort checks also passed in the same native-owner job. The independent Windows/Ubuntu regression associated with this candidate completed 187/187 on each platform, with zero failures, cancellations, skips or TODOs.

## Scope and interpretation

- The 128 KiB figure is the pending-output queue only; it excludes the separate 16-frame outstanding-credit window and OS/Node stream buffers. It is not a total process-memory or whole-pipe cap.
- The canary proves that the deliberately inheritable sentinel object is not inherited through this tested `HANDLE_LIST` path. It does not enumerate every child handle or prove unrelated handles cannot arise from other Windows subsystems.
- Environment-block counts include terminating NUL characters and use the minimal allowlist `SystemRoot`, `TEMP`, `TMP`, and `WINDIR`. This is test evidence, not yet the production Host environment builder.
- The child remains a fixed inert Node fixture; no shell command, arbitrary script, user data or network access is involved.

## Next

H08-RED-04B passed 2/2 under pwsh 7.6.11 and Windows PowerShell 5.1. H08-04C remains open for combined command-line and environment-block fail-closed negative controls, including the secret-variable canary. H08 GREEN and H02 production migration remain HOLD until H08-04C, same-SHA full regression and independent Windows verification pass.
