# feat-934: 一个 IM 服务即一个团队（Crew） — 技术方案

> 对齐: spec.md v2（Gate 2 R1 修订，修正 PA 两档可见范围勘误）

## Changelog

## 现状分析

> 基线：`preview/desktop-solo-all-phases` @ `12f9b1a52`。路径相对仓库根。

### 涉及范围

**IM 服务（`apps/im-server`）**：两层模型的唯一判定方。

- **数据**：
  - `users` 表有 `personal_space_enabled`、`membership_status`（`none|pending|active|suspended`）和唯一的角色位 `is_company_admin`（`src/schema.sql:25-36`）。
  - 四张表带 `space_id`，取值为 `personal:<owner>` 或 `company:default`：`conversations`、`agent_profiles`、`task_graphs`、`task_graph_mutation_receipts`（由 `src/db.ts:93-98` 的 `personal-spaces-v1` 迁移加入）。
  - `conversations.direct_key` 有唯一约束，值里带空间前缀 `${space}|${pair}`（`src/messaging.ts:537`）。
  - `company_initialization` 是“组织已初始化”的单例，记录 `admin_id`，没有名称字段。
  - `solo_team_hosting` 单例保存本机托管的邀请开关和网络来源。
  - 注册策略不入库，由环境变量 `IM_REGISTRATION_MODE` 决定（`src/auth-config.ts:27-60`）；本机模式在运行时改写为 `closed` 或 `invite`（`src/identity-routes.ts:168-185`）。
- **判定**：
  - `accountEnabled`、`defaultSpace`、`canAccessSpace`、`agentAvailable` 以及 `canTeamContactAgent` 等一组函数（`src/identity.ts:99-240`）同时看成员状态和空间。
  - 约 25 处 SQL 直接写 `personal_space_enabled=1 OR membership_status='active'`，分布在 `gateway.ts`、`work.ts`、`task-graphs.ts`、`media.ts`、`human-avatar-projection.ts` 等。
  - 选空间的逻辑：会话见 `messaging.ts:511-548`（单聊去重时会探测多个空间）；Agent 见 `control.ts:595`；PA 强制放进 `personal:`（`personal-agent.ts:702-738`）；任务图继承会话空间，Work 分组靠 `isPersonalChat = space===personal:<owner>` 判断（`task-graphs.ts:1529-1566, 1714, 1850`）；PA 主人旁观规则见 `conversation-access.ts:36-48`。
- **准入**：
  - 注册路径见 `identity.ts:642-733`；OAuth 首登路径见 `identity.ts:~1475-1580`。所有注册路径都写入 `personal_space_enabled=1` 和 `membership_status='none'`。
  - 只有在本机模式、邀请开关打开、且组织已初始化时，凭邀请码注册才直接成为 `active`。自部署实例上的邀请码只起“允许建号”的作用。
  - 申请入口是 `POST /company/join`（`none → pending`），且不发任何通知。
  - 审批与停用由 `identity.ts:1158-1214` 处理：没有拒绝；停用不能恢复；只有在 `!personal_space_enabled` 时才吊销节点，而所有人都开着个人空间，所以停用后本人仍可登录个人空间。
- **本机模式**：
  - 首次启动时 `soloBootstrapAccount`（`identity.ts:741-793`）创建 `local` 账号，状态为 `none`，带个人空间。
  - 开启团队托管（`identity.ts:2649-2746`）会把房主的所有 Agent 强制改为 `owner_only`，再初始化组织。
  - `isSoloPersonalOnly` 让新 Agent 默认私有（`agent-creation.ts:263`、`personal-agent.ts:699`）。
- **Docker 导出**（`src/docker-migration-export.ts:553-650`）：在导出副本里把房主设为管理员、补写组织初始化，并在 compose 中写入 `IM_REGISTRATION_MODE` 默认值 `invite`。
- **实时事件**：只有 `contacts.changed`，发给在线的 active 用户（`contacts.ts:175-183`）。没有通知申请人或管理员的事件。

**共享契约（`packages/product-contracts`）**：

- `src/im-identity-http.ts`：成员状态枚举、注册模式（`:10-11`）、`identityUser`（`:23-30`）、`authConfigResponse`（`:151-161`）、成员动作只有 `approve|suspend`（`:183`），以及 `/im/v1/company/*` 路由（`:289-295`）。
- `desktop-local-wire.ts` 与 `desktop-http.ts` 定义 `workspaceMode: solo|remote`。
- 对应的 Rust 生成文件：`apps/desktop/src/generated_desktop_*.rs`。

**Web 前端（`src/IM/frontend/src`）**：

- 认证与准入：
  - `features/auth/register-page.tsx` 只在 `registration_mode==="invite"` 时发送邀请码（`:66,117,154,245`）。
  - `require-auth.tsx:57,65` 在账号未启用时把用户送到 `/membership`。
  - `membership-page.tsx` 是现在的等待页，带“申请加入团队 / 继续个人使用”两个按钮。
  - `auth-store.ts:24` 定义了 `accountEnabled`。
- 审批入口很深：
  - 只能在 `/settings/company`（`settings/company/company-members-page.tsx:134`）审批。
  - 入口在 `user-menu.tsx:107-112`、`me-page.tsx:223`、`account-page.tsx:582`。
- 本机模式判断：
  - `desktop/solo-mode.ts` 的 `useSoloWorkspaceState`；`router.tsx:62-68,101,145` 据此隐藏路由。
- 涉及“个人空间 / 公司”说法的界面：
  - 邀请与多端：`remote-access-page.tsx`、`company-invites-card.tsx`。
  - 跨团队导入：`desktop/solo-to-team-bridge-dialog.tsx`。
  - Docker 导出：`solo-docker-export-dialog.tsx`。
  - 切换器：`desktop-rail-workspace-pill.tsx`、`desktop-workspace-switch-dialog.tsx`。
  - 账号、个人与人员页：`account-page.tsx:495-590`、`me-page.tsx`、`people-directory-page.tsx:113-116`。
  - 聊天首用欢迎：`chat-workspace-page.tsx:461,488,2046`。
  - 官网注册按钮：`home/product-header.tsx:118,160`、`public-home-page.tsx:228`、`public-download-section.tsx:163,294`。
  - i18n：约 29 个 zh key 含相关词，另有约 130 行硬编码文案，分布在约 20 个文件。

**Desktop（`apps/desktop/src`）**：

- `config.rs:656-987`：`saved_workspaces`；本机工作区标签固定为“个人空间”；支持本地改名。
- `host_server.rs`：
  - 工作区列表与管理（`:1530-1731`）；
  - Docker 导出（`:2160-2340`）；
  - 导入时的报错“当前已在个人空间”（`:2693,2721,2791`）；
  - 内置 HTML 页（`:4533-4711`）。
- `local_im.rs`：本机 IM 启动（`:1611-1619`，带 `IM_REGISTRATION_MODE=closed`）、bootstrap（`:1451-1497`，会传 OS 显示名）。

**iOS（`src/IM/ios/NanoIM`）**：

- `Client/IMAuthModels.swift:15-20` 定义 `accountEnabled`。
- `MeView.swift:126-174`：成员状态分支，包括“加入团队”和 `joinCompany`。
- `SettingsCompanyView.swift` 承担审批与邀请。
- `AuthView.swift` 处理邀请码；`NanoIMApp.swift:381-396` 的深链只处理配对。
- 文案涉及 `SettingsPresentation.swift`、`CommonModels.swift:117`、`InAppIMLink.swift`。

**Node（`apps/node/src`）**：`solo-bridge.ts:1061-1693` 与 `local-admin-cli.ts:95-113` 中的“个人空间 / 团队空间”报错文案。这些只显示在 Desktop 界面，模型看不到。

**模型可见内容**：

