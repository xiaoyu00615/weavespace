# TERMINAL-01B — Node Host Job Object ownership and install compatibility: FINAL

**Status: PASS.** Fixed source commit `33794fe3777bfcccddf1db548f644634833ddafb`; Windows run **49973636859**, job **154037668682**, artifact **17079717805**. No production code was changed.

## Results
- Node 22.23.5 / N-API 10 loaded `@seydx/win-job@0.1.0`; `supported=true`. `node-pty@1.1.0` loaded in the same Node process.
- Node Host hard-crash: Host process was forcibly terminated while it owned a non-inherited Job handle. The Job contained worker, ConPTY host, shell and descendant. All exited; no out-of-job ConPTY child remained; unrelated canary stayed alive.
- Worker crash: worker was terminated while Host retained the Job. Shell/descendant had already exited with the worker in this run; remaining Job members were removed by `job.close()`; no survivors; canary stayed alive.
- Standard `npm ci` (lifecycle scripts enabled) was run from Windows PowerShell **5.1.26100.33822**, Node **22.23.5**, npm **10.9.9**. Install completed (6 packages); both node-pty and win-job native modules loaded; `supported=true`.
- Initial 01B run failure was a test-harness lexical-scope error (`waitReport` referenced an out-of-scope worker); preserved. Second run produced correct process evidence but the PowerShell assertion read `ExitCode` after disposing its Process handle; captured before disposal and reran. These are harness corrections, not product fixes.

## Decision
`@seydx/win-job@0.1.0` is a viable **candidate** for the Node Host Job Object owner; it is not yet an approved production dependency. It is young, with limited adoption. Review exact npm tarball, platform optional package, source/license/provenance and explicit-close semantics before adoption. Its native handle deliberately has no Rust Drop; JS GC does not close it, so production must explicitly close every per-session Job on normal exit, worker error, permission revoke and Host shutdown. Process exit still closes OS handles and triggers KILL_ON_JOB_CLOSE.

Node Host must create one Job per session, spawn the worker, assign worker PID before sending GO, and retain the Job handle. Renderer never sees the handle. Worker starts node-pty only after assignment. The Job is process ownership, not a filesystem/network sandbox.
