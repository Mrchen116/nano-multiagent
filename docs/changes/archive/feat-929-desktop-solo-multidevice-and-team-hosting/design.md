# feat-929: Crewden Desktop 个人空间局域网/Tailscale 多端扫码直连与就地开启小团队邀请 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- Round 1 修订：收口 `R1-C1..C3`、`R1-W1..W5` 及 `R1-R1..R2`（新增宿主密钥保护的 `/im/v1/auth/solo-access-policy` 精确同步 `https://<Self.DNSName>`、局域网地址、`primary_host_node_id` 与 `share_origin`，移除 `https://*.ts.net` 通配并补齐 HTTPS `Secure` Cookie；闭合第二台 Desktop `pair-node`/`pair-redeem` 会话建立与自动绑节点及 CLI `pair` 单命令自举启动；服务端兜底未开团队托管时全入口新建助手默认 `owner_only`，前端改为基于 `authConfig.solo_mode` + `team_hosting_enabled` 门控；快捷范围切换走全量合并 + 公开风险确认；iOS 深链先验码/确认再切服并补 `NSLocalNetworkUsageDescription`；补 `nodes.revoked_at`、`/pair` SPA 白名单、单页前置网络卡片与 `web-im-and-agents.md` 同步）。
- Round 2 修订：收口 `R2-W1`、`R2-W2` 与 `R2-R1`（扩展 `apps/im-server/assets/install.sh` 支持 `--pairing-code <code>` 转调 `cli.js pair` 并以 `curl ... /install.sh ... --pairing-code <code>` 作为干净机器与已装机器通用的真实可执行 `cli_command`；在 `authUserSchema` / `userView` 投影 `is_solo_owner?: boolean` 使前端精确区分免密本机房主与有密受邀同事；收窄外部节点吊销后历史挂载助手为离线保留展示/可停用删除或重配恢复）。

## 现状分析

### 涉及范围

- **Desktop Rust 宿主（`apps/desktop`）**：
  - `apps/desktop/src/config.rs`：`PersistedHostConfig` 当前持久化 `workspace_mode`、`solo_im_port`、`last_remote_im_origin`，无 `solo_lan_enabled` 与 `solo_tailscale_enabled` 状态。
  - `apps/desktop/src/local_im.rs`：`start_and_bootstrap_solo_for_bundle` 当前固定以 `--host 127.0.0.1`、`IM_PUBLIC_URL=http://127.0.0.1:<port>`、`IM_REGISTRATION_MODE=closed` 启动受管 `apps/im-server`，尚无本机局域网 IPv4 探测、监听地址切换或本机 `tailscale` CLI / `tailscale serve` 生命周期编排。
  - `apps/desktop/src/host_server.rs`、`apps/desktop/src/updater.rs`、`scripts/build-desktop-archives.py`：`/desktop/v1/*` 尚未暴露本机多端网络暴露查询/切换接口，`forward_im_auth_establish` 仅拦截 `login`/`register`/`setup`（未包含 `pair-redeem`），`handle_deep_link_url` 未解析 `crewden-desktop://pair-node`；当前 `CURRENT_DESKTOP_SHELL_PROTOCOL` 为 macOS `3` / Windows `4`。
- **IM 服务端与共享契约（`apps/im-server`、`packages/product-contracts`）**：
  - `apps/im-server/src/main.ts`、`apps/im-server/src/server.ts`：`IM_SOLO_MODE=1` 当前硬拒绝非回环 `--host`，`ctx.authConfig.registrationMode` 在启动期固定为 `"closed"`，`allowedBrowserOrigins` 仅放行 `IM_PUBLIC_URL` 与静态 `IM_BROWSER_ORIGINS`；`server.ts:581` SPA 回退白名单尚未包含 `/pair`。
  - `apps/im-server/src/identity.ts`、`identity-routes.ts`、`agent-creation.ts`、`personal-agent-creation.ts`、`personal-agent.ts`、`control-routes.ts`、`db.ts`、`schema.sql`：
    - `soloBootstrapAccount()` 创建的唯一本地 Owner 密码随机未知、`personal_space_enabled = 1`、`membership_status = 'none'`、`is_company_admin = 0`，`company_initialization` 为空；
    - 服务端新建助手与 PA 的默认 `collaboration_scope` 在 `agent-creation.ts:260`、`personal-agent-creation.ts:53`（PA `agent_creation` 工具）与 `personal-agent.ts:691` 均为 `'team'`（仅桌面 WebView 前端此前传了 `'owner_only'`）；
    - `PATCH /im/v1/agents/:agent_id` 为带 `profile_version` 乐观锁的全量覆写接口，且从 `owner_only` 扩大到 `project`/`team` 要求 `confirm_scope_widen: true`（否则 `409 scope_widen_confirmation_required`），PA 仅允许 `owner_only | team`；
    - `nodes` 表当前无 `revoked_at` 列；`registerAccount()` 消费邀请码后默认 `membership_status = 'none'`。
- **Node 运行时与 CLI（`apps/node`）**：
  - `apps/node/src/device-binding.ts`、`apps/node/src/cli.ts`：`cli.ts` 的 `bind` 分支未像 `setup` 那样自动调用 `bootstrapNode` 初始化 `connections/<hash>/config.yaml`，且绑定成功后直接退出不启动后台守护进程，也尚未支持凭一次性 `pairing_code` 免浏览器完成第 3 步归属确认。
- **Web / Desktop 前端（`src/IM/frontend`）与原生 iOS（`src/IM/ios`）**：
  - `src/IM/frontend`：多处个人空间精简与默认 `owner_only` 逻辑直接使用仅在 Tauri 桌面窗口成立的 `isDesktopSoloMode()`，未读取 `authConfig.solo_mode` 与 `team_hosting_enabled`；`agent-channels-panel.tsx` 已具备安全的 `renderSafeQrSvg`。
  - `src/IM/ios`：`Transport.swift::ServerOrigin.parse` 在 Release 构建下拒绝全部 `http://`（`#if DEBUG` 下 `allowLoopback: true`），`Config/{Release,Debug}.plist` 未声明 `NSAllowsLocalNetworking` 与 `NSLocalNetworkUsageDescription`，`NanoIMApp.swift` 的 `switchOriginIfNeeded` 切服会立即登出并清空当前服务器本地 SQLite 缓存。
