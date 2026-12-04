# DR01-FINAL 门禁与证据清单

- 基线：`d31bf424ce8ce145fa49a12e9fc7149952ce40bd`（父 `3b40e801b564629f48d1585b09e7a4e7796a7ec2`）
- 分支：`wip/ui-f03-b4-04-01-dr01-final-acceptance`
- 环境：Windows（Git Bash）· Node `v22.22.2` · npm `10.9.7`
- 测试临时目录三条独立赋值：`export TEMP="C:/Users/Administrator/AppData/Local/Temp"; export TMPDIR="$TEMP"; export TMP="$TEMP"`
- `*.log` 被 `.gitignore` 忽略：本目录日志按历史约定以 `.log.txt` 入库。
- 本轮所有日志均为新文件，未覆盖 R1 / R3A / 3E-5 历史日志。

## 1. 套件（最终字节）

| 套件 | 退出码 | tests / pass / fail / cancelled / skip / todo |
|---|---|---|
| 10 | 0 | 4 / 4 / 0 / 0 / 0 / 0 |
| 119 | 0 | 12 / 12 / 0 / 0 / 0 / 0 |
| 120 | 0 | 8 / 8 / 0 / 0 / 0 / 0 |
| 121 | 0 | 10 / 10 / 0 / 0 / 0 / 0 |
| 122 | 0 | 21 / 21 / 0 / 0 / 0 / 0 |
| 124 | 0 | 16 / 16 / 0 / 0 / 0 / 0 |
| 125 | 0 | 6 / 6 / 0 / 0 / 0 / 0 |
| 126 | 0 | 70 / 70 / 0 / 0 / 0 / 0 |
| 127 | 0 | 75 / 75 / 0 / 0 / 0 / 0 |
| 128 | 0 | 62 / 62 / 0 / 0 / 0 / 0 |
| 129 | 0 | 33 / 32 / 0 / 0 / 0 / 1 |
| 130 | 0 | 31 / 31 / 0 / 0 / 0 / 0 |
| 131 | 0 | 16 / 16 / 0 / 0 / 0 / 0 |
| 132 | 0 | 23 / 23 / 0 / 0 / 0 / 0 |
| 133 | 0 | 10 / 10 / 0 / 0 / 0 / 0 |
| 134 | 0 | 39 / 39 / 0 / 0 / 0 / 0 |
| 135 | 0 | 83 / 83 / 0 / 0 / 0 / 0 |
| 136 | 0 | 149 / 149 / 0 / 0 / 0 / 0 |
| 137 | 0 | 19 / 19 / 0 / 0 / 0 / 0 |
| 138 | 0 | 77 / 77 / 0 / 0 / 0 / 0 |
| 32 | 0 | 17 / 17 / 0 / 0 / 0 / 0 |
| 33 | 0 | 21 / 21 / 0 / 0 / 0 / 0 |
| 34 | 0 | 7 / 7 / 0 / 0 / 0 / 0 |
| 35 | 0 | 5 / 5 / 0 / 0 / 0 / 0 |
| 36 | 0 | 4 / 4 / 0 / 0 / 0 / 0 |
| 37 | 0 | 5 / 5 / 0 / 0 / 0 / 0 |
| 38 | 0 | 6 / 6 / 0 / 0 / 0 / 0 |
| 54 | 0 | 54 / 54 / 0 / 0 / 0 / 0 |
| 57 | 0 | 16 / 16 / 0 / 0 / 0 / 0 |
| 58 | 0 | 9 / 9 / 0 / 0 / 0 / 0 |
| 59 | 0 | 7 / 7 / 0 / 0 / 0 / 0 |
| 62 | 0 | 7 / 7 / 0 / 0 / 0 / 0 |
| 63 | 0 | 1 / 1 / 0 / 0 / 0 / 0 |
| 66 | 0 | 4 / 4 / 0 / 0 / 0 / 0 |
| 68 | 0 | 2 / 2 / 0 / 0 / 0 / 0 |
| 69 | 0 | 17 / 17 / 0 / 0 / 0 / 0 |
| 79 | 0 | 5 / 5 / 0 / 0 / 0 / 0 |
| 80 | 0 | 8 / 8 / 0 / 0 / 0 / 0 |

