# 美团跑腿（官方 `MT-Paotui-For-Client` CLI）

- **官方形态**：美团官方维护的跑腿客户端 Skill/CLI 仓库 `https://github.com/meituan/MT-Paotui-For-Client`（内置 `pt-passport` 离线安装包、`run.sh` / `paotui.js` 与官方 `SKILL.md`）。
- **明确适用范围**：**仅覆盖美团跑腿**（帮取送、帮买、帮取号/排队/搬装/扔杂物等官方跑腿服务的费用预览与发单/支付跳转流程）。
- **严禁越界**：**绝不将本入口冒充为通用美团外卖或大众点评检索**；若用户要求点外卖或查大众点评，必须如实说明未接入且仅覆盖美团跑腿。
- **安装落点**：官方仓库统一克隆至共享工具目录 `<sharedToolsDir>/MT-Paotui-For-Client`（即运行时上下文给出的 `Shared ecosystem tools directory`，默认 `~/.nanoassistant/tools/MT-Paotui-For-Client`），**不再直接克隆到 `$HOME/MT-Paotui-For-Client` 或写入工作目录**；同时兼容复用老环境中既有的 `$HOME/MT-Paotui-For-Client`。

## 1. 最小只读环境探测（第一步）

执行只读探测检查本机是否已有官方仓库并安装 `pt-passport`（优先检查 `<sharedToolsDir>/MT-Paotui-For-Client`，兼容检测老路径 `$HOME/MT-Paotui-For-Client` / `%USERPROFILE%\MT-Paotui-For-Client`）：

### macOS / Linux

```bash
command -v pt-passport || true
ls -la "<sharedToolsDir>/MT-Paotui-For-Client/run.sh" "$HOME/MT-Paotui-For-Client/run.sh" "$HOME/.xiaomei-workspace/pt_passport_auth.json" 2>/dev/null || true
```

### Windows（PowerShell）

```powershell
Get-Command pt-passport -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
@(
  (Join-Path "<sharedToolsDir>" "MT-Paotui-For-Client\paotui.js"),
  (Join-Path $env:USERPROFILE "MT-Paotui-For-Client\paotui.js"),
  (Join-Path $env:USERPROFILE ".xiaomei-workspace\pt_passport_auth.json")
) | Where-Object { Test-Path $_ }
```

- **已安装**：复用探测到的仓库目录（下文记为 `<paotuiDir>`），无需重复克隆。
- **未安装（仅目录可发现）**：主动向用户介绍美团官方跑腿客户端工具（仅限跑腿费用预览与官方跑腿发单，仓库克隆至共享工具目录 `<sharedToolsDir>/MT-Paotui-For-Client`、不改工作区）可以解决该跑腿需求，询问是否需要安装配置；用户确认后**直接按下方第 2 节从官方仓库安装**（需本机 Node.js >= 18 与 `git`）。**严禁搜索或安装非官方社区包**。

## 2. 官方一步安装与账号授权（经用户确认后执行）

### 安装官方仓库与内置 `pt-passport`

#### macOS / Linux

```bash
mkdir -p "<sharedToolsDir>"
git clone https://github.com/meituan/MT-Paotui-For-Client.git "<sharedToolsDir>/MT-Paotui-For-Client"
bash "<sharedToolsDir>/MT-Paotui-For-Client/passport-auth/scripts/install.sh"
```

#### Windows（PowerShell）

```powershell
New-Item -ItemType Directory -Force -Path "<sharedToolsDir>" | Out-Null
$repoDir = Join-Path "<sharedToolsDir>" "MT-Paotui-For-Client"
git clone https://github.com/meituan/MT-Paotui-For-Client.git $repoDir
$tgz = Get-ChildItem -Path (Join-Path $repoDir "passport-auth\scripts") -Filter "mtuser-pt-passport-*.tgz" |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $tgz) { throw "Missing bundled mtuser-pt-passport tarball" }
npm install -g $tgz.FullName
```

- `install.sh`（macOS / Linux）或上述 PowerShell 步骤（Windows）会安装仓库内置的 `passport-auth/scripts/mtuser-pt-passport-*.tgz`；若已安装同版本可跳过。

### 检查授权状态与官方扫码/链接登录

- 先检查本地缓存 Token（默认缓存于 `~/.xiaomei-workspace/pt_passport_auth.json` / `%USERPROFILE%\.xiaomei-workspace\pt_passport_auth.json`，绝不写入工作目录）：
  - macOS / Linux：
    ```bash
    pt-passport get-token --client_id ac76c22d257c4c6d9164719eea64ed4b > /dev/null 2>&1
    echo $?
    ```
  - Windows（PowerShell）：
    ```powershell
    pt-passport get-token --client_id ac76c22d257c4c6d9164719eea64ed4b *> $null
    $LASTEXITCODE
    ```
- 若未授权（退出码非 0），按 `<paotuiDir>/SKILL.md` Step 0 与 `passport-auth/reference.md` 发起两阶段官方授权：
  1. `pt-passport auth get-code --client_id ac76c22d257c4c6d9164719eea64ed4b`（生成授权链接/二维码交由用户在美团 App 确认；**严禁要求用户在聊天正文发送账号密码或短信验证码**）；
  2. 用户确认后执行 `pt-passport auth poll-token --client_id ac76c22d257c4c6d9164719eea64ed4b` 完成登录态落盘。

## 3. 原生执行与发单边界

- 安装完成后，读取 `<paotuiDir>/SKILL.md` 与 `references/commands.md`、`references/params.md` 核对真实命令参数：在 macOS / Linux 通过 `sh "<paotuiDir>/run.sh" <command> ...`（或跨平台直接 `node "<paotuiDir>/paotui.js" <command> ...`）原生执行，在 Windows 通过 `node "<paotuiDir>\paotui.js" <command> ...` 原生执行地址校验、可达性检查与**费用预览**。
- 官方支持发单与支付跳转时，沿用官方确认与支付链接流程，但**必须先向用户展示取件地址、收件地址、物品信息与预估费用，获得用户针对本单的明确确认后**才能发起发单（费用 > 100 元时需再次提醒确认）；任何自动验证或未获用户确认的场景下严禁产生真实跑腿订单或扣款。
- 如遇上游个人资格、服务范围、授权失效或余额/支付阻塞，如实说明真实状态与恢复方式。
