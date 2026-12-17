# NATIVE-HANDLE-08 PRE — Windows owner launch and bounded private transport

Base: `3cd25fbb19e7e1f02930b4d0e98e2c4ca8cad175` (H07 FINAL). Main at H07 start: `a1aa70bf427e405a1bf9c6ebc4d79000855ca5af`. This is an integration PRE/audit only. It does not alter the production launcher, register the terminal plugin, add a dependency, expose a renderer capability, or enable shell execution.

## 1. H07 evidence consumed
H07-A/B/C passed on Windows x64 in Run 50087734339, job 154425301773. Dual regression Run 50087734095 passed 187/187 on Windows and 187/187 on Ubuntu. Native TAP was 48/48. Artifact 17132965644 matched SHA256 `1e4d2c133426ee11983a8d48563a948f15563ce41642775d1eaa1a1a89bfa19f` and passed ZIP CRC. H07 proves creation-time `PROC_THREAD_ATTRIBUTE_JOB_LIST` for the inert fixture and the outer-only suspended-create/assign comparison. It is not proof for real ConPTY, arbitrary CreateProcessW interruption, independent local Windows, or production activation.

## 2. Fixed-source consumer map

| Boundary | Current implementation | H02 issue / integration target |
|---|---|---|
| Host → native owner (outer Job) | `windows-owner.ts` uses public `child_process.fork(ownerEntry)`; `attachWindowsLifetimeGuard` then hands `child.pid` to `windows-lifetime-guard-thread.ts`, which calls native `job.assign(cfg.pid)`. | Owner exists before outer Job association. Replace with creation-time Job association and retain the original owner process HANDLE. |
| Native owner → worker (inner Job) | `windows-owner-process.ts` uses public `fork(config.workerEntry)`, then `job.assign(worker.pid)`, checks `job.pids()`, and only then sends `go`. | Worker exists before inner Job association. Replace with creation-time association; verify membership against the original process HANDLE before resume/admission. |
| Worker → shell | `windows-pty-worker.ts` uses the fixed `cmd` or Windows PowerShell 5.1 profile through node-pty/ConPTY. It reports shell PID for Job membership observation; it does not assign or terminate the shell by that PID. | Preserve inherited Job containment and prove real shell plus descendants remain in the owned Job. PID remains diagnostic/membership data only, never an authority to reopen or terminate. |
| Session/lifecycle | `session-supervisor.ts` owns the single registry/ownership ledger; `worker-lifecycle.ts` owns the per-generation AbortSignal and exit/fault notification. | Reuse unchanged. Do not create a second session registry, generation ledger, close coordinator or generic process manager. |

The H01 fixed-source inventory already identified the two actual numeric assignment boundaries. The later supplementary inventory and the current branch delta do not reveal an existing terminal launcher that can create a process with a Job list and return a retained original process HANDLE. The AI/storage HANDLE APIs and the test-only C# spike are different roles; do not repurpose them. The native capability is genuinely missing, while the lifecycle/registry/protocol layers already exist.

## 3. Existing IPC and lifecycle contract to preserve

- Current `fork`, `child.send`, `child.on('message')`, `process.send` and `process.on('message')` are documented Node public APIs. The inspected production files do not read `ChildProcess._handle`, `ChildProcess._channel`, `process.channel`, or `NODE_CHANNEL_FD`. Do not add such private-internal access to obtain native handles.
- `windows-owner-protocol.ts` binds every owner message to `sessionId + generation`; owner kinds are a closed set. `decodeOwnerConfig` requires absolute trusted paths, at most 8 arguments (each at most 1024 UTF-16 units), paths at most 32767 units, and startup/cleanup deadlines from 100–60000 ms. Config is internal packaging/fixture input, never renderer data.
- `pty-wire.ts` uses exact frame schemas and monotonic positive sequence numbers; input is at most 4096 UTF-8 bytes, resize is bounded, and the PTY worker applies a 128 KiB queued-output ceiling with 16 credits. Preserve backpressure and acknowledgements.
- `windows-owner.ts` starts its startup timer before asynchronous guard attachment, listens to the lifecycle AbortSignal, refuses init after a pending close, and requires inner `released` proof, successful owner exit and outer guard proof. A timeout/watchdog returns `unconfirmed`; killing the owner process is not cleanup proof.
- Existing regression evidence already covers pre-aborted acquisition, pending cancellation, malformed readiness, natural exit, close during pending outer assignment, late outer proof after deadline, blocked native guard responsiveness, and lost close proof. Reuse these tests; do not create duplicate deadline or lifecycle state machines.

## 4. Recommended narrow native boundary (proposal, not implementation)

One plugin-owned native process module is required because the existing `win-job` API accepts numeric PIDs and does not expose CreateProcessW's original process/thread HANDLEs or `PROC_THREAD_ATTRIBUTE_JOB_LIST`. This is not a second session manager: it is a low-level Windows resource adapter beneath the existing owner and supervisor.

