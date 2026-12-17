# NATIVE-HANDLE-08 RED-02 — private pipe transport and bounded frame protocol

Status: PASS on Windows CI build 26100 under both PowerShell supervisors. Test-only; no production launcher or runtime dependency changes.

## Fixed candidate and CI evidence
Candidate: `b7e632c03757ff4c7e118fc8d4f75a1a1fe3638a`.
- Native Run 50095597148 / job 154453351597: 48/48 regression; H07 and H08 RED-01/02 passed.
- Dual Run 50095597064: Windows job 154453351719 = 187/187; Ubuntu job 154453351431 = 187/187.
- All three jobs: zero fail/cancel/skip/TODO.
- Windows: `10.0.26100.0`, build `26100`, x64. Supervisor runs: pwsh `7.6.11` and Windows PowerShell `5.1.26100.34029`; child Node `v22.23.5`.
- Artifact 17134579168: 111 files; SHA256 `0533cf94acde3e27f3ad76c3c7f23297b4c597421cfc61d31ced0c6907b5d58f`, matching GitHub digest; ZIP CRC passed.
- Both PowerShell summaries report 8/8, `targetOpenedByPid=false`, `targetTerminatedByPid=false`, and no private Node fork internals.

## Native launch and handle list
The test uses `CreateProcessW` with one `STARTUPINFOEXW` attribute list containing both:
- `PROC_THREAD_ATTRIBUTE_JOB_LIST` for the parent-owned kill-on-close Job.
- `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` containing exactly three inheritable handles: child stdin-read, child stdout-write, and NUL stderr.

The parent pipe ends have inheritance cleared. `bInheritHandles=TRUE`; the child starts suspended, membership is checked through the original process HANDLE, and only then is it resumed. Node communicates through public `process.stdin` / `process.stdout` streams using a 4-byte little-endian length prefix and UTF-8 JSON. No private `child_process.fork` IPC fields or third-party scripts are used.

The summary records three explicit HANDLE_LIST entries. A separate canary-handle enumeration probe was not performed; do not interpret the summary as a measured child handle-table audit. The Windows HANDLE_LIST contract itself is documented to constrain inherited handles.

## Eight passing cases (each run under both supervisors)
1. Partial header and body reads reconstruct one frame.
2. Two coalesced frames are parsed separately and in order.
3. Oversized control length (greater than 256 KiB) is rejected before body allocation.
4. Invalid UTF-8 is rejected.
5. Wrong session identity is rejected.
6. Replayed sequence is rejected.
7. PTY payload of 4097 bytes is rejected; the 16-credit window holds the 17th output until one credit is returned.
8. Parent input disconnect is observed as EOF and the child exits cleanly.

## Explicit limits
- Exact 256 KiB accepted-boundary and 4096-byte accepted-boundary cases are not yet tested; only over-limit rejection is.
- The 16-credit test uses 17 small frames; it does not yet prove the proposed 128 KiB byte-queue cap or real ConPTY throughput/backpressure.
- The test does not enumerate the child process handle table with an unrelated inheritable canary.
- No native-operation cancellation, late CreateProcess completion, blocked native call, owner/worker crash under real ConPTY, or production startup is tested here.

## Next
H08-RED-03: first-party native async-work feasibility using the repository's existing C++17 / Node-API v8 / node-gyp / MSVC build pattern. Prove Host event-loop responsiveness, abort-before-create, abort-after-create-before-resume, late-result cleanup by original HANDLE, and explicit unconfirmed behavior. Keep it isolated under tests; no production launcher changes.
