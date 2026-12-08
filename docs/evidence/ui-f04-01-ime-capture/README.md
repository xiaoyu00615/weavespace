# UI-F04-01 C5 raw IME event capture harness

This branch prepares evidence collection only. It does not rerun the real IME test and does not change product code.

## When the operator is back at the Windows workstation

1. Use the fixed R4-01 candidate `4ebe342632d67f947e74c2256d6da7e8bb051e0a` or a separately approved later candidate. Start the isolated foreground Shell and Chrome, not a demo screenshot.
2. The operator manually opens the command palette and focuses its search input. The script refuses to proceed if the dialog is not open, the search input is not focused, the page lacks focus, or the page is hidden.
3. Run from the repository root with:
   - `WS_IME_APP_URL=http://127.0.0.1:<shell-port>/`
   - `WS_IME_CDP_PORT=<isolated-cdp-port>`
   - `WS_IME_EVIDENCE=<new-owned-evidence-directory>`
   - `WS_IME_INPUT_METHOD=Microsoft Pinyin`
   - `WS_IME_KEYBOARD_SOURCE=human-physical-keyboard`
   - optional `WS_IME_DURATION_MS=90000`
   - `node tools/dev/capture-uif04-ime-events.mjs`
4. With the real Microsoft Pinyin IME active, type a harmless test syllable such as `wen`, press Enter while composing to commit, then press Escape to close the palette. Do not use CDP key injection, DOM dispatch, or synthetic CompositionEvent for this capture.

## What the script records

- `keydown`/`keyup`, `compositionstart/update/end`, `beforeinput`, and `input` at both capture and bubble phases.
- `isTrusted`, `key`, `code`, `keyCode`, `isComposing`, `inputType`, composition data, `defaultPrevented`, input value, active descendant, selected command, dialog state, and active navigation.
- Initial/final page state, browser version, declared IME and keyboard source.
- `ime-event-capture.json` plus a detached SHA256 file.

The script never brings the page to front, focuses an element, clicks, types, dispatches keyboard events, opens/closes the palette, or touches the native folder picker. It only attaches temporary DOM event listeners to the already-focused search input and removes them after capture. The operator's input-method and keyboard-source labels are declarations, not independent hardware attestation.

A nonzero exit means the required Process/229 and complete trusted composition event sequence was not captured, or the dialog/navigation state changed during composition. This harness is not itself a PASS for C5; the resulting raw trace still needs independent review.
