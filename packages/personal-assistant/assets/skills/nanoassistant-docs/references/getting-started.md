# 启动与首次聊天

日常终端用户推荐优先通过 **Desktop 客户端（macOS Apple Silicon / Windows x64）** 零命令行接入，或在登录 IM 后从官网/应用入口安装原生 iOS 客户端；自托管或开发者 checkout 环境则按“先 IM，后 Gateway，再绑定并聊天”的顺序启动。

## 方式 A：Desktop 客户端零命令行接入、多团队并发在线与 7×24 团队升级

- 官方通用版首次打开默认免登录进入自动创建的 `<称呼>的团队`（本机托管，本人是所有者）并自动就绪本机主节点，完成模型连接与助手称呼即可开聊；企业预设包或已连接团队服务时按向导登录并选择是否绑定本机节点；全程无需手工安装 Node.js 或编写 `config.yaml`。
- **桌面端切换团队**：点击侧栏顶部的团队名（或登录、引导页顶栏的团队切换按钮），在目标团队旁点「切换」。本机托管的团队标有「由本机托管」。点团队旁的「⋯」可查看远端团队地址。已连接这台电脑的团队还可设置「后台保持节点在线」，开启后切到其他团队仍能运行助手，本机托管团队也可继续提供已开启的局域网或 Tailscale 访问。关闭后，后台团队的本机节点立即停止，当前团队的本机节点在切走时停止。
- **从这台电脑移除**：先切到其他团队，再点要移除的远端团队旁的「⋯」→「从这台电脑移除」。确认后停止该团队在此电脑上的受管节点，清除桌面端保存的登录信息和已读消息副本。你仍是团队成员，服务器数据保留。本机托管团队不能移除。
- 桌面端负责本机节点准备、登录自启、常驻菜单栏/托盘、平滑接管已有后台节点，以及在图形界面中管理模型服务、节点状态、日志、Worker 与日常 Chrome 配对。网络代理采用本机全局统一管理：默认自动跟随操作系统代理并在开关代理时免重启热切换（覆盖桌面端联网、更新、本机节点、网页抓取 `web_fetch` 与本地命令行工具，且免疫外部终端残留代理环境变量），平时无需手工配置；需要覆盖为手动代理（支持 HTTP/HTTPS/SOCKS5 与认证）或直接连接时，可在「设置 → 通用与桌面 → 网络代理」或「设置 → 节点」的「本机节点」高级设置中打开弹窗修改，或在连接失败恢复页、展开的「切换服务」栏、模型/CLI 联网报错处以及代理 `407` 认证提示条中就地调整。
- **连接本人手机或其他节点（免密一次性配对）**：在本机托管团队中，可从聊天栏左上角 `+` 菜单的「邀请同事 / 多设备」、设置中心「个人与本机 → 多设备与远程」或「设置 → 节点」页顶部的「连接手机或其他节点」进入[多设备与远程](/settings/remote-access)：
  1. 先在顶部开启 **Tailscale HTTPS（推荐）**（自动探测并调用本机已安装的 `tailscale serve` 映射精确 `https://<Self.DNSName>`，客户端不内置 VPN 驱动）或 **局域网访问（同 Wi-Fi）**（展示本机私网 `http://<lan-ip>:<port>` 地址）。
  2. 点击「添加我的手机」生成 10 分钟有效、单次有效的二维码与配对码（`CRWD-XXXX-XXXX-XXXX`），在手机浏览器扫码打开 `/pair` 或在原生 iOS 客户端打开配对链接/输入配对码，无需账号密码即可直接以同一房主身份进入团队；点击「添加其他节点」可通过第二台 Desktop 配对深链（确认切服后自动绑定本机节点）或单行命令行（`install.sh --pairing-code <code>` / `cli.js pair`）把第二执行节点接入同一团队协同工作。
  3. 在「已配对设备与节点」列表中可随时一键吊销任意已配对手机会话或外部节点（本机主节点受保护不可误吊销）。