1. `packages/dsh-integration/src/features/task-graphs.ts:20`：Global Agent 根 system prompt 中“personal or company resource space”一段。
2. `packages/dsh-integration/src/personal-security.ts:54,345-351`：PA 披露审核 prompt，以及来自 `apps/im-server/src/personal-actions.ts:21,37` 的枚举 `eligible_company_members_*`。用到它们的还有 `evals/pa_disclosure_review/cases.ts` 和相应测试。
3. 随包手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/`：`SKILL.md:25`、`references/overview.md:18`、`getting-started.md`、`web-im-and-agents.md`。
4. im-server 返回给 `agent_creation` 的选项结果中的默认可见范围。

**运维、脚本与文档**：

- `docker-compose.yml:18-19`；`docs/operations/local-stack.md:172-184`；README 中的 `IM_REGISTRATION_MODE` 一行。
- 依赖申请审批流的脚本：`scripts/verify_prospective_waiting_8_scenarios.py`、`scripts/verify_global_agent_proactivity_24h.py`。
- `tests/e2e/reliability/im-load.mts` 直接写入成员状态。

**规格**：

- 核心是 `docs/specs/im/auth-tenancy.md`。
- 另有 `desktop-client.md`、`spec.md`、`task-graphs.md`、`conversations-messages.md`、`agents-nodes.md`、`agent-work.md`、`ios-client.md`、`personal-agent.md`、`web-chat-ux.md`、`gateway-relay.md`，以及 `docs/specs/gateway/{spec,task-graphs,routing-delivery}.md`、`SPEC.md:38,76`、`docs/product/vision.md:77`。
- 条目清单见下文“契约层增量”一节。

### 既有约束

- AGENTS 架构红线：PA、Channels、IM 不 import DSH；跨包只经 product-contracts 和声明的 exports。本 unit 不改动运行时依赖方向。
- 五端对齐矩阵必须写（见下文对应章节）。随包内置 Skill 必须同步。凡改动模型可见内容，都必须纳入 `agent-context-review`、缓存前缀验证和真实模型证据。
- im-server 的数据库迁移只能走 `src/db.ts` 的版本化 `migrate(name, fn)`：启动时在同一事务内执行，按 `schema_migrations` 保证幂等。Desktop 本机 IM 是分发到用户机器上的实例，没有部署 Agent 可以操作，所以合并数据必须作为产品启动迁移执行，不能写成一次性部署提示词。
- 用户确认不考虑存量用户。因此迁移只保证**不崩溃、不越权、数据不丢**，不为存量账号设计迁移体验。
- worktree 内的真实服务必须隔离端口和数据，按 `docs/development/worktree-runtime.md` 回收。

### 可复用能力

| 能力 | 处置 | 理由 |
|---|---|---|
| `auth_invite_codes`：原子消费、次数与有效期、撤销 | **用** | 邀请链接直接复用；只改“消费即入队”的语义，并扩展到所有模式 |
| `company_initialization.admin_id`：所有者来源 | **用** | 继续作为团队所有者的权威来源；不新增角色表 |
| `is_company_admin` | **用**（契约层改名） | 继续作为管理员位；契约对外派生出 `team_role` |
| `Identity.authenticateRequest(request, requireActive=false)` | **用** | 待审批或已拒绝的用户只能访问 `/auth/me`、刷新令牌、退出登录和兑现邀请 |
| `ctx.gateway.broadcast` 和 `contacts.changed` 的发送模式 | **用** | 新增“申请数量变化”事件，发给在线管理员 |
| `space_id` 列 | **保留列、取值收敛** | 删列要重建四张表并改动所有 INSERT，收益小；收敛为常量 `company:default` 后由辅助函数统一，后续可单独清理 |
| `solo_team_hosting`（网络来源、邀请开关） | **改** | 只保留“网络暴露 + 本机邀请链接”；不再初始化组织，也不再强制改 Agent 可见范围 |
| `/company/members` 列表、审批、停用，以及邀请的增删查 | **改** | 新增 `reject`，新增按待审批状态过滤；路由路径不改名（用户看不到） |
| `membership-page.tsx` | **改**为等待页 | 去掉“申请加入 / 继续个人使用” |
| `remote-access-page.tsx`、`company-invites-card.tsx`（feat-929 重做过的邀请卡） | **改文案** | 交互保留 |
| feat-930 的跨团队导入桥（`solo-bridge.ts`、`solo-to-team-bridge-dialog.tsx`） | **改文案** | 能力和导入来源（本机托管团队）保持不变 |
| `IM_REGISTRATION_MODE` 环境变量 | **退役** | 只在 `single-team-v1` 迁移时读一次，用于保持已有实例的开放程度；此后只看数据库 |

### 相关历史

- **feat-909**：单镜像 Docker 和空白实例的首个管理员初始化。本次要在初始化页加团队名，初始化者成为所有者。
- **feat-921**：Desktop 默认本机免登录开箱，单人时界面精简。精简规则改为按“单人团队”判断。
- **feat-929**：多端配对和就地开启邀请。去掉“开启邀请时初始化公司”这一步，邀请即成员的规则推广到所有托管方式。
- **feat-930**：多工作区、资产桥接、Docker 导出。导出逻辑简化；工作区标签改用服务端团队名；导入文案改为团队之间。
- **feat-928 / bugfix-931~933**：CLI 主运行引擎相关，不受影响。

## 架构总览

```mermaid
flowchart LR
  subgraph Before["现状：IM 内两层"]
    I1["IM 服务"] --> P1["personal:A / personal:B …<br/>注册即得"]
    I1 --> C1["company:default<br/>申请+审批才进"]
  end
  subgraph After["目标：IM 即团队"]
    I2["IM 服务 = 团队<br/>team_settings(name, public_application)"] --> M2["成员 active<br/>owner / admin / member"]
    I2 --> Q2["申请人 pending / rejected<br/>只能看自身状态"]
    M2 --> O2["隐私：会话成员 + 助手可见范围<br/>（私有 / 项目级 / 团队公开）"]
  end
```

改造后：

- **数据面**只剩一个范围。能否进入团队只看成员状态是否为 `active`；团队内的隐私沿用现有的对象权限：会话成员、`collaboration_scope`、群的公开或私密、PA 私有。
- **准入**收敛为两条路径：
  - 邀请链接：注册或兑现后直接成为 `active`；
  - 公开申请：注册即进入 `pending`，管理员批准后变为 `active`，拒绝则变为 `rejected`。
- **团队名**由服务端保存。Web、iOS、Desktop 切换器、认证页和官网入口都读取这一个来源。
- **三种托管方式**（本机、自部署、官方）跑的是同一套代码和同一种数据形态。本机模式只多了“网络暴露”和“免登录 bootstrap”。

## 关键决策

**D1. 保留 `space_id` 列，把取值收敛为唯一常量 `company:default`；`personal:` 范围和 `personal_space_enabled` 的语义整体退役。**

- 理由：
  - 删列需要重建四张表、改所有 INSERT，并增加迁移风险。
  - 保留列后，辅助函数就是唯一的判定点：
    - `accountEnabled(u) = u.membership_status === 'active'`；
    - `canAccessSpace(u, s) = s === TEAM_SPACE && active`；
    - `defaultSpace() = TEAM_SPACE`。
  - 在此基础上，删除所有多空间候选循环和 `personal:` 分支：`messaging.ts` 的空间选择与单聊去重探测、`conversation-access.ts` 的观察者规则、`collaboration.ts` 的 `spaceOk`、`task-graphs.ts` 的 `accessibleSpaces`、节点交接时改写 `personal:*` 的逻辑、`readableConversationIds` 的空间列表。
  - 约 25 处 `personal_space_enabled=1 OR membership_status='active'` 统一改为 `membership_status='active'`。
  - 常量命名为 `TEAM_SPACE`，值保持 `company:default`，避免为改字符串再迁一次数据。
- 拒绝的备选：
  - 只改辅助函数、保留 `personal:` 数据：会留下多空间候选逻辑，也继续存在两层。
  - 删除 `space_id` 列：代价大，收益不在本次。
- **本人私有会话**：会话的全部参与者都是本人或本人名下的 Agent（单聊和群都算）。它取代原来“`space===personal:<owner>`”的含义，用于：
  - Work 分组中的“自己的私聊”（`isPersonalChat`）；
  - 群默认可见性：新建群若属于本人私有会话，默认私密（延续原来个人空间里的群强制私密的效果）；其他群沿用原规则（含私有或项目级助手时强制私密，否则默认公开）。
- 风险：Work 分组和群默认值改为按参与者判定，用户看到的结果与原来个人空间下的一致；需用测试覆盖。
  - PA 观察规则收敛后，等价于原来 `company:default` 下的规则，因为所有参与者的空间都相同。用隐私矩阵测试覆盖（见 M1 的 `[worker]` 标准）。

**D2. 启动迁移 `single-team-v1` 把所有实例（本机、自部署、官方）就地收敛为单层团队，失败时整个事务回滚。**

迁移步骤：

1. 新建 `team_settings` 单例表，字段为 `name TEXT NULL`、`public_application_enabled INTEGER`、`updated_at`。
2. 存在真人账号而 `company_initialization` 为空时，以最早注册的真人作为所有者补写初始化（本机 `local` 账号就属于这种情况）。
3. 所有者设为 `active` 并赋管理员位。其他 `none` 状态的账号改为 `pending`；在官方实例上，它们会出现在待审批列表中，由管理员批准或拒绝。
4. 四张表中 `space_id LIKE 'personal:%'` 的行改为 `company:default`。
5. 改写 `direct_key` 前缀。如果同一对参与者在两个空间各有一个单聊，保留最近有消息的那个作为去重键，其余的 `direct_key` 置为 NULL（会话和消息仍可读，只是不再参与去重）。
6. 公开申请开关的初值：**已有实例**在迁移时，若非本机模式且 `IM_REGISTRATION_MODE=open`，则为开（保持其原来的开放程度），其余为关。**全新实例**完成首次初始化后一律为关（spec 要求），不读环境变量。

`personal_space_enabled` 列保留但不再读取。

- 迁移后节点交接的规则见 D13。
- 理由：
  - 本机实例分散在用户机器上，只能在产品启动时迁移。
  - 与 `personal-spaces-v1` 采用同一机制，版本号保证幂等。
- 隐私不扩大：原来位于 `personal:` 的群都被强制为私密（`messaging.ts:548`）；Agent 的可见范围由 `collaboration_scope` 决定，迁移不改它；私聊只对参与者可读。
- 风险：`direct_key` 唯一冲突。迁移按第 5 步处理，并用一个包含双空间同一对参与者的夹具测试。

**D3. 加入规则：成员状态为 `pending | active | rejected | suspended`，去掉 `none`；邀请在所有模式下都是直接入队。**

注册（密码或 OAuth 首登）的结果：

| 条件 | 结果 |
|---|---|
| 带有效邀请码 | 原子消费邀请码，直接 `active`，记录事件 `invite_join` |
| 无邀请码，且团队开启了公开申请 | `pending`，并通知管理员（见 D6） |
| 无邀请码，且未开启公开申请 | 拒绝，`403 invite_required`；不发验证码，不建号 |

其他规则：

- **已有账号兑现邀请**：处于 `pending` 或 `rejected` 的账号可调用 `POST /im/v1/team/redeem-invite` 兑现邀请，直接变为 `active`；`suspended` 账号不能兑现。这是为了让被拒绝的人在拿到邀请链接后有路可走。
- **管理员动作**：在 `approve | suspend` 之外新增 `reject`，只能作用于 `pending`。`rejected` 账号不能再次提交申请，只能兑现邀请，防止反复申请；拒绝不弹确认，因为误拒绝可以用邀请补救。
- **申请入口**：`POST /company/join` 下线，返回 `410 join_not_applicable`。申请在注册时完成。
- **停用**：一律吊销该用户的会话、WS 票据和节点运行令牌，并执行 `revokeOwner`，去掉 `!personal_space_enabled` 条件；其名下的 Agent 因 `agentAvailable` 判定失败而暂停服务。被停用的人仍可登录，但只得到受限会话（与待审批、已拒绝相同），只能看到“账号已被停用”的状态页，**不能兑现邀请**。“停用后恢复”不在范围内。
- **关闭公开申请时**：已有的待审批申请保留；管理员仍可在聊天入口或设置页处理，入口在申请清空前一直显示。
- **无效邀请**：带无效邀请码注册时明确拒绝（`403 invite_invalid`），即使团队开启了公开申请，也不会悄悄转为申请；客户端引导到 `/join?reason=invalid`。
- 拒绝的备选：
  - 保留 `none`，作为“注册了但未申请”：这正是用户抱怨的路径。
  - 保留独立的申请动作：同上。

**D4. 团队名和公开申请开关存入数据库 `team_settings`，由所有者或管理员在设置中修改；`IM_REGISTRATION_MODE` 退役（只在迁移时读一次，见 D2 第 6 步）。**

- 缺省名的决定方式：
  - 本机 bootstrap 时写入 `<显示名>的团队`（英文为 `<name>'s Crew`）；Desktop 已经把 OS 显示名传给 bootstrap。
  - 空白自部署实例在初始化页填写，默认值为 `<用户名>的团队`。
  - 迁移后名称仍为空的旧实例，按所有者显示名派生，并在首次读取时写回数据库。
