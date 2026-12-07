# R4-02 browser-reviewed candidate

2026-12-07. **R402_BROWSER_AND_WINDOWS_PASS / NO_MERGE**.
Development commit `35d87dfad30c09080244cfa6516dffad70f76e7f` on `wip/ui-f03-b4-04-02-tab-move`, parent `f6d6eccc085ded281ba5f2ed8c0d9295dc36fa30`. Only six Shell/test files changed in this pass. No storage format, Host routes, existing assertions, or main change.

- Drop before/after a tab based on its half, or at the end of any visible tab strip. Mark a blocked destination instead of showing a valid insertion indicator. Preserve focus on the moved tab and announce the result.
- On a focused tab, Alt+Shift+Left/Right reorders; Alt+Shift+Up/Down transfers to the previous/next visible pane. Never wrap at edges.
- Cloud Chrome with the actual React Shell and a disposable real Managed Host verified: pointer and keyboard reorder; cross-pane after-half insertion; three panes including nested vertical split; outside cancellation; two views of the same document in different panes without accepting duplicate drops; original close behavior without losing the other view or dirty buffer; transfer into an empty pane; explicit reopen in former group produces a different view ID while preserving the moved view and shared draft. Focus remained on the moved view. Real fixtures only, no personal workspace. Escape handler present; a held-pointer Escape and physical touchscreen were not separately browser-actuated.

## Independent Windows evidence

[Run 47737842403](https://github.com/xiaoyu00615/weavespace/actions/runs/47737842403), job 146361954615, harness `dd56eb7f7783d9036eb5381a857fd49b3f558750`; actual checked-out target `35d87dfad30c09080244cfa6516dffad70f76e7f`. All eleven exits zero on Windows NTFS: ordinary/junction controls, installs, both type checks, build, targeted, full P0, Git checks and cleanup. Focused 23/23; P0 2732 total, 2729 passed, zero failures/cancellations, two skip, one TODO. Downloaded and checked [artifact 16023614967](https://github.com/xiaoyu00615/weavespace/actions/runs/47737842403/artifacts/16023614967): 145067 bytes, ten entries CRC valid, SHA-256 `0c97b78a1639cdb5ce2f0ebde068aa2ae977e6657eb4879b38638e3bb79e4fd7`. The prior candidate and native failures are preserved in [the initial validation report](./validation-report.md).

Same-platform Linux control at `529a32e1cca2f7a2beb63b36d5cb046daed05840` exited 1 (2725/2688/30/0/6/1); final candidate also exited 1 (2732/2695/30/0/6/1), with all 30 named failures identical and seven additional green tests. Linux P0 is not represented as green. Windows is the formal gate.

The filesystem FINAL F-02 genuine historical workspace gate remains open. No UI merge, deployment, or R4-03 implementation.
