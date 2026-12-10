# TASK-3E-INT-01 · 门禁日志清单

`*.log` 被仓库 `.gitignore:27` 全局忽略，因此**完整日志保留在开发机**的下列绝对路径中，
清单记录每个文件的字节数与 SHA-256 以便复核；唯一失败（p0-run2）的完整 TAP 块另行
保存为可提交的 `p0-run2-failure-excerpt.txt`。

## 环境

| 项 | 值 |
|---|---|
| 工作目录 | `D:/Workspace/projects/weavespace` |
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-int-01-hf1-integration` |
| 父提交 | `14f5c7b4bd82365132fb33206363e84665add932` |
| Node | `v22.22.2` |
| npm | `10.9.7` |
| 测试环境变量 | `TEMP=TMPDIR=TMP=C:/Users/Administrator/AppData/Local/Temp`（三条独立赋值） |
| 日志目录 | `docs/evidence/ui-f03-b4-r4-01-dr01/logs-int01/`（绝对：`D:/Workspace/projects/weavespace/docs/evidence/ui-f03-b4-r4-01-dr01/logs-int01/`） |

## 命令与结果

所有命令均以 `> <日志文件> 2>&1` 捕获**完整 stdout + stderr**，并另行记录退出码。

| 命令 | 日志 | 退出码 | tests | pass | fail | skip | todo | runId/suites |
|---|---|---|---|---|---|---|---|---|
| `node --test tests/suites/29-…` | `suite-29.log` | 0 | 8 | 8 | 0 | 0 | 0 | — |
| `node --test tests/suites/132-…` | `suite-132.log` | 0 | 23 | 23 | 0 | 0 | 0 | — |
| `node --test tests/suites/133-…` | `suite-133.log` | 0 | 10 | 10 | 0 | 0 | 0 | — |
| `node --test tests/suites/134-…` | `suite-134.log` | 0 | 39 | 39 | 0 | 0 | 0 | — |
| `node --test tests/suites/135-…` | `suite-135.log` | 0 | 83 | 83 | 0 | 0 | 0 | — |
| `npm run test:p0`（第 1 次） | `p0-run1.log` | 0 | 2308 | 2305 | 0 | 2 | 1 | 16708 / 136 |
| `npm run test:p0`（第 2 次） | `p0-run2.log` | **1** | 2308 | 2304 | **1** | 2 | 1 | 19616 / 136 |
| `npm run test:p0`（第 3 次） | `p0-run3.log` | 0 | 2308 | 2305 | 0 | 2 | 1 | 23204 / 136 |
| `npm run test:p0`（第 4 次，最终字节） | `p0-run4.log` | 0 | 2308 | 2305 | 0 | 2 | 1 | 20116 / 136 |
| `npm run test:p0`（第 5 次，最终字节） | `p0-run5.log` | 0 | 2308 | 2305 | 0 | 2 | 1 | 3748 / 136 |
| `npm run test:p0`（第 6 次，最终字节） | `p0-run6.log` | 0 | 2308 | 2305 | 0 | 2 | 1 | 11360 / 136 |
| `npm run typecheck` | `typecheck.log` | 0 | — | — | — | — | — | — |
| `npm run typecheck:apps` | `typecheck-apps.log` | 0 | — | — | — | — | — | — |
| `npm run build:shell` | `build-shell.log` | 0 | — | — | — | — | — | — |
| `git diff --check` | `diff-check.log` | 0 | — | — | — | — | — | — |

说明：

- 第 1–3 次 p0 跑在 Suite 134 的**类型收窄补丁之前**（`npm run typecheck` 当时报 6 条
  `TS2339`，测试集合与最终版本完全相同：2308 项）。第 4–6 次跑在**最终提交字节**上。
- 第 2 次 p0 的 `fail 1` 是 `tests/suites/89-…:330` 的既有用例，与本轮 diff 零交集，
  完整 TAP 块见 `p0-run2-failure-excerpt.txt`，分析见集成报告 §9。

## 日志文件校验

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `build-shell.log` | 881 | `f88430326a116b81d4f2cbd7590946de8e292a9896321ea918b89038cb122e86` |
| `diff-check.log` | 7 | `19eaf43821a7660ec323a87c8457bf74823beb296c39f5e01aa8a683aa50f061` |
| `p0-run1.log` | 521224 | `9fa6f59766d6c11912253c4829c3f1397cbe74523a9259dc5bb55ed54c073c2d` |
| `p0-run2.log` | 521868 | `392c46014bbbeef5a8b28822cb8d339e767025d35aa6116b1a84fe35fc65d01e` |
| `p0-run3.log` | 521201 | `cf8a1e9f6f31a9c7769c0841440b54284b1491452d2a669ed3a71c698556743f` |
| `p0-run4.log` | 521207 | `7d1428fab44b248b234cfdc1f1462b2b56decd39c1db7ed1bb5126d340cb6d8c` |
| `p0-run5.log` | 521192 | `e219e057f62fbe023e3e14d6026c634f9a81742860bccf635c798cbb84d7e3be` |
| `p0-run6.log` | 521203 | `611f205229c963110ea2b3df0c1c0e407712be7285556517b2f64bd72674dd98` |
| `suite-29.log` | 1808 | `ea038e327e54b042d120763b9f62ef0fa28334280ddf7bf7b8a5c39ef28f6d1e` |
| `suite-132.log` | 5226 | `b17aa872f96915ac299d85d4eda1abbd9441650fd87378f523c6e275061e2109` |
| `suite-133.log` | 2602 | `22bbf44d91188bc86e0160e22eef01ea87b9f41aa9f31a0e441d14a68e27f1a0` |
| `suite-134.log` | 9291 | `5ad7722a92cf97145a42796f5acbbb227fb7b859feb567b9dd60d9ef48adb797` |
| `suite-135.log` | 18558 | `20e0f502420fc69d56e93df30a52af1f178acdb52de933735366610433ff0803` |
| `typecheck.log` | 64 | `94bbf866af6375c1648e964111b0b8e83da113f8b9057908f2f8a5c5de38b532` |
| `typecheck-apps.log` | 257 | `b9fc2b904ba38c74f9804cdb8d74efe4897a133a7dd97e60d955f409c897b940` |
