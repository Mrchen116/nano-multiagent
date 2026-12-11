# feat-934: 一个 IM 服务即一个团队（Crew） — 技术方案

> 对齐: spec.md v1（`12f9b1a52`）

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
- 新增 `team: { name, active_member_count, invite_enabled }`（仅 `active` 时返回）。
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
| `GET /im/v1/auth/invite-preview?code=` | 公开、受限流。返回 `{ valid, team_name }`，不区分失效原因 |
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
  - 数量来源：首屏请求 `GET members?status=pending`，之后由 `team.join_requests_changed` 增量刷新。
  - Desktop 在应用失焦时，对新申请复用现有原生通知通道，最多提醒一次。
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
- `/join` 是“加入团队”的统一落点：
  - 始终提供“粘贴邀请链接”的输入框，解析出同源邀请码后跳到 `/register?invite=`；同时保留登录入口。
  - 公开申请关闭时：标题为“<团队名>仅限邀请加入”（即原型 s3）。
  - 公开申请开启时：标题为“加入 <团队名>”，主按钮为“申请加入”，指向 `/register`；粘贴邀请链接作为次要入口。
  - `?reason=invalid` 时：标题为“邀请链接已失效”，其余同上。
- 官网（`product-header.tsx`、`public-home-page.tsx`、`public-download-section.tsx`）：主行动为下载；原来的“注册”按钮改为“加入团队”，指向 `/join`。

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
- **单人团队判定**：`solo_mode && active_member_count===1 && !invite_enabled`。
  - 新建 Agent 默认私有，延续 feat-921 / 929 的单人体验。
  - 客户端隐藏“同事”分类、成员管理等多人入口。
  - 前端 `useSoloWorkspaceState` 改为基于 `/auth/me.team` 计算，删除本地覆盖 store。
- **公开申请**：本机团队同样可以开启，默认关闭。界面放在“邀请成员”面板的高级区。

**D10. Docker 迁移导出与空白初始化按团队语义简化。**

- **导出**：所有者本来就是 `active` 管理员，导出只设置用户名和密码。团队名、成员、会话随数据库带走；清理 `solo_team_hosting`。compose 中不再写入 `IM_REGISTRATION_MODE`，公开申请开关沿用数据库里的值。
- **初始化页**（`initial-setup-page.tsx`）：新增“团队名称”字段（带默认值）。CLI `init-admin` 新增可选参数 `--team-name`。

**D11. 模型可见文本统一为团队语义，按 Context 变更走审查。**

逐处见下文“模型 Context 影响”一节。PA 披露审核的枚举值从 `eligible_company_members_*` 改名为 `eligible_team_members_*`，im-server、dsh-integration、评测用例和测试同步修改。

**D13. 节点整机交接后，被转移的 Agent 退出原主人的私有会话。**

- 原来交接时把 `personal:*` 改写给接收人，借此切断与旧个人空间的联系。空间合并后，被转移的 Agent 若仍是原主人私有会话（D1 的定义）的参与者，新主人就可能通过该 Agent 的工具或 Work 读到原主人的私聊。
- 新规则：交接事务内，把被转移的 Agent 从“原主人私有会话”的参与者中移除；历史消息仍归原主人可读，新主人和该 Agent 都不能再读取或发送。与其他人共有的会话不受影响，按现有成员与可见范围规则处理。
- 由 G1 审查，并用测试覆盖。

**D12. 拆为两期顺序交付（用户已确认）。**

