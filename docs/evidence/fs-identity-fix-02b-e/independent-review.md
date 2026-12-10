# FIX-02B-E · Independent test/evidence review

Status: PASS — E test-only stage closed; F ready.

## Reviewed baseline and boundary

- E branch: `wip/fs-identity-fix-02b-e-fixture-mutation`.
- Parent D branch HEAD: `a970ed326be3a8e9de6269632eaafa77442497d3`.
- Final E code/test SHA validated by Windows CI: `966766b445912e20919cca9a3d61611777db8ad4`.
- `main`: `79b99e53ed218e06ece85c49af70d4cd2385ac3a` (unchanged).
- Diff contains workflow/evidence/scripts and three test files only. No production source, Host, Store, Provider, consumer, schema or protocol changes.

## Fixture review

- Suite 140: E04-02 and E08-01 exact `wsid1` assertions remain unchanged. Only stale phase comments were corrected. E07-01 foreign payload identity evidence now uses `lstat({ bigint: true })` plus `encodeExactIdentity`; its zero-byte, source-preservation and external-object assertions remain.
- Suite 90: R1-01a reservation/foreign object identities and R1-02d marker-file identity now use an independent BigInt Stats oracle. R1-02e/R1-02f marker fixtures use the same canonical encoder from actual BigInt directory Stats. Their sentinel, marker-byte, marker-inode, payload-absence and source-preservation assertions remain.
- Suite 93: `diskIdentity` remains independent of Provider and now uses `encodeExactIdentity` from BigInt Stats; R2-04a temporary/forged object identity evidence uses this oracle. Size-only and existence-only reads remain unchanged.
- Suites 141 and 144 were audited and left unchanged: their raw legacy fixture encodings intentionally represent historical records; their actual object reads already use BigInt Stats.

## Mutation review

- E-MUT-01 modifies only the internal `sameEntryIdentity` alias to a lossy Number comparator. Its baseline is green; only P05 fails under the mutant with `MOVED` instead of `REJECTED`; the remaining 24 tests pass. Source bytes restore to the captured SHA256 and tracked production diff is zero.
- E-MUT-02 independently modifies only the public `trashEntry` source-identity gate to a lossy legacy Number comparison. Its baseline is green; only A01 fails under the mutant with `MOVED` instead of `REJECTED`; the remaining 24 tests pass. It is not combined with E-MUT-01.
- Both mutations restore the production source in `finally`, verify exact bytes/SHA256, check unstaged/staged diff and status, and are followed by a fresh 25/25 Suite 143 run.
- The final production source SHA256 after both restores is `435fcf52f69cd04820184c1e7e113f2bb8b0749e671122c391bafb2669a92109`.

## Windows matrix

- Run #3 / ID `47533346033`, conclusion `success`, exact checkout SHA `966766b445912e20919cca9a3d61611777db8ad4`.
- Suites: 139 53/53; 90+93 51/51; 140+141 25/25; 143 25/25; 144 14/14; 145 7/7; 146 1/1; 147 20/20.
- Total: 196 tests passed, zero failures, zero skips, zero TODOs.
- Core/apps typecheck: PASS. NTFS roots 3/3 READY; junction controls 3/3 REJECTED. Owned TEMP identity verification and cleanup: PASS.
- Evidence artifact: ID `15937319654`, 44,708 bytes, SHA256 `db2efdbf9e6a90fa4793d4a1de731c6f5d4f9d4b470549a059ef4b1107d57600`.

## Preserved first attempt

- Run #1 / ID `47533225461` failed only because the Suite 139 verifier expected 58 while the actual TAP output was 53/53 PASS. The attempt and artifact `15938128636` are retained. The expected count was corrected on a new SHA; no test or security assertion was altered.

## Conclusion

E is closed strictly as test-fixture adaptation and independent mutation validation. No production behavior was changed. This does not claim full P0 or WorkBuddy/user NTFS acceptance; those remain F gates. No merge or release.