- **随包内置手册（`packages/personal-assistant/assets/skills/nanoassistant-docs`）**：
  - `references/getting-started.md` 与 `references/web-im-and-agents.md`（第 9 行“加入公司空间需申请并获批”）均需同步本机个人空间多设备扫码配对与开启团队邀请直入激活的新行为。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md)）**：`apps/desktop` 仅通过 HTTP/CLI 与受管 `apps/im-server` 和 `apps/node` 协作，不引入跨包私有 import；不内置或打包任何第三方 VPN 驱动（仅探测并调用用户本机已安装的 `tailscale` CLI）。
- **零信任回环自举与精确跨源信任红线**：即便开启局域网 `0.0.0.0` 监听或 `tailscale serve` 本地反向代理，宿主特权接口（`POST /im/v1/auth/solo-bootstrap` 与 `PUT /im/v1/auth/solo-access-policy`）必须继续严锁在桌面宿主进程内存中的 256-bit 随机密钥之下并拒绝任何反向代理转发头；**严禁通配信任全球共享后缀 `https://*.ts.net`**，仅精确放行宿主探测并同步的本机 `https://<Self.DNSName>` 与本机受控局域网 Origin。
- **范围红线**：宿主实体全端统一称为「节点 / Node」；按用户明确决定，「一键导出 Docker 迁移数据包」不在本 unit 实施（归入第三期 Unit 3）。
- **Agent Context 影响判断**：本 unit 不改动系统提示词固定前缀或工具 schema，仅同步更新随包内置手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 与 `references/web-im-and-agents.md`（Consumer：用户向 PA 咨询手机连接个人空间、新增第二节点、团队邀请是否需审批或助手默认可见范围时，PA 按 `SKILL.md` 路由 `skill_view` 按需读取；Context Lifecycle：静态随包参考文件，不进入常驻前缀，零 prompt cache 退化；Interactions：消除 `web-im-and-agents.md` 旧规则与本机团队邀请直入行为的冲突；Validation：`sync-builtin-skills.test.ts` + Gate 4 G1 `agent-context-review` 双文件一致性核对）。

### 可复用能力

- **复用 `auth_sessions` 实时吊销链**：`identity.ts::validSession` 与 `server.ts` `onSend` 已对每次请求校验 `s.revoked = 0`，置 `revoked = 1` 即可毫秒级吊销已配对手机访问。
- **复用 6 步 X25519 设备绑定与 `bootstrapNode` + `manageGateway`**：第二节点 CLI 接入复用 `bootstrapNode` 自举 `connections/<hash>/config.yaml`、6 步挑战应答（仅用一次性 `accept-pairing` 替代浏览器 JWT `accept`）与 `manageGateway('start')` 守护启动；第二台 Desktop 接入复用 `forward_im_auth_establish` 会话持久化与 `connectDesktopLocalNode()`。
- **复用 `canTeamContactAgent` 与个人空间隔离模型**：配合服务端在未开启团队托管期间强制默认 `owner_only`，房主开启团队邀请后既有 `personal:<owner_id>` 私聊与全部既有 PA/数字员工均默认保持 `owner_only` 私有，只有房主显式确认公开的数字员工才对同事可见。
- **复用 `qrcode@^1.5.4` 与 `renderSafeQrSvg`**：服务端产出二维码 SVG 字符串，前端安全投影 `<rect>`/`<path>`。

## 架构总览

```mermaid
flowchart LR
  subgraph HostMac["房主电脑 (Crewden Desktop Solo)"]
    UI["Desktop WebView\n(/settings/remote-access 单页流\n+ 菜单 / 个人菜单 / 节点页入口)"] <-->|"/desktop/v1/solo/network\n& /im/v1/solo/*"| RustHost["Rust Desktop Host\n(LAN IP 探测 + tailscale serve 管理)"]
    RustHost -->|"--host 127.0.0.1 或 0.0.0.0\nPUT /im/v1/auth/solo-access-policy\n(精确同步 allowed_origins + primary_node_id + share_origin)"| SoloIM["受管本机 IM\n(solo-im/im_service.sqlite3)"]
    SoloNode["本机主节点\n(connections/solo-local)"] -->|Loopback WS| SoloIM
    TS["本机 tailscale serve\n(https://<Self.DNSName>)"] -.->|反代至 127.0.0.1:<port>| SoloIM
  end

  Phone["本人手机\n(移动 Web /pair 或原生 iOS)"] -->|"10m 一次性 client 配对码\nPOST /im/v1/auth/pair-redeem"| SoloIM
  Node2["本人第二台节点\n(Desktop pair-node 或 CLI pair)"] -->|"Desktop: pair-redeem + local-node/connect\nCLI: bootstrap + X25519 accept-pairing + start"| SoloIM
  Colleague["受邀同事\n(Web / Desktop 加入团队)"] -->|"邀请链接 /register?invite=XXXX\n自动激活 active 团队成员"| SoloIM
```

## 关键决策

