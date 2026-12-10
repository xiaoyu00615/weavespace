"""TASK-3E-4-R3 变异探针驱动（每个探针独立还原并按字节校验 SHA-256）。

用法：python probes3e4r3.py [M32 M33 ...]
不传参数时跑全部（含本轮要求复跑的 M18 / M23–M31）。

判定：
- BITTEN   = 目标用例真的失败（fail > 0）；
- HANG     = 用例被取消（变异把它挂住了，不算判别力）；
- SURVIVED = 目标用例仍然通过（如实记录）；
- INVALID  = 变异片段定位失败（不算判别力）。
"""
import hashlib
import os
import re
import subprocess
import sys

ROOT = "D:/Workspace/projects/weavespace"
VP = "apps/shell/src/state/verified-projects.ts"
CO = "apps/shell/src/state/verified-projects-coordinator.ts"
SY = "apps/shell/src/state/verified-projects-sync.ts"
SS = "apps/shell/src/state/sync-store.ts"
IS = "apps/shell/src/state/workspace-identity-sync.ts"
PR = "apps/shell/src/state/DocumentActionsContext.tsx"

SUITE_136 = "tests/suites/136-dr01-verified-projects-wiring.test.ts"
SUITE_137 = "tests/suites/137-dr01-sync-ownership.test.ts"

PROBES = [
    # ---- 本轮新增（R3-01–R3-04） ----
    (
        "M32",
        "恢复 epoch+1 推断模式阶段归属",
        [(
            CO,
            "    if (record.kind === 'switch-mode') return record.stages.has(now);",
            "    if (record.kind === 'switch-mode') return now === record.epoch || now === record.epoch + 1;",
        )],
        "T3E4-N8",
        SUITE_136,
    ),
    (
        "M33",
        "代次变化即解除未知结果保护",
        [
            (CO, "  let tainted = false;", "  let tainted = false;\n  let lastTaintEpoch = -1;"),
            (CO, "  const taintApplies = (): boolean => tainted;",
                 "  const taintApplies = (): boolean => tainted && lastTaintEpoch === epochNow();"),
            (CO, "    tainted = true;\n    taintSerial += 1;",
                 "    tainted = true;\n    lastTaintEpoch = epochNow();\n    taintSerial += 1;"),
        ],
        "T3E4-P10",
        SUITE_136,
    ),
    (
        "M34",
        "重命名不检查生命周期代数",
        [(
            CO,
            "      if (origin.lifecycle !== undefined && origin.lifecycle !== lifecycle) return false;\n",
            "",
        )],
        "T3E4-Q8",
        SUITE_136,
    ),
    (
        "M35",
        "旧连接仍可放开身份门禁并排程",
        [(SY, "  if (!input.stillCurrent()) return;\n", "")],
        "T3E4-R6",
        SUITE_136,
    ),
    (
        "M36",
        "允许破坏提交顺序的同步重入",
        [(SS, "      if (notifying) throw new ReentrantDispatchError();\n", "")],
        "DR137-S5",
        SUITE_137,
    ),
    # ---- 本轮要求复跑 ----
    (
        "M18",
        "模式终态不再按本次操作归属判定（switch-mode 恒成立）",
        [(
            CO,
            "      return ticketCurrent(ticket, record, terminal);\n    },\n\n    ownsOwnership(origin) {",
            "      if (record.kind === 'switch-mode') return true;\n      return ticketCurrent(ticket, record, terminal);\n    },\n\n    ownsOwnership(origin) {",
        )],
        "T3E4-N4",
        SUITE_136,
    ),
    (
        "M23",
        "只复核已登记证据，不作废在途核验票据",
        [(
            CO,
            "        host.machine.invalidate(reason);\n        return;",
            "        void host.machine.verifiedForWrite();\n        return;",
        )],
        "DR137-T3",
        SUITE_137,
    ),
    (
        "M24",
        "模式加载 finish 时重新读取当前 epoch",
        [(
            SY,
            "    finish(loaded) {\n      return { committed: true, epoch, loaded, cancelled: cancelled() };",
            "    finish(loaded) {\n      return { committed: true, epoch: loadEpoch.current(), loaded, cancelled: cancelled() };",
        )],
        "T3E4-N1",
        SUITE_136,
    ),
    (
        "M25",
        "旧 Demo 终态无条件 invalidate（判归属之前就改状态）",
        [(
            CO,
            "      const terminal: OperationTerminal =\n        status === 'switched'",
            "      if (mode === 'demo') coordinator.invalidate('demo');\n      const terminal: OperationTerminal =\n        status === 'switched'",
        )],
        "T3E4-N5",
        SUITE_136,
    ),
    (
        "M26",
        "旧 switch-mode 票据跨代参与 pending",
        [(
            CO,
            "    if (record.kind === 'switch-mode') return record.stages.has(now);",
            "    if (record.kind === 'switch-mode') return true;",
        )],
        "T3E4-N6",
        SUITE_136,
    ),
    (
        "M27",
        "attach 后重新接受上一生命周期的票据",
        [(
            CO,
            "      if (record.dead || record.lifecycle !== lifecycle) return SKIP('disposed');",
            "      if (record.dead) return SKIP('disposed');",
        )],
        "T3E4-O1",
        SUITE_136,
    ),
    (
        "M28",
        "部分 resync 成功即可清除污染（保护链复核）",
        [(CO, "        rebuild: complete,", "        rebuild: report.projectsSynced,")],
        "T3E4-P2",
        SUITE_136,
    ),
    (
        "M29",
        "取消检查之前先解除污染",
        [(
            CO,
            "      // 最后一道外部取消判定：只有在这之后才真的发请求\n      if (options?.cancelled?.()) return SKIP('not-current');",
            "      if (options?.rebuild && tainted && record.taintAt === taintSerial) tainted = false;\n      // 最后一道外部取消判定：只有在这之后才真的发请求\n      if (options?.cancelled?.()) return SKIP('not-current');",
        )],
        "T3E4-P4",
        SUITE_136,
    ),
    (
        "M30",
        "重命名只检查 APPLIED（不看真实请求、归属与生命周期）",
        [(
            SY,
            "  if (input.outcome.status !== 'APPLIED') return false;\n  if (input.origin === null) return false;",
            "  return input.outcome.status === 'APPLIED';",
        )],
        "T3E4-Q1",
        SUITE_136,
    ),
    (
        "M31",
        "移除真实连接的独立布局排程",
        [(SY, "  input.releaseIdentity();\n  input.schedule();", "  input.releaseIdentity();")],
        "T3E4-R1",
        SUITE_136,
    ),
    (
        "M28b",
        "同时拆掉污染保护的两道闸（verify 早退 + 完整重读）——保护链验证",
        [
            (CO, "        rebuild: complete,", "        rebuild: report.projectsSynced,"),
            (CO, "      if (options?.verify === false) {",
                 "      if (options?.verify === false && options?.rebuild !== true) {"),
        ],
        "T3E4-P2",
        SUITE_136,
    ),
    (
        "M8",
        "结算未成功时保留旧注册证据（纵深防御复核）",
        [(VP, "    } : null;\n    state = next;", "    } : registered;\n    state = next;")],
        "T3E4-M6",
        SUITE_136,
    ),
]