> `suite129` 的 1 个 todo 为历史既有；`suite138-final-bytes` 是修正完成后的单次复核，
> `suite138-final` 是 124–138 串行批次中的同字节复核，两者均为 77/77。

## 2. 连续三次 `test:p0`（最终字节，无挑拣）

| runId | 退出码 | tests / pass / fail / cancelled / skip / todo |
|---|---|---|
| p0-final-1 | 0 | 2553 / 2550 / 0 / 0 / 2 / 1 |
| p0-final-2 | 0 | 2553 / 2550 / 0 / 0 / 2 / 1 |
| p0-final-3 | 0 | 2553 / 2550 / 0 / 0 / 2 / 1 |

## 3. 其它门禁

| 项 | 退出码 | 日志 |
|---|---|---|
| typecheck | 0 | `typecheck-final.log.txt` |
| typecheck:apps | 0 | `typecheck-apps-final.log.txt` |
| build:shell | 0 | `build-shell-final.log.txt` |
| git diff --check（工作区） | 0 | `diff-check-worktree.log.txt` |
| 代码+文档空白（*.ts/*.mjs/*.md） | 0 | `diff-check-code.log.txt` |
| 暂存区全量（提交前） | 0 | `diff-check-staged.log.txt` |
| 完整提交范围 `53f9a0a..HEAD` | **2** | `diff-check-range.log.txt` |
| 冻结核验（`apps/shell apps/server packages plugins`） | 0 | `freeze-check-final.log.txt` |

### 3.1 三个 diff 范围分开记录（C09）

1. **工作区** `git diff --check`：exit 0、无输出。
2. **代码+文档** `git diff --cached --check -- '*.ts' '*.mjs' '*.md'`：exit 0。
3. **完整提交范围** `git diff 53f9a0a..HEAD --check`：exit 2。命中项**全部**是
   `node --test` / `tsc` / `vite build` 的原始输出日志（trailing whitespace / EOF 空行），
   共 134 行、67 个提示；本轮新增日志只命中 3 处（`build-shell` 1 + `typecheck*` 2）。
   **不清洗证据字节**（清洗会改变 SHA-256），因此把该范围的非 0 结果如实保留。

## 4. 原始浏览器证据（前序轮次，未改字节）

| 文件 | 字节 | 说明 |
|---|---|---|
| `../logs-task3e5-r1/C2-official-1.json` | 6931 | 真实 Host verified 活性；marks 265 → 309 |
| `../logs-task3e5-r1/C3-official-1.json` | 18602 | 拦断 → 添加 → 重复添加核验 → 351 字节落地 |
| `../logs-task3e5-r1/D1-official-3.json` | 17269 | 两页各自 CDP；页面重载；351 字节归因到 B 页 |
| `../logs-task3e5-r1/D2a-official-1.json` | 3163 | 移除：旧 key 262 字节保留、新 key 不继承 |
| `../logs-task3e5-r1/D2b-official-1.json` | 4040 | 根不可用：UNAVAILABLE 仍是成员、旧记录完整 |
| `../logs-task3e4-r3a/` B1–B7 | 见其 manifest | StrictMode 真实浏览器红绿 |
| `../logs-task3e5/E01–E08` | 见 3E-5 manifest | **无 200 快照**，不得引为 verified |

## 5. 字节数与 SHA-256（自动生成）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `build-shell-final.log.txt` | 874 | `99f2fe2848cc6552f9ae3c4b112cfc1dcd862de23cbef8ee6f8904771fa38d38` |
| `diff-check-code.log.txt` | 16 | `74f91b36c3fa841d80746acd943d58224c227d2f9db5415aa68b0ca9e8bdca93` |
| `diff-check-range.log.txt` | 7783 | `75f150b140b43b2ab13a64ed5a2a9d577e6f24e42a2bc7166e33bcb7aa24a026` |
| `diff-check-staged.log.txt` | 19 | `8e5680e4d18c4179f640333f26697402c972711178c4b996df1ea4c861285ba8` |
| `diff-check-worktree.log.txt` | 61 | `29cf90ed412777c0c3977993220e36550a18c051d0ad2ae8466b0de3eaa3b96d` |
| `freeze-check-final.log.txt` | 216 | `3915f57f89edbc24af1a7c269cfc3275f46238bab20567e3b1232100ebab2edd` |
| `p0-final-1.log.txt` | 573434 | `213b3f26d22d7045a132bec2f13828442c5680b9cc1c791bd5c2cf768a1c0951` |
| `p0-final-2.log.txt` | 573421 | `06ec6aafec211a026d9b987adfc3a043a49a214065b7bf24872ac0d89aa55a87` |
| `p0-final-3.log.txt` | 573436 | `2b78d285fd505650225789800d1e538dddb72b27acf88defd8a6b72f29adfae2` |
| `suite10-final.log.txt` | 1007 | `302d9d05f5eb16b20beb1dc6e5bb147e3b32c897d412dff4daca7c24312d42e2` |
| `suite119-final.log.txt` | 2995 | `802a02c4ff70ceffdaee6cd65f55d93f85b084fc08353110edc0278f810d3f2b` |
| `suite120-final.log.txt` | 2164 | `5ff4d460718a3986b151fdac6f0fcdc32d30b799a30dfc7a786ecf37b2cf5d4a` |
| `suite121-final.log.txt` | 2472 | `7d146a95fc4ab54513c14bae42b178315743776a21090a6c98b473c07ae3a53c` |
| `suite122-final.log.txt` | 4707 | `9b149d29acc80f20a84abd355a11eb07d2489c152b56153d4b434b0ffc269acb` |
| `suite124-final.log.txt` | 4267 | `6f1d0476a6bd4df117b91ae6791cf6114c5ac772cba512b48bbf00834fff5c60` |
| `suite125-final.log.txt` | 1539 | `767933fd273b08bba0e3762695ee6360503e09aa776db7b53de8b4b2c41308c6` |
| `suite126-final.log.txt` | 12306 | `2bb1004697bb0a9e6cf285db618d39c0b4e37461019f8ea7570bea5fc4299cb4` |
| `suite127-final.log.txt` | 13235 | `fe30a55c995d2aafa7efd7bf2aad609133849fa920857839e32913edee9c8e40` |
| `suite128-final.log.txt` | 13405 | `e292ad50df291b5227ca37c02bec159a5952f9f19a09d6d5e1e2513a20aad569` |
| `suite129-final.log.txt` | 7140 | `bd0b9eabc060dc2a6f6b3678f571c1b838c0ae4bf454d6d78370a1644123f4db` |
| `suite130-final.log.txt` | 6715 | `d5ffc23c2a0d1002b112603ae3cb62ced898ecaa975026f38c4fa11951f5712a` |
| `suite131-final.log.txt` | 3739 | `a528ebde56b255eb044739183c46bb2e946562ac16bc831a3dacc414d32d92e5` |
| `suite132-final.log.txt` | 5224 | `45d6edb18b82aef0b2826c0d7bada095573c80622ab63e107ac9ab49f5115de6` |
| `suite133-final.log.txt` | 2602 | `5795a4459c916f64104609b2d2fdfe747060bae31c799c16a3300378030debb2` |
| `suite134-final.log.txt` | 9297 | `ba5f25dc87f91401cb23cb186f19890b5939bd9aba58b332cbc45b564e217f46` |
| `suite135-final.log.txt` | 18554 | `ff03831562bf95faa73b5a93ebd35b41c913cacac66dcd93b18400535e23a2af` |
| `suite136-final.log.txt` | 30593 | `1ff27f55a04d3fd0f5a9d4dfc3abb33d0ceb70fdf8de9f27bd97167982be3d83` |
| `suite137-final.log.txt` | 5430 | `3f79296aee4948e55b86ee2ced862457648fd809b6de508b41932f114fac537d` |
| `suite138-final-bytes.log.txt` | 15935 | `cfffbe68e2e1454a81d6bf70ef7a9e5691e39e6194e46367632f90a8adade8fa` |
| `suite138-final.log.txt` | 15938 | `2df9cdfeab46190db48b50d7e9777613f871c52958c89963a50d9ee049bf47d6` |
| `suite32-final.log.txt` | 3781 | `2ab2a65778629e1e1bcc621b5781af7a44f5c843c49e7e9e0bc57a8ff43b3144` |
| `suite33-final.log.txt` | 4755 | `c6af18222a0f1421b10644ff2d8a604a8a36829cd5e3e3a2128838a4e20fab98` |
| `suite34-final.log.txt` | 1725 | `9156289abac0a1a892c7ef39ffd6209b2657c9cb8c5c3c7a58f5110543031c23` |
| `suite35-final.log.txt` | 1256 | `2dadcc9407e49cb6f82bf3bc605ff69a18c8ad7e0b31536ed4d81860390c3f5a` |
| `suite36-final.log.txt` | 1021 | `e9ec31a0fc6c92a3164d1fd41485a7ad3aebeda046c5179215b10ce09e213532` |
| `suite37-final.log.txt` | 1212 | `6193520a99db1773997bc4768063dbe6158d010dc0e65dfea0e67087555ae69e` |
| `suite38-final.log.txt` | 1396 | `5eee53fde75c668554dec45fb626aa43fcfa36bfb79de17bab74de39603344b1` |
| `suite54-final.log.txt` | 12711 | `4c7119c5312b4e6d51ac7f44b8acffafd633ffa8b08ba99880089eff5fabd534` |
| `suite57-final.log.txt` | 3891 | `eb10b132bb3540e18446d15a6a900a3e50cf4e1d1405b433ffa21a3222de06f7` |
| `suite58-final.log.txt` | 2335 | `6c7864c16a44d76edea737ac94450a3463fc1660e1a1ddd512195c90cf05cd6a` |
| `suite59-final.log.txt` | 1798 | `e3a972fb9c8d5d8a8973c8f143268622518dac554ea8e880e2a776b2b7b1d882` |
| `suite62-final.log.txt` | 1909 | `fa84876e7313da371836a3a1d9ef8bc11efa68acb60b36ff5ef5f9c187f3130e` |
| `suite63-final.log.txt` | 356 | `cc4e3be6ddc3269608e973b5f07009e4d6162678948b7b781949671ff3dccf5a` |
| `suite66-final.log.txt` | 1150 | `e5e7f43d2d38eaf0281cf9d3f558cf9761f6c1da3d671b522ff6c9702b238090` |
| `suite68-final.log.txt` | 604 | `907cdaf056b64e8f6edb7463ae66d7acfc819f27b298e1aadc71af2a682b57db` |
| `suite69-final.log.txt` | 3801 | `7382634a96dbb2a219b7c68ae8cf83469e7d8c0ba712b301d697999a01c40ee3` |
| `suite79-final.log.txt` | 1247 | `c6dfc7e0948a77b3aa97a102e7d93da5b2af8640fe1eb92c958c18ea8a1327e1` |
| `suite80-final.log.txt` | 2034 | `196d50c75f1e70952cff3f585c6b5ba213c7ef322e913ab25b1fd2d6a0841976` |
| `typecheck-apps-final.log.txt` | 250 | `66e1a9d21ce1fc5f519ae0cf92a544cfac007d01656ce330a5836e61d61c88f2` |
| `typecheck-final.log.txt` | 57 | `a4b79a663dece9b740e5e03decaf6e750f473d7608886d2728a620dc9170240d` |
