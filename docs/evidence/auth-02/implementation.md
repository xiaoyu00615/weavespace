# AUTH-02 · Read-only project authorization candidate

RED parent: `45fb4d785a4369c747abdfba7502c0175489b880`. The three first RED assertions were not altered. Existing project selection keeps its own endpoint. Settings reads the Host's current workspace projection and existing grant checks. Only project ID, public name and state cross the boundary; no write endpoint, approval, credential access, Provider transport or DSH activation.

## Verification in Linux

- Focused: 13/13 passed (6 real loopback HTTP, 2 response-contract cases, 5 AUTH-01 regressions).
- Root/Server/Shell typechecks and production Shell build passed.
- Full P0 in the same Linux environment: baseline 3,491 passed, 30 failed, 6 skipped, 1 TODO; candidate 3,499 passed, 30 failed, 6 skipped, 1 TODO. The same 30 failure names in the same order were present. This is not an all-green P0 or a Windows P0 claim.
- Real Chromium, Vite Shell and disposable Managed Host: actual three-state query; separate old-Host, empty, malformed states; close cancels held request and returns focus to the exact opener, fresh reopen without stale data; disabling AI Chat removes its contribution. Provider, vault and Windows confirmation are not part of this test.

## Reproduce the browser check

With repo-locked dependencies and Playwright/Chromium installed, run from the repository root in three separate terminals:

```sh
node tools/browser/auth-02-managed-host.mjs
WS_API_TARGET=http://127.0.0.1:5186 npm --prefix apps/shell run dev -- --port 5187
python tools/browser/auth-02-browser.py
```

Override Chromium with `AUTH02_CHROMIUM` if using a system binary. The fixture uses disposable roots and cleans up on SIGINT/SIGTERM; it does not use the real user's data. The scoped workflow covers focused HTTP/contracts, typechecks and build on Ubuntu and Windows. Merge is separate; no production authorization writes or release.
