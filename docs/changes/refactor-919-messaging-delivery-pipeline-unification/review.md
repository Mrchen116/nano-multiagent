# Code Review: refactor-919-messaging-delivery-pipeline-unification

## 范围与版本

- **Change Unit**: `refactor-919-messaging-delivery-pipeline-unification`
- **Branch**: `unit/refactor-919-messaging-delivery-pipeline-unification`
- **Base**: `origin/develop` (`d2435b33e`)
- **Reviewed HEAD**: `107fdb9d426a144a1e6ea204efefc1e2c735c14b`
- **Review Mode**: `full` (Stage 4 独立代码与契约审查，审阅 `d2435b33e..107fdb9d426a144a1e6ea204efefc1e2c735c14b` 全部实现、测试与 5 份 delta-spec)
- **Reviewer**: independent Stage 4 `change-code-review`

## 审查结论

- **Verdict**: `Changes Requested` (`1 CRITICAL / 4 WARNING / 1 SUGGESTION`)

整体实现质量扎实，核心目标（统一 `dispatchMessageRelays` 投递门面、消除 `RelayDelivery.drain` 队头阻塞、`schema.sql` + `db.ts` 幂等迁移、PA 纯主人私有域 `trusted_owner_only_agent_sender` 服务端权威计算与三路径一致 `isTrustedPersonalInput`、`publishAgent` 跨会话附件复制与只读幂等重试归一化、`observerOwners` 跨 owner 个人空间观察、L2 静态不变量守卫等）均已落地且 186/186 后端非前端依赖测试文件及 `pnpm build` / `pnpm typecheck` / `pnpm inventory:contracts` / `check_platform_parity.py` 均通过。

但在合入前需修复以下 5 项阻断问题（1 CRITICAL + 4 WARNING）：
1. `F1` (CRITICAL)：`python3 scripts/docs_check.py` 在 3 份 delta-spec 上报 `[BROKEN_LINK]` 失败（阻断 CI 与 M1 退出标准）；
2. `F2` (WARNING)：多 Agent 群回执汇总引入新回归——任一节点先报回执后，若其余未回执 relay 被 `cancelChatRelay` 或 `RelayDelivery.drain` 取消，`messages.delivery_status` 永久停留在 `'pending'`；
3. `F3` (WARNING)：关键安全边界 `trusted_owner_only_agent_sender` 服务端权威计算（含退群非 `owner_only` 发送者、stale/升级代理、非私有会话等）与 PA 批量审核 `drainConversationReviews` 路径缺少自动化回归测试；
4. `F4` (WARNING)：`chat-streaming.ts:message_completed` 未与 `records.chatEvent` / `dispatchAgentMessageRelays` 同事务提交，偏离 `design.md` §关键决策 #1 的 4 条终态路径原子入队契约；
5. `F5` (WARNING)：`PersonalAssistant.screenshotReceipt()`（只读查询）复用 `PersonalAssistant.resolve()`，因 `resolve()` 无条件传 `create: true` 导致读查询仍带建空私聊写副作用。

## 审查结果

