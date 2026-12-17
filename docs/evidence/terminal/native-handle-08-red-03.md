# NATIVE-HANDLE-08 RED-03 — async native work, abort and late completion

Status: PASS on initial CI candidate; a 30-second fail-closed watchdog was added in successor ad914721833b7e92de9bb24a1d6e182988611838 and awaits its follow-up CI run. No production launcher or startup changes.

## Implementation under test
- First-party C++17 Node-API v8 addon, built using the repository's existing `node-gyp@13.1.0` / MSVC 2022 pattern.
- `napi_async_work` executes blocking Win32 work on the libuv worker pool; the JavaScript event loop remains free to process timers and cancellation requests.
- Native worker creates a kill-on-close Job, creates the fixed inert Node marker child suspended with `PROC_THREAD_ATTRIBUTE_JOB_LIST [job]`, verifies membership through the original process HANDLE, and retains the original process/thread handles.
- The addon exports only `start(options) -> { promise, token }` and `cancel(token)`. Raw process, thread and Job HANDLE values are never exposed to JS.
- The cancellation token sets an atomic flag. The native worker checks before CreateProcessW and after CreateProcessW returns but before ResumeThread. A late-created suspended child is terminated through the retained original process HANDLE, waited to signaled, and its Job is closed. No PID reopening or PID termination.
- The worker writes test-only started/created signal files so the supervisor can deterministically cancel during the pre-create delay or after CreateProcessW has returned.

## Required cases
1. Main event loop continues ticking while native work sleeps before and after CreateProcessW.
2. Abort before native work starts: no child is created.
3. Abort during pre-create native work: no child is created.
4. Abort after CreateProcessW returns but before ResumeThread: exact child HANDLE is terminated; marker remains absent.
5. Timeout followed by late native completion: no session admission; late suspended child is cleaned; marker remains absent.
6. Two concurrent operations: cancellation of one does not affect the other.
7. Cancellation after successful completion is inert.

## Explicit non-claims
- The test uses bounded delays around CreateProcessW; it does not forcibly interrupt the kernel while the thread is inside CreateProcessW.
- If CreateProcessW itself never returns, the main event loop remains responsive but the operation remains unconfirmed; this test does not claim a safe in-call cancellation primitive.
- This is a native feasibility probe, not a production owner, not a ConPTY session, and not permission to activate the terminal launcher.

## Next
After the RED-03 initial pass and watchdog follow-up, H08-RED-04 must prove exact accepted frame-size boundaries, 128 KiB byte-queue bounds, unrelated inheritable-handle canary exclusion, environment-block limits, and cleanup under forced owner/worker exit. Only then can H08 GREEN and H02 production migration be considered.

## Initial CI result
Candidate `4508b009f481e70020f6e90f8bc71c6a0baa6de0`.
- Native Run 50098626598 / job 154463937090: success; native regression 48/48; H07, H08-RED-01, H08-RED-02 and H08-RED-03 all passed.
- H08-RED-03: 7/7 cases passed. Node `v22.23.5`, runtime N-API `10` (module compile target N-API `8`), Windows Server 2025 Datacenter x64.
- Event loop advanced 37 timer ticks while native work performed bounded pre-create and post-create waits. Abort before/during create produced no child; abort after creation terminated the suspended child by original HANDLE before ResumeThread; late completion was cleaned; concurrent operation remained independent; post-completion cancellation was inert.
- Artifact 17138026545: 112 files; SHA256 `987583acceae0102646227090093f7f50085e7603f0eacd65d66ef8b546a4437`, matching GitHub digest; ZIP CRC PASS.
- Dual Run 50098626659: Ubuntu 187/187 passed. Windows had one unrelated existing root-security/volume-probe `powershell.exe` spawn timeout; the failed job was requeued without changing its test or relaxing its deadline. Re-run result pending.
- The 30-second watchdog in successor `ad914721833b7e92de9bb24a1d6e182988611838` writes a bounded failure summary and exits the probe process if native work never settles; this successor is not included in the initial 7/7 run.