- 名称在 `GET /auth/config` 中公开返回，用于认证页标题和失效邀请页。这只暴露团队名，不暴露成员。
- `PUT /im/v1/team/settings` 仅允许所有者或管理员调用；修改后广播 `team.settings_changed`。
- 运维文档和 README 中关于 `IM_REGISTRATION_MODE` 的说明改为“已退役，在团队设置中切换公开申请”；从 `docker-compose.yml` 和 Docker 迁移 compose 中移除该变量。
- 拒绝的备选：继续由环境变量决定。管理员要在界面上实时切换，而环境变量做不到。

**D5. 契约在同一 unit 内全端同步，用户看不到的接口名不改。**

`identityUser`（`/auth/me`）：

- `membership_status` 枚举改为 `pending|active|rejected|suspended`。
- 新增 `team_role: 'owner'|'admin'|'member'|null`（仅 `active` 时有值）。
- 新增 `team: { name, active_member_count, invite_enabled, public_application_enabled, pending_request_count }`（仅 `active` 时返回；`pending_request_count` 仅对所有者/管理员返回当前待审批数，普通成员恒为 `0`，使 Web、Desktop 与已配对移动客户端共享一致的审批提醒与单人精简投影）。
- 删除 `personal_space_enabled`。
- `is_company_admin`、`is_solo_owner` 保留为派生兼容字段（admin 或 owner 为真；本机所有者为真），本 unit 的客户端不再读取，留待后续清理。
- `account_status` 继续返回 `active` 或当前成员状态。

`authConfigResponse`（`/auth/config`）：

- 新增 `team_name` 和 `public_application_enabled`。
- `registration_mode` 降为派生兼容字段：公开申请开启时为 `open`，否则为 `invite`。不再出现 `closed`。
- 删除 `team_hosting_enabled`。
- `solo_mode` 保留。

新增接口：

| 接口 | 用途 |
|---|---|
| `GET /im/v1/auth/invite-preview?code=` | 公开、受限流。返回 `{ valid, team_name, inviter_display_name? }`。仅有效邀请可附创建者显示名，不区分失效原因 |
| `GET / PUT /im/v1/team/settings` | 读写团队名与公开申请开关 |
| `POST /im/v1/team/redeem-invite` | 已登录的 pending / rejected 账号兑现邀请 |
| `GET /im/v1/company/members?status=pending` | 列出待审批申请 |
| `POST /im/v1/company/members/:id/reject` | 拒绝申请 |

新增 WS 事件：

| 事件 | 接收方 |
|---|---|
| `team.join_requests_changed {pending_count}` | 在线管理员 |
| `team.settings_changed {name, public_application_enabled}` | 在线成员 |

其他：

- Desktop 本地契约：工作区条目新增 `team_name`（只读，来自服务端），删除本地改名。
- `generated_desktop_*.rs` 随 schema 重新生成。
- `/company/*` 路径和 `workspaceMode: solo|remote` 等内部命名不改，避免无用户价值的改动面。
- 理由：
  - 用户确认不考虑存量，客户端在同一 unit 内一起升级。
  - 保留兼容字段只是防止旧 iOS 包解码时崩溃。

**D6. 申请人的等待页轮询 `/auth/me`；管理员靠 WS 事件实时更新待审批数量，并在聊天列表顶部就地审批。**

- **等待页**：
  - Web、Desktop、iOS 在等待页每 5 秒请求一次 `/auth/me`，窗口重新获得焦点时立即请求一次。
  - 状态变为 `active` 后直接进入团队工作台：首次进入走 onboarding，否则进入 chat。
  - 状态变为 `rejected` 时切换为拒绝态。
  - 待审批用户不开放 WS，避免为未入队账号建立实时通道。
- **管理员入口**：
  - 聊天会话列表顶部显示紧凑入口“N 人申请加入团队”。
  - 点开后，Web 宽屏为弹层，窄屏为底部抽屉，iOS 为 sheet。每行显示申请人，提供批准或拒绝，处理完一行即移除该行；没有待审批时入口消失。
  - 入口内保留“成员管理”链接，指向完整设置页。
  - **显示优先级高于单人团队精简（见 D9）**：只要 `public_application_enabled === true` 或 `pending_request_count > 0`，即使本机团队只有所有者一人且未开邀请，聊天内待审批入口（有待审批时）与成员管理路由也不得被隐藏；关闭公开申请但仍有待审批申请时同样保留至清空。
  - 数量来源：首屏取自 `/auth/me.team.pending_request_count` 并可在展开时请求 `GET members?status=pending`，之后由 `team.join_requests_changed` 实时刷新。
  - Desktop 在应用失焦时，对每条新到达的申请复用现有原生通知通道，最多提醒一次。
- 拒绝的备选：
  - 申请人也走 WS：要为未入队账号开放实时通道，增加越权面；轮询 5 秒已满足“无需刷新”。
  - 只给管理员发系统通知：不满足“打开聊天就能看到”。

**D7. 入口路由：`/register` 按加入方式渲染；新增 `/join` 承载“仅限邀请 / 邀请失效 / 粘贴邀请链接”；官网的注册入口全部改为下载加“加入团队”。**

