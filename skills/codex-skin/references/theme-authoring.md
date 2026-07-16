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

主题目录三处，同名时后者优先：

1. `<skill>/themes/` — 内置示例（随仓库分发，不得含版权素材）；
2. `~/agent-skins/themes/` — **定制主题默认放这**（git 之外，可含用户自备照片；根目录可用 `AGENT_SKINS_DIR` 覆盖）；
3. `~/.codex/skins/themes/` — 本机临时覆盖。

> **注入方式（无损）**：主题由常驻守护进程通过 CDP 注入，**不改 app.asar、不破坏签名**。
> skin.js 在页面里运行、自愈、可实时切换。`grand-line` 是完整的沉浸式范例，照着改最快。

## 类型决定设计（动手前先和用户对齐类型）

同样是"沉浸式"，三种类型的配方完全不同——先判断类型再设计，判断错 = 返工：

### 真人/明星 → 照片为王，突出人物表现力（范例：`~/agent-skins/themes/xiwei`）
- **必须用真人高清照片**做主视觉，卡通/插画替身会被用户否掉；SVG 只做底纹（绒面噪点、钻光、珍珠、光晕），不画人。
- 照片出现的位置（**只这几处**）：① **hero 海报**——照片占右侧 40–47%、`background-position` 对准脸部，
  照片一侧用 `mask-image: linear-gradient(90deg, transparent 0, #000 30%)` 渐隐融进同色底
  （底色从照片背景采样，拼接处即无缝）；左侧字标 + 胶囊标签；
  ② **全窗写真水印**——fixed 右下、`radial-gradient` mask 渐隐、opacity .10–.16，杂志水印感；
  ③ **画廊预览卡**——`meta.json` 的 `preview` 直接指向照片。
- ⚠️ **角落贴纸不要放人头**：曾经的配方「圆形照片头像徽章」（裁脸 + `border-radius:50%`）被用户
  否掉——特写脸浮在同一人物的全窗水印上"太诡异"。角落贴纸改用**主题物件**（原创 SVG：
  旋转黑胶、运球篮球、麦克风、星光等，见 `~/agent-skins/themes/jntm` 的黑胶+篮球组合）。
- 配色从照片采样：底色、强调色、点缀色（如唇色做 `--color-border-focus`）。
- 素材来源：用户提供优先；聊天贴图从 transcript 提取（见下节）；用户没素材时
  **Wikimedia Commons 常有明星的 CC 授权活动照**（见下节 API 用法），不必卡住等素材。
  个人使用没问题，但提醒用户别推进公开仓库（CC 图注意署名要求）。

### 动漫/IP → 场景为王，背景 + 角色元素铺满氛围（范例：`grand-line`）
- **全窗背景插画**浓度更高（opacity .15–.25），画 IP 的标志性场景蒙太奇（如骷髅旗+海浪+罗盘）；
- hero 做**场景海报**（环境+载具+天空渐变），叠字标和限定徽章；
- 贴纸可以多：角色剪影、道具（罗盘/徽章/吉祥物），带轻动画；
- 用户提供壁纸/官图则直接用（个人使用）；要进 skill 仓库则**原创风格化 SVG** 呼应氛围，不打包版权图；
- 配色取 IP 代表色（海贼王=海蓝+夕阳橙；EVA=紫绿……）。

### 抽象/写意 → 克制为王，配色即主体（范例：`sakura` / `portal` / `sunny`）
- 主体就是两族 token 的配色系统 + `body` 渐变底；
- 装饰至多一两处：微纹理、飘落粒子、角落小图形，opacity 压低；**不放** hero 大海报，全窗水印极淡或不用；
- 动画宁少勿多，尊重 `prefers-reduced-motion`。

## 素材获取：用户贴在聊天里的图片

用户直接贴进对话的图片不落盘，但保存在会话 transcript 里，可这样提取：

