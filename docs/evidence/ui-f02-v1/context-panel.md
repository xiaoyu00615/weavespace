# UI-F02 V1 · Context Panel

Base: `03b739021f384badae9e4afc22dd93c4b882e3f0`.

## Contract

- Shell's trusted, statically bundled plugins can contribute to the workbench's
  existing right-hand `workspace.contextPanel` slot through capability
  `workspace.context-panel` v1. One contribution per active owner, at most four
  visible. Sort by bounded integer order and then owner-qualified contribution ID.
  Invalid descriptors and fallback from a different owner are not mounted.
- The host retains the built-in tabs, layout and saved V1 selection. A selected
  plugin removed at runtime falls back to the previous built-in tab; re-enabling
  it does not steal selection. Plugin selection is session-only.
- Renderer receives one immutable field, visible pane count. It receives no file
  content, paths, credentials, host handle or command capability through this API.
  Render should be pure; components returned by render may use React lifecycle
  methods and clean up on unmount. There is a local error fallback for synchronous
  renderer failures and React subtree failures. This is **not** a security sandbox,
  third-party installer, permission grant, terminal integration or Dock.
- [VS Code View Containers](https://code.visualstudio.com/api/extension-guides/tree-view#view-container)
  and [Eclipse Workbench Views](https://help.eclipse.org/latest/topic/org.eclipse.platform.doc.isv/reference/extension-points/org_eclipse_ui_views.html)
  informed the container/contribution distinction, not color or layout.

## Evidence

- Pre-implementation: five new integration/unit cases red; four missing
  capability/contract, one missing Shell wiring. After implementation 5/5 green.
- Chrome + isolated Managed Host: keyboard selected the contributed tab; disabling
  removed it and restored AI; re-enabling did not displace AI. Split count updated
  from 2 to 3. Project README was unchanged; Plugin/Trash/Diagnostics stayed separate.
- Chrome ran two injected render faults (direct renderer throw and nested React
  child throw) through the production boundary. Both showed localized fallback and a
  sibling workbench control still responded. For replication, temporarily copy the
  fixture HTML from `tools/browser/ui-f02-boundary-fixture.html` to
  `apps/shell/__f02-boundary.html` and the TSX fixture to
  `apps/shell/src/__f02-boundary.tsx`, then open `/__f02-boundary.html` in dev.
  These fixtures are not part of the production bundle.