`/register` 的四种状态：

| 状态 | 页面 |
|---|---|
| 带 `?invite=`，邀请有效 | 标题“加入 <团队名>”，邀请横幅，按钮“加入团队” |
| 带 `?invite=`，邀请失效 | 跳转 `/join?reason=invalid` |
| 不带邀请，公开申请开启 | 标题“申请加入 <团队名>”，提交前说明需管理员批准，按钮“提交申请” |
| 不带邀请，公开申请关闭 | 跳转 `/join` |

- 客户端发送邀请码时不再判断 `registration_mode`。
- `/join` 是“加入团队”的统一落点，同时区分「同源加入」与「官网/跨服务邀请链接引导」：
  - 始终提供“粘贴邀请链接”的输入框，以及登录入口：
    - **粘贴纯邀请码或同源邀请链接**：直接站内跳转到当前服务的 `/register?invite=<code>`；
    - **粘贴跨源有效邀请链接**（如官网访客粘贴同事自部署服务器或 Tailscale / 局域网本机托管团队的邀请链接）：先严格校验 URL 合法性（仅允许 `https:` 或受控私网 `http:`，拒绝 `javascript:`/`data:`、含 `user:pass@`、非 `/register?invite=` 或缺邀请码的链接）；**绝不静默自动跳转**（防开放重定向钓鱼），在原位清晰展示解析出的目标团队服务主机（如 `team.example.com`），并说明“将前往该团队服务加入，不会携带当前站点的任何登录状态”；用户点击确认后在浏览器打开 `<target_origin>/register?invite=<code>`（不附带任何当前站 Cookie、Token 或查询凭据；若处于 Desktop WebView 中，则直接交由 Desktop 宿主走 D8 切换/新增目标团队并打开注册页）。
  - 公开申请关闭时：标题为“<团队名>仅限邀请加入”（即原型 s3）。
  - 公开申请开启时：标题为“加入 <团队名>”，主按钮为“申请加入”，指向 `/register`；粘贴邀请链接作为次要入口。
  - `?reason=invalid` 时：标题为“邀请链接已失效”，其余同上。
- 官网（`product-header.tsx`、`public-home-page.tsx`、`public-download-section.tsx`）：主行动为下载；原来的“注册”按钮改为“加入团队”，指向 `/join`（凭借上述跨源安全引导，访客可从官网直接进入官方团队或任意自部署/本机托管团队，且不引入跨团队身份或联邦）。

**D8. 客户端粘贴邀请链接加入团队，复用各端现有的切换服务器机制。**

- **Desktop**：团队切换弹窗中的“加入团队”接受完整邀请链接，解析出 origin 和邀请码。复用现有远端工作区的 upsert 和受控 HTTP / HTTPS 校验，切换后打开 `/register?invite=`。
- **iOS**：
  - 认证页的服务器输入框接受邀请链接，解析逻辑同上；完成注册后加入账号与服务器的隔离存储。
  - 新增 `https://<host>/register?invite=` 通用链接或应用内粘贴的识别。若无法注册通用链接，以“粘贴邀请链接”作为保底，并写入 iOS 验收标准。

**D9. 本机托管团队：bootstrap 即建团队；开启邀请只做“网络暴露 + 邀请链接”。**

- **bootstrap**：
  - 创建所有者账号（`active`，管理员），写入团队初始化和团队名。
  - 已有本机库时，由 D2 的迁移收敛，bootstrap 只复用已有所有者。
- **开启邀请**：去掉“初始化组织、强制 `owner_only`”。邀请开关仍然维护 `solo_team_hosting.invite_enabled` 和那一条活跃邀请链接。
- **单人团队判定**：`solo_mode && active_member_count === 1 && !invite_enabled && !public_application_enabled && pending_request_count === 0`。
  - 仅在满足上述全部条件时进入单人精简态：新建 Agent 默认私有（延续 feat-921 / 929 的单人体验），隐藏“同事”分类与成员管理等多人入口。
  - 一旦所有者开启公开申请，或存在未清空的待审批申请（哪怕已关闭公开申请、未开邀请且 `active_member_count === 1`），立即解除隐藏，保障聊天列表待审批入口与 `/settings/company` 成员管理页可访问（`SoloHiddenTeamRoute` 与 iOS 菜单同步遵循此共享投影，已配对移动客户端表现一致）。
  - 前端 `useSoloWorkspaceState` 改为基于 `/auth/me.team` 计算，删除本地覆盖 store。
- **公开申请**：本机团队同样可以开启，默认关闭。界面放在“邀请成员”面板的高级区。

**D10. Docker 迁移导出与空白初始化按团队语义简化。**

- **导出**：所有者本来就是 `active` 管理员，导出只设置用户名和密码。团队名、成员、会话随数据库带走；清理 `solo_team_hosting`。compose 中不再写入 `IM_REGISTRATION_MODE`，公开申请开关沿用数据库里的值。
- **初始化页**（`initial-setup-page.tsx`）：新增“团队名称”字段（带默认值）。CLI `init-admin` 新增可选参数 `--team-name`。

**D11. 模型可见文本统一为团队语义，按 Context 变更走审查。**

逐处见下文“模型 Context 影响”一节。PA 披露审核的枚举值从 `eligible_company_members_*` 改名为 `eligible_team_members_*`，im-server、dsh-integration、评测用例和测试同步修改。

**D13. 节点整机交接后，被转移的 Agent 退出原主人的私有会话，同时以独立只读归属表承接原主人的历史读取权。**

- 背景：原来交接时把 `personal:*` 改写给接收人，借此切断与旧个人空间的联系。空间合并后，不仅被转移的 Agent 不能留在原主人私有会话的参与者中（防止新主人通过该 Agent 读到原主人私聊），还必须解决“纯 Agent 私聊（如 `X↔Y` 或 `X↔Z`，原主人 `A` 本身不是 `conversation_participants` 成员、原来仅靠 `observerOwners` 旁观）在移出参与者后原主人失去历史读取入口”的问题。
- **数据结构**：新增 `conversation_historical_readers(conversation_id TEXT NOT NULL, user_id TEXT NOT NULL, archived_at TEXT NOT NULL, PRIMARY KEY (conversation_id, user_id))`。
- **交接事务规则**（`deviceCommit` 跨 owner 转移，**在更新 `agent_profiles.owner_id` 之前**执行）：
  1. 找出所有包含至少一个被转移 Agent、且交接前全部参与者均为原主人 `A` 或 `A` 名下 Agent 的「原主人私有会话」`C`（覆盖单聊 `A↔X`、`X↔Y`、`X↔Z` 与私有群 `A+X+Z`、`X+Y`）；
  2. 对每个 `C`：`INSERT OR IGNORE INTO conversation_historical_readers(conversation_id, user_id, archived_at) VALUES (C.id, A.user_id, now)`，持久承接 `A` 对 `C` 的历史只读归属；
  3. 从 `conversation_participants` 删除本次被转移的 Agent；
  4. 若 `C.type === 'direct'`：清空 `C.direct_key = NULL`，确保后续同一对 Agent（如 `X↔Y` 归新主人 `B` 后，或 `A↔X`、`Z↔X` 在 `X` 为团队公开时）再发起直聊时创建全新会话，不触发 `direct_key` 唯一冲突，也绝不复用 `C` 的旧历史。
- **查询与写权限边界**：
  - `conversationRowAccess`：先验 `currentActorCanAccess`（原主人必须仍为 `active`，停用即失权），再查 `conversation_historical_readers`：命中则授予读取权（非成员时 `is_observer: true, can_join: false`）；当 `C.type === 'direct'` 且存在历史归属记录（对端已交接移出）时，无论原主人或留下的原主人 Agent `Z` 均设为只读（`can_write: false, write_blocked_reason: 'agent_transferred'`）；私有群若仍有未转移参与者（如 `A+Z`）则继续可读写，若参与者已清空（如 `X+Y`）则仅 `A` 只读。`messaging.conversation()` 兼容空参与者列表（回退使用 `c.title`）。
  - `readableConversationIds`（消息搜索）与 `messaging.conversations(userId, "joined")`（聊天列表）均并入 `conversation_historical_readers` 中归属 `userId` 的会话；附件与任务图经 `conversationAccess` 自动继承原主人只读权。
  - 新主人 `B` 与已移出的 Agent 既不在 `conversation_participants` 也不在 `conversation_historical_readers`，且 `directAgentOwners` 无法命中，因此均无法读取、搜索或写入 `C`；`deviceCommit` 既有的 `captureTaskContextAccess` + withdrawal 自动撤回其任务上下文访问。
  - 保留既有的本机 workspace / Work 随节点整机交接转移边界，不将本机物理工作区与历史聊天权限混为一谈；与其他成员共有的会话不受影响，按既有成员与可见范围规则处理。
