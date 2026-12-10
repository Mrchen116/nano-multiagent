# feat-929: Crewden Desktop 个人空间局域网/Tailscale 多端扫码直连与就地开启小团队邀请 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **Desktop Rust 宿主（`apps/desktop`）**：
  - `apps/desktop/src/config.rs`：`PersistedHostConfig` 当前持久化 `workspace_mode`、`solo_im_port`、`last_remote_im_origin`，无 `solo_lan_enabled` 与 `solo_tailscale_enabled` 状态。
  - `apps/desktop/src/local_im.rs`：`start_and_bootstrap_solo_for_bundle` 当前固定以 `--host 127.0.0.1`、`IM_PUBLIC_URL=http://127.0.0.1:<port>`、`IM_REGISTRATION_MODE=closed` 启动受管 `apps/im-server`，尚无本机局域网 IPv4 探测、监听地址切换或本机 `tailscale` CLI / `tailscale serve` 生命周期编排。
  - `apps/desktop/src/host_server.rs`、`apps/desktop/src/updater.rs`、`scripts/build-desktop-archives.py`：`/desktop/v1/*` 尚未暴露本机多端网络暴露查询/切换接口；当前 `CURRENT_DESKTOP_SHELL_PROTOCOL` 为 macOS `3` / Windows `4`。
- **IM 服务端与共享契约（`apps/im-server`、`packages/product-contracts`）**：
  - `apps/im-server/src/main.ts`、`apps/im-server/src/server.ts`：`IM_SOLO_MODE=1` 当前硬拒绝非回环 `--host`，`ctx.authConfig.registrationMode` 在启动期固定为 `"closed"`，`allowedBrowserOrigins` 仅放行 `IM_PUBLIC_URL` 与静态 `IM_BROWSER_ORIGINS`。
  - `apps/im-server/src/identity.ts`、`apps/im-server/src/identity-routes.ts`、`apps/im-server/src/db.ts`、`apps/im-server/src/schema.sql`：
    - `soloBootstrapAccount()` 创建的唯一本地 Owner 密码随机未知、`personal_space_enabled = 1`、`membership_status = 'none'`、`is_company_admin = 0`，`company_initialization` 为空；
    - 已有 `auth_sessions`（`revoked` 列在每次 `validSession` 与 `onSend` 实时校验）、`auth_invite_codes`（`/im/v1/company/invites*`，要求公司管理员）、`initializeCompany(adminId)` 以及 6 步 X25519 设备绑定（`/im/v1/device-binding/{start,prove,accept,prepare,commit,recover}`，其中第 3 步 `accept` 依赖已登录用户的 Bearer JWT）；
    - `registerAccount()` 在消费有效邀请码后默认创建 `membership_status = 'none'`，在标准公司流中仍需额外调用 `/im/v1/company/join` + 管理员审批。
- **Node 运行时与 CLI（`apps/node`）**：
  - `apps/node/src/device-binding.ts`、`apps/node/src/cli.ts`：`bindDevice()` 已支持 `inAppAccessToken` 免开浏览器直调 `accept`，但尚未支持凭一次性 `pairing_code` 为另一台远程机器完成第 3 步归属确认。
- **Web / Desktop 前端（`src/IM/frontend`）与原生 iOS（`src/IM/ios`）**：
  - `src/IM/frontend`：聊天栏 `NewConversationMenu`、`UserMenu`、`MePage`、`NodesPage`、`ConversationSidebar`、`app/router.tsx`、`agent-behavior-fields.tsx`、`personal-agent-dialog.tsx` 当前依据静态 `isDesktopSoloMode()` 隐藏「同事」、`/people`、节点页连接按钮与协作范围选择器；`agent-channels-panel.tsx` 已具备安全的 `renderSafeQrSvg` 渲染器。
  - `src/IM/ios`：`Transport.swift::ServerOrigin.parse` 在 Release 构建下拒绝全部 `http://`（包括 RFC1918 私网局域网 IP），`Config/Release.plist` 未声明 `NSAllowsLocalNetworking`，`NanoIMApp.swift` 与 `AuthView.swift` 尚未支持未登录态 `crewden://pair?im=...&code=...` 深链与一次性配对码免密兑现。
- **随包内置手册（`packages/personal-assistant/assets/skills/nanoassistant-docs`）**：
  - `references/getting-started.md` 已描述桌面个人空间免登录开箱与「加入团队」，需同步补充个人空间连接手机/第二节点与开启小团队邀请的指引。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md)）**：`apps/desktop` 仅通过 HTTP/CLI 与受管 `apps/im-server` 和 `apps/node` 协作，不引入跨包私有 import；不内置或打包任何第三方 VPN 驱动（仅按 T3 Code 思路探测并调用用户本机已安装的 `tailscale` CLI）。
