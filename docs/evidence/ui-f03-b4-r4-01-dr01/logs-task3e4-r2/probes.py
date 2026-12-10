"""TASK-3E-4-R2 变异探针驱动（每个探针独立还原并按字节校验 SHA-256）。

用法：python probes3e4r2.py [M22 M23 ...]
不传参数时跑全部。
"""
import hashlib
import io
import os
import re
import subprocess
import sys

ROOT = "D:/Workspace/projects/weavespace"
VP = "apps/shell/src/state/verified-projects.ts"
CO = "apps/shell/src/state/verified-projects-coordinator.ts"
SY = "apps/shell/src/state/verified-projects-sync.ts"
IS = "apps/shell/src/state/workspace-identity-sync.ts"

SUITE_136 = "tests/suites/136-dr01-verified-projects-wiring.test.ts"
SUITE_137 = "tests/suites/137-dr01-sync-ownership.test.ts"

# (id, 说明, [(文件, 原文, 变异后)], 目标用例名, 目标套件)
PROBES = [
    (
        "M8",
        "结算未成功时保留旧注册证据（纵深防御复核）",
        [(VP, "    } : null;\n    state = next;", "    } : registered;\n    state = next;")],
        "T3E4-M6",
        SUITE_136,
    ),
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
        "M21",
        "移除 keyApplier 的布局排程（复核是否触达连接排程）",
        [(IS, "      host.schedule();\n      if (wasPending)", "      if (wasPending)")],
        "T3E4-M6",
        SUITE_136,
    ),
    (
        "M22",
        "删除权威同步订阅接线，退回 React effect",
        [(
            SY,
            "  return subscribe((previous, current) => {\n    bridge.reconcileCommit(ownershipSignatureOf(previous), ownershipSignatureOf(current));\n  });",
            "  void subscribe;\n  void bridge;\n  return () => {};",
        )],
        "DR137-T1",
        SUITE_137,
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
            "    if (record.kind === 'switch-mode') return now === record.epoch || now === record.epoch + 1;",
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
        "部分 resync 成功即可清除污染",
        [(
            CO,
            "        rebuild: complete,",
            "        rebuild: report.projectsSynced,",
        )],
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
        "重命名只检查 APPLIED（不看真实请求与归属）",
        [(
            SY,
            "  if (input.outcome.status !== 'APPLIED') return false;\n  if (input.origin === null) return false;\n  const { origin, current } = input;\n  return (\n    origin.mode === current.mode &&\n    origin.workspaceKey === current.workspaceKey &&\n    origin.epoch === current.epoch\n  );",
            "  return input.outcome.status === 'APPLIED';",
        )],
        "T3E4-Q1",
        SUITE_136,
    ),
    (
        "M28b",
        "同时拆掉污染保护的两道闸（verify 早退 + 完整重读）——保护链验证",
        [
            (CO, "        rebuild: complete,", "        rebuild: report.projectsSynced,"),
            (CO, "      if (options?.verify === false) {", "      if (options?.verify === false && options?.rebuild !== true) {"),
        ],
        "T3E4-P2",
        SUITE_136,
    ),
    (
        "M31",
        "移除真实连接的独立布局排程",
        [(SY, "  input.releaseIdentity();\n  input.schedule();", "  input.releaseIdentity();")],
        "T3E4-R1",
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
    names = []
    for line in output.splitlines():
        if line.startswith("✖ ") and ":" not in line[:2]:
            names.append(line[2:].strip())
    assertion = None
    for line in output.splitlines():
        if "AssertionError" in line:
            assertion = line.strip()
            break
    return fail, cancelled, names, assertion


def main():
    wanted = set(sys.argv[1:])
    rows = []
    originals = {}
    for path in {VP, CO, SY, IS}:
        with open(os.path.join(ROOT, path), "rb") as fh:
            originals[path] = fh.read()
    before = {path: hashlib.sha256(data).hexdigest() for path, data in originals.items()}

    for pid, desc, edits, pattern, suite in PROBES:
        if wanted and pid not in wanted:
            continue
        verdict = "INVALID"
        detail = ""
        names = []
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
            else:
                pass
            if ok:
                code, output = run(pattern, suite)
                fail, cancelled, names, assertion = parse(output)
                if fail > 0:
                    verdict = "BITTEN"
                    detail = assertion or (names[0] if names else f"exit={code}")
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
