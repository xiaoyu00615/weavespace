# TASK UI-F04-01-R4-01-BROWSER-REVALIDATION — VALIDATION_ONLY

Fixed source candidate: 15942a566e98409e60f2f9ff912d78f4a90051fe (derived from product 605e6bb69d52f6419f3498a49d27af70e635f8db). This is the candidate containing the minimal shortcut-consumption fix and P08/P09 tests. Before executing, confirm the full Windows gate for the same source tree has passed. Do not use this handoff branch's SHA as the product source.

Purpose: reproduce and close the R3 E4 finding: Ctrl+Shift+P was correctly prevented from opening the command palette while another modal was open, but the event was not preventDefault'ed and Chrome print preview opened.

## Safety and isolation

- Validation only. No production/test/source changes, no Git ref movement, no main merge, no Store edits.
- Preserve all R2/R3 listeners, profiles, browser windows and evidence. Do not stop/restart/rebind ports 5177/5178/5180/5182/5184/5191/5192/5194/9230/9240. Take read-only process/port ownership snapshot first.
- Create a fresh independent worktree at the fixed source candidate, owned NTFS fixtures and separate Host/Shell ports, Chrome profile, CDP port and evidence folder. No real user directories.
- Do not operate the native FolderBrowserDialog in any way. No WM_SETTEXT, UIAutomation, SendInput, keybd_event, mouse injection or scripted clicking against the native picker. This restriction is specific to native directory authorization; the web app modal shortcut test below may use OS key injection.
- Keep the browser and services open at the end. No cleanup of old R2/R3 environments.

## Required browser scenarios

Run against a live foreground Windows Chrome and real Shell/Host, not Demo, not jsdom, not a mock page.

1. Baseline with no competing modal: OS-level Ctrl+Shift+P opens the command palette once; search input receives focus; dialog visible; activeElement inside palette.
2. Open the real resource-annotation modal through normal app UI. Capture baseline foreground window, focused element, dialog state, Chrome targets and screenshot.
3. Use the existing R3 OS keyboard helper (or a newly audited user32 keybd_event wrapper) to send exactly one Ctrl+Shift+P to the foreground browser. Label the input source OS_INJECTED, not physical hardware.
4. Verify: resource-annotation modal remains open; focus remains in that modal; command palette remains closed; no command action dispatched; no browser print preview, print dialog, chrome://print target or extra print-preview window appears.
5. Repeat with the real delete-confirmation modal open (open it, but never confirm deletion). Same assertions.
6. Repeat with a visible role=menu/context menu if it is a supported blocking surface. Same assertions.
7. With modal closed, normal Ctrl+Shift+P still opens the palette. With palette already open, pressing the chord is consumed and does not reopen/close or invoke browser print.
8. Check both Ctrl+Shift+P and Meta+Shift+P behavior as applicable to Windows; preserve the product's existing accepted modifier rule.
9. Check repeated keydown/repeat does not duplicate open. Do not alter IME state; existing P05 already covers composition guard.

## Observability and evidence

- Capture the actual OS injection method and key-down/key-up timestamps.
- Install a temporary observation listener after the product listener (or inspect a dedicated test hook) to record event.defaultPrevented after dispatch. Do not change production code or force focus during measurement.
- Capture before/after document.activeElement, visibility, dialog containment, hasFocus, visibilityState, DOM command palette state, action/dispatch counters, Chrome target list, top-level window titles/handles and screenshots.
- Specifically prove no chrome://print/print-preview target or OS print-preview window appears after each blocked shortcut.
- Include raw JSONL, screenshots, environment, PID/command lines, port ownership and SHA256 manifest.
- Do not claim physical hardware input; OS injection is distinct. If the environment cannot deliver the OS-level key to the foreground browser, mark BLOCKED/NOT_RUN and preserve the attempt.
- Do not substitute CDP Input.dispatchKeyEvent for the OS-level key in the primary E4 reproduction. CDP may be used for observation only.

## Deliverables

Create a new additive evidence directory under the R3 validation root, e.g. r4-01-browser-revalidation-20261208/, and provide:
- R4-01-BROWSER-REPORT.md with each scenario PASS/FAIL/BLOCKED/NOT_RUN;
- shortcut-events.jsonl, browser-targets-before-after.json, windows-before-after.json, screenshots;
- source SHA and clean Git status;
- fixture hashes and proof no document/file write occurred;
- SHA256SUMS.txt and ZIP.

Keep the original R3 report/ZIP unchanged. Do not claim E4 closed until the real foreground browser test passes and ChatGPT independently reviews the evidence. If the PC/session is unavailable, stop and wait; do not use a different environment as a substitute.