- **零信任回环自举与跨站防护**：即便开启局域网 `0.0.0.0` 监听或 `tailscale serve` 本地反向代理，`POST /im/v1/auth/solo-bootstrap` 必须继续严锁在桌面宿主进程内存中的 256-bit 随机密钥之下，且拒绝携带反向代理转发头的请求，确保局域网或 tailnet 内其他设备绝对无法调用自举接口。
- **范围红线**：宿主实体全端统一称为「节点 / Node」；按用户明确决定，「一键导出 Docker 迁移数据包」不在本 unit 实施（归入第三期 Unit 3）。
- **Agent Context 影响判断**：本 unit 不改动模型推理回路、工具 schema 或系统提示词组装，仅同步更新随包内置产品手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`（Consumer：当用户询问 PA“怎么在手机上连我的个人空间 / 怎么再加一个节点 / 怎么邀请同事进来”时按需 `skill_view` 读取该参考页；Context Lifecycle：随包静态资产构建同步，不进入首轮固定前缀，不破坏 prompt cache；Validation：内置技能同步测试 + Gate 4 `agent-context-review` 核对无过时路径或术语偏差）。

### 可复用能力

- **复用 `auth_sessions` 实时吊销链**：`identity.ts::validSession` 与 `server.ts` `onSend` 已对每次请求校验 `s.revoked = 0`，只需为配对签发的客户端会话记录设备标签与配对来源，置 `revoked = 1` 即可毫秒级吊销手机访问。
- **复用 6 步 X25519 设备绑定握手**：第二执行节点绑定完整保留 `start → prove → [accept-pairing] → prepare → commit → recover`，不削弱 `node_credential_keys` 与 `runtime_token_hash` 的加密强度。
- **复用 `canTeamContactAgent` 与个人空间隔离模型**：`identity.ts:108-160` 中 `agentAvailable` 校验 `owner` 对自身 `personal:<owner_id>` 的访问权；当房主通过 `initializeCompany(owner.id)` 成为 `membership_status = 'active'` 且受邀注册同事亦为 `active` 时，房主原有的 `personal:<owner_id>` 私聊与 `owner_only` PA 天然对同事完全不可见，而房主设为 `team`（或同私密群 `project`）的数字员工无需搬迁 `space_id` 即可直接被同事发现与对话。
- **复用工作区已有 `qrcode` 生态与 `renderSafeQrSvg`**：`pnpm-lock.yaml` 已锁定 `qrcode@^1.5.4`（`packages/channels` 在用），在 `apps/im-server` 直接产出 SVG 字符串，前端复用 `renderSafeQrSvg` 安全投影 `<rect>`/`<path>`。

## 架构总览

```mermaid
flowchart LR
  subgraph HostMac["房主电脑 (Crewden Desktop Solo)"]
    UI["Desktop WebView\n(/settings/remote-access\n+ 菜单 / 节点页显眼入口)"] <-->|"/desktop/v1/solo/network\n& /im/v1/solo/*"| RustHost["Rust Desktop Host\n(LAN IP 探测 + tailscale serve 管理)"]
    RustHost -->|"--host 127.0.0.1 或 0.0.0.0\nIM_SOLO_ALLOW_LAN + 内存密钥"| SoloIM["受管本机 IM\n(solo-im/im_service.sqlite3)"]
    SoloNode["本机主节点\n(connections/solo-local)"] -->|Loopback WS| SoloIM
    TS["本机 tailscale serve\n(可选 https://*.ts.net)"] -.->|反代至 127.0.0.1:<port>| SoloIM
  end

  Phone["本人手机\n(移动 Web /pair 或原生 iOS)"] -->|"10m 一次性 client 配对码\nPOST /im/v1/auth/pair-redeem"| SoloIM
  Node2["本人第二台节点\n(apps/node --pairing-code / 深链)"] -->|"10m 一次性 node 配对码\nX25519 + accept-pairing"| SoloIM
  Colleague["受邀同事\n(Web / Desktop 加入团队)"] -->|"邀请链接 /register?invite=XXXX\n自动激活 active 团队成员"| SoloIM
