# DEV-CI-02C implementation after behavioral RED

RED SHA 69f59f92a58aa89910f504c13ba1b0429751de38, run 47508904232 job 145639398568: 6 tests, 1 pass (normal signal), 5 fail (W01/02/03/05/06), no skips/todo; bounded-waits=1; full P0 NOT_RUN. Artifact 15927892625, GitHub SHA256 e37189b083ed9a6b70bca8960c251827df201ec308849a498160b14f7862191f. First compile failure separately preserved. https://github.com/xiaoyu00615/weavespace/actions/runs/47508904232/artifacts/15927892625

Migrate exactly 10 original open/restore/bind wait sites, preserving every original business assertion and manual release point. Test-only withHeldStart races real signal, premature settlement/rejection and deadline, bounds scenario and drain, releases once, preserves errors. withFixtureCleanup bounds Host close and root cleanup, retains roots when close cannot be confirmed, aggregates errors. Shared and suite33 root cleanup no longer suppress rm errors; suite123 and suite124 H15 now clean roots. W07-W10 additional cleanup-focused tests (not part of initial red count).

CI review R01/R04 hardening: checkout persist-credentials false; capture owned TEMP identity at creation, recheck directory/native path and bigint triple before deleting; no claim of atomic identity+delete. No changes to production, package, original P0 runner or original assertion semantics. Other distinct gate families remain inventory candidates. Forced job cancellation may prevent evidence upload; runner/action versions remain mutable; arbitrary Promise cancellation not guaranteed and timed-out fixture is failure. Full gate executes only after focused regression succeeds. Review remains same-assistant evidence recheck, not another reviewer sign-off.

Migrated sites:
- tests/suites/33-s11c-restore-workflows.test.ts 33 PC-19 opened / pending
- tests/suites/33-s11c-restore-workflows.test.ts 33 PC-20 opened / pending
- tests/suites/115-s11uif03b2-view-groups.test.ts 115 B2-F04 started / pending
- tests/suites/115-s11uif03b2-view-groups.test.ts 115 B2-F05 started / pending
- tests/suites/116-s11uif03b3-view-instance-session.test.ts 116 B3-E01 started / first
- tests/suites/116-s11uif03b3-view-instance-session.test.ts 116 B3-E03 started / pending
- tests/suites/119-s11uif03b3r3-transaction-final.test.ts 119 E03 started / opening
- tests/suites/119-s11uif03b3r3-transaction-final.test.ts 119 E04 started / first
- tests/suites/123-s11uif03b4r3-recursive-workspace.test.ts 123 H15 openStarted / binding
- tests/suites/124-s11uif03b4r401-group-tabs.test.ts 124 H15 started / pendingBind
