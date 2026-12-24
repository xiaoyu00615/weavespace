# T9 最终独立审计与本机验收结果

日期：2026-12-25
分支：`wip/terminal-t9-final-audit-20261225`（从 `main` `fa132a43` 切出）
计划：`docs/evidence/terminal/t9-final-audit-acceptance-plan.md`（`5eef9d29`）
审计与修复提交：`922d5d51`（启动器工作流修复 + T9 静态审计测试）、`b6f896b3`（T8-F05 过渡态测试修正）、`aac8ef9a`（AI provider settings 工作流修复）
最终 `main` 验证提交：`226ab575`（合并 T9 修复）；T9 分支 `wip/terminal-t9-final-audit-20261225` 已合入
状态：**自动化最终审计 PASS，`main` 上全部 8 条工作流在 `226ab575` 均 success（§8）；用户本机人工验收（§7）待用户执行确认；本文件不代表最终人工验收已通过。**

## 1. 审计范围与方法

- 只读核对 T5（03 收口）、T6（04 收口）、T7（05 收口）、T8（06 集成验收）结果文档与证据目录，确认固定提交、首败保留、等价修订与 CI 记录一致，无未验证声明。
- 复核终端安全与默认边界不变量：终端插件默认关闭（Shell 内置 `activate:false`、manifest 无激活声明）、DSH 恒为关闭、无 `postMessage` 桥、CSP 仅保留 `style-src 'self' 'unsafe-inline'` 唯一放宽、无新增权限/依赖/端点/错误码、设置文件仍为唯一允许读写的固定文件、xterm 仍锁定 `5.5.0`/`0.10.0` 且无额外 addon。
- 审计 `main` `fa132a43`（T8 合并）触发的 GitHub 全部工作流，核对 T7/T8 合并后的主线回归。
- 在干净固定提交上重跑终端本地门禁，并用新增静态审计测试固化上述约束。

## 2. 审计发现与处置

### R1（真实缺陷）主线两条启动器相关工作流在 T7/T8 合并后缺少终端依赖

- 事实：`WeaveSpace V0.1 developer launcher` 在 `04ffbe13`（T5 前）成功，在 `78c5d36b`（T7 合并）与 `fa132a43`（T8 合并）失败；`fa132a43` 运行 #207（run `51620634821`，job `159527790418`）在步骤 `Real launcher contracts` 失败（2026-12-24T16:04:04Z→16:04:08Z）。另一条 `WeaveSpace V0.1 AI provider settings` 也在 `78c5d36b`、`fa132a43` 与 `3f5da58e` 失败，失败步骤为 `Integrated developer launcher and AI bootstrap`（同一 `npm run test:dev-launcher`），在 `04ffbe13` 时为成功。
- 根因：T6-1 在 `tests/dev/v01-launcher.test.mjs` 加入终端 opt-in 启动用例，需要 `apps/terminal/node_modules/vite`；但 `.github/workflows/v01-developer-launcher.yml` 与 `.github/workflows/v01-ai-provider-settings.yml` 的 `Install locked dependencies` 只安装根与 `apps/shell` 依赖。本机将 `apps/terminal/node_modules` 临时改名模拟该安装组合，测试以 `EXIT 1` 失败并报 `T6-1 opt-in terminal dev server starts with exact headers and stops cleanly` → `'install terminal dependencies first'`；恢复后 `npm run test:dev-launcher` 9/9 通过。
- 修复：仅在这两个工作流的 `Install locked dependencies` 步骤各追加同一行（保持退出码检查）：
  ```powershell
  npm ci --prefix apps/terminal
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  ```
  未改测试、超时、生产代码或其它工作流。修复后 `npm run test:dev-launcher` 本地 9/9 通过；T9 静态审计 `T9-S03`（developer launcher）与新增 `T9-S05`（AI provider settings）先红后绿，首败分别保留在 `first-run-static.tap` 与 `first-failure-provider-workflow.tap`。
- 第一次合并 `3f5da58e` 后，`V0.1 developer launcher` 已转绿，但 `V0.1 AI provider settings` 仍失败（本文件旧版本只修了前者）；随后 `aac8ef9a` 补修第二条工作流并合入 `main` `226ab575`，全部 8 条工作流成功（§8）。首败与中间失败均保留，不冒充一次通过。

