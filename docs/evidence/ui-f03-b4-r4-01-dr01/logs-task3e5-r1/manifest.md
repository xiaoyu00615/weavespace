# TASK-3E-5-R1 · 证据清单

本文件只登记**本轮（R1）新增**的证据文件，历史 `logs-task3e5/` 原样保留、未被覆盖。

- 分支：`wip/ui-f03-b4-04-01-dr01-task3e-5-r1-evidence-closure`
- 基线（父提交）：`53f9a0a79d03e436f48e9dc8590fc67409833fb5`
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`
- 目录：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e5-r1/`

## 1. 浏览器验证（真实 Managed Host）

夹具：`tools/browser/managed-host-task3e5-r1.mjs` —— 只用生产入口
`createShellServer({ port, managedStore: { dir, picker } })`，Host 自己建
`FileProjectStore` + `ProjectRuntime`，预置真实 v4 `workspace.json`
（project-a / project-b），选择器只在服务端注入且**只在被请求时**返回 project-c 的目录。
脚本就绪后 stdout 输出一行 JSON（含 `snapshotStatus`），每轮实测 `200`。

观测脚本：`tools/browser/task3e5-r1-browser.mjs` —— 每次运行 spawn 一个 headless Chrome；
页面侧注入两类观察层（`window.fetch` 包装记录 method/url/status/正文、`Storage.prototype.setItem`
包装只记 `window.localStorage` 的 key/bytes/value），因此"谁写的"由**执行写入的那一页**决定。

| 场景 | 正式证据 | 字节 | SHA-256 |
|---|---|---|---|
| C2 verified 正常活性 | `C2-official-1.json` | 6931 | `3e9078e64daa63572e111e49898e4f3902a3518a5f3e6010c5e63943740b4414` |
| C3 同一实例失败后恢复 | `C3-official-1.json` | 18602 | `d9233459456d608707efdb8986446301dffcf10d951c5dce7ef902a442d4fcde` |
| D1 双窗口变更与同步 | `D1-official-3.json` | 17269 | `76da3e6a17d6aa0228a37bf1e919c601aca5d265d2c17b737b8f3e44cafb25e5` |
| D2a 移除 | `D2a-official-1.json` | 3163 | `7044982d64869792a9aa67dd601d8f39317f1e30ad98f072d77619ceff0f5015` |
| D2b 根不可用 | `D2b-official-1.json` | 4040 | `ace459172d5b0932f5cdd344e29358fabb998b4b5f6765c5666a89d72dd77c11` |

> 每个 `-official-*` 都在**全新 base** 上单独起 Host 跑一次（`ws-3e5-r1-final-{c2,c3,d1c,d2a,d2b}`），
> 不复用上一场景留下的注册数据。
> `*-probe*.json`、`C2-run1.json`、`C3-run1.json`、`D1-run1.json`、`D1-run8.json` 是调试过程留痕：
> 其中 `D1-run8.json` 的添加结果如实记为「这个文件夹已经在项目列表里了」（Host 不干净），
> `D1-official-1.json` 的 B 页 URL 仍记成 `about:blank`、且打字后读的是旧 key —— 这些**不作为结论**，
> 只作为"为什么不采用"的原始记录保留。

## 2. 变异探针

目录 `mutation/`，每次变异后源文件按表内 SHA-256 完整恢复（已逐一复核）。

| 探针 | 变异 | 咬住它的用例 | 日志 |
|---|---|---|---|
| M-R1-A | `allowsWrite()` 恒真（绕过恢复门禁） | D03-1、D03-2、B1-1、B1-2、B1-3、B2（6 个） | `mutation/M-R1-A-gate.log.txt` |
| M-R1-B | `idsOfSnapshot` 跳过 `UNAVAILABLE`（错误裁剪） | C02-1、C05-3、D04-1、L3-03、A07（5 个） | `mutation/M-R1-B-trim-unavailable.log.txt` |
| M-R1-C | 可信成功后不 `host.schedule()` | D05-1（1 个） | `mutation/M-R1-C-no-reschedule.log.txt` |
| M-R1-D | `owns()` 恒真（跨 workspaceKey 认领） | D02-1、D02-4、A02（3 个） | `mutation/M-R1-D-cross-key-claim.log.txt` |

恢复后的基线指纹（与变异前一致）：