### D1：受控网络暴露（LAN 监听切换 + 本机 `tailscale serve` HTTPS 编排）与精确 Origin 同步
- **理由**：支持“仅开 Tailscale HTTPS”“仅开局域网”或“两者同开”三种组合，同时彻底杜绝通配 `*.ts.net` 跨租户凭证劫持风险：
  1. **Desktop 宿主网络配置与生命周期（含 `R1-R2` 自动清理/重绑）**：
     - `PersistedHostConfig` 新增 `#[serde(default)] pub solo_lan_enabled: bool` 与 `#[serde(default)] pub solo_tailscale_enabled: bool`。
     - 新增宿主契约 `GET /desktop/v1/solo/network` 与 `PUT /desktop/v1/solo/network`（递增 `CURRENT_DESKTOP_SHELL_PROTOCOL`：macOS `3 → 4`、Windows `4 → 5`）。
     - **本机局域网 IPv4 探测**：Rust 宿主提取本机活跃 RFC1918 私网 IPv4 列表，拼装 `http://<lan_ip>:<active_solo_port>`。
     - **平滑重绑 Solo IM**：当 `solo_lan_enabled` 变化时，在 `solo_transition_lock` 下优雅重启受管 `Solo IM`（开启时 `--host 0.0.0.0` + `IM_SOLO_ALLOW_LAN=1`，关闭时 `--host 127.0.0.1`），随后自动重刷 `solo-bootstrap`；Desktop 内部代理与本机 `Solo Node` 的 `runtime_im_origin` 恒为 `http://127.0.0.1:<active_solo_port>`。
     - **本机 `tailscale serve` 探测、重绑与退出清理**：按 `CREWDEN_TAILSCALE_BIN` → `PATH` → macOS `/Applications/Tailscale.app/Contents/MacOS/Tailscale` → Windows `C:\Program Files\Tailscale\tailscale.exe`（Windows 全程 `configure_hidden_command`）定位 CLI；执行 `tailscale status --json` 读取 `BackendState == "Running"` 与精确 `Self.DNSName`（去除末尾 `.`，形成唯一 `tailscale_origin = "https://<Self.DNSName>"`）。开启时先读 `tailscale serve status --json`，仅当 `443` 未占用或已指向本机 `127.0.0.1:<old_or_current_solo_port>` 时执行 `tailscale serve --bg --https=443 http://127.0.0.1:<active_solo_port>`；若已被其他本地服务占用则在 `tailscale_error` 返回可读诊断而不覆盖用户既有映射。当手动关闭开关、切离本机模式（`Solo → Remote`）停止 `Solo IM` 或应用退出时，若当前 `443` 映射指向本机 `solo_im_port` 则自动执行 `tailscale serve --https=443 off`；冷启动端口避让变更 `active_solo_port` 时自动重绑至新端口。
  2. **宿主向 `Solo IM` 精确同步访问策略（`PUT /im/v1/auth/solo-access-policy`，修复 `R1-C1` / `R1-W3` / `R1-W4`）**：
     - 新增仅在 `solo` profile 挂载的宿主内部路由 `PUT /im/v1/auth/solo-access-policy`，采用与 `solo-bootstrap` 完全相同的保护：非浏览器头 + 回环 socket + 无任何反向代理头（拒绝含 `x-forwarded-for`、`x-forwarded-proto`、`x-real-ip`、`tailscale-user-login`、`forwarded` 的请求）+ 256-bit `x-crewden-solo-bootstrap` 内存密钥恒定时间比对；同时在 Desktop `host_server.rs` 的 `/im/*` WebView 代理中与 `solo-bootstrap` 一并硬拦截返回 `403`。
     - 每次 `Solo IM` 启动完成、本机主节点 `solo-local/config.yaml` 绑定完成或 `PUT /desktop/v1/solo/network` 变更后，Rust 宿主立即调用该接口向 `Solo IM` 同步：
       - `allowed_origins: string[]`：仅包含当前开启的**精确** `https://<Self.DNSName>`（即使仅开启 Tailscale、未开局域网也会同步注入，**绝不通配放行 `https://*.ts.net`**）以及 `lan_enabled` 开启时的 `http://<lan_ip>:<active_solo_port>`；当 `IM_SOLO_ALLOW_LAN === "1"` 时服务端同时允许端口等于 `<active_solo_port>` 的本机同网段 RFC1918 `http://<private-ip>:<active_solo_port>`；一切其他公网或第三方 `*.ts.net` Origin 一律 `403 untrusted browser origin` 拒绝。
       - `share_origin: string | null`：当前首选对外可达基址（优先 `tailscale_origin`，其次 `primary_lan_origin`，均未开为 `null`）；`Solo IM` 在生成 `/im/v1/company/*` 邀请链接 `invite_url` 与成员重置密码链接 `reset_url` 时优先采用非空的 `share_origin`（不再拼出 `http://127.0.0.1:<port>` 死链）。
       - `primary_host_node_id: string | null`：从 `connections/solo-local/config.yaml` 读取的本机主节点 `node_id`（持久化至 `solo_team_hosting.primary_host_node_id`），作为主节点不可吊销的唯一权威判据。
     - **HTTPS 反代下的 `Secure` Cookie 适配**：`apps/im-server/src/identity-routes.ts` 写入浏览器 `im_refresh_<port>` Cookie 时，除 `ctx.publicUrl` 为 `https:` 外，当请求 `Origin` 已通过上述精确 `allowedBrowserOrigins` 校验且以 `https://` 开头（即来自本机 `https://<Self.DNSName>`）时自动附加 `Secure` 属性，局域网/回环 `http://` 访问保持非 `Secure`。

