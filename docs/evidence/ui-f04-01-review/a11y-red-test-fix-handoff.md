# UI-F04-01-A11Y-01 — Corrected RED browser run handoff

The independent review has created a test-only branch:
- Branch: `wip/ui-f04-01-a11y-red-test-fix`
- HEAD: `e7a3f3c0c214d87935195eeeec2bb2ccce6f6f91`
- Base RED evidence: `aa3d88bb1fe4f2bb2117975c1597083a59b8ed3d`
- Product source baseline: `594d704731048f39209d4da6e99ed23fca6234c6`

Only `tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs` changed on this branch. No product source, CSS, P0 suite, lockfile, Host/Core/Store/Storage or main change.

## What was corrected

1. A04 now derives the expected next enabled command from the existing `data-selected` visual state rather than the missing `aria-activedescendant`. It asserts the visual move first, then requires the ARIA/AX active item to match.
2. A05 now positions at the first option using `data-selected`, asserts that precondition, then sends one ArrowUp and checks visual wrap, `aria-activedescendant` and AX selected option.
3. DOM observation now selects generic `[data-command-id]` nodes rather than only buttons, and recognizes native `.disabled` or `aria-disabled="true"`. This avoids forcing the eventual GREEN implementation to use a focusable button for every listbox option.
4. A06 now checks visual disabled-item skipping independently before asserting the disabled option's AX state. A07 verifies the filtered visual active item before requiring its ARIA active descendant.\n5. Environment output now records actual Git HEAD, branch and `git status --porcelain` from the test worktree.

## Workbuddy execution task

Run the corrected RED suite only. Do not implement GREEN.

- Use a clean separate worktree at exact HEAD `e7a3f3c0c214d87935195eeeec2bb2ccce6f6f91`.
- Verify its parent/base product code is exactly `594d704731048f39209d4da6e99ed23fca6234c6`; the only difference from the published RED branch must be the test-only refinements above.
- Run against the real Shell UI at the exact product source files from that baseline. Demo mode is acceptable for this Shell-only accessibility contract; record the mode and visible page title.
- Use the existing isolated Chrome/Host/Shell only after confirming process ownership, correct port, browser target, foreground state and actual app origin. If unavailable, start an isolated instance; do not stop unrelated processes.
- Set `WS_A11Y_APP_URL` and `WS_A11Y_CDP_PORT` explicitly.
- Set `WS_A11Y_EVIDENCE` to a new external path, not the tracked evidence folder, for example `D:\\Workspace\\validation\\ui-f04-01-20261207\\a11y-red-corrected-evidence`. This preserves the original first-run logs and AX snapshots.
- The harness now records Git HEAD, branch and dirty status in `environment.json`. Confirm the actual source HEAD and clean status in the returned report.
- Run `node tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs`.
- Expected: A01–A10 fail only where the missing product semantics are asserted; A04's internal visual navigation precondition and A05's visual wrap precondition must pass before their ARIA/AX assertions fail. If either internal precondition fails, preserve the first failure and stop; do not relabel it as an ARIA-only RED.
- Preserve first corrected run output, AX snapshots, assertions JSON, environment JSON, screenshot and raw exit code. Do not overwrite the original RED branch evidence.
- Run Suite 155 unchanged and attach its raw stdout/stderr and exit code if practical; do not run full P0 without a reason.
- No source/test changes during execution, no commit to main, no push/merge, no GREEN implementation.

Return the exact HEAD, Git status, source provenance, browser version/visibility/focus, actual input mode, all A01–A10 outcomes, raw evidence path and exit codes. Stop for independent review.
