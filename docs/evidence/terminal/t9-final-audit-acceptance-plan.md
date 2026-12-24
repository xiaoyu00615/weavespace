# T9 最终独立审计与本机验收计划（FINAL）

日期：2026-12-25
分支：`wip/terminal-t9-final-audit-20261225`（从 `main` `fa132a43` 切出）
基线：`fa132a43`（`Merge branch 'wip/terminal-t8-integration-20261224' into main`）；标签 `v0.1.5-rc.1` 仍指向 `78c5d36b`（T7 收口点）
状态：**T9（FINAL）计划，尚未执行审计与修复。**

## 1. 目标

T5（03 安全/审批/所有权）、T6（04 独立终端页/xterm/生命周期/守卫/T13）、T7（05 项目绑定/设置/停用细化/外部提示）、T8（06 集成验收）已全部完成并合入 `main`。T9 是终态门禁，**不新增终端产品功能**，只做：

1. **独立证据审计**：核对 T5–T8 结果文档、固定提交、首败保留、等价修订与交叉引用一致，确认没有把未运行/失败证据写成通过。
2. **安全不变量复核**：默认关闭、DSH 关闭、manifest `activate:false`、无 `postMessage` 桥、CSP 仅 `style-src 'unsafe-inline'` 放宽、无新增权限/依赖/端点/错误码、设置仍为非授权偏好。
3. **主线 CI 审计与最小修复**：核对 `main` 上 `fa132a43` 触发的全部工作流。审计已发现 `WeaveSpace V0.1 developer launcher` 自 T7 合并后失败：`tests/dev/v01-launcher.test.mjs` 中 T6-1 终端 opt-in 启动用例需要 `apps/terminal/node_modules/vite`，但 `.github/workflows/v01-developer-launcher.yml` 只执行了根与 `apps/shell` 的 `npm ci`。本切片对该工作流做**唯一最小修复**：增加 `npm ci --prefix apps/terminal`（不改任何测试断言、超时或生产代码），随后重跑并等待新提交上 `main` 全部工作流成功。
4. **最终本地回归**：在固定提交上重跑终端静态/扫描、真实 Chrome E2E/预览/故障矩阵关键项、165 生命周期、全量 P0、typecheck/构建/架构/启动器，并归档。
5. **最终文档与用户本机验收**：新增 `t9-final-audit-acceptance.md`（审计结论、主线 CI 表、残余风险、用户本机验收步骤）；T9 的自动化审计 PASS 不替代用户亲自点击原生审批对话框与真实本机使用验收。

## 2. 只读审计事实（先记录，后验证）

- `main` 在 `fa132a43` 上最近一次 `WeaveSpace V0.1 developer launcher`（run #207，run id `51620634821`）在步骤 `Real launcher contracts` 失败（2026-12-24T16:04:04Z→16:04:08Z）；此前在 `04ffbe13`（T5 前）成功，`78c5d36b`（T7 合并）与 `fa132a43`（T8 合并）均失败。
- 本机用 `apps/terminal/node_modules` 临时改名模拟 CI 安装组合运行 `node --test tests/dev/v01-config.test.mjs tests/dev/v01-launcher.test.mjs`：退出码 1，`T6-1 opt-in terminal dev server starts with exact headers and stops cleanly` 失败信息为 `'install terminal dependencies first'`；恢复依赖后该套件 9/9 通过。根因明确为工作流缺少终端依赖安装，而非测试/产品逻辑回归。
- 2026-12-24T16:02Z（`fa132a43`）触发 8 个工作流；当时可读状态：`MR3 startup race`、`DOC-TOOLS focused contracts`、`REL-FINAL-03A security RED`、`DOC-TOOLS native editor` 已 success，`V0.1 developer launcher` failure，其余 3 个（`REL-01 updater contracts`、`V0.1 AI provider settings`、`V01 AI Chat Release R1`）仍在运行；本地 GitHub API 匿名额度用尽后无法继续读取，需在修复提交推送后以新 SHA 的完整运行结果为准，不提前宣称其余工作流通过。

## 3. 冻结决策

- **唯一生产/工作流改动**：`.github/workflows/v01-developer-launcher.yml` 的 `Install locked dependencies` 步骤追加 `npm ci --prefix apps/terminal`（并保持退出码检查）；不改其它工作流、不改 `terminal-04-ui.yml` 既有步骤。
- **新增静态审计测试**：`tests/spikes/terminal/ui/t9-final-audit-static.test.mjs`，只读检查证据文件存在与关键结论、默认关闭/DSH/安全扫描不变、developer-launcher 工作流已安装终端依赖。不依赖网络/git，不在测试中写文件。
- **不重写历史结论**：T5–T8 结果文档只读；仅新增 T9 文档与证据，必要时修正自身文档引用。
- **不新增/升级依赖、不改版本号、不打新 tag、不发布、不移动 `v0.1.5-rc.1`**；DSH 关闭；终端默认关闭。
- **本机人工验收**由用户执行：提供精确启动命令、检查清单与记录方式；未获用户实际回执前不写“人工验收通过”。