### D2：10 分钟一次性高熵配对码（手机客户端 + 第二台 Desktop / CLI 执行节点全闭环）与实时吊销
- **理由**：闭合手机 Web、原生 iOS、第二台 Crewden Desktop（macOS/Windows）与无桌面命令行节点四条真实接入路径，并保证吊销干净无悬空状态：
  1. **数据表、迁移与 SPA 路由白名单（修复 `R1-W3` / `R1-W4`）**：
     - `schema.sql` & `db.ts` 幂等迁移 `solo-multidevice-v1`：
       - 新建 `solo_pairing_codes(id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('client','node')), owner_user_id TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL, consumed_at INTEGER, consumed_session_id TEXT, consumed_node_id TEXT, created_at INTEGER NOT NULL)`；
       - `auth_sessions` 新增 `device_label TEXT`、`paired_via_code_id TEXT`、`created_at INTEGER`、`last_seen_at INTEGER`；
       - `nodes` 新增 `created_at TEXT` 与 `revoked_at INTEGER`（默认 `NULL`）。
     - `apps/im-server/src/server.ts:581` SPA 回退白名单正则加入 `pair`，使移动浏览器与 Desktop 直接打开 `/pair#code=...` 正常返回前端 `index.html`。
  2. **签发配对码（`POST /im/v1/solo/pairings`）**：
     - 仅限 `soloMode === true` 下的唯一本地 Owner 调用；校验传入 `share_origin` 属于当前已启用的受控 `https` / `private_http`（或隔离测试显式回环）；生成 60-bit 熵短码 `CRWD-XXXX-XXXX-XXXX`（仅存 SHA-256 `code_hash`，TTL `600s`）：
       - `kind = 'client'`（添加我的手机）：返回 `pair_url = "${share_origin}/pair#code=${code}"`、`ios_deep_link = "crewden://pair?im=${encodeURIComponent(share_origin)}&code=${code}"`、`qr_svg`；
       - `kind = 'node'`（添加其他节点，修复 `R1-C2`）：同时返回两条真实闭合路径的接入凭据：
         1) **桌面客户端一键配对深链**：`desktop_deep_link = "crewden-desktop://pair-node?im=${encodeURIComponent(share_origin)}&code=${code}"` 及网页入口 `pair_url = "${share_origin}/pair?kind=node#code=${code}"`；
         2) **命令行单行自举启动命令（干净机器与已装机器通用，修复 `R2-W1`）**：扩展 `apps/im-server/assets/install.sh` 解析可选 `--pairing-code <code>` 参数（传入时在末尾调用 `"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" pair --im-service-url "$NANO_ORIGIN" --pairing-code "$PAIRING_CODE"` 替代交互式 `setup`，并复用 `install.sh:66` 已装版本跳过重复下载的幂等逻辑），并在 `apps/im-server/src/install.ts` 允许 `soloMode` 且存在非回环 `share_origin`（含 `https` 与 `private_http`）时下发替换了真实 `share_origin` 的 `/install.sh`；`cli_command` 返回真实可直接执行的 `"curl -fsSL '${share_origin}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code ${code}"`（仓库开发与离线隔离 E2E 亦可直接调用 `node apps/node/lib/cli.js pair --im-service-url ${share_origin} --pairing-code ${code}`）。
  3. **客户端会话兑现（`POST /im/v1/auth/pair-redeem`）与 Desktop 宿主会话拦截（修复 `R1-C2` / `R1-W2`）**：
     - `packages/product-contracts/src/desktop-http.ts` 与 `apps/desktop/src/host_server.rs` 将 `POST /im/v1/auth/pair-redeem` 纳入 `forward_im_auth_establish` 拦截列表：当第二台 Crewden Desktop WebView 调用 `pair-redeem` 时，Rust 宿主自动提取并持久化 `refresh_token` 至 `sessions.json[storage_key]`，随后剥离 `refresh_token` 返回给 WebView，与 `login`/`register` 完全一致。
     - `POST /im/v1/auth/pair-redeem` 支持兑现未过期未消费的 `client` 配对码，或由第二台 Crewden Desktop（传 `bind_desktop_node: true`）兑现 `node` 配对码建立该第二台电脑的 Owner 宿主会话（原子标记消费并签发独立 `auth_sessions`）。
     - **第二台 Crewden Desktop（macOS & Windows 双端）`pair-node` 闭环**：`apps/desktop/src/host_server.rs::handle_deep_link_url` 在 macOS 与 Windows 统一识别 `crewden-desktop://pair-node?im=<origin>&code=<code>`：校验 `<origin>` 非公网明文 HTTP 后，复用深链切服确认状态弹出用户确认（绝不静默切离第二台电脑当前工作区），用户确认后切换宿主 `im_origin` 并导航至 `/pair?kind=node#code=<code>` → WebView 调用 `POST /im/v1/auth/pair-redeem` 建立宿主持久化会话 → `/pair` 页随即自动调用 `connectDesktopLocalNode()`（`POST /desktop/v1/local-node/connect`）完成第二台电脑受管本地节点的 X25519 绑定与 `NodeSupervisor` 长期保活！
     - **命令行节点 `pair` 单命令自举启动闭环（`apps/node`）**：`apps/node/src/cli.ts` 新增 `pair` 子命令（`--im-service-url <origin> --pairing-code <code> [--config <path>] [--foreground]`）：① 若目标 `config.yaml` 不存在，自动调用 `bootstrapNode(origin, resolvedConfigPath)` 创建隔离连接目录与密钥（绝不抛 `ENOENT`）；② 调用 `bindDevice(..., { pairingCode })` 走通 `start → prove → POST /im/v1/device-binding/accept-pairing（原子消费未消费的 node 配对码）→ prepare → commit → recover`；③ 绑定成功后立即调用 `manageGateway('start', ...)` 启动后台常驻节点（`--foreground` 时当前进程直连上线）。
     - **原生 iOS 客户端安全配对（修复 `R1-W2`）**：
       1) `Transport.swift::ServerOrigin.parse` 显式保留 `#if DEBUG` 下的 `allowLoopback: true`（`127.0.0.1` / `localhost` / `::1`），并在正式与调试构建统一放行严格校验的 RFC1918 私网 IPv4（`10/8`、`172.16/12`、`192.168/16`）与 `.local` HTTP（公网明文 HTTP 继续拒绝）；`src/IM/ios/Config/Release.plist` 与 `Debug.plist` 同时配置 `NSAppTransportSecurity.NSAllowsLocalNetworking = true` 与 `NSLocalNetworkUsageDescription`；
       2) `NanoIMApp.swift` 收到 `crewden://pair?im=<origin>&code=<code>` 时，若当前已登录某台服务器且 `<origin>` 与当前服务器不同，**先弹出确认弹窗**，绝不静默调用 `switchOriginIfNeeded`；用户确认后（或当前处于未登录态时），先向目标 `<origin>` 请求 `POST /im/v1/auth/pair-redeem` 验码成功拿到新 `ProgramSession`，**仅在兑现成功后**才切换 `ServerOrigin`、清理旧分区缓存并落盘新会话直入主聊天（无效或过期配对码绝不销毁既有登录态与本地聊天库）；`AuthView.swift` 同步提供手动输入配对码免密登录入口。
  4. **主节点权威保护与已配对设备/节点干净吊销（修复 `R1-W3`）**：
     - `GET /im/v1/solo/devices` 查询当前 Owner 名下 `nodes WHERE owner_id = ? AND revoked_at IS NULL`（以 `solo_team_hosting.primary_host_node_id` 精确匹配标记本机主节点 `kind: 'host_node', revocable: false`；若宿主尚未上报且仅存在唯一在线回环节点则兜底保护首个节点，其余节点为 `kind: 'paired_node', revocable: true`）及 `auth_sessions WHERE user_id = ? AND paired_via_code_id IS NOT NULL AND revoked = 0 AND expires_at > now`（`kind: 'client_session', revocable: true`）。
     - `POST /im/v1/solo/devices/:device_id/revoke`：
       - `client:<session_id>`：置 `auth_sessions.revoked = 1` 并删除关联 `auth_ws_tickets`，该手机会话立即 401 失效并从活跃配对列表移除；
       - `node:<node_id>`：若命中 `primary_host_node_id` 返回 `409 cannot_revoke_primary_host_node`；否则在单事务内置 `nodes.revoked_at = now(), status = 'offline', relay_enabled = 0`、清空 `node_binding_state.runtime_token_hash = NULL` 并递增 `node_epoch`、清理 `node_credential_keys`、若 `users.default_entry_node_id === node_id` 则回退至 `primary_host_node_id`，随后通知 `ctx.gateway` 立即关闭该 `node_id` 的活跃 Gateway WebSocket。`/im/v1/nodes` 与 `/im/v1/solo/devices` 默认过滤 `revoked_at IS NULL`（不再残留死节点），而曾挂载在该节点上的 `agent_profiles` 在 `/im/v1/agents` 中保留展示并标注所属节点已吊销/离线（支持房主查看配置、停用/删除，或在该节点重新配对绑定后自动恢复在线，不引入跨节点 `node_id` 迁移）；该机器日后重新配对绑定时 `deviceCommit` 自动清除 `revoked_at = NULL`。

