# feat-1027: 微信/飞书式动态未命名群聊名称 — 技术方案

> 对齐: spec.md v1

## Changelog

- 2026-12-20 (M1): 成员名称投影改为 `COALESCE(NULLIF(u.display_name, ''), ap.display_name, u.display_name)`，保持 `users.display_name` 主权威（与 `syncMirroredIdentityAndTitleProjectionsInTx` 及既有 `conversation-query-hot-path` / `conversation-search` 回归测试一致），仅在 `users.display_name` 为空时兜底回退 `agent_profiles.display_name`。

## 现状分析

### 涉及范围

- **共享契约与跨端向量 (`packages/product-contracts/src/`、`src/IM/shared/`、`scripts/generate-client-contracts.ts`、`tests/contract/test_client_contract_parity.py`)**：
  - `packages/product-contracts/src/im-chat-http.ts`：`chatHttp.createConversation` 请求体当前强制要求 `title: string`，无法表达“建群留空未命名”。
  - `packages/product-contracts/src/client-parity.ts`（浏览器安全导出子路径 `@nano/product-contracts/client-parity`，并经 `index.ts` 重导出）：已承载跨端确定性视图归约纯函数（未读角标、时间分隔等），尚无未命名群默认标题格式化纯函数。
  - `src/IM/shared/` 与 `src/IM/ios/Tests/`：尚无供后端、Web 与 iOS 共同校验未命名群命名规则的测试向量文件（`src/IM/shared/group-title-vectors.json` 及其在 `src/IM/ios/Tests/group-title-vectors.json` 的 tracked symlink，并需登记到 `tests/contract/test_client_contract_parity.py`）。
  - `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：由 `scripts/generate-client-contracts.ts` 生成，校验 iOS 发出请求是否符合共享 HTTP 契约。
- **IM 服务端 (`apps/im-server/src/`)**：
  - `schema.sql`：`conversations` 表已有 `title TEXT NOT NULL`、`title_is_custom INTEGER NOT NULL DEFAULT 0`、`creator_id TEXT NOT NULL DEFAULT ''`、`external_source TEXT`、`config_agent_id TEXT`；既有存量群（无论建群时手填还是旧前端自动拼接）与大量测试夹具均写入了非空 `title` 且 `title_is_custom = 0`。
  - `conversation-name.ts`：`conversationName(conversation, members, readerId)` 当前仅对 `type === 'direct'` 与 `external_source` 做投影，所有 `type === 'group'` 一律原样返回落库 `conversation.title`。
  - `messaging.ts`：
    - `createConversation` 强制要求非空 `b.title.trim()`，落库时未写 `title_is_custom`（默认 `0`）；且 `if (!ids.includes(p.id)) ids.unshift(p.id)` 在调用方把创建者放在非首位时不会将其挪至首位。
    - `conversation()` 与 `searchMessages()` 已走 `conversationName(c, members, readerId)`；`addParticipants`、`joinConversation`、`removeParticipant` 当前仅发 `conversation.membership_changed`，不向群内在线成员发送轻量的 `conversation.updated` 标题更新事件（注：`conversation-access.ts` 的 `conversationReaderIds` 仅覆盖在线成员与直聊观察者，非成员公开群访客按既有设计保持 HTTP 读取/轮询）。
    - `updateConversation` 保持 `PATCH` 拒空并写 `title_is_custom = 1` 与广播 `conversation.updated`。
  - **既有直读 `conversations.title` 的旁路**：
    - `personal-actions.ts`（`prepare` 构造审查证据 `recipient.name`）：当前直接 `SELECT id,title,type,... FROM conversations` 读取 `chat.title`，未经过 `conversationName(...)`。
    - `task-graphs.ts`（两处直读旁路）：① `projection()`（L657）直接返回 `conversationAccess(...)` 中的原始 `c.title`；② `get()`（L2042）通过 `this.chat(n.last_chat_id, user)` 直接返回 `last_chat_title: chat?.title ?? null`（公开契约 `im-task-http.ts` 与 iOS `TaskModels.swift` 消费该字段），两处均未经过 `conversationName(...)`。
    - `personal-agent.ts`（`authorization` 与 `incidentEvent`）：已调用 `conversationName(...)`，但 SQL 未查 `creator_id`，需补齐 `creator_id` 以保证未命名群的建群人首位排序。
  - **成员改显示名 / 协作范围自动移群路径**：
    - `identity-routes.ts`（`PATCH /im/v1/account` 更新真人 `display_name`）仅调用 `broadcastUserProfileUpdated`（发 `user.profile_updated`），不刷新未命名群标题；
    - `control.ts`（`ConfigOperations.commit` 与 `convergeAgentProfileFromNode` 更新 Agent `display_name`）、`control-routes.ts`、`gateway.ts` 及 `configuration-assembly.ts` 目前同步刷新了 PA 单聊和外部镜像群前缀，但未在事务前捕获受影响动态群旧标题并在提交后差量广播 `conversation.updated`；
    - `collaboration.ts`（`applyCollaborationScopeTransitionInTx` / `publishCollaborationScopeTransitionEffects` 协作范围收紧自动退群）在事务内直接删除成员、提交后才发布副作用，需纳入统一的“事务前捕获 + 提交后差量广播”机制。
- **Web 前端（含共享前端的 Desktop）(`src/IM/frontend/src/`)**：
  - `features/chat/components/new-group-modal.tsx`：候选列表排除当前用户本人，留空时将 `selectedNames`（仅勾选成员，用 `", "` 拼接）直接作为 `name` 提交，且 placeholder 未包含建群人、未截断。
  - `features/chat/chat-workspace-page.tsx`：`createGroupMutation` 构造 `participants` 时将 `agentIds` 放在 `userIds` 之前，与 `NewGroupModal` 中“真人优先再助手”的 `orderedAgents` 顺序相反，导致预览顺序与服务端实际落库顺序不一致。
  - `features/chat/chat-api.ts`：`createConversation` 总是序列化 `title: req.title`，需支持群聊省略 `title`。
  - `features/chat/hooks/use-global-message-toast.ts`：已监听 `conversation.updated` 并就地更新 `["chat", "conversations"]`、详情缓存与 `["work-conversation-names"]`，尚未失效任务查询键（`["task-graphs"]`、`["task-write-conversations"]`、`["task-conversation", cid]`）与消息引用预览缓存（`invalidateMessagePreviews`）。
- **iOS 原生客户端 (`src/IM/ios/NanoIM/`)**：
  - `Features/Chat/NewChatView.swift`：候选列表排除本人，留空时将 `selected.map(\.display_name).joined(separator: L("、", ", "))` 作为静态 `title` 提交，输入框占位未预览含建群人的动态群名。
  - `Features/Chat/ChatAPI.swift`：`createConversation` 当前 `title: String` 非可选，需改为 `title: String?`（`nil` 时省略）。
  - `Features/Chat/ChatStore.swift`：已处理 `conversation.updated`（就地更新列表、本地 SQLite 与 `inspectedConversation`），尚未调用 `invalidateMessagePreviews(conversationID: chat)` 清除 60s TTL 内的旧引用卡片群名缓存。
  - `Features/Chat/ChatInfoView.swift`：打开详情页期间（或取消编辑改名弹窗后）若远端收到 `conversation.updated`，尚未同步刷新本地 `@State private var chat?.title`（需同时观察 `store.conversations` 与 `store.inspectedConversation`）。

### 既有约束

- 遵循 [AGENTS.md](../../../AGENTS.md) 与 [SPEC.md](../../../SPEC.md) 依赖边界：IM/前端/iOS 仅依赖 `@nano/product-contracts` 公开契约，不引入跨包相对路径绕过边界；不恢复任何旧 Python 内核。
- 遵循 `tests/contract/test_client_contract_parity.py` 浏览器安全导入合约与共享向量符号链接合约：Web 前端禁止从 `@nano/product-contracts` 根桶进行运行时值导入（必须从 `@nano/product-contracts/client-parity` 等浏览器安全子路径导入）；新增共享测试向量须同步建立 `src/IM/ios/Tests/<name>.json` tracked symlink 并登记到合约测试。
- 遵循 [Nano 开发流程](../../development/change-workflow.md) 五端对齐矩阵、关键场景复核与契约生成约束：修改 `packages/product-contracts/src/im-chat-http.ts` 后须同步运行 `scripts/generate-client-contracts.ts` 更新 iOS 合约产物，Web 与 iOS 须在原生源码层同步适配；触及共享路由/身份/控制路径命中的既有关键旅程若无需修改该端，须在 Gate 4 `review.md` 补齐 `retained` 核验表后整单通过 `check_platform_parity.py`。
- 遵循 [docs/specs/im/conversations-messages.md](../../specs/im/conversations-messages.md) 既有承诺：
  - 1:1 站内私聊名称投影（参与者看对方、观察者看 `A ↔ B`）与外部渠道影子群命名不变；
  - `PATCH /im/v1/conversations/{id}` 改名仍拒绝空白 `title`；
  - 升级前已存在的历史群聊保持原名不变，不得通过历史回填误覆盖历史上建群手填的群名；
  - 不改动模型工具定义、Prompt 规则或随包内置 Skills（`packages/personal-assistant/assets/skills/` 无变更）。

### 可复用能力

- **`packages/product-contracts/src/client-parity.ts`（改）**：复用既有浏览器安全子路径（`@nano/product-contracts/client-parity`，且 `index.ts` 已重导出），与未读角标/时间分隔等跨端纯函数并列存放 `formatUnnamedGroupTitle`。
- **`apps/im-server/src/conversation-name.ts`（改）**：复用现有统一名称投影入口 `conversationName(conversation, members, readerId)`，在其内部扩展站内未命名群分支，并在同一模块提供动态群名成员查询与“事务前捕获 + 提交后差量广播”辅助函数（参照 `apps/im-server/src/contact-changes.ts:captureContactChanges` 范式）。
- **`conversation.updated` 实时广播通路（用）**：服务端已有 `ctx.gateway.broadcast('conversation-readers', { op: 'event', event_type: 'conversation.updated', conversation_id, data: { conversation_id, title } })`，Web（`use-global-message-toast.ts`）与 iOS（`ChatStore.swift`）均已实现零打断就地更新与本地持久化；本变更直接复用该事件，不引入新事件类型。
- **`src/IM/shared/*-vectors.json` + `src/IM/ios/Tests/*.json` symlink 模式（用）**：新增 `src/IM/shared/group-title-vectors.json` 与 `src/IM/ios/Tests/group-title-vectors.json` symlink，确保服务端、Web 与 iOS 格式化算法零漂移。
- **`scripts/generate-client-contracts.ts`（用）**：直接重新生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`。

### 相关历史

- `feat-773-crewden-first-use` 引入了 `conversation-name.ts` 与 `title_is_custom` 字段，确立了站内私聊按查看者投影、外部影子会话保留原名、手动改名锁定的基础框架。
- `feat-913-ai-collab-pair-avatar` 与 `bugfix-960`（`conversation.updated` 就地刷新）完善了 Web 与 iOS 收到 `conversation.updated` 时不打断阅读的就地标题更新机制，本变更直接站在该通路之上。

## 架构总览

改动沿“单一浏览器安全格式化规则 → 服务端权威持久化与全读路径投影 → 事务前捕获/提交后差量广播 → 客户端留空提交与同源预览”一条主链路展开，零数据库 schema 迁移：

```mermaid
flowchart TB
  Shared["@nano/product-contracts/client-parity\nformatUnnamedGroupTitle()\n+ src/IM/shared/group-title-vectors.json\n(+ iOS Tests symlink)"]

  Web["Web / Desktop\nNewGroupModal + chat-workspace-page + chat-api\n+ use-global-message-toast\n(留空省略 title / 预览含本人 / 人优先序 / 缓存失效)"]
  IOS["iOS Native\nNewChatView + ChatAPI + ChatStore + ChatInfoView\n(留空 nil title / 预览含本人 / 双源详情同步)"]

  Shared --> Web
  Shared --> IM
  Shared -. "JSON 向量 symlink 校验" .-> IOS

  Web -->|"POST /im/v1/conversations\n(title 可选)"| IM
  IOS -->|"POST /im/v1/conversations\n(title 可选)"| IM

  subgraph IM["apps/im-server"]
    Create["messaging.createConversation\n未命名群: title='', title_is_custom=0\n显式命名群: title=trimmed, title_is_custom=1\n私聊保持 title_is_custom=0\n创建者固定排 cp.rowid 首位"]
    Proj["conversationName(c, members, readerId)\n全读路径统一收口: list/detail/sync/search/notifications/\ntask-graphs(projection + last_chat_title)/personal-agent/personal-actions/work"]
    Events["captureDynamicGroupTitles (事务前捕获 → 提交后差量广播)\n成员增删 / 公开加入 / 协作范围退群 / 真人改名 / Agent 改名\n→ broadcast('conversation-readers', conversation.updated)"]
  end

  Create --> Proj
  Events -->|"conversation.updated"| Web
  Events -->|"conversation.updated"| IOS
```

- **Before**：客户端在建群弹窗里把“不含建群人的勾选列表”静态拼成 `title` 提交，服务端将其与手填群名混为一谈原样落库且永不随成员或改名更新；Web（`, `）与 iOS（`、`）格式不一，且 Web 预览顺序与实际传参顺序相反。
- **After**：群聊创建在契约上明确区分“省略/空白（动态未命名群）”与“显式非空（自定义锁定群）”；服务端为动态未命名群存 `title = ''` + `title_is_custom = 0`（私聊继续保持 `title_is_custom = 0`），并在全读路径（含任务图 `conversation.title` 与 `nodes[].last_chat_title`）通过 `conversationName(...)` 按当前成员动态投影为 `A、B、C` / `A、B、C等`；任何成员增删或成员改显示名导致未解散动态群投影名变化时，服务端通过事务前捕获的差量机制经既有 `conversation.updated` 广播刷新在线成员；历史存量群因落库 `title` 非空天然保持静态原名不动。

## 关键决策

### 1. 用 `title === '' && title_is_custom === 0` 标识新建动态未命名群，实现零迁移与历史零误伤

**结论**：站内群聊（`type === 'group' && !external_source`）采用如下三态持久化语义，不新增数据库列、不跑历史数据回填：
- **新建未命名群**（`type === 'group'` 且创建请求省略 `title` 或 `title.trim() === ''`）：落库 `title = ''`、`title_is_custom = 0`；
- **新建显式命名群**（`type === 'group'` 且创建请求传入非空 `title.trim()`，含用户在 UI 手填及 Agent 调工具传名建群）：落库 `title = title.trim()`、`title_is_custom = 1`；
- **新建站内私聊**（`type === 'direct'`）：必须继续保持 `title_is_custom = 0`（仅在 `type === 'group'` 且 `title.trim()` 非空时写入 `title_is_custom = 1`），确保私聊查看者视角动态投影不被破坏；
- **升级前历史已有群与既有原始 SQL 测试夹具**（落库 `title` 非空、`title_is_custom` 为 `0` 或 `1`）：因 `title.trim().length > 0`，`conversationName()` 识别为静态标题并原样返回，永不覆写；
- **事后手动改名**（`PATCH /im/v1/conversations/:id`）：继续校验 `title.trim()` 非空并执行 `UPDATE conversations SET title=?, title_is_custom=1`，永久锁定。

- **理由**：彻底规避“历史上建群手填群名在旧库里 `title_is_custom` 同样为 `0`”的误覆盖风险，同时兼容仓库内 30+ 直接 `INSERT INTO conversations` 的存量测试与评测夹具；无 `ALTER TABLE` 或一次性部署迁移成本，回滚也无 schema 粘性。
- **拒绝备选**：
  - *备选 A：复用 `title_is_custom = 0` 直接代表动态群，并在启动迁移里把所有旧群批量 `UPDATE title_is_custom = 1`*。拒绝原因：启动后再执行原始 SQL 插入具名群的测试与评测夹具会全部漂移为动态群，且依赖一次性启动迁移时序，风险高于零迁移方案。
  - *备选 B：新增 `title_is_auto` 列*。拒绝原因：相比 `title === ''` 没有任何额外表达力（未命名群本身无自定义文本），反而增加 schema 迁移与所有手写 `SELECT` 列清单遗漏的风险。
- **风险与约束**：任何服务端读路径若绕过 `conversationName(...)` 直接读取原始 `conversations.title`，对未命名群将得到 `""`。因此本次必须收口 `apps/im-server/src/` 中全部会话标题读取点（含 `task-graphs.ts` 的 `projection()` 与 `get().nodes[].last_chat_title`，见决策 4），并用回归测试锁死每个读取面。

### 2. 统一动态群名算法落入浏览器安全子路径 `client-parity.ts` + 跨端 JSON 向量，并修正 Web 建群成员顺序

**结论**：在 `packages/product-contracts/src/client-parity.ts`（`@nano/product-contracts/client-parity`，同时由 `index.ts` 重导出供服务端/契约测试复用）导出 `formatUnnamedGroupTitle(members, options?)`，并在 `src/IM/shared/group-title-vectors.json` 及 `src/IM/ios/Tests/group-title-vectors.json`（tracked symlink，登记到 `tests/contract/test_client_contract_parity.py`）固化测试向量：
1. Web 前端严格从浏览器安全子路径 `@nano/product-contracts/client-parity` 导入 `formatUnnamedGroupTitle`（绝不从 `@nano/product-contracts` 根桶做运行时值导入，满足 `test_web_frontend_avoids_node_bound_product_contracts_root_barrel`）；
2. 若提供了 `creatorId` 且能在 `members` 中命中（匹配 `user_id` 或 `id`），将该建群人排在首位，其余成员保持原有顺序（服务端为 `conversation_participants.rowid` 升序；同时 `createConversation` 落库前规范化 `ids`，始终将 `creator_id` 置于首位写入 `conversation_participants`）；
3. 每位成员取 `display_name?.trim() || username?.trim() || id`，过滤空串；
4. 0 个有效名称（仅极端防御路径）回退 `fallback ?? '群聊'`；1～3 个用顿号 `、` 连接（`A` / `A、B` / `A、B、C`）；≥ 4 个取前 3 个用 `、` 连接并拼接 `等`（`A、B、C等`）；
5. 客户端建群预览严格使用同一算法与同一提交顺序：
   - Web `NewGroupModal` 预览输入为 `[selfDisplayName, ...orderedSelectedNames]`（真人优先再助手，与候选分组一致；若未登录测试态缺 `selfDisplayName` 则安全回退仅拼 `orderedSelectedNames`），并同步修正 `chat-workspace-page.tsx` 的 `createGroupMutation` 将 `userIds` 排在 `agentIds` 之前提交，消除预览顺序与落库顺序相反的既有错位；
   - iOS `NewChatView` 预览输入为 `[user.display_name] + selectedContacts.map(\.display_name)`，与 `selected.map(\.actor)` 的点选提交顺序一致。

- **理由**：所有成员、搜索、通知、任务和助手看到的未命名群名严格一致，建群前所见即建群后所得；落入既有 `client-parity.ts` 既遵守浏览器安全子路径合约，又与未读角标、时间分隔等跨端纯归约函数保持同一架构分层。
- **拒绝备选**：
  - *备选 A：放入 `packages/product-contracts/src/chat.ts`*。拒绝原因：`package.json` 未暴露 `./chat` 子路径，且根桶包含 `node:crypto` 被合约测试禁止在 Web 值导入。
  - *备选 B：在 Web 与 iOS 各自手写拼接逻辑而不共享向量*。拒绝原因：本次缺陷本身就是 Web（`, `）与 iOS（`、`）各自演进漂移的直接产物。

### 3. `POST /im/v1/conversations` 的 `title` 改为可选，仅对群聊允许省略或纯空白

**结论**：
- `packages/product-contracts/src/im-chat-http.ts` 将 `createConversation` 请求体的 `title` 从 `string` 改为 `string.optional()`，并运行 `scripts/generate-client-contracts.ts` 同步更新 iOS `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；
- 服务端 `messaging.ts:createConversation` 按会话类型分别校验：
  - `type === 'direct'`：继续要求 `typeof b.title === 'string' && b.title.trim().length > 0`（否则 422），且保持 `title_is_custom = 0`；
  - `type === 'group'`：`title` 缺失或 `title.trim() === ''` 创建动态未命名群（`title = ''`, `title_is_custom = 0`）；非空 `title.trim()` 创建自定义锁定群（`title = b.title.trim()`, `title_is_custom = 1`）。
- Web `NewGroupModal` / `chat-api.ts` 与 iOS `NewChatView` / `ChatAPI.swift` 在用户留空或仅填空白时不再拼接假群名，而是省略 `title` 字段提交。

- **理由**：契约显式表达“未命名”意图，避免服务端靠猜测客户端字符串判断是否为自动命名，同时平滑兼容未升级的旧客户端（旧客户端仍传非空字符串，服务端按显式命名接受，不会 422 报错）。
- **拒绝备选**：客户端继续传空字符串 `""` 或特殊哨兵标记（如 `"__auto__"`）。拒绝原因：可选字段比哨兵干净且向后兼容旧客户端。

### 4. 收口全服务端读路径并通过「事务前捕获 + 提交后差量广播」复用 `conversation.updated`

**结论**：
- **全读路径收口**（动态群成员名查询统一使用 `COALESCE(ap.display_name, u.display_name) AS display_name` 与 `ORDER BY cp.rowid`）：补齐以下四处遗漏后，服务端所有面向用户/助手/任务/通知的标题输出全部经过 `conversationName(c, members, readerId)`：
  1. `personal-actions.ts`（`prepare` 构造 `recipient.name`）改用 `conversationName` 并补查 `title_is_custom, config_agent_id, creator_id`；
  2. `task-graphs.ts`（两处）：① `projection()`（L657）构造任务归属 `conversation.title`；② `get()`（L2042）构造每个节点 `last_chat_title`，两处统一调用同一内部投影 helper（`this.personalRead` 场景传入 `this.personalRead.agentUserId` 作为 `readerId`，并用单次查询缓存避免 N+1）；
  3. `personal-agent.ts`（`authorization`、`incidentEvent`）SQL 补选 `creator_id` 并传入 `conversationName`；
  4. `messaging.ts` 的 `members()` 与 `listMembers()` 统一对 Agent 成员使用 `COALESCE(ap.display_name, u.display_name) AS display_name`，避免异常恢复场景下 `users` 与 `agent_profiles` 短暂漂移。
- **事务前捕获 + 提交后差量广播（`captureDynamicGroupTitles(ctx, scope)`）**：参照 `apps/im-server/src/contact-changes.ts:captureContactChanges` 模式，在 `apps/im-server/src/conversation-name.ts` 实现统一的快照差量广播器：
  - **捕获阶段（写事务前调用）**：按 `scope`（`{ conversationIds: string[] }`、`{ userId: string }` 或 `{ agentIds: string[] }`）查询当前未解散且符合动态未命名条件的群（`type='group' AND external_source IS NULL AND title_is_custom=0 AND title='' AND dissolved_at IS NULL`），计算并记录每个群的 `beforeTitle`；
  - **发布阶段（写事务提交后调用返回的 `publish()` 闭包）**：逐群重读当前状态与成员列表，若该群仍未解散且仍为动态未命名群、且 `afterTitle !== beforeTitle`，向 `'conversation-readers'`（即该群在线成员，与 `conversation-access.ts` 既有语义一致；非成员公开群访客沿用既有 HTTP 读取/轮询）广播一次 `conversation.updated`（`{ conversation_id, title: afterTitle }`）；
  - **挂载点全覆盖**：
    1. `messaging.ts`：`addParticipants`、`joinConversation`、`removeParticipant`（用 `{ conversationIds: [id] }`）；
    2. `identity-routes.ts`：`PATCH /im/v1/account` 真人改 `display_name` 前捕获 `{ userId: user.id }`，提交后发布；
    3. `configuration-assembly.ts` + `control.ts`：`ConfigurationDependencies` 新增与 `captureContacts` 对称的 `captureDynamicGroupTitles?: (agentIds: string[]) => () => void`，在 `ConfigOperations.commit` 事务前捕获（自然同时覆盖“Agent 改名”与“协作范围收紧自动移群”及其叠加变更并自动按群去重），提交后发布；
    4. `control-routes.ts`（L467）与 `gateway.ts`（L699，可按本批次 `agentIds` 事务前统一捕获一次）：调用 `convergeAgentProfileFromNode` 前捕获，提交后发布。
- **客户端就地同步与缓存失效补口**：
  - Web `use-global-message-toast.ts` 收到 `conversation.updated` 时，除既有更新 `["chat", "conversations"]`、`["chat", "conversation-detail", cid]` 与 `["work-conversation-names"]` 外，同步失效精确任务查询键 `["task-graphs"]`、`["task-write-conversations"]`、`["task-conversation", cid]` 以及消息引用预览缓存 `invalidateMessagePreviews(queryClient, { conversationId: cid })`；
  - iOS `ChatStore.swift` 收到 `conversation.updated` 时同步调用 `invalidateMessagePreviews(conversationID: chat)`；
  - iOS `ChatInfoView.swift` 通过同时监听 `store.conversations.first(where: { $0.id == conversationID })?.title` 与 `store.inspectedConversation?.id == conversationID ? store.inspectedConversation?.title : nil`（并在编辑弹窗取消关闭后同步最新值），在非编辑态下即时更新 `chat?.title` 与 `title`。

- **理由**：事务前捕获彻底解决“提交后钩子丢失改前标题”和“改名 + 自动退群叠加重复广播”的时序缺口，精准跳过第 4 位及以后成员改名与已解散群；客户端沿用 `conversation.updated` 零新事件类型。
- **拒绝备选**：
  - *备选 A：在 `observeCommitted` / `publishCollaborationScopeTransitionEffects` 等提交后钩子里计算广播*。拒绝原因：事务已提交、旧名与旧成员集已丢失，无法对比变化，要么漏广播要么向无关群误扇出。
  - *备选 B：由 Web/iOS 客户端在收到 `user.profile_updated` 或 `contacts.changed` 时本地重算群名*。拒绝原因：客户端不知道一个群是否曾被自定义命名，且极易与历史静默群冲突。

## 接口与数据流

### 共享契约与工具接口

1. **`packages/product-contracts/src/client-parity.ts`**（通过 `@nano/product-contracts/client-parity` 浏览器安全子路径导出，并由 `packages/product-contracts/src/index.ts` 重导出）：
   ```ts
   export interface UnnamedGroupMemberName {
     id?: string | null;
     user_id?: string | null;
     display_name?: string | null;
     username?: string | null;
   }

   export const UNNAMED_GROUP_TITLE_MAX_MEMBERS = 3;

   /** Format the canonical dynamic title for an unnamed internal group. */
   export function formatUnnamedGroupTitle(
     members: readonly (string | UnnamedGroupMemberName)[],
     options?: { creatorId?: string | null; fallback?: string },
   ): string;
   ```
2. **`packages/product-contracts/src/im-chat-http.ts`**：
   - `chatHttp.createConversation` 请求体：`title: string.optional()`（其余字段 `type`, `participants`, `visibility`, `confirm_project_context_share` 不变）。
   - 运行 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
3. **`src/IM/shared/group-title-vectors.json`** + **`src/IM/ios/Tests/group-title-vectors.json`**（tracked symlink，登记到 `tests/contract/test_client_contract_parity.py`）：
   - 跨端测试向量表，覆盖：空列表回退、1 人、2 人、3 人、4 人（截断加 `等`）、5 人、creator 在非首位被置顶、空白 `display_name` 降级 `username`/`id`、中英文与 emoji 混排。
4. **`apps/im-server/src/conversation-name.ts`**：
   - `isDynamicUnnamedGroup(conversation: Row): boolean`：判定 `conversation.type === 'group' && !conversation.external_source && !conversation.title_is_custom && typeof conversation.title === 'string' && conversation.title.trim() === ''`。
   - `conversationName(conversation, members, readerId)`：对 `isDynamicUnnamedGroup(conversation)` 返回 `formatUnnamedGroupTitle(members, { creatorId: conversation.creator_id, fallback: '群聊' })`；其余路径（自定义群、历史非空群、外部镜像群、站内私聊）完全保持既有行为。
   - `listConversationTitleMembers(db, conversationId)` 与 `captureDynamicGroupTitles(ctx, scope)`：统一成员名称读取（`COALESCE(ap.display_name, u.display_name) AS display_name`，`ORDER BY cp.rowid`）与事务前捕获 / 提交后差量广播。

### 核心主流程时序

```mermaid
sequenceDiagram
  actor Creator as 建群人(张三)
  participant Client as Web / iOS 客户端
  participant IM as IM Server
  actor Member as 其他在线成员(李四/王五)

  Note over Creator,Client: 1. 留空建群（3 人群：张三 + 李四 + 王五）
  Creator->>Client: 勾选李四、王五，群名留空（输入框预览：张三、李四、王五）
  Client->>IM: POST /im/v1/conversations { type: "group", participants: [张三, 李四, 王五] } (省略 title)
  IM->>IM: 规范化 creator 首位写入 participants；落库 title="", title_is_custom=0
  IM-->>Client: 201 Conversation { title: "张三、李四、王五" }
  IM-->>Member: WS conversation.membership_changed → 列表拉取 title="张三、李四、王五"

  Note over Creator,Member: 2. 成员增删或成员改名（事务前捕获 → 提交后差量广播）
  Member->>IM: PATCH /im/v1/account { display_name: "李小明" } (或增删成员/改 Agent 名)
  IM->>IM: 事务前捕获未解散动态群旧标题 → 提交变更 → 仅对投影名变化的群广播
  IM-->>Client: WS conversation.updated { conversation_id, title: "张三、李小明、王五" }
  IM-->>Member: WS conversation.updated { conversation_id, title: "张三、李小明、王五" }

  Note over Creator,Member: 3. 事后手动改名锁定
  Creator->>IM: PATCH /im/v1/conversations/:id { title: "周五团建" }
  IM->>IM: UPDATE conversations SET title="周五团建", title_is_custom=1
  IM-->>Client: WS conversation.updated { conversation_id, title: "周五团建" }
  IM-->>Member: WS conversation.updated { conversation_id, title: "周五团建" }
