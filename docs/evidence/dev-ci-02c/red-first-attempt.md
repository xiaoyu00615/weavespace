# First RED attempt — compile failure, not behavioral RED

SHA b480e2f85f3bf3dba4217e7aed9db56d65783c63, run 47508772948, job 145639001355. Environment controls and npm installs succeeded. Core typecheck failed TS2339 at new suite 142 line 102 (OpenNodeResult union errorCode not on success). Regression and P0 NOT_RUN. Artifact 15927996838, GitHub-reported SHA256 429fceba9e7f2ef0d90e564454d1d50412ee687896a07401c312754dac4397e5. https://github.com/xiaoyu00615/weavespace/actions/runs/47508772948/artifacts/15927996838

Correct only new test's union narrowing; keep RED adapter unchanged. No original tests changed. This is not a rerun to hide first failure, but a new SHA with compilation fix before behavioral RED.
