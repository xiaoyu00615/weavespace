# AUTH-03 生产接线评审（2026-12-19）

基线：`wip/auth-04b2-desktop-runner` @ `9d4c4c1c`（父 `5f961d58`；`main` 仍为 `22b35a9f`，未改动）。
输入证据：AUTH-04B1 原生收据预检 PASS、AUTH-04B2 桌面批准 7/7 operator-observed（`5f961d58`，见 [AUTH-04 沙盒验收](../auth-04/desktop-acceptance-20261219.md)）。
本文件只做生产接线的审计、边界与任务冻结；**不**改生产路由、UI、Store 或发布通道。

## 1. 已有实现（可复用，不重造）

| 责任 | 现有模块 | 现状 |
|---|---|---|
| 编辑契约与解析 | `packages/contracts/ai-project-authorization.ts` | `AiProjectGrantEdit`（expectedRevision / projectId / operation）、`parseAiProjectGrantEdit` 严格形状与 revision 64 hex；已定义 `AiProjectGrantRow/View/Outcome`，尚未被生产读取 |
| 纯计划 | `apps/server/src/ai-project-authorization-plan.ts` | `planAiProjectGrant`：CAS、单项目 grant/revoke、上限 128、根身份不可自动替换、撤销不依赖根可读；无 IO/审批副作用 |
| 事务编排 | `apps/server/src/ai-project-authorization-edit.ts` | `createAiProjectAuthorizationEdit`：可用性/授权/基线→本机批准→同锁串行重读→reserve→commit→verified 后 publish；unknown 会 restrict 并拒绝重试；文件头注明“本阶段不组合进生产” |
| 运行期准入 | `apps/server/src/ai-project-admission.ts` | `createAiProjectAdmission`：roots/active/reserved/restricted、`begin`、`tryReserveProject`、`publish`、`restrict`；当前仅测试组合使用 |
| 持锁持久化 | `apps/server/src/ai-owned-bootstrap-persistence.ts`、`packages/ai/ai-bootstrap-receipt.ts` | 读回校验 + 不可变配置文件 + 原生凭据收据；`stage/publish/load`、revision=sha256(receipt raw)；`createOwnedAiBootstrapPersistence` 目前无生产调用者 |
| Store 锁读证明 | `apps/server/src/store/file-store.ts`、`store/owned-bootstrap-reader.ts` | `enableOwnedReadAuthority` 仅在显式 opt-in 且无 io 注入时生成 `readWithOwnedStore`；复核目录身份 + 锁内容/节点/创建时间 |
| 原生批准传输 | `apps/server/src/ai-provider-native-approval.ts` | `runProviderApproval(script,text,signal,maxBytes)`：`powershell.exe -EncodedCommand` + stdin base64 + 60s 超时 + AbortSignal；`windowsHide:false` 已修复可见性；返回 `true/false/'approval-timeout'/'approval-unavailable'` |
| AI 扩展路由 | `apps/server/src/ai-host-extension.ts` | 只有只读 `project-authorization-read`；`createAiHostExtension` 可接受内部 `projectAdmission`（当前仅测试传入）；会话 `allowProject` 仍基于启动 `projects` 快照 |
| 启动组合 | `apps/server/src/ai-startup.ts`、`main.ts`、`server.ts` | `readAiStartup(WS_AI_HOST_CONFIG, storeDir, enableProviderV2…)`；`server.ts` 建 FileStore 时未开启 `enableOwnedReadAuthority`；`LocalHostExtensionDeps` 不含 Store 读证明 |
| 设置页 UI | `plugins/ai-chat/panels/project-authorization-settings.tsx`、`apps/shell/src/client/ai-client.ts` | 只读列表 + 刷新；无编辑按钮、无 revision/能力字段 |

## 2. 缺口（必须逐项接线）

