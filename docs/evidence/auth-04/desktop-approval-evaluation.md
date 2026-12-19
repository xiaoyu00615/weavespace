# AUTH-04B2 · Project authorization desktop fixture

Baseline: AUTH-04B1 18e229041bd78abd538ef72473210731c7eb2ef3,
[Windows Run 50235788502](https://github.com/xiaoyu00615/weavespace/actions/runs/50235788502)
verified the existing native binding and recovery cases. That run did not show a dialog.

The test-only WinForms presenter receives one fixed operation (grant/revoke).
It displays one fixed synthetic project and states what the selected action
does. Focus starts on Reject. Escape and closing do not approve. The presenter
reuses the existing Node-to-PowerShell transport only; it does not use the
Provider catalog prompt or production routes. The fixture uses the existing
authorization service, real temporary FileStore and a randomized synthetic
credential scoped to the test. The automatic contract uses simulated
decisions to validate the transaction separately.

## Result (2026-12-19)

Completed on `5f961d587a0ee29a5cb4304c4c094cbc89d5d3ee` in an interactive, clean Windows Sandbox (build 26100) by the tester, 7/7 `operator-observed`. The first attempt on `a080ffe2` uncovered a real production defect: `windowsHide:true` made WinForms approval dialogs invisible (both native approval transports). Fixed in `5f961d58`; full record and diagnostics: [desktop-acceptance-20261219.md](desktop-acceptance-20261219.md).

## Manual gate (performed; kept for reference)

Use a dedicated, interactive Windows x64 VM or disposable account. Do not use
an existing workspace, production account, Provider key, or real project.
Check out the reviewed exact commit; record `git rev-parse HEAD` and the OS
build. From the repo root, build the native receipt module by following
[the preflight setup](native-receipt-preflight.md). In an interactive PowerShell
session, prefer the single-command desktop evaluator (replace the placeholder
with the exact reviewed commit SHA):

```powershell
node --experimental-strip-types tests/acceptance/fixtures/auth-04b2-desktop-runner.mjs --desktop-evaluation REVIEWED_FULL_SHA
```

The runner checks the clean checkout, Windows x64 interactive session and
built native module before requesting explicit operator confirmation. It walks
the seven cases in order, stops on the first failure or missing observation,
and writes an evidence JSON to a fresh temporary directory. The JSON includes
only the SHA, Windows build, UTC times, expected case fields and operator
observations. Share the file contents, not the local path or raw logs.
An operator-completed record still requires review; it is not visual proof by
itself. In CI or a non-interactive terminal the runner refuses to start.

For isolated diagnosis only, set
`$env:WEAVESPACE_AUTH04B2_DESKTOP_FIXTURE = '1'` and run one case at a time,
replacing CASE:

```powershell
node --experimental-strip-types tests/acceptance/fixtures/auth-04b2-dialog-harness.mjs --desktop-fixture CASE
```

| Case | Human action or control | Expected receipt |
| --- | --- | --- |
| allow-grant | Verify the synthetic project and grant wording, then click confirm | One write, grant present |
| allow-revoke | Verify the revoke wording, then click confirm | One write, grant removed |
| reject | Click 拒绝 | Zero writes, unchanged |
| close | Click the window ×; do not click Reject | Zero writes, unchanged |
| timeout | Verify it opens, then leave untouched for up to 60 seconds | Zero writes, unchanged |
| unavailable | No popup; fixture exercises unavailable-presenter response | Zero writes, unchanged |
| disconnect | Leave popup untouched; fixture aborts the request after 8 seconds | Zero writes, unchanged |

For disconnect, confirm the popup was initially visible and disappeared.
This is requester cancellation, not a Windows RDP session disconnection
test. For open/close cases, record which control was physically used.
Reject and close share the same non-approval response; logs alone cannot
distinguish the two human gestures. Record case output, visual observation,
and exit status, then unset the test flag using
`Remove-Item Env:WEAVESPACE_AUTH04B2_DESKTOP_FIXTURE`. Retain only
non-sensitive results; do not record credential contents or local paths.

Windows CI parses the script and exercises an invalid-input path without
showing a popup. Automated positive decisions are modeled, not captured
from a desktop. Do not mark this gate accepted until a person performs the
desktop trials. No production authorization write route, deployment, or DSH
change is part of this branch.