| 文件 | SHA-256 |
|---|---|
| `apps/shell/src/state/workspace-write-gate.ts` | `317523cf7b8491100baa27fe4abe390071a91a61fcad4885bcd38439bb766891` |
| `apps/shell/src/state/verified-projects.ts` | `b9c0284c3283566da64120f4733bda6bae4e9cdf6dca34d2669362552a4fda37` |
| `apps/shell/src/state/verified-projects-coordinator.ts` | `7f5d41ddc4d472056a4a83f37c3e951647b2305bc08286ce366cc257e88ed0bf` |
| `apps/shell/src/state/unsaved-mark-plan.ts` | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` |

## 3. 套件日志

| 文件 | 内容 |
|---|---|
| `suite138-post-restore.log.txt` | Suite 138 复原后重跑：76 pass / 0 fail / 0 skip / 0 todo |
| `suite{124..137}-post-r1.log.txt` | 逐套件日志（124=16、125=6、126=70、127=75、128=62、129=32、130=31、131=16、132=23、133=10、134=39、135=83、136=149、137=19，均 0 fail） |
| `suite{10,26,39,54,57,66,69,120}-post-r1.log.txt` | 恢复 / Host 隔离 / 启动参数 / 添加 / 移除 / 持久化恢复 / 建 Host / 恢复收口 |
| `p0-r1-{1,2,3}.log.txt` | 连续三次 `test:p0` |
| `p0-r1-4.log.txt` | 第四次 `test:p0`（run1 失败后补跑，用于形成连续三次全绿） |
| `typecheck-r1.log.txt` / `typecheck-apps-r1.log.txt` / `build-shell-r1.log.txt` / `diff-check-r1.log.txt` / `freeze-check-r1.log.txt` | 静态门禁与冻结核验 |

## 4. `test:p0` 实测计数

| run | 退出码 | tests | pass | fail | cancelled | skip | todo | 字节 | SHA-256 |
|---|---|---|---|---|---|---|---|---|---|
| `p0-r1-1.log.txt` | **1** | 2552 | 2548 | **1** | 0 | 2 | 1 | 573702 | `6476cab6420dba152de602aa65e7e9761338b0e86cc81a1145329060e8ef5637` |
| `p0-r1-2.log.txt` | 0 | 2552 | 2549 | 0 | 0 | 2 | 1 | 572970 | `3a590275dcadccd87e7b71d741ce8c7f9519434c51085ec6909a445f60f61e5e` |
| `p0-r1-3.log.txt` | 0 | 2552 | 2549 | 0 | 0 | 2 | 1 | 572981 | `4a15579993c24b80db676cdcbb112cb723780fb7e1cba4b67a6574f2b9fbb64f` |
| `p0-r1-4.log.txt` | 0 | 2552 | 2549 | 0 | 0 | 2 | 1 | 573025 | `614aa76427a6d39dcc3ac95e48c76a5e2c5231e8e5440d034eb084a305762abf` |

run1 的失败是 Suite 86 `R1-02c`（RISK-FS-IDENTITY-02 风险簇，本轮不调查、不修改、不跳过），
run2/3/4 连续三次全绿。三连全绿**不**表示该风险已修复。

## 5. 套件日志计数

| 套件 | pass | fail | 备注 |
|---|---|---|---|
| 138 | 76 | 0 | `suite138-final.log.txt`（15473 字节，`61e387de…`）；`suite138-post-restore.log.txt` 为变异复原后首跑（15462 字节） |
| 124 / 125 | 16 / 6 | 0 | |
| 126 / 127 / 128 | 70 / 75 / 62 | 0 | |
| 129 / 130 / 131 | 32 / 31 / 16 | 0 | 129 的 1 个 todo 为历史既有 |
| 132 / 133 / 134 | 23 / 10 / 39 | 0 | |
| 135 / 136 / 137 | 83 / **149** / 19 | 0 | 136 = 149，与 E 组校正一致（不是 141） |
| 10 / 26 / 39 / 54 | 4 / 19 / 29 / 54 | 0 | 恢复 / Host 隔离 / 启动参数 / 添加项目 |
| 57 / 66 / 69 / 120 | 16 / 4 / 17 / 8 | 0 | 移除 / 持久化恢复 / 建 Host / 恢复收口 |
