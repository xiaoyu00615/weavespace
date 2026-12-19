# AUTH-02 · Host HTTP first RED

Source baseline: PRE `0e67aa478eb44ffb9f7273e005623a459d055135`.
Execution: Linux, Node v24.24.0, actual loopback Host with disposable managed project store, actual directory identity, and no native session, credential or Provider calls. No product code changes and no Windows or browser acceptance claimed.

```sh
node --test tests/acceptance/auth-02-project-authorization.test.mjs
node --test tests/suites/25-ai-project-authorization-plan.test.ts
```

| Case | First result | Observation |
| --- | --- | --- |
| C01 | PASS | Existing AI conversation selector returns only effective grants; removed root drops from the list. |
| C02 | PASS | Without an AI Host, query reports unavailable (501), not an empty ready list. |
| C03 | PASS | Without a session, existing Host returns 403 and no project rows. |
| R01 | expected FAIL | New query 404 vs required 200 with three states and exact public keys. |
| R02 | expected FAIL | Replaced root already drops from existing chat selection; new query still returns 404 rather than pre/post snapshots. |
| R03 | expected FAIL | New query returns 404 vs the required 400 for a nonempty request. |

First run: exit 1; 3 pass, 3 expected fail, 0 skip/TODO. Existing AUTH-01 suite: 5/5 pass. The 404 is an unimplemented route, not a demonstrated authorization bypass or a product regression.

The dedicated suite stays outside P0 while intentionally red. Next: add the Host-only read implementation and run these same assertions unchanged. Then expand coverage for workspace visibility, malformed responses, cancellation and browser behavior; A05/A06 UI coverage is not yet implemented. Do not add grant/revoke, modify the stored list, or call credentials or the model transport.
