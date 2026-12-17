# TERMINAL-01A — Windows PTY first-run evidence and DLL-path retest

Base main a1aa70bf427e405a1bf9c6ebc4d79000855ca5af; test parent a6c5eb5424f0d99d3b5d61594d30cd4f5aeca5e8. Production code/dependencies untouched.

## First real run — 2026-12-17, run 49968574872 / job 154020959328 / artifact 17078300036
- Node 22.23.5, Windows 10.0.26100, x64, ABI 127, N-API 10. Isolated npm ci --ignore-scripts and require('node-pty') PASS; package lock records node-pty 1.1.0, @xterm/xterm 5.5.0, @xterm/addon-fit 0.10.0, integrity and MIT license. node-pty package metadata has hasInstallScript=true; script-free install proves prebuilt loading only, not ordinary install/PS5.1 compatibility.
- CMD command roundtrip passed (result file), but supervisor timeout because worker process remained alive after normal shell exit. PowerShell 5.1 and interrupt cases did not pass: fixture sent initial command before prompt readiness; captured prompt line was corrupted. Race test body recorded 12/12 post-exit writes without synchronous throws but worker also remained alive, so not accepted. Job Object tree test passed: worker/shell/descendant in Job, unrelated canary outside, Job close terminated owned processes and kept canary alive.
- AttachConsole failed appeared from node-pty's default ConPTY console-list helper during forced cleanup after worker timeout. It is not a product-host crash result. However, upstream node-pty reports independently document default-path AttachConsole/cleanup race #952 and natural ConPTY host leak #965. The 1.1.0 default path is not accepted without mitigation.
- node-pty 1.1.0 also has upstream post-kill asynchronous input EAGAIN report #976 (Node 22 / Windows 11 26200), which cannot be reliably caught at the individual write call. Retest checks post-kill write behavior in isolated child processes.

## Mitigation under test — not yet accepted
Use the public node-pty 1.1.0 option useConptyDll=true (the API exists in the v1.1.0 interfaces), because upstream #965 reports its DLL-path A/B did not leave orphan conhost.exe. This is a candidate mitigation, not a proven fix. The new worker waits for actual CMD/PowerShell prompt before sending, explicitly invokes PTY kill after normal shell exit, records active handles/resources and exits nonzero if a PTY MessagePort remains. PowerShell supervisor clears inherited environment before launching worker (no GitHub runner secrets, NODE_OPTIONS or preload hooks); PTY shell gets a narrow system environment allowlist. Race fixture waits after kill before writes and records asynchronous uncaught exceptions. Tree ownership/negative control remains.
- Next retest must pass CMD, Windows PowerShell 5.1, Chinese roundtrip, resize, Ctrl+C, 12 kill/write races, explicit PTY resource cleanup, Job Object tree cleanup, unrelated canary. It must also retain exact lock/native hashes and artifact. If DLL path fails or cleanup handles remain, HOLD and compare a different maintained PTY backend; do not silently patch node_modules or suppress exceptions.
- Separate 01B still required: actual supervisor/Host abrupt death, worker crash, orphan process/ConPTY host accounting, standard install and Windows PowerShell 5.1 launcher. 01C remains separate trusted approval + browser context security PoC. This 01A workflow is not production integration.

## Upstream references
- https://github.com/microsoft/node-pty/issues/952 — default ConPTY console-list AttachConsole race.
- https://github.com/microsoft/node-pty/issues/965 — natural shell exit may leak conhost; reporter's DLL-path A/B.
- https://github.com/microsoft/node-pty/issues/976 — post-kill async EAGAIN on ConPTY input socket.
- https://github.com/microsoft/node-pty/blob/v1.1.0/src/interfaces.ts — useConptyDll option; https://github.com/microsoft/node-pty/blob/v1.1.0/src/windowsPtyAgent.ts — default and DLL cleanup branches.
- https://learn.microsoft.com/windows/win32/procthread/job-objects — Job Object is process ownership, not a filesystem/network sandbox.

No main changes, no production dependency, no terminal UI/API, no release, no DSH, no V0.2.
