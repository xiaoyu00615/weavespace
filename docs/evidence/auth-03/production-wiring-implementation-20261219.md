# AUTH-03 生产接线实现（2026-12-19）

基线：分支 `wip/auth-03-production-wiring-20261219`（从 `7f4f0e78` 起，`main` 仍为 `22b35a9f`）。
本文件记录按用户确认的四条决策落地的最小接线实现、验证结果与仍未完成的验收项。

## 1. 已落地的决策

1. **只在 development 受管 Store 开放写入**：release、legacy、未标记 Store 与不带开关的启动全部保持原只读行为。
2. **原生确认窗显示项目显示名 + 真实本机根路径**：只经 stdin base64 传入可信 PowerShell 弹窗（`TopMost`、`ShowInTaskbar`），浏览器/日志/证据不含路径、rootToken 或收据。
3. **显式开关默认关闭**：Host 新增 `--project-authorization`，仅 `dev:ai` / `dev:ai:host` 接受（`npm run dev:ai -- --project-authorization`）；不加时行为不变。
4. **撤销窗口语义**：撤销审批期间由共享准入临时阻断新请求（`tryBlockProject`）；已有在途请求不被中断，撤销在审批前直接返回 `busy`；拒绝/超时/断开释放临时阻断。

## 2. 实现清单

| 文件 | 职责 |
|---|---|
| `apps/server/src/store/store-kind.ts` | 只读校验 `.weavespace-store-kind.json`（`version:1, kind:'development'`）；`validateApprovalMode` 复用同一判断 |
| `apps/server/src/server.ts` | `managedStore.enableOwnedReadAuthority` 内部选项目：锁前与取得 `workspace.lock` 后各校验一次 development 标记；仅通过时把 `store.readWithOwnedStore` 作为 `ownedStoreRead` 交给扩展工厂 |
| `apps/server/src/startup-args.ts` | 解析 `--project-authorization`：仅托管模式允许、重复拒绝、未给 `--workspace-store` 报模式冲突 |
| `apps/server/src/main.ts` | 把开关与 `enableOwnedReadAuthority` 传给 Host；非 development Store 打印禁用原因（只读继续） |
| `apps/server/src/ai-startup.ts` | 仅在“开关 + Host 交来 `ownedStoreRead`”同时成立时调用 `composeProjectAuthorization`；收据不可读时设置 `projectAuthorityUnavailable` 并传空项目集 |
| `apps/server/src/ai-project-authorization-wiring.ts`（新） | 工厂内组合 `createOwnedAiBootstrapPersistence`、`createAiProjectAdmission`、`createAiProjectAuthorizationEdit`、原生确认窗与串行 `withCommit`；`snapshot()` 每次持锁重读收据 revision；`eligible` 实时来自 Runtime |
| `apps/server/src/ai-project-authorization-approval.ts`（新） | 固定 PowerShell 确认脚本（标题 `WeaveSpace - AI 项目授权`、按钮 `拒绝` / `确认此操作`、默认焦点在拒绝）；文本只经 stdin，控制/双向字符转义；复用 `runProviderApproval`（60s 超时、AbortSignal、`windowsHide:false`） |
| `apps/server/src/ai-project-admission.ts` | 新增 `grantRoot`（描述既有授权）与 `tryBlockProject`（窄且可释放的撤销窗口阻断；有活动请求/预约时拒绝）；`projectIds()` 在阻断期间隐藏该项目 |
| `apps/server/src/ai-project-authorization-edit.ts` | `blockProject` 端口：撤销在原生审批前申请阻断，拿不到即返回 `busy`；`finally` 释放 |
| `apps/server/src/ai-project-authorization-manage.ts`（新） | 纯投影生成管理行：`state/canGrant/canRevoke`；含不再位于工作区但仍有历史授权的可撤销行；无路径/令牌/收据 |
| `apps/server/src/ai-host-extension.ts` | 新增 `project-authorization-manage`（管理读，501/503 降级）与 `project-authorization-edit`（严格 `parseAiProjectGrantEdit`，outcome→HTTP：200/409/400/403/503）；`projectState` 在 `projectAuthorityUnavailable` 时返回 `unavailable` |
| `packages/contracts/ai-project-authorization.ts` | 新增 `AiProjectGrantManage`、`parseAiProjectGrantManage`、`parseAiProjectGrantOutcome`、`aiProjectGrantOutcomeHttpStatus` 及两个 action 常量 |
| `packages/contracts/ai-client.ts`、`apps/shell/src/client/ai-client.ts` | 新增可选 `projectAuthorizationManage` / `projectAuthorizationEdit`；编辑超时 130s；只返回 outcome 文本，不保存本地授权状态 |
| `plugins/ai-chat/panels/project-authorization-settings.tsx`（含 `client.tsx`、CSS） | 可用时显示“允许 AI 访问/撤销授权”按钮、等待确认、结果提示与失败重试并刷新；不可用时退回原只读列表；仍不显示任何路径或令牌 |
| `tools/dev/v01-config.mjs`、`tools/dev/v01-launcher.mjs` | `dev:ai` / `dev:ai:host` 接受布尔开关 `--project-authorization` 并传给 Host；打印启用说明 |

## 3. 自动化证据

命令均在本机 Windows 11 x64、Node v22.23.5、`TEMP`/`TMPDIR`/`TMP` 三条独立赋值下执行。

