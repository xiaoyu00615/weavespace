# AI-F06 — DSH ACP runtime feasibility (Windows local microVM)

**Verdict: `BLOCKED_ENV`.**
**Phase 1: PASS. Phase 2: complete as a read-only investigation. Phases 3–6: not executed.**

This round proves one thing and refuses to imply anything else: on this Windows host the runtime the
task is built on does not exist, so the official DSH was never launched, no ACP byte was exchanged,
and no sandbox network rule was tested. Two independent hard preconditions are missing, and both can
only be fixed by actions this task explicitly forbids without separate authorisation — installing
Docker Sandboxes, and enabling Windows Hypervisor Platform.

No production code, UI, plugin, Host, Storage or test assertion was touched.

---

## 1. What this round did, and deliberately did not do

Executed:

- Phase 1 in full: repository verified, `origin` fetched, R5 SHA checked, `main` compared to
  `origin/main`, worktree/index/untracked state inspected, branch created from the exact R5 SHA.
- Phase 2 in full as read-only investigation: OS and architecture, CPU virtualisation capability,
  Windows Hypervisor Platform state, presence of `sbx`, Docker Sandboxes CLI version, `sbx diagnose`,
  local sandbox service state, network posture, login state.
- Verification that the pinned DSH SHA is real and currently resolvable at `origin`.

Not executed, by rule or by blocker:

| Action | Why not |
|---|---|
| Install `sbx` | Forbidden without separate authorisation |
| Enable Windows Hypervisor Platform | Forbidden without separate authorisation (elevated + reboot) |
| Create sandbox `weavespace-dsh-f06` | No `sbx` |
| Fetch or run DSH | No sandbox; and DSH must not run on the host |
| `pnpm install` | Only legal inside the sandbox |
| Any ACP frame | No stdio pipe into any sandbox |
| Start the Phase 6 host HTTP server | No sandbox to test against; nothing was opened, nothing to clean up |
| `sbx login`, Docker Cloud sandbox | Out of scope and unnecessary |
| Modify global network policy, BIOS, boot config, security settings | Forbidden |

---

## 2. Environment

Full raw probe in `environment.txt`; the facts that decide the gate:

```
OS            Microsoft Windows 11 专业版, 10.0.26200, 64-bit
CPU           11th Gen Intel Core i5-1135G7, 4C/8T
Hypervisor    HypervisorPresent=True  (VT-x already active for Hyper-V)
WHP           HypervisorPlatform = Disabled        <-- hard blocker
Hyper-V       Microsoft-Hyper-V-All = Enabled
VMP           VirtualMachinePlatform = Enabled
WSL           installed and enabled (not required by sbx)
Memory        7915 MB total, 342 MB free at probe time
Disk          C: 12.1 GB free, D: 77.3 GB free
Node          v22.23.4  (outside ^24.22.3 || >=26.13.1 — irrelevant inside the VM)
pnpm          11.20.0
Docker CLI    29.0.1, legacy `docker sandbox` plugin v0.6.0, daemon not running
Elevated      True (administrator token available, but no privileged change was made)
```

---

## 3. Blocking finding 1 — the `sbx` CLI is not installed

Every Phase 3–6 command in the task is an `sbx` command. On this host:

```
$ sbx version       -> exit 127  (command not found)
$ sbx diagnose      -> exit 127
$ sbx ls            -> exit 127
$ sbx policy ls --wide -> exit 127
$ sbx create --help -> exit 127
$ sbx exec --help   -> exit 127
```

No `sbx` binary exists anywhere under `C:\Program Files\Docker` or the user CLI-plugin directory
(`sbx-version.txt`).

`sbx` is Docker's standalone Sandboxes CLI and is **not** bundled with Docker Desktop. It is
installable here — `winget search Docker.sbx` reports `Docker Sandboxes 0.55.2` — but installing it
is precisely the action the task withholds authorisation for.

Remediation, for a later authorised round (not executed):

```
winget install -h Docker.sbx      # requires explicit authorisation
```

## 4. Blocking finding 2 — Windows Hypervisor Platform is disabled

Docker's own install requirements for local sandboxes on Windows are Windows 11 64-bit plus
**Windows Hypervisor Platform enabled from an elevated PowerShell**:

```
Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All
```

On this host `HypervisorPlatform = Disabled`, while Hyper-V itself is enabled
(`hypervisorlaunchtype Auto`, `HypervisorPresent=True`). So the CPU supports virtualisation and the
hypervisor is already running; what is missing is the WHP API surface that `sbx` needs to start its
own microVM.

This is an additional, independent blocker: even with `sbx` installed, local sandbox creation would
still fail until WHP is enabled and the machine rebooted. Note also that a reboot is already pending
on this host (`CBS_RebootPending = True`), so the remediation is not a no-op.

Both blockers are therefore stacked, and both are on the forbidden-action list.

## 5. Why the installed `docker sandbox` plugin is not a substitute