- 由 G1 审查，并补齐四类自动化测试：① 两名同主人 Agent 均被交接（`X↔Y`，原主人非 participant）；② 仅交接其中一名（`X↔Z`，原主人非 participant）；③ 原主人与单个 Agent 私聊（`A↔X`）；④ 交接后 `X↔Y` 在新主人名下新建 direct 不撞 `direct_key` 且历史严格隔离。

**D12. 拆为两期顺序交付（用户已确认），边界与过渡态明确隔离。**

- **M1（单层团队模型、基础准入与全端术语收敛）**：
  - 服务端完成全部单层模型改造、启动迁移 `single-team-v1`、D13 交接历史读取表与查询、成员状态 `pending|active|rejected|suspended`（去掉 `none`、`/company/join` 返 410）、所有模式下邀请直入 `active`、`team_settings`、`/auth/config` 与 `/auth/me` 新字段、停用全量吊销与受限会话、本机 bootstrap 命名团队、Docker 导出简化与 `.github/workflows/docker-im.yml` 同步、空白初始化团队名。
  - 客户端同步全端术语、团队名展示与 Desktop 切换器、单人精简投影、模型可见内容，并完成**M1 最小过渡适配**：`/register` 无视模式提交 `?invite=` 直入 `active`，开启公开申请时无邀请提交进入 `pending`；既有 `/membership` 状态页移除「申请加入团队 / 继续个人使用」，展示 `pending/suspended` 基础状态、手动刷新与退出登录；管理员暂经既有团队成员设置页（`/settings/company`）批准 `pending` 成员。
  - M1 交付后系统完全可独立运行与验收，且**不提前将包含 M2 未实现承诺的 delta-spec 归并入 `docs/specs/**`**。
- **M2（加入体验重做与完整归档）**：
  - 服务端补齐 `reject`、`members?status=pending`、`team.join_requests_changed` 事件、`invite-preview`、`redeem-invite`。
  - 客户端替换 M1 的过渡认证/状态页为完整体验：`/register` 四态、`/join`（含跨源邀请链接安全引导与失效态）、5 秒轮询自动进入的等待/拒绝页（拒绝态支持粘贴邀请恢复）、Web/iOS 聊天列表顶部待审批入口与浮层/底部抽屉/sheet、Desktop 失焦申请通知与粘贴邀请链接加入、iOS 粘贴/深链加入、官网首页改为下载加「加入团队」。
  - M2 验收通过后，统一将全部 delta-spec 归并至 `docs/specs/**`。

## 接口与数据流

### 成员状态

```mermaid
stateDiagram-v2
  [*] --> active: 邀请注册 / bootstrap / 初始化 / redeem-invite
  [*] --> pending: 公开申请注册
  pending --> active: 管理员批准 或 兑现邀请
  pending --> rejected: 管理员拒绝
  rejected --> active: 兑现邀请
  active --> suspended: 管理员停用
```

### 公开申请到入队

```mermaid
sequenceDiagram
  participant V as 访客(Web/iOS/Desktop)
  participant IM as im-server
  participant A as 管理员客户端
  V->>IM: GET /auth/config (team_name, public_application_enabled)
  V->>IM: POST /auth/register (无邀请码)
  IM-->>V: 令牌 + membership_status=pending
  IM-->>A: WS team.join_requests_changed {pending_count}
  loop 每 5s / 窗口重新获得焦点
    V->>IM: GET /auth/me (requireActive=false)
  end
  A->>IM: POST /company/members/:id/approve
  IM-->>A: WS team.join_requests_changed
  V->>IM: GET /auth/me → active
  V->>V: 进入团队工作台
```

### 访问判定（收敛后）

| 判定 | 规则 |
|---|---|
| 进入数据面 | `membership_status==='active'`；Agent 主体要求其主人为 `active` 且 Agent 未失效 |
| 待审批 / 已拒绝 / 已停用的账号 | 只能访问 `/auth/me`、`/auth/refresh`、`/auth/logout`、账号自身的资料与密码；待审批和已拒绝的账号另可调用 `/team/redeem-invite`；其他接口返回 `403 team_membership_required` |
| 会话与 Agent 可见性 | 沿用会话成员、`collaboration_scope`（普通助手三档、PA「团队公开/私有」两档且私人配置/记忆/Work 仅主人可见）、群公开或私密等既有规则；去掉空间分支；节点交接后原主人私有会话经 `conversation_historical_readers` 保留只读归属 |
| 管理动作 | 所有者或管理员可以审批、拒绝、停用、管理邀请、修改团队设置；所有者不能被停用 |

## 前端原型

- 原型要判断的设计决定（全部来自 D6 / D7）：
  1. “申请加入 <团队名>”的注册页如何在提交前讲清需要审批，以及它与“持邀请加入”的区别；
  2. 等待页提供哪些信息和操作，批准或拒绝后的过渡；
  3. 仅限邀请页和邀请失效页的引导；
  4. 管理员在聊天列表中的待审批入口：位置、视觉分量、批准与拒绝的操作路径，以及窄屏下的形态。
- 原型入口：[prototype.html](prototype.html)。
- 覆盖范围：Web 宽屏（1280）与窄屏（390）。Desktop 主窗口与 Web 共享。iOS 不做 HTML 原型，按 D6 / D8 写入验收标准。

- 用户目标与体验方案：
  - **访客**：在第一屏就知道“提交即申请、需批准”，或“持邀请可直接进入”；没有可用的加入方式时，得到“索取或粘贴邀请链接”的出路，而不是一个提交后才报错的表单。
  - **申请人**：只需知道三件事：等谁、要不要做什么、结果如何到达。为此去掉现在的“刷新状态 / 继续个人使用”。
  - **管理员**：在日常停留的聊天列表中，以最短路径完成审批；完整的成员管理仍在设置页。
- 交互边界：
  - 导航轨、会话列表和空白主区是静态背景；
  - 橙色虚线框内是本次新增，可交互；
  - 顶部“仅演示”栏用于模拟管理员动作和切换视口，不属于产品。