1. **开发门禁**：没有任何生产路径判定“当前 Host 是 development Store 且持有其锁”。`validateApprovalMode` 只校验 `.weavespace-store-kind.json` 供 AI 批准模式使用，不能直接当授权写开关。
2. **Store 能力未交给扩展**：`server.ts` 的托管 Store 未启用 `enableOwnedReadAuthority`，`LocalHostExtensionDeps` 也没有 `readWithOwnedStore`；`ai-startup.ts` 需要拿它构造 `createOwnedAiBootstrapPersistence`。
3. **权威配置来源**：`WS_AI_HOST_CONFIG` 是启动快照；AUTH-03 要求受管 development Host 持锁后从绑定该 Store 的收据读取权威配置，不能把启动快照当运行期写入基线；无法证明时必须只读。
4. **扩展路由缺失**：没有可写视图（revision + 行能力）和编辑动作路由；没有把 `createAiProjectAuthorizationEdit` 的 outcome 映射为 HTTP 状态与 body 的契约。
5. **运行期准入未切换**：`createAiHostExtension` 仍以 `roots` 快照判定所有普通 AI 操作；需要由共享 `createAiProjectAdmission` 承担 `rootFor`、`projectIds`、`begin/tryReserveProject`，让 grant/revoke/restrict 对会话与普通 AI 请求立即生效。
6. **项目授权原生批准窗缺失**：现有 Provider/Catalog 批准脚本语义不同（目录/密钥）；需要独立的项目授权确认窗，展示真实项目显示名、真实本机根路径、grant/revoke 与后果说明，输入只经 stdin 传入（不拼进脚本），拒绝/关闭/取消/超时/断连不写；复用 `runProviderApproval` 传输。
7. **设置页不可写**：需要可编辑状态、行内按钮、提交中/冲突/忙/未知/不可用反馈与刷新，且不显示绝对路径、rootToken、收据。
8. **撤销窗口语义**：AUTH-01 要求“撤销窗口先阻止新 AI 请求；已有在途请求不被强制终止，返回忙并提示结束后重试”。现有 `admission` 只有终态 `restrict`（不可恢复），`edit` 在审批前不改变准入；需要明确：审批期间是否临时拒绝同项目新请求，以及拒绝/失败后如何恢复——不能引入第二套状态机或长期锁。
9. **验收缺口**：旧 CLI/原权限负对照、真实 Chrome UI、重启恢复、Host 关闭/锁失效/根替换、过期 revision、未授权调用、收据异常等尚未在接线后的生产路径复验。

## 3. 建议的最小接线方案（待批准后实施）

- **门禁（REUSE）**：在受信启动链（`dev:ai` 生成的 development Store，启动时由 Host 在取得 `workspace.lock` 后复核 `.weavespace-store-kind.json` 为 `kind=development`）才组合写服务；release/legacy 保持只读与现有行为。`enableOwnedReadAuthority` 仅在该门禁通过时启用；`server.ts` 将 `readWithOwnedStore` 作为内部依赖传给扩展工厂（不作为 HTTP/CLI 能力）。
- **持久化与权威状态（REUSE/EXTEND）**：`ai-startup.ts` 在同一扩展工厂内用 `createOwnedAiBootstrapPersistence(readWithOwnedStore, nativeVault)` 读取权威配置（替换/校验启动快照）；首次基线、revision、grants 全部来自持锁读，读失败则只读或不可用，不写入。
- **契约（EXTEND）**：新增管理读/编辑契约（严格 exact 字段、无路径/rootToken/批准证据），管理读返回 `{revision, projects:[{projectId,name,state,canGrant,canRevoke}]}`；编辑请求复用 `AiProjectGrantEdit`；响应只含 outcome/状态，不含内部收据。保留 AUTH-02 只读动作兼容。
- **路由（EXTEND `ai-host-extension.ts`）**：新增管理读与编辑 action；要求现有 origin/token/AbortSignal/`isDisposed`/`isAuthorized`；编辑必须串行（共享 `withCommit`）、审批不持锁；outcome→HTTP 映射固定（建议 `committed/unchanged`→200，`conflict/busy`→409，`invalid`→400，`denied`→403，`unavailable`→501/503，`unknown`→503 并保持 restrict）。
- **准入（REUSE `createAiProjectAdmission`）**：扩展内创建唯一实例，`rootFor`/`projectIds`/会话 `begin` 走它；grant 后 `publish`，revoke 后 `publish` + 只读投影为 not-authorized；审批中临时阻断与失败恢复若需要，只在 admission 内加一个窄的、可释放的 block（不得新增第二套 registry）。
- **原生确认窗（NEW 一个纯模块）**：`ai-project-authorization-approval.ts` 持有固定 PowerShell 脚本常量（`TopMost`、`ShowInTaskbar`、固定标题与拒绝/确认按钮），文本只经 stdin base64 传入并做字节上限；复用 `runProviderApproval` 的进程/超时/取消语义；仅可信窗口显示项目名、真实本机根路径与 grant/revoke 操作；不显示其它项目/收据/凭据。
- **UI（EXTEND 现有设置面板）**：管理读可用时显示授权/撤销按钮与忙碌/冲突/失败提示；不可用或无能力时退回当前只读视图；编辑请求带 `expectedRevision`，成功后重读，不把结果写进本地状态作为授权依据。

