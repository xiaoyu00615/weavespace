# NATIVE-HANDLE-08 — independent final audit

Date: 2026-12-18  
Audit candidate: 0c038a53bd4ba2a4c8cb02168ad4fe3e22de5681  
Branch: wip/terminal-native-handle-h07  
Main baseline: a1aa70bf427e405a1bf9c6ebc4d79000855ca5af  
Decision: **H08 focused RED gates pass on the tested CI Windows build; H08 is not yet declared GREEN. H02 production migration remains HOLD.**

## 1. Scope and change boundary

This audit covers the H07/H08 source evidence, current Windows native-owner workflow, artifacts, process-tree counts, transport limits, cancellation/late-result behavior, and existing negative controls.

The recent commits changed only the inert H08 test fixture, its test assertions, and evidence documentation. No production launcher, Host startup path, plugin activation, DSH setting, main branch, release channel or V0.2 code was changed.

Main remains a1aa70bf427e405a1bf9c6ebc4d79000855ca5af. The WIP branch is 223 commits ahead and zero commits behind at the audit candidate.

## 2. Gate results

| Gate | Evidence | Result |
|---|---|---|
| H07-A/B/C creator-exit and suspended-assign control | Run 50090939565; pwsh 7.6.11 and PS5.1 | PASS 3/3 in each supervisor |
| H08-RED-01 inherited outer Job + Host-only last-handle close | Run 50196021186; two summaries | PASS 2/2 in each supervisor |
| H08-RED-02 private pipe + JOB_LIST/HANDLE_LIST | Run 50196021186; two summaries | PASS 13/13 in each supervisor |
| H08-RED-03 native async/cancel/late result | Run 50196021186; Node v22.23.5 / Node-API v8 addon | PASS 7/7; 36 event-loop ticks; no in-kernel CreateProcessW interruption claim |
| H08-RED-04A exact frames, credits, queue, canary, minimal environment | Run 50196021186; two summaries | PASS 13/13 in each supervisor |
| H08-RED-04B forced Owner/Worker exit | Run 50196021186; two summaries | PASS 2/2 in each supervisor |
| TERMINAL-03B-B owner supervision | Run 50196021263 | PASS; both jobs successful |

H08-RED-04B's final evidence proves the corrected inert tree topology and cleanup sequence:

- Initial outer Job: 4 members — Owner, Worker, detached descendant, one Worker console host.
- After Worker termination through the duplicated original process HANDLE: 2 members — Owner and descendant.
- After Owner closes the last inner Job HANDLE: 1 member — Owner only.
- After Owner exits: 0 members.
- The descendant continues its heartbeat after Worker exit and stops only after inner Job closure.
- Both PowerShell summaries report targetOpenedByPid=false, targetTerminatedByPid=false, and innerJobHandleHeldByOwnerOnly=true.

The earlier REDs remain preserved: the original detached:false fixture coupled descendant survival to the parent/console lifecycle; the corrected detached:true fixture exposed the exact 3-inner/4-outer topology; one stale supervisor count assertion was then corrected. No production process code was changed to obtain the pass.

## 3. Current candidate regression evidence

Run [50196021186](https://github.com/xiaoyu00615/weavespace/actions/runs/50196021186) passed all 25 workflow steps. Its artifact [17181986824](https://github.com/xiaoyu00615/weavespace/actions/runs/50196021186/artifacts/17181986824) contains 122 files, 45,557 bytes, SHA-256 28a1a79e3461fefeb47cf9f873537b5ec077686e5c044a05723f3dba5b22db7f.

Focused TAP evidence in that artifact:

- Native owner contract: 9/9.
- PTY integration contract: 7/7; independent repeat: 7/7.
- Guarded owner: 8/8.
- Lifetime guard: 6/6.
- Terminal confirmation native transport: 4/4.
- Real PTY tree/retained-handle, fault, lifetime and two interrupt-recovery artifacts completed successfully in the workflow.

**Important distinction:** this latest fixed-SHA workflow did not rerun the broader 48-case native regression or the Windows/Ubuntu 187-case suites. Those exist as earlier candidate evidence, not as a same-SHA final regression. H08 must not claim those broader suites passed on this audit SHA until they are rerun.

## 4. Remaining H08 blockers

### A. Combined command-line length is not explicitly bounded

The C# prototype builds a quoted StringBuilder command line and passes it to CreateProcessW without a prior combined-length check. The C++ async probe builds mutableCommand and likewise does not validate the combined UTF-16 length including the terminating NUL before calling CreateProcessW.

The fixed paths are currently short, but per-path limits do not prove the combined command line fits. H08-04C must test the exact accepted boundary and an over-limit input, with rejection before native process creation.

### B. Environment overflow and secret-canary negative controls are incomplete

The C# fixture and C++ async probe each build a minimal four-key environment and contain a total-size check against 32,767 UTF-16 characters. The current H08-04A evidence only measures the ordinary CI environment (124 characters) and proves it is below the ceiling. It does not force the aggregate environment over the limit or prove a non-allowlisted secret variable is absent from the child.

The production ownerEnvironment still filters inherited names but does not cap individual values or the encoded total. It is not yet replaced by the native minimal environment builder. H08-04C must test oversized aggregate rejection before CreateProcessW and a secret-variable canary; H02 must separately define the real first-party CMD/PowerShell environment allowlist and size policy.

### C. Full regression is not repeated on this candidate

The current focused TAP counts are not the 48-case native suite and not the dual-platform 187-case regression. Rerun the exact broader suites against one fixed candidate SHA and preserve all skip/TODO/failure counts.

### D. Local Windows and supported-build evidence remain open

The H08 proofs above are GitHub CI evidence on Windows Server build 26100 / x64, using pwsh 7.6.11 and Windows PowerShell 5.1. They do not prove independent local Windows behavior or all supported Windows client/server builds. Keep the product gate open until the declared support matrix is tested.

### E. Keep the production and ConPTY boundaries separate

H08-04B uses a fixed inert Node Worker/descendant tree, not a shell. The current workflow also includes real PTY tree and retained-handle evidence, but the 03C-C integration exit criteria must remain separately audited. H09 unsupported-platform fail-closed behavior and H10 full regression/local proof also remain open.

## 5. Decision and next task

**Decision: H08-RED-01/02/03/04A/04B are PASS for the tested Windows CI build. H08 as an integration gate is NOT GREEN yet. H02 production migration remains HOLD.**

Next task: **H08-04C — launch-boundary fail-closed tests**, limited to the isolated test harness:

1. Extract one command-line builder used by both validation and CreateProcessW. Enforce combined quoted UTF-16 length including NUL at no more than 32,767; prove exact boundary acceptance and one-character overflow rejection before CreateProcessW.
2. Exercise the aggregate environment-block ceiling with an oversized allowed value; prove rejection before CreateProcessW and no late child/marker.
3. Set a non-allowlisted secret canary in the supervisor environment; prove the launched inert child does not receive it.
4. Preserve exact original HANDLE cleanup, no PID fallback, and the existing 16-credit / 128 KiB queue contract.
5. After H08-04C, rerun the native 48-case and Windows/Ubuntu 187-case suites on one fixed SHA, then complete independent local Windows and supported-build verification.

No production launcher edits, H02 migration, main merge, release, DSH activation or V0.2 work are authorized by this audit.