```

## 关键决策

### D1：受控网络暴露（LAN 监听切换 + 本机 `tailscale serve` HTTPS 编排）与回环安全加固
- **理由**：
  1. **Desktop 宿主网络配置与热切换**：
     - `PersistedHostConfig` 新增 `#[serde(default)] pub solo_lan_enabled: bool` 与 `#[serde(default)] pub solo_tailscale_enabled: bool`。
     - 新增宿主契约 `GET /desktop/v1/solo/network` 与 `PUT /desktop/v1/solo/network`（递增 `CURRENT_DESKTOP_SHELL_PROTOCOL`：macOS `3 → 4`、Windows `4 → 5`）。
     - **本机局域网 IPv4 探测**：Rust 宿主通过无外发流量的 UDP 路由探测（辅以接口枚举过滤回环与链路本地 `169.254.x.x`）提取 RFC1918 私网 IPv4 列表，拼装 `http://<lan_ip>:<active_solo_port>`。
     - **平滑重绑 Solo IM**：当 `solo_lan_enabled` 变化时，在 `solo_transition_lock` 保护下优雅重启受管 `Solo IM`（开启时传 `--host 0.0.0.0` 与 `IM_SOLO_ALLOW_LAN=1`，关闭时传 `--host 127.0.0.1` 并移除 `IM_SOLO_ALLOW_LAN`），自动重刷 `solo-bootstrap` 会话；Desktop 宿主代理与本机 `Solo Node` 的 `runtime_im_origin` 始终保持 `http://127.0.0.1:<active_solo_port>`，不受 Wi-Fi 波动影响。
     - **本机 `tailscale serve` 探测与编排**：按 `CREWDEN_TAILSCALE_BIN`（测试/高级覆盖）→ `PATH` → macOS `/Applications/Tailscale.app/Contents/MacOS/Tailscale` → Windows `C:\Program Files\Tailscale\tailscale.exe` 定位二进制；调用 `tailscale status --json` 读取 `BackendState` 与 `Self.DNSName`；开启时先检查 `tailscale serve status --json`，若 `443` 未被其他非本机 `active_solo_port` 服务占用则执行 `tailscale serve --bg --https=443 http://127.0.0.1:<active_solo_port>`，得到 `https://<dns_name>` 作为首选 `active_share_origin`（优先级高于局域网 HTTP）；关闭时执行 `tailscale serve --https=443 off`。若未安装、未登录、未开启 MagicDNS/HTTPS 证书或端口已被占用，在响应 `tailscale_error` 返回可读诊断而不破坏用户既有映射。
  2. **IM 服务端来源与自举安全加固**：
     - `apps/im-server/src/main.ts` 与 `server.ts`：仅在 `IM_SOLO_MODE === "1" && IM_SOLO_ALLOW_LAN === "1"` 时允许 `--host 0.0.0.0`；在 `IM_SOLO_MODE === "1"` 下对浏览器跨源校验动态放行：① 回环地址；② `IM_BROWSER_ORIGINS` 显式传入的 `https://*.ts.net` 与局域网 Origin；③ 当 `IM_SOLO_ALLOW_LAN === "1"` 时端口匹配当前服务端口的 RFC1918 私网 `http://<private-ip>:<port>` 或 `https://*.ts.net`（避免多网卡或动态切开 Tailscale 时必须重启 IM）。公网任意第三方网站 Origin 仍被 `403 untrusted browser origin` 拦截。
     - `POST /im/v1/auth/solo-bootstrap` 在既有「非浏览器头 + 回环 socket + 256-bit `x-crewden-solo-bootstrap` 恒定时间比对」基础上，额外拒绝携带 `x-forwarded-for`、`x-real-ip`、`tailscale-user-login`、`forwarded` 任一代理头的请求，彻底封死任何本地反向代理转发路径。

