# TASK-3E-5 日志与证据清单

- 分支：`wip/ui-f03-b4-04-01-dr01-task3e-5-integration-matrix`
- 基线 / 父提交：`599a7ae99ee593073975499b79fed8c9eb020bf1`
- 测试临时目录：`TEMP="C:/Users/Administrator/AppData/Local/Temp"; TMPDIR="$TEMP"; TMP="$TEMP"`
- `*.log` 被 `.gitignore:27` 忽略；本清单保留每个 runId 的字节数与完整 SHA-256。
- 历史失败 (`suite136-red.log`、`suite138-run1..7.log`、`typecheck-final.log`、
  `mutation-probes.txt`、`E04-run1/2.json`、`E08-save.json`/`r2`) 全部原样保留。

## 最终字节门禁摘要

| runId | 退出码 | tests / pass / fail / cancelled / skip / todo | 字节数 | sha256 |
|---|---|---|---|---|
| p0-final2-run1 | 0 | 2536 / 2533 / 0 / 0 / 2 / 1 | 569104 | `d09d0b31baaebeaf0f8616903ec7c51c66f8bcc4580eab719240e40e969747fc` |
| p0-final2-run2 | 0 | 2536 / 2533 / 0 / 0 / 2 / 1 | 569032 | `b213e991edd91bdd8685030eeb7d8bd45c32091625cc53ac25b6bca403fd3408` |
| p0-final2-run3 | 0 | 2536 / 2533 / 0 / 0 / 2 / 1 | 569048 | `47af53528b2fd2d8c5f1abb6c048c989bbcbdfb187680c77d4f7dec20177063f` |

前一组 `p0-final-run1..3` 在 D02-4 测试补 `hadUnsavedChanges` 字段前执行，同样 2536/2533 全绿，保留不删。
Suite 138 最终字节：`suite138-final-b.log`（60/60）。阶段 A 红/绿：
`suite136-red.log`（导入失败）、`suite136-phaseA-green-r2.log`（149/149）。
类型检查中途失败 `typecheck-final.log`（缺少 `hadUnsavedChanges`）已修，见 `typecheck-final-b.log`。
变异首轮 `mutation-probes.txt`（M45 SURVIVED / M47 HANG）与最终 `mutation-probes-final.txt`（8/8 BITTEN）均保留。

## 全部文件指纹

