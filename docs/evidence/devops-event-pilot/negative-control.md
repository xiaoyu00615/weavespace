# Intentional orchestration negative control

This branch differs from the positive pilot only by this marker. Its name selects a deliberate preflight exit 1 after recording the fixed target and orchestrator SHA. Expected: contract, mutation and full P0 skipped; archive still emits NEGATIVE_CONTROL_BLOCKED_AS_EXPECTED. Overall workflow failure is intentional. No production changes or release approval.
