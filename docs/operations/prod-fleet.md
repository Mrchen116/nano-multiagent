# 生产舰队（IM@mini + 双 Gateway）

> 2026-10-12 已将 IM 与双节点切换到 Node + DSH。首次从 Python 升级仍须执行 [DSH 资产迁移](dsh-migration.md)；后续常规部署不重复迁移，不重建节点身份。

本文描述个人生产拓扑：Mac mini 跑唯一 IM，MacBook Air 与 Mac mini 各跑一个常驻 Gateway，均连同一 IM。Agent 执行部署/重启时的逐步命令与局部动作表见 [`.claude/skills/prod-fleet-deploy/SKILL.md`](../../.claude/skills/prod-fleet-deploy/SKILL.md)。单机开发的一次性主链路见 [`local-stack.md`](local-stack.md)；worktree 隔离见 [`../development/worktree-runtime.md`](../development/worktree-runtime.md)。

## 拓扑

```text
                           任意设备的浏览器
                                  │ HTTPS / WSS
                                  ▼
                     Cloudflare · im.nanoim.win
                     HTTPS 入口；HTTP → HTTPS 308
                         ▲                 │
                   HTTPS / WSS        加密 Tunnel
                         │                 │
┌────────────────────────┴──────────┐      │
│ MacBook Air · jmacbook-air        │      │
│ Tailscale: 100.92.244.68          │      │
│                                   │      │
│ Gateway · node_id=macbook-air     │      │
│   │ HTTP → 127.0.0.1:4000         │      │
│   ▼                               │      │
│ LLM_PROXY :4000                   │      │
│                                   │      │
│ No IM on this host                │      │
└───────────────────────────────────┘      │
                                           ▼
┌────────────────────────────────────────────────────────────┐
│ Mac mini · Tailscale: 100.88.34.122 · ssh: mini            │
│                                                            │
│ cloudflared · nano-im-public                               │
│   │ HTTP → 127.0.0.1:8011                                  │
│   ▼                                                        │
│ IM :8011 (only IM; loopback only)                          │
│   ▲ HTTP / WS → 127.0.0.1:8011                             │
│   │                                                        │
│ Gateway · node_id=mac-mini ── HTTP ──▶ LLM_Bridge :4000    │
│   │                                100.88.34.122:4000      │
│   └── Search → 127.0.0.1:8888 ──▶ SearXNG :8888            │
│                                      ▲                     │
└──────────────────────────────────────┼─────────────────────┘
                                       │ Tailscale / :8888
                          macbook-air Gateway 的搜索请求
```

约束：

- MacBook Air **禁止**再起 IM `:8011`；正式 Web IM 入口为 `https://im.nanoim.win/`；源站只监听 Mini loopback，不以 Tailscale `:8011` 作为用户入口。
- 两边 `node_id` 必须不同；后连同名会踢掉先连。
- 两边 Gateway 使用同一个 IM owner；`node.user_id` 必须是该用户的 **IM UUID**（`GET /im/v1/me`），不能是用户名或占位符。错了会出现飞书能回、内部 IM 看不到影子会话。
- mini 上 LLM 走 `LLM_Bridge`；MacBook Air Gateway 走 MacBook Air 的 `LLM_PROXY`。两边 SearXNG 都指向 mini `:8888`。
- 两边 Gateway 的 `gateway.autostart` 保持默认开启，稳定的 SearXNG 地址写入各机 `gateway.environment.SEARXNG_URL`；不要依赖一次重启命令前的 inline 环境。

## 节点身份

| 机器 | `node_id` | `im_service.url` | LLM 代理 |
|---|---|---|---|
| Mac mini | `mac-mini` | `http://127.0.0.1:8011` | `~/Repos/LLM_Bridge` → `http://100.88.34.122:4000` |
| MacBook Air | `macbook-air` | `https://im.nanoim.win` | `~/Repos/LLM_PROXY` → `:4000` |

Mini 的生产官网 IM（`public-im`）使用固定 detached checkout `~/.nanoassistant/prod-main/nano-multiagent`。Mini Gateway（`mac-mini`）已迁移为官网无头托管安装（`~/.nanoassistant/releases/<sha256>`，`release.kind: managed`），LaunchAgent 使用 `~/.nanoassistant/config.yaml` 与固定 Node 运行时；日常随官网正式清单在 IM「设置 → 节点」页一键更新，仅在明确要求源码热修时才临时走 `prod-main`。部署核对 IM 精确 SHA、官网四份清单与节点托管发行版本。