- 原型的 `#s1…#s4-*` 锚点可以直接打开各个状态。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/register`（`register-page.tsx`、`auth-page-frame.tsx`、`auth-scene.tsx`） | 左侧协作插画，右侧表单；标题是泛化的“创建账号”；邀请码只在 `invite` 模式下显示为输入框 | 沿用框架、插画和字段。改善：标题直接说明加入哪个团队、是否需要批准；邀请码由链接携带，不再要求手填 | “申请加入 XX 科技”和“提交申请”；持邀请时为“加入 XX 科技”、邀请横幅（复用 `.im-auth-admin-notice`）和“加入团队” |
| `/membership`（`membership-page.tsx`） | “申请加入团队 / 继续个人使用 / 刷新状态” | 沿用页框和“退出登录”。删除申请和继续个人使用（概念已不存在）以及手动刷新（改为自动） | 团队状态卡（团队名、申请账号、状态胶囊）加两条“接下来会发生什么”；提供批准过渡态和拒绝态（拒绝态内可粘贴邀请链接） |
| `registration_mode==="closed"` 时的注册页 | 一句关闭说明加“返回登录” | 改善：给出可行动的出路 | `/join`：“XX 科技仅限邀请加入”，“已有邀请链接？粘贴链接”展开为输入框；邀请失效时为同一页面的变体 |
| `/settings/company` 审批（`company-members-page.tsx:134`），入口在用户菜单深处 | 管理员要主动进入设置才能发现申请 | 沿用成员行的视觉（`company-avatar`、`company-action`）。改善：入口移到聊天列表 | 会话列表搜索框下方 44px 的入口行，带数量徽标；宽屏为锚定浮层，窄屏为底部抽屉；行内批准或拒绝，处理后有短暂反馈并收起；底部有“成员管理”链接 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| s1 申请注册页：标题含团队名、提交前说明需要批准、“提交申请” | must-match | `/register`（公开申请开启，无邀请） | 1280 / 390；含邮箱验证两步流程时的标题与按钮 | M2 `[reviewer]` 公开申请 Scenario 2 |
| s1 持邀请：标题“加入 <团队名>”、邀请横幅、无审批说明、不显示邀请码输入框 | must-match | `/register?invite=` | 1280 / 390 | M2 `[reviewer]`（M1 仅验持邀请直入 `active` 的功能过渡态，视觉四态在 M2 兑现） |
| s1 邀请横幅中邀请人的显示名 | must-match | 有效邀请的注册页 | 1280 / 390 和 Desktop | 复用浅紫色横幅与团队标记，中文次行沿用原型「<显示名> 分享的邀请链接」。来源为邀请创建者（无法识别转发者），缺少显示名时省略次行。 |
| s2 等待页：团队状态卡、自动进入说明、无团队内容、无刷新或继续个人使用 | must-match | 待审批账号登录后 | 1280 / 390；pending、批准过渡、拒绝 | M2 `[reviewer]` 公开申请 Scenario 2、4、5 |
| s3 仅限邀请页与失效邀请页：粘贴链接（含跨源链接目标主机确认，不静默跳转）、登录入口、无注册表单 | must-match | `/join`、`/join?reason=invalid` | 1280 / 390；含同源与跨源链接粘贴 | M2 `[reviewer]` 访客指引、邀请失效、官网入口 |
| `/join` 在公开申请开启时的形态（“加入 <团队名>”加“申请加入”主按钮，粘贴链接为次要）：原型未画，沿用 s3 版式 | may-adapt | `/join`（公开申请开启） | 1280 / 390 | M2 `[reviewer]` 官网入口、公开申请 Scenario 2 |
| s4 聊天列表待审批入口：位置（搜索下方、列表上方）、数量徽标、普通成员不可见、单人本机团队开启公开申请或有 pending 时可见、清空后消失 | must-match | 管理员 `/chat` | 1280 / 390 | M2 `[reviewer]` 公开申请 Scenario 3 |
| s4 浮层 / 底部抽屉：申请人行、批准与拒绝、处理反馈、“成员管理”链接 | must-match | 同上 | 1280 浮层，390 底部抽屉 | 同上 |
| s4 动效时长、反馈文案细节 | may-adapt | 同上 | — | M2 体验独立评价 |
| 静态背景（导航轨、会话列表、空白主区、插画） | out-of-scope | — | — | N/A |

### 原型走查

- **实际渲染与走查范围**：用 headless Chrome 渲染，四个界面的全部状态分别在 1280 和 390 两种宽度下截图；390 通过 DevTools 协议的视口仿真。截图位于会话 scratch 下的 `prototype-shots/`（`d-*` 为 1280，`m-*` 为 390），由原型作者保存。两种宽度下都没有横向溢出。
- **与当前产品对照**：CSS 取自当前的 `global.css`、`auth-page.css`、`product-entry.css`、`app-shell.css`、`company-members-page.css`，背景结构对应 `app-shell.tsx` 和 `conversation-sidebar.tsx`。
- **体验判断与修正**：
  - 入口文案用“申请加入团队”加数量徽标，避免数字重复出现；读屏读完整句“3 人申请加入团队”。
  - 拒绝不弹确认框：被拒绝的人仍可凭邀请加入，误拒绝可以补救，加一层确认只会增加管理员的操作。
  - 被拒绝的人不能再次提交申请，只能走邀请链接，防止反复骚扰。
  - 等待页去掉手动刷新，以免用户误以为需要自己操作。
- **未验证项**：
  - 邮箱验证两步流程下的申请页没有画出（只改标题和按钮），在 M2 中验真实页面；
  - 没有用真机手机浏览器检查底部抽屉；
  - 实时更新只是模拟。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | shared | 承担全部认证与准入页、等待页、聊天内审批入口、团队设置、文案收敛和官网入口；Playwright 浏览器测试加真实服务旅程 |
| Desktop (macOS) | native-sync | 主窗口共享 Web；原生侧负责工作区标签改为服务端团队名、删除本地改名、粘贴邀请链接加入、本机 bootstrap 写团队名、Docker 导出调整、内置 HTML 文案、失焦时的申请通知；用打包产物做真实旅程 |
| Desktop (Windows) | native-sync | 同 macOS，无平台差异逻辑；做 Rust 单测和 Windows CI 打包冒烟，不单独录屏 |
| iOS | native-sync | 成员状态和 `accountEnabled` 改为单层判定；新增等待与拒绝页（轮询）、聊天列表待审批入口加 sheet、粘贴或通用链接加入、团队名展示、文案收敛；做 XCTest 加模拟器旅程 |
| Node (macOS / Windows / Linux) | shared | 只改 `solo-bridge.ts` 和 `local-admin-cli.ts` 中面向 Desktop 的报错文案，无运行逻辑变化；跑现有单测 |

## 模型 Context 影响

| Consumer | 来源与生命周期 | Before → After | 验证 |
|---|---|---|---|
| Global / 普通 Agent 根 system prompt（任务图特性） | `dsh-integration/src/features/task-graphs.ts:20`，常驻，属于缓存前缀 | “fixed personal or company resource space… Joining a company never publishes personal-conversation Tasks…” → “Tasks stay inside the conversation they belong to; team members can read Tasks of public groups they can see, while private chats and private groups stay visible only to their participants.” | `verify-context-cache-prefix` 重新确认前缀稳定（文字变化只影响一次）；`agent-context-review` |
| PA 披露审核模型 | `personal-security.ts:54,345-351` 的 prompt 加 im-server `personal-actions.ts` 的枚举结果 | `eligible_company_members_*`、“company members” → `eligible_team_members_*`、“team members” | 评测 `evals/pa_disclosure_review` 的相关用例用真实模型跑，判定分布不劣于基线 |
| PA 加载的随包手册 | `nanoassistant-docs` 按需加载 | “个人空间 / 公司空间 / 申请审批”等说法 → 团队、邀请链接、公开申请、团队切换、“从其他团队导入” | 真实模型 PA 问答：“怎么拉同事进来 / 别人怎么加入”，回答不出现旧概念 |
| `agent_creation` 选项结果 | im-server 返回的默认可见范围 | 单人团队默认 `owner_only`，多人团队沿用原默认；结果文案不出现“个人空间” | im-server 单测加一次 PA 真实创建助手的轨迹 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 服务端模型与迁移 | 单层判定是否完整替换两层，有无遗漏的 `personal:` 或 `personal_space_enabled` 分支；迁移是否幂等、不越权、不丢数据，并正确处理 `direct_key` 冲突；D13 节点交接后原主人对纯 Agent 私聊的历史只读承接与 `direct_key` 隔离；准入状态机、停用吊销、契约字段与 D3~D5 是否一致 | `change-code-review`（M1、M2 各一轮） | diff 加 im-server 全量测试；用本机 Solo 库和多用户库的副本跑迁移（包括双空间同一对参与者的单聊）；隐私矩阵测试覆盖私有、项目级、团队公开、PA 两档、私聊、PA 旁观及 D13 四类节点交接场景；`rg 'personal:\|personal_space_enabled'` 只允许出现在迁移代码中 |
| G2 模型 Context | 根 prompt、披露审核、手册、`agent_creation` 结果的新说法是否准确、无旧概念残留；缓存前缀是否稳定 | `agent-context-review` + `verify-context-cache-prefix`（M1） | 真实模型：PA 披露审核评测子集，加两轮 PA 手册问答的轨迹；缓存前缀验证 skill 的产出 |
| G3 真实产品旅程与体验 | 用户能否按 spec 场景 1~7 完成任务：本机开箱得到命名团队、邀请同事直入、公开申请、等待、聊天内审批与拒绝、仅限邀请/失效邀请/官网跨源邀请、跨团队切换与导入、停用、Docker 迁移恢复；界面是否已无旧概念；原型 must-match 是否兑现 | `product-journey-review` + `frontend-experience-review`（M1 验 M1 Scenario 子集，M2 验 M2 加入体验全量） | 真实交付载体不降级：① Desktop 开箱/命名/邀请/切换/导出必须运行真实构建的 `Crewden.app` 隔离主窗口；② Docker 空白初始化与导出迁移包恢复必须运行真实 `Dockerfile` 镜像与导出 `docker-compose.yml`（本机 Docker 或 GitHub Actions `docker-im.yml` `ubuntu-24.04` 真实容器，不得用源码 Node 进程替代）；③ 普通共享 Web 旅程用隔离源码栈；④ iOS 用真实模拟器；录屏见下 |

**关键旅程录屏**：

1. 公开申请：访客在“申请加入”页注册，进入等待页；管理员在聊天列表中批准，申请人自动进入团队。Web 1280，两个浏览器窗口并排，不做前后对照。
2. 本机团队：Desktop 首次开箱看到“<名>的团队”，开启邀请并复制链接；另一浏览器打开链接，注册后直接入队。macOS Desktop 打包产物。
3. iOS：粘贴邀请链接加入团队，以及管理员在聊天列表中通过 sheet 审批。iPhone 模拟器。

## 契约层增量 (delta-spec)

delta 文件位于 `specs/` 下，镜像 canonical 路径：

- **IM `auth-tenancy.md`**：
  - 重写准入、资源空间、停用、注册策略与邀请、本机团队托管、实例能力发现、官网入口、空白初始化、Web 账号设置等条目；
  - 新增团队设置、公开申请等待与审批、邀请预检与兑现。
  - 见 [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)。
- **IM `desktop-client.md`**：
  - 本机工作区与切换（L250 及其下各 Scenario）、多端配对与邀请（L281）、多工作区与资产桥接（L305）、Docker 迁移（L327）这几条 Requirement 改为团队语义；
  - 新增粘贴邀请链接加入团队。
  - 见 [specs/im/desktop-client.md](specs/im/desktop-client.md)。
- **IM `web-chat-ux.md`**：协作入口（L641）、成员管理（L591、L606）改为团队语义，并新增聊天内待审批入口。见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)。
- **IM `ios-client.md`**：业务与权限（L12）、公司管理入口（L347）、配对接入本机空间（L557）等条目改为团队语义，并新增等待页与聊天内审批。见 [specs/im/ios-client.md](specs/im/ios-client.md)。
- **IM 其余文件**：`task-graphs.md`、`conversations-messages.md`、`agents-nodes.md`、`agent-work.md`、`personal-agent.md`、`gateway-relay.md` 中涉及私人空间或公司资格的条目，改为团队成员与对象权限的表述，判定结果不扩大。见 `specs/im/` 下的同名文件。
- **IM `spec.md`**：职责①改写，`Canonical Areas` 摘要和计数同步。
- **Gateway**：`docs/specs/gateway/spec.md`、`task-graphs.md`、`routing-delivery.md` 中的空间与公司措辞改为团队；`personal-agent.md` 中提议卡位置的“私人空间”改为“主人私聊”。见 `specs/gateway/`。
- **跨包与产品文档**（随 M1 直接修改，不走 delta）：`SPEC.md:38,76`、`docs/product/vision.md:77`、`docs/operations/local-stack.md:172-184`、README 中的 `IM_REGISTRATION_MODE` 一行。

## 风险与回退

一次性升级与备份/恢复约束见 [部署提示词](deployment-prompt.md)。该提示词不授权生产部署。

| 风险 | 缓解 |
|---|---|
| 迁移中 `direct_key` 唯一冲突导致启动失败 | 按 D2 第 5 步处理冲突，夹具覆盖；迁移在单一事务内，失败则回滚并保持旧库可用（启动报错，不写坏数据） |
| 合并空间后私有内容被意外暴露 | 不改 `collaboration_scope` 和群可见性；隐私矩阵测试，加 G1 审查 |
| 待审批账号原来靠个人空间持有 WS，现在失去实时通道 | 设计上即如此，等待页改为轮询（D6） |
| 旧 iOS 包遇到新字段或缺失字段 | 保留 `is_company_admin` 等兼容字段；用户确认不考虑存量，可接受 |
| 官方实例中 `none` 用户大量转为 `pending`，淹没待审批列表 | 存量很少；管理员可以逐个拒绝。另提供只读的计数观察 |
| 回退 | 版本回退前先备份数据库（迁移不可逆）。M1 和 M2 分别是可发布的状态，M2 出问题时可只回退 M2 的客户端改动，M1 的数据模型保留 |

## 一次性部署迁移

部署顺序与有效旧环境保留要求见 [部署提示词](deployment-prompt.md)。数据收敛由产品启动迁移 `single-team-v1` 完成（D2），因为本机 Desktop 实例分散在用户机器上，必须由产品自身迁移。官方实例在升级部署时同样经启动迁移完成；按现有部署 runbook 先备份数据库即可。迁移的功能、幂等和失败回滚在 M1 中用库副本隔离验证。

## Runbook for Reviewer

| 服务 / 门禁 | 停止 / 清理命令 | 启动 / 验证命令 | 健康与成功判据 |
|---|---|---|---|
| 隔离源码栈（普通共享 Web/后端旅程：公开申请、等待、审批、`/join`、官网入口、停用与隐私矩阵） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS $IM_URL/health` 返回 200；`/im/v1/auth/config` 返回 `team_name` 与 `public_application_enabled` |
| 真实 macOS 打包 Desktop 安装产物（`Crewden.app` 主窗口，必验：开箱命名团队、原地邀请、团队切换器、跨团队导入、导出迁移包；不得用 `--headless-host` 替代） | `"$PKG_DIR/Crewden.app/Contents/MacOS/crewden-desktop" --isolated-root "$ISO_ROOT" --stop && rm -rf "$ISO_ROOT" "$PKG_DIR"` | `cargo build --release --manifest-path apps/desktop/Cargo.toml && python3 scripts/package-macos-desktop.py --binary apps/desktop/target/release/crewden-desktop --out-dir "$PKG_DIR" --app-out "$PKG_DIR/Crewden.app" --source-commit "$REVIEW_SHA" && "$PKG_DIR/Crewden.app/Contents/MacOS/crewden-desktop" --isolated-root "$ISO_ROOT"` | 真实主窗口打开免登录进入 `<称呼>的团队`；`/desktop/internal/status` `ready: true`；`GET /desktop/v1/workspaces` 返回服务端 `team_name`；导出的 `crewden-im-migration-*.tar.gz` 完整生成 |
| 真实 Docker 容器（必验：空白自部署初始化 + 用导出 `.tar.gz` 内 `docker-compose.yml` 启动真实构建镜像；不得用源码 Node 进程等效替代） | `CREWDEN_IM_IMAGE="$REVIEW_IMAGE" IM_PORT=18014 docker compose -p "$MIG_PROJECT" -f "$MIG_DIR/crewden-im-migration/docker-compose.yml" down -v --remove-orphans; IM_PORT=18012 docker compose -p "$BLANK_PROJECT" -f docker-compose.yml -f "$BLANK_OVERRIDE" down -v --remove-orphans; rm -rf "$MIG_DIR"` | 本地有 Docker 时：`docker build -t "$REVIEW_IMAGE" .`，① 按下方隔离 override，以 `IM_PORT=18012 docker compose -p "$BLANK_PROJECT" -f docker-compose.yml -f "$BLANK_OVERRIDE" up -d --pull never` 启空白实例验 `setup_required: true`、初始化设团队名与默认关闭公开申请；② `tar -xzf "$EXPORT_TAR_GZ" -C "$MIG_DIR"` 后在 `crewden-im-migration/` 执行 `CREWDEN_IM_IMAGE="$REVIEW_IMAGE" IM_PORT=18014 docker compose -p "$MIG_PROJECT" up -d --pull never`。本机无 Docker 守护进程（如无 Docker Desktop 的 macOS）时，必须经 PR/分支运行同步更新后的 GitHub Actions `.github/workflows/docker-im.yml`（`ubuntu-24.04` 真实 Docker 运行时）取证；两处均不可用时记为未完成缺口 | 空白容器初始化后 `team_name` 生效且 `public_application_enabled: false`；迁移容器 `id -u == 1000`、`/data/.im_jwt_secret` 与 `/data/im_service.sqlite3` 权限 `600`、compose 无 `IM_REGISTRATION_MODE`、`/im/v1/auth/config` `setup_required: false`、所有者以 `team_role: "owner"` 登录并完整读回团队名、成员、历史消息、附件与头像 |
| 迁移副本验证（`single-team-v1`） | `kill "$MIG_SRC_PID"; rm -rf "$MIG_COPY"` | 将 preview 基线版本生成的 Solo 库与多用户库（含同对参与者双空间单聊）复制到 `$MIG_COPY`，以隔离 `im-server` 启动指向该副本并验证幂等重启 | 启动与二次重启均成功；无 `personal:` 行；`direct_key` 唯一无冲突；原私有内容仅原参与者可读；`none` 成员转为 `pending` |
| iOS 模拟器 | 关闭模拟器 | `xcodebuild -scheme NanoIM -destination 'platform=iOS Simulator,name=iPhone 16'` 后安装运行，连接隔离 IM | 邮箱/OAuth 按返回状态分流，完成粘贴邀请加入、等待页自动进入与聊天内 sheet 审批旅程 |