## 4. 执行步骤

1. 本计划提交到 `wip/terminal-t9-final-audit-20261225`。
2. 编写 `t9-final-audit-static.test.mjs` 并在修复前运行红测（预期 `developer-launcher` 工作流缺终端依赖一项失败，其余审计项通过），原始 TAP 保存到 `docs/evidence/terminal/t9-final-audit-acceptance-verification/first-run-static.tap`。
3. 最小修复 `.github/workflows/v01-developer-launcher.yml`，重跑静态审计测试至全绿。
4. 固定提交并推送分支/合入 `main` 前：在固定提交上重跑关键本地门禁（T9 静态、T8 静态+扫描、终端纯回归、165 生命周期、真实 Chrome E2E/预览/故障矩阵、P0、架构/启动器/dev-ai、typecheck/构建、`git diff --check`），保存证据。
5. 写 `t9-final-audit-acceptance.md`（审计结论、T5–T8 证据索引、缺陷与首败、验证结果、用户本机验收清单、残余风险）。
6. 将 T9 文档、审计测试、工作流修复提交推送到 `main`（按用户指示合入）；等待并记录新 `main` SHA 上全部工作流结果；若仍有失败则保留首败并继续最小修复，不冒充通过。
7. 给出用户本机验收命令（如 `npm run dev -- --terminal`，从仓库根执行并打开 Shell 地址）与步骤；等待用户在本机完成原生审批、真实 PowerShell 5.1/CMD、中文输入、复制/调整大小、设置持久化、停用守卫、外部提示与 DSH 关闭确认。

## 5. 测试矩阵

| 项目 | 命令/文件 | 预期 |
| --- | --- | --- |
| T9 审计静态测试 | `node --experimental-strip-types --test tests/spikes/terminal/ui/t9-final-audit-static.test.mjs` | 修复前红 1 项；修复后全绿 |
| T8 静态 + T6-5 扫描 | `t8-integration-static.test.mjs`、`t6-5-log-storage-scan.test.mjs` | 10/10 |
| 终端纯/静态回归 | `tests/spikes/terminal/**/*.test.mjs` + `tests/suites/156-ui-f04-02-bottom-panel.test.ts` | 仅允许既有本机 Node 版本断言失败（CI 用 22.23.5） |
| 真实 Chrome | T8 真实 Shell E2E、构建预览 + T6-1/T6-3/T6-4/T6-5/T7-1/T7-2/T7-3/T7-4 | 全部通过 |
| 真实进程矩阵 | `t8-terminal-fault-matrix.test.mjs`、`terminal-host-extension-process.test.mjs`、`t7-05-terminal-external-conflict.test.mjs`（分开独立调用） | 7/7、2/2、1/1 |
| 165 Shell 生命周期 | `tools/browser/run-ui-f06-03a-lifecycle.ps1`（干净提交） | exit 0、16/16 |
| 全量 P0 | `npm run test:p0`（长路径 TEMP/TMP/TMPDIR） | 3561 = 3558/0/2/1 |
| 架构/启动器/dev-ai/包检查 | `11-architecture.test.ts`、`test:dev-launcher`、`test:dev-ai`、`check:package` | 全通过 |
| 类型/构建 | 三处 typecheck、`build:shell`、`build:terminal`、原生启动器构建、`git diff --check` | 全部 exit 0 |
| 主线 CI | 新 `main` SHA 上全部 GitHub 工作流 | 全部 success（含 `V0.1 developer launcher`） |

## 6. 非目标与边界

- 不新增任何终端功能、端点、错误码、设置字段、依赖或权限，不拦截终端命令、不自动同步草稿/回收文件。
- 不将真实原生 Windows 审批对话框自动化冒称为人工验证；自动化使用受信注入审批端口，人工对话框由用户本机验收。
- 不改版本号、不打新 tag、不发布、不更新 preview/stable；DSH 保持关闭；终端生产默认关闭。
- 不改写 T5–T8 历史结论；如需订正只在 T9 文档中注明并保留原始证据。

## 7. 退出条件

- T9 静态审计测试全绿，首败与修复证据保留；
- 固定提交上本地回归全部通过（仅允许已记录的既有本机 Node 版本差异）；
- `V0.1 developer launcher` 最小修复已推送到 `main` 且新 `main` SHA 上全部工作流确认 success（或如实保留剩余失败并继续修复）；
- `t9-final-audit-acceptance.md` 完成，包含 T5–T8 证据索引、CI 表、残余风险与用户本机验收清单；
- 用户按清单完成本机验收后，T9 才可标记最终验收 PASS；此前结论为“自动化最终审计 PASS，用户本机人工验收待确认”。
