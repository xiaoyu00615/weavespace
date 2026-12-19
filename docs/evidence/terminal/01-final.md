# TERMINAL-01-FINAL — integration candidate, security HOLD

Base main a1aa70bf427e405a1bf9c6ebc4d79000855ca5af; merge parents 194c20a102449228d4570ac705b3fa6a6d461037 (contains 01B) and f6ec547876ac1c35ccc16238767af5c5251c9114 (01A-R1). Test-only integration; no production files, dependency installation or release changes.

## Evidence inventory
- 01A-R1: 28/28, run 49984756935, job 154074055542, artifact 17083489453; digest b60e55dd3f31d7e44ee6383161574054e4186c6691832c62a7271dbea3d9d50c. Downloaded summary confirms cases, retained handles exited, Ctrl+C child terminated before Job close and shell survived.
- 01B: 2/2 crash cases plus standard PS5.1 install, run 49973636859, artifact 17079717805, downloaded ZIP sha256 36d3bb9cd86686c3a33be3e7c1a5235d2057b8121bfbdc9706ac6637e389516c. Host killed, no owned survivors, canary alive. Worker case shell and descendant already exited before Job.close; do not overstate it. Lock from that artifact sha256 1508793c0bc748f2602b761c9f85047bee48f2f4c5142ee40c70be868e51fc38; committed JSON normalized to LF. Existing four 01A dependency entries unchanged; added three win-job entries from the 01B lock. All record MIT; candidate only, source/tarball provenance and native handle lifecycle review still required.
- 01C: 4/4 TAP, run 49975349794, artifact 17080541232, downloaded ZIP sha256 6dbed4a00ef9d9a193ed7bb84817ec07d316b8d8a28e4b4c9fa094761c01e364. Real Host origin/token check and existing parent approval broker PoC, not terminal-specific isolation.

## Merge resolution
Keep stricter 01A worker and supervisor, 01B owner/install fixtures, 01C tests, shared package manifest and one lock. 01B owner now acknowledges shared worker session-ready only after checking Job membership of both worker and shell. No second worker, no test removal, no production paths. Three existing workflows run on the integration branch; 01B consumes checked-in lock instead of resolving again. Revalidate all three on exact merged SHA.

## Security decision — unchanged PRE gate
The 01C same-origin trusted bundled model is a proposed trust assumption, not proof of PRE independent scripting context. Do not waive this gate: terminal execution remains HOLD, no production execution routes or grants. Before 02, demonstrate separate trusted terminal context and constrained capability broker including negative controls for same-origin scripts, replay, incorrect project and missing parent approval; or obtain explicit product decision to change the threat model with documented residual risks. No AI/DSH access. Job Objects are not OS sandboxes. No main merge, release or V0.2.
