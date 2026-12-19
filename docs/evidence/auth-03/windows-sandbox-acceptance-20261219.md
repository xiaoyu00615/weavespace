# AUTH-03 生产接线 · Windows 沙盒人工复核证据（2026-12-19）

## 1. 固定版本与范围

- 代码提交：`d325bf734d91c1ac9e782e588aa69257fef4bc91`（分支 `wip/auth-03-production-wiring-20261219`，父提交 `7f4f0e78`）
- 被测对象：生产 Host 入口 `apps/server/src/main.ts`（经 `tools/release/host-entry.mjs` 启动），使用 `--workspace-store <development Store> 5197 --project-authorization`；`WS_AI_HOST_CONFIG` 来自真实收据（Windows Credential Manager + 本机收据文件）
- 合成环境：临时 development Store（含 `kind: development` 标记）+ 两个合成项目 `project-a`（显示名 A，初始已授权）与 `project-b`（显示名 B，初始未授权）；临时目录内合成 bootstrap 收据，不接触真实项目、真实 API Key
- 运行环境：Windows Sandbox（Windows 11 Enterprise 10.0.26100，交互桌面、非 CI），Node `v22.23.5`，Shell 为 Vite 开发服务器 + 无头 Edge（CDP，仅用于真实页面 DOM 断言与截图），原生确认窗为生产代码 `approveProjectAuthorizationOnWindows`
- 人工操作：由用户在沙盒桌面亲手点击三个原生确认窗并按窗口提示确认；脚本不代点、不修改断言

## 2. 方法与判定

驱动脚本（宿主机 `D:\Workspace\projects\weavespace-auth03-sandbox-bundle\scripts\auth03-acceptance.mjs`，位于仓库外，不在本提交内）：

1. 创建 development Store、两个合成项目与仅授权 `project-a` 的收据；
2. 启动真实生产 Host 并等待就绪，读取 `GET /api/session-token` 后调用 `/api/extensions/ai/project-authorization-manage`、`project-authorization-edit`、`list`、`projects`；
3. 启动 Shell 并驱动无头 Edge 打开「AI 对话 → 设置 → 项目授权」，读取 DOM 文本、按钮与禁用状态并截图；
4. 依次发起三次编辑请求，每次由操作者点击原生确认窗（第 1、2 步「确认此操作」，第 3 步「拒绝」），并在控制台输入 `y` 声明亲眼观察；
5. 校验每次结果对应的 HTTP/status、收据项目集合、AI 允许项目列表、`list` 状态码与 revision 变化；
6. 通过 IPC 正常关闭并重启 Host，复验持久化与授权投影；刷新真实 Shell 页面再次核对设置页按钮与状态。

只有以下条件全部满足才判定 PASS：三步均 `operatorObserved=true` 且结果/状态匹配、重启后持久化一致、真实 Shell 基线与管理态 DOM 均匹配、无错误记录。

## 3. 结果（原始 JSON：`AUTH03-sandbox-acceptance-20261219T040852Z.json`）

- 时间：`2026-12-19T04:01:05Z` – `04:08:52Z`；`status: PASS`，`errors: []`
- 基线：管理视图 A `authorized/canRevoke`、B `not-authorized/canGrant`；收据与允许列表均为 `[project-a]`；`list(project-a)=200`、`list(project-b)=403`
- 真实 Shell 基线截图（`AUTH03-ui-baseline-20261219.png`）：设置页显示“管理当前工作台的普通 AI 项目授权”，A「已授权 · 撤销授权」、B「未授权 · 允许 AI 访问」，按钮可用
- 三步人工操作：

| 步骤 | 请求 | 人工操作 | 结果 | 收据 | 允许项目 | list |
|---|---|---|---|---|---|---|
| 1 grant-project-b | grant B | 点击「确认此操作」（14 秒） | HTTP 200 `committed`，revision 变化 | `[project-a, project-b]` | `[project-a, project-b]` | B=200 |
| 2 revoke-project-a | revoke A | 点击「确认此操作」（8 秒） | HTTP 200 `committed`，revision 变化 | `[project-b]` | `[project-b]` | A=403 |
| 3 reject-grant-project-a | grant A | 点击「拒绝」（8 秒） | HTTP 403 `denied`，revision 不变 | `[project-b]` | `[project-b]` | A=403 |

- 重启 Host（无弹窗）：管理视图保持 A `not-authorized/canGrant`、B `authorized/canRevoke`；revision 与上次提交后一致；收据与允许列表仍为 `[project-b]`；`list(project-a)=403`、`list(project-b)=200`；`workspaceKey` 相同
- 重启后刷新真实 Shell（`AUTH03-ui-after-20261219.png`）：A「未授权 · 允许 AI 访问」、B「已授权 · 撤销授权」，管理态文案与按钮一致

## 4. 原始证据文件

- `AUTH03-sandbox-acceptance-20261219T040852Z.json`：沙盒脚本输出的原始证据（由映射目录 `results/` 原样复制，未修改）
- `AUTH03-ui-baseline-20261219.png`：真实 Shell 设置页「项目授权」基线（授权写开关开启、初始收据）
- `AUTH03-ui-after-20261219.png`：Host 重启后刷新真实 Shell 的设置页「项目授权」

说明：原始 JSON 中 `sha` 与 `gitDirty` 为 `null`，原因是沙盒内调用包内 MinGit 探测仓库归属被 Git 的 `safe.directory` 归属检查拒绝（脚本容错为 null），不属于产品缺陷；被测工作区副本固定为上述提交 `d325bf73`，打包时在宿主机用 Git 校验 `HEAD=d325bf73` 且 `dirty=0`。沙盒内临时凭据与临时目录随沙盒关闭/脚本清理销毁；证据文件不含根路径、rootToken、收据内容或会话令牌。

## 5. 结论与未覆盖项

- **通过**：AUTH-03 生产接线在启用了 `--project-authorization` 的真实开发受管 Store 上，原生确认窗真实可见，人工确认的 grant/revoke 写入收据并影响真实准入；点击「拒绝」不写入；Host 重启后状态保持；真实 Shell 设置页可正确显示可授权/可撤销按钮与状态。
- **仍未覆盖（如实记录）**：
  - 真实浏览器中 `conflict` / `busy` / `unknown` 等失败提示的 UI 交互仅由服务端验收与单元契约覆盖，未在本次真实 Shell 中逐一触发；
  - 旧 CLI `ai-init` 与旧授权路径的混用负对照尚未单独执行；
  - 本分支尚未合并到 `main`（`main` 仍为 `22b35a9f`），发布仍为 HOLD。
