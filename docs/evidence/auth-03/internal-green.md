# AUTH-03 · internal policy GREEN

First RED parent: `cb2f0db843651db47af1a66c3de7edfcd8568f9e`. The seven behavior cases deferred in RED now run; R08 checks admission again at the simulated receipt boundary, R09 checks that an uncertain result cannot be blindly repeated. The internal coordinator reuses the AUTH-01 planner. It serializes the final decision through an injected trusted port, and leaves the interactive confirmation outside that decision. The module is not imported by production composition or exposed on the Host API.

```sh
node --test tests/acceptance/auth-03-project-authorization-edit.test.mjs tests/acceptance/auth-02-project-authorization.test.mjs tests/suites/25-ai-project-authorization-plan.test.ts tests/dev/v01-ai-bootstrap.test.mjs
npm run typecheck
npm --prefix apps/server run typecheck
```

Linux Node v24.24.0: 29/29, 0 skipped/TODO. Root and Server typechecks pass. Existing CLI refusal was exercised with a real temporary FileStore; the new transaction tests use deterministic port substitutes. They are not evidence of OS confirmation, durable receipt behavior, cross-process locks, shared runtime reservation, crash recovery, or Windows production readiness.

Next contract slice: prove ownership and the authoritative post-lock receipt read on a disposable Store; then verify how native confirmation and the same admission gate integrate. Do not expose a write route or UI until these and AUTH-04 pass.
