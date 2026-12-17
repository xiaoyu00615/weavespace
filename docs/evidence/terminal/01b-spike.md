# TERMINAL-01B — Node Host Job Object ownership, crash cleanup and install compatibility

Parent 01A fixed source `f80a7c9a06cb78b49e5e2fab97798a29fd12e03b`, 16/16 Windows scenarios passed (run 49972140135, job 154032739037, artifact 17077799843). This branch tests the actual Node Host owning a native Job Object; still no production integration.

## Candidate review: @seydx/win-job 0.1.0
- Public MIT N-API-RS package; source repository `seydx/win-job`; Node engine >=20; N-API 9; prebuilt Windows x64/arm64 targets. Project Node 22.23.5 uses N-API 10 and should be compatible, but this must be proven by the spike.
- Exposes `supported`, `new Job({killOnClose:true,allowBreakaway:false})`, `assign(pid)`, `pids()`, `terminate()`, and idempotent `close()`. Windows implementation uses CreateJobObjectW, KILL_ON_JOB_CLOSE, AssignProcessToJobObject, QueryInformationJobObject and a non-inheritable handle. Its upstream Windows tests cover hard-killed owner, nested Node/shell descendants, breakaway, terminate/close and PID listing.
- This package is young (0.1.0, one maintainer, limited adoption). It is a test candidate only, not approved production dependency. Pin exact version and lock integrity; review platform optional package, release provenance, binary hash, license, N-API load and Windows Node 22 behavior before considering adoption. Do not use electron-job-addon (security scan flagged a new lifecycle script; Electron-specific ABI/target mismatch).
- Important API behavior: native Job handle intentionally has no Rust Drop; garbage collection does not close it or kill processes. This avoids surprise termination but can leak a handle if the JS owner forgets `close()`. Production must own one explicit Job per session, close in all completion/error paths, and retain a registry for shutdown. Process exit/crash still closes OS handles.
- The package only owns processes. It is not a filesystem/network sandbox and does not reduce the shell's OS user permissions.

## Node Host ownership topology
Node Host creates a Job, spawns one isolated PTY Worker, assigns the worker PID before sending the GO/start signal. The Worker then starts node-pty and the shell. The Job handle remains only in Host; it is not inherited by Worker. Every descendant must be in the Job. Renderer never creates or closes Job handles.
- Normal session end: Worker exits after output flush; Host closes Job.
- Worker crash: Host detects Worker exit, closes that session's Job; shell/descendants must not survive.
- Host crash: OS closes Host's non-inherited Job handles; KILL_ON_JOB_CLOSE reaps Worker, shell and descendants.
- A canary process outside the Job must remain alive in every test.

## 01B exit evidence
1. Node 22.23.5 loads @seydx/win-job and reports supported=true on Windows x64.
2. Hard-kill Node owner process while it owns the Job; worker/shell/descendant exit; unrelated canary survives; no ConPTY host escapes.
3. Kill only Worker while owner remains; owner sees worker exit and closes Job; any remaining shell/descendants exit; canary survives.
4. Run ordinary `npm ci` (lifecycle scripts enabled) from Windows PowerShell 5.1 in a clean temp folder, then load node-pty and win-job native modules. Save npm log, lock/integrity and platform details.
5. Preserve first failures and artifacts. If N-API package fails, do not patch node_modules or silently use taskkill; compare a maintained native alternative or a small audited N-API helper.

No production code, no UI, no API, no main merge, no release, no DSH, no V0.2.
