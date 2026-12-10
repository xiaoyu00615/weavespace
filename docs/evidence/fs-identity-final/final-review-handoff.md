# FS-IDENTITY-FINAL · F-05 evidence and F-04 engineering review

2026-12-07. Review status: **`FINAL_REVIEW_READY / F02_AUTHENTIC_WORKSPACE_OPEN`**. Not a release, a main merge, or a completed FINAL sign-off.

## Gate handoff

| Gate | Disposition |
| --- | --- |
| F-01 | Product joint run `e4c6fcf6fa2513d0e2f3f061940db55b50e00328`: both typechecks, Shell build and P0 native exits 0. P0: 2,722 pass, 0 failures, 2 skip, 1 TODO. Final tooling-only run `f26768049e674c597fae606c55e9c97c6cc88567`: with unchanged product sources, working-tree and cached whitespace checks both exited 0. Selected original gate logs are committed byte-for-byte inside the archive below. |
| F-02 | [Old-runtime-generated Windows NTFS sample passed](./f02-isolated-ntfs-rehearsal.md); no authentic historical user workspace verified. The actual sample contained only safe legacy identities, not all L1–L10 cases. Later D1–D9 still override obsolete assumptions in that matrix. Full original F-02 remains open. |
| F-03 | [Original six probes](./original-probes-review.md): seven independent variants, 16 normal controls, first failure and surviving cases preserved. |
| F-04 | Engineering dispositions below; residual risks not approved or marked resolved on behalf of the owner. |
| F-05 | Isolated Windows NTFS backup recovery passed. Direct binary downgrade alone observed unsafe for the tested modern record. |

### F-01 durable raw logs

`f01-gate-logs.zip.b64` contains byte-identical original excerpts as whole log files from Actions runs 47665119942 (artifact 15993634894, original ZIP SHA-256 `c217f50dfc2e596fe5a46c6161628f48b9b71a92a49e1ef7786670cff5affe5b`) and 47723374345 (artifact 16018970424, original ZIP SHA-256 `94beb0ea41a44e01a21968d71a2bbb817f5ba19653106c582b60915b77a36567`). The second run's Git checks are represented by its native exit ledger and final Git log, not a fabricated separate diff stdout. Both original ZIPs were CRC checked; no full P0 re-run for this docs/tooling branch.

```sh
base64 -d f01-gate-logs.zip.b64 > f01-gate-logs.zip
sha256sum f01-gate-logs.zip
unzip -t f01-gate-logs.zip
```

Expected ZIP SHA-256 `97963b20c18ca1cb5cd9808669bfbd3c26287e71d78a9e0e416ab4c5b1dc63c4`; 140965 bytes, twelve original log files plus per-entry SHA-256 manifest.

## F-05 evidence

First formal run [47732163706](https://github.com/xiaoyu00615/weavespace/actions/runs/47732163706), job 146343792038, tested harness `e016aa0c2c326937dda760b416daf6ac4ff81bbb`. Fixed old reader `5123e6840452917abfe82e6fdc700f5ab5e0519f`; modern writer/recovery reader `1a6542800cf2900fa0f32b42b3e156c47523f1db`. Windows NTFS, Node 22.23.5; portable Linux preflight is not counted as formal evidence. Actual [artifact 16021912356](https://github.com/xiaoyu00615/weavespace/actions/runs/47732163706/artifacts/16021912356) downloaded and independently verified: 4795 bytes, 10 entries CRC valid, SHA-256 `d538d250dd6a8b7e579bfc37435b7955aadd897f5a97e37e0b9ff4814c7f3eb5`; all three native exits were 0.

1. The modern Host generated an exact-identity trash record via its public API. After shutdown, the complete disposable Store (config, config backup, revocation log) was copied and independently inventoried. Project-internal marker, manifest and real payload were independently hashed and archived as byte evidence only; the copy was never used to assert physical identity.
2. The old Host listed the record against a copied Store and the same disposable physical project. It changed its copy's status from `stored` to `conflicted`, reporting `canRestore=false`; no old restore endpoint was called. Original Store, project and backup inventories stayed unchanged.
3. With all Hosts stopped, the changed Store was quarantined, the complete backup restored and all Store file hashes matched. The modern Host reopened it, listed the original record as recoverable, and restored the original payload with unchanged physical identity and SHA-256 `79b6ffeeb2f7e85427b10faf21d65f7d3e1b451833413991dcb0c7dd6ca37f52`. Direct downgrade is not an approved recovery procedure.

## F-04 historical risk dispositions

| Historical risk | Disposition | Evidence and limit |
| --- | --- | --- |
| RISK-FS-IDENTITY-01 / Suite 89 P2-01t: expected reject, observed moved | **Partial.** Precision-collision mechanism mitigated, historical incident not closed. | Original P1/P2 Windows checks and provider regression evidence cover exact reads and non-collapsing encodings; FIX-02B P05 independently detects numeric identity-comparison regression. Historical run does not establish its triggering mechanism; true ID reuse and a post-observation race remain possible. |
| RISK-FS-IDENTITY-02 / Suite 103 R1-B03: expected moved, observed none | **Open as a historical incident.** Current contract hardened. | Preserve raw keys and do not silently remap unsafe history. INV-01 had no intermediate set response from the original run; its modeled rejected-create case establishes an alternative explanation, not the incident's root cause. New green runs cannot close this. |
| Suite 86 R1-02c: reported identity equaled that of a post-commit replacement | **Partial.** Commit-evidence path hardened, historical attribution remains open. | Original FINAL P5 / F03-B04 verifies commit-side identity remains distinct from the post-commit replacement; the old observation's exact cause is not established. This is not a general pathname atomicity guarantee. |

Primary project evidence: [INV-01 historical reproductions and limitations](../fs-identity-inv-01/reproduction-report.md), [FINAL probes](./original-probes-review.md), and [E1 independent evidence](../fs-identity-fix-03-e/e1-final-independent-review.md). Retain platform limits: true ID reuse/ABA, non-atomic check/use window, historical residue report-only. User-machine FIX-03 evidence is also distinct from hosted Windows. Do not edit real history or force a legacy state to make the matrix appear complete.

## Owner review

Keep FINAL open until the authentic-history requirement can be satisfied through narrowly scoped local evidence, or the owner explicitly accepts the scoped cloud result as an exception and signs the residual risks. A local evidence plan must retain raw config privately, preserve original root continuity and avoid writes to the real workspace. No production/test assertion changes; no deployment, no merge to main, no premature UI transition.
