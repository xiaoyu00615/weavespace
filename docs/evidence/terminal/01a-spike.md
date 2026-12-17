# TERMINAL-01A — Windows PTY feasibility final evidence

**Status: PASS.** Fixed source commit `f80a7c9a06cb78b49e5e2fab97798a29fd12e03b`; Windows run **49972140135**, job **154032739037**, artifact **17077799843**. Test code only; no production files or dependencies changed.

## Environment and dependency evidence
- GitHub Windows runner: Windows 10.0.26100 x64; Node 22.23.5; ABI 127; N-API 10.
- Isolated lock resolution and `npm ci --ignore-scripts` passed. `require('node-pty')` loaded the prebuilt native module without a rebuild. Exact lock integrity, package versions, license and native file hashes are in the run artifact.
- Candidates: node-pty 1.1.0, @xterm/xterm 5.5.0, @xterm/addon-fit 0.10.0. xterm browser rendering/IME/clipboard is not part of this spike.
- The alternate node-pty `useConptyDll=true` path did not reliably accept interactive input in the controlled run and is rejected as the selected path. Use default ConPTY in the isolated worker.
- Default ConPTY passed when the shell worker is a separate process and the session Job Object is owned by its parent. Do not call node-pty `kill()` for ordinary session teardown: that enters the console-list helper cleanup path (upstream #952/#965). End the per-session worker; Host-owned Job Object reaps any remaining ConPTY host and descendants.

## Actual results (run 49972140135)
- CMD: 1/1 interactive roundtrip and natural exit.
- Windows PowerShell 5.1: version 5.1 verified; Chinese input/output roundtrip; ConPTY resize 101x37.
- Ctrl+C: a long-running child Node process was interrupted and the parent shell prompt returned.
- Repeated lifecycle: 12/12 independent CMD worker + Job create/natural-exit/close cycles passed. Each worker's Job process list was empty after worker exit; no out-of-job conhost child of that worker remained.
- Job Object negative/positive controls: worker, shell, descendant all belonged to the Job; unrelated canary was outside. Closing the Job terminated all owned processes and left the canary alive.
- PTY worker recorded a MessagePort/native resource before it exited. This is expected for the isolated worker; the worker process is intentionally ended and the Host-owned Job Object verifies OS cleanup. Do not claim the Node PTY worker thread is individually disposed before process exit.
- The 12 repetitions are independent session lifecycle tests, not a reproduction of node-pty #976's write-after-kill race. Production design avoids writes after session generation closes and isolates the PTY in its own process. 01B tests abrupt Host/worker death.

## Limits
- This is a GitHub-hosted Windows runner, not the user's physical Windows installation.
- Standard `npm ci` with lifecycle scripts under Windows PowerShell 5.1 was not part of 01A; 01B now covers it.
- The C# Job Object test validates Windows OS semantics. 01B separately validates a Node/N-API Host owning the Job handle.
- No WeaveSpace production code, terminal UI/API, AI/DSH command execution, release or main merge.