- 聚焦套件（`262` 新 6 例 + `25` + `261` + `188` + `auth-03-composition` + `auth-03-project-authorization-edit`）：**43/43 通过，0 失败**。
- 生产接线验收（`tests/acceptance/auth-03-production-wiring.test.mjs`，经套件 `263` 纳入 `test:p0`）：**9/9 通过**，覆盖：
  - W01 / W01B / W01C：无开关、release 标记、未标记 Store 均保持只读（manage/edit 501，收据不变，旧读取仍可用）；
  - W02：管理读来自锁内收据（revision 64hex，A 已授权可撤销、B 未授权可授予）；
  - W03：非法/过期/未变化/不合资格/被拒绝均不写收据，且不弹窗；
  - W04：批准 grant 与 revoke 写入收据、立即影响 `list`/`projects`/只读视图，重启 Host 后状态保持；确认窗收到真实根路径与项目名；
  - W05：有在途请求时撤销返回 409 `busy` 且不弹窗；审批挂起期间同项目新请求 403、其它项目 200、`projects` 不含该项目；批准后撤销生效；
  - W06：收据结果不确定 → 503 `unknown`、该项目被限制、`canRevoke=false`、不重试且不再次弹窗；
  - W07：收据缺失 → 管理读 501、编辑 501、AI 项目全部拒绝、只读状态显示 `unavailable`；
  - 启动参数与开发启动器开关用例见套件 `39`（R1-08）与 `tests/dev/v01-config.test.mjs`。
- 全量门禁 `npm run test:p0`：`tests 3552, pass 3549, fail 0, skipped 2, todo 1`（退出码 0）。
- `npm run typecheck`、`npm run typecheck:apps`、`npm run build:shell`、`git diff --check`：全部通过。
- 原生确认脚本用 Windows PowerShell 5.1.26100.10248 `Parser::ParseInput` 解析：**0 错误**（运行时经 `-EncodedCommand` UTF-16LE 传递，不受文件编码影响）。

### 变异探针（证明测试判别力）

| 探针 | 变异 | 结果 |
|---|---|---|
| A2 | `server.ts` 同时去掉锁前与锁后的 development 标记检查 | 验收 W01B、W01C 失败（7 pass / 2 fail），其余仍过 |
| B | `ai-project-authorization-edit.ts` 关闭 `blockProject` 调用 | 验收 W05 失败（8 pass / 1 fail） |
| C | `ai-startup.ts` 不再设置 `projectAuthorityUnavailable` | 验收 W07 失败（8 pass / 1 fail） |

（A 仅去掉锁前检查时两处检查仍拦下，故按 A2 说明双重检查的纵深防御。）

## 4. 尚未完成（下一步验收）

- **A4 收口**：接线后的真实 Windows 沙盒人工复核——在启用 `--project-authorization` 的 development Store 上亲手确认一次 grant、一次 revoke 的原生弹窗显示与“拒绝/关闭”不写行为（复用 AUTH-04B2 的沙盒流程；需重新打包生产组合验收包）。
- 真实 Chrome 浏览器中的设置页管理交互（按钮、等待确认、冲突/忙碌/未知提示、只读降级）与浏览器证据。
- 旧 CLI `ai-init`/旧授权路径组合的负对照与混用回归（现由 `test:p0` 的 AUTH-02/启动参数套件覆盖基础），待接入 A4 清单。
- 未合并到 `main`；`main` 仍为 `22b35a9f`；DSH 关闭，发布 HOLD。

## 5. 2026-12-19 更新：A4 沙盒人工复核已通过

- 在 Windows Sandbox（Windows 11 Enterprise 26100、Node 22.23.5）使用真实生产 Host（`--project-authorization`）完成人工弹窗复核：grant 项目 B、revoke 项目 A 均由操作者点击「确认此操作」并提交（HTTP 200 committed、收据与允许列表即时更新）；重新允许项目 A 被操作者点击「拒绝」（HTTP 403 denied、收据与 revision 不变）；Host 重启后状态保持。
- 同时用无头 Edge 驱动真实 Shell 设置页核对「项目授权」区：基线及重启后的按钮/状态均正确（撤销授权 / 允许 AI 访问），两张截图与原始 JSON 已归档在 `windows-sandbox-acceptance-20261219.md`、`AUTH03-sandbox-acceptance-20261219T040852Z.json`、`AUTH03-ui-baseline-20261219.png`、`AUTH03-ui-after-20261219.png`。
- 上节“尚未完成”中，A4 真实沙盒人工复核与真实 Shell 设置页按钮/状态检查已完成；仍未覆盖：真实浏览器中的 conflict/busy/unknown 提示交互、旧 CLI `ai-init` 混用负对照、合并到 `main`（保持 HOLD）。

## 6. 2026-12-19 收口更新：剩余两项检查已完成

- 旧 CLI/未授权负对照：`tests/acceptance/auth-03-production-wiring.test.mjs` 新增 W08（Host 持锁时旧 bootstrap CLI 写入被拒、Host 关闭后互读、旧 CLI 显式重写被下次 Host 识别）与 W09（缺 token / 错误 origin / 旧只读路由非空 body 拒绝，只读字段最小化，未授权项目仍被拒绝）；套件 263 现 11/11。
- 真实浏览器 UI：`tests/browser/auth-03-project-authorization.test.mjs` + `tools/browser/auth-03-managed-host.mjs` 在真实 Shell + 真实服务端组合上验证等待态、全部 8 种结果提示、真实 UI 授权/撤销、只读降级与无路径/令牌泄漏；证据见 `browser-verify-20261219/`。
- 总报告与门禁结果见 `closure-20261219.md`。仍待批准合入 `main`；发布 HOLD、DSH 关闭。
