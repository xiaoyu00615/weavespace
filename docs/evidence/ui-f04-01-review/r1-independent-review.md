# UI-F04-01-BROWSER-VALIDATION-R1 — Independent Review

Date: 2026-12-07
Review type: independent evidence/code review; no product code changes.
Verdict: BROWSER_VALIDATION_BLOCKED. Do not close UI-F04-01 and do not start UI-F04-02.

## 1. Evidence availability and review limits

The Workbuddy R1 result summary is present in the conversation. The referenced local attachment `R1-FINAL-REPORT.md` and its raw screenshots/logs were not exposed as readable files in this review session. Therefore this review can independently inspect the fixed GitHub source and cross-check the reported behavior against the source contracts, but cannot recompute the local evidence hashes, inspect the actual browser screenshots, or independently replay the 214-request capture. All R1 execution results below are attributed to the Workbuddy report unless explicitly marked as source-verified.

## 2. Git baseline

Repository: `xiaoyu00615/weavespace`
- Product branch: `wip/ui-f04-01-command-palette`
- Product SHA: `594d704731048f39209d4da6e99ed23fca6234c6`
- Prior review branch: `wip/ui-f04-01-review`
- Prior review SHA: `98a2cc981134a9e9bae05d7729a7152620787980`
- main SHA: `79b99e53ed218e06ece85c49af70d4cd2385ac3a`

GitHub reads confirm the product branch still resolves to the fixed product SHA, the prior review branch still resolves to its archived report commit, and main remains at the frozen SHA. The product commit contains the seven expected F04 files; this review made no product, test, lockfile, or main changes.

## 3. R1 verdict by gate

| Gate | Workbuddy result | Independent review |
|---|---|---|
| R1-A original managed-store safety closeout | Partial | Keep PARTIAL: last picker request was still 202/PENDING; its in-memory state is unresolved |
| R1-B Static Multi environment | PASS | Contract-consistent; two isolated READY roots and registration.supported=false are expected for static mode |
| R1-C B05 dirty document / disk safety | PASS | Strong reported evidence: dirty buffer, panes/tabs and sessions retained; four fixture hashes unchanged; save=0, edit=2; raw artifacts not available here for independent re-hash |
| R1-D B03 focus | Partial | Basic focus behavior reported; keyboard active-option semantics are defective |
| R1-D B04 modal/editor/IME conflict | Partial | Context menu and repeated Enter evidence reported; real IME and several managed-only dialogs remain open |
| R1-E B06 plugin/visual regression | PASS | Reported plugin lifecycle, token and viewport checks are consistent with scope; raw captures unavailable here |
| R1-F managed-only paths | OPEN | Not tested; do not infer Managed Multi pass from Static Multi |
| B07 evidence integrity | Partial | Report paths reported, but local artifacts not accessible for this independent review |
| Overall | BROWSER_VALIDATION_BLOCKED | Correct disposition |

## 4. Source-verified findings

### 4.1 Static Multi is a supported production startup mode

At the fixed product SHA:
- `apps/server/src/main.ts` explicitly supports `--workspace <workspace.json>`.
- `apps/server/src/startup-args.ts` parses that mode as `multi`.
- `packages/project-registry/config.ts` validates a version-1 absolute-path project configuration.
- `apps/server/src/server.ts` creates the static project registry and per-project permissions from that trusted configuration.
- `GET /api/projects/registration` reports `supported: false` when no managed runtime is present.

Therefore the R1-B fallback is legitimate production behavior, not a test-only bypass. It does not prove managed registration, revocation, or OS-picker behavior.

### 4.2 R1-A pending picker is in-memory and can be safely closed without selecting a folder

The fixed `apps/server/src/server.ts` source states that pending picker records exist only in memory and that a Host restart makes the request unavailable (HTTP 410). The `runPick` flow checks `disposed` immediately after the picker returns and exits before it can settle or commit a selected folder. The Host `close()` implementation sets `disposed = true` before closing the server and releasing the managed store lock.

