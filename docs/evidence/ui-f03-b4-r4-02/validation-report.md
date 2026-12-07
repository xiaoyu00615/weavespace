# UI-F03-B4-R4-02 · Tab reorder and transfer candidate

2026-12-07. **`R402_CANDIDATE_GREEN / UI_BROWSER_REVIEW_OPEN / NO_MERGE`**.

- Fixed parent: `529a32e1cca2f7a2beb63b36d5cb046daed05840` (the FS-FINAL review checkpoint, not a sign-off).
- Development: `wip/ui-f03-b4-04-02-tab-move`, tested SHA `f6d6eccc085ded281ba5f2ed8c0d9295dc36fa30`.
- CI-only harness: `94361c49bfeebd366bbb4e13eed8b7b46f911442`. The Windows job checked out the development SHA, not the harness SHA.

The production Shell supports reordering within a group, transferring an existing tab to a visible group (including an empty one), and cancelling by dropping outside or pressing Escape. Transfers retain the same client ViewInstance ID and real Host View, shared document session and dirty buffer. The destination activates the moved tab; active-source fallback is the existing right/left rule. Same-document duplicates, stale/missing source or target, and unbound Live transfers are not applied. Reopening the former group chooses a fresh client ID without aliasing the moved view. No new open/close request is issued by dragging. The existing V1 write guard stays in force; no storage, Host API, schema, or prior test assertion was changed.

## Evidence

1. First deterministic RED: R402-01/02/03 failed, R402-04 passed, native exit 1; preserved log SHA-256 `ea89e75de53fe220e8f125e81075c00cd46e8160e676c0ce7b13479fb0e7b281`. The real-Host R402-05 subsequently verified zero rebind on movement and a distinct view on reopening in the original group.
2. Linux final original P0: 2730/2693/30/0/6/1 (total/pass/fail/cancel/skip/TODO), native exit 1. Untouched parent Linux control: 2725/2688/30/0/6/1, native exit 1. All 30 named failure results are the same on both; this is not a green Linux P0 claim. Candidate added five passes.
3. First [Windows NTFS run](https://github.com/xiaoyu00615/weavespace/actions/runs/47735779780) passed: ordinary NTFS 3/3 and junction rejection 3/3, type checks and Shell production build, 21/21 targeted tests, 151 P0 files and 2730/2727/0/0/2/1 full P0 results. Eleven native exits were zero. Actual [artifact 16024185047](https://github.com/xiaoyu00615/weavespace/actions/runs/47735779780/artifacts/16024185047) downloaded: 144916 bytes, all ten CRC checks passed, SHA-256 `6548a1ca0bb75eabcd89e6b5cea33ae8625bcac90de8da677a00468955bc5dc2`; independently checked the fixed target in the archived environment, exit ledger and original test summaries.

The separate HTML prototype was tested in a live cloud browser. The built repository candidate has not received a manual browser gesture review, so DOM-level interaction, appearance and touch are not signed off. Review checklist: reorder in place; move a freshly edited tab across panes and reopen in its former pane; drag outside or press Escape; reject duplicate target documents; verify tab close still works. No user workspace was used. `main` remains `79b99e53ed218e06ece85c49af70d4cd2385ac3a`. F-02 remains unsigned; no R4-03 work, merge or deployment.