### D2：10 分钟一次性高熵配对码（手机客户端 + 第二执行节点）与实时吊销
- **理由**：遵循“免背密码 ≠ 无鉴权”，让用户用手机扫码或粘贴一行配对码即可接入，同时保持完整会话与设备可吊销性：
  1. **数据表与迁移（`apps/im-server/src/schema.sql` & `db.ts`）**：
     - 新增 `solo_pairing_codes(id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('client','node')), owner_user_id TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL, consumed_at INTEGER, consumed_session_id TEXT, consumed_node_id TEXT, created_at INTEGER NOT NULL)`；
     - `db.ts` 新增幂等迁移 `solo-multidevice-v1` 为 `auth_sessions` 补充 `device_label TEXT`、`paired_via_code_id TEXT`、`created_at INTEGER`、`last_seen_at INTEGER`。
  2. **签发配对码（`POST /im/v1/solo/pairings`）**：
     - 仅在 `soloMode === true` 且请求者为唯一本地 Owner（`isSoloOwner`）时可用；
     - 生成 `CRWD-XXXX-XXXX-XXXX`（12 位无歧义大写字母数字，60 bits 熵，仅存 SHA-256 `code_hash`，TTL `600s`），接收前端传入的当前对外可达 `share_origin`（必须通过 `https` `*.ts.net` / 私网 `private_http` / 测试 `loopback_http` 校验，严禁公网明文 HTTP）：
       - `kind = 'client'`：`pair_url = "${share_origin}/pair#code=${code}"`、`ios_deep_link = "crewden://pair?im=${encodeURIComponent(share_origin)}&code=${code}"`、`qr_svg`（编码 `pair_url`）；
       - `kind = 'node'`：`pair_url = "${share_origin}/pair?kind=node#code=${code}"`、`desktop_deep_link = "crewden-desktop://pair-node?im=${encodeURIComponent(share_origin)}&code=${code}"`、`cli_command = "pnpm pa bind --im-service-url ${share_origin} --pairing-code ${code}"`、`qr_svg`（编码 `pair_url`）。
  3. **手机 Web / 原生 iOS 客户端兑现（`POST /im/v1/auth/pair-redeem`）**：
     - 公开自管理鉴权路由，按 IP + 账号桶严格限流（防暴力枚举）；
     - 在单事务内原子 `UPDATE solo_pairing_codes SET consumed_at=?, consumed_session_id=? WHERE code_hash=? AND kind='client' AND consumed_at IS NULL AND expires_at > ?`；若未命中返回 `400 invalid_or_expired_pairing_code`；
     - 为 `owner_user_id` 创建带 `device_label`（客户端传入如 `"iPhone"` / `"Mobile Safari"` 或默认 `"已配对移动设备"`）与 `paired_via_code_id` 的独立 `auth_sessions` 行：浏览器请求写 HttpOnly Cookie 并返回 `{ access_token, user }`，原生客户端请求返回 `ProgramSession` `{ access_token, refresh_token, user }`。
     - **Web `/pair` 路由**：未登录可访问，自动读取 `#code=`（或手动输入配对码）提交兑现，成功后写入 `useAuthStore` 并跳转 `/chat`；移动浏览器下同时提供「在 Crewden iOS App 中打开」按钮（触发 `crewden://pair?...`）。
     - **原生 iOS 同步（`src/IM/ios`）**：① `Transport.swift::ServerOrigin.parse` 放行严格校验的 RFC1918 私网 IPv4（`10/8`、`172.16/12`、`192.168/16`）与 `.local` 明文 HTTP（公网域名/公网 IP 明文 HTTP 继续拒绝），并在 `Config/Release.plist` 与 `Debug.plist` 启用 `NSAppTransportSecurity.NSAllowsLocalNetworking = true`；② `NanoIMApp.swift` 顶层 `WindowGroup` 挂载 `.onOpenURL` 识别 `crewden://pair?im=...&code=...` 自动切服并兑现配对码直入聊天，同时在 `AuthView.swift` 登录页提供「使用配对码免密接入」折叠入口。
  4. **第二执行节点（Node）加密绑定兑现（`POST /im/v1/device-binding/accept-pairing` + `apps/node` 支持）**：
     - 在 `/im/v1/device-binding/accept-pairing` 接收 `{ browser_token, pairing_code }`：限流后在单事务内原子消费未过期的 `kind = 'node'` `solo_pairing_codes`，并将处于 `awaiting_account` 的 `node_binding_operations` 推进至 `awaiting_local_confirmation`（`target_user_id = owner_user_id`），复用既有 `prepare → commit → recover` 完成 X25519 公钥与 `runtime_token_hash` 注册；
     - `apps/node/src/device-binding.ts`（`bindDevice`）与 `apps/node/src/cli.ts`（`bind --pairing-code <code>`）支持传入 `pairingCode` 自动调用 `accept-pairing` 免浏览器确认完成绑定；节点页 UI 同步展示清晰的一行接入命令与配对码。
  5. **已配对设备与节点管理及一键吊销（`GET /im/v1/solo/devices` & `POST /im/v1/solo/devices/:device_id/revoke`）**：
     - 返回两类条目：① 当前 Owner 名下全部 `nodes`（按绑定时间最早或与本机匹配标记首个本机节点 `is_primary_host: true, revocable: false`，其余配对节点 `revocable: true`）；② `auth_sessions WHERE user_id = owner.id AND paired_via_code_id IS NOT NULL AND revoked = 0 AND expires_at > now`（`kind: 'client', revocable: true`）。
     - `revoke`：对 `client:<session_id>` 置 `auth_sessions.revoked = 1` 并清理关联 `auth_ws_tickets`（下次 HTTP/WS 立即 401）；对 `node:<node_id>`（拒绝吊销 `is_primary_host`）在事务内清空 `node_binding_state.runtime_token_hash`、递增 `node_epoch`、删除或标记该节点停用并通知 `ctx.gateway` 立即踢下线该 `node_id` 的活跃 Gateway WebSocket。