Air 的生产 Gateway 已由 `/Applications/Crewden.app` 接管。官网连接配置位于 `~/.nanoassistant/connections/bf4c20a43cff4202/config.yaml`，原设备密钥、owner、DSH 状态和工作区继续用于 `macbook-air`。登录项启动 Desktop，Desktop 从 `~/Library/Application Support/CrewdenDesktop/` 中的激活版本启动 Gateway 与 DSH。日常在「设置 → 通用与桌面」点击「检查更新」（涉及桌面协议升级时页内自动下载校验并换装 DMG 重启），在「设置 → 节点」页查看本机是否在线就绪。Air 已移除旧生产源码工作树，迁移前的数据快照按备份保留策略保存。[首次交接与恢复](../../.agents/skills/prod-fleet-deploy/references/runbook.md#air-从源码节点迁移到-desktop)

Mini 的现有 LLM Bridge 为免密代理；Node 配置显式使用非秘密占位 `api_key: nano-local-proxy`，供原生 provider 完成配置。它不是身份凭据，也不能替代其他需要认证的上游密钥；不要为了获得 loopback 默认值改写已验证的代理地址。

### Node 运行时

部署含 DSH 0.4.0-rc.2 的 Mini 官网 IM 与无头托管 Gateway 时，目标运行时为官方 Node.js 24.22.3 LTS，目标目录为 `~/.local/share/nano-runtime/node-v24.22.3-darwin-arm64/`。首次部署前先核对实际运行路径。仍在使用原 24.22.1 的机器须按[运行时升级步骤](../../.agents/skills/prod-fleet-deploy/references/runbook.md#node-运行时升级)并排安装并切换，保留原版本用于回退。Mini CI 工具链由管理员[独立同步](../development/testing.md#安装顺序)。

下载包必须与官方 SHA256 清单一致。核对 [Brotli 解码修复](https://nodejs.org/en/blog/release/v24.22.1)时检查 `zlib.constants.BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH === -17` 并确认运行进程未加载 Homebrew Brotli 动态库，不能仅凭 `process.versions.brotli` 判断补丁状态。

切换后，Mini 的 IM launcher 和 Gateway LaunchAgent 应指向目标目录下 `bin/node` 的绝对路径。将该 `bin` 放在 `gateway.environment.PATH` 前部，供 DSH 与其子进程使用。Gateway 自启定义由实际运行 CLI 的 `process.execPath` 生成，因此升级时必须用新 Node 执行当前托管包 `apps/node/lib/cli.js restart --config …`。重启后同时核对 IM、Gateway、DSH 的实际可执行文件与新 PID，不以终端 `node -v` 代替。安装/启停步骤见 [部署操作单](../../.claude/skills/prod-fleet-deploy/references/runbook.md#node-运行时升级)。

Air 的 `gateway.startup_timeout_seconds` 为 `600`，用于等待既有 DSH 会话的解压和重放。启动后按[可用性判断](#可用性判断)核对 Desktop 受管 Gateway 和 DSH 的状态。

### 公网代理出口

两机 Gateway 的公网 HTTP/HTTPS、fetch 与 WebSocket 使用现有 Clash 普通代理，无需开启 TUN：Mini `http://127.0.0.1:7890`，Air `http://127.0.0.1:7895`。两机 gateway.environment 持久提供大小写 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY（同一 HTTP 代理地址；DSH 不支持 SOCKS URL）、NO_PROXY，以及 NODE_USE_ENV_PROXY=1；Mini IM launcher 使用同一环境。NO_PROXY 覆盖 localhost、loopback、两台 Tailscale 地址及实际 LLM 内网地址。DSH 和工具继承环境，Node 在配置应用后刷新原生 HTTP/HTTPS/fetch，WebSocket 显式传 agent；配置秘密不复制进 Gateway plist。

社区用户可使用自己的普通 HTTP 代理地址，不依赖 Clash 名称、节点组、控制 API 或 TUN。正式公网探针读取服务持久代理配置并消费完整正文；显式直连诊断与业务验收分开。Cloudflare Tunnel 是独立的中心服务部署组件，当前 HTTP2/IPv6 TCP 出口直接经 Mini 的有线或 Wi-Fi 网卡；客户端 HTTP 代理成功不代表 Tunnel 已代理。操作见 [部署操作单](../../.claude/skills/prod-fleet-deploy/references/runbook.md#公网代理)。

## 源站与隧道

官网与 Mini 上的 IM 是同一套服务。用户在 Air 手动发起部署、将 Mini 固定生产 checkout 切到确认 SHA、重建前端并重启受管 IM 后，官网使用新版本；无需创建第二套公网实例。

| 项目 | 当前生产配置 |
|---|---|
| 公网入口 / `IM_PUBLIC_URL` | `https://im.nanoim.win` |
| IM LaunchAgent | `io.github.mrchen116.nano-multiagent.public-im` |
| IM launcher | Mini `~/.nanoassistant/bin/run-public-im.sh` → Node 运行时目录下 `bin/node apps/im-server/lib/main.js public-server`，cwd 为 Mini 固定生产 checkout |
| 源站 / worker | `127.0.0.1:8011` / 1 |
| 生产数据库 | Mini `~/.nanoassistant/im-data/im_service.sqlite3` |
| 附件 | 同一 `im-data/` 下的 `message-images/` 与 `uploads/`，保留目录内容及元数据 |
| 安装包清单 | Mini `~/.nanoassistant/node-release/`（`IM_NODE_RELEASE_DIR`）整组选择官网安装版本，所有入口使用同一 Release 及源码 SHA；[切换与验收](../../.agents/skills/prod-fleet-deploy/references/runbook.md#官网安装入口验收) |
| Tunnel LaunchAgent | `io.github.mrchen116.nano-multiagent.public-tunnel` |
| Tunnel | `nano-im-public`，配置 `~/.cloudflared/nano-im-public.yml` |
| Tunnel supervisor | 仓库 `scripts/prod_tunnel.py` 安装到 `~/.nanoassistant/bin/prod-tunnel.py`，原 LaunchAgent 使用独立 `~/.nanoassistant/runtime/tunnel-venv/bin/python` 启动 |
| Tunnel 出站 | `protocol: http2`、`edge-ip-version: "6"`，IPv6 TCP `7844` 经 Mini 有线 `en0` 或 Wi-Fi `en1` 直连 Cloudflare；不依赖系统代理或 Clash TUN，不自动切换 QUIC/IPv4 |
| metrics | `127.0.0.1:20241`，由同一受管 cloudflared 子 PID 监听；不对公网开放 |
| 健康恢复 | supervisor 每 5 秒检查配置和 IPv6 物理路由；两个边缘探测地址须同走 en0 或同走 en1。接口切换时重建子进程，期间连接会短暂中断。路由分裂、缺失或走虚拟接口时停止，恢复后自动启动。`/ready` 连续失败 30 秒则重建 cloudflared；检查、终止及重新握手另需时间 |
| Tunnel gate | `~/.nanoassistant/bin/prod-tunnel.py --ready` 检查启动条件；无该参数时核对 live 子 PID、metrics listener、四个已建立的 IPv6 TCP `7844` edge socket、HA=4、连接端点签名稳定，并验证公网 TLS/200 |
| Tunnel 路径 | HTTP2 / IPv6，跟随 Mini 系统物理路由；部署前执行已安装脚本的 `--ready`，普通服务部署采样 `--seconds 30`，路径、协议或恢复机制变更及故障恢复才采样 600 秒 |
| ingress | `im.nanoim.win` → `http://127.0.0.1:8011`，最后兜底 `http_status:404` |
| HTTPS 强制规则 | Cloudflare Single Redirect `IM — Force HTTPS`：仅该主机 HTTP → HTTPS，308，保留路径/query/请求方法 |
| 日志 | Mini `~/.nanoassistant/public-im.log`、`~/.nanoassistant/public-tunnel.log` |

两个 plist 均位于 Mini `~/Library/LaunchAgents/`，启用 RunAtLoad/KeepAlive。常规发布复用 launcher、plist、Tunnel 凭据和 DNS；不得用旧 `nohup uvicorn --host 0.0.0.0` 替换。TLS 在边缘终止，源站 loopback HTTP 是预期拓扑。

### Tunnel 验收分级

按实际运行变更选择验收，不把每次发布都当作隧道稳定性修复：

| 本次变更 | 验收要求 |
|---|---|
| 纯文档，不改变运行服务 | 文档与链接检查；不重启服务、不做运行验收 |
| 普通 IM、前端或完整舰队部署，Tunnel 出口、协议、cloudflared 版本及 supervisor 不变 | 部署前检查已配置的 HTTP2/IPv6 物理出口；完成后 `scripts/prod_tunnel.py --seconds 30`，并只读核对 HTTPS/API、实时连接及受影响页面/既有数据；遵循 [生产验证边界](../../.claude/skills/prod-fleet-deploy/references/runbook.md#生产验证范围与停止条件) |
| 只更新 Gateway 或 LLM 代理，Tunnel 不变 | 核对受影响服务、节点连接及已有调用日志；模型调用验证在隔离环境完成，不例行发送生产探针；无需例行 Tunnel 连续采样 |
| 修改 Tunnel 出口路由、协议/IP 家族、cloudflared 版本或 supervisor/恢复机制，或恢复已观察到的 Tunnel 故障 | 完成后 `scripts/prod_tunnel.py --seconds 600`；恢复机制演练优先在隔离环境完成，生产暂停与退出演练须有明确授权及限定窗口，随后开始连续采样 |

30 秒用于发布后短时间健康核对；600 秒用于隧道变更或故障恢复后的持续观察，两者都不是永久可用性的保证。采样窗口内有公网失败、HA 不足、路由变化、子 PID 替换或 edge TCP 端点签名变化即失败。生产 PID 必须持有 metrics listener 和四个已建立的 IPv6 TCP `7844` edge socket；授权回退 QUIC 时另保留双向流量与断连计数检查；临时 connector 不能替代生产 PID 的门禁。常规发布保留持续运行的 supervisor，不必重启 Tunnel 或注入故障。

公网规则不随 Git 代码发布而重建，但每次完整发布必须验证仍有效。308 不是 HSTS；当前未配置 HSTS，不得在验收中把二者混为一谈。账号准入、签名密钥、设备身份及数据库恢复是独立操作，普通 Feature 发布不重复首次迁移。

开发主仓可以独立切分支和构建。生产 checkout/数据根的 `.nano-production` 标记与两机本机 `protected_paths` 由 [开发配置](../development/local-development.md#本机开发配置)保护；生产版本切换仅由 Air 发起，开发和合并不触发部署。

## 日常入口

| 任务 | 去做 |
|---|---|
| 正式发版并更新全舰队 | 发布 Docker IM + GitHub Release → 更新 Mini 官网 IM/Web 并切换四份官网清单 → Mini 节点在 IM「设置 → 节点」一键更新，Air 在 Desktop「设置 → 通用与桌面」点「检查更新」（自动含 DMG 换装重启） |
| 仅更新 Mini IM / Web（或显式要求源码热修） | 按指定范围从已验证的源码 SHA 在 `prod-main` 构建并部署 |
| 只重启 IM / 某一侧 Gateway / LLM 代理 | 同一 skill 的「局部动作」表 |
| 改 Gateway 配置 | 目标机先 `stop`，改 config，再启动；运行中直接编辑可能被 token 回写覆盖，细节见 [`gateway.md`](gateway.md) |
| 排障 | [`troubleshooting.md`](troubleshooting.md)；结合两边 `gateway.log` 与 IM `~/.nanoassistant/public-im.log` |

mini 的 IM 签名密钥是生产持久状态：`~/.nanoassistant/im-jwt-secret`（权限 `0600`）。常规更新在停止 IM 前读取并复用它，不能临时生成。需要主动换钥时才覆盖这个文件。换钥使既有 access JWT 和尚未升级的 JWT refresh 失效，已升级的稳定浏览器 Cookie 可按服务端会话状态恢复。强制退出应撤销相应会话。IM 签名密钥与 Gateway 节点运行凭据属于不同身份边界，不应因此自动重新 bind 或重建节点身份。首次从旧目录升级时，先执行 [`PA workspace layout migration`](pa-workspace-layout-migration.md)，再按 [`prod-fleet-deploy` skill](../../.claude/skills/prod-fleet-deploy/SKILL.md) 完成启停与验收。

## 可用性判断

同时满足才视为舰队正常：

1. `https://im.nanoim.win/` TLS 验证通过并返回 200，本次前端资源及相关真实页面正确；HTTP 首页与登录 POST 均 308 跳转至同主机 HTTPS，保留路径/query。
2. 经官网认证的 `GET /im/v1/nodes` 中两个生产节点均为 `online` 且心跳新鲜；真实浏览器实时连接正常。
3. IM/Tunnel LaunchAgent 正常、源站只监听 Mini `127.0.0.1:8011`；MacBook Air 无 IM `:8011`。
4. 两边 `node.user_id` 等于 `GET /im/v1/me` 的用户 id；gateway 日志无持续的 `configured node owner differs`。
5. Mini 核对官网 IM 的 `prod-main` checkout/进程，以及无头托管 Gateway（`release.kind: managed`）的 LaunchAgent、发行版本与真实进程；Air 核对 Desktop 登录项、应用版本、当前激活发行包、唯一受管 Gateway 和旧自启入口退役。两者的 state 都应与进程 PID/process birth 对应，`ready=true`、`connected=true`，且 `runtime_pid` 为存活的 DSH 子进程。

## 飞书

保持现有节点的通道归属，不在常规部署中自动迁移或删除。2026-10-02 正式切换时 Mini 和 MacBook Air 都存在既有飞书通道；后续以 IM desired state 和实际节点注册为准，不能再按旧“仅 Mini”假设修改生产配置。

## IM 用户访问入口配置

IM 启动必须显式设置 `IM_PUBLIC_URL` 为用户实际打开 Web IM 的 HTTP(S) 绝对 URL；允许部署路径前缀，不允许凭据、query 或 fragment。它与 Gateway 的内部 `im_service.url` 独立。IM 在已认证的 `node.register` ACK 下发 `im_user_url`，Gateway 注册完成前不会启动依赖 IM 的 PA 工作；重连期间保留最近一次认证的入口，下一轮会话 runtime 使用新入口。

Gateway YAML 的 `node.execution_access_address` 可选，填写执行设备供用户访问的主机名或 IP（不含协议、端口、路径或凭据）；缺失时省略提示中的该行。此值仅提供访问事实，不开放监听端口、不授予文件权限，也不保证用户能访问任意服务。

升级前保留原配置并为 IM 增加 `IM_PUBLIC_URL`，先升级 IM 再升级 Gateway。旧 IM 未下发入口时，新 Gateway 报配置/版本不匹配，不采用内部连接地址猜测。回退代码时可保留新增环境变量；此配置说明不授权执行生产部署。

## 固定生产 checkout 与 DSH profile

Mini 的官网 IM 复用固定生产 checkout `prod-main`；Mini Gateway 改用官网无头托管安装包 `~/.nanoassistant/releases/<sha256>`（由官网 `/install.sh` 流程安装与更新）。更新 IM 前记录旧 SHA、确认 `prod-main` 干净，切到经 CI 验证的目标 SHA、安装锁定依赖、构建后端与前端并重启 IM；失败时回退记录的旧 SHA 并按备份恢复。回退涉及数据库时仍须遵守对应迁移的恢复契约，不能仅回退代码。

每个节点的持久 DSH profile 位于 `~/.nanoassistant/.dsh-runtime/<node_id>/profiles/nano/`。启动时由 Nano 生成插件与 provider 配置，并核对 dsh-integration、dsh-base 两个依赖软链接，过期或悬空链接更新到当前安装；正确链接保留，同名普通文件/目录明确报错且不覆盖。不能通过删除整个 DSH_HOME 修复路径；会话、配置、工作区和设备身份继续持久保留。

源码服务从带 SHA 的运行目录首次切换时，先停止旧 Gateway，再使用固定 checkout 启动，核对 LaunchAgent、live cwd、runtime profile 的依赖目标和 ready 状态后才回收旧目录。Codex 管理的 worktree 使用应用工具创建/归档；不直接改名导致应用附件元数据悬空。操作顺序见 [部署 runbook](../../.claude/skills/prod-fleet-deploy/references/runbook.md#固定生产-worktree)。
