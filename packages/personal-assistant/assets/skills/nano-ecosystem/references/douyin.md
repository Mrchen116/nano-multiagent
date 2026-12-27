# 抖音官方 CLI（`douyin-open-cli`）

- **官方形态**：抖音开放平台发布的官方命令行工具 `douyin-open-cli`（个人账号扫码授权）。
- **官方安装指南**：`https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md`
- **适用场景（真实官方能力边界）**：仅支持**查询自己发布的抖音作品（`video list`）**、**查询自己收藏的作品（`user favorites`）**，以及**按作品 ID 读取官方返回的文本/解析结果（`video text` / `video parse`）**。
- **明确不支持的能力（先告知、勿白装）**：
  - **不支持全站关键词搜索抖音视频**：若用户要求「按关键词搜抖音视频」，必须**先如实告知抖音官方 CLI 当前不支持全站关键词搜索**（无需为此安装或扫码），可直接提供抖音网页搜索链接（如 `https://www.douyin.com/search/<关键词>`），或在用户明确需要个人作品/收藏/指定作品文本功能时再安装。
  - **单条公开抖音视频链接**：若用户直接发来**单条公开抖音视频链接**并要求读视频元信息或下载视频，**请直接使用既有独立能力 `nano-social-tools`（`read_douyin_video` / `download_douyin_video`）**，无需启用本入口。
  - **不下载视频文件**：本入口不提供视频文件下载。

## 1. 最小只读环境与架构探测（第一步）

先按当前节点操作系统执行只读探测（检查系统架构、`PATH`、官方默认安装路径与当前 Agent 私有技能目录 `<agentSkillsDir>/douyin-open-cli`）：

### macOS / Linux

```bash
uname -s -m && (command -v douyin-open-cli || ls -la "$HOME/.local/bin/douyin-open-cli" 2>/dev/null || true)
ls -la "<agentSkillsDir>/douyin-open-cli/SKILL.md" 2>/dev/null || true
```

### Windows（PowerShell）

```powershell
"Windows $($env:PROCESSOR_ARCHITECTURE)"
$cli = Get-Command douyin-open-cli -ErrorAction SilentlyContinue
if ($cli) { $cli.Source } elseif (Test-Path "$env:LOCALAPPDATA\douyin-open-cli\bin\douyin-open-cli.exe") { "$env:LOCALAPPDATA\douyin-open-cli\bin\douyin-open-cli.exe" }
$skillMd = Join-Path "<agentSkillsDir>" "douyin-open-cli\SKILL.md"
if (Test-Path $skillMd) { $skillMd }
```

- **Linux `arm64` / `aarch64` 限制**：当前抖音官方 CLI 在 **Linux arm64 架构上不支持扫码登录与续期**。若探测到 Linux `aarch64`/`arm64`，必须立即如实告知用户「本节点受平台架构限制，无法执行抖音官方扫码登录」，并停止继续安装或编造结果。
- **未安装或缺少当前 Agent 私有配套 Skill（仅目录可发现）**：主动向用户说明官方 `douyin-open-cli` 及其配套能力可以解决本人作品/收藏/指定作品文本查询需求（并同步提前告知下方第 3 节扫码限制与落点隔离：CLI 装共享目录、配套 Skill 仅落当前助手私有目录），询问用户是否需要安装配置；用户确认后**直接按下方第 2 节官方脚本安装并自动将配套 Skill 收口至 `<agentSkillsDir>`**（绝不依赖用户主动点名 Skill）。**严禁去全网/npm/GitHub 搜索教程或安装任何第三方社区包装脚本**；若官方 CDN 不可达，直接如实汇报网络错误并停止。

## 2. 官方一步安装并将配套 Skill 收口至 `<agentSkillsDir>`（经用户确认后执行）

官方安装脚本默认会把配套 Skill 写入 `~/.agents/skills/douyin-open-cli/`（Windows 为 `%USERPROFILE%\.agents\skills\douyin-open-cli\`）。为避免污染同机其他 Agent **且绝不删除用户此前已自行维护的全局 Skill**，安装前先记录全局目录是否原本已存在：
- 若安装前**原本不存在**：安装完成后将其**移动**到 `<agentSkillsDir>/douyin-open-cli/`；
- 若安装前**原本已存在**：安装完成后仅**复制**到 `<agentSkillsDir>/douyin-open-cli/`，保留用户原有全局目录不动。

### macOS / Linux

```sh
had_global_skill=0
[ -e "$HOME/.agents/skills/douyin-open-cli" ] && had_global_skill=1
tmp_dir="$(mktemp -d)"
curl --fail --location --proto '=https' --proto-redir '=https' \
  'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.sh' \
  --output "$tmp_dir/install.sh" && sh "$tmp_dir/install.sh"
