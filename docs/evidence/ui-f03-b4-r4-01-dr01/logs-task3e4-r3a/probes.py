"""TASK-3E-4-R3A 变异探针（每个探针独立还原并按字节校验 SHA-256）。

判定：BITTEN = 目标用例真的失败；HANG = 被取消；SURVIVED = 仍通过；INVALID = 片段定位失败。
"""
import hashlib
import os
import re
import subprocess
import sys

ROOT = "D:/Workspace/projects/weavespace"
SY = "apps/shell/src/state/verified-projects-sync.ts"
PR = "apps/shell/src/state/DocumentActionsContext.tsx"
SUITE_136 = "tests/suites/136-dr01-verified-projects-wiring.test.ts"

PROBES = [
    (
        "M37",
        "取消标记失效：被 cleanup 取消的旧世代仍会启动恢复",
        [(SY, "    if (cancelled) return;\n    start();", "    start();")],
        "T3E4-T1",
    ),
    (
        "M38",
        "取消标记失效：第二次 cancel 之后仍会启动",
        [(SY, "    if (cancelled) return;\n    start();", "    start();")],
        "T3E4-T2",
    ),
    (
        "M39",
        "启动安排同步执行（给 StrictMode 第一次模拟挂载制造竞争）",
        [
            (SY, "  queueMicrotask(() => {", "  (() => {"),
            (SY, "  });\n  return () => {", "  })();\n  return () => {"),
        ],
        "T3E4-T3",
    ),
    (
        "M40",
        "恢复重新叠加裸 connectWorkspace 补连接",
        [
            (
                PR,
                "  }, [restorer, store, verificationBridge]);",
                "    if (!bootStarted.current) { void connectWorkspace(); }\n  }, [connectWorkspace, restorer, store, verificationBridge]);",
            ),
        ],
        "T3E4-T4",
    ),
]


def sha(path):
    with open(os.path.join(ROOT, path), "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def run(pattern):
    env = dict(os.environ)
    temp = "C:/Users/Administrator/AppData/Local/Temp"
    env["TEMP"] = temp
    env["TMPDIR"] = temp
    env["TMP"] = temp
    proc = subprocess.run(
        ["node", "--test", "--test-reporter=spec", f"--test-name-pattern={pattern}", SUITE_136],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    fail = int((re.search(r"^ℹ fail (\d+)$", out, re.M) or [0, 0])[1])
    cancelled = int((re.search(r"^ℹ cancelled (\d+)$", out, re.M) or [0, 0])[1])
    assertion = None
    for line in out.splitlines():
        if "AssertionError" in line:
            assertion = line.strip()
            break
    return proc.returncode, fail, cancelled, assertion


def main():
    wanted = set(sys.argv[1:])
    rows = []
    originals = {path: open(os.path.join(ROOT, path), "rb").read() for path in (SY, PR)}
    before = {path: hashlib.sha256(data).hexdigest() for path, data in originals.items()}
    for pid, desc, edits, pattern in PROBES:
        if wanted and pid not in wanted:
            continue
        verdict = "INVALID"
        detail = ""
        try:
            working = {path: originals[path].decode("utf-8") for path in originals}
            ok = True
            for path, old, new in edits:
                count = working[path].count(old)
                if count != 1:
                    detail = f"片段出现 {count} 次：{path}"
                    ok = False
                    break
                working[path] = working[path].replace(old, new, 1)
            if ok:
                for path, text in working.items():
                    if text != originals[path].decode("utf-8"):
                        with open(os.path.join(ROOT, path), "w", encoding="utf-8", newline="") as fh:
                            fh.write(text)
                code, fail, cancelled, assertion = run(pattern)
                if fail > 0:
                    verdict = "BITTEN"
                    detail = assertion or f"fail={fail}"
                elif cancelled > 0:
                    verdict = "HANG"
                    detail = "用例被取消，不算判别力"
                else:
                    verdict = "SURVIVED"
                    detail = "目标用例仍然通过"
        finally:
            for path, data in originals.items():
                with open(os.path.join(ROOT, path), "wb") as fh:
                    fh.write(data)
        restored = all(before[p] == sha(p) for p in originals)
        rows.append((pid, desc, verdict, detail, "OK" if restored else "SHA-MISMATCH"))
        print(f"{pid}\t{verdict}\t{detail}\trestore={'OK' if restored else 'MISMATCH'}", flush=True)

    print()
    for row in rows:
        print(f"| {row[0]} | {row[1]} | {row[2]} | {row[3]} | {row[4]} |")


if __name__ == "__main__":
    main()
