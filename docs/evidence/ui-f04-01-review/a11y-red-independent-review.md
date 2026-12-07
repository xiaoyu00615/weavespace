# UI-F04-01-A11Y-01-RED — Independent Review

Date: 2026-12-07
Reviewed branch: `wip/ui-f04-01-a11y-red`
Reviewed HEAD: `aa3d88bb1fe4f2bb2117975c1597083a59b8ed3d`
Product baseline: `594d704731048f39209d4da6e99ed23fca6234c6`
Frozen main: `79b99e53ed218e06ece85c49af70d4cd2385ac3a`

Verdict: `A11Y_DEFECT_CONFIRMED_RED_TEST_REFINEMENT_REQUIRED`.
The underlying accessibility defect is confirmed. Do not start GREEN implementation until the browser assertions below are corrected and re-run on the same product baseline.

## 1. Remote Git verification

GitHub independently resolves:
- `wip/ui-f04-01-a11y-red` to `aa3d88bb1fe4f2bb2117975c1597083a59b8ed3d`.
- `main` remains `79b99e53ed218e06ece85c49af70d4cd2385ac3a`.
- Product baseline remains `594d704731048f39209d4da6e99ed23fca6234c6`.
- The RED branch is three commits ahead of product baseline and zero behind.
- The branch adds 17 evidence/test files. No production source, CSS, package lock, P0 suite or main change is present in the comparison.

Reviewed directly from GitHub:
- `tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs`
- `docs/evidence/ui-f04-01-a11y-red/README.md`
- `assertions.json`, `environment.json`, both committed log files
- AX snapshots A01, A03, A04, A06, A07, A08, A09 and A10
- Product source `command-palette.tsx`, `use-command-palette.ts`, `workbench-commands.ts`, `command-types.ts`, CSS and Suite 155.

## 2. Confirmed product accessibility defect

At the fixed product SHA:
- Search input is exposed as a textbox, not a combobox.
- The command collection is exposed as a list, not a listbox.
- Command rows are exposed as buttons, not options.
- No active descendant or selected option is exposed.
- The empty result is not exposed through a status/alert/live region.
- The visual `data-selected` state is not represented in the AX tree.

AX snapshots show a modal dialog, textbox, list, listitems and buttons; no combobox, listbox or option nodes. This matches the current product source. The core defect is real and the proposed single Combobox + Listbox pattern is appropriate for a searchable command list with DOM focus remaining in the input.

## 3. Test quality findings — fix before GREEN

### R1 — A04 derives the expected next item from the missing ARIA property

Current code:
```js
const startIndex = before.options.findIndex((o) => o.id === before.input.activeDescendant);
const expected = before.options.slice(startIndex + 1).find((o) => !o.disabled);
```

On the RED product, `activeDescendant` is null, so `startIndex === -1` and the test expects the first enabled item (`navigate.trash`). But the product's current implementation already derives its initial visual active item as the first enabled row, and ArrowDown correctly advances to the second enabled item (`navigate.plugins`). The rerun diagnostic explicitly reports `data-selected` moved to `navigate.plugins`.

Thus A04's expected target is off by one. It still fails because ARIA is absent, but it is not a valid expected-value calculation and could mask or misreport navigation behavior. Derive the starting item from the existing DOM active state (`data-selected`) or another independent state oracle, then calculate the next enabled item with wraparound. Assert both the internal visual selection and the AX active descendant.

### R2 — A05 uses the property under test to position its starting state

Current loop checks `input.activeDescendant === first.id`. On the RED product the property is always null, so the loop runs to its bound and sends additional ArrowUp events without proving the internal selection reached the first option. The subsequent failure is therefore not an isolated wraparound test.

Position the active item using the existing `data-selected` state (or a separate deterministic setup), assert that the first enabled item was reached, send one more ArrowUp, then assert:
1. visual/internal active item is the last enabled item;
2. `aria-activedescendant` points to that item;
3. exactly that AX option is selected.

The existing Suite 155 P04 already covers pure `nextCommandId` wraparound, but the browser test should still verify DOM/AX synchronization.

### R3 — DOM probe is coupled to button markup

Current `domState()` only queries `button[data-command-id]` and reads the native `.disabled` property. The proposed listbox pattern may correctly use non-button option elements (for example, `li[role=option]`) because DOM focus remains on the combobox. If GREEN changes the element type, the current test will report zero options or miss disabled semantics even when the accessibility tree is correct.

Make the probe element-neutral: query `[data-command-id]` (or the actual `[role=option]` set), and derive disabled state from native `.disabled` where present or `aria-disabled="true"`. Do not force the implementation to retain a focusable button just to satisfy the test. Keep the semantic contract on AX roles and selected/disabled states.

### R4 — evidence provenance

The committed `first-red.log` is the first run's console output. The committed AX snapshots, `assertions.json`, `environment.json` and screenshot have timestamps from the second run (12:34:13–12:34:19), because the harness writes those fixed paths on each run. The second-run snapshots are valid reproduction evidence, but they must be labelled as rerun evidence, not first-run AX snapshots.

The environment JSON records Chrome 158, Node 22.23.4, app URL and target title (S9-A Demo), but not the source Git SHA / worktree status. Add those to the supplemental run report or environment metadata so the running Shell build can be tied to the fixed product SHA. The current test is frontend accessibility testing; Demo mode is acceptable for the component contract, but record it explicitly.

Suite 155 7/7 PASS is reported in README, but its raw execution log/exit evidence is not included in this branch. Treat that result as reported until the run log is attached or independently reproduced.

## 4. Test assertions otherwise sound

A01/A02/A03/A06/A07/A08/A09/A10 align with the product's actual missing semantics and provide useful acceptance coverage. A01 accessible name, A02 listbox relation, A03 initial active option, A06 disabled option, A07 filtering, A08 empty announcement, A09 Enter/AX agreement and A10 reopen lifecycle are all relevant.

The browser harness uses a real Chrome CDP connection and `Accessibility.getFullAXTree`, and the committed environment records `input-mode=cdp`. This is materially stronger than source-string matching. It is still an AX-tree contract test, not a substitute for NVDA/JAWS end-to-end speech verification; the report correctly leaves that scope open.

## 5. Required next action

Create a narrow test-only follow-up branch from `aa3d88bb1fe4f2bb2117975c1597083a59b8ed3d`:
- correct A04 expected item derivation;
- correct A05 deterministic positioning;
- make DOM probe independent of the option element tag and support aria-disabled;
- preserve the original `first-red.log`, original AX evidence and original branch unchanged;
- save new run output and AX snapshots under a unique RERUN directory or timestamped evidence folder;
- record source SHA, branch, clean/dirty status, browser version and actual input mode;
- run corrected browser suite against the fixed product SHA and retain first corrected RED;
- attach raw Suite 155 output or explicitly leave it as previously reported.

Do not modify production code, P0 tests, command catalog, styles, Host, Core, Store or Storage. Do not merge or touch main. After the corrected browser RED is reproduced, return for independent review before GREEN.

## 6. Final review disposition

- Underlying accessibility defect: CONFIRMED.
- RED evidence overall: valid for establishing missing ARIA semantics.
- A04/A05: require test refinement; do not count these as clean isolated interaction assertions yet.
- DOM probe: must be generalized before choosing option markup in GREEN.
- Production changes: none.
- GREEN authorization: NOT YET.
- UI-F04-01 overall: still OPEN; Managed Multi and previous browser gates remain separate open items.