def sha(path):
    with open(os.path.join(ROOT, path), "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def run(pattern, suite):
    env = dict(os.environ)
    temp = "C:/Users/Administrator/AppData/Local/Temp"
    env["TEMP"] = temp
    env["TMPDIR"] = temp
    env["TMP"] = temp
    proc = subprocess.run(
        ["node", "--test", "--test-reporter=spec", f"--test-name-pattern={pattern}", suite],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def parse(output):
    fail = 0
    cancelled = 0
    m = re.search(r"^ℹ fail (\d+)$", output, re.M)
    if m:
        fail = int(m.group(1))
    m = re.search(r"^ℹ cancelled (\d+)$", output, re.M)
    if m:
        cancelled = int(m.group(1))
    assertion = None
    for line in output.splitlines():
        if "AssertionError" in line:
            assertion = line.strip()
            break
    return fail, cancelled, assertion


def main():
    wanted = set(sys.argv[1:])
    rows = []
    originals = {}
    for path in {VP, CO, SY, SS, PR}:
        with open(os.path.join(ROOT, path), "rb") as fh:
            originals[path] = fh.read()
    before = {path: hashlib.sha256(data).hexdigest() for path, data in originals.items()}

    for pid, desc, edits, pattern, suite in PROBES:
        if wanted and pid not in wanted:
            continue
        verdict = "INVALID"
        detail = ""
        try:
            working = {path: originals[path].decode("utf-8") for path in originals}
            ok = True
            for path, old, new in edits:
                text = working[path]
                count = text.count(old)
                if count != 1:
                    detail = f"片段出现 {count} 次：{path}"
                    ok = False
                    break
                working[path] = text.replace(old, new, 1)
            if ok:
                for path, text in working.items():
                    if text != originals[path].decode("utf-8"):
                        with open(os.path.join(ROOT, path), "w", encoding="utf-8", newline="") as fh:
                            fh.write(text)
                code, output = run(pattern, suite)
                fail, cancelled, assertion = parse(output)
                if fail > 0:
                    verdict = "BITTEN"
                    detail = assertion or f"fail={fail}"
                elif cancelled > 0:
                    verdict = "HANG"
                    detail = "用例被取消：变异把用例挂住了，不算有效判别"
                else:
                    verdict = "SURVIVED"
                    detail = "目标用例仍然通过"
        finally:
            for path, data in originals.items():
                with open(os.path.join(ROOT, path), "wb") as fh:
                    fh.write(data)
        after = {path: sha(path) for path in originals}
        restored = all(before[p] == after[p] for p in originals)
        rows.append((pid, desc, verdict, detail, "OK" if restored else "SHA-MISMATCH"))
        print(f"{pid}\t{verdict}\t{detail}\trestore={'OK' if restored else 'MISMATCH'}", flush=True)

    print()
    for pid, desc, verdict, detail, restored in rows:
        print(f"| {pid} | {desc} | {verdict} | {detail} | {restored} |")


if __name__ == "__main__":
    main()
