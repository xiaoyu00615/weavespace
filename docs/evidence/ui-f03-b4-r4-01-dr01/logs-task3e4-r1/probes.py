#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TASK-3E-4-R1 变异探针驱动。

每个探针：读原文件 → 断言目标片段出现且次数正确 → 写入变异 → 跑定向用例
→ 按字节写回原文 → 校验 SHA-256。
"""
import hashlib
import io
import os
import subprocess
import sys

ROOT = r"D:\Workspace\projects\weavespace"
COORD = os.path.join(ROOT, "apps/shell/src/state/verified-projects-coordinator.ts")
MACHINE = os.path.join(ROOT, "apps/shell/src/state/verified-projects.ts")
ADDPROJ = os.path.join(ROOT, "apps/shell/src/state/add-project.ts")
RUNTIME = os.path.join(ROOT, "apps/shell/src/state/unsaved-mark-runtime.ts")
IDENT = os.path.join(ROOT, "apps/shell/src/state/workspace-identity-sync.ts")
PROVIDER = os.path.join(ROOT, "apps/shell/src/state/DocumentActionsContext.tsx")
SUITE = "tests/suites/136-dr01-verified-projects-wiring.test.ts"


def sha(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


PROBES = [
    # (id, 说明, [(file, old, new), ...], 目标用例正则)
    ("M1", "连接成功后不核验（verify 恒 false）", [
        (COORD,
         "        verify: connected.workspaceMode === 'multi',",
         "        verify: false,"),
    ], "T3E4-A1|T3E4-H1"),

    ("M2", "添加失败/未知也核验", [
        (COORD,
         "  return result.kind === 'cancelled' || result.kind === 'rejected';",
         "  return true;"),
    ], "T3E4-B7"),

    ("M3", "移除结果未知也核验", [
        (COORD,
         "  // 明确零变更：一次核验恢复活性\n  return result.kind === 'failed' || result.kind === 'unsupported';",
         "  return true;"),
    ], "T3E4-C6"),

    ("M4", "resync 只看 ok，不看身份同步", [
        (COORD,
         "    report.result.ok &&\n    report.projectsSynced &&\n    report.rootsSynced &&\n    report.identitySynced\n  );",
         "    report.result.ok &&\n    report.projectsSynced &&\n    report.rootsSynced\n  );"),
    ], "T3E4-D4"),

    ("M5", "提交前不作废旧证据", [
        (COORD,
         "    beginAdd() {\n      const ticket = coordinator.beginOperation('add');\n      // 成员集合从这一刻起可能已经不再可信（真实 pick 请求就在后面）\n      coordinator.invalidate('mutating');\n      return ticket;\n    },",
         "    beginAdd() {\n      const ticket = coordinator.beginOperation('add');\n      return ticket;\n    },"),
    ], "T3E4-B1"),

    ("M6", "业务票据按数字编号匹配（而非对象身份）", [
        (COORD,
         "      const record = records.get(ticket);\n      // 伪造 / 复制 / 跨实例：私有记录里没有这张票据，一律没有话语权\n      if (record === undefined) return SKIP('unknown-ticket');",
         "      const byId = [...active].find((candidate) => candidate.id === ticket.id);\n      const record = byId === undefined ? undefined : records.get(byId);\n      if (record === undefined) return SKIP('unknown-ticket');"),
    ], "T3E4-I2"),

    ("M7", "正式出口不复核实时归属", [
        (MACHINE,
         "      const drift = evidenceDrift(registered.ownership, now);",
         "      const drift = null as VerifiedUnknownReason | null;"),
    ], "T3E4-F5"),

    ("M8", "结算失败时保留旧注册证据（纵深防御）", [
        (MACHINE,
         "    registered = next.kind === 'verified' ? {",
         "    if (next.kind === 'verified') registered = {"),
        (MACHINE,
         "      ownership: copyOwnership(now),\n    } : null;",
         "      ownership: copyOwnership(now),\n    };"),
    ], "T3E4-A3"),

    ("M9", "没有证据也判 trusted", [
        (RUNTIME,
         "  if (!verified || verified.workspaceKey !== input.workspaceKey) {",
         "  if (!verified) {\n    return { kind: 'trusted', ids: new Set(input.projects.map((project) => project.projectId)) };\n  }\n  if (verified.workspaceKey !== input.workspaceKey) {"),
    ], "T3E4-F2"),

    ("M10", "旧快照可覆盖当前证据（删掉票据归属判定）", [
        (MACHINE,
         "    if (currentTicket !== ticket) return { status: 'ignored', why: 'stale-ticket' };\n",
         ""),
    ], "T3E4-G2"),

    ("M11", "恢复连接模式严格相等（原缺陷）", [
        (COORD,
         "    const wantMode = terminal?.mode ?? ticket.mode;",
         "    const wantMode = ticket.mode;"),
    ], "T3E4-H1"),

    ("M12", "恢复 resync 共用票据槽位", [
        (COORD,
         "export function createWorkspaceVerificationBridge(\n  coordinator: VerifiedProjectsCoordinator,\n): WorkspaceVerificationBridge {\n  return {",
         "export function createWorkspaceVerificationBridge(\n  coordinator: VerifiedProjectsCoordinator,\n): WorkspaceVerificationBridge {\n  let sharedResync: BusinessTicket | null = null;\n  return {"),
        (COORD,
         "    beginResync() {\n      const ticket = coordinator.beginOperation('resync');\n      coordinator.invalidate('mutating');\n      return ticket;\n    },",
         "    beginResync() {\n      sharedResync = coordinator.beginOperation('resync');\n      coordinator.invalidate('mutating');\n      return sharedResync;\n    },"),
        (COORD,
         "    afterResync(ticket, report) {\n      if (ticket === undefined) return NO_TICKET();",
         "    afterResync(_ticket, report) {\n      const ticket = sharedResync ?? undefined;\n      sharedResync = null;\n      if (ticket === undefined) return NO_TICKET();"),
    ], "T3E4-I1"),

    ("M13", "旧代次也计入当前在途集合", [
        (COORD,
         "      if (record.kind === 'switch-mode' || record.epoch === now) count += 1;",
         "      if (record.kind === 'switch-mode' || record.epoch <= now) count += 1;"),
    ], "T3E4-J9"),

    ("M14", "按启动序号拒绝最后完成的操作", [
        (COORD,
         "  let disposed = false;",
         "  let disposed = false;\n  let lastSettledId = 0;"),
        (COORD,
         "      if (!ticketCurrent(ticket, record, options?.terminal)) return SKIP('not-current');",
         "      if (ticket.id < lastSettledId) return SKIP('not-current');\n      lastSettledId = Math.max(lastSettledId, ticket.id);\n      if (!ticketCurrent(ticket, record, options?.terminal)) return SKIP('not-current');"),
    ], "T3E4-J2"),

    ("M15", "忽略并发批次里的未知结果", [
        (COORD,
         "    if (taintApplies()) return SKIP('unconverged');\n",
         ""),
    ], "T3E4-J5"),

    ("M16", "verifyNow 绕过业务在途限制", [
        (COORD,
         "    async verifyNow() {\n      return verifyIfAllowed();\n    },",
         "    async verifyNow() {\n      if (disposed) return SKIP('disposed');\n      const blocked = eligibility();\n      if (blocked !== null) return SKIP(blocked);\n      return runVerification();\n    },"),
    ], "T3E4-K7"),

    ("M17", "模式切换忽略真实加载结果", [
        (COORD,
         "        if (!load.committed || !load.loaded || load.cancelled || load.epoch === null) {",
         "        if (!load.committed) {"),
    ], "T3E4-K2"),

    ("M18", "模式终态用当前归属顶替原操作归属", [
        (COORD,
         "          terminal: { mode: 'live', epoch: load.epoch },",
         "          terminal: { mode: 'live', epoch: host.ownership().epoch },"),
    ], "T3E4-K10"),

    ("M19", "根层任意正常返回都算同步成功", [
        (ADDPROJ,
         "            facts.rootSynced = rootLandingSucceeded(outcome);",
         "            facts.rootSynced = true;\n            void outcome;"),
    ], "T3E4-L1"),

    ("M20", "移除同步失效保护（reconcile 空实现）", [
        (COORD,
         "    reconcile() {\n      // 同上：成员集合 / 摘要 / 代次 / 模式任一项真变了就当场作废，没变就保持原样\n      void coordinator.verifiedForWrite();\n    },",
         "    reconcile() {},"),
    ], "T3E4-M2"),

    ("M21", "布局排程被取消（快照/证据无关的独立通道丢失）", [
        (IDENT,
         "      if (settleWorkspaceKey(host.gate, workspaceKey) !== 'released') return 'held';\n      host.schedule();",
         "      if (settleWorkspaceKey(host.gate, workspaceKey) !== 'released') return 'held';"),
    ], "T3E4-M6"),
]


def run_tests(pattern):
    env = dict(os.environ)
    tmp = "C:/Users/Administrator/AppData/Local/Temp"
    env["TEMP"] = tmp
    env["TMPDIR"] = tmp
    env["TMP"] = tmp
    proc = subprocess.run(
        ["node", "--test", "--test-reporter=tap", "--test-name-pattern=" + pattern, SUITE],
        cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    return proc.returncode, out


def main():
    only = sys.argv[1:] or None
    rows = []
    for pid, desc, edits, pattern in PROBES:
        if only and pid not in only:
            continue
        originals = {}
        for path, _old, _new in edits:
            if path not in originals:
                with open(path, "rb") as fh:
                    originals[path] = fh.read()
        hashes_before = {p: sha(p) for p in originals}
        try:
            texts = {p: data.decode("utf-8") for p, data in originals.items()}
            for path, old, new in edits:
                count = texts[path].count(old)
                if count != 1:
                    rows.append((pid, desc, "PROBE-INVALID", f"片段出现 {count} 次"))
                    raise SystemExit(0)
                texts[path] = texts[path].replace(old, new, 1)
            for path, text in texts.items():
                with open(path, "w", encoding="utf-8", newline="") as fh:
                    fh.write(text)
            code, out = run_tests(pattern)
            not_ok = [line for line in out.splitlines() if line.startswith("not ok ")]
            if not_ok:
                verdict = "BITTEN"
                detail = not_ok[0][:140]
            else:
                verdict = "SURVIVED"
                detail = "目标用例全绿"
            rows.append((pid, desc, verdict, detail))
        finally:
            for path, data in originals.items():
                with open(path, "wb") as fh:
                    fh.write(data)
            for path, want in hashes_before.items():
                got = sha(path)
                if got != want:
                    rows.append((pid, desc, "RESTORE-FAILED", f"{path} {got} != {want}"))
    print()
    for pid, desc, verdict, detail in rows:
        print(f"{pid}\t{verdict}\t{desc}\t{detail}")


if __name__ == "__main__":
    main()
