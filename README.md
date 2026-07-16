# agent-skin-skills

给 AI Agent 桌面应用「一键换肤」的 skills 集合。

## codex-skin — OpenAI Codex 桌面 App 沉浸式换肤（macOS）

`skills/codex-skin/` 是一个 Codex skill：对 Codex 说一句"换成海贼王皮肤 / 樱花主题 / 恢复原样"，
它就实时换肤——**不修改 app.asar、不破坏签名、不用重启、不弹授权**。

### 两个层次

- **配色主题**：覆盖 Codex 的 design token，UI 整体变色（sakura / portal / meadow / sunny）。
- **沉浸式全皮肤**：在配色之上叠加**海报级 hero banner + 背景插画 + 顶部品牌标识 + 限定徽章 +
  吉祥物/贴纸**，达到明星/IP 定制皮肤的沉浸感。旗舰示例 `grand-line`🏴‍☠️（原创海贼冒险风）。

### 无损注入原理（关键改进）

Codex 是 Electron 应用。本 skill **不改任何 App 文件**：

```
用 open --args --remote-debugging-port 启动 Codex（不改二进制）
        ↓
常驻守护进程通过 Chrome DevTools Protocol 注入主题 CSS/JS
  · 自愈：React 重渲染删了节点，每秒 tick 自动补回
  · 实时切换：改主题不重启、不刷新
  · 跨刷新/新窗口存活：轮询目标自动重注入
```

因此：**原始 Apple 签名完整** → 不触发 TCC/钥匙串重新授权；**Codex 自动更新后无需重打补丁**。
素材（hero 大图、背景插画等）用**原创手写 SVG**，内联为 `data:` URI 绕过 CSP，离线可用。

**App 内一键切换**：右下角 🎨 悬浮按钮打开**画廊弹窗**——每个主题一张视觉预览卡片，
点卡片即切换（含"关闭皮肤"卡），无需命令行。守护进程带假死看门狗（renderer 挂起 90 秒
且屏幕亮着时自动重启恢复）。

### 使用

```bash
cd skills/codex-skin
node scripts/codex-skin.mjs apply grand-line   # 实时换成沉浸式海贼王皮肤
node scripts/codex-skin.mjs list               # 列出主题
node scripts/codex-skin.mjs status             # 守护进程/App/端口/主题状态
node scripts/codex-skin.mjs revert             # 移除皮肤（App 与签名不动）
node scripts/codex-skin.mjs install            # 登录自动运行，始终保持皮肤
```

| 主题 | 类型 | 风格 |
|---|---|---|
| `grand-line` 🏴‍☠️ | 沉浸式 | 海报 hero + **全窗骷髅旗冒险蒙太奇背景** + 品牌标识 + 罗盘 |
| `sakura` 🌸 | 配色+装饰 | 粉樱少女：柔粉渐变 + 樱花飘落 |
| `portal` 🛸 | 配色+装饰 | 瑞克与莫蒂：暗夜实验室 + 传送门荧光绿 |
| `meadow` 🐄 | 沉浸式 | 奶牛牧场：**大奶牛吉祥物** + 手绘草地 + 散步小牛 |
| `sunny` ☀️ | 配色+装饰 | ENFP 元气橙：暖底 + 彩色纸屑 |

定制主题默认放 `~/agent-skins/themes/`（git 之外，可含用户自备照片等个人素材，
同名覆盖内置主题）。制作流程是标准化的——**先和用户对齐主题类型**
（真人/明星 · 动漫/IP · 抽象/写意，三类设计配方完全不同），再按配方实现、CDP 截图迭代，
详见 `skills/codex-skin/SKILL.md` 与 `skills/codex-skin/references/theme-authoring.md`
（design token 清单 + `CodexSkin` 沉浸式 API + CSP + 类型配方 + CDP 自查截图）。

### 作为 Codex skill 安装

```bash
cp -R skills/codex-skin ~/.codex/skills/
```

之后在 Codex 里直接说："给我做一个海贼王沉浸皮肤" / "换成 sakura" / "恢复原始外观"。

### 注意
- 仅 macOS；App 为 `/Applications/ChatGPT.app`（`com.openai.codex`），路径不同用 `CODEX_APP_PATH`。
- 需要 Node ≥ 20（内置 fetch/WebSocket）。调试端口默认 9333，可用 `CODEX_SKIN_PORT` 改，仅绑本机。
- 若用户从 Dock 直接打开 Codex（没带端口），守护进程会自动重启它一次带上端口（正常现象）。
