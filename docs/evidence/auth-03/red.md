# AUTH-03 first RED · internal transaction

Source PRE: `535a677184a6184b545d7306f2d8fd935e491632`. Linux / Node 24, no product writes or new production route. Tests use a temporary real FileStore for existing CLI lock control and injected test ports for the future internal transaction.

```sh
node --test tests/acceptance/auth-03-project-authorization-edit.test.mjs tests/acceptance/auth-02-project-authorization.test.mjs tests/suites/25-ai-project-authorization-plan.test.ts tests/dev/v01-ai-bootstrap.test.mjs
```

First run exit 1: **19 pass, one expected fail, seven skipped**, no TODO. C01 verified the open FileStore owns a real workspace.lock and the legacy writer refuses without changing files or the prior receipt. AUTH-01/02 and bootstrap controls were green. R00 correctly failed on the missing internal module. R01–R07 are executable specifications, but skipped on the baseline because R00 is absent; none were observed to pass or fail there.

The seven checks cover non-development/ownership gates, rejection/cancellation, revision change, root/lock/request change after approval, uncertain receipt, busy revocation, and verified receipt before publication. No native approvals, OS credentials, production API, crash/restart or user data are involved. Implement the internal seam behind test ports; a passing suite will not authorize wiring to Host or expose runtime writes.