- **就地开启小团队邀请**：在同一「多设备与远程」页打开「开启团队邀请」开关即可生成带邀请码的注册链接（`${share_origin}/register?invite=...`）。同事打开链接完成注册后**直接自动激活为有效团队成员**进入聊天工作台（无需二次申请审批）；开启小团队后，团队名称、成员角色与邀请链接统一收口至「设置 → 团队管理 → 团队与成员」；团队原有聊天成员与助手可见范围保持不变，开启邀请不会强制修改已有助手权限；房主可按需在面板或助手设置中确认将指定助手切换为「项目级」或「团队公开」。重新生成邀请码会使旧码立即失效，关闭开关会撤销该本机邀请链接且不影响已加入同事；若另外开启公开申请，访客仍可提交申请。
- **一键导出 7×24 Docker 迁移包（平滑升级云服务器 / NAS 常驻团队服）**：当团队规模增长、不希望依赖个人笔记本开盖在线时，可在本机托管团队的[多设备与远程](/settings/remote-access)点击「导出 Docker 迁移包」，显式填写目标服务器访问地址（如 `https://im.your-team.com` 或内网 `http://192.168.1.100:8011`）并设置管理员账号与密码，一键生成 `.tar.gz` 归档包：
  - 导出过程对当前正在运行的本机托管团队零改动、零停机，明文密码仅用于离线写入副本库管理员哈希、不落任何说明文件；
  - 将归档上传至 Linux 服务器或 NAS 解压后进入 `crewden-im-migration` 目录执行 `docker compose up -d` 即可启动（内置一次性初始化服务自动适配不同系统用户权限）；原团队全部历史聊天、聊天图片与文件附件、自定义头像及已加入同事账号 100% 保留，原本机托管团队节点在新服中初始标为离线，随后在桌面端点击「加入团队」登录新服并连接节点，即可一键复用本机模型服务与按需导入数字员工。
- **邀请链接接入**：Desktop 团队切换器的「加入团队」可粘贴完整邀请链接，并保留多个团队供切换。iPhone 已登录时从「我 → 设置（齿轮）→ 加入其他团队」粘贴，未登录时从认证页粘贴并匿名验证邀请。已登录 iOS 的跨服务链接会先显示目标主机供确认，再匿名验证邀请；验证有效后才切换服务并退出原 iOS 会话，不向目标传递原团队的凭据，邀请无效则留在原团队。官网的「加入团队」也提供粘贴入口，跨服务先确认目标，再前往该服务，不携带本站登录状态。没有邀请且未开放申请时会展示索取邀请的指引，失效邀请不会自动降为公开申请。
- **公开申请加入**：团队设置默认关闭公开申请。所有者或管理员可开启，访客无邀请注册后在等待页等待审批；管理员在聊天列表上方的申请入口就地批准或拒绝，也可从团队设置管理成员。等待页会每 5 秒检查状态，回到窗口时立即检查，获批后自动进入团队；被拒绝的账号可在状态页粘贴该团队的有效邀请链接直接加入，无需重复注册。停用成员只能查看账号受限状态，不能凭邀请恢复团队访问。
- 如只需纯聊天（使用已绑定的其他节点），也可直接通过 Web IM、Desktop 或 iOS 客户端登录使用。

## 方式 B：自托管 / 仓库环境启动

### 1. 准备环境和 Gateway 配置

项目要求 Node.js 24.22.1 LTS（`package.json` `engines` 为 `^24.22.1 || ^26.12.1`）和仓库锁定的 pnpm。先执行 `pnpm install --frozen-lockfile && pnpm build`；Web 静态资源在 `src/IM/frontend` 执行 `npm ci && npm run build`。默认 Gateway 配置位于 `~/.nanoassistant/config.yaml`。最小结构如下：

```yaml
node:
  node_id: my-macbook

agents:
  - agent_id: assistant
    title: My Assistant

channels:
  - name: web_relay
    enabled: true

im_service:
  url: http://127.0.0.1:8011

gateway:
  autostart: true
  environment:
    SEARXNG_URL: http://127.0.0.1:8888

llm:
  default_model: <model-id>
  providers:
    - name: anthropic
      base_url: <anthropic-compatible-base-url>
      models:
        - name: <model-id>
```

关键约束：

- 使用内置 `dsh` 引擎时 `llm` 必填且 `llm.default_model` 必须登记在某个 `llm.providers[].models[]` 中；若仅使用外部 CLI / 自定义 ACP 引擎，`llm` 可省略（零 API 可直接启动，之后随时补配任意轻量 LLM API 即可为整个节点开启独立 AI 安全审核，无需更换外部引擎）。
- provider 使用 `anthropic` 或 `openai_compat`，并与上游协议匹配。
- 配置 `im_service` 时启用内置 `web_relay`。
- 省略 `agents[].workspace_root` 时，默认使用 `~/.nanoassistant/workspaces/<agent_id>/` 并自动创建。
- 配置、密钥、状态文件和日志属于本机运行数据，不应作为普通项目文件分享。