- M1 把模型收敛为单层团队，同时完成全端术语、团队名、邀请即入队、停用即退出、本机团队与 Docker 的调整，以及模型可见文本。
- M2 重做加入体验：注册即申请、等待页、聊天内审批与拒绝、`/join` 与官网入口、客户端粘贴邀请链接。
- M2 依赖 M1 的数据和契约。M1 交付后，旧的待审批流程仍可经设置页完成审批，产品可独立发布。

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
| 会话与 Agent 可见性 | 沿用会话成员、`collaboration_scope`、群的公开或私密、PA 私有等既有规则；去掉空间分支 |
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
| s1 持邀请：标题“加入 <团队名>”、邀请横幅、无审批说明、不显示邀请码输入框 | must-match | `/register?invite=` | 1280 / 390 | M2 `[reviewer]`；M1 `[reviewer]` 邀请即成员 |
| s1 邀请横幅中“由谁分享” | out-of-scope | — | — | N/A（invite-preview 只返回团队名） |
| s2 等待页：团队状态卡、自动进入说明、无团队内容、无刷新或继续个人使用 | must-match | 待审批账号登录后 | 1280 / 390；pending、批准过渡、拒绝 | M2 `[reviewer]` 公开申请 Scenario 2、4、5 |
| s3 仅限邀请页与失效邀请页：粘贴链接、登录入口、无注册表单 | must-match | `/join`、`/join?reason=invalid` | 1280 / 390 | M2 `[reviewer]` 访客指引、邀请失效 |
| `/join` 在公开申请开启时的形态（“加入 <团队名>”加“申请加入”主按钮，粘贴链接为次要）：原型未画，沿用 s3 版式 | may-adapt | `/join`（公开申请开启） | 1280 / 390 | M2 `[reviewer]` 官网入口、公开申请 Scenario 2 |
| s4 聊天列表待审批入口：位置（搜索下方、列表上方）、数量徽标、普通成员不可见、清空后消失 | must-match | 管理员 `/chat` | 1280 / 390 | M2 `[reviewer]` 公开申请 Scenario 3 |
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
| G1 服务端模型与迁移 | 单层判定是否完整替换两层，有无遗漏的 `personal:` 或 `personal_space_enabled` 分支；迁移是否幂等、不越权、不丢数据，并正确处理 `direct_key` 冲突；准入状态机、停用吊销、契约字段与 D3~D5 是否一致 | `change-code-review`（M1、M2 各一轮） | diff 加 im-server 全量测试；用本机 Solo 库和多用户库的副本跑迁移（包括双空间同一对参与者的单聊）；隐私矩阵测试覆盖私有、项目级、团队公开、私聊、PA 旁观；`rg 'personal:\|personal_space_enabled'` 只允许出现在迁移代码中 |
| G2 模型 Context | 根 prompt、披露审核、手册、`agent_creation` 结果的新说法是否准确、无旧概念残留；缓存前缀是否稳定 | `agent-context-review` + `verify-context-cache-prefix`（M1） | 真实模型：PA 披露审核评测子集，加两轮 PA 手册问答的轨迹；缓存前缀验证 skill 的产出 |
| G3 真实产品旅程与体验 | 用户能否按 spec 场景 1~7 完成任务：本机开箱得到命名团队、邀请同事直入、公开申请、等待、聊天内审批与拒绝、仅限邀请和失效邀请、跨团队切换与导入、停用、官网入口；界面是否已无旧概念；原型 must-match 是否兑现 | `product-journey-review` + `frontend-experience-review`（M1 做术语与团队名部分，M2 做加入体验全量） | 真实产物：打包的 Desktop（隔离根目录），Docker 镜像或非本机 im-server 自部署实例，Web 宽屏与窄屏，iOS 模拟器；录屏见下 |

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

| 风险 | 缓解 |
|---|---|
| 迁移中 `direct_key` 唯一冲突导致启动失败 | 按 D2 第 5 步处理冲突，夹具覆盖；迁移在单一事务内，失败则回滚并保持旧库可用（启动报错，不写坏数据） |
| 合并空间后私有内容被意外暴露 | 不改 `collaboration_scope` 和群可见性；隐私矩阵测试，加 G1 审查 |
| 待审批账号原来靠个人空间持有 WS，现在失去实时通道 | 设计上即如此，等待页改为轮询（D6） |
| 旧 iOS 包遇到新字段或缺失字段 | 保留 `is_company_admin` 等兼容字段；用户确认不考虑存量，可接受 |
| 官方实例中 `none` 用户大量转为 `pending`，淹没待审批列表 | 存量很少；管理员可以逐个拒绝。另提供只读的计数观察 |
| 回退 | 版本回退前先备份数据库（迁移不可逆）。M1 和 M2 分别是可发布的状态，M2 出问题时可只回退 M2 的客户端改动，M1 的数据模型保留 |

## 一次性部署迁移

无单独的部署提示词。数据收敛由产品启动迁移 `single-team-v1` 完成（D2），因为本机 Desktop 实例分散在用户机器上，必须由产品自身迁移。官方实例在升级部署时同样经启动迁移完成；按现有部署 runbook 先备份数据库即可。迁移的功能、幂等和失败回滚在 M1 中用库副本隔离验证。

## Runbook for Reviewer

