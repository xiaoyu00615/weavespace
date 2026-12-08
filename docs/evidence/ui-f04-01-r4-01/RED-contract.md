# UI-F04-01 R4-01 — blocked shortcut consumption

Status: RED contract committed; Windows execution pending. Product baseline is immutable 605e6bb69d52f6419f3498a49d27af70e635f8db (wip/fs-create-c07-green). This branch is isolated and must not merge to main.

## Evidence-backed defect

R3 report (2026-12-08) records E4: while another modal is open, Ctrl+Shift+P does not open the command palette (correct), but is not preventDefault'ed and Chrome print preview opens (incorrect). Source review of the fixed product confirms the cause at apps/shell/src/commands/use-command-palette.ts:43-45: acceptsPaletteShortcut(event, blocked(dialog)) returns false for a blocked modal, so execution exits before event.preventDefault() at the next line.

The helper at apps/shell/src/commands/workbench-commands.ts currently conflates chord recognition with modal admission by including !blocked in acceptsPaletteShortcut.

## RED contract

Added F04-P08 to tests/suites/155-ui-f04-command-palette.test.ts. It requires a recognized shortcut to be consumed (preventDefault called) when:
- another modal blocks opening: consumed, not opened;
- the palette itself is already open: consumed, not reopened;
- no modal blocks: consumed and opened exactly once;
- non-shortcut input: not consumed and not opened.

The new helper consumePaletteShortcut is intentionally absent at this RED commit. The test must fail for the missing contract, not because the test runner or TypeScript compilation failed.

## GREEN implementation intent

Introduce a small pure helper which separates shortcut recognition from whether opening is permitted. For a recognized chord, always call preventDefault; call open() only when the palette is closed and no competing modal/menu blocks it. Keep all existing IME (isComposing, keyCode 229), repeat, modifier, and defaultPrevented guards. Wire the global listener to the helper. Do not change dialog focus, modal precedence, command execution, or action allowlist.

## Verification

Windows CI workflow .github/workflows/ui-f04-01-r4-01-shortcut-consume.yml runs pinned Node 22.23.5, root typecheck, full P0, and archives native logs even on RED. First RED result must be preserved. After GREEN, require full P0, unchanged original 155-suite discovery count, the expected one additional P0 test, and targeted browser revalidation of blocked modal shortcut consumption. R3 native E4 trace remains immutable.

No R3 evidence, product source, main, or existing branch is modified by this RED commit.