### D3：服务端兜底默认私有、就地开启邀请制小团队与无损助手范围切换
- **理由**：确保无论助手由桌面、已配对手机还是 PA 聊天工具创建，在开启团队邀请前一律严守 `owner_only` 私有边界，且多端界面状态一致：
  1. **服务端默认私有兜底（修复 `R1-C3`）**：
     - 在 `apps/im-server` 新增 `isSoloPersonalOnly(ctx)`（`ctx.soloMode && !isSoloTeamHostingActive(ctx.db)`）：当处于尚未开启团队托管的本机个人模式时，`agent-creation.ts`（`POST /im/v1/agents`）、`personal-agent-creation.ts`（PA `agent_creation` 工具）与 `personal-agent.ts`（`POST /im/v1/personal-agent`）将缺省（及任意客户端提交的）`collaboration_scope` 统一收敛为 **`'owner_only'`**，并拒绝 `POST /im/v1/company/join`（`409`），从根源保证经 PA 对话、手机 Web 或原生 iOS 创建的任何助手均以 `'owner_only'` 落盘至 Node `config.yaml` 与 IM `agent_profiles`。
     - 首次开启团队邀请执行 `initializeCompanyInTransaction(owner.id)` 前，额外断言/兜底房主名下既有 `agent_profiles` 保持 `'owner_only'`，确保开启瞬间零意外公开。
  2. **动态注册策略与统一 `team-hosting` 接口（修复 `R1-W1`）**：
     - 新增 `solo_team_hosting(singleton INTEGER PRIMARY KEY CHECK(singleton = 1), invite_enabled INTEGER NOT NULL DEFAULT 0, active_invite_id TEXT, primary_host_node_id TEXT, share_origin TEXT, allowed_origins_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL)`；
     - `GET /im/v1/auth/config` 在 `soloMode` 下动态返回 `solo_mode: true`、`team_hosting_enabled: boolean`（`invite_enabled === 1` 或已存在其他有效团队成员）与 `registration_mode: invite_enabled ? 'invite' : 'closed'`；
     - `GET /im/v1/solo/team-hosting` 与 `PUT /im/v1/solo/team-hosting`（请求 `{ invite_enabled?: boolean, rotate_invite?: boolean }`）统一返回：`{ invite_enabled: boolean, team_hosting_enabled: boolean, invite_id: string | null, invite_code: string | null, invite_url: string | null, created_at: number | null }`（其中 `invite_url` 仅在 `share_origin` 非空时拼装 `${share_origin}/register?invite=${invite_code}`，未开启任何对外网络时返回 `null`）；
     - 受邀同事在 `soloMode && invite_enabled` 下凭有效邀请码调用 `POST /im/v1/auth/register` 注册时，同事务自动置 `membership_status = 'active'` 直入聊天工作台；关闭 `invite_enabled` 立即将 `registration_mode` 切回 `'closed'` 并吊销 `active_invite_id`。
  3. **前端基于 `user.is_solo_owner` + `authConfig.team_hosting_enabled` 的精确角色门控与单页前置布局（修复 `R1-C3` / `R1-W1` / `R1-W4` / `R1-R1` / `R2-W2`）**：
     - `packages/product-contracts/src/im-identity-http.ts`（`authUserSchema`）与 `apps/im-server/src/identity.ts`（用户序列化视图）新增可选布尔字段 `is_solo_owner?: boolean`（仅当 `soloMode === true` 且该账号为唯一本地自举房主时返回 `true`，受邀注册的同事及非 Solo 实例返回 `false` 或省略）。
     - 拆分为三层职责正交的状态辅助函数，彻底避免误伤受邀同事：
       - `isSoloHostDesktop()`（`isDesktopSoloMode()`）：仅在房主本机 Tauri 桌面宿主窗口为 `true`，控制隐藏桌面宿主「退出登录」及开放 `/settings/remote-access` 顶部的本机网络硬件开关（已配对手机浏览器与受邀同事自己的客户端均正常保留「退出登录」）；
       - `isSoloOwnerSession()`（`Boolean(user?.is_solo_owner || isDesktopSoloMode())`）：仅对本机唯一房主（桌面窗口及房主已配对手机端）为 `true`，控制展示 `/settings/remote-access` 系列入口（「邀请同事 / 多设备」「多设备与团队邀请」「连接手机或其他节点」）、隐藏免密房主不适用的密码/邮箱/OAuth `<AccountSecurityCard />` 及「申请加入公司」；**受邀注册的同事（`user?.is_solo_owner !== true`）绝不展示 `/settings/remote-access` 房主管理入口（避免点入 `403`），完整保留同事自身的密码修改安全卡、退出登录与 `/settings/nodes` 标准节点连接指引**；
       - `isSoloPersonalOnly()`（`isSoloOwnerSession() && !authConfig?.team_hosting_enabled && user?.membership_status !== 'active'`）：仅在房主尚未开启团队托管阶段隐藏聊天栏「同事」标签、`/people`、`/settings/company` 与 `CollaborationScopeField` 并将新建助手默认设为 `'owner_only'`；一旦开启团队托管，`isSoloPersonalOnly()` 在桌面 WebView 与房主手机端同步变为 `false`，立即解锁「同事」标签、`/people`、`/settings/company` 及新建/编辑助手的多档范围选择。
     - **`/settings/remote-access`（「多设备与团队邀请」）采用无隐藏标签的单页自上而下布局**：
       1) **顶部首卡「对外访问开关」**：固定展示「Tailscale HTTPS（推荐）」与「局域网访问（同 Wi-Fi）」两个开关及当前生效的对外地址胶囊（在已配对手机浏览器上以只读状态展示当前连接地址，开关仅在桌面宿主可操作）；
       2) **中左卡「连接我的手机与其他节点」** + **「已配对设备与节点」列表**：当 `active_share_origin === null` 时按钮禁用并在卡片内高亮引导「请先在上方开启 Tailscale HTTPS 或局域网访问」；开启后支持一键生成手机二维码或节点配对码（展示桌面一键深链与命令行单行命令）及实时吊销；
       3) **中右卡「邀请同事加入（开启本机小团队）」**：当 `active_share_origin === null` 时在开关旁内联提示先开启上方网络入口（绝不生成或复制 `http://127.0.0.1` 链接）；开启后展示可一键复制/重新生成的 `${active_share_origin}/register?invite=...` 邀请链接，并列出房主全部助手（**PA 仅渲染 `私有（推荐）` / `团队公开` 两档，普通数字员工渲染 `私有` / `项目级` / `团队公开` 三档**）：点击切换时先拉取 `GET /im/v1/agents/:agent_id/config?source=mirror` 合并完整配置字段（完整保留 `description`、`default_model`、`model_fallbacks` 等全部既有属性），若从 `owner_only` 放宽至 `project` 或 `team` 则先弹出简洁的公开确认提示，确认后带 `confirm_scope_widen: true` 调用 `PATCH /im/v1/agents/:agent_id`（若挂载节点离线收到 `503` 则原位 Toast 提示节点离线而不丢失原状态）。
     - **入口文案对齐（`R1-R1`）**：聊天栏 `+` 菜单提供「邀请同事 / 多设备」与「加入团队」；个人菜单（`UserMenu` / `MePage`）提供「多设备与团队邀请」与「加入团队」；账号页保留「加入团队」并提供「多设备与团队邀请」跳转；节点页 `/settings/nodes` 顶栏提供「连接手机或其他节点」。