The host does have a plugin that looks related. It is not the product this task specifies, and
substituting it would silently change the architecture under test:

```
$ docker sandbox --help
Commands: inspect, ls, rm, run, version
$ docker sandbox create --help  -> falls back to root help (no such subcommand)
$ docker sandbox exec --help    -> falls back to root help (no such subcommand)
$ docker sandbox policy ls --wide -> unknown flag
$ docker sandbox run --help
  <agent> must be one of: claude, gemini
  --workspace defaults to the current directory, "exposed inside the sandbox at the same path"
```

Four disqualifying differences:

1. No `create`, no `exec`, no `policy`, no `diagnose` — the Phase 3/5/6 surfaces simply do not exist.
2. `run` requires a host workspace mount, which directly violates the mountless requirement.
3. The only supported agents are `claude` and `gemini`; there is no mountless `shell` sandbox for a
   custom binary such as DSH.
4. The plugin's own daemon is unavailable (`docker sandbox ls` → daemon not ready), and this entry
   point is the deprecated Docker Desktop one that Docker has replaced with `sbx`.

Using it would have produced evidence about a different runtime, so it was not used.

---

## 6. Secondary observations (not blockers, but material for the next round)

- **Egress is intermittent.** Six `git ls-remote` attempts total: two failed with
  `CONNECT tunnel failed, response 502`, then a burst of five succeeded (`network-egress.txt`).
  Fetching the pinned source inside a sandbox will need retry tolerance. This is a network
  reliability fact, not a permission fact.
- **The pinned DSH SHA is real and current.** `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` equals the
  repository `HEAD`, so the pin is valid. Nothing beyond that was verified — the source was never
  fetched.
- **Capacity is tight.** 7.9 GB RAM with 342 MB free, and only 12.1 GB free on `C:`. A microVM
  already holding a Docker engine, plus a Node 24 toolchain and a pnpm store, is a realistic
  capacity risk on this machine even after the gate is unblocked.
- **Host firewall is off on all three profiles.** Pre-existing, not changed here. It is also a
  reminder that isolation in the target architecture must be delivered by the microVM boundary, not
  by this host firewall.

---

## 7. Phase-by-phase status

| Phase | Scope | Result |
|---|---|---|
| 1 | Git baseline | **PASS** — HEAD = `8403e5a4…`, `HEAD^` = `416f6e71…`, `main` = `origin/main` = `79b99e5…`, branch created from the exact SHA, nothing stashed, no duplicate worktree (`git-baseline.txt`) |
| 2 | Environment investigation | **COMPLETE (read-only)** — two hard preconditions missing; gate = `BLOCKED_ENV` |
| 3 | Create isolated microVM | **NOT EXECUTED** — no `sbx` |
| 4 | Run official DSH | **NOT EXECUTED** — no sandbox |
| 5 | ACP stdio ACP-01…ACP-08 | **NOT EXECUTED** — no stdio pipe |
| 6 | Host Gateway network test | **NOT EXECUTED** — no sandbox |

Because Phase 2's gate is not satisfied, Phases 3–6 were correctly not started: the task says they
may only proceed once Phase 2 fully passes.

## 8. Acceptance evaluation

`PASS` requires all thirteen conditions simultaneously. None of the runtime conditions can be
evaluated:

| PASS condition | Result |
|---|---|
| Official DSH pinned version actually starts | NOT MET — never started |
| Runs inside an isolated local microVM | NOT MET — no VM |
| No host project directory mounted | VACUOUS — no sandbox |
| Node version satisfies the official requirement | NOT VERIFIED (host Node out of range; VM Node never checked) |
| Host reaches ACP stdio via `sbx exec -i` | NOT MET |
| ACP initialize succeeds | NOT MET |
| Session create / list / close succeed | NOT MET |
| Process exit and resume behaviour verified | NOT MET |
| stdout free of protocol pollution | NOT VERIFIED |
| Host Gateway designated port reachable | NOT MET |
| Unauthorised port and unrelated egress blocked | NOT MET |
| No real credentials entered the sandbox | HOLDS — nothing entered anything |
| No WeaveSpace production code modified | HOLDS — evidence directory only |

`PARTIAL` does not apply either: it requires DSH to have started successfully, which it did not.

None of the `FAIL` triggers occurred — no file over-reach, no isolation bypass, no protocol
pollution, no SHA mismatch, no silent use of a host directory, no credential exposure. The
`BLOCKED_ENV` rule is the exact match: *the system lacks the prerequisites to run, or needs an
administrator action that has not been authorised.*

## 9. The ten required answers

1. **Does the Windows environment meet the requirements?** No. Two hard prerequisites are missing:
   `sbx` is absent, and Windows Hypervisor Platform is disabled. Windows 11 x64, the CPU and the
   running hypervisor are all fine.
2. **Did Docker Sandboxes actually start?** No. It is not installed. The only related software
   present is the deprecated Docker Desktop `docker sandbox` plugin, which is a different product
   with an incompatible command surface.
