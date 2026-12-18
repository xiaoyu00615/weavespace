# TERMINAL Dock presentation candidate (no execution)

Reuses the existing bottom panel contribution identity, preference store, Dock layout,
sizing and collapse behavior. One composition entry provides the React view, separate
from its scoped CSS. No change to the native launcher, approval logic or Host routing;
no terminal RPC or command input. Default activation remains explicitly off. Turning on
the plugin makes the panel visible, not executable. Its disabled shell list is the
contract vocabulary, not an installed-profile detection result.

Local fixed-source checks: 18/18 presentation/registry contract cases, root/Shell/Host
type checks and production Shell build. Real Chromium exercised the built app: default
off, opt-in through plugin manager, exactly one terminal tab, disabled controls and no
command input, existing Dock resize/collapse, reload persistence, deactivation, and
existing status panel still available. No terminal network requests were observed.
Browser script: tests/browser/terminal-dock-presentation.py.

The design builds on the previously reviewed [preview reference choices](../../../plugins/terminal/preview/README.md).
The independent Windows H07/H08 evidence and H02/H09/H10 gates still apply. A headless
Windows CI regression is not the independent Windows gate. Do not request user testing
until the real terminal is ready, and do not merge, release or enable DSH here.