```

### Agent Context 影响判断

按 [Nano Agent Context Engineering](../../development/agent-context-engineering.md) 评估：
- 本变更**不新增、重命名或修改任何 Agent 工具定义、参数描述、Prompt 指令或随包内置 Skill**（`packages/personal-assistant/assets/skills/` 与 `packages/dsh-integration/` 无工具契约变化）；
- Agent 与 PA 仅通过既有的 `conversations(action="list"|"info"|"read"|"search")`、PA `authorization` / `incidentEvent` / `personal-actions` 证据与 `task-graphs` 投影读取 `conversationName(...)` 输出的群名字符串（从此前缺建群人的静态字符串升级为准确的动态群名），Inbox 来源名按既有规范在下一次查询/读取时自然刷新。无需触发独立的 `agent-context-review`，相关回归纳入后端测试与代码审查覆盖。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 更新 `src/IM/frontend/src/features/chat/components/new-group-modal.tsx`、`chat-workspace-page.tsx`、`chat-api.ts`、`hooks/use-global-message-toast.ts` 及 i18n 文案：从 `@nano/product-contracts/client-parity` 导入 `formatUnnamedGroupTitle`，留空省略 `title`、占位预览含建群人且与传参顺序（真人优先再助手）一致、收到 `conversation.updated` 实时刷新列表/详情/任务查询与引用预览缓存；由 Vitest 单测 + 前端 build + 隔离真 IM Playwright 端到端旅程与录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 复用 `src/IM/frontend` 构建产物，无 macOS 原生宿主专有群名逻辑；随 Web 源码变更、前端单测与构建共享验证 |
| `Desktop (Windows)` | `shared` | 桌面主窗口 WebView 复用 `src/IM/frontend` 构建产物，无 Windows 原生宿主专有群名逻辑；随 Web 源码变更、前端单测与构建共享验证 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Chat/{NewChatView,ChatAPI,ChatStore,ChatInfoView}.swift`、新增同源格式化 helper、tracked symlink `src/IM/ios/Tests/group-title-vectors.json` 及单测，以及 `scripts/generate-client-contracts.ts` 生成的 `GeneratedContracts.swift` / `NativeHTTPValidation.js`：留空建群省略 `title`、占位预览含建群人、`conversation.updated` 失效引用预览缓存、详情页双源同步 `store.conversations` / `store.inspectedConversation`；由 `xcodebuild test` 与合约校验脚本验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 群名持久化、投影与广播均在中心 IM 服务与各客户端完成；Node 运行时与三系统守护进程不构造或覆盖群聊标题（Agent 工具读取的会话名称直接消费中心 IM 响应） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `code-and-journey-review` | 1. 共享契约（浏览器安全子路径 `client-parity`、可选 `title`、`group-title-vectors.json` 及 iOS symlink 登记）、零迁移持久化边界（新建未命名群 vs 建群手填群 vs 历史存量群 vs 外部镜像群 vs `title_is_custom=0` 私聊）以及全读路径收口（含 `personal-actions`、`task-graphs` 的 `projection()` 与 `nodes[].last_chat_title`、`personal-agent`、搜索、通知、`work`）是否无遗漏、无回归？<br>2. 事务前捕获 + 提交后差量广播是否在成员增删、公开群加入、协作范围自动移群、真人改名与 Agent 改名全部生效，精准跳过第 4 位后改名、已解散群与自定义/历史群，且叠加变更无重复扇出？<br>3. Web 与 iOS 建群留空预览、提交顺序、省略 `title`、`NativeHTTPValidation` 合约一致性、`conversation.updated` 缓存失效与 `ChatInfoView` 双源同步是否全量覆盖 `spec.md` 全部 13 条 Scenario？<br>4. 在隔离真实 IM + 真实构建 Web 前端浏览器旅程中，实际拉 2/3/4 人群、核对占位预览、加人、移人/退群、改显示名实时刷新、手动改名锁定及空名拒绝是否端到端可观察通过，并交付关键旅程录屏？<br>5. 因触及 `im-chat-http.ts` / `identity-routes.ts` / `control-routes.ts` 命中 `check_platform_parity.py` 的 6 项既有关键旅程（`people`/`settings`/`account` × `Web`/`iOS`），核实原有流程未受破坏并在 `review.md` 补齐 6 行 `retained` 表使整单 `check_platform_parity.py` 通过。 | `change-code-review` + `product-journey-review`（M1 实施后，同组审查共享代码 diff、单测/合约测试结果与同一隔离真实 IM 运行现场） | 独立审查者核对完整 diff、delta-spec 与 `scripts/docs-check` / `test_client_contract_parity.py` / `test_runtime_dependency_contract.py`；复核后端 Vitest、前端 Vitest + build 与 iOS `xcodebuild test`（含 `group-title-vectors.json` 跨端向量校验）；在隔离启动的真实 IM + Web 构建产物现场用浏览器完整走通留空建群、占位预览、成员增删、改显示名实时刷新与手填锁定旅程并核验录屏，逐条给出 `spec.md` Scenario 裁决，并在 `review.md` 补齐 6 项 `retained` 核验行后验证 `python3 scripts/check_platform_parity.py` 全绿 |

