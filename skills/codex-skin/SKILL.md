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

**主题目录（同名时后者优先）**：
1. `<root>/themes/` — 内置示例主题（随 skill 仓库分发）；
2. `~/agent-skins/themes/` — **定制主题的默认归宿**（新做的主题一律放这，在 git 仓库外，可含用户自备照片等个人素材；`AGENT_SKINS_DIR` 可改根目录）；
3. `~/.codex/skins/themes/` — 本机临时覆盖。

内置主题：
- `grand-line` 🏴‍☠️ **沉浸式旗舰**（动漫/IP 类范例）：海报 hero banner（夕阳海面+海贼船+字标+限定徽章）+ **全窗骷髅旗冒险蒙太奇背景** + 顶部品牌标识 + 罗盘。
- `meadow` 🐄 **沉浸式**：大奶牛吉祥物 + 手绘草地 + 散步小牛。
- `sakura` 🌸 / `portal` 🛸 / `sunny` ☀️：配色系主题（含轻量装饰，抽象/写意类范例）。

定制主题范例（在 `~/agent-skins/themes/`）：
- `xiwei` ✨ **真人/明星类范例**（田曦薇）：真人写真海报 hero（照片左缘 mask 渐隐融入同色绒底 + 字标）+ 全窗写真水印，照片为用户自备素材。
- `jntm` 🏀 **真人/明星（梗向）范例**（鸡你太美）：同上配方 + 梗元素原创 SVG 底纹（篮球/音符/麦克风蒙太奇）+ 角落物件贴纸（旋转黑胶 + 运球篮球），照片来自 Wikimedia Commons（CC 授权）。
- ⚠️ 角落贴纸**不要放裁脸圆形头像**（浮在人物水印上显诡异，已被用户否掉）——用主题物件；人物照片只出现在 hero 海报与全窗水印。

## 工作流

### 换一个已有主题
`apply <名字>`。若守护进程已在运行，是**实时切换**（不重启）；否则会带端口启动/重启 Codex 并注入。

### 定制一个新主题：标准生产流程

**第 0 步 · 需求对齐（必须，先问再做）**。不同类型的设计思路完全不同，类型判断错 = 整个返工。动手前和用户对齐这几件事（说得模糊就问，别自行猜测开工）：

1. **类型三选一**（决定后面所有设计决策）：
   - **真人/明星** — 以高清照片为主视觉，处处突出人物表现力；**必须**拿到真人照片，绝不用卡通/插画替身。
   - **动漫/IP** — 场景感优先：背景插画铺满氛围 + 角色/道具元素点缀。
   - **抽象/写意** — 克制：以配色和微纹理为主，装饰宁少勿多。
2. **素材**：用户有没有照片/壁纸/海报？聊天里贴的图不落盘，但可从会话记录提取（方法见 `references/theme-authoring.md`）。真人类用户没给素材时，先试 Wikimedia Commons 的 CC 授权活动照（API 用法见同文件），找不到再开口要。
3. **色彩锚点**：主色/氛围词，或直接从素材采样。
4. **沉浸浓度**：hero 海报、全窗水印、贴纸/吉祥物，各要不要。
5. **主题名**。

**第 1 步 · 读参考**：`references/theme-authoring.md`（token 清单、`CodexSkin` API、CSP、**「类型决定设计」三套配方**）。

**第 2 步 · 建目录**：`~/agent-skins/themes/<新名>/`（定制主题一律放这，不进 skill 仓库——个人素材不应落入 git）。结构：`skin.css`（两族 token + 视觉层样式）+ `skin.js`（`CodexSkin.hero/brand/sticker` 挂载）+ `assets/` + `preview.svg|png`（可选，画廊卡片）。

**第 3 步 · 按类型配方实现**：照 `references/theme-authoring.md` 的对应配方做；范例——真人类 `~/agent-skins/themes/xiwei`、动漫/IP 类 `grand-line`、抽象类 `sakura`/`portal`。

**第 4 步 · 截图迭代（必须至少一轮）**：`apply <新名>` 实时预览，用 CDP 截图法自查——裁切、构图、透明度这类问题只有看渲染结果才能发现，逐项修到位。

**第 5 步 · 交付**：告诉用户当前已生效、如何在 App 内一键切换（🎨 画廊）、如何恢复（`revert`）。

> 版权提示：**skill 仓库里的内置主题**不得打包明星照片/动漫截图等受版权素材（用原创风格化 SVG 呼应氛围）；用户自备真图做**个人定制主题**没问题——放 `~/agent-skins/themes/`（git 之外），提醒用户别把它推到公开仓库即可。

### 恢复原样
`revert`（或 `stop`）——停止注入、移除皮肤。App 与官方签名从未被改动。

## 注意事项
- 仅 macOS；App 为 `/Applications/ChatGPT.app`（bundle id `com.openai.codex`）。路径不同用 `CODEX_APP_PATH`。
- 需要 Node ≥ 20（用到内置 fetch/WebSocket）。调试端口默认 9333，可用 `CODEX_SKIN_PORT` 改。
- 调试端口只绑定 127.0.0.1（本机）。若用户从 Dock 直接打开 Codex（没带端口），守护进程会**自动重启它一次**带上端口——属正常。装了 `install` 后此过程在登录时自动完成。
- 状态/日志：`~/.codex/skins/`（active.json、daemon.log、daemon.pid）。
