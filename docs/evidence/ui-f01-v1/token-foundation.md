# UI-F01 V1 · Neutral workbench tokens

Base: `1cc503078fc63d5ae12d5af8a5ae7c5a8cad8233`.
This slice is a CSS-only interface for workbench chrome, panes, the splitter,
group tabs and the open-document strip. It is not a redesign.

- Define stable `--ws-workbench-*` names by role and keep existing variables
  as their neutral defaults. Main chrome, editor surface and separators are
  distinct; a tab hovering and one being selected have independent overrides
  even when both currently resolve to white.
- Separate keyboard focus, the focused tab's indicator and splitter feedback.
  The splitter's dimensions, tab drag cues and forced-colors fallback are unchanged.
- A future theme provider can set the semantic variables on the workbench's
  theme scope. When using a scoped theme, override semantic variables directly
  rather than assuming that changing an inherited alias source reevaluates a
  custom property declared on `:root`. No new plugin capability, persistence,
  global palette switch or spacing/density API is included.

Architecture: [UI Shell、布局树与插件 Slot](../../10_工作区UI与分屏.md).
References for role naming only: [Atlassian Design Tokens](https://atlassian.design/foundations/design-tokens/)
distinguishes purpose and state; [Carbon Color](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview)
separates roles from theme values. No palette or spacing values are imported.

## Verification

- Expanding all 27 use sites back to their original variables and removing the
  16 semantic declarations reproduces the baseline stylesheet byte-for-byte.
- Browser comparison of the frozen and candidate styles, with identical
  fixtures: at 1024 and 720 CSS pixels, 25 nodes × 20 computed values/box
  coordinates agreed in each of three states: normal, focused document tab
  and focused divider. The focus outline and divider shadow were present.
- Browser smoke test on the actual workbench with a separate test Host:
  Tab reached the second editor and focused the correct pane, dragging the
  divider changed its value from 50 to 58, and Trash/Plugins/Diagnostics hid
  the project pane without losing its tab on return. No sample files were edited.
- Root and app type checks, Shell build and 136 focused regression tests passed.

The standalone browser fixture is `tools/browser/ui-f01-token-parity.html`.
For a local comparison, serve it as `/__f01/index.html` and place the frozen
and candidate Shell CSS next to it as `base.css` and `candidate.css`.
The fixture is not bundled with the app.
