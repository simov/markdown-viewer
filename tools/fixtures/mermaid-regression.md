# mermaid 回归测试

每条图都标了它走不走 ELK 布局引擎。
**走 ELK 的三种**（flowchart / classDiagram / stateDiagram-v2）是
`d.Math.max is not a function` 的受害者——Firefox 上它们曾经必崩。
剩下四种不经过 ELK，任何时候都正常，用来当对照组。

预期：**8 张 SVG，0 张失败**。

## 1. flowchart TD（走 ELK）

```mermaid
flowchart TD
  A[开始] --> B{判断}
  B -->|是| C[继续]
  B -->|否| D[结束]
```

## 2. flowchart LR + subgraph（走 ELK，布局压力更大）

```mermaid
flowchart LR
  subgraph 前端
    A[页面] --> B[内容脚本]
  end
  subgraph 后台
    C[检测] --> D[注入]
  end
  B --> C
  D --> A
```

## 3. classDiagram（走 ELK）

```mermaid
classDiagram
  class Renderer {
    +render(nodes)
    +theme
  }
  class MermaidRenderer {
    +render(nodes)
  }
  Renderer <|-- MermaidRenderer
```

## 4. stateDiagram-v2（走 ELK）

```mermaid
stateDiagram-v2
  [*] --> 未开始
  未开始 --> 进行中
  进行中 --> 完成
  完成 --> [*]
```

## 5. sequenceDiagram（不经过 ELK）

```mermaid
sequenceDiagram
  用户->>扩展: 打开 .md
  扩展-->>用户: 渲染好的 HTML
```

## 6. pie（不经过 ELK）

```mermaid
pie title 图型占比
  "走 ELK" : 4
  "不走 ELK" : 4
```

## 7. gantt（不经过 ELK）

```mermaid
gantt
  title 计划
  dateFormat YYYY-MM-DD
  section 排查
  定位根因 :a1, 2026-12-01, 2d
  修 GWT     :a2, after a1, 1d
```

## 8. journey（不经过 ELK）

```mermaid
journey
  title 一天
  section 上午
    看日志: 3: 我
    改补丁: 4: 我
```

## 9. 公式（MathJax）

这一节是**专门给 mathjax 用的**：MathJax 4 默认会建一个无障碍（语音/盲文）的
Web Worker，而它在扩展内容脚本里建不起来（`blob:null` + 跨源 `importScripts`），
Firefox 会报 `NetworkError` 并把排版拖住 → 整页白屏。现在已关掉那条路。

下面这些必须排成公式，而不是原样显示 TeX：

行内：$E = mc^2$，还有 $\sum_{i=1}^{n} i = \frac{n(n+1)}{2}$。

块级：

$$
\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

## 正文

这是一段 **加粗** 与 *斜体*，用来确认编译器本身也在工作。
