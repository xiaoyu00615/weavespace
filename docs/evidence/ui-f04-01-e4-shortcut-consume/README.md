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