**关键旅程录屏**: 录制 1 段约 30–60 秒的 Web 关键旅程 MP4（桌面 `1440×900`，在 `product-journey-review` 同一隔离真实 IM + 构建 Web 前端浏览器现场录制，不需前后对照）。覆盖连续步骤：① 打开新建群聊弹窗逐个勾选 1→2→3→4 位成员，展示占位预览由通用提示依次变为 `张三、李四` → `张三、李四、王五` → `张三、李四、王五等`；② 留空创建 3 人群并在列表/顶栏看到 `张三、李四、王五`；③ 拉入第 4 人与移除成员后群名无刷新实时更新；④ 成员修改公开显示名后群名无刷新实时更新；⑤ 群设置手动改名锁定后再拉人保持不变。按 `docs/development/journey-recording.md` 保存至 `~/.cache/nano-evidence/journeys/feat-1027-dynamic-unnamed-group-title/`（含 `README.md` 与章节标注），不提交入仓，仅在最终交付回复中提供本机路径与章节；iOS 端按本次验证深度（字段绑定与共享向量单测，无新视觉页面）不另录模拟器视频。

## 契约层增量 (delta-spec)

- **IM — Conversations and Messages**: `docs/specs/im/conversations-messages.md` → [delta-spec](specs/im/conversations-messages.md)（修改 `私聊名称按实际查看者投影` 中对群名的概括表述，并新增 `站内未命名群聊按全体成员动态命名，手动命名后永久锁定` 明确留空创建、格式截断、成员变动/改名联动与向在线成员实时推送、手动锁定及历史群兼容保证）
- **IM — Web Chat UX**: `docs/specs/im/web-chat-ux.md` → [delta-spec](specs/im/web-chat-ux.md)（新增 `Web 新建群聊支持留空预览含建群人的动态群名并按同序提交`，明确留空占位预览含建群人、省略 `title` 与真人优先传参顺序一致保证）
- **IM — iOS Client**: `docs/specs/im/ios-client.md` → [delta-spec](specs/im/ios-client.md)（补充 `iOS 原生客户端就地处理会话改名事件且不打断当前阅读` 对聊天详情页同步的保证，并新增 `原生新建群聊支持留空自动生成动态群名与一致预览`）
- **Gateway / Node**: `no spec delta`（不改变 Gateway 中继协议、Agent 工具接口、模型 Prompt 或随包内置 Skill 保证）

