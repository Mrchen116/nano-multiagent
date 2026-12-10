# Code Review: refactor-919-messaging-delivery-pipeline-unification

## 范围与版本

- **Change Unit**: `refactor-919-messaging-delivery-pipeline-unification`
- **Branch**: `unit/refactor-919-messaging-delivery-pipeline-unification`
- **Base**: `origin/develop` (`d2435b33e`)
- **Reviewed HEAD**: `c7da00a4b0f23358d82169127850452d2aa9dee3`
- **Review Mode**: `closure` (Round 2：复核 `107fdb9d4..c7da00a4b` 对 Round 1 全部 6 项问题的修复并全量回归验证)
- **Reviewer**: independent Stage 4 `change-code-review`

## 审查结论

- **Verdict**: `Changes Requested` (`1 CRITICAL / 0 WARNING / 0 SUGGESTION`)

Round 1 提出的全部 6 项问题（`F1`–`F6`）均已闭环修复，`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 均通过。

但在执行全量回归套件（186 个测试文件）时捕获到 1 处由 `F6` 抽取 `canDeliverRelayToNode` 引入的阻断回归（`R2-F1`，CRITICAL）：`apps/im-server/tests/relay-delivery.test.ts` 失败，因为 `canDeliverRelayToNode` 直接将可能为 `undefined` 的 `payload.conversation_id` 绑定给 `node:sqlite`，未回退到 `task.conversation_id` / `task.message_id` 也未做类型守卫，抛出 `TypeError: Provided value cannot be bound to SQLite parameter 1.`。修复该回归并通过 `relay-delivery.test.ts` 即可收口通过。

## 审查结果

| 审查项 | 范围与证据 | 判断 |
|---|---|---|
| 统一消息投递门面与流式回复中继 | `chat-streaming.ts:17-23,89-104`、`gateway.ts:76-80,1029`；`message_completed` 已原子化入单事务并提交后广播/唤醒/投递 | `pass` |
| PA 观察触发器、`owner_direct` 视图与迁移顺序 | 沿用 Round 1 验证（未变更） | `retained` |
| PA 纯主人私有域入站信任与三路径 fail-closed | `messaging-pipeline-unification.test.ts:309-339` 补齐服务端 `admitSource` 4 类正反例，`pa-pure-owner-private-attachments.test.ts:146-163` 补齐 `drainConversationReviews` 批量审核验证 | `pass` |
| `publishAgent` 跨会话原生附件复制、幂等重试与 `patch` 原图解码 | 沿用 Round 1 验证（未变更） | `retained` |
| `RelayDelivery.drain` 队列零队头阻塞与多 Agent 群回执汇总 | `reconcileMessageDeliveryStatus` 已在回执/取消/`send()` 收口，但 `canDeliverRelayToNode` 漏回退 `task.conversation_id`/`task.message_id` 导致 `relay-delivery.test.ts` 抛 `TypeError` 失败（见 `R2-F1`） | `fail` |
| 跨 owner 个人空间观察、`resolve_target` 读写分离、纯任务卡片与去重广播 | `personal-assistant.ts:497,762-766` 已将 `resolve()` 默认改为 `create = false` 仅 `send()` 传 `true`，读查询 `screenshotReceipt()` 无写副作用 | `pass` |
| L2 静态守卫（`scripts/contract-inventory`） | `pnpm inventory:contracts` 零报错 | `pass` |
| Delta-Spec: `im/gateway-relay.md` (`corrected-delta`) | 相对链接已修正为 `../../../../specs/im/...`，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/conversations-messages.md` (`corrected-delta`) | 相对链接已修正为 `../../../../specs/im/auth-tenancy.md#...`，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/personal-agent.md` (`corrected-delta`) | 相对链接已修正为 `../../../../specs/im/auth-tenancy.md#...`，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/task-graphs.md` (`corrected-delta`) | 沿用 Round 1 验证（未变更） | `aligned` |
| Delta-Spec: `gateway/personal-agent.md` (`corrected-delta`) | 沿用 Round 1 验证（未变更） | `aligned` |

## 历史问题闭环