3. **Was mountless isolation achieved?** Not testable, therefore not claimed. No sandbox exists, so
   no mount decision was made either way.
4. **Did the official DSH version run?** No. The source was never fetched and the process never
   started. The pinned SHA was only confirmed to exist at `origin`.
5. **Did ACP communicate completely over host stdio?** No. No stdio channel existed.
6. **How did session lifecycle verification go?** Not performed. ACP-01 through ACP-08 are all
   `NOT EXECUTED`.
7. **Is the Host Gateway reachable under control?** Not tested. No allow rule was created, so none
   needed removal; the before/after policy files record that absence explicitly.
8. **Are there security boundary gaps?** No gap was introduced or observed, because no boundary was
   built. The unproven surface is everything: mount behaviour, port publishing, per-sandbox egress
   scoping, credential handling, and whether DSH pollutes stdout. That surface must be treated as
   entirely unverified.
9. **What remains BLOCKED?** Two things, both requiring authorisation: installing `sbx`
   (`winget install -h Docker.sbx`), and enabling Windows Hypervisor Platform from an elevated
   shell plus a reboot. Everything downstream inherits the block.
10. **Is R07 condition met?** No. The feasibility question the round was asked — *can the official
    DSH run in a controlled local microVM and be driven over ACP?* — is still open, not answered
    negatively. It cannot be answered until the two prerequisites are authorised.

## 10. What a later round needs in order to proceed

1. Authorisation to install `sbx` (`Docker.sbx 0.55.2` via winget) — no Docker Desktop dependency.
2. Authorisation to enable `HypervisorPlatform` from an elevated PowerShell, plus a reboot. A reboot
   is already pending on this host, so this should be scheduled rather than treated as instant.
3. A decision on capacity: at least a few GB of free RAM during the run and several GB of free disk
   for the VM image, the Node 24 toolchain and the pnpm store.
4. Tolerance for intermittent egress (`502` bursts) during the in-sandbox fetch, without weakening
   the allow-list: retries for a fetch are acceptable; retrying a *test* is not.
5. No change to the pin: `0.2.3-alpha.4` / `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`, ACP SDK
   `1.4.0`, Node `24.22.3`.

## 11. Safety invariants held this round

- Repository: single sanctioned directory, no new worktree or clone, branch created from the exact
  R5 SHA, `main` untouched, prior working branch intact and in sync with its remote.
- Changes limited to `docs/evidence/ai-f06-dsh-acp-runtime-feasibility/`. No production code, UI,
  plugin, Host, Storage or test assertion modified.
- `apps/server/src/ai-agent-status.ts` still reports `state: 'blocked'`,
  `reason: 'isolation-unverified'`, `executionEnabled: false`. The Agent was not enabled.
- No system modification: nothing installed, no optional feature changed, no BIOS/boot/security
  change, no admin-privileged operation performed.
- No credential handling: no API key, token, cookie or user data read, written or transmitted. Proxy
  variable *values* are not recorded, only their presence.
- No Docker account login, no cloud sandbox, no global network policy change.
- No test was re-run to mask a failure, because no acceptance test ever ran. The read-only probes in
  `environment.txt` and `sbx-diagnose.txt` were executed more than once, solely to correct the
  capture format of the log itself (GBK/UTF-8 mixing and `exit=` values polluted by `|| true`). Those
  are probes, not gates; no result and no failure was overwritten.

### Log formatting note

Two captured logs (`environment.txt`, `sbx-version.txt`) carried trailing spaces produced by the
localised `netsh` output, and one trailing blank line at EOF. These were stripped so that
`git diff --check` passes. Whitespace only: no command output line, exit code, hash or verdict was
altered. `sha256sums.txt` was regenerated against the final bytes and verifies clean.

## 12. Evidence index

| File | Status |
|---|---|
| `README.md` | this report |
| `git-baseline.txt` | produced — Phase 1 chronology from `git reflog` plus observed state |
| `environment.txt` | produced — OS, CPU, features, toolchain, daemon, firewall, egress |
| `sbx-version.txt` | produced — `sbx` absent (exit 127) and the legacy plugin's real command surface |
| `sbx-diagnose.txt` | produced — substitute diagnostics, explicitly **not** `sbx diagnose` output |
| `sandbox-inspect.json` | NOT PRODUCED — records that no sandbox exists |
| `sandbox-policy-before.json` | NOT PRODUCED — records that no sandbox policy exists, plus host posture |
| `sandbox-policy-after.json` | NOT PRODUCED — records that no rule was added, so none was removed |
| `dsh-version.txt` | produced — pins, the `HEAD` match, and the per-check NOT EXECUTED table |
| `network-egress.txt` | produced — five consecutive `ls-remote` successes, proxy names redacted |
| `NOT-PRODUCED.md` | produced — why `install.log`, `acp-stdio.log`, `acp-client/`, `host-gateway.log` are absent |
| `sha256sums.txt` | produced — hashes of every file above except itself |
