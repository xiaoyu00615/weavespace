# FIX-03-PRE · Read-only investigation, initial checkpoint

Status: PRE_OPEN / SOURCE_FINDINGS_RECORDED. Not a design approval, RED execution, implementation or release acceptance.
Parent evidence-only F3 closure: a846a8ed286ad91ad68e19455d21424e57cc2f08.
Production tested baseline: 298c1ee522823e537d6a2d6982a93d4223cf392f.
Frozen main: 79b99e53ed218e06ece85c49af70d4cd2385ac3a.

## 1. Authoritative scope
Read original docs/evidence/fs-identity-design-01/{implementation-plan,transaction-and-platform-safety,identity-eligibility-matrix}.md and later fs-identity-fix-01/design-review-decisions.md. Apply later decisions over stale original design: manifest.identity participates in comparison (A03); FreshIdentity denotes provenance, not destructive-operation eligibility (A05); no preapproval of native extension or new protocol; historical identities and D7/D8/D9 cutover behavior frozen. D6: preserve/report objects of uncertain ownership, no guessed cleanup. Keep original FIX-03 P0 destructive transaction scope and FINAL assessment. A–E task subdivisions are organizational only; no expanding to UI or unrelated refactoring.

## 2. Current source observations (static evidence, not runtime reproduction)
Line references are against the tested local-provider.ts blob e0bc93b7d42de35cb2bcdcdce4a6011aed008e38.
| ID | Location | Observation / next proof |
|---|---|---|
| PRE-01 | local-provider.ts:1690–1711 writeEstablished | Save temp name is pid + Date.now(); writeFile is not exclusive. Catch removes path with rm(force:true) without recorded ownership comparison. Same-millisecond concurrency and external replacement are candidates; prove with deterministic schedule and actual file bytes before selecting a fix. Random naming alone is not an ownership proof. Preserve pre-rename commit identity, never manufacture it from the target. |
| PRE-02 | :1279–1319 and :2373–2412 | Trash/restore and move already create exclusive placeholders and read handle identity with BigInt before close. Do not repeat the old plan as if initial handle identity were absent. Later path probes compare exact dev/ino; evaluate lifetime, generation reuse and close semantics separately. |
| PRE-03 | :545–555, :1219–1254 | Temp discard and reservation release compare exact identity then unlink by path. This narrows but does not make check/unlink atomic. ProbeReservation distinguishes failed from missing; move's separate reservationState maps non-ENOENT failure to foreign. Review semantics before changing any path; do not claim identical ID implies lifetime continuity. |
| PRE-04 | :1046–1176, :2760–2836 | prepareTrashRoot may create internal directories; trash writes exclusive manifest before source and target final checks. Rejection paths release payload reservation but do not necessarily remove newly created manifest/op directory. Distinguish expected initialization effects, partial intent, original data preservation and reported outcome. D6 forbids deletion without ownership proof. Prove actual residual state and retry behavior. |
| PRE-05 | :2839–2857, :3024–3041 | Post-rename source/payload absence and target identity checked; UNKNOWN currently may return expected identity only when target matches, not independently observed mismatching identity. Investigate diagnostic-only channel without authorizing a new object or changing wire format. |
| PRE-06 | :2793–2828, :2977–3014 | Trash final source check precedes reservation check and root check; restore payload size/identity check follows reservation and root check. These are multiple observations, not atomic path operation. Preserve existing payload-size defenses; map remaining windows and platform limits. |
| PRE-07 | :797–843, :1080–1099 | Current op directory validator rejects even residual temporary names; owner-dir marker initialization permits specific temp names. Original G2 statement about whitelist cannot be applied uniformly. Investigate report-only recovery; no automatic scavenger. |
| PRE-08 | :2773–2785 and :987–1028 | New manifest identity is exact; existing manifest participates in restore matching. Original suggested identityEncoding field is diagnostic only; assess schema/parser compatibility before any addition. No historical rewrite. |

## 3. Remaining PRE gates (not performed)
- Complete fixed-SHA inventory of write/move/trash/restore, identity adapters, root continuity, Host/Store/reconciliation, contracts and existing fault hooks/tests. Trace actual callers and production vs test injection. Check current design decisions, including D6 and any later amendments, before freezing implementation.
- Map old H05/P4 and crash points P-5..P-8 onto current code; distinguish precision collision, genuine identity reuse, same object modification, foreign replacement. A constructed identical dev/ino alone cannot prove the OS distinguishes two objects; test independent evidence and achievable guarantees. Establish achievable deterministic tests, normal positives, negative controls, foreign-object bytes and owned/foreign side-effect checks.
- Evaluate Windows open-handle/rename/close and cleanup behavior in dedicated controlled probes; no native extension, global safety change or guessed ownership. Document residual atomicity limitations, never promise atomic check-and-rename with Node path APIs.
- Define file-level allowed/frozen scope for A–E and explicit decision questions before implementation; cross-layer edits only when proven necessary and authorized. Preserve raw history, root token namespace, D7/D8/D9 and existing assertions.
- Tooling follow-up: explicit TAP reporter and UTF-8 capture, preserve empty diff evidence and first failure; do not alter tested production code or ask user to repeat completed F2. Plan minimal CI use and real Windows final gate.
- No tests executed in PRE initial checkpoint. No production/test/workflow changes. This checkpoint does not close PRE or start FIX-03-A.

Next action: continue PRE investigation on this branch, produce full contract/consumer/risk matrix and reviewable RED plan. After approved PRE closure, proceed A then original dependencies. No UI work until FS-IDENTITY-FINAL disposition. UI V0.1 delivery checkpoint is documented in F3 closure.