## 风险与回退

- **风险 1：遗漏直读 `conversations.title` 的服务端路径导致未命名群出现空标题**
  - *缓解*：已全量审计 `apps/im-server/src/` 所有 `conversations` 读取点，收口 `personal-actions.ts`、`task-graphs.ts`（含 `projection()` 与 `get().nodes[].last_chat_title`）、`personal-agent.ts` 等全部旁路，并在 M1 后端测试覆盖列表、详情、同步、搜索、通知、任务图（含 `last_chat_title`）、PA 审查证据与 Agent `work` 全部入口。
- **风险 2：新旧客户端混合部署兼容**
  - *缓解*：服务端将 `title` 改为可选仅放宽约束；尚未升级的旧 Web/iOS 客户端仍会传非空字符串，服务端照常接受并按自定义群名落库，不产生 422 破坏性回归。
- **风险 3：成员改名或并发变更导致高频误扇出或遗漏**
  - *缓解*：使用事务前捕获的 `captureDynamicGroupTitles(ctx, scope)`，仅筛选当前未解散（`dissolved_at IS NULL`）且受影响的动态未命名群；提交后对比 `beforeTitle` 与 `afterTitle`，位于第 4 位及之后的成员改名、已解散群、已自定义群或历史静态群直接跳过，且同一事务内“改名 + 协作自动移群”自然去重至每群至多一次 `conversation.updated` 广播。
