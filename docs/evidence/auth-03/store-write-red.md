# AUTH-03 owned write · first RED

Source `49ffd162e7908cb1bee349d09ed16b372fe21aff`. Prior owned read slice: Ubuntu/Windows 36/36, run 50220920214. Linux/Node 24 first run of `node --test tests/acceptance/auth-03-owned-bootstrap-write.test.mjs`: 0 pass / 7 expected fails / 0 skip/TODO. Each fails at the missing internal adapter, not a detected regression or working production route. The fixtures use actual disposable disk/Store and an injected in-memory credential receipt service, never Windows Credential Manager or real user data.

W01–W07 cover successful read-back and legacy reopen, stale revision, lock loss at admission, indeterminate receipt write, acknowledgement with no receipt change, initialization/opt-out boundary, and denied admission. Leave this test file unchanged when implementing the adapter.