### D3：本机个人空间就地开启邀请制小团队与助手可见范围平滑解锁
- **理由**：用户无需重装、无需搬迁数据库，打开一个开关即可让本机个人空间变成 2~5 人的私密小团队服务器，同时严守私人 PA 默认私密不外泄：
  1. **动态注册策略与持久化（`solo_team_hosting` 表）**：
     - 新增 `solo_team_hosting(singleton INTEGER PRIMARY KEY CHECK(singleton = 1), invite_enabled INTEGER NOT NULL DEFAULT 0, active_invite_id TEXT, updated_at INTEGER NOT NULL)`；
     - `apps/im-server` 新增动态读取器 `getSoloTeamHostingState(db)`：在 `soloMode` 下，`GET /im/v1/auth/config` 返回 `solo_mode: true`、`team_hosting_enabled: boolean`（当 `invite_enabled === 1` 或库内已存在除房主外的有效团队成员时为 `true`），并将有效 `registration_mode` 动态投影为 `invite_enabled ? 'invite' : 'closed'`（`registerAccount` 同步读取该动态策略）。
  2. **开启/关闭团队邀请与轮换邀请码（`GET /im/v1/solo/team-hosting` & `PUT /im/v1/solo/team-hosting`）**：
     - 仅限本机唯一 Owner（`isSoloOwner`）调用；
     - 当 `PUT { invite_enabled: true }`（或 `rotate_invite: true`）时：
       1) 若 `company_initialization` 尚未初始化，幂等执行 `initializeCompanyInTransaction(owner.id)`，使房主获得 `membership_status = 'active', is_company_admin = 1`（同时保留 `personal_space_enabled = 1`，原有会话与助手 `owner_only` 状态零改动）；
       2) 若 `rotate_invite` 或当前 `active_invite_id` 缺失/已吊销/已过期，吊销旧码并在 `auth_invite_codes` 新建有效邀请码 `XXXX-XXXX`；
       3) 返回 `{ invite_enabled, team_hosting_enabled, invite_code, invite_Path: "/register?invite=...", agents: [...] }`。
     - 当 `PUT { invite_enabled: false }` 时：将 `invite_enabled` 置 `0` 并吊销当前 `active_invite_id`，新访客立即无法注册（`registration_closed`），已加入成员保留正常使用。
  3. **受邀同事一键直入（免二次待审批卡点）**：
     - 在 `soloMode` 且 `invite_enabled === true` 时，访客凭有效邀请码调用 `POST /im/v1/auth/register` 注册成功后，在同一事务内自动将该新用户的 `membership_status` 置为 `'active'` 并写入 `company_member_events(..., 'approve')`，使受邀同事注册完直达工作台（无需落入 `/membership` 等待房主再点一次审批）。
  4. **前端入口布局与动态界面解锁**：
     - **新增 `/settings/remote-access`（「多设备与团队邀请」页面）**，分为上下/左右清晰的两块或双标签（「连接我的手机与其他节点」+「邀请同事一起用」），延续 Crewden Neo-Craft 简洁轻快视觉；
     - **三大高频显眼触达点**（仅在 `isDesktopSoloMode()` 下展示）：
       1) 聊天栏左上角 `+`（`NewConversationMenu`）：新增 **「邀请同事 / 多设备」**（位于「加入团队」上方/并列，直接回应用户“在聊天界面去哪里邀请别人”的核心直觉）；
       2) 左下角个人菜单 `UserMenu` 与移动端 `MePage`：新增 **「多设备与团队邀请」**；
       3) 节点管理页 `/settings/nodes` 顶栏：将原本隐藏的按钮升级为 **「连接手机或其他节点」**，点击跳转 `/settings/remote-access`。
     - **助手可见范围与团队界面自动解锁**：
       - 在 `/settings/remote-access` 的「邀请同事一起用」卡片内，直接内嵌当前 Owner 名下所有助手（PA 置顶标注「默认私有 · 推荐」，其余数字员工列出当前档位），点击 `私有` / `项目级` / `团队公开` 胶囊直接调用既有 PA 范围更新 / `PATCH /im/v1/agents/:id` 即时生效；
       - 新增前端辅助判断 `isSoloTeamHostingActive()`（读取 `authConfig.team_hosting_enabled` 或 `user.membership_status === 'active'`）：一旦开启过团队托管，自动放开 `ConversationSidebar` 的「同事」筛选标签、主导航 `/people` 通讯录、`/settings/company` 成员管理以及助手创建/详情页的 `CollaborationScopeField`！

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
    active_share_origin: string | null, // 优先 tailscale_origin，其次 primary_lan_origin，均未开为 null
  }
  ```
- `PUT /desktop/v1/solo/network`:
  - Request: `{ lan_enabled?: boolean, tailscale_enabled?: boolean }`
  - Response: `SoloNetworkStatus`

### 2. IM 服务端契约增量（`packages/product-contracts/src/im-*.ts`）

- `GET /im/v1/auth/config`：响应新增可选 `team_hosting_enabled?: boolean`。
- `POST /im/v1/solo/pairings`（Owner Bearer 鉴权，`identity` 域）：
  - Request: `{ kind: 'client' | 'node', share_origin: string, label?: string }`
  - Response: `{ pairing_id: string, kind: 'client' | 'node', code: string, share_origin: string, pair_url: string, ios_deep_link: string | null, desktop_deep_link: string | null, cli_command: string | null, qr_svg: string, expires_at: number }`
- `POST /im/v1/auth/pair-redeem`（公开自管理鉴权 + 限流，`identity` 域）：
  - Request: `{ code: string, device_name?: string }`
  - Response: 浏览器会话返回 `{ access_token, user }` + HttpOnly Cookie；程序会话返回 `{ access_token, refresh_token, user }`
- `POST /im/v1/device-binding/accept-pairing`（公开自管理鉴权 + 限流，`device` 域）：
  - Request: `{ browser_token: string, pairing_code: string }`
  - Response: `{ ok: true, target_user_id: string, target_owner: string }`
- `GET /im/v1/solo/devices`（Owner Bearer 鉴权，`identity` 域）：
  - Response: `{ items: Array<{ device_id: string, kind: 'host_node' | 'paired_node' | 'client_session', name: string, status: 'online' | 'offline' | 'active', subtitle: string, created_at: number | null, last_seen_at: number | null, revocable: boolean }> }`
- `POST /im/v1/solo/devices/:device_id/revoke`（Owner Bearer 鉴权，`identity` 域）：
  - Response: `{ revoked: true, device_id: string }`
- `GET /im/v1/solo/team-hosting` & `PUT /im/v1/solo/team-hosting`（Owner Bearer 鉴权，`identity` 域）：
  - `PUT` Request: `{ invite_enabled?: boolean, rotate_invite?: boolean }`
  - Response: `{ invite_enabled: boolean, team_hosting_enabled: boolean, invite_code: string | null, created_at: number | null }`

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 新增公开配对兑现页 `/pair`（支持移动浏览器扫码免密直入 `/chat` 与唤起原生 iOS），并在桌面个人空间提供 `/settings/remote-access`（「多设备与团队邀请」：局域网 / Tailscale 开关、手机与第二节点 10 分钟一次性二维码配对、已配对设备/节点一键吊销、团队邀请开关与助手可见范围快捷切换），在聊天 `+` 菜单、个人菜单与节点页提供直达入口，开启团队托管后自动解锁「同事」标签与协作范围控件。 |
| `Desktop (macOS)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `4`，持久化 `solo_lan_enabled` / `solo_tailscale_enabled`，实现本机局域网 IPv4 探测、`Solo IM` `127.0.0.1` ↔ `0.0.0.0` 平滑切换、本机 `tailscale` CLI 探测与 `tailscale serve` HTTPS 映射管理，暴露 `/desktop/v1/solo/network` 并支持 `crewden-desktop://pair-node?...` 节点配对深链解析。 |
| `Desktop (Windows)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `5`，与 macOS 共享 `solo_lan_enabled` / `solo_tailscale_enabled` 及 `/desktop/v1/solo/network`，兼容 Windows `C:\Program Files\Tailscale\tailscale.exe` 隐藏窗口调用（`configure_hidden_command`）与 Windows Job Object 受管重启。 |
| `iOS` | `native-sync` | 原生 iOS 客户端同步生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，在 `Transport.swift::ServerOrigin.parse` 与 `Release.plist`/`Debug.plist`（`NSAllowsLocalNetworking = true`）受控放行 RFC1918 私网 / `.local` 明文 HTTP（继续拒绝公网明文 HTTP），并在 `NanoIMApp.swift` 与 `AuthView.swift` 支持 `crewden://pair?im=...&code=...` 深链与一次性配对码免密登录，通过 `xcodebuild` 模拟器编译与单测校验。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 在 `device-binding.ts` 与 CLI `bind --pairing-code <code>` 支持通过 `/im/v1/device-binding/accept-pairing` 兑现 10 分钟一次性节点配对码完成 X25519 设备加密绑定，无需在远端无头机器打开已登录浏览器。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约、安全边界与内置手册审查 | 1) 开启局域网监听或 `tailscale serve` 后，`solo-bootstrap` 是否依然严防远端/反代越权且公网跨站 Origin 仍被拦截；2) 客户端与节点一次性配对码是否严格满足高熵哈希存储、10 分钟过期、单次原子消费、限流防爆破，且节点配对完整保留 X25519 挑战应答，吊销后会话/节点实时断连失效；3) 原地开启团队邀请后，房主私人历史与默认 `owner_only` PA 是否对新注册同事严格不可见，关闭邀请是否立即阻断新注册；4) 五端契约生成、`shell_protocol` 递增、原生 iOS 私网 HTTP 校验与随包内置手册 `getting-started.md` 是否一致准确。 | `change-code-review` + `agent-context-review`（Gate 4，合并审查代码 diff、delta-spec 与内置手册静态资产） | 静态 diff + `apps/im-server` / `apps/node` / `apps/desktop` (`cargo test`) / 前端 Vitest / 原生 iOS `xcodebuild` + `pnpm check:client-contracts` + `pnpm inventory:contracts` + `pytest tests/contract/` + `./scripts/docs-check`。 |
| G2：多端扫码配对、第二节点协同与就地建团真实旅程及体验审查 | 1) 用户在个人空间聊天栏 `+` 菜单、个人菜单与节点页能否一眼找到并进入「多设备与团队邀请」，界面排版是否简洁轻快、无术语堆砌；2) 开启网络访问后，模拟手机端（`390×844` 独立无会话浏览器上下文）打开一次性配对链接能否零密码直入同一 Owner 空间收发真实助手消息，并在房主点击「吊销」后立即失效；3) 第二个独立 `apps/node` 实例凭一次性节点配对码绑定后，能否在线挂载助手并协同响应；4) 开启「团队邀请」并将一个数字员工设为「团队公开」（PA 保持私有）后，独立同事上下文凭邀请链接注册能否免二次审批直入工作台、与房主及公开助手对话且看不到房主私人历史与私有 PA。 | `product-journey-review` + `frontend-experience-review`（Gate 4，共享 `--isolated-root` 真实运行栈与关键旅程录屏） | 在 `--isolated-root` 启动真实 Rust Desktop 宿主（内置 Solo IM + 主节点 + 可控 `CREWDEN_TAILSCALE_BIN` / LAN 监听）+ 第二独立 `apps/node` 进程 + 真实模型配置，使用多独立 Playwright 上下文（房主桌面 `1440×900`、手机移动视口 `390×844`、受邀同事 `1440×900`）走通完整端到端旅程，留存关键截图与带指针的 MP4 关键旅程录屏（`~/.cache/nano-evidence/journeys/feat-929-desktop-solo-multidevice-and-team-hosting/`）。 |

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 修订既有本机个人空间界面精简条款（节点页提供「连接手机或其他节点」、团队托管开启后解锁团队协作入口），并新增 1 条 Requirement（`Desktop 本机个人空间支持局域网与 Tailscale 多端一次性配对及原地开启邀请制小团队`）。
- `im/auth-tenancy`: [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md) — 新增 1 条 Requirement（`受管本机模式支持一次性免密配对兑现、设备吊销与原地开启受邀团队注册`）。
- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md) — 新增 1 条 Requirement（`iOS 客户端支持受控私网局域网连接与一次性配对码免密接入本机空间`）。
- `im/spec`: [specs/im/spec.md](specs/im/spec.md) — 同步 `Auth and Tenancy`（`24 → 25`）、`iOS Client`（`33 → 34`）与 `Desktop Client`（`10 → 11`）的索引摘要与 Requirement 计数。

