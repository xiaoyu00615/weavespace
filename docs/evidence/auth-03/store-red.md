# AUTH-03 Store slice · first RED

Base `fbf550336b5576df85c22f252f5b166ade885bbf`. Linux, Node 24, actual disposable FileStore with native filesystem, existing CLI bootstrap codec and injected in-memory receipt vault. No user data, native approval or credential service.

Command: `node --test tests/acceptance/auth-03-owned-bootstrap.test.mjs`

7 tests: 1 pass (opt-out has no authority), 6 expected fails (S01–S05/S07: readWithOwnedStore is not a function), 0 skipped/TODO. S01 exercises a pre-lock snapshot replaced by a confirmed pre-lock CLI save, then expects a post-lock authoritative read. Others check absent/invalid receipts, closure, lock disappearance during read, and Store identity replacement. The failures show a missing seam; they do not claim any current production bypass. No existing or planned owner-side writer was enabled.
