# UI-F04-01 R4-01 — blocked shortcut consumption

Product base: 605e6bb69d52f6419f3498a49d27af70e635f8db  
RED commit: 5871db301a99326e7d39547ce3e9ba33dceb7bb7  
Branch: wip/ui-f04-01-e4-shortcut-consume

## Observed defect

At the pinned product source, `use-command-palette.ts` returned early when `acceptsPaletteShortcut(event, blocked(dialog))` was false. Since the helper included the modal-blocked condition, the matching Ctrl+Shift+P chord was not prevented. The palette correctly stayed closed, but the browser default action remained available. R3 captured a foreground Chrome Print window after the blocked chord.

## RED evidence

GitHub Windows run 47991072197, artifact 16137685240:
- Browser 156: 10/10 PASS.
- Browser 157: 4/4 PASS.
- Browser 158: `E4-BLOCKED-SHORTCUT-CONSUMED` FAIL because `defaultPrevented=false`, while the blocking dialog retained focus and the palette stayed closed.
- Browser 158 normal path: palette opened and `defaultPrevented=true`.
- All pre-browser checks passed; the failure is the intended behavioral RED, not a harness or build failure.

## Fix contract

Separate chord recognition from permission to open. A valid application chord has three dispositions:
- `ignore`: not the configured chord, composing/repeated, already handled, or conflicting modifiers.
- `consume`: the chord is valid but the palette is already open or another modal blocks it. Call `preventDefault()`, do not open the palette.
- `open`: valid chord and no blocking modal. Call `preventDefault()`, then open the palette.

The implementation does not stop propagation, move focus, or change any other modal behavior. The original shortcut acceptance helper remains as a compatibility wrapper. Browser 158 checks both the blocked and normal path using a real Chrome CDP key event and a native modal dialog. It is not a physical keyboard or Managed-mode test.


## GREEN implementation and verification

GREEN candidate: `4ebe342632d67f947e74c2256d6da7e8bb051e0a` (parent is the RED commit above). The implementation separates chord classification from permission to open:

- `apps/shell/src/commands/workbench-commands.ts:45-54`: `ignore | consume | open` disposition. A valid chord is `consume` when the palette is already open or another modal blocks it; invalid/IME/repeated/already-handled chords are `ignore`.
- `apps/shell/src/commands/use-command-palette.ts:39-49`: for both `consume` and `open`, call `preventDefault()`; only `open` invokes `openCommands()`.
- `tests/suites/155-ui-f04-command-palette.test.ts:48-61`: decision table assertions added inside the existing P05 test (suite test count unchanged).
- `tests/browser/158-ui-f04-01-blocked-shortcut-consume.test.mjs:1-57`: real Chrome CDP regression for blocked and normal paths.
- `.github/workflows/ui-f04-01-command-palette.yml` and `tools/dev/run-uif04-a11y-browser.ps1`: this branch runs browser 156/157/158 in the existing Windows workflow.

### GREEN CI

Run: https://github.com/xiaoyu00615/weavespace/actions/runs/47991450346 — completed SUCCESS on exact SHA `4ebe342632d67f947e74c2256d6da7e8bb051e0a`.

- Browser 156: 10/10 PASS.
- Browser 157: 4/4 PASS.
- Browser 158: 2/2 PASS. In the blocked-modal case, `defaultPrevented=true`, the modal retained focus, and the command palette remained closed. With no blocker, the same chord opened the palette and was prevented.
- Suite 155: 7/7 PASS.
- Original P0: 2754 tests; 2751 pass, 0 fail, 0 cancelled, 2 skipped, 1 todo; 155 suites discovered/loaded/unique; exception match true.
- Core/app typechecks, Shell build, package-boundary check, fixed-SHA check, tracked-diff check, and owned TEMP cleanup: all exit 0.
- C07 dedicated diagnostics step was skipped by the workflow's existing branch-specific condition; no C07 source was changed. The complete P0 entry point did run and pass.

Artifact `uif04-palette-47991450346-attempt-1`: 323,677 bytes; SHA256 `416d70cf937411d60b32475257f72d9fd36475d3a667b832c18f1380a74e4d30`; ZIP CRC test passed. The artifact's browser 158 JSON records both cases as `ok:true`.

This is an automated GREEN for the isolated E4 behavior, not a replacement for the foreground Managed-mode R3 retest or the user's native-picker authorization. No merge to main.
