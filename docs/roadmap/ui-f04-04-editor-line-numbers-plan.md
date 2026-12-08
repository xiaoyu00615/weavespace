# UI-F04-04 — Editor line numbers / implementation plan (READ_ONLY DESIGN)

Baseline inspected: 605e6bb69d52f6419f3498a49d27af70e635f8db. This is a planning document only; no production code changed.

## Current architecture (source facts)

1. The editable source view is a single controlled textarea in apps/shell/src/components/DocumentViews.tsx:
   - EditorPane starts at line 20.
   - textarea is at lines 32–43, class editor__area at line 33.
   - value is tab.buffer; onChange calls actions.editDoc(docId, event.target.value, source).
   - saving disables the textarea and sets aria-busy.
   - the footer at line 44 already displays tab.buffer.length and tab.buffer.split('\n').length, so logical line count is already available.
2. Styling lives in apps/shell/src/styles/shell.css:
   - .editor/.preview flex layout starts at line 1349.
   - .editor__area starts at line 1357; font is 13px/1.8 var(--mono), padding uses clamp(12px, 4cqi, 26px), resize disabled.
   - .editor__footer starts at line 1370.
3. Markdown preview is a plugin-provided read-only viewer (plugins/markdown/viewer.tsx:106). Plaintext preview is a separate read-only <pre> (plugins/plaintext/viewer.tsx:13). Neither should receive editor line-number controls in the first release.
4. Save, dirty-state, source identity and buffer synchronization are owned by EditorPane + DocumentActionsContext. A line-number gutter must be presentation-only and must not enter tab.buffer or the save/serialization chain.

## Recommended scope

UI-F04-04 should add line numbers to the editable source surface only:
- display logical line numbers from 1..N in a narrow left gutter;
- use low-contrast neutral gray on the existing gray/white base;
- current caret line may receive a restrained highlight, but only if it does not compete with selection/focus indicators;
- gutter is aria-hidden and non-selectable; textarea remains the only editable and accessible text control;
- line numbers update on insert/delete/paste/undo/redo and after document switches;
- vertical scrolling and resizing keep gutter and text aligned;
- line numbers never become document characters and never affect dirty state, save payload, SHA256 or document identity;
- preview panes, Quick File, image and plugin viewers remain unchanged.

## Component boundary

Prefer a focused module rather than expanding DocumentViews or DocumentActionsContext:
- new folder apps/shell/src/components/editor/
- new LineNumberTextarea.tsx (controlled value/onChange/disabled/ariaLabel contract);
- dedicated editor-line-numbers.css or an isolated stylesheet;
- EditorPane in DocumentViews.tsx only composes the component and continues to own tab/source/actions/status.
Do not add a plugin capability or change the plugin registry for this feature. The editable source control is a Shell workbench concern; Markdown/Plaintext preview plugins remain read-only.

## Important layout decision before implementation

The current textarea uses browser soft wrapping. A simple gutter with one fixed row per newline will drift when a long logical line wraps visually. Do not ship that misalignment.

Prototype and compare two approaches before choosing:
A. Preserve soft wrapping using a hidden layout mirror with the same width, font, line-height, padding and wrapping rules; measure the visual top offset of each logical line and position gutter labels accordingly. Recompute on buffer changes, resize and font/layout changes. This is more faithful but requires careful measurement and browser tests.
B. Use wrap=off with a conventional code-editor gutter and horizontal scrolling. This is simpler and robust, but changes current text-wrapping behavior and may be worse for long prose/Markdown.

Recommendation: prototype A first because the existing editor is also used for Markdown and plain text. If mirror measurements prove too fragile, present the B tradeoff for explicit product approval; do not silently change wrapping.

## Preferences and interaction

Before adding a toggle, inspect the existing user/workspace preference persistence and UI density/theme settings. Do not invent a new persistence key or write preferences into document data. If no suitable preference system exists, ship a consistent default and defer the toggle rather than adding a one-off persistence mechanism.

## Test matrix

Unit/component:
- empty document, one line, trailing newline, multiple blank lines;
- 9/10/99/100/1000 lines and gutter width growth;
- Unicode, CJK, tabs, long unbroken strings, Markdown paragraphs and code blocks;
- insert, delete, paste, undo, redo, selection and caret movement;
- saving-disabled state, read-only preview separation, no mutation to exact buffer string;
- accessibility: textarea retains label/focus/selection; gutter is aria-hidden and not in tab order.

Real browser:
- vertical scroll synchronization and scroll-to-caret;
- horizontal scroll if wrap=off is selected;
- viewport resize and density changes;
- long wrapped lines and mixed CJK/Latin glyph metrics;
- split panes and multiple documents with independent gutters;
- switching tabs/documents and restoring dirty buffers.

Regression:
- dirty flags and save requests remain unchanged except for the existing edit event;
- no line-number characters appear in buffer, serialized document or disk file;
- fixture SHA256 remains stable until the user edits document content;
- Quick File and Markdown/Plaintext preview unchanged.

## Scheduling

1. Finish UI-F04-01 R4-01 shortcut fix and real-browser revalidation.
2. Complete UI-F04-01 FINAL only after Managed E1 is reauthorized by the user personally; no native picker automation.
3. Start UI-F04-02 Dock plugin architecture.
4. Then implement UI-F04-04 line numbers as a separate editor enhancement branch, with RED/GREEN tests and independent review.
5. Full P0 + real browser regression, then overall UI-F04 final acceptance.

No implementation or release authorization is granted by this plan.