| 文件 | 字节数 | sha256 |
|---|---:|---|
| `build-for-browser.log` | 874 | `b8c9575aab491b4937cf654feaa77991b8a03752632e295d1f47ccdb3ec44a54` |
| `build-shell-final-b.log` | 874 | `b52258ad90fee4c50aa90aff0fb35c65793ae38aa69e84e6e3e50901c4f5dd9d` |
| `build-shell-final.log` | 874 | `d29dcbac776c31f623892b9ab98ce9b94d2dfa235b04975502860a31d925223b` |
| `diff-check-final-b.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `diff-check-final.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `E01-run1.json` | 9585 | `d287272e0c55ddac8b4232aec1de022e88f7d240056958cbb9e2231178b45fa6` |
| `E02-run1.json` | 9500 | `1c0720fe621a9e68537aaa3aa0d67a353d327d4a3fc8baa1b99bf90bcc8d648f` |
| `E03-run1.json` | 10325 | `37af42d8a4c532d9f40c8870bd812141c7113bedaf964402b95e3f95123a1abb` |
| `E04-run1.json` | 9584 | `0958cd5c0a5d2d21c65660d1c1b0fd300753fc0b6a3b88123fa6cd3c6b933867` |
| `E04-run2.json` | 9617 | `ee83055d4d9b400ff1dba455e1467487eeb5da6a80977b951461b70e3c5ce441` |
| `E04-run3.json` | 9619 | `0fa7f7b522e80bce815b502609e2b758f8221568d16552b3856ced6ca5dc84c3` |
| `E05-run1.json` | 9170 | `414393564de463f951fe24d43320741377b81e4199e3f2970ebf4a3a22f51363` |
| `E06-run1.json` | 5303 | `111ac969e46eb246b5abdb36c60a5bf62ffd1fb94794859d7e1d6914c58da62f` |
| `E07-run1.json` | 9201 | `68100ea8bfc330412a49d3db16cc1b0b379987e8ced954ef981bc7754b3a8623` |
| `E08-run1.json` | 7807 | `ad1a5432048f081b474457b8acadace00f3036711c917b78464fd5f93b4d6635` |
| `E08-save-body.txt` | 82 | `615192def3dc10061a4337d1d43411740eff52ca74229a381c72c8cc7f5a684e` |
| `E08-save-r2.json` | 8607 | `8e4945c2b7fe0ba6b0c9a6ed25009117e012e269684a911ef65bf4377ac036d0` |
| `E08-save-r3.json` | 8543 | `e52b80d4cdc5e4c7a67ab646b7810152c33097a15007eb2e04bbeb6f160ff3ae` |
| `E08-save.json` | 7829 | `bed22f545def23a1c6a645292af280ee7627f019df62bda813e5b5e44418d7fa` |
| `frozen-check.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `mutation-probes-final.txt` | 1992 | `fce0f9e75fcbe441a112cefe0f4595b9405ef0dd27d7018a90d58fb941676f50` |
| `mutation-probes-r2.txt` | 1992 | `fce0f9e75fcbe441a112cefe0f4595b9405ef0dd27d7018a90d58fb941676f50` |
| `mutation-probes.txt` | 1754 | `3e17470e7b7fb57f91f749fbd1b15448697f6e0e681e26591b15f23550c0248a` |
| `p0-final-run1.log` | 569043 | `ecbf4caaada329a9ac101578546d589b909fee0df8b72532d46fea54873715f4` |
| `p0-final-run2.log` | 569087 | `74a2e934c49366d0ca99033c5f645893630f124692c549f1e4afcfbd642a043c` |
| `p0-final-run3.log` | 569065 | `e3afdd50c8d4d05643ea40fdfa52f1903796127f09381015497f4217eb8b3565` |
| `p0-final2-run1.log` | 569104 | `d09d0b31baaebeaf0f8616903ec7c51c66f8bcc4580eab719240e40e969747fc` |
| `p0-final2-run2.log` | 569032 | `b213e991edd91bdd8685030eeb7d8bd45c32091625cc53ac25b6bca403fd3408` |
| `p0-final2-run3.log` | 569048 | `47af53528b2fd2d8c5f1abb6c048c989bbcbdfb187680c77d4f7dec20177063f` |
| `probes.py` | 5580 | `06f68bc8f97ef6f8cbb5bae13b5e6c02de0515614a027c8515256bb457dcf438` |
| `suite-10-final.log` | 1006 | `f5b60a63c450d1031f3bc3ca769c09ac553d0d5d4f4a5060d004bf992b808d1c` |
| `suite-103-final.log` | 5024 | `df9fe423454155ddeaf5b1530da8a359040f1c99b8cfd99893005e67608e01f8` |
| `suite-108-final.log` | 5146 | `f8a2d624e62a039b24c4216411f71fcd499d92a8f49733c8d976c766863ec168` |
| `suite-109-final.log` | 7643 | `aba0b3ea5e44064be3e03e4655feb70cccc2f089270ef11c8ee7dc9070ef9bfe` |
| `suite-110-final.log` | 9864 | `7384355fb7500b86c372a6da19a4daaf7f17a50491db5dc310af3975a2e0f73f` |
| `suite-119-final.log` | 2995 | `7f4d59cfa31d63f4bd2a039ccbd7cc9a4553d0a68c1f5163651ce4dcc8a218c8` |
| `suite-120-final.log` | 2163 | `b54970a3b3a5ddc100ace205fb69dc24a2295e13676e76ba37b6ea7a0617e4dd` |
| `suite-124-final.log` | 4265 | `5a31f27b325f3b71613f3385f9ea80496e503df76d3740c991ec23c5b050eb19` |
| `suite-125-final.log` | 1535 | `c307f93e9d1c0ae2609e00ec03b4437dd0ef0acf6bafe573f0163d559f3252aa` |
| `suite-126-final.log` | 12307 | `6304c27718e7f3704480f5669e504a7ee7e2e1caec0a922ea3fcee41fa651139` |
| `suite-127-final.log` | 13236 | `375e1814b8d5115f5f3dfc800dcf069c3b391c40b3fb68f01725570e05a2bc6c` |
| `suite-128-final.log` | 13404 | `209956adb73f7eb5ba802570172228703327606d7232d246f2da1a381f9b29d4` |
| `suite-129-final.log` | 7137 | `fa7c7854e76bf160d6d87a69e67a48df6ad6d0a449aa6a123ce01a6a2cbda0a0` |
| `suite-130-final.log` | 6717 | `dc576875c1070a75e4f960c2ad75f40b2f7b7523ad5ff88266b9042f6427618c` |
| `suite-131-final.log` | 3741 | `d2fd9ff3306fcb4b20d24b83512d82b9fd25a7b52bdd90de9d41fed4cc61863d` |
| `suite-132-final.log` | 5226 | `767fbf4fdffe59e7ab2703d31c8533e61a524fd9d0bc7c7146b07bd7524f43f4` |
| `suite-133-final.log` | 2601 | `98b67533134dee59948e48475aacdb4b5448f8668aaa4ec5228ac4e7e8ba0568` |
| `suite-134-final.log` | 9294 | `1c62408e8b1e7b44f154dc04512dac9b6fb17edb78b51490fbf4d259397b3f56` |
| `suite-135-final.log` | 18555 | `9a47aad5db952dad9449824729646b8a38758cc268e2a000e63772cd3906aff9` |
| `suite-136-final.log` | 30606 | `df03c2826a2d18823c79a521d166876f8831e9a89f090c314b8576b5fb434106` |
| `suite-137-final.log` | 5426 | `ffccf37e607fced2c875fc6a1b6d5db31b0e45714d4d2e1dfe186e0672a16695` |
| `suite-138-final.log` | 11602 | `197d88ca27218440baf8f3d0d6aaafaa92adb700ac1c9dc700e566b42fe182cf` |
| `suite-33-final.log` | 4752 | `4b3f01ed0ad487b8f8862c42957856e9948a1115002016087d479fea94087a25` |
| `suite-37-final.log` | 1210 | `bc35b48d354ee6c8602c9162310b9746e15b26af2ef3a62f3f0dd2bead0a39b8` |
| `suite-54-final.log` | 12711 | `6846bda31c43154b95104ae5c3ba132bade07125ea58e6564c8e949d47990793` |
| `suite-57-final.log` | 3894 | `76b3fa6c0047812372c0e3dedefc0f6f1bd80e4349c6224d993c76af4075cc39` |
| `suite-58-final.log` | 2333 | `604e738e5298a6d2202793c42a70be07cba5590b39bb413e19a9adb82c2edc1c` |
| `suite-59-final.log` | 1796 | `7e5f7ac81bc0d30b95f8c36649a65807202de0047169b42fb636f2663593cf9a` |
| `suite-66-final.log` | 1149 | `74400b59ab06e1c309edb7a6def4eb6c44d61ceafe3e6ed46d8922df72c9abf7` |
| `suite-68-final.log` | 605 | `b48d9beb1283e1f411d267268952538cfecae735e416e0b410dce4281c123625` |
| `suite-78-final.log` | 1865 | `6c4d4ee0c6d522d0a6b796ea863f288cdced70f7ac1b6ab2776f636dedbd6646` |
| `suite-79-final.log` | 1246 | `bbe8d4a8d527da5f881fed72b7df9e18bfc91c3ffc561bd92d83689474e90422` |
| `suite-80-final.log` | 2033 | `36c0f1ebe022d01a16a3d33e69cb5195ba6ac8d895c350ffd6cb0897b709e703` |
| `suite136-phaseA-green-r2.log` | 30602 | `aeaed35a8b411d3268bfeab71b8f2107ab2fa1872afea44a006881617c31a14d` |
| `suite136-phaseA-green.log` | 32168 | `b01cda3350eb4539bf746d658a42bdf25d670380a4dd354520dd51ed09fe19cb` |
| `suite136-red.log` | 1167 | `2876c7f9566ac36b14325186496684f8fd1290a130a0d42cedf215727793c650` |
| `suite138-final-b.log` | 11605 | `d007ccad8e4b200f60f0dc79e9420e5ac5102c3b295cbab8de96eac36bb11de0` |
| `suite138-run1.log` | 44201 | `c62db7a1864fed918da39afb2991b83c6698d8cb7cf132a81baa4097d25986e7` |
| `suite138-run2.log` | 28373 | `6ab0d12b81dc19913aedf1a6c678dabfc49acb1926f427814d5c9a0cd5fb71ce` |
| `suite138-run3.log` | 28317 | `b3449cff2ca1798acf456e673be99e004d7b899974484506edbf47f8887676a1` |
| `suite138-run4.log` | 17452 | `8626818ec99e739675c029b268badfe40467364efc6f810ecf080ad8a3bae344` |
| `suite138-run5.log` | 11208 | `5d7d159e7b16205366b58d1709f792a4e76aceba81db5ecb76dfadc286e7d684` |
| `suite138-run6.log` | 11206 | `a8858339ac58c64590c4caf04059dd58c14c8c70eba3de15c1506e1b10255278` |
| `suite138-run7.log` | 12364 | `307398de2cc0ef94a12af693470dc4e4930fbae404d61be71c0658bb9bc6f582` |
| `suite138-run8.log` | 11601 | `87edf0bf6d091f846118d2a6ede868624ffebd296edcfbe228d06eee3c74cb27` |
| `typecheck-apps-final-b.log` | 250 | `66e1a9d21ce1fc5f519ae0cf92a544cfac007d01656ce330a5836e61d61c88f2` |
| `typecheck-apps-final.log` | 250 | `66e1a9d21ce1fc5f519ae0cf92a544cfac007d01656ce330a5836e61d61c88f2` |
| `typecheck-final-b.log` | 57 | `a4b79a663dece9b740e5e03decaf6e750f473d7608886d2728a620dc9170240d` |
| `typecheck-final.log` | 273 | `b131d6cb987f037fc80660fe9c3e118c1b56c118e192703035199706a74399a5` |
| `typecheck-mid-r2.log` | 3091 | `fc8b4284b2799cc3abcff1100905855fddfe3b759fe419f822d3efec6bd2b5bf` |
| `typecheck-mid-r3.log` | 57 | `a4b79a663dece9b740e5e03decaf6e750f473d7608886d2728a620dc9170240d` |
| `typecheck-mid.log` | 8060 | `5043b7686023566e7113392a1bb6e599eb6eeb83221508272c5a405be20acea8` |