## 接口与数据流

### 1. Desktop 宿主契约增量（`packages/product-contracts/src/desktop-http.ts`）

- `GET /desktop/v1/solo/network` → `SoloNetworkStatus`:
  ```ts
  {
    lan_enabled: boolean,
    lan_origins: string[],
    primary_lan_origin: string | null,
    tailscale_installed: boolean,
    tailscale_running: boolean,
    tailscale_enabled: boolean,
    tailscale_dns_name: string | null,
    tailscale_origin: string | null,
    tailscale_error: string | null,
    active_share_origin: string | null,
  }
  ```
- `PUT /desktop/v1/solo/network`（请求 `{ lan_enabled?: boolean, tailscale_enabled?: boolean }`，响应 `SoloNetworkStatus`）。
- Desktop 宿主认证建立代理新增拦截 `POST /im/v1/auth/pair-redeem`（持久化 `refresh_token` 至 `sessions.json`）；宿主 `/im/*` WebView 透明代理拦截 `/im/v1/auth/solo-bootstrap` 与 `/im/v1/auth/solo-access-policy` 返回 `403`。

### 2. IM 服务端契约增量（`packages/product-contracts/src/im-*.ts`）

- `PUT /im/v1/auth/solo-access-policy`（`requires: 'solo'`，仅限宿主内存密钥 + 回环无反代头调用，`identity` 域）：
  - Request: `{ allowed_origins: string[], share_origin?: string | null, primary_host_node_id?: string | null }`
  - Response: `{ ok: true }`
- `GET /im/v1/auth/config`：响应新增可选 `team_hosting_enabled?: boolean`；`authUserSchema`（`/im/v1/auth/me`、登录/配对返回 `user`）新增可选 `is_solo_owner?: boolean`。
- `POST /im/v1/solo/pairings`（Owner Bearer 鉴权，`identity` 域）：
  - Request: `{ kind: 'client' | 'node', share_origin: string, label?: string }`
  - Response: `{ pairing_id: string, kind: 'client' | 'node', code: string, share_origin: string, pair_url: string, ios_deep_link: string | null, desktop_deep_link: string | null, cli_command: string | null, qr_svg: string, expires_at: number }`
- `POST /im/v1/auth/pair-redeem`（公开自管理鉴权 + 限流，`identity` 域）：
  - Request: `{ code: string, device_name?: string, bind_desktop_node?: boolean }`
  - Response: 浏览器会话返回 `{ access_token, user, kind: 'client' | 'node' }` + HttpOnly（HTTPS 来源自动 `Secure`）Cookie；程序/Desktop 宿主会话返回 `{ access_token, refresh_token, user, kind: 'client' | 'node' }`
- `POST /im/v1/device-binding/accept-pairing`（公开自管理鉴权 + 限流，`device` 域）：
  - Request: `{ browser_token: string, pairing_code: string }`
  - Response: `{ ok: true, target_user_id: string, target_owner: string }`
- `GET /im/v1/solo/devices`（Owner Bearer 鉴权，`identity` 域）：
  - Response: `{ items: Array<{ device_id: string, kind: 'host_node' | 'paired_node' | 'client_session', name: string, status: 'online' | 'offline' | 'active', subtitle: string, created_at: number | null, last_seen_at: number | null, revocable: boolean }> }`
- `POST /im/v1/solo/devices/:device_id/revoke`（Owner Bearer 鉴权，`identity` 域）：
  - Response: `{ revoked: true, device_id: string }`
