# Codex 主题（皮肤）编写参考

一个主题就是一个目录：

```
<theme-name>/
  skin.css    # 必需 — 注入为 <style>（CSP 允许 unsafe-inline，随便写）
  skin.js     # 可选 — 在页面里执行，用 CodexSkin API 挂载沉浸式 DOM（hero/品牌/贴纸）
  assets/     # 可选 — 图片素材；用 url("asset:x.svg") 或 CodexSkin.asset("x.svg") 引用，
              #        自动内联为 data URI（绕过 CSP，离线可用）。优先手写 SVG。
  meta.json   # 可选 — { "name": "...", "description": "..." }
```

用户自定义主题放 `~/.codex/skins/themes/<name>/`（与内置主题同名时优先生效）。

> **注入方式（无损）**：主题由常驻守护进程通过 CDP 注入，**不改 app.asar、不破坏签名**。
> skin.js 在页面里运行、自愈、可实时切换。`grand-line` 是完整的沉浸式范例，照着改最快。

## 两个层次：配色 vs 沉浸式全皮肤

- **配色**（sakura/portal/…）：只覆盖 design token，UI 变色。
- **沉浸式**（grand-line）：在配色之上，用 SVG 素材 + `CodexSkin` 挂载 **海报 hero banner、
  背景插画、顶部品牌标识、限定徽章、吉祥物/贴纸** —— 这才是用户想要的"全主题皮肤"沉浸感。
  用户说"海贼王/某明星/某 IP 风"时，做沉浸式；用**原创风格化 SVG** 再现氛围，别用版权素材。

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
- `main.main-surface` / `.app-shell-main-content-frame` — 主内容区
- `.heading-xl` — 首页空状态大标题（"我们应该在…构建什么"）；hero banner 挂它上方
- `.composer-surface-chrome` — 输入框外壳
- `html.electron-dark` / `html.electron-light` — 当前深浅色模式
- `html[data-codex-skin="<名>"]` — 注入时自动加的属性
- `::-webkit-scrollbar-thumb` — 滚动条

UI 大量使用 hash 过的 Tailwind class，**不要**依赖具体 class 名（版本更新即失效）；
装饰层用 `body::before/::after`（fixed + `pointer-events:none`）或 `CodexSkin` 挂载。

## 沉浸式：`CodexSkin` API（在 skin.js 里可用）

skin.js 在页面里执行，拿到全局 `CodexSkin`。所有挂载都是**幂等 + 自愈**的（守护进程每秒
tick 一次，React 把节点删了会自动补回），所以直接声明式挂载即可，不用自己管生命周期：

```js
// 海报 hero banner —— 自动落在首页大标题上方（无标题时落主内容区顶部）
CodexSkin.hero(`<div class="cs-hero">…</div>`);

// 顶部中央品牌标识（标题栏）
CodexSkin.brand(`<div class="cs-brand">GRAND LINE</div>`);

// 固定装饰（角标/吉祥物/徽章），id 唯一
CodexSkin.sticker('compass', `<div class="cs-compass"></div>`);

// 取内联后的素材 data URI（也可在 CSS 里用 url("asset:x.svg")）
const uri = CodexSkin.asset('hero.svg');

// 低层通用挂载：自定义锚点
CodexSkin.mount({ id:'x', parent:()=>document.querySelector('…'), prepend:true, html:'<div>…</div>' });
```

沉浸式配方（对应用户想要的"全皮肤"感）：
1. **hero 海报**：`CodexSkin.hero()` 挂一个 `.cs-hero`，CSS 里 `background: url("asset:hero.svg") cover`，
   叠一层暗角 scrim + 品牌大字 + 副文案 + 圆形"限定"徽章（照抄 grand-line）。
2. **全窗背景插画**（最出沉浸感的一招，见 grand-line 的骷髅旗蒙太奇）：
   ```js
   CodexSkin.sticker('backdrop', '<div class="my-backdrop"></div>');
   ```
   ```css
   .my-backdrop { position: fixed; inset: 0; z-index: 0; pointer-events: none;
     background: url("asset:art.svg") center / cover no-repeat; opacity: .16; }
   ```
   fixed + z-index 0 会画在普通内容之上，靠低 opacity（0.12–0.2）保证可读性——正是
   "全窗水印插画"的观感。同时把 `--color-background-surface` 等表面调成半透明
   （如 `#eaf6ffb8`）让层次更通透。
3. **大吉祥物**：`CodexSkin.hero()` 也可以直接挂一张吉祥物大图（见 meadow 的
   `mw-cow`：`<img src="' + CodexSkin.asset('cow.svg') + '">`），呼吸动画用 CSS。
4. **品牌标识**：`CodexSkin.brand()` 顶部中央小字；**贴纸**：`CodexSkin.sticker()` 角落/满幅。

## 素材：手写 SVG 或用户自备图片

- **默认手写原创 SVG**：本环境无栅格图像生成工具，且不能打包版权素材。矢量、离线、清晰、
  体积小。范例：grand-line 的 `hero.svg`/`crew.svg`/`compass.svg`、meadow 的 `cow.svg`/`grass.svg`。
- **用户提供真图时**（明星海报、动漫壁纸等用户自有素材）：直接丢进
  `~/.codex/skins/themes/<名>/assets/`（jpg/png/webp 都行），CSS 用 `url("asset:xx.jpg")`、
  JS 用 `CodexSkin.asset('xx.jpg')`，应用时自动内联 data URI；几 MB 的图也没问题。
  也可以直接引用 `https:` 图片 URL（CSP 允许，但离线会挂）。

## 主题预览卡（画廊弹窗用）

🎨 按钮打开的是画廊弹窗，每个主题一张视觉卡片。预览图解析顺序：
`<主题>/preview.svg` → `<主题>/preview.png` → `meta.json` 的 `"preview": "<assets 里的文件>"`。
没有预览图时回退为大 emoji 卡。建议 300×160 横幅构图，底部会压名称/描述渐变。

## CSP 约束

| 资源 | 允许 | 写法 |
|---|---|---|
| CSS | 内联任意 | 直接写 skin.css |
| 图片 | `data:`、`https:`、`app:`、`blob:` | 用 `asset:` 内联（推荐）；https 图离线会挂 |
| 字体 | 仅 `self` 和 `data:` | 用系统字体，或 data URI 内联字体 |
| JS | 已由注入通道放行 | 写 skin.js 即可，**不要**引外部 js / fetch 外部资源 |

## 自查：CDP 截图看真实效果

改完 `apply <主题>`，然后直接截 renderer（连锁屏也能截）：

```js
// node，端口默认 9333
const t = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(x=>x.type==='page');
const ws = new WebSocket(t.webSocketDebuggerUrl); /* …连上后… */
// Page.enable 然后 Page.captureScreenshot({format:'png',fromSurface:true})，把 result.data(base64) 写成 png
```

## 设计建议
1. 先定 3 个锚点色：画布底色、强调色、正文色，其余 token 按透明度派生。
2. 三级文字用同色相 + `b3`/`80` 透明度后缀（hex8）。
3. 沉浸式主题把主表面设半透明，让背景插画透出层次。
4. 装饰/动画宁少勿多，z-index 用 2147482000+，`pointer-events:none`，尊重 `prefers-reduced-motion`。