## 风险与回退

- **风险 1：`tailscale serve` 反代来自 `127.0.0.1` 导致仅看 `remoteAddress` 的接口误判为本机宿主**
  - 缓解：所有宿主特权操作（`solo-bootstrap`）均强校验宿主内存随机 256-bit `x-crewden-solo-bootstrap` 密钥并额外拒绝代理转发头；新增的 `/im/v1/solo/*` 管理接口全部要求 Owner Bearer 会话鉴权。
- **风险 2：切换局域网监听重启 `Solo IM` 期间导致前端短暂断连或会话失效**
  - 缓解：复用 `solo_transition_lock` 串行化重启并在重启后立即执行 `rebootstrap_active_solo_session` 刷新宿主会话，`im_jwt_secret` 持久化在 `solo-im/.im_jwt_secret` 中不变，所有已配对手机与节点会话无缝自动重连。
- **风险 3：房主开启团队邀请时误把私人 PA 暴露给同事**
  - 缓解：`initializeCompany(owner.id)` 不改动任何既有会话的 `personal:<owner_id>` 归属与任何助手的 `owner_only` 默认值；UI 上 PA 醒目标注「私有（推荐）」，只有房主显式点击改为「团队公开」的助手才对同事可见。
- **回退方案**：关闭局域网与 Tailscale 开关即可立即退回纯 `127.0.0.1` 单机回环监听；整 unit 可独立回滚，不影响存量生产服务器。

