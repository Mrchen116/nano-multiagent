# 飞书 / Lark 官方 CLI（`lark-cli`）

- **官方形态**：飞书开放平台官方命令行工具 `@larksuite/cli`（命令 `lark-cli`）及官方配套 AI Skills 仓库 `larksuite/cli`（覆盖文档、表格、多维表格、日历、邮箱、IM、妙记、知识库、审批、OKR、任务、通讯录、实时事件、妙搭等全业务域）。
- **适用场景**：用户要求读取/编辑飞书云文档、电子表格、多维表格、日历日程、飞书邮箱、群消息、妙记、知识库、审批、OKR、任务、通讯录，或配置飞书事件监听与授权。
- **落点原则**：
  - `lark-cli` 程序装在系统 PATH / 共享工具位置，跨同机 Agent 复用；
  - 官方 `lark-*` Skills 必须落位至当前 Agent 私有目录 `<agentSkillsDir>`（即运行时上下文给出的 `Agent private skills directory`），**严禁写入用户工作目录（`<workspace>/.agents/skills/`）或使用 `-g` 污染全局 `~/.agents/skills/`**；
  - 登录态与配置由 `lark-cli` 自身受保护目录管理，**严禁将 App Secret、Token 或授权链接明文写入工作目录**。

## 1. 最小只读环境探测（第一步）

先按当前节点操作系统执行只读探测，检查 `lark-cli` 是否已安装、版本、当前登录状态，以及 `<agentSkillsDir>` 中是否已有 `lark-*` Skills：

### macOS / Linux

```bash
command -v lark-cli && lark-cli --version || echo "lark-cli: not installed"
lark-cli auth status --json 2>/dev/null || true
ls -d "<agentSkillsDir>"/lark-* 2>/dev/null | head -n 5 || true
```

### Windows（PowerShell）

```powershell
if (Get-Command lark-cli -ErrorAction SilentlyContinue) {
  lark-cli --version
  lark-cli auth status --json 2>$null
} else {
  "lark-cli: not installed"
}
if (Test-Path "<agentSkillsDir>") {
  Get-ChildItem -Path "<agentSkillsDir>" -Directory -Filter "lark-*" -ErrorAction SilentlyContinue |
    Select-Object -First 5 -ExpandProperty FullName
}
```

- **主动推荐与由 Agent 驱动安装（绝不指望用户主动点名 Skill）**：用户事先不知道存在 `lark-*` Skills，**无论 `lark-cli` 是未安装还是已安装未登录，只要 `<agentSkillsDir>` 尚未落位官方 `lark-*` Skills，首次回复时都必须主动将「为当前助手安装全套飞书官方 Skills（落位当前助手私有目录，不改工作区也不影响其他助手）」纳入整体接入方案向用户介绍并询问是否需要**——切勿只问登录授权而漏掉安装配套 Skills。
- **老环境平滑复用（`lark-cli` 已安装且个人已登录）**：无需重装 CLI 或重复登录；若 `<agentSkillsDir>` 尚未落位官方 `lark-*` Skills，主动向用户说明已检测到本机飞书 CLI 就绪、可以直接为当前助手补装全套官方飞书 Skills（确认后直接执行第 3 节落位并完成原任务；若当时网络受限无法拉取 Skills，可告知用户当前可先用 `lark-cli <domain> --help` 与 `lark-cli schema <service.resource.method>` 核对命令或待网络恢复后补装）。
- **已安装 CLI 但个人未授权**：如实告知用户「官方 `lark-cli` 可解决你的飞书需求，本机 CLI 已安装，但你的个人账号尚未授权，且当前助手还没安装官方飞书 Skills」，**把「为当前助手安装全套飞书官方 Skills（仅影响当前助手）」与「引导个人登录授权」合并为一次确认**询问是否需要；用户只要回复「需要/好/接上吧」（无需提任何 Skill 名），立即执行第 3 节默认装齐官方 `lark-*` Skills，并按第 4 节给出官方授权引导。
- **未安装（仅目录可发现）**：主动向用户介绍飞书官方 `lark-cli` 与官方飞书 Skills 可以解决该需求，说明确认后将一次性完成「安装 `lark-cli` + 给当前助手私有目录安装全套官方 `lark-*` Skills + 引导官方授权」并询问是否需要；用户确认后依次执行第 2、3、4 节，就绪后自动续办原需求。

