# NATIVE-HANDLE-08 RED-04A — exact bounds, pending queue, HANDLE_LIST canary

Status: implementation added to the isolated Windows test harness; CI pending. No production launcher, package startup, or main merge.

## Added checks
- Exact accepted control-frame boundary: 262,144-byte UTF-8 JSON payload must be accepted. Existing 262,145-byte negative control must still be rejected before body allocation.
- Exact accepted PTY input boundary: 4,096-byte payload accepted. Existing 4,097-byte negative control remains rejected.
- Pending output queue byte cap: 16 outstanding credits are independent from a pending queue capped at 131,072 encoded bytes. The probe fills the pending queue with sixteen exact 8,192-byte frames and requires the next frame to fail with `QUEUE_LIMIT_EXCEEDED`. The existing 17-frame/one-credit-return test still proves release order.
- Inheritable HANDLE_LIST canary: create an inheritable unnamed event handle in the parent, deliberately omit it from the child's three-entry HANDLE_LIST, then before ResumeThread use DuplicateHandle from the suspended child and CompareObjectHandles against the original parent handle. Pass only if the canary object is absent from the child handle table (or a same-valued handle is a different object). No PID reopening.
- Environment block: the C# fixture's minimal environment builder reports and enforces the 32,767 UTF-16-character CreateProcessW ceiling. The C++ Node-API async probe also enforces and reports its minimal environment block size.
- Additional protocol negatives: malformed JSON and wrong generation identity.

## Scope and interpretation
- The 128 KiB figure is the pending-output queue only; it excludes the separate 16-frame outstanding credit window and OS/Node stream buffers. It is not a claim that total process memory or the entire pipe buffer is capped at 128 KiB.
- The canary proves that the deliberately inheritable sentinel object is not inherited through this HANDLE_LIST path; it does not enumerate every child handle or prove unrelated handles cannot arise from other Windows subsystems.
- Environment-block counts include terminating NUL characters and use a minimal allowlisted set (SystemRoot, TEMP, TMP, WINDIR); this is test evidence, not yet the production Host environment builder.
- The Node child remains a fixed inert fixture; no shell command, arbitrary script, user data or network access.

## Acceptance
- Run under pwsh 7.6.11 and Windows PowerShell 5.1 on Windows x64.
- Preserve the existing H07/H08 RED-01/02/03 evidence and full native/dual-platform regression.
- Any failure is retained as first RED; do not relax limits, remove the canary, or retry a failed test inside the same run.

## Next
H08-RED-04B: forced Owner/Worker exit and nested Job cleanup. H08 GREEN and H02 production migration remain HOLD until RED-04A and RED-04B both pass.
