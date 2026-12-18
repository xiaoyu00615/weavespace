# AUTH-03 · owned Store / receipt read verification

1. **Baseline and consumers.** Started from `fbf550336b5576df85c22f252f5b166ade885bbf`. Reused the actual FileStore lock and the existing CLI bootstrap receipt verification. The pre-lock object is not authoritative for the new read.
2. **RED.** `fc1e3e70927a28989e81e2f70e95716b95bf6530`: one pass, six expected failures because no guarded Store read entry exists. No skipped/TODO. [First evidence](store-red.md).
3. **Implementation.** The isolated Server-side reader checks the original directory identity, exact lock file identity, and private lock contents before and after a synchronous callback. It reports unavailable after closure, missing or unstable proof, or a failed trusted reader. Existing callers do not opt in; neither the CLI initializer nor a Host route uses this seam. The proof is bounded and does not claim an OS-atomic transaction across reads.
4. **Real data paths in test only.** On real temporary disk, save a seed with the existing CLI reader/writer, capture it as the old startup snapshot, then save different content via the existing pre-lock CLI path. Open the real FileStore; the new seam reads the newer receipt with the existing verifier and the old writer still refuses while locked. Other tests cover a missing receipt, bad receipt, Store close, lock loss during a read, opt-out, and replacement of the Store directory. Credentials use a disposable in-memory vault; no native credential access or real user data.
5. **Verification.** Linux Node 24: 7/7 Store slice, full focused set 36/36, zero skipped/TODO, root and Server typechecks pass. Three existing Store/diagnostic suites give 37 pass / 10 fail on both baseline and candidate, matching failure names in order; no new failure in this Linux comparison. Cross-platform focused CI is separate. No full P0 or physical Windows claim.
6. **Next gate.** An internal write adapter still has to prove exclusive commit admission, actual receipt write/readback and failure/unknown handling. The current step reads receipts **written before acquiring the lock by the existing CLI only**; it neither implements nor proves writes under Host ownership. Native confirmation, crash/restart, UI, release, Terminal and DSH remain out of scope.

Reproduce focused locally:
```sh
node --test tests/acceptance/auth-03-owned-bootstrap.test.mjs tests/acceptance/auth-03-project-authorization-edit.test.mjs tests/acceptance/auth-02-project-authorization.test.mjs tests/suites/25-ai-project-authorization-plan.test.ts tests/dev/v01-ai-bootstrap.test.mjs
```
