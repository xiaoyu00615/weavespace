# Required artefacts that were not produced, and why

The task lists 13 artefacts. Nine exist in this directory. The four below could not be produced
because the prerequisite runtime does not exist on this host. They are enumerated here instead of
being created with placeholder content, so that no reviewer can mistake absence for success.

Nothing in this file may be read as evidence that the corresponding test passed.

## 1. `install.log` — dependency installation

Not attempted. `pnpm install --frozen-lockfile` is only permitted inside the sandbox ("dependency
installation may only happen inside the sandbox"). No sandbox exists. Running it on the host would
violate that rule and would also require a Node version the host does not have.

What would be needed: a running sandbox with the pinned source at
`da0d9842537f4ce472691d53ad9467eaa5a0b0a8` and sandbox-scoped egress to `registry.npmjs.org:443`
(plus `github.com:443`, `codeload.github.com:443`, `objects.githubusercontent.com:443` if any
dependency is a git URL).

## 2. `acp-stdio.log` — ACP-01 … ACP-08

Not attempted. Every ACP check depends on `sbx exec -i --no-progress` providing the stdio pipe into
the sandbox. Without `sbx`, there is no pipe, no DSH process, and no protocol traffic. Writing a log
that shows "initialize succeeded" would be fabrication.

Status of each protocol check:

| Check | Status |
|---|---|
| ACP-01 Initialize | NOT EXECUTED |
| ACP-02 Authenticate | NOT EXECUTED |
| ACP-03 Session New | NOT EXECUTED |
| ACP-04 Session List | NOT EXECUTED |
| ACP-05 Session Close | NOT EXECUTED |
| ACP-06 Process Restart | NOT EXECUTED |
| ACP-07 Session Resume | NOT EXECUTED |
| ACP-08 Process Exit / EOF | NOT EXECUTED |

Also unproven as a consequence: whether DSH writes to stdout anything that is not a JSON-RPC frame
(the "no protocol pollution" criterion), and whether session persistence survives a restart without
a model turn.

## 3. `acp-client/` — client test code

Not produced. No client was written or run, because there was nothing to connect to. Writing an
unexecuted client and shipping it as "the code actually used" would misrepresent the round. The
directory is intentionally absent.

What a later round must build, per the task: an official-SDK client (`@agentclientprotocol/sdk@1.4.0`)
driving the sandboxed DSH over separate stdin/stdout pipes with stderr captured separately, no TTY,
modelled on the upstream `dsh-subagent-acp` and ACP test code rather than an invented frame format.

## 4. `host-gateway.log` — Phase 6

Not attempted. Phase 6 requires a live sandbox to test `host.docker.internal:<port>` against a
throwaway host HTTP server, plus sandbox-scoped allow rules that can be added and then removed.
None of that is possible without the runtime.

Consequently these four Phase 6 propositions remain unproven on this platform:

- an allowed port is reachable from the sandbox;
- a non-allowed port is not reachable;
- unrelated external addresses stay blocked;
- other host services stay unreachable.

The temporary host server was therefore never started, so no port was opened and nothing needed
cleaning up.
