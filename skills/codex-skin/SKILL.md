---
name: codex-skin
description: 给 OpenAI Codex 桌面 App（macOS）一键换肤。当用户想换 Codex 主题/皮肤、恢复原始外观、查看可用主题，或想要一个全新定制主题（如"给我来个赛博朋克风的 Codex"）时使用。支持应用内置主题、创建新主题、还原官方原版。
metadata:
  short-description: Codex 桌面 App 一键换肤
---

# Codex Skin — Codex 桌面 App 一键换肤

通过补丁 `app.asar`（注入主题 CSS/JS 到 `webview/index.html`）+ 同步 Electron asar
完整性 hash + ad-hoc 重签名实现换肤。所有操作由 `scripts/codex-skin.mjs` 封装，
应用/还原都会自动重启 Codex App，**执行完主题立即可见**。

## 命令

在本 skill 根目录下执行（`<skill-root>` 指本文件所在目录）：

```bash
node <skill-root>/scripts/codex-skin.mjs list            # 列出主题（含用户自定义）
node <skill-root>/scripts/codex-skin.mjs status          # 当前状态（版本/签名/主题/备份）
node <skill-root>/scripts/codex-skin.mjs apply <主题名>   # 应用主题并重启 Codex
node <skill-root>/scripts/codex-skin.mjs revert          # 还原官方原版（含原始签名）并重启
node <skill-root>/scripts/codex-skin.mjs apply <主题名> --no-restart   # 只打补丁不重启
```

内置主题：`sakura`（粉樱少女）、`grand-line`（航海王晴空）、`meadow`（奶牛牧场）、
`portal`（瑞克与莫蒂暗夜荧光绿）、`sunny`（ENFP 元气橙）。

## 工作流

### 用户想换某个主题
1. `list` 看主题是否存在，存在直接 `apply <名字>`。
2. 输出会提示是否重启了 App；apply 默认自动重启，无需额外操作。

### 用户想要一个不存在的新主题
1. **先读 `references/theme-authoring.md`**（token 清单、CSP 约束、稳定选择器）。
2. 在 `~/.codex/skins/themes/<新主题名>/` 创建 `skin.css`（可选 `skin.js`、`meta.json`）。
   参考内置主题的写法：同时覆盖 `:root.electron-light, :root.electron-dark` 的全套
   token + `body` 背景 + `aside.app-shell-left-panel` 侧边栏。
3. `apply <新主题名>` 应用验证。

### 用户想恢复原样
`revert` — 从备份逐字节还原 app.asar / Info.plist / 主执行文件 / CodeResources，
官方 Apple 签名完整恢复，等于从未改过。

## 必须知道的注意事项

- **仅支持 macOS**；App 是 `/Applications/ChatGPT.app`（bundle id `com.openai.codex`，
  即 Codex 桌面 App）。路径不同时用环境变量 `CODEX_APP_PATH` 指定。
- **Codex 自动更新会洗掉皮肤**：更新后 App 恢复官方原版（签名也恢复），重新
  `apply` 一次即可，脚本按版本自动重新备份。若 apply 后重启发现皮肤没生效，
  大概率是重启瞬间装了 pending 更新 → 直接再 `apply` 一次。
- 应用皮肤后 App 签名变为 ad-hoc，属预期；首次启动可能出现钥匙串授权弹窗，允许即可。
- 备份在 `~/.codex/skins/backup/<版本号>/`，状态在 `~/.codex/skins/state.json`。
- 换主题总是从"干净备份"为基底重打补丁，主题之间切换不会叠加。