- `GET /im/v1/solo/team-hosting` & `PUT /im/v1/solo/team-hosting`（Owner Bearer 鉴权，`identity` 域）：
  - `PUT` Request: `{ invite_enabled?: boolean, rotate_invite?: boolean }`
  - Response: `{ invite_enabled: boolean, team_hosting_enabled: boolean, invite_id: string | null, invite_code: string | null, invite_url: string | null, created_at: number | null }`

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 新增公开配对页 `/pair`（服务端 SPA 白名单放行，支持手机扫码免密直入 `/chat`、唤起原生 iOS 及第二台 Desktop 自动串联 `connectDesktopLocalNode`），新增单页前置网络布局的 `/settings/remote-access`（「多设备与团队邀请」：网络开关、手机与节点 10 分钟一次性二维码配对、设备/节点吊销、团队邀请开关及带全量合并与公开确认的助手可见范围胶囊），统一以 `authConfig.solo_mode` + `team_hosting_enabled` 控制个人空间精简与团队界面解锁。 |
| `Desktop (macOS)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `4`，持久化 `solo_lan_enabled` / `solo_tailscale_enabled`，实现局域网 IPv4 探测、`Solo IM` `127.0.0.1` ↔ `0.0.0.0` 平滑切换、本机 `tailscale` CLI 探测与 `tailscale serve` 自动配置/端口重绑/切服退出清理，通过 `PUT /im/v1/auth/solo-access-policy` 精确同步 `https://<Self.DNSName>`、`primary_host_node_id` 与 `share_origin`，拦截 `POST /im/v1/auth/pair-redeem` 持久化宿主会话，并在 `handle_deep_link_url` 支持带确认的 `crewden-desktop://pair-node` 切服绑节点深链。 |
| `Desktop (Windows)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `5`，与 macOS 完整共享上述局域网切换、`tailscale.exe`（`configure_hidden_command`）探测与 `tailscale serve` 生命周期、`solo-access-policy` 同步、`pair-redeem` 会话持久化及带确认的 `crewden-desktop://pair-node` 深链支持。 |
| `iOS` | `native-sync` | 原生 iOS 客户端同步生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，在 `Transport.swift::ServerOrigin.parse` 保留 `#if DEBUG` 回环并放行严格校验的 RFC1918 私网 IPv4 与 `.local` HTTP（拒绝公网明文 HTTP），在 `Release.plist`/`Debug.plist` 配置 `NSAllowsLocalNetworking = true` 与 `NSLocalNetworkUsageDescription`，并在 `NanoIMApp.swift` 与 `AuthView.swift` 支持先验码/跨服确认再切服落盘的 `crewden://pair?im=...&code=...` 深链与手动配对码免密登录，通过 `xcodebuild` 编译校验。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 新增 `pair` CLI 子命令（自动 `bootstrapNode` 初始化配置目录 + 6 步 X25519 `accept-pairing` 绑定 + `manageGateway('start')` 启动常驻守护进程，支持 `--foreground`），使无头/命令行第二节点单行命令即可完成绑定并上线。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约、安全边界与内置手册审查 | 1) 仅开启 Tailscale HTTPS（关闭局域网）及开启局域网时，`solo-access-policy` 是否精确放行本机 `https://<Self.DNSName>`（拒绝任意其他 `https://attacker.ts.net` 与公网 Origin）、附加 HTTPS `Secure` Cookie 且 `solo-bootstrap` / `solo-access-policy` 严拒反代转发头与 WebView 代理；2) 客户端与节点一次性配对码是否满足高熵哈希、10 分钟过期、单次原子消费、限流防爆破，CLI `pair` 与第二台 Desktop `pair-node`/`pair-redeem` 是否完整闭合，吊销后会话/节点是否立即断连且 `nodes.revoked_at` 不残留死节点、主节点权威受保；3) 开启团队邀请前经 Web、手机或 PA `agent_creation` 工具创建的助手是否均由服务端强制默认 `owner_only`，快捷范围切换是否无损保留配置并履行公开确认；4) 五端契约生成、`shell_protocol` 递增、iOS 先验码/确认切服与 `getting-started.md` + `web-im-and-agents.md` 双参考页同步是否一致。 | `change-code-review` + `agent-context-review`（Gate 4，合并审查代码 diff、delta-spec 与两份内置手册静态资产） | 静态 diff + `apps/im-server` / `apps/node` / `apps/desktop` (`cargo test`) / 前端 Vitest / 原生 iOS `xcodebuild` + `pnpm check:client-contracts` + `pnpm inventory:contracts` + `pytest tests/contract/` + `./scripts/docs-check`。 |
| G2：多端扫码配对、第二节点协同与就地建团真实旅程及体验审查 | 1) 个人空间聊天 `+` 菜单、个人菜单、账号页与节点页入口是否显眼清晰，`/settings/remote-access` 顶部前置网络开关在未开启时是否正确引导且绝不暴露 `127.0.0.1` 死链；2) 分别验证仅开启 Tailscale HTTPS 与开启局域网访问后，独立手机上下文（`390×844`）直访 `/pair#code=...` 能否零密码进入同一 Owner 空间收发真实助手消息，并在点击「吊销」后立即 401 失效；3) 第二个独立 `apps/node` 进程执行单行 `pair` 命令后能否自动自举配置、完成 X25519 绑定并在线协同，吊销后干净移除；4) 开启「团队邀请」并通过全量合并+公开确认将指定数字员工设为「团队公开」（PA 保持私有）后，独立同事上下文凭邀请链接注册能否免二次审批直入工作台、与房主及公开助手对话且看不到房主私人历史与私有 PA。 | `product-journey-review` + `frontend-experience-review`（Gate 4，共享 `--isolated-root` 真实运行栈与关键旅程录屏） | 在 `--isolated-root` 启动真实 Rust Desktop 宿主（内置 Solo IM + 主节点 + 受控 `CREWDEN_TAILSCALE_BIN` / LAN 监听）+ 第二独立 `apps/node` `pair` 进程 + 真实模型配置，使用多独立 Playwright 上下文（房主桌面 `1440×900`、手机移动视口 `390×844`、受邀同事 `1440×900`）走通端到端旅程，留存关键截图与带指针的 MP4 关键旅程录屏（`~/.cache/nano-evidence/journeys/feat-929-desktop-solo-multidevice-and-team-hosting/`）。 |

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 修订既有本机个人空间界面精简条款（保留账号页「加入团队」，明确聊天 `+` 菜单、个人菜单与节点页的显眼多端/邀请入口及开启团队托管后的界面解锁），并新增 1 条 Requirement（`Desktop 本机个人空间支持局域网与 Tailscale 多端一次性配对及原地开启邀请制小团队`）。
- `im/auth-tenancy`: [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md) — 新增 1 条 Requirement（`受管本机模式支持一次性免密配对兑现、设备吊销与原地开启受邀团队注册`）。
- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md) — 新增 1 条 Requirement（`iOS 客户端支持受控私网局域网连接与一次性配对码免密接入本机空间`）。
- `im/spec`: [specs/im/spec.md](specs/im/spec.md) — 同步 `Auth and Tenancy`（`24 → 25`）、`iOS Client`（`33 → 34`）与 `Desktop Client`（`10 → 11`）的索引摘要与 Requirement 计数。

## 风险与回退