**真实产物隔离准备**（从受审 worktree 执行；下列变量供上表启动与清理共用）：

```sh
REVIEW_SHA=$(git rev-parse HEAD)
REVIEW_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/feat934-review.XXXXXX")
PKG_DIR="$REVIEW_ROOT/package"
ISO_ROOT="$REVIEW_ROOT/desktop"
MIG_DIR="$REVIEW_ROOT/migration"
BLANK_OVERRIDE="$REVIEW_ROOT/blank.override.yml"
BLANK_PROJECT="feat934-blank-$(basename "$REVIEW_ROOT" | tr '[:upper:].' '[:lower:]-')"
MIG_PROJECT="${BLANK_PROJECT}-mig"
REVIEW_IMAGE="crewden-im:feat934-$REVIEW_SHA"
mkdir -p "$PKG_DIR" "$MIG_DIR"
cat > "$BLANK_OVERRIDE" <<EOF
services:
  crewden-im:
    image: $REVIEW_IMAGE
    container_name: ${BLANK_PROJECT}-im
EOF
IM_PORT=18012 docker compose -p "$BLANK_PROJECT" -f docker-compose.yml -f "$BLANK_OVERRIDE" config
```

- 在干净的受审提交上构建，记录 `REVIEW_SHA`、构建日志与 seed manifest 的 `source_commit`；使用新建目录，不复用旧 `.app`。打包必须完成（不传 `--skip-dmg`），记录签名后 `.app` 可执行文件与 DMG 的 SHA256，并核对 seed manifest 的 `source_commit` 等于 `REVIEW_SHA` 后再启动主窗口；codesign 会改写包内二进制，不要求它与签名前 release binary 的 hash 相等。
- 启动前确认 18012/18014 未占用；若占用，选择空闲端口并在该实例的启动、验证、清理中使用同一值。空白实例覆盖根 compose 的发布镜像与固定容器名；`crewden-data` 没有外部/name 覆盖，由独立 `BLANK_PROJECT` 隔离。先检查展开配置中 image、container_name、卷名及端口，再启动；不可省略 `-p` 或 override。用同一 compose 参数执行 `images`/`ps` 并保存容器 image ID，确认等于本轮 `docker image inspect "$REVIEW_IMAGE"` 的 ID。
- 迁移分支仅解压本轮 Desktop 导出的归档，使用独立 `MIG_DIR`、`MIG_PROJECT` 与受审镜像；证据保存后才按上表相同参数停止并移除本轮卷。所有依赖现场的 reviewer 完成后才删除 `REVIEW_ROOT`；不对默认 compose project 执行清理。