Recommended safe resolution:
1. Preserve the original logs, request ID, Store snapshot, and revocation evidence.
2. Do not click or accept the native folder dialog.
3. Wait until the configured 120-second picker timeout has elapsed from the original request start, then query the same request ID using a valid session token. Record the actual result (expected terminal timeout/unavailable if the dialog has not been accepted).
4. If it remains pending beyond the configured timeout, gracefully stop only the verified original test-owned Host process. Do not terminate the user's browser, cloud computer, or unrelated process.
5. Restart the same isolated managed Host against the same preserved Store only if needed for verification; the old in-memory request must then return 410. Record this as lifecycle invalidation, not as a user cancellation.
6. Recheck project list, Store hash, revocation chain, and absence of project mutations.

Do not use `projects: []` alone to claim all process-local picker state is gone.

### 4.3 Confirmed accessibility defect in command selection

Source reviewed:
- `apps/shell/src/commands/command-palette.tsx`
- `apps/shell/src/commands/use-command-palette.ts`

The search input has `aria-controls`, but no `role="combobox"`, `aria-expanded`, or `aria-activedescendant`. The list is a labelled `ul`, and the selectable buttons only expose `data-selected` for CSS. Arrow-key navigation changes `activeId` while focus remains on the search input. No selected/active option state is exposed through the accessibility tree.

This matches the Workbuddy AX-tree observation. It is a confirmed accessibility defect, not merely a missing preferred attribute. Keyboard and screen-reader users cannot reliably discover which command will execute when Enter is pressed.

Create a narrow follow-up: `UI-F04-01-A11Y-01`.
- Freeze product SHA `594d704731048f39209d4da6e99ed23fca6234c6`.
- Add a failing accessibility/interaction test first (RED).
- Choose and implement one coherent accessible pattern (e.g. combobox + listbox + active descendant, or a true roving-focus list); do not mix partial patterns.
- Expose the currently executable option, disabled options, empty results, and active selection to the accessibility tree.
- Preserve current search, wraparound navigation, disabled-command skipping, IME guard, one-shot Enter, native dialog containment, and focus restoration.
- Verify with browser accessibility tree and keyboard interaction, not source-string assertions alone.
- Keep implementation on a separate branch. Do not weaken tests or merge into main.

## 5. Remaining browser gates

Managed Multi supplement must cover only behavior that Static Multi cannot:
- real OS picker with a user manually selecting only a freshly created isolated fixture directory;
- project registration/removal/revocation lifecycle and the resulting Store evidence;
- opening (not confirming) the existing delete confirmation dialog and verifying palette priority;
- the actual resource annotation dialog and palette priority;
- real hardware Chinese IME composition while the editor and command palette are in relevant states.

Do not automate the Windows FolderBrowserDialog tree. Ask the user to make the one exact selection in the visible dialog when required. If user confirmation is unavailable, retain MANAGED_ONLY_OPEN and do not fake the result.

Revalidate the physical shortcut only with the Chrome window actually foreground/visible. The prior OS-level Ctrl+Shift+P success from the first browser run remains valid evidence for that earlier run; the R1 hidden-page attempt is NOT_RUN, not a regression.

## 6. Final disposition

- B05 core document/disk safety: reported PASS; no regression indicated.
- B06 plugin/visual: reported PASS.
- Static Multi fallback: source-verified as legitimate.
- A11Y: confirmed defect; requires a narrow RED-first fix and validation.
- R1-A: pending picker lifecycle must be closed/verified.
- Managed-only browser gates and real IME: OPEN.
- Raw R1 evidence: not independently inspectable in this session.

Overall: `BROWSER_VALIDATION_BLOCKED`.
Do not mark UI-F04-01 FINAL. Do not start UI-F04-02 Dock. Do not change the product branch or main.
