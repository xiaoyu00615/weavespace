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

## 6. 门禁日志字节数与 SHA-256（自动生成，不在本清单外引用）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `build-shell-r1.log.txt` | 1308 | `610227cf780114bd300c2c40c61f81acb62c3533a991937317d66f6369ceb875` |
| `diff-check-r1.log.txt` | 4423 | `b956e9f8f35cdc06fbd6675033b5ec1aee78427a09481d39f5f7ed95a346e05d` |
| `freeze-check-r1.log.txt` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `p0-r1-1.log.txt` | 573702 | `6476cab6420dba152de602aa65e7e9761338b0e86cc81a1145329060e8ef5637` |
| `p0-r1-2.log.txt` | 572970 | `3a590275dcadccd87e7b71d741ce8c7f9519434c51085ec6909a445f60f61e5e` |
| `p0-r1-3.log.txt` | 572981 | `4a15579993c24b80db676cdcbb112cb723780fb7e1cba4b67a6574f2b9fbb64f` |
| `p0-r1-4.log.txt` | 573025 | `614aa76427a6d39dcc3ac95e48c76a5e2c5231e8e5440d034eb084a305762abf` |
| `suite10-post-r1.log.txt` | 1006 | `971738fa3513bc3f3f81306ee3dc7214d2c2c63b403b5dd774693b2d42467d52` |
| `suite120-post-r1.log.txt` | 2163 | `2e7eea546f6c819958efd432bf3976a288c53d3262f01a3fe1052f4a6004298c` |
| `suite124-post-r1.log.txt` | 4264 | `b3924e7777c03e7a0454961966da338e6f487e32547505c13dd040a4d2b49d1a` |
| `suite125-post-r1.log.txt` | 1538 | `d6c3ec2db84b24da5eb5025ae84ab6907977d7096065683415fe870160e1e0f3` |
| `suite126-post-r1.log.txt` | 12307 | `f5066b412c26c31c2f737008ada454ed429c21c7e52b55c0349f1e41802ddefe` |
| `suite127-post-r1.log.txt` | 13228 | `4a50c7e6edb53ea50d0ae2c48632ff3064d5b6a3d7a8b294de95032e601bc036` |
| `suite128-post-r1.log.txt` | 13402 | `68b991b32823e9e4a9d9202db02d4095eaa217628cbb39f60990a3063b483f55` |
| `suite129-post-r1.log.txt` | 7138 | `c97155b13c85376c47cdac9e4ea72da5c01cd29da40a856139b0747ae4eb7169` |
| `suite130-post-r1.log.txt` | 6717 | `5236363382f303428c44141685e16382279f63a2567a399de0adcf1d6151347c` |
| `suite131-post-r1.log.txt` | 3742 | `7792a9390bc18e64cf64bf189a506c1591b448e8533ec0121c2498a1bd48f537` |
| `suite132-post-r1.log.txt` | 5229 | `4d72d73400bcdf60a8ed79351deb34d99807e8140bfc61ae084c135cafe24b73` |
| `suite133-post-r1.log.txt` | 2603 | `45cc08de1e12f6337adc9b131962e93b3cb7874cc987f5ab69f75bc75cc547db` |
| `suite134-post-r1.log.txt` | 9293 | `b39cc6b8a28acf2337ca25b5e550926a18f3a59d11044be95231e7b44c14bb52` |
| `suite135-post-r1.log.txt` | 18556 | `27f02eae0df79f891a26eb00aef20de336068b94ca4b4dcc667cf395571f8828` |
| `suite136-post-r1.log.txt` | 30597 | `bdbde47c196a6759f8702183ea50d1de3afd0c780656514e9a5acbffb9756c17` |
| `suite137-post-r1.log.txt` | 5429 | `5fd140acb0980cbf72f30af89bdf670b7d5d36f2859ceb96ef7ef70839e09c43` |
| `suite138-final.log.txt` | 15473 | `61e387de46223648602065a9875052bd09bcd941695257ef7878d3aff2d5ebce` |
| `suite138-post-restore.log.txt` | 15462 | `9317d4a2c7db7fb56c309d2ed249601353d235d6304edb36f0fe47be87667f24` |
| `suite26-post-r1.log.txt` | 3948 | `f3cd85129a83b005b43c437227a3671e43e1722342fb4aa3a00a86e0d757e380` |
| `suite39-post-r1.log.txt` | 5722 | `5497afc548f5f8e1bd0df2dc9abec5bcc6bbb42d4fc5c7234c5e2bb55fe13b98` |
| `suite54-post-r1.log.txt` | 12708 | `f0c255602700c73d72a4612009f7f339725214408af81633f5b49731c34c66e0` |
| `suite57-post-r1.log.txt` | 3895 | `351d5d5f015e1d92d4420f9cb72926d10b1ff9d075ebac042abba8fe253ad7c5` |
| `suite66-post-r1.log.txt` | 1149 | `72c337aff41d8a0cf0e756036969bece328d7fb113b7c5f05f7eb2392d2f8bd6` |
| `suite69-post-r1.log.txt` | 3804 | `679b01f8b956836ed467e71a52e4da92da7c503cebff8271a58ec5328508ced4` |
| `typecheck-apps-r1.log.txt` | 250 | `66e1a9d21ce1fc5f519ae0cf92a544cfac007d01656ce330a5836e61d61c88f2` |
| `typecheck-r1.log.txt` | 57 | `a4b79a663dece9b740e5e03decaf6e750f473d7608886d2728a620dc9170240d` |
| `mutation/M-R1-A-gate.log.txt` | 20547 | `24379ff40bfe12ff548489878ad290b305c5289866e00ac8c7d145adaff7cfdc` |
| `mutation/M-R1-B-trim-unavailable.log.txt` | 19337 | `f0831080516f4e6a78431e0ec7ecfa80ebed5a26bd9577da648aec8db4401ee1` |
| `mutation/M-R1-C-no-reschedule.log.txt` | 16087 | `48120ed974572d2d45bd33b9fb40d5ea4541da139f0e19937e35b6718f695c75` |
| `mutation/M-R1-D-cross-key-claim.log.txt` | 18619 | `03615fcec3c17f0eceb1fee35f2371a2ceb1b5138b3f1433926096031db1cbd6` |
