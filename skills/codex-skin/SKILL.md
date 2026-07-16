---
name: codex-skin
description: 给 OpenAI Codex 桌面 App（macOS）一键换肤——支持沉浸式全皮肤（明星/海贼王风的海报 banner、背景插画、品牌标识、徽章、吉祥物），不修改 app.asar、不破坏签名。当用户想换 Codex 主题/皮肤、要某个卡通或明星/IP 风格的沉浸式皮肤、恢复原始外观、查看可用主题，或做一个全新定制皮肤时使用。
metadata:
  short-description: Codex 桌面 App 一键换肤（无损注入 + 沉浸式）
---

# Codex Skin — Codex 桌面 App 沉浸式换肤（无损）

给 Codex 桌面 App 换肤。对 Codex 说"换成海贼王皮肤 / 樱花主题 / 恢复原样"即可。

## 核心机制（重要：不碰 app.asar、不破坏签名）

Codex 是 Electron 应用。本 skill **不修改任何 App 文件**，而是：

1. 用 `--remote-debugging-port` 启动 Codex（`open --args` 传参，不改二进制）。
2. 一个常驻守护进程通过 Chrome DevTools Protocol 把主题的 CSS/JS 注入 renderer，
   自愈（React 重渲染后自动补回）、实时切换（改主题不重启）、跨页面刷新/新窗口存活。

因此：**原始 Apple 签名完整保留** → 不会触发 TCC/钥匙串重新授权；**Codex 自动更新后无需重新打补丁**，重新注入即可。切换主题**无需重启、无需重签、无弹窗**。

**App 内一键切换**：守护进程注入右下角 🎨 悬浮按钮——点开是一个**画廊弹窗**，每个主题一张视觉预览卡片（当前主题打勾），点卡片即切、含"关闭皮肤"卡，无需命令行（页面通过 CDP binding `__codexSkinSwitch` 通知守护进程落盘并实时推送）。

## 命令

在本 skill 根目录执行（`<root>` = 本文件所在目录）：

```bash
node <root>/scripts/codex-skin.mjs apply <主题>   # 设为该主题并实时生效（首次会带端口启动 Codex）
node <root>/scripts/codex-skin.mjs list            # 列出主题
node <root>/scripts/codex-skin.mjs status          # 守护进程/App/端口/主题状态
node <root>/scripts/codex-skin.mjs stop            # 停止注入并移除皮肤（App 与签名不动）
node <root>/scripts/codex-skin.mjs revert          # 同 stop + 清除当前主题
node <root>/scripts/codex-skin.mjs restart-app     # 退出并带端口重启 Codex
node <root>/scripts/codex-skin.mjs install         # 安装 LaunchAgent：登录自动运行、始终保持皮肤
node <root>/scripts/codex-skin.mjs uninstall       # 卸载 LaunchAgent
```

内置主题：
- `grand-line` 🏴‍☠️ **沉浸式旗舰**：海报 hero banner（夕阳海面+海贼船+字标+限定徽章）+ **全窗骷髅旗冒险蒙太奇背景** + 顶部品牌标识 + 罗盘。
- `meadow` 🐄 **沉浸式**：大奶牛吉祥物 + 手绘草地 + 散步小牛。
- `sakura` 🌸 / `portal` 🛸 / `sunny` ☀️：配色系主题（含轻量装饰）。

## 工作流

### 换一个已有主题
`apply <名字>`。若守护进程已在运行，是**实时切换**（不重启）；否则会带端口启动/重启 Codex 并注入。

### 做一个"沉浸式"新主题（明星 / IP / 卡通风）
用户真正想要的是**沉浸感**（大图 banner、背景插画、品牌文字、吉祥物），不是只换颜色。步骤：
1. **先读 `references/theme-authoring.md`**（token 清单、`CodexSkin` 沉浸式 API、CSP、锚点）。
2. 在 `~/.codex/skins/themes/<新名>/` 建：
   - `skin.css`：覆盖两族 design token + 定义 `.cs-hero` 等视觉层的样式；
   - `skin.js`：用 `CodexSkin.hero(html)` / `CodexSkin.brand(html)` / `CodexSkin.sticker(id,html)` 挂载海报/品牌/贴纸；
   - `assets/`：图片素材。**优先手写原创 SVG**；用户提供真图（自有海报/壁纸）时直接放进来
     （jpg/png/webp 均可），用 `url("asset:x.jpg")` / `CodexSkin.asset("x.jpg")` 引用，自动内联 data URI 绕过 CSP。
   - `preview.svg`：画廊弹窗里的预览卡（可选，无则回退 emoji 卡）。
   - 参考内置 `grand-line`（全窗背景蒙太奇 + hero 海报）和 `meadow`（大吉祥物）——两个完整沉浸式范例。
3. `apply <新名>` 实时预览；用 `references/theme-authoring.md` 里的 CDP 截图法自查效果并迭代。

> 版权提示：不要打包明星照片/动漫等受版权素材。要"某明星/某 IP 风"时，用**原创风格化 SVG**再现氛围（如 grand-line 用原创海贼冒险插画呼应海贼王）。

### 恢复原样
`revert`（或 `stop`）——停止注入、移除皮肤。App 与官方签名从未被改动。

## 注意事项
- 仅 macOS；App 为 `/Applications/ChatGPT.app`（bundle id `com.openai.codex`）。路径不同用 `CODEX_APP_PATH`。
- 需要 Node ≥ 20（用到内置 fetch/WebSocket）。调试端口默认 9333，可用 `CODEX_SKIN_PORT` 改。
- 调试端口只绑定 127.0.0.1（本机）。若用户从 Dock 直接打开 Codex（没带端口），守护进程会**自动重启它一次**带上端口——属正常。装了 `install` 后此过程在登录时自动完成。
- 状态/日志：`~/.codex/skins/`（active.json、daemon.log、daemon.pid）。
