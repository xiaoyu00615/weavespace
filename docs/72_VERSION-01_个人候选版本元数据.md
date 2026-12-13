# VERSION-01 · 个人候选版本元数据

本轮暂用 `0.1.5-rc.1` 标识下一次滚动个人候选，基于 IMAGE-COMPAT-02B 固定父提交 `3d100a85c5c9b5b4a769a7103c0f7d65313f389a`。V0.1.4 冻结候选仍为 7a79ab11eccb7c612bc7d8cf6ff74809b0dca210；不因本次元数据更新而移动它。当前仅研发分支，非已交付 V0.1.5。

根包、Shell、Host 与两份锁文件的顶层及根包版本统一；依赖版本、resolved、integrity 均保持原样。插件 manifest、SDK/API 版本、协议与持久化 schema、发布控制器、批准门禁不改。新增专项契约与跨平台 npm ci、类型检查、构建及启动器回归。父提交图片原生、真实浏览器门禁及本提交元数据 CI 均通过后方可另行冻结下一个人候选。WebP 正向解码尚未证实，缺少 codec 时不宣称支持。

DSH executionEnabled=false；main、preview/stable、tag、Release 均不动。最终交付文档待验收结果确认后再更新。
