# Codex 主题（皮肤）编写参考

一个主题就是一个目录：

```
<theme-name>/
  skin.css    # 必需 — 注入为 <style>（CSP 允许 unsafe-inline，随便写）
  skin.js     # 可选 — 注入为 <script>，脚本 sha256 会被自动加进 CSP
  assets/     # 可选 — 图片；在 CSS 中用 url("asset:文件名.png") 引用，应用时自动内联为 data: URI
  meta.json   # 可选 — { "name": "...", "description": "..." }
```

用户自定义主题放 `~/.codex/skins/themes/<name>/`（与内置主题同名时优先生效）。

## 核心机制：覆盖语义 Design Token

Codex UI 是 Tailwind v4，所有颜色都走语义 token，定义在 `.electron-light` / `.electron-dark`
两个 html class 上。主题用更高优先级选择器同时覆盖两种模式，即可无视系统深浅色统一观感：

```css
:root.electron-light, :root.electron-dark {
  color-scheme: light !important;            /* 主题整体是亮色就写 light，暗色写 dark */
  --color-background-surface: #fff2f8 !important;   /* 主窗口画布 */
  ...
}
```

> ⚠️ **每条 token 声明都必须加 `!important`**：App 运行时会把主题 token 以内联样式
> 写到 `documentElement` 上，内联样式优先级高于任何普通选择器，只有 `!important`
> 能覆盖（实测：不加则主画布/文字颜色完全不生效）。`body` 背景、侧边栏背景同理建议加。

### 完整 token 清单（按重要性排序）

**表面（背景）**
- `--color-background-surface` — 主画布背景（影响最大）
- `--color-background-surface-under` — 画布下层
- `--color-background-editor-opaque` — 编辑器/代码区
- `--color-background-elevated-primary` / `-opaque` — 卡片、弹层（primary 带透明度）
- `--color-background-elevated-secondary` / `-opaque` — 次级卡片、hover 行

**文字**
- `--color-text-foreground` / `-secondary` / `-tertiary` — 正文三级
- `--color-text-accent` / `--color-text-on-accent` — 强调文字 / 强调底上的文字
- `--color-text-button-primary` / `-secondary` / `-tertiary`
- `--color-text-success` / `-warning` / `-error`

**图标**：`--color-icon-primary` / `-secondary` / `-tertiary` / `-accent` / `-success` / `-warning` / `-error`

**按钮**：`--color-background-button-{primary,secondary,tertiary}` 及 `-hover` / `-active` / `-inactive` 变体

**强调/状态背景**：`--color-background-accent`（+`-hover`/`-active`）、`--color-background-status-{success,warning,error}`、`--color-background-danger-active`

**边框**：`--color-border` / `-heavy` / `-light` / `-focus` / `-warning` / `-error`

**彩色点缀**：`--color-accent-{red,blue,yellow,orange,green,purple}`

**内置终端 ANSI**：`--vscode-terminal-ansi{Black,Red,Green,...,BrightWhite}`

**diff 装饰**：`--color-decoration-{added,modified,deleted,unchanged}`、`--color-editor-{added,deleted}`

### 第二族 token：`--color-token-*`（必须一起覆盖）

输入框（composer）、下拉菜单、列表 hover、内嵌编辑器走的是 ChatGPT 风格的
`--color-token-*` 变量（桥接自 `--vscode-*`，App 运行时以内联样式注入，所以同样必须
`!important`）。**只覆盖第一族会出现"输入框还是旧配色"的问题**。最少覆盖这组：

`--color-token-{main-surface-primary,main-surface-secondary,bg-primary,bg-secondary,bg-tertiary,side-bar-background,dropdown-background,dropdown-foreground,input-background,foreground,text-primary,text-secondary,text-tertiary,description-foreground,border,border-default,border-heavy,border-light,list-hover-background,editor-background,editor-foreground}`

（照抄任一内置主题末尾的 "vscode-token bridge" 块换色即可。）

## 稳定的结构选择器（实测 26.7xx 版本）

- `body` — 整窗背景（用 `!important` 盖 token 底色，可放渐变/图片）
- `aside.app-shell-left-panel` — 左侧边栏（有独立背景，必须单独覆盖）
- `html.electron-dark` / `html.electron-light` — 当前深浅色模式
- `html.skin-<主题名>` — 有 skin.js 时自动加的 class
- `#root` — React 根节点
- `::-webkit-scrollbar-thumb` — 滚动条

UI 大量使用 hash 过的 Tailwind class，**不要**依赖具体 class 名（版本更新即失效）；
装饰层建议用 `body::before` / `body::after`（fixed 定位 + `pointer-events: none`）
或由 skin.js 注入元素。

## CSP 约束（写主题必读）

注入页面的 CSP 决定了资源怎么引用：

| 资源 | 允许 | 写法 |
|---|---|---|
| CSS | 内联任意 | 直接写 skin.css |
| 图片 | `data:`、`https:`、`app:` | 小图用 `asset:` 内联；也可直接引 https URL（离线会挂） |
| 字体 | 仅 `self` 和 `data:` | 用系统字体，或 data: URI 内联字体 |
| JS | 内联需 sha256（工具自动处理） | 写 skin.js 即可，**不能**引外部 js |
| 网络请求 | 白名单外全禁 | skin.js 里不要 fetch 外部资源 |

## skin.js 约定

- 自动包裹在 `DOMContentLoaded` + try/catch 中，直接写 DOM 操作即可
- 包裹层会先执行 `document.documentElement.classList.add("skin-<name>")`
- 保持轻量：动画尽量交给 CSS；元素加 `pointer-events: none`，z-index 用 2147483000+
- 尊重 `prefers-reduced-motion`

## 设计建议

1. 先定 3 个锚点色：画布底色、强调色、正文色，再按透明度派生其余 token
2. 亮色主题:三级文字用同一色相加 `b3`/`80` 透明度后缀（hex8）
3. 背景放 `body` 上（渐变即可有高级感），卡片用带透明度的 elevated token 让底色透出来
4. 侧边栏用半透明 + `backdrop-filter: blur()`，和主画布区分层次
5. 装饰元素（飘落物、角标）宁少勿多，opacity 控制在 0.3–0.8
