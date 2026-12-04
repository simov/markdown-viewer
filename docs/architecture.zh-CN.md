# 架构

[English](architecture.md) | **简体中文**

Markdown Viewer 在浏览器原本显示纯文本的地方就地渲染 `.md`。没有服务器、没有后台渲染：
后台只负责判断「这个页面是不是 markdown」、注入内容脚本、把原始字节取回来；
其余一切都在页面的隔离世界里完成。

## 1. 分层

| 层 | 路径 | 运行在 | 职责 |
|---|---|---|---|
| background | `src/background/` | MV3 后台（Chrome 是 service worker，Firefox 是事件页） | 存储、检测、注入、取源码、消息路由 |
| content | `src/content/` | 页面的隔离世界 | 编译器、渲染、功能（prism / mermaid / mathjax / scroll / autoreload） |
| shared | `src/shared/` | 两边都用 | 纯逻辑：存储迁移、主题与编译器规格、目录、锚点、解码、源点匹配、告警块 |
| build | `build/` | 构建期的 Bun | 七个步骤、第三方补丁、打包 |
| ui | `options/`、`popup/`、`_locales/` | 扩展页面 | mithril 写的普通 JS —— **故意不迁 TypeScript** |
| tools | `tools/` | 开发机 | 两个真浏览器 harness，见 `docs/automation.md` |

两条规则防止它烂成一团：

- **`shared/` 必须是纯的。** 不碰 `chrome.*`、不碰 DOM、没有模块级可变状态。
  需要其中任何一样的东西属于 `background/` 或 `content/`。
- **`content/` 不直接碰 `chrome.storage`。** 它通过 `runtime.sendMessage` 向后台要一份
  快照。存储状态**只有一个所有者**。

## 2. 一个页面的生命周期

```
tabs.onUpdated（status: loading | complete）
  └─ background/detect.ts
       源点匹配 → header / path 判定 → file:// 权限检查
       └─ background/inject.ts
            insertCSS（样式先落地，避免闪一下无样式页面）
            executeScript，**一个文件一次调用**，按顺序
            └─ content/main.ts  boot()
                 sendMessage({message:'boot'})  → background/source.ts 取字节
                                                   （BOM → charset 头 → UTF-8）
                 编译                            mdv.compilers[state.compiler]
                 buildHtml(state)                → state.html
                 mdv.state = state               （在 html 之后，绝不之前）
                 mount()                         mithril 渲染进 #_html
                 applyFeatures()                 prism → mermaid → mathjax → scroll → autoreload
                 scroll.reveal()                 #_html: hidden → visible
```

`detect` 在 **`loading` 和 `complete` 两个时机都跑**，因为两个浏览器不一样：
Chrome 的 `injectImmediately` 在 `loading` 时就落到新文档上；Firefox 没有这个东西，
同一时刻调用通常打在**上一个**文档上。Firefox 上真正生效的是 `complete` 那一趟。

## 3. 注入契约

`src/background/inject.ts` 的 `injectionFiles()` 是顺序的唯一事实来源：

| # | 文件 | 何时 |
|---|---|---|
| 1 | `/vendor/compiler-<name>.js` | 只注入选中的那个编译器 |
| 2 | `/vendor/mithril.min.js` | 总是 |
| 3 | `/vendor/prism.min.js` | `content.syntax` |
| 4 | `/vendor/mermaid.min.js` + `/vendor/panzoom.min.js` | `content.mermaid` |
| 5 | `/content/mathjax.js` + `/vendor/mathjax/tex-mml-chtml.js` | `content.mathjax`（配置在库**之前**） |
| 6 | `/content/main.js` | 总是，且最后 |

三条反直觉的性质，每一条在成为规则之前都是一个 bug：

**一个文件一次 `executeScript`。** Firefox 在某个文件抛错时会**丢掉数组里剩下的全部
文件**，而调用照样 resolve。`main.js` 排在最后，所以一个坏的第三方文件就能让整个扩展
变成空操作、控制台一句话都没有。现在坏文件只让它自己的功能失效，而且后台日志会**点名**。

**不带 `injectImmediately`。** Chrome 的文档明说它「不保证注入顺序」。拆成多次调用后，
顺序只能靠 `await` 保证；那个标志省下的几毫秒不值得拿契约去换。

**同一标签页串行去重。** 八次串行往返足够慢，`complete` 那一趟的探测可能在 `main.js`
执行前就跑，于是整份清单被注入第二遍 —— 第二遍会重置 Prism（冲掉按需注入的语言）、
重跑 `content/mathjax.js`（「MathJax 已经加载」）。`Injector` 每个标签页只保留一个
进行中的 promise；`reset(tabId)` 只在**新文档**开始时调用。

## 4. `mdv` 命名空间

`globalThis.mdv` 是唯一的跨 bundle 可变状态（`src/content/namespace.ts`）：

