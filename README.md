# agent-skin-skills

给 AI Agent 桌面应用「一键换肤」的 skills 集合。

## codex-skin — OpenAI Codex 桌面 App 换肤（macOS）

`skills/codex-skin/` 是一个 Codex skill：对 Codex 说一句"换成樱花主题"，它会打补丁、
重签名并自动重启 App，主题立即生效；说"恢复原样"则逐字节还原官方原版（含 Apple 签名）。

### 原理

Codex 桌面 App（`/Applications/ChatGPT.app`，bundle id `com.openai.codex`）是 Electron
应用，UI 在 `Resources/app.asar` 的 `webview/index.html`。因为开启了 Electron 的
asar 完整性校验（header SHA256 钉在 `Info.plist` 的 `ElectronAsarIntegrity`，且 asar 内
每个文件都带分块 SHA256），换肤流程是：

```
备份原版(按版本) → 从干净备份重写 asar：
  把注入主题 <style>/<script> 的 index.html 追加到数据区尾部
  改写 header 中该文件的 offset/size/integrity
→ 同步 Info.plist 里的 header hash → ad-hoc 重签名 → 重启 App
```

页面 CSP 允许 `style-src 'unsafe-inline'` 与 `img-src data: https:`；注入的 JS 会自动
计算 sha256 加入 CSP 白名单。主题相互切换总是以干净备份为基底，不会叠加。

### 使用

```bash
cd skills/codex-skin
node scripts/codex-skin.mjs list             # 列出主题
node scripts/codex-skin.mjs apply sakura     # 应用主题（自动重启 Codex）
node scripts/codex-skin.mjs revert           # 还原官方原版
node scripts/codex-skin.mjs status           # 查看状态
```

内置主题：

| 主题 | 风格 |
|---|---|
| `sakura` 🌸 | 粉樱少女系：柔粉渐变 + 樱花飘落 |
| `grand-line` 🏴‍☠️ | 航海王伟大航路：晴空海面 + 旋转舵轮 |
| `meadow` 🐄 | 奶牛牧场：奶油底色 + 青草地脚 + 散步奶牛 |
| `portal` 🛸 | 瑞克与莫蒂：暗夜实验室 + 传送门荧光绿 |
| `sunny` ☀️ | ENFP 元气橙：奶油暖底 + 彩色纸屑 |

自定义主题放 `~/.codex/skins/themes/<名字>/skin.css`，写法见
`skills/codex-skin/references/theme-authoring.md`（完整 design token 清单 + CSP 约束）。

### 作为 Codex skill 安装

```bash
cp -R skills/codex-skin ~/.codex/skills/
```

之后在 Codex 里直接说："把 Codex 换成 sakura 主题" / "给我做一个赛博朋克主题" / "恢复原始外观"。

### 注意

- 仅 macOS；应用皮肤后签名变为 ad-hoc（预期行为），`revert` 可完整还原官方签名。
- Codex 自动更新会覆盖皮肤（恢复官方原版），更新后重新 `apply` 即可。
- 备份位于 `~/.codex/skins/backup/<版本>/`，每个版本首次打补丁前自动创建。