### R2（测试稳健性缺陷）T8 故障矩阵 `T8-F05` 将过渡态 `closing` 当作终态失败

- 事实：T9 固定提交复验时 `T8-F05-abrupt-shell-exit` 失败信息为 `unexpected failed session phase closing`，发生在 shell 自杀后轮询第一次看到 `phase !== 'running'` 时：清理尚未完成，会话处于合法过渡态 `closing`，测试立即断言失败。
- 修复（仅测试）：`tests/native/t8-terminal-fault-matrix.test.mjs` 的轮询条件改为等待终态 `failed`/`closed`（注释说明 `closing` 为清理过渡态），不改生产状态机、断言终态集合或超时预算。原始失败保留为 `first-failure-fault-matrix.tap`，修复后重跑 7/7（`t8-fault-matrix.tap` / `t8-fault-matrix-after-fix.tap`）。

### 观察项（测试时序抖动，未修改代码，保留证据）

- `H02-G2-O03 startup timeout...`（`terminal-guarded-owner.test.mjs`）：在全量 P0 并发运行期间一次失败于清理状态 `unconfirmed`；P0 结束后单独重跑整套终端纯测试通过，未复现。保留为 `first-failure-terminal-pure.tap`。
- T6-3 真实 Chrome `U07`：在连续运行 10 个 Chrome 测试的循环中一次出现 xterm 屏幕高度 `136`（未填满视口）；单独重跑 T6-3 通过 11/11。保留为 `first-failure-t6-3-browser-stdout.txt` / `first-failure-t6-3-summary.json`。未据此修改生产布局；CI 中 T6-3 为独立步骤。
- 两者按既有口径记录为自动化时序抖动，不宣称已修复产品缺陷，也不隐藏失败证据。

### 确认无回归的审计项

- T5–T8 证据文档、固定提交号、首败/等价修订记录与索引齐全（`T9-S01`）。
- 默认关闭/DSH/安全扫描/CSP/依赖锁定未变（`T9-S02`）；T8 终端 CI 触发与步骤未变（`T9-S04`）。
- T9 未修改任何生产代码、契约、端点、权限或依赖；仅改 2 条主线工作流的安装步骤、1 个测试断言、1 个静态审计测试与文档/证据。

## 3. 证据索引（T5–T8 审计对照）

| 阶段 | 结果文档 | 固定验证提交 | 关键证据 |
| --- | --- | --- | --- |
| T5 | `t5-03-closure-summary.md` | 历史固定 SHA（见文档） | 03 收口门禁与激活门禁说明 |
| T6 | `t6-closeout-summary.md` | 历史固定 SHA（见文档） | T6-1..T6-5 证据与 T13 |
| T7 | `t7-05-project-binding-settings.md`、`t7-1..t7-4` 各文档 | 见各文档 | T7-1/T7-2/T7-3/T7-4 证据目录 |
| T8 | `t8-integration-acceptance.md` | `cf39bda1` / `73a4b7c7` | T8 验证目录（E2E 5/5、预览 1/1、故障矩阵 7/7、165 16/16、P0 3561、CI #30 success） |
| T9 | 本文件 | `922d5d51` / `b6f896b3` | `t9-final-audit-acceptance-verification/` |

## 4. 固定提交本地复验结果（`b6f896b3`，生产代码零改动）

> 后续 `aac8ef9a` 仅追加 `v01-ai-provider-settings.yml` 的依赖安装行与对应静态审计断言，不改变生产代码、页面或上述测试逻辑；本地结果按 `b6f896b3` 原样保留。

