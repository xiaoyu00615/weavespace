# F-02 — isolated compatibility rehearsal (Windows NTFS)

**Result:** `OLD_RUNTIME_GENERATED_SAMPLE_PASS / AUTHENTIC_USER_HISTORY_OPEN`. F-05 was not run by this rehearsal.

| Item | Reference |
| --- | --- |
| Old writer | `5123e6840452917abfe82e6fdc700f5ab5e0519f` |
| New reader | `1a6542800cf2900fa0f32b42b3e156c47523f1db` |
| Executed harness | `2e499d5a5a7697029dd9101ef8ff2301ccc38bbb` |
| First Windows run | [47731616033](https://github.com/xiaoyu00615/weavespace/actions/runs/47731616033), job 146342056694, success |
| Original artifact | [16022265861](https://github.com/xiaoyu00615/weavespace/actions/runs/47731616033/artifacts/16022265861), 2671 bytes, six files, expiry 2027-03-07 UTC |
| Artifact SHA-256 reported by GitHub | `9fd654b22912951af94eda78eceda5b681c52dad3eb3a77c81012030d2fd4588` |

Linux portable preflight passed, but is not NTFS evidence. On Windows Node 22.23.5 the official run verified the disposable TEMP volume was NTFS, checked out both runtimes separately, and independently installed their dependencies. The old serializer authorized only the disposable project; the old Host then wrote the hidden, metadata and trash history using its HTTP APIs. No history entries were injected. The raw old workspace SHA-256 was `0e499d73c3554fc2e18d435c10e9e7282ca868ce0525745c1136a35b494edd90`.

With the old Host stopped, the new Host read the same physical root and store. Hidden state and metadata remained active (alias `old edition` retained); all historical raw record identities and the pre-restore marker and manifest bytes were preserved. Payload SHA-256 and physical identity matched after safe restore. A separate clean workspace passed new-runtime trash/restore. No production sources or pre-existing assertions changed.

This run naturally produced safe legacy identities for the hidden, metadata, trash record, owner and manifest. The unprovable-legacy branch of this new harness was not exercised; do not confuse pre-existing regression coverage with a real unsafe sample from this run. No authentic user's historical workspace, no user machine, no direct downgrade, no F-05 verdict, and no full FINAL pass. The next work item is isolated F-05 with the writer stopped during backup/restore. No main merge.
