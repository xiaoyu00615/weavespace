# AUTH-03 composition · first RED

Fixed `3e2fb492c3a4f85f5f2f2c0df47dfcb211c36c4d`. Disposable FileStore and actual ProjectRuntime and loopback Host; test-only edit invocation is not an HTTP route. Native empty session index and receipt backend are stand-ins. Initial static-workspace fixture was discarded because static mode has no AI Host; this RED uses the managed runtime (same Store as the persistence candidate).

`node --test --test-timeout=9000 tests/acceptance/auth-03-composition.test.mjs`: 1 PASS (ordinary HTTP session-list baseline), 3 expected FAIL; no skipped or TODO. R01 fixture lacked shared reservation and returned committed instead of busy. R02 and R03 lacked runtime filtering and returned 200 rather than 403. This is a missing integration in a test-only composition and does not describe an exposed production grant-edit route.