| 审查项 | 范围与证据 | 判断 |
|---|---|---|
| 统一消息投递门面与流式回复中继 | `messaging.ts:971-1064`, `gateway.ts:1033-1046`, `personal-actions.ts:442-443`, `chat-streaming.ts:85-135`；双 Agent 私聊流式回复、群纯附件中继已打通，但 `chat-streaming.ts:message_completed` 缺事务边界（见 `F4`） | `partial` |
| PA 观察触发器、`owner_direct` 视图与迁移顺序 | `schema.sql:562-617,653-659`, `db.ts:231-239`, `messaging.ts:168-181,1126,1156,1175,1448,1591`, `collaboration.ts:462-464`；`running` 过滤、主人群话题、外部同事影子排除与本人绑定影子保留、`db.ts` 幂等迁移均正确 | `pass` |
| PA 纯主人私有域入站信任与三路径 fail-closed | `personal-agent.ts:193-209`, `global-agent.ts:621`, `personal-assistant.ts:38-43,99-102,132-136,255-265`；实现逻辑与安全边界正确，但缺服务端 `sourceFacts`/`admitSource` 与 `drainConversationReviews` 回归测试（见 `F3`） | `partial` |
| `publishAgent` 跨会话原生附件复制、幂等重试与 `patch` 原图解码 | `messaging.ts:622-655,704-717,745-770`, `personal-actions.ts:547-562`, `message-input.ts:6`；跨会话校权复制、`fork:<source>:<id>` 只读归一与卡片 `patch` 合并解码均已验证通过 | `pass` |
| `RelayDelivery.drain` 队列零队头阻塞与多 Agent 群回执汇总 | `messaging.ts:1097-1113`, `gateway.ts:157-165,884-898`, `collaboration.ts:191-199`, `relay-delivery.ts:45-48`；HOL 阻塞已根除，但取消/跳过分支漏重算 `messages.delivery_status`（见 `F2`） | `fail` |
| 跨 owner 个人空间观察、`resolve_target` 读写分离、纯任务卡片与去重广播 | `conversation-access.ts:31-45`, `work.ts:265-326,581,608`, `messaging.ts:1232,1258-1322`, `personal-assistant.ts:446,766`, `event-sources.ts:1174`；主体修复准确，`tenancy.test.ts:388` 同步合理，但 `screenshotReceipt()` 误继承 `create: true`（见 `F5`） | `partial` |
| L2 静态守卫（`scripts/contract-inventory`） | `scripts/contract-inventory/im-invariants.ts`, `scripts/contract-inventory/index.ts`；全仓核对 `INSERT INTO messages/relay_tasks` 与硬编码附件上限 `5` 白名单 100% 匹配，`pnpm inventory:contracts` 零报错 | `pass` |
| Delta-Spec: `im/gateway-relay.md` (`corrected-delta`) | 保留既有 4 条 Scenario 并准确新增 4 条 Scenario，但第 9 行相对链接 `agent-work.md` 触发 `docs_check.py` `[BROKEN_LINK]`（见 `F1`） | `delta-mismatch` |
| Delta-Spec: `im/conversations-messages.md` (`corrected-delta`) | 保留既有 6 条 Scenario 并准确新增 2 条 Scenario，但第 14 行相对链接 `auth-tenancy.md#...` 触发 `docs_check.py` `[BROKEN_LINK]`（见 `F1`） | `delta-mismatch` |
| Delta-Spec: `im/personal-agent.md` (`corrected-delta`) | 保留既有 2 条 Scenario 并准确新增 1 条 Scenario，但第 9 行相对链接 `auth-tenancy.md#...` 触发 `docs_check.py` `[BROKEN_LINK]`（见 `F1`） | `delta-mismatch` |
| Delta-Spec: `im/task-graphs.md` (`corrected-delta`) | 完整保留既有 2 条 Scenario 并准确新增 `Agent 查询历史消息保留纯任务卡片消息`，与 `work.ts:581,608` 及测试一致 | `aligned` |
| Delta-Spec: `gateway/personal-agent.md` (`corrected-delta`) | 完整保留既有 Scenario，准确修订 `披露审核实际消费待发图片与可审阅文本附件` 与 `未关注的话题不进入 PA 的十分钟观察批`，与实现一致 | `aligned` |

## 需求与设计覆盖摘要

