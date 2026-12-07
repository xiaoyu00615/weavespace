# UI-F04-01-A11Y-01 — GREEN independent CI review

2026-12-07. Verdict: A11Y_GREEN_CI_PASS / LIVE_BROWSER_AND_MANAGED_OPEN. Not F04 FINAL.
Product SHA 99701709c7b022e2e6b65ee04a553e815e333c4a; corrected RED parent e7a3f3c0c214d87935195eeeec2bb2ccce6f6f91; main 79b99e53ed218e06ece85c49af70d4cd2385ac3a. Remote heads verified. Parent comparison: one commit, five files, only two production files (palette TSX/CSS). Frozen Browser 156 blob 36d7647ab09de9a1baafae3ec24dba3d6468008e unchanged; Suite 155 unchanged by diff.

## Independently downloaded CI evidence
Run 47838443343, job 146695460500, artifact 16067962038. ZIP 208473 bytes, SHA256 31d38b6cfb5def8c88578ccbc9e116b1affa7cedb68fda2df70823ad340760b1 matches provider digest; ZIP CRC validated; 36 entries. Windows 10.0.26100.0, Node 22.23.5, npm 10.9.9, Chrome 158.0.8127.89. Exact SHA in environment and final-git. Fifteen exit-ledger entries all zero. Three ordinary NTFS roots READY and three real junctions rejected. Identity-verified TEMP cleanup. Tracked diff empty; browser environment status contains only three untracked CI-generated evidence files (ci-environment.json, ci-palette.tap, ci-volumes.json); not a clean-all-files claim.

Native Browser 156 log and assertions JSON: A01–A10 10/10 pass, native exit 0, input-mode cdp. All ten AX snapshots independently parsed:
- A01–A03 combobox/listbox with seven options; focused input; controls and active descendant; trash selected, current projects disabled.
- A04 active descendant and sole selected option move to plugins.
- A05 wrap to context panel.
- A06 diagnostics selected, current page disabled.
- A07 single plugins option selected.
- A08 empty listbox, no active descendant, polite status region.
- A09 diagnostics active/selected, native test verifies navigation.
- A10 reopening shows projects selected; diagnostics disabled, project-only options disabled on diagnostics.
Screenshot inspected: neutral grey UI, diagnostics, command palette visible, disabled items and focus ring. Actual Shell Demo, headless Chrome, no real Host/project data. Frozen harness calls environment task RED and writes first-red.log even on GREEN; native result is the authoritative 10/10 pass, original RED repository evidence unchanged. No NVDA/JAWS or physical IME claim.

Suite 155 7/7, native exit 0. Original P0 2754 total, 2751 pass, 0 fail/cancelled, 2 skip, 1 TODO, 155 unique suites; historical exceptions match. Independently compared all 2754 ordered normalized TAP result/name/directive rows to original F04 product artifact 16041557165: identical. No test suppression indicated.

## Implementation scope and residual validation
One active ID drives selection/ARIA and execution. Native button option role/tabIndex=-1, native disabled and latest-state execution guard preserved; input remains focus target. Empty status region outside listbox. No catalog, hook, Host, Core, Store, Storage, tokens, plugin or reducer changes. Remaining actual visible browser checks on final SHA: click options, native Escape/Tab/Shift+Tab, rapid close/reopen, physical Ctrl+Shift+P, real Chinese IME, editor/toolbar/context-menu and managed delete/annotation modal priority; live dirty dual-pane project B05 targeted regression; plugin/visual targeted regression and narrow viewport. No need to rerun P0 or RED locally.

## Workbuddy next gate: UI-F04-01-BROWSER-MANAGED-R2
VALIDATION_ONLY. Fetch fixed product SHA 99701709c7b022e2e6b65ee04a553e815e333c4a, detached clean isolated worktree, verify main and prior branches, use isolated Windows NTFS fixtures, new managed Store/profile. Preserve R1 and RED evidence. Do not automate native folder selection: user manually confirms one exact pre-created owned fixture root (second only if cross-project check needs it); if human unavailable record BLOCKED, continue other independent checks in Static Multi. Never register real directories, forge authorization, edit Store, weaken Origin or touch production/test files.
First resolve original test-owned pending picker by legitimate authenticated GET of same original request ID, if available. Record terminal state or expiry; if needed use orderly shutdown of verified old test-owned Host, confirm old request invalidated (410 after restart if appropriate); keep old Store/logs; verify projects empty and revocation chain. No real directory re-access. If proof unavailable mark UNKNOWN rather than claim cancellation.
Run remaining B03/B04/B05/B06 regressions in visible real Chrome on final SHA: physical shortcut, input composition (real hardware separately from CDP), modal/menu precedence, native focus containment/restoration, click disabled and enabled options, zero/disabled-only query, rapid reopen, narrow viewport. B05 dirty buffer + pane/tab membership, disk hashes, /api/save=0 for palette navigation/layout, allowed /api/edit, Quick File existing read-only path. Managed registration/removal/revocation for owned fixture only, actual delete confirmation and resource annotation dialog without confirming destructive action. Preserve screenshots, logs, AX, exact mode and hashes, first failure and final Git. Attach or publish sanitized raw R1 and corrected RED revalidation evidence (previously local only); distinguish first run from rerun. Keep user-visible Chrome alive if requested. Report per-item PASS/FAIL/BLOCKED/NOT_RUN, no source changes, no merge. Prior A11Y local revalidation summary is not independently rehashed because its attachments were not accessible. FS identity authentic-history owner risk still open. Do not start Dock or release main until F04 FINAL review.