**Review 驱动方式**：

- G1 读 diff，跑 `pnpm --filter @nano/im-server test`、`product-contracts` 测试、迁移副本验证与 D13 交接/隐私矩阵测试。
- G2 用本机 `LLM_PROXY` 跑真实模型披露评测、PA 手册问答与缓存前缀验证。
- G3 严格按载体分工验证并录屏：Web 共享旅程在隔离源码栈由 Playwright 驱动；Desktop 开箱/邀请/切换/导出必须操作真实打包 `Crewden.app` 主窗口；Docker 空白初始化与导出恢复必须以真实容器（本地 Docker 或 `.github/workflows/docker-im.yml` `ubuntu-24.04`）验证；iOS 在真实模拟器操作。

**验收前置**：Node 24+、pnpm、Rust toolchain、Xcode 与 iOS 模拟器、Playwright Chromium + ffmpeg、本机 `LLM_PROXY`（`http://127.0.0.1:4000`）、Docker daemon 或 GitHub Actions `docker-im.yml` 运行权限（缺则显式记为未完成缺口，不降级替代），以及 preview 基线生成的 Solo 库与多用户库副本（由 worker 在 M1 中生成并存入 evidence）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 单层团队模型、基础准入与全端术语收敛 | — | A | `apps/im-server/**`（单层判定、`single-team-v1` 迁移、D13 `conversation_historical_readers` 与交接清理、`pending\|active\|rejected\|suspended` 状态与 `/company/join` 410、全模式邀请直入 `active`、`team_settings`、`/auth/config` 与 `/auth/me` 含 `pending_request_count`、停用全量吊销与受限会话、本机 bootstrap 命名团队、Docker 导出简化与 `.github/workflows/docker-im.yml` 同步、空白初始化团队名）；`packages/product-contracts/**` 与 `apps/desktop/src/generated_*`；`apps/desktop/src/{config,host_server,local_im}.rs`；`apps/node/src/{solo-bridge,local-admin-cli}.ts`；Web 全端术语、团队名、团队切换器、单人精简投影、团队设置、初始化页团队名及过渡态认证/状态页（`/register` 无视模式携带 `?invite=` 直入 `active`、`/membership` 移除申请/个人使用按钮并展示基础等待/停用态、`/settings/company` 保留批准入口）；iOS 成员判定、文案、团队名与基础状态页分流；`dsh-integration`（task-graphs 与 personal-security）、`evals/pa_disclosure_review`、`nanoassistant-docs`；`SPEC.md`、`vision.md`、运维文档、README 与依赖审批流的脚本（**`docs/specs/**` canonical 归并推迟至 M2 完成后统一执行**） | `[reviewer]` 仅验 M1 独立可运行的 Scenario 子集：① `全端以「团队」作为唯一的组织概念`（全 2 个 Scenario）；② `Desktop 首次开箱得到一个只有自己的本机托管团队`（全 2 个 Scenario，**真实 `Crewden.app` 主窗口**）；③ `邀请链接加入即成为成员` 第 1 个 Scenario（`持有效邀请链接注册直接进入团队`）；④ `公开申请在注册入口一步完成` 第 1 个 Scenario（`管理员开启或关闭公开申请` 生效，过渡期可经设置页完成审批）；⑤ `团队内的隐私只由助手可见范围与会话成员决定`（含 PA 两档可见性与 D13 交接历史只读边界）；⑥ `停用即退出团队访问`；⑦ `迁移与跨团队能力沿用团队语义`（全 3 个 Scenario，**真实 `Crewden.app` + 真实 Docker 容器/CI `docker-im.yml`**）。界面不再出现个人空间、公司、申请加入公司；`[worker]` im-server、contracts、Web、Desktop Rust、iOS XCTest、dsh-integration 测试全绿；`single-team-v1` 迁移副本（含双空间同对 `direct_key` 冲突与二次幂等重启）、隐私矩阵及 D13 四类节点交接测试通过；`.github/workflows/docker-im.yml`（或本地 Docker）容器冒烟通过；`rg 'personal:\|personal_space_enabled'` 只在迁移代码中命中；缓存前缀验证、披露审核评测和 PA 手册问答真实模型证据存入 evidence |
| M2 | 加入体验重做（注册即申请、等待、聊天内审批、官网与跨源邀请）与契约归并 | M1 | A | im-server 的 `reject`、`members?status=pending`、`team.join_requests_changed` 事件、`invite-preview`、`redeem-invite`；Web 替换 M1 过渡页为完整 `/register` 四态、`/join`（含官网/跨源邀请链接安全目标确认与失效态）、5 秒轮询等待与拒绝页（拒绝态粘贴邀请恢复）、聊天列表顶部待审批入口与浮层/底部抽屉（单人本机团队开启公开申请或有 pending 时不受精简隐藏）、官网首页下载加「加入团队」；Desktop 失焦每条申请提醒一次、粘贴邀请链接加入；iOS 等待/拒绝/停用状态页（含邮箱/OAuth 按状态分流与轮询）、聊天列表待审批 sheet、粘贴或通用链接加入；**全部 delta-spec 归并入 `docs/specs/**`** | `[reviewer]` 验 M2 Scenario 子集：① `邀请链接加入即成为成员` 第 2、3 个 Scenario（失效邀请页、Desktop/iOS 粘贴邀请链接加入）；② `公开申请在注册入口一步完成，并由管理员就地审批` 第 2~5 个 Scenario（注册即申请、聊天内审批/拒绝、获批自动进入、拒绝明确且可凭邀请恢复，含单人本机团队开启公开申请与关闭后留存 pending 情形）；③ `未开放加入方式时访客得到清晰指引`；④ `官网只负责下载，官方 IM 按团队规则加入`（全 2 个 Scenario，含从官网粘贴自部署团队邀请链接安全前往目标且不带官网凭据）。原型全部 `must-match` 行在 Web 1280/390 兑现且体验独立评价通过；三条关键旅程录屏完成（Desktop 录屏取自真实 `Crewden.app`）；`[worker]` im-server、Web、Desktop、iOS 测试全绿；保存原型对照截图并在 `review.md` 记录证据位置；`python3 scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 通过且 `docs/specs/**` 归并一致 |

### PR 体验修订 · M2

- 预检沿用邀请码校验、来源限流和不计次语义。校验通过后用已有 `created_by` 查显示名，只新增可选 `inviter_display_name`。失效邀请绝不带姓名。Web 与 Desktop 的邀请横幅紧接标题，Desktop 的服务切换和内网提醒保留在表单下方。iOS 沿用原生邀请提示并同步显示邀请人。
- 桌面团队切换器遵循会话列表的布局。团队标记、名称和账号左对齐，当前团队以浅色底与对勾标识，其他团队统一「切换」。更多选项和移除确认分步呈现，取消可返回。保留已确认的保活和移除限制。
- 验收沿用 G3 的真实邀请与两团队桌面现场，检查窄屏、宽屏、返回、移除取消和确认。iOS 为既有提示文案绑定，编译与契约测试。其他页面沿用原型对齐表。
