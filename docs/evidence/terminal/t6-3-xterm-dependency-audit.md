# T6-3 xterm 依赖许可、完整性与审计记录（安装前）

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`2ad7d686`（`docs/evidence/terminal/t6-3-xterm-core-plan.md`，先于依赖与代码）
依据：`t6-0-implementation-pre.md` §7.4、`t6-3-xterm-core-plan.md` §2.1。
状态：**安装前记录已固定；仅新增 `@xterm/xterm@5.5.0` 与 `@xterm/addon-fit@0.10.0`，不带 `^`/`~`。**

## 1. 固定版本与注册表元数据（`npm view`，2026-12-23）

| 包 | 版本 | 许可 | 文件数 | 解包大小 | shasum (SHA-1) | SRI integrity |
| --- | --- | --- | --- | --- | --- | --- |
| `@xterm/xterm` | `5.5.0` | MIT | 106 | 2,400,898 B | `275fb8f6e14afa6e8a0c05d4ebc94523ff775396` | `sha512-hqJHYaQb5OptNunnyAnkHyM8aCjZ1MEIDTQu1iIbbTD/xops91NB5yq1ZK/dC2JDbVWtF23zUtl9JE2NqwT87A==` |
| `@xterm/addon-fit` | `0.10.0` | MIT | 7 | 13,516 B | `bebf87fadd74e3af30fdcdeef47030e2592c6f55` | `sha512-UFYkDm4HUahf2lnEyHvio51TNGiLK66mqP2JoATy7hRZeXaGMRDr00JiSF7m63vR5WKATF605yEggJKsw0JpMQ==` |

- 注册表：`https://mirrors.cloud.tencent.com/npm/`（环境 npm 配置）；tarball：
  - `https://mirrors.cloud.tencent.com/npm/@xterm/xterm/-/xterm-5.5.0.tgz`
  - `https://mirrors.cloud.tencent.com/npm/@xterm/addon-fit/-/addon-fit-0.10.0.tgz`
- `@xterm/xterm@5.5.0` 无 `dependencies`；`@xterm/addon-fit@0.10.0` 仅 `peerDependencies: { "@xterm/xterm": "^5.0.0" }`，由精确固定 `5.5.0` 满足；不引入其他传递运行时依赖。
- 允许使用的版本范围被锁文件与精确依赖固定，不使用浮动版本；不引入 `@xterm/addon-web-links`、`@xterm/addon-clipboard`、`@xterm/addon-search` 等附加组件。

## 2. 安装前审计（`apps/terminal`，运行时依赖）

```
npm audit --prefix apps/terminal --omit=dev
found 0 vulnerabilities
```

## 3. 安装后复核（2026-12-23，`npm install --prefix apps/terminal --save-exact @xterm/xterm@5.5.0 @xterm/addon-fit@0.10.0`）

- `apps/terminal/package.json`：`"@xterm/addon-fit": "0.10.0"`、`"@xterm/xterm": "5.5.0"`（精确，无 `^`/`~`）。
- `apps/terminal/package-lock.json` 新增且仅新增两个包条目（diff 16 行）；`resolved`/`version`/`integrity`：
  - `node_modules/@xterm/xterm`：`5.5.0`，`sha512-hqJHYaQb5OptNunnyAnkHyM8aCjZ1MEIDTQu1iIbbTD/xops91NB5yq1ZK/dC2JDbVWtF23zUtl9JE2NqwT87A==`（与安装前 SRI 一致）；
  - `node_modules/@xterm/addon-fit`：`0.10.0`，`sha512-UFYkDm4HUahf2lnEyHvio51TNGiLK66mqP2JoATy7hRZeXaGMRDr00JiSF7m63vR5WKATF605yEggJKsw0JpMQ==`（与安装前 SRI 一致）；`peerDependencies: {"@xterm/xterm": "^5.0.0"}` 由 `5.5.0` 满足。
- 实际安装包元数据：`@xterm/xterm` `5.5.0` MIT、无 dependencies；`@xterm/addon-fit` `0.10.0` MIT、仅 peer。安装顶层文件：
  - `@xterm/xterm`: `LICENSE`、`README.md`、`css/xterm.css`、`lib/xterm.js`、`lib/xterm.js.map`、`src/`、`typings/`、`package.json`；
  - `@xterm/addon-fit`: `LICENSE`、`README.md`、`lib/addon-fit.js`、`lib/addon-fit.js.map`、`src/`、`typings/`、`package.json`。
- 安装后审计：`npm audit --prefix apps/terminal --omit=dev` → `found 0 vulnerabilities`。
- 未新增其他运行时依赖；未引入 WebLinks/Clipboard/Search 附加组件。

## 4. 工程交接注记（后续维护/接手用）

### 4.1 当前锁定事实

- `apps/terminal/package.json`：`@xterm/xterm` 固定 `5.5.0`、`@xterm/addon-fit` 固定 `0.10.0`（无 `^`/`~`）；`apps/terminal/package-lock.json` 中的 `version`/`resolved`/`integrity` 与上表 SRI 一致。
- 根 `package.json` 固定 `node-pty@1.1.0`（T6-2 起作为运行时依赖；原生启动器另由 `tools/build-terminal-launcher-native.mjs` 构建）。
- 实际安装检查：`node -e` 读取两个包 `package.json` 的 `version`/`license`/`dependencies`/`peerDependencies`；安装后 `npm audit --prefix apps/terminal --omit=dev` 输出 `found 0 vulnerabilities`。

### 4.2 复现审计命令

```bash
npm view @xterm/xterm@5.5.0 name version license dist.integrity dist.tarball dependencies peerDependencies --json
npm view @xterm/addon-fit@0.10.0 name version license dist.integrity dist.tarball dependencies peerDependencies --json
npm audit --prefix apps/terminal --omit=dev
node -e "const p=require('./apps/terminal/package-lock.json'); for(const [k,v] of Object.entries(p.packages)) if(k.includes('xterm')) console.log(k,v.version,v.integrity,v.license)"
```

### 4.3 后续新增/升级依赖流程（T7-2 起默认不新增依赖）

1. 先写审计记录（安装前 `npm view` 许可/完整性/依赖与 `npm audit` 输出），提交 git；
2. 用固定版本安装（`--save-exact`，禁用 `^`/`~`），提交 `package.json` 与 `package-lock.json`；
3. 安装后核对锁文件 SRI 与安装目录文件清单，重跑 `npm audit`；必要时更新 `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` 的依赖断言（检查固定版本、无额外运行时依赖、无远程资源）；
4. 不引入 UI 框架/图标包/CDN 字体/远程脚本；不加入 WebLinks/Clipboard/Search 等 xterm 附件。
