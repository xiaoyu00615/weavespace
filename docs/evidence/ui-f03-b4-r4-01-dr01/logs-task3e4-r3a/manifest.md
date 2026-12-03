# TASK-3E-4-R3A 日志与证据清单

- 分支：`wip/ui-f03-b4-04-01-dr01-task3e4-r3a-boot-restore`
- 基线 / 父提交：`847942ea17f37225becd7af4a83480994f6f61f9`
- 环境：Windows（Git Bash）· Node `v22.22.2` · npm `10.9.7` · 真实 Chrome headless + CDP
- 测试临时目录三条独立赋值：`export TEMP="C:/Users/Administrator/AppData/Local/Temp"; export TMPDIR="$TEMP"; export TMP="$TEMP"`
- `*.log` 被 `.gitignore:27` 忽略：本文件记录 runId / 退出码 / 字节数 / 完整 SHA-256。
- 本轮所有日志均为新文件，未覆盖 R1/R2/R3 历史日志；失败日志（`diff-check-final.log`、
  `post-fix-B5*.json`、`post-fix-B7*.json`）原样保留。

## 1. 定向套件

| 套件 | runId | 退出码 | tests / pass / fail / cancelled | 字节数 | sha256 |
|---|---|---|---|---|---|
| 136（红态，缺 `scheduleBootRestore`） | suite136-red | 1 | 0 / 0 / 1 / 0 | 1166 | `c653e5fd4e75360c1abfd73b3187cb3bdad4228be741ce072663f5dc16af44cd` |
| 136（最终字节） | suite-136-final-b | 0 | 146 / 146 / 0 / 0 | 29847 | `1cd5cda8fb529b32c694421a58916cdb6deba7688858b67a862a78d71a272416` |
| 136（EOF 修正前，行为相同） | suite-136-final | 0 | 146 / 146 / 0 / 0 | 29840 | `096f2f0436523ae136aab0e568df18cc6012184d07009e910e36c02b01d23e2a` |
| 137 | suite-137-final | 0 | 19 / 19 / 0 / 0 | 5430 | `a47e79c444b0cca72cab36bd050a0e06f32a596b37105419a827c2fc94b4c012` |
| 132 | suite-132-final | 0 | 23 / 23 / 0 / 0 | 5223 | `cb956833d4572f192eb26b21ae9fccb35bfffc02d60d58d746598c218f763816` |
| 133 | suite-133-final | 0 | 10 / 10 / 0 / 0 | 2602 | `06090f76876b2eddf53b9af8a9a3a7838d69b56a469b921a1bf333e1f605c09d` |
| 134 | suite-134-final | 0 | 39 / 39 / 0 / 0 | 9296 | `45fcf41f0adfd713a1042490338c753791696a385d8279fdbbc4889c5a07f101` |
| 135 | suite-135-final | 0 | 83 / 83 / 0 / 0 | 18556 | `6ec37923c2a224f6114b34dc82569585fb491c24b07bd70bcab8513d1b86d09f` |
| 33 | suite-33-final | 0 | 21 / 21 / 0 / 0 | 4752 | `e8aa32213dd1efda39346026246bcb3f0c96f63392b378c3c1c387cf47793a2d` |
| 79 | suite-79-final | 0 | 5 / 5 / 0 / 0 | 1246 | `c3b2eb3b45f8247ba4474d340964e65271226929751695437316bf98c77e678c` |
| 80 | suite-80-final | 0 | 8 / 8 / 0 / 0 | 2033 | `6204b4bcc23cc944df0aff876edc99a840539b60b55890bbf263926853102b01` |
| 119 | suite-119-final | 0 | 12 / 12 / 0 / 0 | 2994 | `7ff782f272f448876f5026fa60f81b51217840e9eeb165ca82508d7111cd44e8` |
| 120 | suite-120-final | 0 | 8 / 8 / 0 / 0 | 2165 | `aff78cb792dc87d6f098bb9be88deca164e835b5da728e6cdca41402defeeacf` |

## 2. 连续三次全量 `test:p0`

前一组在测试文件末尾空行修正之前执行（行为一致，保留不删）；**最终字节**为后一组，
连续执行 run1 → run2 → run3，无挑拣。

| 组 | runId | 退出码 | tests / pass / fail / cancelled / skip / todo | 字节数 | sha256 |
|---|---|---|---|---|---|
| 前一组 | p0-final-run1 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556656 | `102befb4286af3f56b5e6c04b79c752d1e99621ba3a6aa2622772c8ddeedd580` |
| 前一组 | p0-final-run2 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556647 | `a100a5d46e712cfdd9a5fca0cf81c7973ea56cd469b0dcad7615d7fef3fcaff0` |
| 前一组 | p0-final-run3 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556675 | `fe19f80c64f09ff2940d09faff2959f9d1f27640ac1f9c6fb75d42b06aeaec1b` |
| **最终字节** | p0-final2-run1 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556641 | `f783d9fcdf5b1a786c16bab5040b431bb07b7ab11c950c0e3e0a44a209257a12` |
| **最终字节** | p0-final2-run2 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556659 | `983f46d31aa70188555aec468483fa1f6371534248fda6f9a894e52baf667ea0` |
| **最终字节** | p0-final2-run3 | 0 | 2473 / 2470 / 0 / 0 / 2 / 1 | 556663 | `cd8c4619c5ff078f224ffece388a43a2786eb970098ac745014998d6a802d0dd` |