## 2. 安装官方 `lark-cli`（经用户确认后执行，仅未安装时需要）

### macOS / Linux / Windows（需本机 Node.js）

```bash
npm install -g @larksuite/cli
```

或使用官方安装器：

```bash
npx @larksuite/cli@latest install
```

- 安装完成后通过 `lark-cli --version` 核实可用；若网络不可达或权限受限，直接如实汇报具体错误并停止，严禁搜索安装第三方非官方包。

## 3. 将官方 `lark-*` Skills 落位至 `<agentSkillsDir>`（默认一次装齐，零污染工作区与全局目录）

直接从飞书官方 GitHub 仓库 `https://github.com/larksuite/cli.git` 浅克隆到临时暂存目录（**切勿在 `<workspace>` 内运行，切勿加 `-g` 写入 `~/.agents/skills/`**），再将官方 `skills/lark-*` 复制到 `<agentSkillsDir>`（零第三方安装器中介、无误报阻断、数秒完成）：

### macOS / Linux

```bash
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
git clone --depth 1 https://github.com/larksuite/cli.git "$tmp_dir/cli"
mkdir -p "<agentSkillsDir>"
cp -RL "$tmp_dir"/cli/skills/lark-* "<agentSkillsDir>/"
```

### Windows（PowerShell）

```powershell
$tmpDir = Join-Path $env:TEMP ("lark-skills-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir | Out-Null
try {
  git clone --depth 1 https://github.com/larksuite/cli.git (Join-Path $tmpDir "cli")
  New-Item -ItemType Directory -Force -Path "<agentSkillsDir>" | Out-Null
  Get-ChildItem -Path (Join-Path $tmpDir "cli\skills") -Directory -Filter "lark-*" | ForEach-Object {
    Copy-Item -Recurse -Force $_.FullName -Destination (Join-Path "<agentSkillsDir>" $_.Name)
  }
} finally {
  Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
}
```

- **若本机无 `git` 时的回退方式**：可在临时目录内运行 `(cd "$tmp_dir" && npx -y skills add larksuite/cli -y)` 再从 `$tmp_dir/.agents/skills/lark-*` 复制到 `<agentSkillsDir>/`（Windows PowerShell：`Push-Location $tmpDir; npx -y skills add larksuite/cli -y; Pop-Location`，再将 `$tmpDir\.agents\skills\lark-*` 复制到 `<agentSkillsDir>`）。
- **默认安装策略（全套一次到位）**：用户确认接入飞书后，**默认一次复制全套官方 `lark-*` Skills** 到 `<agentSkillsDir>`（同一官方仓库仅浅克隆一次，确保云文档/表格/多维表格/日历/会议与妙记/任务/IM/审批等飞书域间联动不断裂，且仅对当前助手及其后台 Worker 生效、不增加其他助手的上下文负担）。
- **显式精简选项**：仅当用户**明确提出**只需要个别域（例如“我只需要读飞书文档，别装其他域”）时，才仅复制对应子目录（如 `lark-shared` 与 `lark-doc`）到 `<agentSkillsDir>/`。
- 复制完成后，当前 Agent 及本 Agent 派出的后台 Worker 在**当前会话下一轮与后续新会话**均可直接通过 `skill` 工具发现并按需读取 `<agentSkillsDir>/lark-*/SKILL.md`；同机其他 Agent 与当前 Git 工作区均不受影响。

## 4. 初始化与官方授权（仅未登录或缺失 scope 时）

- 首次配置应用与登录：
  ```bash
  lark-cli config init
  lark-cli auth login --recommend
  ```
- 按需补充单一业务域权限（例如文档、日历、审批）：
  ```bash
  lark-cli auth login --domain <domain>
  ```
- **身份与安全边界**：
  - 个人资源默认显式使用 `--as user`，应用/机器人资源仅在契约明确要求时使用 `--as bot`；
  - 写操作与高风险写操作（`--help` 标注 `write` / `high-risk-write`）须经用户明确确认后才可执行（`high-risk-write` 的 `--yes` 仅用于已获用户具体授权的原请求）；
  - 若用户要求建立独立飞书实时事件监听（`lark-event`），不得把普通 Gateway Feishu 对话的入站与回复所有权转交给该独立监听；
  - 若遇网络故障、未授权、缺失 scope 或个人权限受限，如实汇报当前阶段与恢复步骤，绝不伪造飞书数据或操作结果。