- **回退方案**：因无数据库 schema 变更与历史数据改写，代码可直接 `git revert`；若回退前已有新建未命名群（`title = ''`），可在回退补丁中对 `title = ''` 的群做一次性兜底填充或允许用户在群设置改名。

## 一次性部署迁移

无。新建动态未命名群以 `title = ''` 且 `title_is_custom = 0` 存储，升级前已存在的历史群聊均具有非空 `title`，无需任何数据库结构迁移或存量数据回填。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM 服务（含构建好的 Web 前端静态托管） | 停止对应隔离启动脚本记录的 PID（如 `kill "$(cat /tmp/feat-1027-im/im.pid)"`）并清理 `/tmp/feat-1027-im` | 在本 worktree 执行 `pnpm build && npm --prefix src/IM/frontend run build`，使用独立端口与临时 SQLite 目录（如 `IM_PORT=<free_port> IM_DB_PATH=/tmp/feat-1027-im/im.sqlite IM_FRONTEND_DIST_DIR="$(pwd)/src/IM/frontend/dist" node apps/im-server/lib/main.js`）启动 | `curl -fsS "http://127.0.0.1:${IM_PORT}/healthz"` 返回 200 且浏览器可访问 `http://127.0.0.1:${IM_PORT}/` |

**Review 驱动方式**：
1. 静态与自动化复核：阅读完整 diff 与 delta-spec，确认 `pnpm build`、`pnpm typecheck`、后端 Vitest（新增未命名群动态命名、全读路径含 `task-graphs` `last_chat_title` 与事务前捕获差量广播测试）、前端 Vitest + build、iOS `xcodebuild test`（含 `src/IM/ios/Tests/group-title-vectors.json` 跨端共享向量单测与 `NativeHTTPValidation` 校验）、`./scripts/docs-check` 及 `pytest tests/contract/test_client_contract_parity.py tests/contract/test_runtime_dependency_contract.py` 全部通过；
2. 真实隔离产品旅程验证与录屏：针对上述隔离 IM + 真实 Web 构建产物，用双浏览器会话（张三 + 李四，加王五/赵六及助手）实操走通留空建 2/3/4 人群、占位预览核对、加人/移人/退群、改显示名实时刷新、手动改名锁定、改名拒空与历史静态群不变，并按 `docs/development/journey-recording.md` 产出 30–60s 关键旅程 MP4 供审阅。无需启动真实 Node/LLM 模型服务；
3. 五端关键场景收口：审查者在 `review.md` 中核对 6 项命中的既有旅程（`people`/`settings`/`account` × `Web`/`iOS`）未受影响并补齐 `retained` 核验表，确认 `python3 scripts/check_platform_parity.py` 整单全绿。

