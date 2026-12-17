# NATIVE-HANDLE-08 RED-01 — inherited outer Job + Host-only last-handle close

Status: test-only feasibility gate; CI result pending. Base: H07 final candidate `ade8aff16b8a12d0501ff63e1be3d3b070e7cda9`.

## Purpose
Prove or reject the preferred Host-crash-safe topology before selecting the production launcher design:

- Host owns the only outer kill-on-close Job handle.
- Creator/owner is a member of that outer Job.
- Creator creates a new inner Job and launches a suspended inert worker with `PROC_THREAD_ATTRIBUTE_JOB_LIST [inner]` only.
- Worker must inherit the creator's outer Job chain while also joining the explicitly listed inner Job.
- The creator closes its temporary duplicate of the outer Job handle before publishing readiness. Host is then the sole outer Job handle owner.

This is the empirical combination test not covered by H07's explicit `JOB_LIST [outer, inner]` case.

## Cases
1. **Inner Job close after creator exit.** Verify creator and target are both in outer Job; target is also in inner Job; original target process HANDLE identity matches the PID only as a diagnostic cross-check; marker absent. Kill creator before ResumeThread. Its last inner Job handle closes and must terminate target. Outer Job remains held by Host and must become empty.
2. **Host last outer handle close.** Repeat the same topology. After creator closes its outer-Job duplicate and publishes readiness, Host closes its sole outer Job handle. Both creator and target must become signaled without waiting for an owner IPC callback. This models Host crash at the last-handle boundary.
3. **Fail closed.** If `JOB_LIST [inner]` drops inherited outer membership, preserve the failure. Do not duplicate the outer Job handle into the owner as a quick fix; doing so would prevent Host's close from being the last-handle close. Evaluate only the documented outer-only/original-process-HANDLE fallback or an independently supervised guardian.

## Safety/evidence
- Target is an inert Node marker fixture, created suspended with no shell, user command, network or file access beyond the temporary marker.
- Target process identity is transferred with `DuplicateHandle(original hProcess)`; no target `OpenProcess(pid)` or PID-based termination.
- The creator receives an outer Job handle only to assign itself and verify the target's membership; it closes that duplicate before readiness. The parent remains sole handle owner for the Host-close case.
- Both the pwsh supervisor and Windows PowerShell 5.1 supervisor run the cases independently; the creator fixture itself runs under Windows PowerShell 5.1.
- Raw handle/PID transport files are deleted before artifact upload; summaries contain booleans, runtime versions and counts only.
- This gate does not test arbitrary termination inside the CreateProcessW call, real ConPTY descendants, native pipe framing or production activation.

## Next
If RED-01 passes, proceed to RED-02: bounded inherited-pipe transport and frame parser controls. If it fails, stop and revise the Job topology before implementing any production launcher.