1. **Host creates the outer owner atomically.** Create the outer kill-on-close Job, create the native owner suspended with `CreateProcessW + STARTUPINFOEXW + PROC_THREAD_ATTRIBUTE_JOB_LIST`, retain the original `hProcess/hThread`, verify membership by HANDLE, establish the private channel, and only then resume. The Host retains the outer Job and original owner process HANDLE for independent proof.
2. **Owner creates the worker atomically.** Owner creates the inner Job and creates the worker suspended with ordered `JOB_LIST [outer Job, inner Job]`. The outer Job handle is transferred to the owner through a narrowly scoped inherited/duplicated handle, not serialized as a renderer value. Verify both memberships against the original process HANDLE before resume and before sending `go`.
3. **Opaque native leases.** TypeScript receives opaque process/job lease objects with bounded `resume`, `sendFrame`, `waitExit`, `terminate`, `queryMembership` and one-shot `close` operations. Raw HANDLE values never enter session records, logs, renderer messages or persisted state. PID may be diagnostic only; no target `OpenProcess(pid)`, PID-based assignment or PID-based termination.
4. **Private transport.** Replace the Node fork IPC dependency only at the native-spawn boundary with two explicitly inherited pipe handles per child (parent→child and child→parent), using `STARTUPINFOEXW` and `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` so unrelated inheritable handles are not leaked. Use a bounded length-prefixed UTF-8 frame protocol; preserve the current owner message and PTY envelope schemas, session/generation checks, sequence numbers and credits. Standard input/output can be reserved for the control channel only if worker stdout is never used for user/shell output; shell bytes continue to arrive from ConPTY through PTY frames. Diagnostics go to a separate redacted channel or are suppressed.
5. **Bounded native work.** Create/close/query calls must not block the Host event loop. Use an isolated native worker/IO path with an explicit deadline and late-completion observation. A JS Promise timeout does not cancel a blocked native call. On timeout, admission remains closed and result is `unconfirmed`; a late successful native result must be immediately cleaned through its retained HANDLE/Job, never admitted. This cancellation/late-result contract needs a dedicated proof before production.
6. **No arbitrary command surface.** The worker entry, Node runtime, profile, environment allowlist and cwd are resolved by trusted Host packaging/runtime context. Keep only the approved first-party `cmd` and Windows PowerShell 5.1 profiles; no request-supplied executable, script, shell arguments, raw path or third-party plugin script.

The current repository manifests describe a Node Host and Vite/React Shell; they do not declare Electron. Therefore do not assume Electron's `ELECTRON_RUN_AS_NODE` behavior or introduce an Electron-only launcher. The actual packaged runtime path and build toolchain must be verified before freezing the native implementation language/ABI. The C# H07 harness is test evidence, not a production dependency.

## 5. H08 RED/GREEN acceptance before H02 migration

- Prove the native module can create owner and worker with ordered Job lists, original HANDLE identity, no execution before explicit resume, and deterministic rollback for attribute/create/association/resume failures.
- Prove the inherited pipe handle list contains only the intended endpoints; frame parser handles partial reads, coalesced frames, oversize length, invalid UTF-8/JSON, wrong session/generation, replayed sequence, backpressure and disconnect.
- Prove abort before spawn, abort during native create, abort after create but before resume, late readiness after timeout, owner crash, worker crash, and cleanup deadline. No late path may publish running or reuse a consumed HANDLE.
- Prove Host event-loop responsiveness while native query/close/read/write is blocked; preserve uncertainty and observe late cleanup. Do not use `Promise.race` as evidence that native work was cancelled.
- Re-run the real Windows native 48-case suite and unchanged Windows/Ubuntu 187-case suites; add real PTY tree/descendant/canary proof at the appropriate 03C-C gate. H07's inert Node marker does not substitute for ConPTY evidence.
- H02 integration is complete only when both existing PID-based assignment sites are gone from the actual launch path, no fallback remains, and both outer and inner paths use original HANDLEs. Shell PID membership observation must remain non-authoritative.
- Unsupported OS/architecture/native binding/packaging failure must fail closed. No fallback to the old `job.assign(pid)` path.

## 6. Remaining schedule

| Order | Gate | State |
|---|---|---|
| H01 | CreateProcessW/JOB_LIST prototype and suspended control | PASS (prototype scope) |
| H02 | Replace outer and inner PID assignment in production launch path | HOLD; requires H08 design and implementation approval |
| H03–H06 | Original HANDLE identity, pre-resume, failure cleanup, canary controls | PASS for current inert prototype scope; production re-proof remains |
| H07 | Creator exit and suspended-assign comparison | PASS 3/3; Windows CI only |
| H08 | Integration PRE / bounded IPC design | This document; no production changes |
| H09 | Unsupported native/platform failure closed, no PID fallback | Open for integration |
| H10 | Full native + dual-platform regression and independent local Windows proof | Open |

After H08 approval: implement H08 RED/GREEN in the isolated native spike first; then perform H02 outer/inner migration with production startup still disabled. Follow with H09/H10, 03C-C real shell tree proof, 03D local per-session approval/revocation, and the existing 04 activation gate. Main merge, release, DSH and V0.2 remain prohibited.