```ts
mdv.compilers[name]   // 编译器 bundle 注册
mdv.features[name]    // 功能模块注册
mdv.state             // 当前文档状态（markdown、html、toc、设置）
mdv.boot              // 进行中的 boot promise —— 跨注入去重
mdv.listening         // 消息监听器已挂 —— 跨注入去重
```

后两个**必须**挂在命名空间上，不能放模块作用域：每次 `executeScript` 都会重新求值整个
bundle，模块级变量跟着重置。第二次 boot 会重新挂载并把页面清空。

`ensureNamespace()` 会**补齐缺失的键**，而不是只在整个对象缺失时才创建 —— 因为编译器
bundle 可能先建好命名空间，`main.js` 后到。

## 5. 构建期补丁

有些第三方 bundle 假定「全局对象就是 `window`」，这在内容脚本里是假的（Firefox 里
`window` 是页面的 Xray 窗口）。四处字面量在构建期被改写，全部走 `applyPatch`，
**模式没命中就让构建失败**：

| 产物 | 改写 | 为什么 |
|---|---|---|
| `mermaid.min.js` | `Function("return this")` → `globalThis` | 扩展 CSP 禁止 `Function()` |
| `mermaid.min.js` | GWT 的 `$wnd` → `globalThis` | Xray 下 `window.Math.max` 是 `undefined` |
| `mermaid.min.js` | 给 lodash 的 `self` 分支加闸 | 同一个 Xray 问题，防御性 |
| `tex-mml-chtml.js` | MathJax 的全局 `oi` → `globalThis` | 配置与 API 会落到两个对象上 → `MathJax.loader.checkVersion is not a function` |

升级这几个库**一定会**让构建失败。这是故意的：这个失败模式**只在 Firefox 出现**，
其他测试都抓不到。

## 6. 消息协议

`src/background/messages.ts` 是唯一的路由。内容脚本 → 后台：`boot`、`source`、`prism`、
`mathjax.inject`。界面 → 后台：`popup`、`popup.*`、`options.*`、`origin.*`、`custom.*`。
每个处理函数都先 `await storage.init()` 再读状态，因为监听器是**同步**注册的，而那一刻
`storage.sync.get()` 还没回来。

## 7. 超时，以及「页面为什么要靠安全阀显示出来」

| 保护 | 值 | 防什么 |
|---|---|---|
| boot 消息 | 5 秒 × 3 次 | 后台永不应答（事件页被回收、fetch 卡住） |
| 单个功能 | 10 秒 | 功能永不 settle |
| MathJax 排版 | 2 秒 | `typesetPromise` 永不 resolve（已知，两个浏览器都是） |
| 显示安全阀 | 700 毫秒 | 整条链比用户的耐心还慢 |

`#_html` 在 CSS 里是 `visibility: hidden`，只有 `scroll.reveal()` 会把它改回 visible，
而 `scroll` 排在渲染类功能**之后**。所以一个功能**挂住**（而不是抛错）会得到**白屏**，
控制台里什么都没有。这就是链上要有超时、以及 `main.ts` 在 700ms 后自己把页面显示出来的
原因：那一刻内容已经在 DOM 里，晚到的图只是继续填进去。

## 8. 加东西的时候改哪儿

| 要加 | 动哪些地方 |
|---|---|
| 一个功能 | `src/content/features/<name>.ts`，在 `namespace` 注册，加进 `FEATURE_ORDER` |
| 一个编译器 | `src/content/compilers/<name>.ts` + `compilerSpecs` + 一个 vendor bundle + `injectionFiles` |
| 一个 content 开关 | `storage.ts` 的 `content` 默认值 + `injectionFiles` + popup 开关 + i18n |
| 一个主题 | `src/shared/theme-specs.ts` + `themes` 构建步骤 |
| 一条消息 | `messages.ts` 里一个 `case` + `tests/background/messages.test.ts` |
| 任何界面文案 | `_locales/en` **和** `_locales/zh_CN` —— 少一份就构建失败 |

## 9. 不变式

破坏其中任何一条，失败都是静默的：

1. `state.html` 必须在 `mdv.state = state` **之前**赋值 —— 否则 `view()` 读到一个没有
   `html` 的 state、返回 `[]`，mithril 会把页面清空。
2. 跨注入状态挂在 `globalThis.mdv` 上，绝不放模块作用域。
3. 一个文件一次 `executeScript`；`injectionFiles()` 里的顺序就是契约。
4. 第三方补丁零命中即构建失败。
5. `reveal()` 是让页面可见的唯一开关 —— 而 700ms 的安全阀是唯一能让「功能挂住」不至于
   变成白屏的东西。
6. `shared/` 不碰 `chrome.*` 与 DOM。
7. 两份 `messages.json` 的键集合一致。