## 4. 测试与验收矩阵（实施时）

| 层 | 用例 |
|---|---|
| 契约 | 管理读/编辑严格字段、revision 64hex、拒绝额外 path/rootToken/approval 字段；edit outcome 编码 |
| Host 集成（临时 Store + 真实锁） | development 门禁开启；release/legacy 无写路由/只读；读失败只读；grant/revoke 更新收据并按新状态放行/拒绝；过期 revision→conflict；活动请求→revoke busy 且不中断；uncertain receipt→unknown+restrict 且不重试；根替换/锁失效/Host 关闭→不写；并发编辑串行；旧 CLI `save` 持锁仍拒绝；旧只读/Provider 目录路径不回归 |
| 原生确认窗 | 脚本 5.1/7 解析；无效输入不开窗；拒绝/关闭/取消/超时/取消（AbortSignal）不写；真实 Windows 沙盒人工 grant/revoke 至少一轮（复用 AUTH-04B2 流程） |
| 重启与崩溃 | 提交后重建 Store/新 Host 从收据恢复新 grants；写前/写中/写后终止子进程的 AUTH-04A 行为在生产适配器上复验（模拟收据 + 原生收据） |
| 浏览器（真实 Chrome） | 设置页显示管理状态并能发起 grant/revoke；错误/冲突/忙碌提示；不显示路径、token、收据；只读 Host 降级正确 |

## 5. 需要你先确认的范围决策

1. 是否批准按第 3 节最小接线方案实施（仅 development 受管 Store 可写；release/legacy 只读；不新增第二套状态/持久化）。
2. 项目授权确认窗是否允许显示“项目显示名 + 真实本机根路径”（AUTH-01 要求真实根仅可信窗口；路径不出现在浏览器/日志）。
3. 授权写入是否随 `dev:ai` 自动启用，还是再加一个显式开关（例如启动参数/偏好）默认关闭，由你确认后再开。
4. 生产写入开放/合并 main 前是否必须再由你在独立 Windows 沙盒手动走一遍 grant/revoke 弹窗（按 AUTH-04B2 方式）。

未获确认前：不修改生产写路径和 UI，`main` 不动，DSH 关闭，发布 HOLD。

---

2026-12-19 更新：用户已确认上述四条决策（按第 3 节最小接线实施；确认窗显示项目显示名 + 真实根路径且不出浏览器/日志；加显式 `--project-authorization` 开关默认关闭；接线后须在 Windows 沙盒由真人复核 grant/revoke 弹窗）。实现与自动化验证见 `production-wiring-implementation-20261219.md`。