| 项目 | 结果 | 证据文件 |
| --- | --- | --- |
| T9 静态审计 + T8 静态 + T6-5 安全扫描 | **14/14 通过**（T9 红测首跑 4 项 = 2 通过 / 2 失败，修复后全绿） | `first-run-static.tap`、`static-and-scan.tap` |
| 终端纯/静态测试 + 底部面板套件 | 358 项 = **357 通过 / 1 失败**；唯一失败为已知本机 Node `v22.23.4` 与既有断言 `v22.23.5` 差异 | `terminal-pure-regression.tap`、`first-failure-terminal-pure.tap` |
| 真实 Chrome T8 产品链路 | **5/5 通过** | `t8-real-shell-e2e-browser-summary.json`、`-stdout.txt` |
| 真实 Chrome T8 构建产物预览 | **1/1 通过** | `t8-built-preview-browser-summary.json`、`-stdout.txt` |
| 真实 Chrome T6/T7 回归 | T6-1 4/4、T6-5 5/5、T6-4 8/8、T7-1 5/5、T7-2 4/4、T7-3 6/6、T7-4 1/1；T6-3 首跑一次 U07 抖动后单独重跑 **11/11** | 各 `*-summary.json`、`*-stdout.txt`、`first-failure-t6-3-*` |
| 真实 Windows 故障/极限矩阵 | **7/7 通过**（修复 F05 轮询后） | `first-failure-fault-matrix.tap`、`t8-fault-matrix.tap` |
| 既有真实进程测试 | `T62-P01`/`T72-P01` 2/2；`T74-CONFLICT-01` 1/1（分开独立运行） | `terminal-process.tap`、`t7-05-conflict.tap` |
| 165 Shell 生命周期真实 Chrome | **exit 0，16/16 PASS**（干净固定提交） | `lifecycle-165-stdout.txt` |
| 全量 P0 | **3561 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办** | `p0-excerpts.txt` |
| 架构测试 | 6/6 | `architecture.tap` |
| 开发启动器 | 9/9 | `dev-launcher.tap` |
| `test:dev-ai` | 9/9 | `dev-ai.tap` |
| `check:package` | PASS | `gates.txt` |
| 三处 typecheck / Shell 与终端构建 / 原生启动器构建 / `git diff --check` | 全部 exit 0 | `gates.txt` |

## 5. 安全与默认边界复核结论

- 终端插件默认关闭：`plugins/terminal/manifest.json` 无激活声明、`apps/shell/src/capabilities/registry.ts` 内置注册 `activate:false`。
- DSH 保持硬关闭：`shouldActivatePlugin` 对 `weavespace.dsh-ai` 恒返回 `false`。
- 终端页安全表面未放宽：无 `postMessage` 桥、无 Web 存储、CSP 仅保留既有 `style-src 'self' 'unsafe-inline'` 放宽；终端页无 `X-Frame-Options` 且 `frame-ancestors` 限定 Shell origin；Shell 保持 `X-Frame-Options: DENY` 与精确 `frame-src`。
- 依赖保持锁定：`@xterm/xterm 5.5.0`、`@xterm/addon-fit 0.10.0`，无新增 xterm addon 或依赖；`apps/terminal/package.json` 版本仍 `0.1.5-rc.1`。
- 契约与权限未扩张：无新增端点/错误码/设置字段/权限；设置仍只写受信 `storeDir` 下 512 B 固定文件 `terminal-preferences-v1.json`；T6-5 扫描规则未放宽。

## 6. 残余风险与如实边界

- 自动化审批使用受信测试注入端口（`runConfirmation`），不点击真实 Windows 原生审批对话框；真实人工弹窗与真实本机使用由 §7 用户本机验收确认。
- 本机 Node `v22.23.4` 与 CI `22.23.5` 的既有差异导致终端纯回归 1 项版本断言失败，其余 357 项通过；CI 使用 `22.23.5`。
- 自动化时序抖动已记录（R2 与观察项）；不隐藏日志、不宣称生产缺陷已修复。
- 版本仍 `0.1.5-rc.1`；标签 `v0.1.5-rc.1` 仍指向 `78c5d36b`（不擅自移动）；未打新 tag、未发布、未更新 preview/stable；DSH 关闭；终端默认关闭。

## 7. 用户本机验收步骤（人工）

> 待 `main` 推送完成并确认新提交后，在用户自己的交互式 Windows 终端执行。以下步骤不自动执行，需用户亲自回执结果。

1. 更新并安装（保留原 Store，不执行 reset/clean）：
   ```powershell
   git fetch origin main
   git rev-parse origin/main
   git switch main
   git pull --ff-only
   npm ci --ignore-scripts
   npm ci --prefix apps/shell
   npm ci --prefix apps/terminal
   ```
