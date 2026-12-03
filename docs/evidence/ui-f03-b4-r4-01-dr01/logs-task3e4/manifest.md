# TASK-3E-4 · 门禁日志清单

`.gitignore:27` 全局忽略 `*.log`，因此**完整 stdout/stderr 保留在开发机**（路径见下），
本清单记录每份日志的字节数与 SHA-256；提交进仓库的是本文件。

## 环境

| 项 | 值 |
|---|---|
| 工作目录 | `D:/Workspace/projects/weavespace` |
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-provider-wiring` |
| 父提交 | `f523a2c0eed900c9e381430d1df47eb2a1fc1aa7` |
| Node / npm | `v22.22.2` / `10.9.7` |
| 测试环境变量 | `TEMP=TMPDIR=TMP=C:/Users/Administrator/AppData/Local/Temp`（三条独立赋值） |
| 日志目录 | `docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4/` |

## 命令与结果（全部在**最终提交字节**上执行）

| 命令 | 日志 | 退出码 | tests | pass | fail | cancelled | skip | todo | runId/suites |
|---|---|---|---|---|---|---|---|---|---|
| `node --test …/136-…` | `suite-136.log` | 0 | 39 | 39 | 0 | 0 | 0 | 0 | — |
| `node --test …/132-…` | `suite-132.log` | 0 | 23 | 23 | 0 | 0 | 0 | 0 | — |
| `node --test …/133-…` | `suite-133.log` | 0 | 10 | 10 | 0 | 0 | 0 | 0 | — |
| `node --test …/134-…` | `suite-134.log` | 0 | 39 | 39 | 0 | 0 | 0 | 0 | — |
| `node --test …/135-…` | `suite-135.log` | 0 | 83 | 83 | 0 | 0 | 0 | 0 | — |
| `node --test …/54-…`（添加，HTTP 层） | `suite-54.log` | 0 | 54 | 54 | 0 | 0 | 0 | 0 | — |
| `node --test …/57-…`（移除编排） | `suite-57.log` | 0 | 16 | 16 | 0 | 0 | 0 | 0 | — |
| `node --test …/60-…`（移除单飞） | `suite-60.log` | 0 | 9 | 9 | 0 | 0 | 0 | 0 | — |
| `node --test …/61-…`（身份交错） | `suite-61.log` | 0 | 8 | 8 | 0 | 0 | 0 | 0 | — |
| `node --test …/62-…`（并发） | `suite-62.log` | 0 | 7 | 7 | 0 | 0 | 0 | 0 | — |
| `node --test …/66-…`（持久化恢复） | `suite-66.log` | 0 | 4 | 4 | 0 | 0 | 0 | 0 | — |
| `node --test …/68-…`（身份交错 E-01） | `suite-68.log` | 0 | 2 | 2 | 0 | 0 | 0 | 0 | — |
| `node --test …/32-…`（持久化契约） | `suite-32.log` | 0 | 17 | 17 | 0 | 0 | 0 | 0 | — |
| `node --test …/33-…`（恢复工作流） | `suite-33.log` | 0 | 21 | 21 | 0 | 0 | 0 | 0 | — |
| `npm run test:p0`（1） | `p0-run1.log` | 0 | 2347 | 2344 | 0 | 0 | 2 | 1 | 23340 / 137 |
| `npm run test:p0`（2） | `p0-run2.log` | 0 | 2347 | 2344 | 0 | 0 | 2 | 1 | 11960 / 137 |
| `npm run test:p0`（3） | `p0-run3.log` | 0 | 2347 | 2344 | 0 | 0 | 2 | 1 | 26272 / 137 |
| `npm run typecheck` | `typecheck.log` | 0 | — | — | — | — | — | — | — |
| `npm run typecheck:apps` | `typecheck-apps.log` | 0 | — | — | — | — | — | — | — |
| `npm run build:shell` | `build-shell.log` | 0 | — | — | — | — | — | — | — |
| `git diff --check` | `diff-check.log` | 0 | — | — | — | — | — | — | — |

`2347 = 2308（TASK-3E-INT-01 基线）+ 39（Suite 136）`；`2344 = 2305 + 39`。
既有 `skip 2 / todo 1` 未增加。三次全量运行都没有出现 Suite 89 的 `RISK-FS-IDENTITY-01`
抖动（该风险仍未定位、本轮未复现，见报告 §14.3）。

## 日志文件校验

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `p0-run1.log` | 529236 | `cbccb48b519aa84e7c64b61c0362bb3d4931d3b96ed53bfe0e0c913556547b48` |
| `p0-run2.log` | 529242 | `010695046ffc498c69c4e4085cad0def39dd07f7476198b857eca91c5aff643a` |
| `p0-run3.log` | 529279 | `8cc55ef162561f2ec18e265d1483e75466f50521b8a15d95b2113fa3719011bd` |
| `suite-136.log` | 8007 | `426622355b1de598901f6caa88bb3c2b6ac0be3c38849a578b0c83be26953532` |
| `suite-132.log` | 5225 | `7e6d86f23e3d65764fafe3d274e9a13770f2b6cc11268d8e3d2793f9b7f520e7` |
| `suite-133.log` | 2603 | `213fe0f261a0e0acbfc99a0592aa4fd6980268c910522098f6c7409ea38922f3` |
| `suite-134.log` | 9294 | `338ed14eba367f636f51d00f74a1694930952d420f18c488f1044859273d9098` |
| `suite-135.log` | 18564 | `23377634b1943f67b67b1a4a2ff42b67d15aaa77805999b2708fd0a14307299e` |
| `suite-54.log` | 12708 | `71474ebe7e70dd60cb44163ad8db41e2fb8acd4c8765bc649d072fd044b78c3f` |
| `suite-57.log` | 3894 | `ae236d5b15638615d339b2fcf4daddb60e765f652194711d19b44bdada3be9c9` |
| `suite-60.log` | 2294 | `59a46acb11af39f4f29488ba8b0cf3516823d0e935806e517e4b03f6aac7ac0d` |
| `suite-61.log` | 2084 | `45c0c6be7e8e4e18077b2d42a7eae01512024b30add537c99da35d70ec1cb1de` |
| `suite-62.log` | 1911 | `8491a32d7beb98392b9ba547e7277a7950742cdf7aa5002ff117e9762a49d0cd` |
| `suite-66.log` | 1148 | `e0e4e793c7ed005fb4c8935bf95ebb7955d3b3c3a578c40591c70b9088ed6767` |
| `suite-68.log` | 605 | `33331306b2d77e72aa38bfa1b717ef89497894a82ba52b3726d5ba6e7c9eb635` |
| `suite-32.log` | 3781 | `3010a827d9bf0625849a2e6eadde2323cfcfaafb11ac69a3c48dd32c94ce4df3` |
| `suite-33.log` | 4754 | `ff70b75e0133675366408ed5cf55adbc23907f5e44cfce66ee7a39b6ed3d789a` |
| `typecheck.log` | 64 | `94bbf866af6375c1648e964111b0b8e83da113f8b9057908f2f8a5c5de38b532` |
| `typecheck-apps.log` | 257 | `b9fc2b904ba38c74f9804cdb8d74efe4897a133a7dd97e60d955f409c897b940` |
| `build-shell.log` | 881 | `f11c0b41b3c1423aeb0e72d4de5becd86dafc71708b1fafe3d291ef730fc1792` |
| `diff-check.log` | 7 | `19eaf43821a7660ec323a87c8457bf74823beb296c39f5e01aa8a683aa50f061` |