```js
// ~/.claude/projects/<project-slug>/<sessionId>.jsonl（找最新的 .jsonl）
// message.content[] 里 type=="image" 的项：source.data 是 base64，source.media_type 是 MIME
const lines = fs.readFileSync(jsonl, "utf8").split("\n").filter(Boolean);
for (const line of lines) {
  const content = JSON.parse(line)?.message?.content;
  if (!Array.isArray(content)) continue;
  for (const c of content)
    if (c.type === "image" && c.source?.data)
      fs.writeFileSync(out, Buffer.from(c.source.data, "base64"));
}
```

提取后放进主题 `assets/`（jpg/png/webp 均可），`asset:` 引用时自动内联 data URI。

## 素材获取：Wikimedia Commons 找 CC 授权真人照

用户没提供照片时（真人/明星主题），Wikimedia Commons 常有明星出席活动的 CC 授权照片，
可直接下载使用（个人主题；注意 CC BY 需署名，主题目录别推公开仓库）：

```bash
# 搜文件（srnamespace=6 = File: 命名空间）
curl -s "https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch=<明星名>&srnamespace=6&srlimit=30&format=json"
# 拿尺寸/缩略图 URL/license（iiurlwidth 生成合适宽度的缩略图，900px 足够）
curl -s "https://commons.wikimedia.org/w/api.php?action=query&titles=File:<文件名>&prop=imageinfo&iiprop=url%7Csize%7Cextmetadata&iiurlwidth=900&format=json"
```

下载几张候选**先看图再选**（构图/脸部朝向决定 hero 裁剪效果），选定后放进 `assets/`。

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
// 海报 hero banner —— 只在首页空状态出现（锚在大标题上方）；
// 进入任务/工作页锚点消失，hero 自动卸载，绝不遮挡干活的界面。
// 确实想挂别处的主题可自带 opts.parent 覆盖锚点。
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

- **手写原创 SVG 做底纹/装饰**：本环境无栅格图像生成工具，skill 仓库内也不能打包版权素材。
  矢量、离线、清晰、体积小。范例：grand-line 的 `hero.svg`/`crew.svg`/`compass.svg`、
  meadow 的 `cow.svg`/`grass.svg`、xiwei 的 `hero.svg`（绒面+钻光+珍珠底纹）。
- **用户提供真图时**（明星写真、动漫壁纸等）：直接丢进
  `~/agent-skins/themes/<名>/assets/`（jpg/png/webp 都行），CSS 用 `url("asset:xx.jpg")`、
  JS 用 `CodexSkin.asset('xx.jpg')`，应用时自动内联 data URI；几 MB 的图也没问题。
  也可以直接引用 `https:` 图片 URL（CSP 允许，但离线会挂）。真人类主题**必须**走这条路，
  不要用插画替身（见「类型决定设计」）。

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

> ⚠️ **窗口隐藏/最小化时 `Page.captureScreenshot` 会无限挂起**（合成器不出帧；
> `Runtime.evaluate` 此时仍正常，所以不是 renderer 卡死）。先查
> `Runtime.evaluate("document.visibilityState")`——若为 `"hidden"`，`open -a ChatGPT`
> 激活窗口等 2 秒再截。快速 CDP 脚本一律加 `setTimeout` 超时兜底，别裸等。
> 锁屏不影响（锁屏时窗口仍是 visible，能正常截）。

截完可用 PIL 裁局部放大自查细节（头像裁剪、贴纸遮挡这类问题全图看不出来）。

## 设计建议
1. 先定 3 个锚点色：画布底色、强调色、正文色，其余 token 按透明度派生。
2. 三级文字用同色相 + `b3`/`80` 透明度后缀（hex8）。
3. 沉浸式主题把主表面设半透明，让背景插画透出层次。
4. 装饰/动画宁少勿多，z-index 用 2147482000+，`pointer-events:none`，尊重 `prefers-reduced-motion`。