2. 启动带终端的开发模式（终端默认关闭，需显式 `--terminal`）：
   ```powershell
   npm run dev -- --terminal
   ```
   等待 `DEV READY`，在浏览器打开 `http://127.0.0.1:5198/`（Host `5197`、终端页 `5196`）。
3. 插件目录 → 找到「终端」→ 手动启用；底部 Dock 出现终端面板。首次新建 CMD 与 Windows PowerShell 5.1 会话时应出现真实 Windows 原生审批对话框，分别点击允许/拒绝验证：
   - 允许后进入真实 shell，输入 `chcp 65001` 与中文命令/输出正常；
   - 拒绝或等待超时后会话不启动，且不进入运行计数。
4. 交互检查：输入中文、复制选中文本、调整窗口大小（xterm 行列跟随）、Ctrl+C 中断命令、关闭会话清理、新建多条会话并切换、折叠/展开 Dock 后会话保持。
5. 设置面板：修改默认配置、跟随当前项目、字号与光标闪烁并保存；刷新页面后保留；确认设置写在本机固定文件 `terminal-preferences-v1.json`。
6. 停用守卫：会话运行或等待审批时在插件目录停用终端应被拒绝并提示先结束全部会话；全部结束并关闭后再停用成功，重新启用回到空闲态且不自动创建会话。
7. 外部修改提示：空态与新建会话面板显示「提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。」；终端改写已打开文件后编辑器保存出现冲突提示、不静默覆盖草稿；终端创建/删除文件不出现在回收区。
8. 确认 DSH 仍关闭、终端插件默认关闭，未自动启动终端/执行命令。
9. 异常记录：保留当前 `git rev-parse HEAD`、现象、预期与脱敏错误，不上传密钥、文件正文或绝对路径。

## 8. 主线 CI 结果

### 中间提交（暴露第二处缺陷）

- `3f5da58e`（T9 主分支合并，16:19Z 起）触发 8 条工作流：7 条 success，`WeaveSpace V0.1 AI provider settings` **failure**（run `51623450668`，步骤 `Integrated developer launcher and AI bootstrap`）；此失败促使 `aac8ef9a` 补修第二条工作流。首败保留并已写入 §2 R1。

### 最终验证提交 `226ab575`（2026-12-24T16:31:00Z）

| 工作流 | Run ID | 结果 |
| --- | ---: | --- |
| WeaveSpace V0.1 developer launcher | `51625313292` | **success** |
| WeaveSpace V0.1 AI provider settings | `51625313345` | **success** |
| WeaveSpace DOC-TOOLS focused contracts | `51625313352` | **success** |
| WeaveSpace DOC-TOOLS native editor | `51625313253` | **success** |
| WeaveSpace MR3 startup race | `51625313281` | **success** |
| WeaveSpace REL-FINAL-03A security RED | `51625313339` | **success** |
| WeaveSpace REL-01 updater contracts | `51625313434` | **success** |
| WeaveSpace V01 AI Chat Release R1 | `51625313236` | **success** |

- 8/8 工作流 success，`V0.1 developer launcher` 与 `V0.1 AI provider settings` 均转绿。
- 本节更新提交仅修改 T9 文档与证据（不改变 `226ab575` 的代码/测试结论）；该文档提交在 `main` 上触发的新一轮工作流以实际运行记录为准，不在此冒充已核对。
- 终端远程 CI（`terminal-04-ui.yml`）只在 T5/T8 分支触发，`main` 不触发；其最近一次成功记录为 T8 的 #30（见 `t8-integration-acceptance.md`）。
- 未改版本号、未打新 tag、未发布；`v0.1.5-rc.1` 仍指向 `78c5d36b`；DSH 关闭；终端默认关闭。

## 9. 结论与待办

- **自动化最终审计：PASS**——证据齐全、安全/默认边界未放宽、无生产代码改动、固定提交回归通过（仅既有本机 Node 版本差异与已留证的两次时序抖动）、`main` 8/8 工作流 success。
- **用户本机人工验收：待用户执行 §7 并回执**。在用户确认前，T9 最终验收状态保持“自动化审计 PASS / 人工验收待确认”，不宣称全部最终验收完成。
