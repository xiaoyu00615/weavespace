# NATIVE-HANDLE-08 RED-04B — forced Owner/Worker exit and nested Job cleanup

Status: **PASS** on Windows Server build 26100 / x64 under both PowerShell 7.6.11 and Windows PowerShell 5.1. H08 overall remains subject to independent final audit. No production launcher, package startup, main merge, release or DSH activation.

## Purpose

Extend RED-01's suspended-worker creator-exit proof to a live process tree. Prove that the nested Job lifetime remains correct after either side of the Owner/Worker relationship is forcibly terminated.

The fixed inert process tree is one Node root Worker that starts exactly one same-script Node descendant. Both only write private temporary heartbeat marker files. No shell, user command, arbitrary script, project file or network access is available.

## Cases

1. **Forced Owner exit while Worker tree is active**
   - Host retains the sole outer Job handle.
   - Owner is in the outer Job and owns the only inner Job handle.
   - Worker and its one descendant are members of both inherited outer Job and the inner Job.
   - Resume Worker and prove both heartbeat markers advance.
   - Force Owner termination using its retained process handle.
   - Require the Owner process exit, Worker original process HANDLE signal, outer Job active-process count reach zero, and both markers stop changing.
   - The Owner's normal cleanup gate must remain absent, demonstrating OS process teardown closed its inner Job handle.

2. **Forced Worker exit while Owner remains alive**
   - Start the same active Owner/Worker/descendant topology.
   - Terminate Worker only through the original process HANDLE duplicated to the supervisor; do not reopen the target by PID.
   - Require outer Job count to move from four to two (Owner + detached descendant), Worker HANDLE signal, root marker stop, and descendant marker continue.
   - Release Owner. Its normal cleanup closes the last inner Job handle.
   - Require outer Job count to move to one (Owner only), descendant marker stop, then Owner exit and outer Job count reach zero.

## First RED — Run 50189631687

The first native CI attempt preserved a real failure before either termination case could proceed:

- Windows Server build 26100 / x64, supervisor pwsh 7.6.11.
- The expected inner Job process list was two entries (Worker + one descendant); the observed count was four.
- H08-RED-03 passed 7/7 in the same run; RED-01 and RED-04A passed.
- The test was stopped at the unexpected count. No process-count threshold was relaxed and no Owner/Worker cleanup PASS was claimed.

A follow-up added sanitized membership diagnostics: inner/outer process-list counts, active counts, and booleans indicating whether the Owner and Worker identities appear in each Job. Raw PIDs and HANDLE values are not written into the artifact.

## Process-tree diagnosis — Run 50190956436

The sanitized Win32 process-table correlation identified the four inner-Job members in the original fixture:

- One `node.exe` Worker, parented by Owner.
- One `node.exe` descendant, parented by Worker.
- Two `conhost.exe` Windows console-host support processes.
- Owner is not in the inner Job; all four inner members are also in the outer Job.

This was the original `detached:false` fixture topology. Hiding a console window does not remove Windows console-host processes.

## Detached-descendant correction and revised topology

