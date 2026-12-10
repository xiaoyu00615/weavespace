"""TASK-3E-5 综合保护链变异探针（每次运行后按 SHA-256 逐字节还原）。

判定：BITTEN = 目标用例失败；HANG = cancelled（不算判别力）；SURVIVED = 仍通过；INVALID = 片段定位失败。
"""
import hashlib
import os
import re
import subprocess
import sys

ROOT = "D:/Workspace/projects/weavespace"
DOC = "apps/shell/src/state/DocumentActionsContext.tsx"
VP = "apps/shell/src/state/verified-projects.ts"
CO = "apps/shell/src/state/verified-projects-coordinator.ts"
RT = "apps/shell/src/state/unsaved-mark-runtime.ts"
WP = "apps/shell/src/state/workspace-persistence.ts"
S136 = "tests/suites/136-dr01-verified-projects-wiring.test.ts"
S135 = "tests/suites/135-dr01-verified-projects.test.ts"
S138 = "tests/suites/138-dr01-cross-window-integration.test.ts"
S125 = "tests/suites/125-s11uif03b4r401g-strict-guard.test.ts"

PROBES = [
    ("M41", "连接取消缺少生命周期检查", [(DOC,
        "lifecycleCurrent: verificationBridge.ownsLifecycle(runLifecycle),",
        "lifecycleCurrent: true,")], "T3E4-U3", S136),
    ("M42", "快照失败后保留上一次 verified", [(VP,
        "        return { kind: 'unknown', reason: reasonOfError(error) };",
        "        return { kind: 'verified', workspaceKey: now.workspaceKey ?? '', ids: [], revision: now.identityRevision };")],
     "T3E4-A3", S136),
    ("M43", "mutating 快照允许建立证据", [(VP,
        "  if (snapshot.mutating !== false) return { kind: 'unknown', reason: 'mutating' };",
        "")], "T3E3-B4", S135),
    ("M44", "UNAVAILABLE 被当作已移除", [(VP,
        "    if (row.status !== 'READY' && row.status !== 'UNAVAILABLE') return null;",
        "    if (row.status !== 'READY') return null;")], "T3E3-C5", S135),
    ("M45", "历史来源 key 被当前 key 替代", [(RT,
        "    unsavedHints: () => source.hintBatches(),",
        "    unsavedHints: () => source.hintBatches().map((b) => ({ ...b, workspaceKey: currentKey() })),")],
     "D02-4", S138),
    ("M46", "有效摘要 + 空列表被登记为可信空集", [(VP,
        "  if (ids.length === 0) return { kind: 'unknown', reason: 'inconsistent-snapshot' };",
        "")], "T3E3-B3", S135),
    ("M47", "旧业务结果重新取得核验资格", [(CO,
        "    if (!record.stages.has(wantEpoch)) return false;",
        "")], "C09-5", S138),
    ("M48", "G 项严格保护被绕过", [(WP,
        "  if (!isLegacySnapshotWritable(state)) return null;",
        "")], "G-A", S125),
]


def sha(path):
    with open(os.path.join(ROOT, path), "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def run(pattern, suite):
    env = dict(os.environ)
    tmp = "C:/Users/Administrator/AppData/Local/Temp"
    env.update(TEMP=tmp, TMPDIR=tmp, TMP=tmp)
    proc = subprocess.run(
        ["node", "--test", "--test-reporter=spec", f"--test-name-pattern={pattern}", suite],
        cwd=ROOT, env=env, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=300,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    fail = int((re.search(r"^ℹ fail (\d+)$", out, re.M) or [0, 0])[1])
    cancelled = int((re.search(r"^ℹ cancelled (\d+)$", out, re.M) or [0, 0])[1])
    assertion = next((x.strip() for x in out.splitlines() if "AssertionError" in x), None)
    return proc.returncode, fail, cancelled, assertion


def main():
    wanted = set(sys.argv[1:])
    rows = []
    paths = {p for _, _, edits, _, _ in PROBES for p, _, _ in edits}
    originals = {p: open(os.path.join(ROOT, p), "rb").read() for p in paths}
    before = {p: hashlib.sha256(v).hexdigest() for p, v in originals.items()}
    for pid, desc, edits, pattern, suite in PROBES:
        if wanted and pid not in wanted:
            continue
        verdict, detail = "INVALID", ""
        try:
            working = {p: originals[p].decode("utf-8") for p in paths}
            ok = True
            for path, old, new in edits:
                count = working[path].count(old)
                if count != 1:
                    detail = f"片段出现 {count} 次：{path}"
                    ok = False
                    break
                working[path] = working[path].replace(old, new, 1)
            if ok:
                for p, text in working.items():
                    if text != originals[p].decode("utf-8"):
                        with open(os.path.join(ROOT, p), "w", encoding="utf-8", newline="") as fh:
                            fh.write(text)
                code, fail, cancelled, assertion = run(pattern, suite)
                if fail > 0:
                    verdict, detail = "BITTEN", assertion or f"fail={fail}"
                elif cancelled > 0:
                    verdict, detail = "HANG", "用例被取消，不算判别力"
                else:
                    verdict, detail = "SURVIVED", "目标用例仍然通过"
        finally:
            for p, data in originals.items():
                with open(os.path.join(ROOT, p), "wb") as fh:
                    fh.write(data)
        restored = all(before[p] == sha(p) for p in paths)
        rows.append((pid, desc, verdict, detail, restored))
        print(f"{pid}\t{verdict}\t{detail}\trestore={'OK' if restored else 'MISMATCH'}", flush=True)
    print()
    for pid, desc, verdict, detail, restored in rows:
        print(f"| {pid} | {desc} | {verdict} | {detail} | {'OK' if restored else 'MISMATCH'} |")


if __name__ == "__main__":
    main()