- **统一中继门面 (`design.md` #1)**：`messaging.ts:dispatchMessageRelays` + `dispatchAgentMessageRelays` 收口了 `send`、`publishAgent`、`persistLocalPublication`、`gateway.relayMessage`/`groupReply` 和 `chat-streaming.message_completed` 的 `relay_tasks` 写入；保留纯附件消息、统一校验 `chatAllowed` 与 `personal.messageAllowed`、补齐 `reply_to_agent_id` 与 `threadRelayMetadata`。唯一设计偏离在 `chat-streaming.ts:message_completed` 未包事务（`F4`）。
- **PA 观察与视图迁移 (`design.md` #2)**：`schema.sql` 与 `db.ts:231-239`（`messaging-pipeline-views-triggers-v1`）保证所有新建/存量库应用最新触发器与视图，排除 `running` 占位消息、放行主人关注的群话题、清理死事件名、精准排除外部同事影子私聊同时保留主人绑定飞书/微信 1:1 影子私聊；`publishEvent(frame, false)` 不在事务内提前唤醒 PA，事务提交出口统一调用 `wakePersonalEvent` / `wakePersonalForConversation`。
- **PA 纯主人私有域入站信任 (`design.md` #3)**：`personal-agent.ts:sourceFacts` 逐消息权威判定 `trusted_owner_only_agent_sender`（严格要求纯主人私有会话、非 stale 同主人 `owner_only` 助手、非 PA 自身、非 `representedBy`，且保持 `is_owner = false`）；节点侧 `isTrustedPersonalInput` 统一覆盖 `global-agent.ts:ingestAdmitted`、`personal-assistant.ts:admit`（含手工 `inbox(action="review")`）与 `personal-assistant.ts:drainConversationReviews`，非信任附件三路径一致 fail-closed。需补全服务端与批量路径测试（`F3`）。
- **跨会话原生附件转发与统一上限 (`design.md` #4)**：`MAX_MESSAGE_ATTACHMENTS = 5` 已在 `message-input.ts` 集中定义并替换全部 6 处硬编码 `5`；`publishAgent` 统一校权复制正文与 `attachments` 中的跨会话原生 URL，并通过无副作用只读 `normalizeExistingReferences` 保证同 `operationId` 重试幂等不报 409；`personal-actions.ts:prepareChecked` 在 `patch` 模式下合并原卡片源码后再解码原图。
- **队列无队头阻塞、回执汇总、跨 owner 观察与 `resolve_target` (`design.md` #5)**：`relayEligible` 补齐 `canAgentAccessConversation` 与 `agentAvailable` 校验，消除 `RelayDelivery.drain` 队头阻塞；`observerOwners` 恢复个人空间开启后的跨 owner 公司协作只读观察（`tenancy.test.ts:388` 同步改为无关空间 `personal:${outsider.user.id}` 合理）；`resolve_target` 拆分 `create?: boolean` 并增加 PA 成员优先去歧义、禁自聊与事务建私聊；`read_messages` 保留纯 `task_cards` 消息；`event-sources.ts` 消除重复 `message.created` 广播。需修复取消/跳过后的群回执状态重算（`F2`）与 `screenshotReceipt()` 只读查询误传 `create: true`（`F5`）。
- **L2 静态守卫 (`design.md` #6)**：`scripts/contract-inventory/im-invariants.ts` 已接入 `pnpm inventory:contracts`，覆盖 `messages` / `relay_tasks` 写入白名单与硬编码附件上限 `5`。

## 验证证据与环境限制

在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification`（HEAD `107fdb9d426a144a1e6ea204efefc1e2c735c14b`）独立执行：

| 命令 | 结果 | 说明 |
|---|---|---|
| `pnpm build` | 通过（exit 0） | 8/8 workspace 包与 node release 构建通过 |
| `pnpm typecheck` | 通过（exit 0） | 8/8 workspace 包类型检查通过 |
| `pnpm inventory:contracts` | 通过（exit 0） | `imInvariantErrors: []`，全部契约检查通过 |
| `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --base-ref origin/develop` | 通过（exit 0） | 30 个变更文件五端对齐校验通过 |
| `python3 scripts/docs_check.py` | **失败（exit 1）** | 3 处 `[BROKEN_LINK]`（见 `F1`） |
| `pnpm exec vitest run apps/im-server/tests/ packages/personal-assistant/tests/` | 186/190 files passed（1080/1081 tests） | 3 个依赖前端源码的合约测试（`control/identity/settings-http-contract.test.ts`）因本 worktree 未安装 `src/IM/frontend/node_modules` 报 `Cannot find package 'zustand'`（环境限制，非本改动问题）；`node-rpc-release.test.ts` 在高并发下 504 超时 |
| `pnpm exec vitest run apps/im-server/tests/messaging-pipeline-unification.test.ts apps/im-server/tests/tenancy.test.ts apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts packages/personal-assistant/tests/pa-pure-owner-private-attachments.test.ts apps/im-server/tests/e2e/node-rpc-release.test.ts` | 通过（5/5 files, 19/19 tests, exit 0） | 全部新增回归测试、`tenancy.test.ts`、`bugfix-918` 回归与 `node-rpc-release.test.ts` 独立重跑均通过 |

## Findings

### `F1` — 3 份 delta-spec 存在未解析相对链接导致 `scripts/docs_check.py` 失败
- **file**: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/conversations-messages.md`, `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/gateway-relay.md`, `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/personal-agent.md`
- **line**: `conversations-messages.md:14`, `gateway-relay.md:9`, `personal-agent.md:9`
- **severity**: `CRITICAL`
- **status**: `CONFIRMED`
- **summary**: 从 canonical `docs/specs/im/*.md` 复制既有正文到 active delta-spec 时保留了同目录相对链接 `auth-tenancy.md#...` 和 `agent-work.md`（以及 `gateway-relay.md:9` 的 `conversations-messages.md#...`），但 `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/` 下不存在这些同级文件。
- **failure_scenario**: 执行 `python3 scripts/docs_check.py` 直接以退出码 1 失败并报 3 条 `[BROKEN_LINK]` 错误，阻断本地 `docs-check` 与 PR CI 门禁。需改为指向 canonical 规格路径（如 `../../../../specs/im/auth-tenancy.md#...`、`../../../../specs/im/agent-work.md`、`../../../../specs/im/conversations-messages.md#...`）并重跑 `python3 scripts/docs_check.py` 确认退出码 0。

### `F2` — 多 Agent 群中部分 relay 先回执后其余 relay 被取消/跳过时，`messages.delivery_status` 永久停留在 `'pending'`
- **file**: `apps/im-server/src/collaboration.ts`, `apps/im-server/src/relay-delivery.ts`, `apps/im-server/src/gateway.ts`
- **line**: `collaboration.ts:197`, `relay-delivery.ts:47`, `gateway.ts:884-898`
- **severity**: `WARNING`
- **status**: `CONFIRMED`
- **summary**: `gateway.ts:884-898` 将消息状态推进改为等待所有未取消 `relay_tasks` 均有 `receipt_status IS NOT NULL`；但当其中一个 relay 随后经 `cancelChatRelay`（如节点返回 `delivery_status='skipped'` 或范围收紧）或 `RelayDelivery.drain` 第 47 行取消时，未按同一汇总规则重算 `messages.delivery_status`。
- **failure_scenario**: 群聊含 Global Agent A 与 Agent B，用户发消息后 A 先返回 `accepted`（或 `failed`），因 B 尚未回执，消息保持 `pending`。随后 B 返回 `skipped` 或在 `drain` 时因权限/生命周期变化被标为 `cancelled`：`collaboration.ts:197` 的 `NOT EXISTS (SELECT 1 FROM relay_tasks WHERE message_id=? AND status!='cancelled')` 因 A 仍非 `cancelled` 而为假，`relay-delivery.ts:47` 根本不更新 `messages`。此时全部剩余未取消任务均已回执，但 `messages.delivery_status` 永久卡在 `'pending'`，不会推进到 `'completed'` 或 `'failed'`。应抽取共享的 `reconcileMessageDeliveryStatus(db, messageId)` 在回执更新与 relay 取消处共同调用，并补充回归测试。

### `F3` — 关键安全边界 `trusted_owner_only_agent_sender` 服务端权威计算与批量审核路径缺少回归测试
- **file**: `apps/im-server/src/personal-agent.ts`, `packages/personal-assistant/src/personal-assistant.ts`
- **line**: `personal-agent.ts:193-209`, `personal-assistant.ts:255-265`
- **severity**: `WARNING`
- **status**: `CONFIRMED`
- **summary**: `packages/personal-assistant/tests/pa-pure-owner-private-attachments.test.ts` 使用硬编码桩表模拟 `pa.source.admit` 的 `trusted_owner_only_agent_sender`，且仅覆盖 `ingestAdmitted` 与手工 `inbox(action="review")` 两条路径；全仓没有任何测试真正执行 `PersonalAgents.sourceFacts`/`admitSource` 的逐消息发送者核验逻辑，也没有测试 `drainConversationReviews` 批量审核路径。
- **failure_scenario**: 若未来改动破坏 `personal-agent.ts:193-209` 的任一防线（例如漏检 `is_stale === 0`、`owner_id === b.owner_id`、`collaboration_scope === 'owner_only'`、退群后的历史 `team`/`project` 发送者、或 `representedBy`），或破坏 `drainConversationReviews` 对非信任附件的 fail-closed，现有测试套件全部通过而无法捕获该安全回归。需在 `apps/im-server/tests/messaging-pipeline-unification.test.ts` 补齐 `sourceFacts`/`admitSource` 的正反例断言（含“发消息后被移出的 `team`/`project` 助手仍为 `false`”），并在 `pa-pure-owner-private-attachments.test.ts` 补齐 `drainConversationReviews` 路径验证。

### `F4` — `chat-streaming.ts:message_completed` 未在单事务内原子写入终态消息与 `relay_tasks`
- **file**: `apps/im-server/src/chat-streaming.ts`
- **line**: `85-86`, `130-134`
- **severity**: `WARNING`
- **status**: `CONFIRMED`
- **summary**: `design.md` §关键决策 #1 要求 4 条终态写入路径（含 `chat-streaming.message_completed`）在同一数据库事务内调用统一分发门面并在提交后广播/投递/唤醒 PA。当前 `message_completed` 中 `records.complete(m, p)`、`records.chatEvent(...)`（默认 `publish=true` 立即广播并唤醒 PA）与 `ports.groupReply(m.id)` 分属 3 条独立 autocommit 语句。
- **failure_scenario**: (1) 若进程在 `records.complete` 后、`ports.groupReply` 前异常中断，消息已持久为 `completed` 并广播 `message.completed`，但对端 Agent（如双 Agent 私聊中的 PA）永远缺失 `relay_tasks`，造成静默丢回复；(2) 在主人+PA+Single-Thread 群聊中，`records.chatEvent` 在 `relay_tasks` 落库前即触发 `wakePersonalEvent`，与 `publishAgent`/`send` 的提交后唤醒顺序不一致。建议参照同文件 `message_delta`/`message_discarded` 将 `message_completed` 包入 `transaction(this.db, ...)`（`chatEvent(..., false)` + `deferDelivery: true`），提交后再执行 `publishCommitted`、`wakePersonalEvent` 与 `deliverRelays`。

### `F5` — `PersonalAssistant.screenshotReceipt()` 只读查询复用 `resolve()` 时误带 `create: true` 写副作用
- **file**: `packages/personal-assistant/src/personal-assistant.ts`
- **line**: `446`, `761-766`
- **severity**: `WARNING`
- **status**: `CONFIRMED`
- **summary**: `PersonalAssistant.resolve()` 在第 766 行硬编码 `{ action: 'resolve_target', target, create: true }`，而除写路径 `send()`（第 497 行）外，只读回执查询 `screenshotReceipt()`（第 446 行）也调用了 `this.resolve(config, binding, base)`。
- **failure_scenario**: 当 PA 对尚未建立 1:1 私聊的同主人助手或同事目标执行只读 `screenshotReceipt()` 查询时，服务端 `work.ts:287,318` 会因 `create: true` 静默创建一条空私聊记录，违背 `design.md` §关键决策 #5“读查询一律只读不建会话；仅 `send()` 写路径显式传入 `create: true`”的边界。建议为 `resolve(config, binding, target, create = false)` 增加可选参数，仅在 `send()` 传 `true`。

### `F6` — 建议抽取共享 `canDeliverRelay` 助手并收口 `send()` 全员跳过时的 `pending` 状态（非阻断）
- **file**: `apps/im-server/src/messaging.ts`, `apps/im-server/src/gateway.ts`
- **line**: `messaging.ts:876-881,1097-1113`, `gateway.ts:157-165`
- **severity**: `SUGGESTION`
- **status**: `CONFIRMED`
- **summary**: (1) `relayEligible` 与 `gateway.send` 目前已达成准入一致，但 `isRevocationRelay` + `canAgentAccessConversation` 判定仍在两处重复维护，未按 `design.md` #5 抽取为共享 helper，后续修改易再次漂移；(2) `messaging.ts:send()` 在 `agents.length > 0` 时预置 `delivery_status='pending'`，若 `enqueueRelays` 因 `personal.messageAllowed === false`（被屏蔽联系人私聊 PA）等原因跳过全部候选，0 条 `relay_tasks` 入库但消息会保留 `pending`，可在 `relays.length === 0` 时同事务收敛为 `completed`。
- **failure_scenario**: 长期维护中 `gateway.send` 与 `relayEligible` 再次出现条件分叉可能重新引入队头阻塞；被屏蔽联系人发给 PA 的直聊消息在数据库中永久显示 `delivery_status='pending'`。

## 流程收口

- **受审版本**: `107fdb9d426a144a1e6ea204efefc1e2c735c14b`
- **最终结论**: `Changes Requested`
- **开放问题**: `F1` (CRITICAL: 3 份 delta-spec 相对链接导致 `docs_check.py` 失败)、`F2` (WARNING: 取消/跳过 relay 后未重算多 Agent 群消息 `delivery_status`)、`F3` (WARNING: 缺服务端 `trusted_owner_only_agent_sender` 与批量审核 `drainConversationReviews` 回归测试)、`F4` (WARNING: `chat-streaming.ts:message_completed` 未与 relay 入队同事务)、`F5` (WARNING: `PersonalAssistant.screenshotReceipt()` 只读查询误传 `create: true`)