- **风险 1：`tailscale serve` 反代来自 `127.0.0.1` 或通配 `*.ts.net` 引发跨站/反代越权**
  - 缓解：`solo-bootstrap` 与 `solo-access-policy` 均强校验宿主内存随机 256-bit 密钥并拒绝携带任何反代头的请求；浏览器跨源仅精确放行宿主探测同步的本机 `https://<Self.DNSName>`，严禁通配信任 `*.ts.net`。
- **风险 2：房主在开启团队邀请前通过 PA 聊天或手机端创建的助手在开团瞬间意外公开**
  - 缓解：服务端在未开启团队托管时将全创建入口（含 PA `agent_creation` 工具）的 `collaboration_scope` 统一兜底为 `owner_only`，并在首次初始化团队托管时二次校验，只有房主显式履行公开确认的助手才对同事可见。
- **风险 3：切换局域网监听重启 `Solo IM` 或端口避让导致 `tailscale serve` 悬空**
  - 缓解：复用 `solo_transition_lock` 串行化重启并重刷宿主会话与 `solo-access-policy`；端口避让、切往远端团队服或退出应用时自动重绑或关闭 `tailscale serve`。
- **回退方案**：关闭局域网与 Tailscale 开关即可立即退回纯 `127.0.0.1` 单机回环监听并清理 `tailscale serve`；整 unit 可独立回滚。

## 一次性部署迁移

无。新增表 `solo_pairing_codes`、`solo_team_hosting` 及 `auth_sessions` / `nodes` 扩展列均由 `apps/im-server/src/db.ts` 启动期幂等迁移 `solo-multidevice-v1` 自动完成。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Desktop 宿主（内置 Solo IM + 主节点 + 受控 Tailscale 探针） | `cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --stop` | `CREWDEN_TAILSCALE_BIN="$MOCK_TS_BIN" IM_OFFICIAL_RELEASE_FALLBACK=0 cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --headless-host --seed-archives-dir "$SEED_DIR"` | `curl -fsS -H "x-crewden-reload-token: $RELOAD_TOKEN" "http://127.0.0.1:${HOST_PORT}/desktop/internal/status"` 且 `GET /desktop/v1/solo/network` 返回 `200` |
| 第二独立执行节点（验证单命令 `pair` 自举绑定上线） | `node apps/node/lib/cli.js stop --config "$NODE2_DIR/config.yaml"` | `node apps/node/lib/cli.js pair --config "$NODE2_DIR/config.yaml" --im-service-url "$SHARE_ORIGIN" --pairing-code "$NODE_PAIR_CODE"` | 在房主 `/settings/nodes` 与 `GET /im/v1/solo/devices` 观察到第二节点 `status="online"` |

**Review 驱动方式**：在独立隔离目录 `$ISO_ROOT` 启动真实 Rust Desktop 宿主（绝不触碰宿主机生产目录或真实 Tailscale 配置），用三组独立 Playwright 上下文分别模拟房主桌面（`1440×900`）、本人手机（`390×844` 直访 `/pair#code=...`）与受邀同事（`1440×900` 直访 `/register?invite=...`），结合第二独立 `apps/node` `pair` 进程，走通 Tailscale/LAN 开启、手机扫码免密直入与吊销、第二节点单命令配对上线与吊销、开启团队邀请后公开助手协作与私有 PA 隔离全链路，并录制关键旅程 MP4 视频。

**验收前置**：Node 24+、pnpm 11.7.0、Rust toolchain、Xcode Simulator SDK、`ffmpeg` + Playwright Chromium。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 个人空间局域网/Tailscale 多端一次性配对与就地小团队邀请闭环 | - | - | `packages/product-contracts`（含生成契约）、`apps/im-server`、`apps/node`、`apps/desktop`、`src/IM/frontend`、`src/IM/ios`、`packages/personal-assistant/assets/skills/nanoassistant-docs` 及测试 | `[reviewer]` 1) 个人空间聊天 `+` 菜单、个人菜单、账号页与节点页均提供清晰入口直达单页前置网络布局的 `/settings/remote-access`，仅开 Tailscale HTTPS 或开启局域网访问均可正常工作，未开网络时清晰引导且绝不复制 `127.0.0.1` 死链，第三方 `*.ts.net` 与未授权设备无法越权；2) 生成 10 分钟一次性手机配对二维码/配对码后，独立手机上下文（`390×844` 直访 `/pair#code=...`）免密码直入同一 Owner 工作台收发真实消息，重复兑现被拒，点击「吊销」后手机会话立即 401 失效；原生 iOS 支持受控私网 HTTP 及先验码/跨服确认再切服的配对接入；3) 生成 10 分钟一次性节点配对码后，第二 `apps/node` 执行单行 `pair` 命令自动自举配置、完成 X25519 绑定并启动常驻上线（Desktop 双端亦支持 `pair-node`/`pair-redeem` 确认切服自动绑节点），主节点权威不可误吊销，外部节点吊销后干净移除；4) 开启团队邀请前全渠道（含 PA 聊天工具与手机端）新建助手默认 `owner_only` 私有，开启「团队邀请」并经公开确认将指定数字员工设为「团队公开」（PA 保持私有）后，独立同事上下文凭邀请链接注册免二次审批直入聊天，可与房主及公开助手对话且看不到房主私人历史与私有 PA，关闭开关阻止新注册。<br>`[worker]` 1) `apps/im-server` 单测覆盖 `solo-access-policy` 精确 Origin 与 `Secure` Cookie、拒绝第三方 `*.ts.net` 与反代头、`/pair` SPA 回退、配对码过期/重放/限流、客户端与外部节点吊销（`nodes.revoked_at`）、服务端未开团全入口默认 `owner_only` 及团队邀请注册自动激活；2) `apps/node` 单测覆盖 `pair` 命令自动 `bootstrapNode` + `--pairing-code` X25519 绑定与上线；3) `apps/desktop` Cargo 测试覆盖 LAN IP 探测、`127.0.0.1` ↔ `0.0.0.0` 平滑切换、`tailscale serve` 配置/端口重绑/切服退出清理、`pair-redeem` 会话持久化、`pair-node` 深链确认及 `shell_protocol` 递增（macOS 4 / Windows 5）；4) 内置手册双文件同步、前端 Vitest、原生 iOS `xcodebuild`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pytest tests/contract/`、`./scripts/docs-check` 全绿，并产出隔离实栈截图与 MP4 关键旅程录屏。 |