### 2. 启动 IM

在项目 checkout 中运行：

```bash
pnpm im --host 0.0.0.0 --port 8011
```

访问：

- `http://127.0.0.1:8011/`
- `http://127.0.0.1:8011/chat`

空白自部署实例首次访问会进入 `/setup`，填写团队名称、用户名与密码后成为所有者；默认关闭公开申请，之后在团队设置中管理名称与加入方式。命令行初始化可使用 `pnpm im init-admin --username <name> --password <password> --display-name <display-name> --team-name <team-name>`。内网私网明文 HTTP 部署（如 `http://192.168.x.x:8011`）开启 `IM_ALLOW_PRIVATE_HTTP=1` 后，同步开放 Desktop 客户端与 Linux / macOS 轻量后台节点（`/install.sh`）安装入口（公网明文 HTTP 始终禁用）。纯离线内网部署可配置 `IM_RELEASE_BASE_URL`、`IM_DOWNLOAD_DIR` 与 `IM_NODE_RELEASE_DIR`，使用 `scripts/build-headless-archives.py --platform <platform>` 按需仅构建团队实际使用的平台子集（支持 `headless-linux-x64`、`headless-linux-arm64`、`headless-darwin-arm64`、`headless-darwin-x64` 自包含离线后台节点，例如不含 macOS），再通过 `scripts/publish-private-release.py` 发布（支持同版本追加合并多平台，及 `--unpublish <platform>` 单独撤回某个平台而不影响其他已发布平台）。内网私网 HTTP 或自托管私有源模式下，Windows 电脑推荐直接使用自包含的 Crewden Desktop 客户端（旧 Windows 轻量后台安装器仅适用公网 HTTPS 官方源）；未发布平台会在网页与安装脚本中如实提示，私有源模式下的离线安装与热更新全程零外网依赖。

先用 `http://127.0.0.1:8011/health` 判断 HTTP 是否可达。若健康检查可达但页面不存在，检查当前安装或 checkout 是否包含已经构建的 Web IM 静态资源。

### 3. 启动 Gateway

```bash
pnpm pa
```

常用生命周期命令：

```bash
pnpm pa stop
pnpm pa restart
pnpm pa --foreground
```

使用非默认配置时，start、stop、restart、pair 都传同一 `--config /absolute/path/to/config.yaml`。`--im-service-url` 覆盖连接的 IM 地址；`--auto-bind` 用于自动化，日常使用通过浏览器确认绑定，或使用本机托管团队签发的 10 分钟一次性节点配对码执行单命令自举绑定并启动后台节点：

```bash
pnpm pa pair --im-service-url <im-origin> --pairing-code <CRWD-XXXX-XXXX-XXXX>
```

macOS 默认使用当前用户的 LaunchAgent，登录后启动并在异常退出时恢复；`gateway.autostart: false` 改用普通后台进程。配置变更在停止状态的下一次启动或 `restart` 时应用。人工 `stop` 只暂停当前登录期间的服务，配置仍开启时下次登录会恢复；`--foreground` 不修改自启设置。

`Gateway started (pid=...)` 只证明 Gateway 已创建有效运行态且当时存活，不证明 IM、Agent 或渠道已经就绪。继续检查 `gateway.log` 和 Web IM 节点状态。若同时显示 `Autostart: failed`，Gateway 虽已降级运行，但命令会返回非零；应保留错误并排查 LaunchAgent。

### 4. 绑定并聊天

- 首次连接未绑定节点时，按终端显示的链接打开绑定页，并在本机终端确认设备及 Agent 移交。
- 节点已绑定且 online 后，打开 `/chat` 发送消息；首次与 PA 或全局助手私聊时，可在对话中顺便商定长期职责（保存于 `~/.nanoassistant/agents/<agentId>/ROLE.md`），也可先直接交办第一件具体任务。
- 输入区显示 `Chat unavailable` 时，按卡片提示先完成绑定或恢复 Gateway online。
- 发送瞬间节点失效时，客户端保留草稿并显示失败，不要求重新输入。