## 一次性部署迁移

无。新增表 `solo_pairing_codes`、`solo_team_hosting` 与 `auth_sessions` 扩展列均由 `apps/im-server/src/db.ts` 启动时幂等迁移自动完成，存量桌面与自部署数据库零人工介入。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Desktop 宿主（内置 Solo IM + 主节点 + 受控 Tailscale 探针） | `cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --stop` | `CREWDEN_TAILSCALE_BIN="$MOCK_TS_BIN" IM_OFFICIAL_RELEASE_FALLBACK=0 cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --headless-host --seed-archives-dir "$SEED_DIR"` | `curl -fsS -H "x-crewden-reload-token: $RELOAD_TOKEN" "http://127.0.0.1:${HOST_PORT}/desktop/internal/status"` 且 `GET /desktop/v1/solo/network` 返回 `200` |
| 第二独立执行节点（验证一次性节点配对码） | `node apps/node/lib/cli.js stop --config "$NODE2_DIR/config.yaml"` | `node apps/node/lib/cli.js bind --config "$NODE2_DIR/config.yaml" --im-service-url "$SHARE_ORIGIN" --pairing-code "$NODE_PAIR_CODE" && node apps/node/lib/cli.js --config "$NODE2_DIR/config.yaml"` | 在房主 `/settings/nodes` 与 `GET /im/v1/solo/devices` 观察到第二节点 `status="online"` |

