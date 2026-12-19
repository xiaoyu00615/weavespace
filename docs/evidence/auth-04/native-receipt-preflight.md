## Result (2026-12-19)

Passed on `5f961d587a0ee29a5cb4304c4c094cbc89d5d3ee` in a clean Windows Sandbox (build 26100, interactive, Node 22.23.5): mock control 5/5 and native receipt 5/5, 0 fail/skip/TODO. Full log and context: [desktop-acceptance-20261219.md](desktop-acceptance-20261219.md).

# AUTH-04B1 · Native receipt preflight (not interactive sign-off)

Baseline: AUTH-04A e3bb1ee7204d46387f693a02fa427e2a8de3437e,
Run 50224914293, 52/52 on Ubuntu and Windows each. The earlier run used
simulated receipts. See [AUTH-04A](crash-recovery.md) for the original gate.

Only the test vault changes in native mode; the real temporary Store, child,
phase handshake, and comparison with the legacy reader are reused. Native
mode uses the existing Windows Credential Manager binding. Each case gets its
own cryptographically random credential target, independent of application
workspace or provider targets. The test checks the target starts empty, never
prints its value, and removes and reads it back as absent in cleanup. No
existing credential is enumerated, copied, or touched. Run in a disposable
Windows x64 account or VM; an external kill of the entire runner (as opposed
to the child in the test) cannot guarantee cleanup.

| Point | Required observation |
|---|---|
| Staged before receipt | Old config after Store reopens |
| After native receipt write | New config after Store reopens |
| Write verified before runtime publication | New config after Store reopens |
| Malformed synthetic receipt | Unavailable; no fallback |
| Dedicated receipt removed | Unavailable; no fallback |

From the repo root on the dedicated Windows account, build and run:

```powershell
npm ci --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "Dependency install failed" }
node tools/build-ai-credential-native.mjs
if ($LASTEXITCODE -ne 0) { throw "Native build failed" }
$env:WEAVESPACE_AUTH04_NATIVE_RECEIPT = '1'
try {
  node --experimental-strip-types --test --test-timeout=15000 tests/acceptance/auth-04-crash-recovery.test.mjs
  if ($LASTEXITCODE -ne 0) { throw "Native receipt preflight failed" }
} finally {
  Remove-Item Env:WEAVESPACE_AUTH04_NATIVE_RECEIPT -ErrorAction SilentlyContinue
}
```

## AUTH-04B2 · Desktop approval stays pending

Require a fixed SHA, an interactive Windows x64 session, and a disposable
workspace. Use a separately reviewed, test-only native project approval
presenter, not the Provider catalog dialog. Show one synthetic project and one
exact grant/revoke request. A person must click accept, reject and close in
separate trials. Verify timeout, unavailable presenter, and requester
disconnect separately, each leaving the authoritative receipt unchanged. Record
only case identifiers, OS build, and pass/fail evidence without credentials,
identifying paths or workspace data. A headless job cannot sign this off.

Neither preflight nor desktop evaluation changes the production write route,
approval mode, main, release, or DSH. Process termination is not power-loss
testing.
