# NATIVE-HANDLE-07 — creator-exit / JOB_LIST vs suspended-assign
Base prototype VERIFY: ee8164b5fa3227ef6fd2403b85a09d62a99108b7. Scope is isolated Windows test harness only; no production launcher, renderer, IPC, package dependency or terminal adapter changes.

## Frozen cases
- H07-A creator exits after cleanup-Job setup but before CreateProcessW: no target is created; the independent cleanup Job returns to its pre-target baseline.
- H07-B creation-time association: creator creates a suspended inert Node marker target with ordered PROC_THREAD_ATTRIBUTE_JOB_LIST [cleanup Job, terminal Job], retains the original process HANDLE, verifies membership and duplicates that original HANDLE to the supervisor. Supervisor kills creator before ResumeThread. The terminal Job's last handle closes; target's duplicated HANDLE must become signaled; marker remains absent; cleanup Job returns to baseline.
- H07-C create-suspended/outer-only negative control: creator creates the target suspended, then assigns it only to the independent cleanup Job using the original CreateProcessW process HANDLE. It exits before the target is associated with the terminal Job. Target must remain alive and marker absent; this isolates the gap between process creation/outer cleanup association and terminal-Job association. Supervisor terminates only through the duplicated original process HANDLE, waits for signal and proves the cleanup Job returns to zero.
- The supervisor creates and retains the cleanup Job handle, then duplicates a child-side handle to the creator with JOB_OBJECT_ASSIGN_PROCESS | JOB_OBJECT_QUERY; the terminal Job handle is never duplicated. The target process handle is duplicated from the original CreateProcessW hProcess with SYNCHRONIZE, PROCESS_TERMINATE and PROCESS_QUERY_LIMITED_INFORMATION. Supervisor never opens or terminates the target by PID. The creator uses the supervisor PID only to open the supervisor process with PROCESS_DUP_HANDLE so it can duplicate the original target process HANDLE back to the supervisor.
- Child target uses DETACHED_PROCESS because H07 is testing process identity/Job lifetime, not console-host behavior; H01 separately records conhost ownership under the outer Job. No shell, command execution, user files or network.
- Temporary ready files carry remote handle values only inside the isolated test directory; successful run removes them before artifact upload. Summary contains booleans/counts, no raw PID/HANDLE.

## Limits
This deterministically tests creator exit before target creation and after CreateProcessW has returned but before explicit ResumeThread. It does not kill a creator at an arbitrary instruction while the kernel is inside CreateProcessW; no all-or-nothing rollback or mid-call atomicity claim is made. If the documented JOB_LIST path fails, retain evidence and HOLD; never fall back to PID reopening. Existing H01–H06 and H09 controls plus 48 native and 187-per-platform regression suites remain required.


## H07 actual VERIFY FINAL
Fixed candidate `5b703321acfbeddefe0f6a0320117b3ebf838c30`; main remained `a1aa70bf427e405a1bf9c6ebc4d79000855ca5af`. No production launcher, terminal adapter, renderer, package dependency or main change.

| Run / job | Result |
|---|---|
| Native Windows run 50087734339 / job 154425301773 | PASS; H07-A/B/C all pass |
| Dual run 50087734095 / Windows job 154425301339 | 187/187 PASS |
| Dual run 50087734095 / Ubuntu job 154425302095 | 187/187 PASS |

Native TAP: 48/48 across the existing seven suites; zero fail/cancel/skip/TODO. H07 is three explicit Windows x64 cases, all pass:
- A: creator killed before target creation; no target/marker; supervisor-owned cleanup Job empty.
- B: target created suspended with ordered JOB_LIST [cleanup, terminal]; both memberships confirmed; creator killed before ResumeThread; original target HANDLE signaled; marker absent; cleanup Job empty.
- C: target created suspended and assigned only to outer cleanup Job by original HANDLE; creator killed before terminal-Job association; target remains alive; supervisor terminates it using the duplicated original HANDLE; cleanup Job empty; marker absent.

Artifact 17132965644: 106 files; SHA256 `1e4d2c133426ee11983a8d48563a948f15563ce41642775d1eaa1a1a89bfa19f`, exactly matching the GitHub artifact digest; ZIP CRC check passed. H07 summary records `targetOpenedByPid=false`, `targetTerminatedByPid=false`, and `DuplicateHandle(original process HANDLE)`. Temporary handle/ready files were removed before upload; summary contains no raw PID or HANDLE. The runner creator was in an inherited CI Job (`creatorInAnyJob=true`); this is Windows CI evidence, not independent local-machine evidence.

The evidence proves the tested Windows x64 creation-time JOB_LIST path and the outer-only negative control. It does not prove arbitrary failure atomicity while CreateProcessW is executing, every Windows build, real shell/descendant behavior, or local approval. Those remain separate gates.

Next: H08 Integration PRE. No production launcher changes until that audit and an explicit implementation decision.