**验收前置**：无外部账号或 LLM 凭据要求；iOS 编译与单元测试需在当前 macOS 主机具备 Xcode 命令行工具与 Swift/模拟器环境（实施与验证前检查 `xcodebuild -version`）；Web 录屏需本机具备前端已有 Playwright 依赖与 `ffmpeg`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 全栈实现动态未命名群聊名称（共享契约、IM 服务端、Web/Desktop 与 iOS 同步） | 无 | `G1` | `packages/product-contracts/src/{client-parity,im-chat-http}.ts`、`src/IM/shared/group-title-vectors.json`、`src/IM/ios/Tests/group-title-vectors.json`、`tests/contract/test_client_contract_parity.py`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`apps/im-server/src/{conversation-name,messaging,personal-actions,task-graphs,personal-agent,identity-routes,control,control-routes,configuration-assembly,gateway,collaboration}.ts` 及对应服务端测试；`src/IM/frontend/src/features/chat/{chat-api.ts,chat-workspace-page.tsx,components/new-group-modal.tsx,hooks/use-global-message-toast.ts}`、i18n 与前端测试；`src/IM/ios/NanoIM/Features/Chat/{NewChatView,ChatAPI,ChatStore,ChatInfoView}.swift`、新增 iOS 群名格式化 helper 与 `src/IM/ios/Tests/` 对应测试 | **[reviewer]** 1. Web（含共享前端的 Desktop）与 iOS 留空（含纯空白）创建 2 人 / 3 人 / 4 人及以上群聊时，占位预览与实际结果一致，按「建群人优先 + 加入顺序、顿号 `、` 连接、最多 3 人、超 3 人加 `等`」呈现（2 人 `张三、李四`、3 人 `张三、李四、王五`、4 人+ `张三、李四、王五等`），所有群成员看到一致群名。<br>2. 未命名群在拉人、公开群自主加入、移人/退群（含退至仅剩建群人 1 人显示本人名字不为空）及前 3 位成员（真人或助手）修改公开显示名后，列表、聊天详情、搜索结果、通知提醒、任务关联（含 `conversation.title` 与 `nodes[].last_chat_title`）及助手/PA 视角自动更新，在线成员端就地刷新（含消息引用预览失效与 iOS 详情页同步）。<br>3. 建群时手填非空群名（含前后空白修剪）或事后在群设置手动改名均永久锁定群名，不再随成员变动或改名变化；群设置提交空名继续被拒。<br>4. 升级前已存在的历史群聊（非空静态标题）、外部渠道镜像群聊与站内 1:1 私聊（新建私聊保持 `title_is_custom=0`）全部保持既有行为不变。<br>5. 在 `review.md` 核验并补齐 6 项命中既有旅程（`people`/`settings`/`account` × `Web`/`iOS`）的 `retained` 表，使整单 `python3 scripts/check_platform_parity.py` 退出码为 0，并复核隔离浏览器旅程录屏。<br>**[worker]** 1. 在 `packages/product-contracts/src/client-parity.ts` 导出 `formatUnnamedGroupTitle`（Web 仅从 `@nano/product-contracts/client-parity` 导入），新增 `src/IM/shared/group-title-vectors.json` 与 tracked symlink `src/IM/ios/Tests/group-title-vectors.json` 并登记至 `tests/contract/test_client_contract_parity.py`，运行 `scripts/generate-client-contracts.ts` 同步更新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`，通过 `test_client_contract_parity.py` 与 `test_runtime_dependency_contract.py`。<br>2. 后端 Vitest 覆盖留空/手填/空白建群、2/3/4+/退至 1 人动态投影、事务前捕获差量广播 `conversation.updated`（覆盖成员增删、公开加入、协作范围收紧移群、真人改名、Agent 改名、叠加变更去重，且第 4 位以后改名、已解散群与自定义/历史群不误广播）、全读路径（列表/详情/sync/搜索/通知/任务图 `conversation.title` 与 `nodes[].last_chat_title`/PA 证据与事件/`work`）、改名拒空、历史群与外部镜像群及新建私聊 `title_is_custom=0` 回归。<br>3. 前端 Vitest（含共享向量、占位预览、真人优先传参顺序、省略 `title` 提交与 `conversation.updated` 同步列表/详情/`work-conversation-names`/`task-graphs`/`task-write-conversations`/`task-conversation`/引用预览缓存）全绿且 `pnpm build && pnpm typecheck && npm --prefix src/IM/frontend run build` 通过。<br>4. iOS `xcodebuild test`（含 `group-title-vectors.json` 共享向量单测、`NewChatView`/`ChatAPI`/`ChatStore` 预览缓存失效/`ChatInfoView` 双源同步及原生 HTTP 合约测试）全绿。<br>5. 在隔离真实 IM（使用 `IM_FRONTEND_DIST_DIR`）+ 构建 Web 前端现场完成浏览器端到端旅程实测并按 `docs/development/journey-recording.md` 录制保存关键旅程 MP4 与 `README.md` 供独立审查复核；通过 `./scripts/docs-check` 并验证五端矩阵完备（整单 `check_platform_parity.py` 在 Gate 4 写入 `review.md` `retained` 表后收口全绿）。 |