Run [50191838778](https://github.com/xiaoyu00615/weavespace/actions/runs/50191838778) preserved a second RED: after the Worker was force-terminated, the outer Job count reached one instead of the expected three. The fixture had started its descendant with `detached:false`, so it did not establish the required Windows control that the descendant can continue independently of its parent.

The fixture was corrected to use Node's documented Windows detached-child mode, `detached:true`, with `stdio:'ignore'` and `child.unref()`. This changes only the inert test fixture; it does not change production code or relax Job membership requirements. Node documents that on Windows `detached:true` allows a child process to continue after its parent exits: https://nodejs.org/download/release/v22.23.3/docs/api/child_process.html#optionsdetached

The corrected fixture's exact initial topology was then observed and asserted:

- Inner Job: three members — Worker Node process, detached Node descendant, and one `conhost.exe` parented by Worker.
- Outer Job: four members — Owner plus those three inner-Job members.
- The detached descendant is a member of both Jobs; the process table confirms it is parented by Worker.
- The detached descendant has no separate `conhost.exe` member in this observed topology.

The previous two-console-host observation is retained as historical evidence for the `detached:false` fixture. The corrected counts are not a relaxed threshold: the process creation mode changed, the new exact process composition was independently observed, and the revised assertions identify every member and parent relationship.

Run [50194295593](https://github.com/xiaoyu00615/weavespace/actions/runs/50194295593) preserved the first corrected-topology RED: the fixture correctly reported three inner and four outer members, while the assertions still expected the old four/five topology. The assertions were then aligned to the observed exact topology. Run [50194847142](https://github.com/xiaoyu00615/weavespace/actions/runs/50194847142) preserved one further stale supervisor-side outer-count assertion (expected five while Owner reported four); that assertion was corrected to four.

## Final verification — Run 50195374318

Windows Server build 26100 / x64; job 154802889994; all workflow steps succeeded.

| Supervisor | Owner forced exit | Worker forced exit | Result |
|---|---:|---:|---|
| PowerShell 7.6.11 | PASS | PASS | 2/2 |
| Windows PowerShell 5.1 | PASS | PASS | 2/2 |

Both environments verified:

- Owner forced exit closes the only inner Job handle; Worker and descendant terminate; outer Job reaches zero.
- Worker is terminated through the duplicated original process HANDLE; Owner remains alive; the detached descendant survives and continues its heartbeat.
- Outer Job active-process count transitions **4 → 2 → 1 → 0**.
- Closing the Owner-held last inner Job handle terminates the surviving descendant.
- `targetOpenedByPid=false`; `targetTerminatedByPid=false`.
- `innerJobHandleHeldByOwnerOnly=true`.

Artifact: [17181339378](https://github.com/xiaoyu00615/weavespace/actions/runs/50195374318/artifacts/17181339378), 122 files, 45,559 bytes, SHA-256 `662c30b14fbbab86ba0339297ac012c49797319f008d326b0142e86d9f1c68ae`. Both PowerShell summaries report two cases passed and zero failed. Raw HANDLE values and gate files are deleted before artifact upload; summaries retain booleans, counts and runtime versions only.



## Final metadata-aligned repeat — Run 50196021186

After correcting the evidence label to reflect the observed single Worker console-host member, the same two cases were repeated again on the same Windows build and both supervisor versions:

- [Run 50196021186](https://github.com/xiaoyu00615/weavespace/actions/runs/50196021186), job 154805138347: all workflow steps passed.
- PowerShell 7.6.11: 2/2; Windows PowerShell 5.1: 2/2.
- Both summaries report the exact fixture topology as one Windows console-host support process, targetOpenedByPid=false, targetTerminatedByPid=false, and Owner-only inner Job handle ownership.
- Artifact [17181986824](https://github.com/xiaoyu00615/weavespace/actions/runs/50196021186/artifacts/17181986824): 122 files, 45,557 bytes, SHA-256 28a1a79e3461fefeb47cf9f873537b5ec077686e5c044a05723f3dba5b22db7f.

## Safety and evidence

- Owner is a fixed Windows PowerShell 5.1 fixture; Worker and descendant are fixed Node scripts with closed argument shapes.
- The root fixture uses public `child_process.spawn(process.execPath, ...)` only to start the fixed same-script descendant with `detached:true`, `windowsHide:true`, `stdio:'ignore'`, and `unref()`.
- Job membership and process identity are checked through Job Object queries and retained original process HANDLEs. PID values are diagnostic only.
- The inner Job handle is never duplicated to Host or Worker; it is held by Owner only. The outer Job handle is closed in Owner after readiness so Host is its sole handle owner.
- No shell, arbitrary command, project access, network access or third-party script is present.
- A failed assertion is retained as the first failure; do not retry a failing case inside the same run or weaken Job membership/count expectations.

## Acceptance

RED-04B is complete for the tested Windows build and both supervisor versions. Preserve existing H07/H08 RED-01/02/03/04A proofs and Windows/Ubuntu regression. Independent local Windows and additional supported-build evidence remain separate from this CI result.

## Next

Perform H08 independent final audit across PRE, RED-01/02/03/04A/04B, artifacts, exact bounds, cancellation/late-result behavior and all negative controls. H08 may be declared GREEN only after that audit. H02 production migration remains HOLD until the H08 review and a separate implementation gate. No production startup, main merge, release or DSH activation.