| 服务 / 门禁 | 停止 / 清理命令 | 启动 / 验证命令 | 健康与成功判据 |
|---|---|---|---|
| 隔离自部署 IM + Web（非本机） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS $IM_URL/health` 返回 200；`/im/v1/auth/config` 带 `team_name` |
| 空白自部署实例（初始化、公开申请） | `kill "$BLANK_IM_PID"; rm -rf "$BLANK_DIR"` | `IM_DB_PATH="$BLANK_DIR/im.sqlite3" IM_UPLOAD_DIR="$BLANK_DIR/uploads" IM_PUBLIC_URL=http://127.0.0.1:18041 node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18041` | `/auth/config` 中 `setup_required: true`；初始化后返回团队名 |
| 隔离 Desktop 宿主（内置本机 IM 与 Node） | `apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --stop` | `python3 scripts/build-desktop-archives.py --platform darwin-arm64 --output-dir "$SEED_DIR" && CREWDEN_SUPPRESS_OS_OPEN=1 apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --seed-archives-dir "$SEED_DIR" --headless-host` | `/desktop/internal/status` 返回 `ready: true`；`GET /desktop/v1/workspaces` 中的条目带 `team_name` |
| 迁移副本验证 | `rm -rf "$MIG_COPY"` | 把 feat-930 时代的 Solo 库和多用户库复制到 `$MIG_COPY`，用非本机方式启动 im-server 指向该副本 | 启动成功；不再存在 `personal:` 行；`direct_key` 唯一；原私有内容只对原参与者可读 |
| iOS 模拟器 | 关闭模拟器 | `xcodebuild -scheme NanoIM -destination 'platform=iOS Simulator,name=iPhone 16'` 后安装运行，连接隔离 IM | 能完成邀请加入与审批旅程 |

**Review 驱动方式**：

- G1 读 diff，跑 `pnpm --filter @nano/im-server test`、product-contracts 测试和迁移副本验证。
- G2 用本机 `LLM_PROXY` 跑真实模型评测和 PA 问答。
- G3 在上表的隔离现场，用 Playwright 驱动 Web 和 Desktop 主窗口，在 iOS 模拟器上手动操作，按 spec 场景逐条判定并录屏。

**验收前置**：Node 24+、pnpm、Rust toolchain、Xcode 与 iOS 模拟器、Playwright Chromium + ffmpeg、本机 `LLM_PROXY`（`http://127.0.0.1:4000`），以及 feat-930 时代的 Solo 库与多用户库副本（无现成副本时由 worker 在 M1 中用 preview 基线版本生成并存入 evidence）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 单层团队模型与全端术语收敛 | — | A | `apps/im-server/**`（判定、迁移、准入、停用、团队设置、本机 bootstrap 与团队托管、Docker 导出）；`packages/product-contracts/**` 与 `apps/desktop/src/generated_*`；`apps/desktop/src/{config,host_server,local_im}.rs`；`apps/node/src/{solo-bridge,local-admin-cli}.ts`；Web 中除 M2 页面外的全部文案与准入判定（user-menu、account、me、people、chat 首用、router、solo-mode、remote-access、invites card、bridge dialog、docker 导出、切换器、团队设置与初始化页团队名）；iOS 的成员判定、文案、团队名；`dsh-integration` 的 task-graphs 与 personal-security、`evals/pa_disclosure_review`、`nanoassistant-docs`；`docs/specs` 归并、`SPEC.md`、`vision.md`、运维与 README；依赖审批流的脚本 | `[reviewer]` spec 中“全端以团队为唯一组织概念”、“首次开箱得到本机托管团队”、“邀请链接加入即成员”（含持邀请时无需审批）、“团队内隐私”、“停用即退出”、“迁移与跨团队能力”各 Scenario 在 Web、Desktop、iOS 真实入口通过，界面不再出现个人空间、公司、申请加入公司；`[worker]` im-server、contracts、Web、Desktop Rust、iOS XCTest、dsh-integration 测试全绿；迁移副本验证和隐私矩阵测试通过；`rg 'personal:\|personal_space_enabled'` 只在迁移代码中命中；缓存前缀验证、披露审核评测和 PA 手册问答证据存入 evidence |
| M2 | 加入体验：注册即申请、等待、聊天内审批与官网入口 | M1 | A | im-server 的 reject、`members?status=pending`、`join_requests_changed` 事件、invite-preview、redeem-invite；Web 的 register 四态、`/join`、等待与拒绝页、聊天列表待审批入口与弹层或抽屉、公开申请开关、官网入口；Desktop 失焦申请通知、粘贴邀请链接加入；iOS 的等待与拒绝页、聊天列表待审批 sheet、粘贴或通用链接加入 | `[reviewer]` spec 中“公开申请在注册入口一步完成并由管理员就地审批”（全部 5 个 Scenario）、“未开放加入方式时访客得到清晰指引”、“邀请链接无效时给出可行动说明”、“客户端粘贴邀请链接加入团队”、“官网只负责下载”两个 Scenario 在真实产品通过；原型 must-match 行在 Web 宽屏与窄屏兑现，体验独立评价通过；三条关键旅程录屏完成；`[worker]` im-server、Web、Desktop、iOS 测试全绿；保存原型对照截图并在 review.md 记录证据位置 |