if [ -d "$HOME/.agents/skills/douyin-open-cli" ]; then
  mkdir -p "<agentSkillsDir>"
  rm -rf "<agentSkillsDir>/douyin-open-cli"
  if [ "$had_global_skill" -eq 0 ]; then
    mv "$HOME/.agents/skills/douyin-open-cli" "<agentSkillsDir>/douyin-open-cli"
  else
    cp -R "$HOME/.agents/skills/douyin-open-cli" "<agentSkillsDir>/douyin-open-cli"
  fi
fi
```

- 默认 CLI 位置：`~/.local/bin/douyin-open-cli`（共享工具，跨 Agent 复用）；官方配套 Skill 落位至 `<agentSkillsDir>/douyin-open-cli/`（仅当前 Agent 及其后台 Worker 可见，不污染 Git 工作区）。
- 若安装后当前 shell 的 `PATH` 尚未包含 `~/.local/bin`，执行命令前加上 `export PATH="$HOME/.local/bin:$PATH"` 或直接调用 `"$HOME/.local/bin/douyin-open-cli"`。

### Windows（PowerShell）

```powershell
$globalSkill = Join-Path $env:USERPROFILE ".agents\skills\douyin-open-cli"
$hadGlobalSkill = Test-Path $globalSkill
$installer = Join-Path $env:TEMP "douyin-open-cli-install.ps1"
Invoke-WebRequest -UseBasicParsing `
  "https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.ps1" `
  -OutFile $installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -AddToPath
if (Test-Path $globalSkill) {
  New-Item -ItemType Directory -Force -Path "<agentSkillsDir>" | Out-Null
  $agentSkill = Join-Path "<agentSkillsDir>" "douyin-open-cli"
  if (Test-Path $agentSkill) { Remove-Item -Recurse -Force $agentSkill }
  if (-not $hadGlobalSkill) {
    Move-Item -Path $globalSkill -Destination $agentSkill
  } else {
    Copy-Item -Recurse -Force -Path $globalSkill -Destination $agentSkill
  }
}
```

- 默认 CLI 位置：`%LOCALAPPDATA%\douyin-open-cli\bin\douyin-open-cli.exe`；配套 Skill 收口至 `<agentSkillsDir>\douyin-open-cli\`。若当前 PowerShell 会话 `PATH` 尚未刷新，直接调用 `"$env:LOCALAPPDATA\douyin-open-cli\bin\douyin-open-cli.exe"`。

## 3. 扫码登录前的必须告知与非阻塞扫码流程（强约束）

在发起官方个人扫码登录前，**必须**向用户明确说明以下四点限制并获得用户同意：
1. **实验性个人账号扫码**：需使用本人抖音 App 扫码授权；
2. **有效期短**：扫码授权通常仅 **1 天有效期**，过期需重新扫码；
3. **默认权限范围较宽**：官方扫码默认申请的个人账号权限较宽，请确认是否接受；
4. **内容能力边界**：官方接口返回的文本**不保证完整逐字稿**，且本入口**不提供视频文件下载**。

获得用户同意后，优先使用官方**非阻塞扫码流程**（避免命令长时间阻塞挂死）：

```sh
douyin-open-cli auth login --begin
```

- 将返回的 `qr_image_path` 对应二维码图片直接展示/发送给用户扫码（如当前已有有效登录态，CLI 会直接复用）。
- 用户完成扫码确认后执行：

```sh
douyin-open-cli auth login --complete
```

- 若仍返回 `pending`，按返回的 `retry_after_seconds` 稍后再检查一次；若二维码过期或用户拒绝扫码，如实汇报并停止。

## 4. 原生执行与状态汇报

- 安装完成后，优先查阅当前 Agent 私有目录中的 `<agentSkillsDir>/douyin-open-cli/SKILL.md`（若存在）或执行 `douyin-open-cli -h` 核对当前版本支持的真实子命令（`video list` / `video text` / `video parse` / `user favorites`），按官方原生命令执行；不要假设存在未列出的全站搜索子命令。
- 写入类操作需先获用户明确确认；若上游接口提示个人资格、风控或登录过期受限，如实报告当前阶段（已安装未授权 / 授权过期 / 上游受限）与恢复步骤，不伪造查询结果。
