# Design Review: feat-929-desktop-solo-multidevice-and-team-hosting

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent `8525bd42-a6a5-466b-b775-47b166f980e0`)
- **target**: `docs/changes/feat-929-desktop-solo-multidevice-and-team-hosting/{spec.md,design.md,specs/im/{auth-tenancy,desktop-client,ios-client,spec}.md}` @ frozen HEAD `2772e84351f8b931d9ca6f2473d3eb723a73bcca` (stacked on `feat-921` `b1478cf8fff127ea1c16cc8649b1498fca0df53c`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，对现状断言、关键决策（D1/D2/D3）、用户约束、五端契约对齐、专项体验与 Agent Context 设计模式、delta-spec、Milestone M1 与架构职责边界执行全量核验。
- **started_at**: `2026-12-11T01:50:17+09:00`
- **completed_at**: `2026-12-11T02:07:25+09:00`
- **duration**: `17m08s`

### Verdict

**Issues Found** — `3 CRITICAL / 5 WARNING`（另有 `2` 条非阻断 Recommendations）

---

### Coverage & Evidence

1. **现状断言与组装入口核验（`apps/desktop`、`apps/im-server`、`apps/node`、`packages/product-contracts`、`src/IM/frontend`、`src/IM/ios`）**：
   - 核对 `apps/desktop/src/config.rs:14-35`、`apps/desktop/src/local_im.rs:146-210`、`apps/desktop/src/updater.rs:28-38`：`PersistedHostConfig` 当前确无 `solo_lan_enabled` / `solo_tailscale_enabled`；受管 `Solo IM` 固定以 `--host 127.0.0.1`、`IM_PUBLIC_URL=http://127.0.0.1:<port>`、`IM_REGISTRATION_MODE=closed`、`IM_SOLO_MODE=1` 启动；当前 `CURRENT_DESKTOP_SHELL_PROTOCOL` 为 macOS `3` / Windows `4`。
   - 核对 `apps/im-server/src/main.ts:38-49`、`apps/im-server/src/server.ts:73-93, 312-315, 580-582`、`apps/im-server/src/identity-routes.ts:84-90, 232, 344-368, 825-880`、`apps/im-server/src/identity.ts:108-215, 385-495`：`IM_SOLO_MODE=1` 当前硬拒绝非回环 `--host`，`solo-bootstrap` 通过 `x-crewden-solo-bootstrap` 内存密钥 + 回环地址保护，`auth_sessions.revoked` 已在每次 HTTP/WS 鉴权链实时校验；但浏览器跨源校验与 `Set-Cookie` `Secure` 属性在仅开启 Tailscale HTTPS 时存在阻断缺陷且通配信任 `https://*.ts.net` 有跨 Tailnet 安全漏洞（见 `R1-C1`），`/pair` 也未纳入 `server.ts:581` SPA 回退白名单（见 `R1-W4`）。
   - 核对 `apps/node/src/cli.ts:57-70, 118-162`、`apps/node/src/device-binding.ts:110-210`、`apps/desktop/src/host_server.rs` 与 `packages/product-contracts/src/desktop-http.ts:107-113`：`bindDevice` 6 步 X25519 挑战应答可复用于一次性节点配对，但方案给用户展示的 `pnpm pa bind ...` 与 `crewden-desktop://pair-node` 深链在现有节点 CLI 与 Desktop 宿主组装代码中均未闭合，且 Desktop 宿主未拦截 `/im/v1/auth/pair-redeem` 持久化会话（见 `R1-C2`）。
   - 核对 `apps/im-server/src/agent-creation.ts:260`、`apps/im-server/src/personal-agent-creation.ts:53`、`apps/im-server/src/personal-agent.ts:691, 737-780`、`apps/im-server/src/control-routes.ts:130, 316, 445-503`：服务端所有新建助手/PA 入口默认 `collaboration_scope` 实为 `'team'` 而非 `design.md` 声称的 `'owner_only'`（仅 Desktop WebView 前端靠 `window.__CREWDEN_DESKTOP__` 覆写），导致多端/聊天建助手在开启团队托管瞬间泄密（见 `R1-C3`）；快捷胶囊直调 `PATCH /im/v1/agents/:id` 也与既有全量更新 + `409 scope_widen_confirmation_required` 契约冲突（见 `R1-W1`）；节点吊销与主节点判据在 `nodes` 表结构中缺少时间/停用字段支撑（见 `R1-W3`）。
   - 核对 `src/IM/ios/NanoIM/Client/Transport.swift:92-145`、`src/IM/ios/Config/{Release,Debug}.plist`、`src/IM/ios/NanoIM/App/NanoIMApp.swift:210-227`、`src/IM/ios/NanoIM/Features/Auth/AuthView.swift`：Release 构建确会拦截私网 HTTP，受控放行 RFC1918 IPv4 与 `.local` 方向合理；但 `.onOpenURL` 无确认调用 `switchOriginIfNeeded` 会静默清空既有服务器登录态与本地 SQLite 缓存，且漏配 `NSLocalNetworkUsageDescription`（见 `R1-W2`）。

2. **用户约束、范围边界与一次性迁移核验**：
   - 全端宿主实体统一称为「节点 / Node」、不打包第三方 VPN 内核驱动、将「一键导出 Docker 迁移数据包」推迟至第三期 Unit 3 均已在 `spec.md` 与 `design.md` 严格落实。
   - `design.md` 声明无一次性部署迁移（无 `deployment-prompt.md`），新增表与扩展列由 `apps/im-server/src/db.ts` 启动期幂等迁移执行，符合桌面端与自部署零人工介入约束。

3. **专项能力设计模式核验（`frontend-experience-review` + `agent-context-review`）与审查安排（Gate 4）核验**：
   - **原型边界与前端体验（`frontend-experience-review` 设计模式）**：本 unit 复用既有设置页卡片与认证单卡视觉语言，并在 `spec.md` 记录此前已完成整体蓝图原型试玩对齐，无需为走流程补造 `prototype.html`。聊天栏 `+` 菜单、左下角个人菜单 / 移动端 `MePage` 与 `/settings/nodes` 顶栏三处显眼入口准确回应了用户“找不到在哪里拉设备/邀请人”的核心痛点。但在页面信息层级与状态反馈上存在两处需在设计中收口的交互缺口：① `/settings/remote-access` 在尚未开启局域网或 Tailscale（`active_share_origin === null`）时，配对面板与团队邀请开关的依赖引导与链接禁用规则未明确（若采用左右/双标签隐藏网络开关，用户切到「邀请同事」时无法一眼看到为何没有可分享地址，建议固定将「对外访问入口」作为顶部前置状态条/首卡，并在 `active_share_origin === null` 时内联一键开启引导，关联 `R1-W4`）；② 助手可见范围胶囊从 `私有` 切向 `项目级 / 团队公开` 时的二次风险确认交互及 PA 仅两档（无 `项目级`）的区分未写明（见 `R1-W1`）。
   - **模型可见上下文（`agent-context-review` 设计模式）**：本 unit 不改系统提示词固定前缀与工具 schema，保持 prompt cache 零破坏；但仅更新 `nanoassistant-docs/references/getting-started.md` 遗漏了同 Skill 下 `references/web-im-and-agents.md:9` 的冲突旧规则（「加入公司空间需申请并获批」），会导致 PA 按 `SKILL.md` 路由查阅参考页时给出自相矛盾的答复（见 `R1-W5`）。
   - **本次审查安排（Gate 4）与五端校验工具链**：`design.md` 已在 G1 安排 `change-code-review` + `agent-context-review`，在 G2 安排 `product-journey-review` + `frontend-experience-review`（基于 `--isolated-root` 真实 Rust Desktop 宿主 + 第二 `apps/node` + 真实模型配置 + 房主/手机 `390×844`/受邀同事三独立 Playwright 上下文 + 截图与 MP4 关键旅程录屏），未把跨组件旅程降级为纯单测或内部 RPC；同时覆盖 `scripts/check_platform_parity.py`、`pnpm check:client-contracts`、`pnpm inventory:contracts`（`scripts/contract-inventory/{desktop-http,im-routes}.ts`）与 `./scripts/docs-check`。修复 `R1-C1` 与 `R1-W5` 后，G1/G2 需同步覆盖「仅开启 Tailscale HTTPS（关闭局域网）」下的跨源访问验证及 `web-im-and-agents.md` 一致性核对。

4. **Delta-spec 与 Milestone M1 核验**：
   - 四个 delta-spec 分别锚定存在的 canonical 文件：`docs/specs/im/desktop-client.md`、`docs/specs/im/auth-tenancy.md`、`docs/specs/im/ios-client.md`、`docs/specs/im/spec.md`；`specs/im/spec.md` 的 Requirement 计数增量（`Auth and Tenancy 24 → 25`、`iOS Client 33 → 34`、`Desktop Client 10 → 11`）与现有 `docs/specs/im/spec.md:23,26,27` 完全一致。
   - `specs/im/desktop-client.md` 的 `MODIFIED` Requirement 完整保留了原 4 个 Scenario，但需随 `R1-C3`、`R1-W2` 同步修正 `specs/im/auth-tenancy.md:27`（服务端在未开启团队托管的本机模式下保障新建助手默认 `owner_only`）与 `specs/im/ios-client.md:14-15`（已登录其他服务器时跨服配对确认），并建议顺手对齐 `specs/im/desktop-client.md:22` 的账号页「加入团队」保留项（见 `R1-R1`）。
   - Milestone M1 单里程碑划分合理（宿主网络、配对协议与团队托管共享 `/settings/remote-access` 及 `product-contracts` 端到端闭环），Runbook 明确使用 `--isolated-root` 隔离宿主机真实配置与 Tailscale 状态。

5. **独立架构、职责归属与复用判断**：
   - 跨包依赖遵守 `SPEC.md` 与 `AGENTS.md` 红线：`apps/desktop` 仅经 HTTP/CLI 驱动 `apps/im-server` 与 `apps/node`，共享 HTTP 契约落在 `packages/product-contracts`，未引入私有 DSH import 或第二套 Agent Loop。
   - 复用 `auth_sessions.revoked` 实时吊销、6 步 X25519 设备绑定、`initializeCompanyInTransaction` + `personal:<owner_id>` 空间隔离以及 `qrcode` + `renderSafeQrSvg` 均优于另起平行鉴权或迁移机制。
   - 职责归属上有三处错位必须纠正：① **受信任外部 Origin 的真相源**应由 Desktop 宿主在开启/探测 Tailscale 或局域网后精确告知/配置给 `Solo IM`（或按同源 `Host` 精确匹配本机 `Self.DNSName`），绝不能由 `Solo IM` 通配信任全球共享的 `https://*.ts.net`（`R1-C1`）；② **个人空间未开启团队托管时的默认 `owner_only` 边界**必须由服务端 `apps/im-server` 统一兜底，不能依赖仅在 Tauri 窗口成立的前端 `isDesktopSoloMode()`（`R1-C3`）；③ **第二节点接入载体**必须在 `apps/node` 独立安装/自举启动闭环与 Desktop 宿主无用户密码场景之间做出清晰可执行的职责切分（`R1-C2`）。

---

### Issues

#### `R1-C1` [CRITICAL] 仅开启「Tailscale HTTPS」时浏览器跨源校验拒绝 `403` + Cookie 漏标 `Secure`，且通配放行 `https://*.ts.net` 存在跨 Tailnet 凭证劫持风险

- **位置**：
  - `design.md` `## 关键决策 > D1`（第 67–70 行）
  - `specs/im/auth-tenancy.md`（第 10–15 行）
- **证据**：
  1. `spec.md` 场景 1（第 43 行）与验收标准（第 59–66 行）支持用户**仅开启「Tailscale HTTPS」而不开启「局域网访问」**（`solo_tailscale_enabled = true, solo_lan_enabled = false`）。按 `design.md` D1.1（第 67–68 行），此时受管 `Solo IM` 不重启、保持 `--host 127.0.0.1`、不设置 `IM_SOLO_ALLOW_LAN=1`，且 `apps/desktop/src/local_im.rs:146-184` 启动时 `IM_PUBLIC_URL` 固定为 `http://127.0.0.1:<port>`、未注入 `IM_BROWSER_ORIGINS`。
  2. 但 `design.md` D1.2（第 70 行）将动态放行 `https://*.ts.net` 绑定在条件 ③「当 `IM_SOLO_ALLOW_LAN === "1"` 时」（或条件 ② 启动期静态 `IM_BROWSER_ORIGINS`）。核对 `apps/im-server/src/server.ts:73-93, 312-315`、`apps/im-server/src/identity-routes.ts:232`（`requireTrustedBrowserOrigin`）、`apps/im-server/src/gateway.ts:1481`（`/im/ws/user`）与 `apps/im-server/src/trajectory.ts:315`：在仅开启 Tailscale HTTPS 的默认外网直连路径下，手机浏览器访问 `https://<self>.ts.net/pair#code=...` 发起 `POST /im/v1/auth/pair-redeem`（带 `X-IM-Session: browser` 与 `Origin: https://<self>.ts.net`）、`POST /im/v1/auth/refresh`、`POST /im/v1/auth/register` 及 `/im/ws/user` 会全部被 `403 untrusted browser origin` / WS `1008` 拒绝。同时 `apps/im-server/src/identity-routes.ts:84-90` 的 `setCookie` 仅按 `new URL(ctx.publicUrl).protocol === "https:"` 判断 `Secure`（恒为 `false`），在 `https://<self>.ts.net` 会话下未设置 `Secure` Cookie。
  3. 更关键的是，将通配 `https://*.ts.net` 放入浏览器 Origin 白名单本身构成跨租户安全漏洞：`ts.net` 是**全球所有 Tailscale 用户共用的后缀**（任意第三方 tailnet 均可持有合法 HTTPS 站点 `https://attacker.other-tailnet.ts.net`），而 `apps/im-server/src/server.ts:312-315` 对白名单命中的 `Origin` 返回 `Access-Control-Allow-Origin: <origin>` + `Access-Control-Allow-Credentials: true`，且 `requireTrustedBrowserOrigin` 允许携带 Cookie 调用 `/im/v1/auth/refresh` 换取 Bearer `access_token`。若已配对手机或房主浏览器访问任意第三方 `*.ts.net` 页面，恶意页面即可跨源携带 Cookie 读取房主会话令牌。
- **未修后果**：用户只开 Tailscale HTTPS（不开局域网）时手机浏览器扫码配对与同事注册全部 `403` 不可用；而按 D1.2 通配信任 `https://*.ts.net` 又会打开跨 Tailnet 任意 `*.ts.net` 站点的 CORS + Cookie 夺权漏洞。方案须改为仅精确信任本机当前激活的 `tailscale_origin`（`https://<Self.DNSName>`，由 Desktop 宿主同步给 `Solo IM` 或经宿主内存密钥鉴权的内部同步接口更新，而非通配 `*.ts.net`），并明确 `https:` 来源下的 Cookie 属性策略。

#### `R1-C2` [CRITICAL] 第二执行节点配对的 CLI 命令与 `crewden-desktop://pair-node` 深链在组装代码中均未闭合，且 Desktop 宿主契约漏拦 `/im/v1/auth/pair-redeem`

- **位置**：
  - `design.md` `## 关键决策 > D2.2 / D2.3 / D2.4`（第 82、86–91 行）
  - `design.md` `## 五端对齐矩阵`（第 168–171 行）与 `## Runbook for Reviewer`（第 206 行）
- **证据**：
  1. **UI 下发的 `cli_command` 在真实用户机器不可执行且绑定后立即退出不上线**：`design.md` D2.2（第 82 行）规定向用户返回 `cli_command = "pnpm pa bind --im-service-url ${share_origin} --pairing-code ${code}"`。核对 `apps/node/src/cli.ts:57-70, 118-162` 与 `apps/im-server/src/install.ts:102, 171-174`：
     - `pnpm pa` 是本源码仓开发脚本，终端用户的第二台机器没有 monorepo 环境（正式分发通过 `/install.sh` 或桌面安装包运行节点，而 `install.ts:102` 的 `isUnixScriptInstallSupported` 当前直接拒绝局域网 `private_http`，且 `install.ts:171-174` 硬编码 `ctx.publicUrl = http://127.0.0.1:<port>`）；
     - 即使在有 CLI 的机器运行 `bind`，`apps/node/src/cli.ts:67-69` 直接执行 `NodeConfiguration.read("~/.nanoassistant/config.yaml")`，未初始化的新机器会直接抛 `ENOENT`（仅 `setup` 分支在 `cli.ts:57-65` 调用 `bootstrapNode` 生成 `connections/<hash>/config.yaml`）；且 `cli.ts:161` 在 `action === "bind"` 成功后直接 `process.exit(0)` 退出而不启动节点常驻连接，无法实现 `spec.md` 场景 2（第 46 行）「在另一台机器上执行一行配对命令…同时拥有两个在线节点」。
  2. **`crewden-desktop://pair-node` 深链缺少宿主会话与受管节点监督架构（且 Windows 矩阵遗漏）**：`spec.md` 场景 2（第 46 行）承诺「（或通过配对深链绑定）」，`design.md` D2.2（第 82 行）与五端矩阵 `Desktop (macOS)`（第 168 行）纳入 `crewden-desktop://pair-node?im=...&code=...`（`Desktop (Windows)` 第 169 行漏列）。核对 `apps/desktop/src/host_server.rs`（`handle_deep_link_url`、`authenticate_caller`、`handle_local_connect`）与 `apps/desktop/src/lib.rs:265-285`（`spawn_managed_node_supervisor`）：第二台电脑的 Crewden Desktop 既无房主主机的用户登录会话（房主 Solo 账号密码随机未知，无法在 `/login` 登录），而 Desktop 宿主管理并保活 `LocalAdminCommand::Connect` / `managed_node` 全链路依赖 `sessions.json` 中有效的用户会话；`kind = 'node'` 配对码仅绑定节点令牌、不签发用户会话，`design.md` 完全未定义第二台 Desktop 如何接收、确认、绑定并长期保活该远端受管节点（以及是否需要切换离开第二台电脑自身的 Solo 工作区，或是否同时签发/使用客户端配对会话）。
  3. **Desktop 宿主未将 `POST /im/v1/auth/pair-redeem` 纳入会话建立拦截**：核对 `packages/product-contracts/src/desktop-http.ts:107-113` 与 `apps/desktop/src/host_server.rs:2508-2530`，宿主仅对 `authLogin`、`authRegister`、`authSetup` 调用 `forward_im_auth_establish` 提取 refresh token 持久化至 `sessions.json`。若用户在第二台 Crewden Desktop WebView 内打开 `/pair` 兑现配对码，请求会走普通透传而不写入宿主 `sessions.json`，导致桌面端刷新重启后丢失登录态且无法驱动本地受管节点。
- **未修后果**：用户在第二台机器上无论按界面提示复制 CLI 命令还是点击 `crewden-desktop://pair-node` 深链均无法完成绑定并上线，场景 2 端到端断裂。方案必须闭合终端用户真实可用的单行节点接入命令（含未初始化目录自举与后台/守护启动，以及局域网/Tailscale 地址下发）与 Desktop `pair-node` / `pair-redeem` 的宿主会话及节点保活模型（并在 macOS 与 Windows 双端对齐）。

#### `R1-C3` [CRITICAL] D3.2 / 风险 3 误判“已有助手均默认 `owner_only`”，开启团队邀请时会把经 PA 聊天、已配对手机 Web 或 iOS 创建的数字员工直接暴露给同事；且多端个人空间 UI 错用 `isDesktopSoloMode()`

- **位置**：
  - `design.md` `## 关键决策 > D3.2 / D3.4`（第 104、112–118 行）、`## 风险与回退 > 风险 3`（第 193–194 行）
  - `specs/im/auth-tenancy.md`（第 27 行）
- **证据**：
  1. `spec.md` 验收标准（第 81 行）明确要求：「房主的个人助手（PA）**及其他已有助手默认保持「私有」（同事不可见、不可私聊）**；当房主在团队邀请面板或助手设置中将某个助手切换为「团队公开」…后，同事即可发现并与该助手协作」。`design.md` D3.2（第 104 行）与风险 3（第 194 行）断言 `initializeCompanyInTransaction(owner.id)` 无需处理助手可见范围，理由是个人空间内助手已是 `owner_only`。
  2. 核对组装代码，**服务端所有助手与 PA 创建路径在未显式传 `collaboration_scope` 时均默认落库为 `'team'`**，而非 `'owner_only'`：
     - `apps/im-server/src/agent-creation.ts:260`：`collaboration_scope: b.collaboration_scope ?? 'team'`；
     - `apps/im-server/src/personal-agent-creation.ts:53`：`const defaults = { ..., collaboration_scope: 'team' }`（房主在个人空间聊天中让 PA 通过 `agent_creation` 工具创建的数字员工一律默认 `'team'`！）；
     - `apps/im-server/src/personal-agent.ts:691`：`const requestedScope = input.collaboration_scope ?? 'team'`；
     - `apps/im-server/src/schema.sql:77, 525`：表默认值为 `'team'`。
  3. 桌面窗口之所以此前创建为 `'owner_only'`，仅靠 `src/IM/frontend` 在 `agent-create-page.tsx:80, 195`、`onboarding-page.tsx:597`、`personal-agent-dialog.tsx:32` 用 `isDesktopSoloMode()` 硬编码传参。而 `isDesktopSoloMode()`（`src/IM/frontend/src/desktop/desktop-context.ts:202`）**仅在 Tauri 桌面窗口注入 `window.__CREWDEN_DESKTOP__` 时为 `true`**；在已配对的**手机移动浏览器**或**原生 iOS 客户端**上均为 `false`（iOS 创建助手也默认 `'team'`）。因此房主在开启团队邀请前凡经由 PA 对话、手机 Web 或 iOS 创建的数字员工均存为 `'team'`，一旦开启团队邀请将房主激活为 `membership_status = 'active'`，这些数字员工及其全局 Work 轨迹会立即对所有受邀同事公开。
  4. 同时，前端多租户 UI 门控若继续用 `isDesktopSoloMode()` 而非服务端 `authConfig.solo_mode` + `team_hosting_enabled`，会导致：① 未开启团队托管时，已配对手机移动浏览器仍渲染「申请加入公司」（调用 `/im/v1/company/join` 会污染 Owner `membership_status = 'pending'`）、`/people` 与「同事」标签；② 开启团队托管后，桌面 WebView 内 `agent-create-page.tsx:80, 195` 与 `personal-agent-dialog.tsx:32` 仍因 `isDesktopSoloMode() === true` 将用户选中的「团队公开 / 项目级」强制重置提交为 `"owner_only"`。
- **未修后果**：直接击穿 `spec.md` 第 81 行的默认私有隐私边界，且手机 Web 与桌面 WebView 在团队托管开启前后的界面和表单提交行为互相错位。方案须在 `apps/im-server` 层保障 `soloMode && !team_hosting_enabled` 下所有途径（Web/iOS/PA `agent_creation`）新建 PA 与数字员工默认 `owner_only`（并在首次初始化团队托管时兜底核验），前端统一按 `authConfig.solo_mode` 与 `team_hosting_enabled` 控制个人空间精简态与默认协作范围（仅宿主硬件/切服操作保留 `isDesktopSoloMode()`）。

---

#### `R1-W1` [WARNING] D3.4 快捷可见范围胶囊直调 `PATCH /im/v1/agents/:id` 与全量更新契约、`409 scope_widen_confirmation_required` 确认门禁及 D3.2 响应定义冲突

- **位置**：
  - `design.md` `## 关键决策 > D3.2 / D3.4`（第 106、117 行）
  - `design.md` `## 接口与数据流 > 2. IM 服务端契约增量`（第 159–161 行）
- **证据**：
  1. `design.md` D3.4（第 117 行）写明：「点击 `私有` / `项目级` / `团队公开` 胶囊直接调用既有 PA 范围更新 / `PATCH /im/v1/agents/:id` 即时生效」。核对 `apps/im-server/src/personal-agent.ts:737-780` 与 `apps/im-server/src/control-routes.ts:445-503`：
     - 服务端并无独立的“PA 范围更新”接口（PA 协作范围同样走 `PATCH /im/v1/agents/:agent_id`，且 `control-routes.ts:485-490` 禁止 PA 选择 `'project'`，故 UI 对 PA 只能展示 `私有 / 团队公开` 两档）；
     - `PATCH /im/v1/agents/:agent_id` 是带 `profile_version` 乐观锁的**全量配置覆写接口**：`candidateFor`（`control-routes.ts:449-463`）要求必传 `display_name` 与 `profile_version`，若省略 `description`、`default_model`、`model_fallbacks` 会直接将其覆写为空字符串、`null` 与空数组 `[]`；
     - `control-routes.ts:494-500` 还强制执行两道门禁：① 从 `owner_only` 放宽至 `project` 或 `team` 时，未传 `confirm_scope_widen: true` 一律返回 `409 scope_widen_confirmation_required`（对应 `docs/specs/im/auth-tenancy.md:196` 公开前风险确认契约）；② `requireSettingsNodeOnline` 要求该助手挂载节点当前在线（离线第二节点上的助手会返回 `503`）。
  2. 此外，`design.md` D3.2（第 106 行）规定 `PUT /im/v1/solo/team-hosting` 返回 `{ invite_enabled, team_hosting_enabled, invite_code, invite_Path: "/register?invite=...", agents: [...] }`，而第 161 行接口契约表却定义为 `{ invite_enabled: boolean, team_hosting_enabled: boolean, invite_code: string | null, created_at: number | null }`，两处响应结构不一致（且 `invite_Path` 大小写拼写异常）。
- **未修后果**：前端按 D3.4 直接发局部 `PATCH` 会触发 `422`/`409` 失败或清空助手原有的 `default_model`、`model_fallbacks` 与 `description`；`team-hosting` 接口契约在实现与生成客户端代码时出现分歧。需明确是新增专用轻量范围切换接口还是先读 `config?source=mirror` 合并全量字段 + 触发范围扩大确认交互（以及节点离线时的降级提示），并统一 `team-hosting` 响应 schema。

#### `R1-W2` [WARNING] 原生 iOS `crewden://pair` 深链自动切服会无确认清空用户既有服务器登录态与本地 SQLite 缓存，且缺少 `NSLocalNetworkUsageDescription` 与模拟器回环保留说明

- **位置**：
  - `design.md` `## 关键决策 > D2.3`（第 88 行）、`## 五端对齐矩阵 > iOS`（第 170 行）
  - `specs/im/ios-client.md`（第 14–15 行）
- **证据**：
  1. 核对 `src/IM/ios/NanoIM/App/NanoIMApp.swift:210-227`，`AppModel.switchOriginIfNeeded(_ origin: ServerOrigin)` 在目标 `origin` 与当前连接服务器不一致时，会立即退出当前账号并执行 `storage.purge(reason: .signedOut)` 清空本地 SQLite 聊天分区。`design.md` D2.3（第 88 行）设计 `.onOpenURL` 收到 `crewden://pair?im=...&code=...` 时「自动切服并兑现配对码直入聊天」。当用户 iOS App 已登录公司公网服务器，或外部网页恶意触发 `crewden://pair?im=http://192.168.1.9:9999&code=INVALID` 时，未经用户确认即自动切服会在配对尚未成功前直接销毁用户现有会话与离线消息缓存。
  2. 在 iOS 14+ 真机上访问局域网私网 IP 与 `.local` mDNS 主机，除 `NSAllowsLocalNetworking = true` 外，`src/IM/ios/Config/Release.plist` 与 `Debug.plist` 还需配置 `NSLocalNetworkUsageDescription`（否则系统本地网络权限弹窗缺失合规说明或触发访问受阻）；同时重构 `Transport.swift::ServerOrigin.parse`（`src/IM/ios/NanoIM/Client/Transport.swift:107`）时须显式保留 `#if DEBUG` 下的 `allowLoopback: true`，避免破坏连接 `127.0.0.1` 的模拟器 `xcodebuild` 测试。
- **未修后果**：已登录远端团队服务器的 iOS 用户点击或误触 `crewden://pair` 链接会被静默登出并清空本地聊天库；真机局域网 HTTP 连接缺少系统本地网络权限声明。

#### `R1-W3` [WARNING] D2.5 本机主节点识别与外部节点吊销的数据表语义未收口（`nodes` 无绑定时间与停用列，吊销后列表残留与挂载助手状态未定义）

- **位置**：
  - `design.md` `## 关键决策 > D2.5`（第 92–94 行）
  - `design.md` `## 接口与数据流 > 2. IM 服务端契约增量`（第 155–158 行）
- **证据**：
  1. `design.md` D2.5（第 93 行）计划「按绑定时间最早或与本机匹配标记首个本机节点 `is_primary_host: true, revocable: false`」，但核对 `apps/im-server/src/schema.sql:102-114, 411-414`，`nodes` 与 `node_binding_state` 两张表**均无 `created_at` / `bound_at` 列**，且 `apps/im-server` 默认不知道 Desktop 宿主 `connections/solo-local/config.yaml` 持有的本机 `node_id`。
  2. D2.5（第 94 行）写吊销外部节点时「清空 `node_binding_state.runtime_token_hash`、递增 `node_epoch`、**删除或标记该节点停用**」。核对 `schema.sql:102-114` 与 `apps/im-server/src/control-routes.ts:130, 316`：
     - `nodes` 表不存在停用/吊销状态列；若仅将 `nodes.status` 置为 `'offline'` 而保留 `nodes.owner_id`，`GET /im/v1/solo/devices` 与 `/settings/nodes`（`SELECT * FROM nodes WHERE owner_id=?`）会永久把已吊销节点继续作为「可吊销的离线节点」展示；
     - 若清空 `nodes.owner_id` / 删除 `nodes` 行，则需一并明确 `node_credential_keys`、`users.default_entry_node_id`（若指向该节点）以及曾挂载在该第二节点上的 `agent_profiles` 如何处理与展示（例如 `control-routes.ts:316` `GET /im/v1/agents` 因 `AND n.owner_id=?` 会直接隐藏该节点上的助手）。
- **未修后果**：主节点保护判据不可靠，且外部节点点击「吊销」后要么无法从已配对列表/节点页移除，要么导致该节点历史挂载的数字员工处于未定义的悬空状态。

#### `R1-W4` [WARNING] 公开配对页 `/pair` 未纳入 `apps/im-server` SPA 回退白名单（扫码直访返回 `404`），且未开网络时的团队邀请引导及解锁后 `/settings/company` 的 `127.0.0.1` 链接基址未处理

- **位置**：
  - `design.md` `## 关键决策 > D2.3 / D3.2 / D3.4`（第 87、106、111、118 行）
- **证据**：
  1. 核对 `apps/im-server/src/server.ts:580-582`，服务端仅对白名单正则 `/^\/(blog|chat|tasks|people|settings|bind\/confirm|setup|login|register|forgot-password|reset-password|auth\/oauth\/complete|membership|onboarding|me)(\/|$)/` 返回 SPA `index.html`。新增的 `/pair` 路由不在其中，手机扫码访问 `${share_origin}/pair#code=...` 会直接收到 Fastify `404 { detail: "not found" }`。
  2. `spec.md` 第 78 行要求「若尚未开启任何对外访问，开启团队邀请时明确提示或引导先开启访问入口」，而 `design.md` D3.2/D3.4 未定义当 `active_share_origin === null` 时 `/settings/remote-access` 如何拼装/隐藏不可达链接并引导开启局域网或 Tailscale（且第 111 行对页面采用上下分区还是双标签尚未定稿；若用双标签隐藏网络开关会阻碍用户理解前置条件）。
  3. `design.md` D3.4（第 118 行）在开启团队托管后直接解锁 `/settings/company`。核对 `apps/im-server/src/identity-routes.ts:833, 856, 870`、`src/IM/frontend/src/features/settings/company/company-invites-card.tsx:188` 与 `company-members-page.tsx:50`：该页复制的 `invite_url` 与成员「重置密码链接」`reset_url` 均由服务端按启动期固定的 `ctx.publicUrl`（`http://127.0.0.1:<port>`）生成，房主在 Desktop 内点击复制发给远端同事的将是无法访问的 `http://127.0.0.1` 链接。
- **未修后果**：手机浏览器扫码打开 `/pair` 直接 404；未开网络或进入 `/settings/company` 时房主复制出 `http://127.0.0.1` 死链发给同事。需明确扩充 `server.ts` SPA 路由白名单，固定 `/settings/remote-access` 顶部前置网络入口 + 未开启时的引导态，并统一用 `active_share_origin`（或非回环 `window.location.origin`）改写可复制的邀请与密码重置链接。

#### `R1-W5` [WARNING] 内置技能手册更新遗漏 `nanoassistant-docs/references/web-im-and-agents.md` 中的冲突旧规则

- **位置**：
  - `design.md` `## 现状分析 > 涉及范围 / 既有约束`（第 27、34 行）、`## 本次审查安排 > G1`（第 177 行）
- **证据**：
  - 核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md:19-20` 与 `references/web-im-and-agents.md:9`：`SKILL.md` 将“账号/空间、协作范围（团队公开/项目级/私有）”问题路由至 `references/web-im-and-agents.md`，而该文件第 9 行写有「新注册用户立即拥有个人空间；**加入公司空间需申请并获批**」。
  - `design.md` 仅将 `references/getting-started.md` 纳入更新与 Gate 4 `agent-context-review` 范围，未同步更新 `references/web-im-and-agents.md` 以区分「桌面个人空间开启团队邀请后，受邀同事凭邀请链接注册直接成为有效团队成员（免二次申请审批），且房主已有助手默认保持私有」的新行为。
- **未修后果**：当用户向本机 PA 询问“同事用我的邀请链接注册后还要我审批吗 / 开启团队邀请后我的助手谁能看见”时，PA 按路由读取 `web-im-and-agents.md` 会给出“必须先申请加入公司并等待管理员获批”的过时错误回答。

---

### Recommendations

- **`R1-R1`（对齐 `specs/im/desktop-client.md` 既有账号页入口与菜单文案表述）**：`specs/im/desktop-client.md` 第 22 行修订 `Scenario: 本机个人工作区精简多租户噪音并在完全断网下可用` 时，删去了原 canonical（`docs/specs/im/desktop-client.md:257`）中「账号页」的「加入团队」入口，且把个人菜单入口固定写为「邀请同事 / 多设备」（而 `design.md` 第 114 行写个人菜单与 `MePage` 为「多设备与团队邀请」）。建议保留账号页「加入团队」描述，并统一两处入口名称或采用不误伤等价文案的表述。
- **`R1-R2`（切离个人空间或端口避让变更时的 `tailscale serve` 自动清理/重绑）**：`design.md` D1.1（第 68 行）定义了手动关闭开关时执行 `tailscale serve --https=443 off`，建议补充：当用户点击「加入团队」切离本机模式停止受管 `Solo IM`，或下次冷启动因端口占用避让到新 `active_solo_port` 时，宿主若检测到 `tailscale serve` 当前仍指向本机旧 `solo_im_port`，自动关闭或重绑到新端口，避免残留失效的本地 `443` 转发。


---

### Author Resolutions

- **`R1-C1`**: `accepted` — 新增仅限 `solo` profile 挂载、由宿主 256-bit 内存密钥 + 回环无反代头保护（且在 Desktop `/im/*` WebView 代理硬拦截 `403`）的 `PUT /im/v1/auth/solo-access-policy`，由 Rust 宿主在每次启动与网络开关切换时精确同步当前激活的 `https://<Self.DNSName>`（支持仅开启 Tailscale HTTPS 而不开启局域网）与局域网地址，彻底移除对全球共享后缀 `https://*.ts.net` 的通配放行；同时在 `identity-routes.ts` 对通过精确白名单校验的 `https://` Origin 自动为浏览器刷新 Cookie 附加 `Secure` 属性（见 `design.md` D1.2、`接口与数据流`、`specs/im/auth-tenancy.md`）。
- **`R1-C2`**: `accepted` — 全面闭合第二节点与第二台 Desktop 接入链路：① `desktop-http.ts` 与 `host_server.rs` 将 `POST /im/v1/auth/pair-redeem` 纳入 `forward_im_auth_establish` 提取并持久化 `refresh_token` 至 `sessions.json`；② macOS 与 Windows 双端 `handle_deep_link_url` 统一支持带用户切服确认的 `crewden-desktop://pair-node?im=...&code=...`，确认后导航至 `/pair?kind=node#code=...` 兑现宿主会话并自动串联 `connectDesktopLocalNode()` 启动保活受管节点；③ `apps/node` CLI 新增 `pair` 子命令，自动调用 `bootstrapNode` 自举隔离配置目录（消除未初始化机器 `ENOENT`）、执行 6 步 X25519 `accept-pairing` 绑定并立即调用 `manageGateway('start')` 启动后台常驻节点，同时支持在非回环 `share_origin` 下提供 `/install.sh` 引导（见 `design.md` D2.2–D2.3、`五端对齐矩阵`、`Runbook for Reviewer`、`specs/im/desktop-client.md`）。
- **`R1-C3`**: `accepted` — 在 `apps/im-server` 层对未开启团队托管的本机模式（`soloMode && !team_hosting_enabled`）统一将全创建路径（`agent-creation.ts`、PA `agent_creation` 工具 `personal-agent-creation.ts`、`personal-agent.ts`）的新建协作范围收敛为 `'owner_only'`、拦截 `/im/v1/company/join`，并在首次初始化团队托管前兜底校验既有 `agent_profiles` 保持 `'owner_only'`；前端拆分为基于 `authConfig.solo_mode` 与 `team_hosting_enabled` 的 `isSoloWorkspace()` / `isSoloPersonalOnly()`，使手机 Web 与桌面 WebView 在开团前后界面门控及表单默认范围完全一致（见 `design.md` D3.1、D3.3、`specs/im/auth-tenancy.md`）。
- **`R1-W1`**: `accepted` — `/settings/remote-access` 对 PA 仅渲染 `私有（推荐） / 团队公开` 两档、对普通数字员工渲染三档，切换时先读取 `GET /im/v1/agents/:agent_id/config?source=mirror` 合并全量字段（无损保留 `description`、`default_model`、`model_fallbacks` 等），从 `owner_only` 扩大范围时先弹出公开确认提示再带 `confirm_scope_widen: true` 调用 `PATCH /im/v1/agents/:agent_id`（离线节点 `503` 原位提示）；同时统一 D3.2 与接口契约段的 `team-hosting` 响应 schema（见 `design.md` D3.2–D3.3、`接口与数据流`）。
- **`R1-W2`**: `accepted` — 原生 iOS `Transport.swift::ServerOrigin.parse` 明确保留 `#if DEBUG` 回环放行，`Release.plist`/`Debug.plist` 同时补齐 `NSAllowsLocalNetworking = true` 与 `NSLocalNetworkUsageDescription`；`crewden://pair` 深链在已登录其他服务器时先弹跨服确认，且先向目标地址调用 `POST /im/v1/auth/pair-redeem` 验码成功后再切服与清理旧离线缓存（无效码或取消确认绝不破坏现有登录态与本地库）（见 `design.md` D2.3、`五端对齐矩阵`、`specs/im/ios-client.md`）。
- **`R1-W3`**: `accepted` — Desktop 宿主从 `connections/solo-local/config.yaml` 读取权威 `primary_host_node_id` 经 `solo-access-policy` 同步持久化；`db.ts` 迁移为 `nodes` 新增 `created_at` 与 `revoked_at` 列，外部节点吊销时置 `revoked_at = now()`、清空运行令牌与密钥、回退 `default_entry_node_id` 并断开活跃 WS，`/im/v1/nodes` 与 `/im/v1/solo/devices` 过滤 `revoked_at IS NULL` 不留死节点，历史挂载助手保留可改绑状态（见 `design.md` D1.2、D2.1、D2.4）。
- **`R1-W4`**: `accepted` — `/pair` 加入 `apps/im-server/src/server.ts:581` SPA 回退白名单；`/settings/remote-access` 固定为单页顶部前置「对外访问开关」布局，未开启网络时禁用生成并内联引导开启网络；`Solo IM` 通过同步的 `share_origin` 生成 `/im/v1/company/*` 的 `invite_url` 与 `reset_url`，彻底消除 `http://127.0.0.1` 死链（见 `design.md` D1.2、D2.1、D3.3）。
- **`R1-W5`**: `accepted` — 将 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 一并纳入同步范围与 Gate 4 G1 `agent-context-review` 双参考页一致性核对（见 `design.md` `涉及范围`、`既有约束`、`本次审查安排`）。
- **`R1-R1`**: `accepted` — 在 `specs/im/desktop-client.md` 保留账号页「加入团队」入口，并统一聊天 `+` 菜单、个人菜单、账号页与节点页的入口表述（见 `design.md` D3.3、`specs/im/desktop-client.md`）。
- **`R1-R2`**: `accepted` — 在切离本机模式（`Solo → Remote`）、退出应用或端口避让变更 `active_solo_port` 时自动清理或重绑本机 `tailscale serve` 映射（见 `design.md` D1.1、`specs/im/desktop-client.md`）。


---

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent `8525bd42-a6a5-466b-b775-47b166f980e0`)
- **target**: `docs/changes/feat-929-desktop-solo-multidevice-and-team-hosting/{design.md,specs/im/{auth-tenancy,desktop-client,ios-client}.md}` @ frozen HEAD `1e8d8c0d5933ba77eb6dfbe4bfad2c6719bd6480` (diff from Round 1 `2772e84351f8b931d9ca6f2473d3eb723a73bcca`)
- **review_mode**: `delta`
- **mode_reason**: `spec.md`、`specs/im/spec.md`、架构依赖红线与单 Milestone 结构未变；作者围绕 `R1-C1..C3`、`R1-W1..W5`、`R1-R1..R2` 引入了有界的共享契约与数据流变更（`PUT /im/v1/auth/solo-access-policy`、Desktop `pair-redeem` 会话建立拦截与 `pair-node` 流程、`apps/node` `pair` 子命令、`nodes.revoked_at`、服务端 `owner_only` 兜底及前端 `isSoloWorkspace`/`isSoloPersonalOnly` 门控），按 `delta` 模式聚焦全部改动及跨组件波及范围。
- **started_at**: `2026-12-11T02:13:30+09:00`
- **completed_at**: `2026-12-11T02:19:42+09:00`
- **duration**: `6m12s`

### Verdict

**Issues Found** — `0 CRITICAL / 2 WARNING`（另有 `1` 条非阻断 Recommendation）

---

### Coverage & Evidence

- **`retained_from: Round 1`**：
  - `spec.md` 与 `specs/im/spec.md` 在 `2772e84..1e8d8c0` 零改动，原始需求、术语红线（全端统一「节点 / Node」、Docker 迁移包推迟至第三期）、一次性迁移判断（无 `deployment-prompt.md`，仅 `db.ts` 幂等迁移）、canonical spec 锚点与 Requirement 计数（`24→25`、`33→34`、`10→11`）及跨包依赖方向均沿用 Round 1 核验结论。
- **本轮增量与波及范围核验**：
  1. **宿主访问策略同步契约与跨源边界（`D1.2`、`im-http-routes.ts`、`host_server.rs`、`identity-routes.ts`）**：核对 `scripts/contract-inventory/im-routes.ts:13,88`、`packages/product-contracts/src/im-http-routes.ts:98`、`apps/desktop/src/host_server.rs:2777-2805` 与 `apps/im-server/src/identity-routes.ts:84-90`，新增 `PUT /im/v1/auth/solo-access-policy`（`requires: 'solo'`）与既有 `solo-bootstrap` 共享 `solo` profile 契约盘点与 WebView `/im/*` 代理 `403` 硬拦截，精确同步 `https://<Self.DNSName>` 并彻底移除 `https://*.ts.net` 通配，动态附加 HTTPS `Secure` Cookie，无新冲突。
  2. **第二台 Desktop 与命令行节点接入波及核验（`D2.2–D2.3`、`host_server.rs`、`cli.ts`、`install.ts`、`assets/install.sh`）**：核对 `apps/desktop/src/host_server.rs:2380-2530` 与 `apps/node/src/cli.ts:10-175`，Desktop 拦截 `POST /im/v1/auth/pair-redeem` 持久化 `sessions.json` 并串联 `pair-node` 确认 → `/pair?kind=node` → `connectDesktopLocalNode()` 已在 macOS/Windows 双端闭合；`apps/node` 新增 `pair` 子命令自动 `bootstrapNode` + `manageGateway('start')` 也闭合了进程级能力。**但核对 `apps/im-server/assets/install.sh:1-112` 与 `apps/node/package.json` 发现**，`D2.2` 返回给用户的 `cli_command = "nanoassistant pair ..."` 引用了仓库和安装脚本均未创建的 `nanoassistant` 可执行命令，且 `assets/install.sh:107` 末尾仍硬编码 `setup` 而非带配对码的 `pair`（见 `R2-W1`）。
  3. **服务端默认 `owner_only` 与前端状态辅助函数对受邀同事的波及核验（`D3.1–D3.3`、`identity.ts`、`user-menu.tsx`、`account-page.tsx`）**：服务端在未开启团队托管时强制全入口新建助手 `owner_only` 彻底堵住了隐私泄漏；**但核对 `apps/im-server/src/identity.ts:637,655` 与 `src/IM/frontend/src/features/settings/account/account-page.tsx:484`**，开启团队托管后服务端 `authConfig.solo_mode` 对所有登录用户（含受邀同事）均为 `true`，且 `soloBootstrapAccount()` 为房主写入了随机密码哈希导致房主与受邀同事的 `user.has_password` 均为 `true`——前端 `isSoloWorkspace()` 未区分“本机唯一房主”与“受邀注册同事”，会导致受邀同事看到房主专属 `/settings/remote-access` 入口（点入全报 `403`）并被误隐藏修改密码安全卡与节点绑定指引（见 `R2-W2`）。
  4. **快捷范围切换、iOS 安全切服、节点吊销、`SPA /pair` 白名单与双手册同步核验**：均与 `control-routes.ts:445-503`、`NanoIMApp.swift:210-227`、`Transport.swift:107`、`server.ts:581` 及 `nanoassistant-docs` 目录核对吻合，完整闭合。

---

### Historical Issue Closure

- **`R1-C1`**: **closed** — Author Resolution `accepted`。核对 `design.md` D1.2（第 72–78 行）、第 152–154 行与 `specs/im/auth-tenancy.md` 第 12–15 行：由宿主内存密钥 + 回环无反代头保护的 `PUT /im/v1/auth/solo-access-policy` 精确同步 `https://<Self.DNSName>`（支持仅开 Tailscale HTTPS 不开局域网），移除 `https://*.ts.net` 通配，并在验证通过的 `https://` Origin 下设置 `Secure` Cookie，Desktop `/im/*` 代理同步硬拦截 `403`。
- **`R1-C2`**: **still-open（主架构已闭合，剩余用户侧 CLI 命令与 `install.sh` 衔接缺口收窄为 `R2-W1`）** — Author Resolution `accepted`。Desktop `pair-redeem` 会话持久化、macOS/Windows 双端 `crewden-desktop://pair-node` 确认切服绑节点及 `apps/node` `cli.js pair` 自举常驻均已闭合；唯独下发给终端用户的 `cli_command`（`nanoassistant pair ...`）在仓库/安装包中不存在 `nanoassistant` 命令，且 `assets/install.sh:107` 未接 `--pairing-code` 调用 `pair`，转入 `R2-W1` 跟踪。
- **`R1-C3`**: **still-open（服务端默认私有防泄密已闭合，前端 `isSoloWorkspace()` 对受邀同事的越界波及收窄为 `R2-W2`）** — Author Resolution `accepted`。服务端 `isSoloPersonalOnly(ctx)` 强制全入口（含 PA `agent_creation` 工具与手机端）默认 `owner_only` 及开团前二次校验已彻底消除助手意外公开风险；但前端 `isSoloWorkspace()` 直接看全局 `authConfig.solo_mode` 会误伤同一服务器上的受邀同事界面，转入 `R2-W2` 跟踪。
- **`R1-W1`**: **closed** — Author Resolution `accepted`。核对 `design.md` D3.2–D3.3（第 116、125 行）与第 170–171 行：PA 限制两档、普通助手三档，切换前先读 `config?source=mirror` 全量合并保留全部既有字段，放宽范围时弹确认并带 `confirm_scope_widen: true` 调 `PATCH`（离线节点 `503` 原位提示），且 `team-hosting` 响应 schema 已统一。
- **`R1-W2`**: **closed** — Author Resolution `accepted`。核对 `design.md` D2.3（第 99–101 行）、第 180 行与 `specs/im/ios-client.md` 第 10–16 行：保留 `#if DEBUG` 回环，补齐 `NSAllowsLocalNetworking` + `NSLocalNetworkUsageDescription`，`crewden://pair` 已登录异服先弹确认且先调 `pair-redeem` 验码成功后再切服清旧缓存。
- **`R1-W3`**: **closed** — Author Resolution `accepted`。核对 `design.md` D1.2（第 77 行）、D2.1（第 86 行）、D2.4（第 102–106 行）：宿主上报权威 `primary_host_node_id`，`nodes` 新增 `created_at` 与 `revoked_at`，吊销原子清理令牌/密钥/默认入口并过滤 `revoked_at IS NULL`，重绑时清除 `revoked_at`（挂载助手文案小修见 `R2-R1`）。
- **`R1-W4`**: **closed** — Author Resolution `accepted`。核对 `design.md` D1.2（第 76 行）、D2.1（第 87 行）、D3.3（第 122–125 行）：`/pair` 加入 `server.ts:581` SPA 白名单，`/settings/remote-access` 固定单页顶部前置网络开关并在未开启时内联引导，`/im/v1/company/*` 邀请与重置密码链接改用同步的非空 `share_origin`。
- **`R1-W5`**: **closed** — Author Resolution `accepted`。核对 `design.md` 第 30、37、187、226 行：`references/web-im-and-agents.md` 已与 `getting-started.md` 一并纳入同步与 Gate 4 G1 `agent-context-review` 核验范围。
- **`R1-R1` & `R1-R2`**: **closed** — Author Resolution `accepted`。核对 `design.md` D1.1（第 71 行）、D3.3（第 126 行）与 `specs/im/desktop-client.md` 第 22、30、35 行，均已完整落实。

---

### Issues

#### `R2-W1` [WARNING] 节点配对下发的 `cli_command` 使用不存在的 `nanoassistant` 可执行命令，且 `assets/install.sh` 末尾硬编码调用浏览器 `setup` 而非带配对码的 `pair`

- **位置**：
  - `design.md` `## 关键决策 > D2.2 / D2.3`（第 93、98 行）
- **证据**：
  1. `design.md` 第 93 行设计 `POST /im/v1/solo/pairings`（`kind = 'node'`）返回 `cli_command = "nanoassistant pair --im-service-url ${share_origin} --pairing-code ${code}"`，并在 `install.ts` 放行 `/install.sh`。
  2. 核对工作区代码（`apps/node/package.json`、`apps/im-server/assets/install.sh:1-112`、`apps/desktop`）：代码库与安装脚本**从未创建或注册过名为 `nanoassistant` 的 CLI 命令或 PATH 软链**（`assets/install.sh:107, 111` 自身也是直接调用 `"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js"`，`design.md` 第 216 行 Runbook 亦写为 `node apps/node/lib/cli.js pair ...`）。终端用户在第二台机器（无论是否跑过 `install.sh`）复制执行 `nanoassistant pair ...` 均会报 `command not found: nanoassistant`。
  3. 同时，`apps/im-server/assets/install.sh:107` 末尾硬编码 `"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" setup --im-service-url "$NANO_ORIGIN"`，既不接收 `--pairing-code <code>` 参数，也不会分发至新增的 `pair` 子命令；在无头/第二台机器执行 `/install.sh` 会进入等待浏览器登录确认的 `setup` 流（而 Solo 房主无已知密码无法在远端浏览器登录）。（注：`assets/install.sh:66` 已有 `if [ ! -f "$NANO_RELEASE/.installed" ]` 幂等跳过下载逻辑，若扩展 `install.sh` 支持 `--pairing-code <code>` 转调 `cli.js pair`——或同时在 `~/.nanoassistant/bin/nanoassistant` 生成包装脚本——即可直接把 `curl -fsSL '${share_origin}/install.sh' -o /tmp/nano-install.sh && bash /tmp/nano-install.sh --pairing-code ${code}` 作为干净机器与已装机器通用的真实可执行单行 `cli_command`。）
- **未修后果**：命令行/无头第二节点用户复制 `/settings/remote-access` 展示的 `cli_command` 或执行 `/install.sh` 时，因 `nanoassistant` 命令不存在或落入无密码浏览器 `setup` 而配对失败。

#### `R2-W2` [WARNING] 前端 `isSoloWorkspace()` 将服务端全局 `authConfig.solo_mode` 等同于房主身份，导致受邀同事登录后误显房主专属入口（点击报 `403`）且无法区分免密房主与有密同事的安全设置

- **位置**：
  - `design.md` `## 关键决策 > D3.3`（第 119–126 行）
- **证据**：
  1. 按 `design.md` 第 115 行，受管本机 IM 的 `GET /im/v1/auth/config` 对所有客户端（含受邀注册的同事）均返回 `solo_mode: true, team_hosting_enabled: true`。第 120 行定义 `isSoloWorkspace() = Boolean(authConfig?.solo_mode || isDesktopSoloMode())` 用于控制个人空间专属入口与账号视图。
  2. 当受邀同事按场景 3 通过邀请链接在浏览器或自己的 Crewden Desktop（`remote` 模式「加入团队」）注册含真实密码的独立账号登录后，同事端 `isSoloWorkspace()` 同样为 `true`：
     - **房主专属入口越权展示**：聊天 `+` 菜单、个人菜单、账号页的「多设备与团队邀请」与 `/settings/nodes` 顶栏的「连接手机或其他节点」若挂在 `isSoloWorkspace()` 下，受邀同事均会看到并可点进 `/settings/remote-access`，而所有 `/im/v1/solo/*` 接口均限唯一本地 Owner（同事调用全报 `403`），同时同事在 `/settings/nodes` 无法使用标准的 `NodeConnectGuide` 连接自己名下的节点；
     - **免密本地 Owner 与有密受邀同事无法凭现有 `user` 字段区分 `AccountSecurityCard`**：核对 `apps/im-server/src/identity.ts:637, 655`，`soloBootstrapAccount()` 为本地房主生成了 32 字节随机密码写入 `password_hash`，因此房主与受邀同事在 `/im/v1/auth/me` 中的 `user.has_password` **均为 `true`**。若按 `isSoloWorkspace()` 隐藏修改密码安全卡（`account-page.tsx:484`），受邀同事无法修改自己的登录密码；若按 `user.has_password` 展示，房主在已配对手机浏览器上又会看到索要“当前密码”的无效修改密码表单；此外受邀同事使用自己的 Desktop 远端连接房主 IM 时也必须保留「退出登录」（仅 `isDesktopSoloMode()` 本机宿主窗口才隐藏退出登录）。
- **未修后果**：受邀同事登录后界面出现点开即 `403` 的房主管理入口、丢失同事自身的密码修改卡与标准节点绑定指引。方案需明确在用户会话视图中区分 `is_solo_owner`（例如 `/im/v1/auth/me` / `userView` 投影 `is_solo_owner: boolean` 或 `soloBootstrapAccount` 置 `password_hash = NULL` 配合 `is_solo_owner`）：仅 `isSoloOwner` 展示 `/settings/remote-access` 系列入口与免密房主账号页；仅 `isDesktopSoloMode()` 隐藏桌面宿主退出登录与开放本机网络开关；受邀同事保持标准团队成员账号安全卡、退出登录与节点接入体验。

---

### Recommendations

- **`R2-R1`（收窄 D2.4 外部节点吊销后挂载助手的“改绑回本机主节点”表述）**：`design.md` 第 106 行写外部节点吊销后历史挂载的 `agent_profiles`「支持房主随时改绑回本机主节点或停用删除」。核对 `apps/im-server/src/control-routes.ts` 与 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:60`，现有系统不支持跨节点迁移/改绑已有 `agent_profile` 的 `node_id`（且本 unit 范围不含跨节点搬迁本地 `workspace_root`）。建议改为「保留展示并标注所属节点已吊销/离线（支持停用/删除，或在该节点重新配对绑定后自动恢复在线）」，避免实现或验收阶段误判漏做跨节点迁移接口。


---

### Author Resolutions

- **`R2-W1`**: `accepted` — 扩展 `apps/im-server/assets/install.sh` 支持可选 `--pairing-code <code>` 参数（传入时调用 `"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" pair --im-service-url "$NANO_ORIGIN" --pairing-code "$PAIRING_CODE"` 并复用 `install.sh:66` 已装跳过下载逻辑），配合 `install.ts` 在非回环 `share_origin` 下放行并注入真实 `share_origin`；`POST /im/v1/solo/pairings`（`kind = 'node'`）的 `cli_command` 更新为干净机器与已装机器通用的 `"curl -fsSL '${share_origin}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code ${code}"`，移除不存在的 `nanoassistant` 命令名（见 `design.md` D2.2）。
- **`R2-W2`**: `accepted` — 在 `packages/product-contracts/src/im-identity-http.ts`（`authUserSchema`）与 `apps/im-server/src/identity.ts` 投影可选 `is_solo_owner?: boolean`（仅唯一本机自举房主为 `true`，受邀同事为 `false`）；前端拆分为 `isSoloHostDesktop()`、`isSoloOwnerSession()` 与 `isSoloPersonalOnly()` 三层正交判断，仅房主展示 `/settings/remote-access` 系列入口与免密房主账号视图，受邀同事完整保留密码修改安全卡、退出登录与标准节点绑定指引（见 `design.md` D3.3、`接口与数据流`）。
- **`R2-R1`**: `accepted` — 收窄 `design.md` D2.4 外部节点吊销后历史挂载 `agent_profiles` 的说明为“保留展示并标注所属节点已吊销/离线（支持查看配置、停用/删除，或在该节点重新配对绑定后自动恢复在线，不引入跨节点 `node_id` 迁移）”。


---

## Round 3

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent `8525bd42-a6a5-466b-b775-47b166f980e0`)
- **target**: `docs/changes/feat-929-desktop-solo-multidevice-and-team-hosting/design.md` @ frozen HEAD `2751c16c3a54c50ed92e1b0fd390ae5924d1fde3` (diff from Round 2 `1e8d8c0d5933ba77eb6dfbe4bfad2c6719bd6480`)
- **review_mode**: `closure`
- **mode_reason**: `1e8d8c0..2751c16` 仅针对 Round 2 遗留的 `R2-W1`、`R2-W2` 与 `R2-R1` 修订了 `design.md` 的 D2.2、D2.4、D3.3 与第 158 行用户 schema 字段（`spec.md` 与 `specs/im/*.md` 零改动，无新增跨模块边界变化），按 `closure` 模式核实历史问题闭环及契约兼容性。
- **started_at**: `2026-12-11T02:21:54+09:00`
- **completed_at**: `2026-12-11T02:22:42+09:00`
- **duration**: `48s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

---

### Coverage & Evidence (Historical Issue Closure)

- **`R2-W1`（兼闭环 `R1-C2`）**: **closed** — Author Resolution `accepted`。核对 `design.md` D2.2（第 94 行）、`apps/im-server/assets/install.sh:65-66,107` 与 `apps/im-server/src/install.ts:100-105,173-179`：方案已移除不存在的 `nanoassistant` 命令名，改为扩展 `assets/install.sh` 解析可选 `--pairing-code <code>` 转调 `"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" pair --im-service-url "$NANO_ORIGIN" --pairing-code "$PAIRING_CODE"`（利用 `install.sh:66` 已安装版本跳过重复下载的幂等逻辑），并在 `install.ts` 允许非回环 `share_origin`（含 Tailscale `https` 与局域网 `private_http`）注入真实地址下发；`cli_command` 返回干净机器与已装机器均可单行直跑的 `curl -fsSL '${share_origin}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code ${code}`（离线隔离 E2E 直接执行 `node apps/node/lib/cli.js pair ...`），全链路闭合。
- **`R2-W2`（兼闭环 `R1-C3`）**: **closed** — Author Resolution `accepted`。核对 `design.md` D3.3（第 119–124 行）、第 158 行与 `packages/product-contracts/src/im-identity-http.ts:23-29`（`identityUser`）、`apps/desktop/src/host_server.rs:3053`（`valid_desktop_boot`）：在 `identityUser` 新增可选 `is_solo_owner?: boolean`（经 `pnpm generate:client-contracts` 同步 Desktop `generated_desktop_local.rs` 与 iOS `GeneratedContracts.swift`，不破坏既有缓存校验），前端正交拆分为 `isSoloHostDesktop()`、`isSoloOwnerSession()` 与 `isSoloPersonalOnly()`——仅本机房主展示 `/settings/remote-access` 系列入口与免密账号视图，受邀注册的同事不暴露房主专属入口（零 `403` 陷阱）且完整保留自身的密码修改安全卡、退出登录与 `/settings/nodes` 标准节点连接指引。
- **`R2-R1`**: **closed** — Author Resolution `accepted`。核对 `design.md` D2.4（第 107 行），外部节点吊销后历史挂载 `agent_profiles` 的表述已收窄为保留展示并标注所属节点已吊销/离线（支持查看配置、停用/删除或重新配对恢复在线，不引入跨节点 `node_id` 迁移），与现有 `control-routes.ts` 能力一致。

### Issues

无。

### Recommendations

无。
