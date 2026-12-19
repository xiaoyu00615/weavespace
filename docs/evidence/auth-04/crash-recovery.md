# AUTH-04A · disposable process-termination recovery

**Baseline:** AUTH-03 `7f26aa4e066cfef382176a9401111f24c693bdac`; Ubuntu and Windows each 47/47 in Run 50223246783. This slice adds tests and CI only. No product source, launcher, release or write route change.

## Procedure and outcomes

A disposable child owns a real FileStore lock and uses the existing isolated receipt adapter. At each named phase, the parent verifies a second owner is denied, terminates the dedicated child without cleanup, verifies the old lock remains, and reopens the Store under a fresh owner. The test verifies the candidate file was staged on disk. The credential receipt is a file-backed substitute, not Credential Manager.

| Phase | Verified state after reacquiring the Store |
| --- | --- |
| Candidate file staged; receipt untouched | Previous grants remain; staged file alone is not a grant |
| Receipt published; verification not returned | New grants selected by the receipt |
| Write verified; no runtime publication before exit | New grants selected by the receipt |
| Authoritative receipt unreadable | Unavailable; no fallback |
| Authoritative receipt missing with staged file present | Unavailable; no fallback |

In the three readable cases, the newly opened owner and the existing CLI reader agree. These are characterization tests, not a manufactured RED. Linux local: 5/5 new checks, combined 52/52, no skips/TODO. Cross-platform CI is separate. This is process termination, not power-loss testing or Windows native credential validation.

## AUTH-04B · native interactive gate (pending)

1. Use a dedicated interactive Windows x64 environment and disposable workspace/account with synthetic project names and one scoped test receipt. Record fixed SHA, OS build and interactive desktop status. Do not use real Provider secrets.
2. Build a test-only native confirmation path for project grants, not Provider catalog approval semantics. Show one project and one operation in the local prompt. Native visibility and secure presentation require actual interactive evidence.
3. A human tester exercises accept, reject and close. Exercise timeout, presenter unavailable and disconnect separately. Verify no receipt change for negative cases. Neither an e2e flag nor headless CI is human confirmation.
4. With only the dedicated test credential, repeat process termination before and after receipt change. Check old/new state and refusal when evidence is unavailable; remove the synthetic receipt afterward. Report non-sensitive results only.
5. Keep authorization write disabled until the native evidence and UI/legacy compatibility pass separately. A dedicated Windows VM with a real desktop is sufficient; the user's original workspace is not required.