**Review 驱动方式**：在独立隔离目录 `$ISO_ROOT` 启动真实 Rust Desktop 宿主（严禁触碰宿主机 `~/Library/Application Support/CrewdenDesktop`、`~/.nanoassistant` 或宿主机真实 Tailscale 配置），用独立 Playwright 浏览器上下文分别模拟房主桌面（`1440×900`）、本人手机（`390×844` 访问 `/pair#code=...`）与受邀同事（`1440×900` 访问 `/register?invite=...`），走通扫码免密接入、吊销即时失效、第二节点配对上线及开启团队邀请后公开助手对话与私有 PA 隔离全链路，并录制关键旅程 MP4 视频。

**验收前置**：Node 24+、pnpm 11.7.0、Rust toolchain、Xcode Simulator SDK（供 iOS `xcodebuild` 编译校验）、`ffmpeg` + Playwright Chromium（供旅程录屏与截图）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 个人空间局域网/Tailscale 多端一次性配对与就地小团队邀请闭环 | - | - | `packages/product-contracts`（含生成契约）、`apps/im-server`、`apps/node`、`apps/desktop`、`src/IM/frontend`、`src/IM/ios`、`packages/personal-assistant/assets/skills/nanoassistant-docs` 及测试 | `[reviewer]` 1) 个人空间聊天 `+` 菜单、个人菜单与节点页均提供清晰「邀请同事 / 多设备」或「连接手机或其他节点」入口，打开 `/settings/remote-access` 可一键切换局域网访问与本机 `tailscale serve` HTTPS，未授权设备无法调用自举或越权访问；2) 生成 10 分钟一次性手机配对二维码/配对码后，独立手机上下文（`390×844`）免密码直入同一 Owner 工作台收发真实消息，重复兑现被拒，点击「吊销」后手机会话立即失效；原生 iOS 支持受控私网 HTTP 与配对深链/配对码兑现；3) 生成 10 分钟一次性节点配对码后，第二 `apps/node` 实例免浏览器登录完成 X25519 绑定上线并可吊销（主节点保护不可误吊销）；4) 开启「团队邀请」生成邀请注册链接并将指定数字员工设为「团队公开」（PA 默认保持私有）后，独立同事上下文凭链接注册即刻成为有效成员进入聊天，能与房主及公开助手对话且无法看到房主私人历史与私有 PA，关闭邀请开关后阻止新注册。<br>`[worker]` 1) `apps/im-server` 单测覆盖 `IM_SOLO_ALLOW_LAN` 边界、`solo-bootstrap` 反代头拒绝、`solo_pairing_codes` 过期/重放/限流、客户端会话与节点吊销、`solo_team_hosting` 动态邀请注册自动激活及私人 PA 隔离；2) `apps/node` 单测覆盖 `--pairing-code` X25519 绑定闭环；3) `apps/desktop` Cargo 测试覆盖 LAN IP 探测、`127.0.0.1` ↔ `0.0.0.0` 平滑重启、`tailscale` CLI 状态与 `serve` 编排及 `shell_protocol` 递增（macOS 4 / Windows 5）；4) 前端 Vitest、原生 iOS `xcodebuild`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pytest tests/contract/`、`./scripts/docs-check` 全绿，并产出一套隔离实栈截图与 MP4 关键旅程录屏。 |