| Issue ID | Round 1 摘要 | Round 2 核验依据 | 状态 |
|---|---|---|---|
| `F1` | 3 份 delta-spec 相对链接导致 `docs_check.py` 报 3 处 `[BROKEN_LINK]` | 3 份 delta-spec 已改为 `../../../../specs/im/...`，`python3 scripts/docs_check.py` 退出码 0 通过 | `closed` |
| `F2` | 多 Agent 群部分回执后其余 relay 取消/跳过导致 `messages.delivery_status` 卡在 `'pending'` | `collaboration.ts:91-108` 抽取 `reconcileMessageDeliveryStatus` 并接入 `gateway.ts:882`、`cancelChatRelay`、`relay-delivery.ts:47-50`、`messaging.ts:881`，新增多 Agent 取消回归用例通过 | `closed` |
| `F3` | 缺服务端 `trusted_owner_only_agent_sender` 与批量审核 `drainConversationReviews` 回归测试 | `messaging-pipeline-unification.test.ts:309-339` 与 `pa-pure-owner-private-attachments.test.ts:146-163` 已补齐并通过 | `closed` |
| `F4` | `chat-streaming.ts:message_completed` 未在单事务内原子写入消息与 `relay_tasks` | `chat-streaming.ts:89-104` 已包入 `transaction(this.db, ...)`（`publish=false` + `deferDelivery: true`），提交后统一广播/唤醒/投递 | `closed` |
| `F5` | `PersonalAssistant.screenshotReceipt()` 只读查询误传 `create: true` | `personal-assistant.ts:762-766` 将 `resolve(..., create = false)` 默认设为只读，仅 `send()`（第 497 行）显式传 `true` | `closed` |
| `F6` | 抽取共享 `canDeliverRelay` 助手并收口 `send()` 全员跳过时的 `pending` 状态 | `messaging.ts:881` 已收口 `send()` 全员跳过；`canDeliverRelayToNode` 已抽取但引入了 `R2-F1` 回归 | `closed` (回归单列为 `R2-F1`) |

## 验证证据与环境限制

在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification`（HEAD `c7da00a4b0f23358d82169127850452d2aa9dee3`）独立执行：

| 命令 | 结果 | 说明 |
|---|---|---|
| `pnpm build` | 通过（exit 0） | 8/8 workspace 包与 node release 构建通过 |
| `pnpm typecheck` | 通过（exit 0） | 8/8 workspace 包类型检查通过 |
| `pnpm inventory:contracts` | 通过（exit 0） | `imInvariantErrors: []` |
| `python3 scripts/docs_check.py` | 通过（exit 0） | 全部链接与文档结构校验通过 |
| `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --base-ref origin/develop` | 通过（exit 0） | 五端对齐校验通过 |
| `pnpm exec vitest run apps/im-server/tests/ packages/personal-assistant/tests/ --exclude control/identity/settings-http-contract.test.ts --exclude node-rpc-release.test.ts` | **185/186 files passed（1080/1081 tests）** | 唯一失败为 `apps/im-server/tests/relay-delivery.test.ts`（见 `R2-F1`）；其余 185 个文件（含全部新增与重点回归用例）全部通过。注：3 个依赖前端源码的 `*-http-contract.test.ts` 仍因本 worktree 未安装 `src/IM/frontend/node_modules` 缺 `zustand`（环境限制） |

## Findings

### `R2-F1` — `canDeliverRelayToNode` 未回退 `task.conversation_id`/`task.message_id` 且未校验非 `undefined`，导致 `relay-delivery.test.ts` 抛出 `TypeError`
- **file**: `apps/im-server/src/collaboration.ts`, `apps/im-server/src/messaging.ts`
- **line**: `collaboration.ts:191-198`, `messaging.ts:1102`
- **severity**: `CRITICAL`
- **status**: `CONFIRMED`
- **summary**: `collaboration.ts:191-198` 的 `canDeliverRelayToNode(db, nodeId, payload)` 直接把 `payload.agent_id`、`payload.conversation_id` 绑定进 SQLite 查询，`messaging.ts:1102` 的 `relayEligible(task, payload)` 调用时未把权威列 `task.conversation_id` 与 `task.message_id` 作为回退传入。
- **failure_scenario**: 当 `relay_tasks.payload_json` 中省略 `conversation_id`（如既有单测 `apps/im-server/tests/relay-delivery.test.ts:18-19` 或极简/历史队列行）或 `payload.agent_id`/`conversation_id` 非字符串时，`node:sqlite` 在 `collaboration.ts:194` 抛出 `TypeError: Provided value cannot be bound to SQLite parameter 1.`，直接中断整个节点的 `RelayDelivery.drain` 循环。修复方式：为 `canDeliverRelayToNode` 增加可选回退参数 `fallback?: { conversationId?: string; messageId?: string }`（在 `messaging.ts:1102` 传入 `{ conversationId: task.conversation_id, messageId: task.message_id }`），并对 `typeof agentId !== 'string' || typeof conversationId !== 'string'` 返回 `false`（`messageId` 同样做 `typeof messageId === 'string'` 守卫）。

## 流程收口

- **受审版本**: `c7da00a4b0f23358d82169127850452d2aa9dee3`
- **最终结论**: `Changes Requested`
- **开放问题**: `R2-F1` (CRITICAL: `canDeliverRelayToNode` 未回退 `task.conversation_id`/`task.message_id` 导致 `apps/im-server/tests/relay-delivery.test.ts` 抛出 `TypeError`)
