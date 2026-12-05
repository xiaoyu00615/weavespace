# DEV-CI-01A / 01B — diagnostic-only trial

Base: 63ace94492329258c196def54b8c694b3e347a99 (Windows CI historical failure). PRE and main are not modified.

- Root probe calls actual inspectProjectRoot, rootTokenOf and isUntrustedResolution on owned temporary directories under default temp, checkout and RUNNER_TEMP if provided. Outputs literal/native paths, actual drive filesystem, bigint values and inspection reason. Junction/dir-link negative control; unavailable control reported NOT_OBSERVED, never PASS.
- B2-F04 diagnostic uses original harness and production opener, races actual started signal against premature settlement and bounded wait. Releases gate and closes owned resources in finally; hard watchdog. Original suite independently run unchanged under a bounded diagnostic invocation.
- Diagnostic branch only: full Windows job is skipped explicitly, NOT a P0 pass. All other branches retain original job behavior. No npm install required by these Node-only diagnostic imports; if dependency missing, record failure, do not substitute fake implementation.
- Both original CI runs emitted 519 results, 80 not ok, last B2-F03; candidate B2-F04 early-return hypothesis remains unverified until runner logs. No production or test assertion changes.
- No claim of full validation, PRE exit, or Windows behavior before actual run evidence.
