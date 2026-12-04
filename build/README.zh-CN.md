# 构建

[English](README.md) | **简体中文**

整个扩展的构建是一条 **Bun** 流水线，入口是 `build/build.ts`。

旧的 npm 流水线（`build/*/build.sh` + `build/*/package.json` + `build/package.sh`，
每个目录各自 `npm ci` 一次、用 rollup / terser / node-sass / csso-cli 打包）
已经全部删除。现在的构建只有一份依赖清单、一条命令。

## 环境要求

- **Bun >= 1.4**（`bun --version`）
- **git** —— `themes` 步骤要从 GitHub 克隆 cleanrmd 的主题源

不需要 node、npm、rollup、webpack、terser、node-sass、csso-cli，也不需要系统里的
`zip` 命令——归档由 `build/lib/zip.ts` 打：**优先用 `7za`**（`Bun.which('7za')` 找），
找不到才回退到 `fflate`，回退时会打一条警告（**不静默**）。

## 依赖

```bash
bun install
```

所有依赖都写在**仓库根的 `package.json`** 里，每个都钉了**精确版本**（不带 `^`
也不带 `~`）。`package.json` 里没有的依赖，构建就会失败——不会偷偷去装。

## 构建

```bash
bun run build chrome    # 只构建 Chrome
bun run build firefox   # 只构建 Firefox
bun run build all       # 两个都构建
```

目标只能是 `chrome`、`firefox`、`all` 三个之一，别的一律退出码 1。

### 构建步骤

`build/build.ts` 按固定顺序跑七步，**任何一步失败，整个构建就失败**（退出码非零）——
构建**开头**会清空上一轮的产物，所以不会留下上一轮的残渣冒充本轮产物；
但**已经跑完的那几步的产物会留在 `dist/<browser>/` 里**（只有 zip 会被 `REQUIRED` 检查挡住），
所以**别拿一次失败的构建目录去装**——退出码才是判断依据：

| 步骤 | 做什么 | 产出（除 `package` 外都在 `dist/<browser>/` 下） |
|---|---|---|
| `vendor` | 拷第三方产物并打补丁（见下） | `vendor/` |
| `manifest` | 校验 `manifest.<browser>.json`，拷进产物 | `manifest.json` |
| `themes` | 拉 cleanrmd 主题源，压缩并打补丁 | `themes/*.css` |
| `content` | 打包内容脚本（`main.js` 与 `mathjax.js` 两个 bundle），拷静态资源 | `content/` |
| `background` | 打包 MV3 后台（单个 ESM） | `background/index.js` |
| `ui` | 编译 MDC（dart-sass → lightningcss） | `vendor/mdc.min.css`、`vendor/mdc.min.js` |
| `package` | 拷静态资源（`icons/`、`_locales/`、`options/`、`popup/`、`LICENSE`），打 zip | `markdown-viewer-<browser>.zip` |

### 补丁一律「零命中即失败」

第三方产物需要在构建期改写。改写全部走 `build/lib/patch.ts` 的
`applyPatch` / `applyPatchAll`：**模式一次都没命中就抛错**，构建失败。

旧流水线用的是 `String.prototype.replace`——上游一改写法，补丁就静默失效，
产物里留着一份半修不修的 CSS，还没人看得出来。现在不会了：改不动就 loudly 地失败。

目前 `vendor` 步骤有四处补丁，**每一处修的都是「只在扩展里才会坏」的东西**：

| 产物 | 补丁 | 为什么 |
|---|---|---|
| `mermaid.min.js` | `Function("return this")` → `(() => globalThis)` | 扩展的 CSP 禁止 `Function()` 构造器 |
| `mermaid.min.js` | GWT 的 `$wnd` → `globalThis` | Firefox 内容脚本里 `window` 是页面的 Xray 窗口，`window.Math.max` 是 `undefined` |
| `mermaid.min.js` | 给 lodash 的 `self` 分支加一道闸 | 同一个 Xray 问题，防御性 |
| `tex-mml-chtml.js` | MathJax 的全局对象 `oi` → `globalThis` | 同一个 Xray 问题：配置与 API 会落到两个不同的对象上 |

**升级这几个库一定会让构建失败。** 这是故意的——字面量必须人工重新核对，
因为这个失败模式**只在 Firefox 上出现**，其他测试都抓不到。

## 产物位置

| 东西 | 位置 |
|---|---|
| 解包即可安装的扩展 | `dist/<browser>/` |
| 归档 | 仓库根的 `markdown-viewer-<browser>.zip` |
| 上一轮的产物 | 每次构建开头会被清掉（`dist/<browser>/` 与根目录的 zip） |

装扩展：`chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→
选 `dist/chrome/`。

`dist/` 与 `*.zip` 都是 git-ignored 的构建产物，不要提交，也不要手工编辑。

## 测试与类型检查

```bash
bun test              # 全部测试
bun run typecheck     # tsc --noEmit
```

测试在 `tests/` 下，分七组：`background/`、`build/`、`compilers/`、`content/`、
`renderers/`、`shared/`、`ui/`。测试不需要 DOM，也不需要 chrome API——要 chrome API
的地方用 `tests/background/fake-chrome.ts` 里的假实现。

## 端到端冒烟（可选）

```bash
bun run build all          # 先出包——两个 harness 都加载 dist/<browser>/
bun run tools/smoke.ts chrome
bun run tools/ff-bidi.ts   # 真 Firefox（WebDriver BiDi）
```

`tools/` 下是**独立的开发脚本**：用真浏览器装上打好的扩展，打开真的 `.md`，
看它是不是真的渲染出来了。它们**不是**扩展的一部分、**不是**测试文件，
构建与 `bun test` 都不会碰它们，也替代不了人工验收。

为什么需要、怎么跑、有哪些坑见 [`docs/automation.md`](../docs/automation.md)；
还需要人眼确认的清单见 [`docs/manual-testing.md`](../docs/manual-testing.md)。

## 目录

```
build/
├── build.ts      入口：bun run build chrome|firefox|all
├── lib/          构建期工具（断言、打包、i18n 校验、补丁、路径、归档）
├── steps/        七个构建步骤
└── README.md     英文主文档（本文件的中文版是 README.zh-CN.md）
```
