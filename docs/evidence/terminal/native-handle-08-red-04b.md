# NATIVE-HANDLE-08 RED-04B — forced Owner/Worker exit and nested Job cleanup

Status: implementation committed to the isolated Windows test harness; CI pending. No production launcher, package startup, main merge, release or DSH activation.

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
   - Require outer Job count to move from three to two (Owner + descendant), Worker HANDLE signal, root marker stop, and descendant marker continue.
   - Release Owner. Its normal cleanup closes the last inner Job handle.
   - Require outer Job count to move to one (Owner only), descendant marker stop, then Owner exit and outer Job count reach zero.

## Safety and evidence

- Owner is a fixed Windows PowerShell 5.1 fixture; Worker and descendant are fixed Node scripts with closed argument shapes.
- The root fixture uses public `child_process.spawn(process.execPath, ...)` only to start the fixed same-script descendant with `detached:false` and ignored stdio.
- Job membership and process identity are checked through Job Object queries and retained original process HANDLEs. PID values are diagnostic only.
- The inner Job handle is never duplicated to Host or Worker; it is held by Owner only. The outer Job handle is closed in Owner after readiness so Host is its sole handle owner.
- Raw HANDLE values and gate files are deleted before artifact upload; summaries retain booleans, counts and runtime versions only.
- A failed assertion is retained as the first failure; do not retry a failing case inside the same run or weaken Job membership/count expectations.

## Acceptance

Run the two cases independently under pwsh 7.6.11 and Windows PowerShell 5.1 on Windows x64. Preserve existing H07/H08 RED-01/02/03/04A proofs and Windows/Ubuntu regression. Both cases must pass in both supervisor environments.

## Next

If RED-04B passes, independently review all H08 gates and decide whether H08 can be declared GREEN. H02 production migration remains HOLD until that review and explicit implementation gate; no production startup, main merge, release or DSH activation.