参考基线 `2468 / 2465 / 0 / 0 / 2 / 1`；本轮 `+5`（Suite 136 的 T1–T5）。
风险 RISK-FS-IDENTITY-01 / -02 与历史 A/B 未修、未跳过。

## 3. 其它门禁

| 项 | runId | 退出码 | 字节数 | sha256 |
|---|---|---|---|---|
| `typecheck`（最终字节） | typecheck-final-b | 0 | 57 | `a4b79a663dece9b740e5e03decaf6e750f473d7608886d2728a620dc9170240d` |
| `typecheck:apps`（最终字节） | typecheck-apps-final-b | 0 | 250 | `66e1a9d21ce1fc5f519ae0cf92a544cfac007d01656ce330a5836e61d61c88f2` |
| `build:shell`（最终字节） | build-shell-final-b | 0 | 874 | `08a3efd54f6c3c23ec0fd271acc5b9615ad736930e3f7e480e11f35a614487e4` |
| `git diff --check`（最终） | diff-check-b | 0 | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `git diff --check`（首次，末尾空行） | diff-check-final | 2 | 84 | `ec0a2ce297f291014a2da99539d8d2e9d3525e0bb78ec1bf9e4dac2e8bea03b1` |
| 冻结文件 `git diff --exit-code` | frozen-check | 0 | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| R3A 变异 M37–M40 | mutation-probes | 0 | 1197 | `6a7424dc2e23ba1b8e2ce0e43d256c56809d9153ec382d953e8dc26c4907b9ab` |

变异结果：4 BITTEN / 0 SURVIVED；每个探针后源文件按 SHA-256 逐字节还原（`restore=OK`）。
R3 统计校正：15 BITTEN / 2 SURVIVED / 共 17（原文 `../logs-task3e4-r3/mutation-probes.txt`）。

## 4. 真实浏览器证据（CDP 原始返回）

| runId | 字节数 | sha256 |
|---|---|---|
| pre-fix-B1 | 6818 | `83ce81ea5a504deaab46fa87689db2066049c6e5f8ed2eee2bc35f4a844f95ff` |
| post-fix-B1 | 8302 | `71b7bcbec1ca1c6812ab61edb5e72501913392066c8910ee7cd830a365fc0a7a` |
| post-fix-B2 | 1348 | `9efd3fffa055f4d843b93d3f9124bce09602250ffa4f693701bad62f44f15f7e` |
| post-fix-B3 | 3024 | `df9069b6b17b974cfe0492a67dedb5d13f2235de61f79bb645c58570b1eba595` |
| post-fix-B4 | 8191 | `8c79a90444aafb2be7f17ff23c7a0ba223f3c0c85d56d5e916c31b9733ecac4f` |
| post-fix-B5（点"演示"早退，未构成接管） | 8314 | `3887f5ca5fca6d8986625e29f2943d5b8d1a5414748292f6b73477542b8fcbd9` |
| post-fix-B5-r2（等待健康请求但未捕获正确接管动作） | 8373 | `de897b44c43b9cb4beaee762e90a6a80132334e54171a69e241dc052d3bca91e` |
| post-fix-B5-r3（有效接管） | 2883 | `e208525bdcdc5f46fcca47d221f5c53715d7cd3230e1f704dfff4f31dddee375` |
| post-fix-B6 | 8343 | `44810944928b030bcb330134e63f929c8ffe24ea04f1f39b1c7054243125cd6a` |
| post-fix-B7（代理 Origin 未重写 → Host 403） | 7157 | `1d14410ae1dbc59812d477b7ea909832fea263396dff48d1f7daa19c101de437` |
| post-fix-B7-r2（403 诊断） | 8824 | `f56aa9f59e0302a4ca863ef4ce959d921e50efca7ece172a313071134f26944e` |
| post-fix-B7-r3（生产构建通过） | 7899 | `3a7f5c2575e6abf5a3df0fd265d997c8c72740aa67e191de19d9490b8eb85215` |

浏览器夹具：`D:/Workspace/projects/weavespace-test/r3a-boot/`（静态 Multi 工作区，两个
READY 项目，`proj-a/README.md` 与 `proj-a/notes.md` 为可恢复标签）。
验证脚本：`tools/browser/r3a-boot-restore.mjs`、`tools/browser/serve-dist.mjs`（仅验证用，
不属于生产模块）。B7 首次 403 为夹具来源头问题，已修正代理并重跑，原始失败证据保留。
