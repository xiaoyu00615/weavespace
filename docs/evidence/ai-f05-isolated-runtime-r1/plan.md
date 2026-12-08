# AI-F05-ISOLATED-RUNTIME-R1 — candidate

Parent: `02ab61f067838209bf5872d66342c8c1d9921df0`.

First failure retained: run 48091629461, job 147566508934, fixed SHA fa17f41a9a4b37119fded26c5a298fac2c1cf099. Original single-process and Host IPC controls passed. The actual runtime step failed before isolation: `no adapter registered for provider "mock"`; unrestricted positive control failed. No isolated-runtime success can be inferred.

Upstream inspection: the upstream llm-mock manifest observed on master identifies version 0.2.3-alpha.4 and exports lib/index.js. Its plugin registers mock through ctx.llm. The profile resolver uses declared installation/profile package scopes; the separately installed sibling mock package may not resolve from the disposable profile. This is a hypothesis, not a proven root cause. R1 binds the installed pinned export via its file URI, after an exact entry check, to the same patch for positive and isolated launches. Runtime and patch remain in the existing read-only runtime tree. No change to the native launcher, isolation ACLs, process limit, network policy, existing positive assertions, RPC assertions or production code. No live keys, real projects or production execution.

The original isolated-runtime workflow and cumulative candidate workflow are extended to the R1 branch. Preserve effective patch and positive stdout/stderr. Require original isolation and IPC tests before actual runtime probe, and all cumulative gates on the same SHA. If the positive control remains red, investigate actual package/load diagnostics; do not loosen isolation or claim GREEN. If positive passes but isolated runtime fails, preserve the first restricted failure and diagnose independently.

Status: CANDIDATE, pending Windows CI. Agent execution remains blocked.
