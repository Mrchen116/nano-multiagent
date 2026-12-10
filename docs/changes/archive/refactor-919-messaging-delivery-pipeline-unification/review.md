# Code Review: refactor-919-messaging-delivery-pipeline-unification

## 范围与版本

- **Change Unit**: `refactor-919-messaging-delivery-pipeline-unification`
- **Branch**: `unit/refactor-919-messaging-delivery-pipeline-unification`
- **Base**: `origin/develop` (`d2435b33e`)
- **Reviewed HEAD**: `17201070ddf042511f5ccb4d879824ae73593e80`
- **Review Mode**: `closure` (Round 3 终审：核验 `c7da00a4b..17201070d` 对 `R2-F1` 的修复并收口全量审查)
- **Reviewer**: independent Stage 4 `change-code-review`

## 审查结论

- **Verdict**: `Approved` (`0 CRITICAL / 0 WARNING / 0 SUGGESTION`)

Round 1（`F1`–`F6`）与 Round 2（`R2-F1`）识别的全部问题均已核实闭环，实现完整覆盖 `motivation.md` 与 `design.md` 的全部目标与退出标准，全部 5 份 delta-spec 与实现及既有 canonical 契约一致，静态契约检查、文档完整性、五端对齐及受影响后端测试套件均通过。

## 审查结果

| 审查项 | 范围与证据 | 判断 |
|---|---|---|
| 统一消息投递门面与流式回复中继 | `messaging.ts:971-1064`, `gateway.ts:76-80,1026-1030`, `personal-actions.ts:442-443`, `chat-streaming.ts:17-23,89-104`；4 条终态写入路径均在单事务内入队并在提交后广播、唤醒与投递 | `pass` |
| PA 观察触发器、`owner_direct` 视图与迁移顺序 | `schema.sql:562-617,653-659`, `db.ts:231-239`, `messaging.ts:168-181,1126,1156,1175,1448,1591`, `collaboration.ts:462-464`；沿用 Round 1 核验（未变更） | `retained` |
| PA 纯主人私有域入站信任与三路径 fail-closed | `personal-agent.ts:193-209`, `global-agent.ts:621`, `personal-assistant.ts:38-43,99-102,132-136,255-265`；服务端 `admitSource` 4 类正反例与节点 3 条审核路径（含 `drainConversationReviews`）均已验证通过 | `pass` |
| `publishAgent` 跨会话原生附件复制、幂等重试与 `patch` 原图解码 | `messaging.ts:622-655,704-717,745-770`, `personal-actions.ts:547-562`, `message-input.ts:6`；沿用 Round 1 核验（未变更） | `retained` |
| `RelayDelivery.drain` 队列零队头阻塞与多 Agent 群回执汇总 | `collaboration.ts:191-237`, `gateway.ts:158,882`, `messaging.ts:881,1102`, `relay-delivery.ts:45-51`；共享 `canDeliverRelayToNode`（含 `task.conversation_id`/`task.message_id` 回退与字符串守卫）与 `reconcileMessageDeliveryStatus` 均通过 `relay-delivery.test.ts`、`messaging-pipeline-unification.test.ts`、`e2e/relay-recovery.test.ts` 验证 | `pass` |
| 跨 owner 个人空间观察、`resolve_target` 读写分离、纯任务卡片与去重广播 | `conversation-access.ts:31-45`, `work.ts:265-326,581,608`, `messaging.ts:1232,1258-1322`, `personal-assistant.ts:446,497,762-766`, `event-sources.ts:1174`；`resolve()` 默认只读且仅 `send()` 传 `create: true`，全部回归用例通过 | `pass` |
| L2 静态守卫（`scripts/contract-inventory`） | `scripts/contract-inventory/im-invariants.ts`, `scripts/contract-inventory/index.ts`；`pnpm inventory:contracts` 零报错 | `pass` |
| Delta-Spec: `im/gateway-relay.md` (`corrected-delta`) | 完整保留既有 4 条 Scenario 并准确新增 4 条 Scenario，链接指向 canonical 规格，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/conversations-messages.md` (`corrected-delta`) | 完整保留既有 6 条 Scenario 并准确新增 2 条 Scenario，链接指向 canonical 规格，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/personal-agent.md` (`corrected-delta`) | 完整保留既有 2 条 Scenario 并准确新增 1 条 Scenario，链接指向 canonical 规格，`docs_check.py` 通过 | `aligned` |
| Delta-Spec: `im/task-graphs.md` (`corrected-delta`) | 完整保留既有 2 条 Scenario 并准确新增 `Agent 查询历史消息保留纯任务卡片消息`，与实现及测试一致 | `aligned` |
| Delta-Spec: `gateway/personal-agent.md` (`corrected-delta`) | 完整保留既有 Scenario，准确修订 `披露审核实际消费待发图片与可审阅文本附件` 与 `未关注的话题不进入 PA 的十分钟观察批`，与实现及测试一致 | `aligned` |

## 需求与设计覆盖摘要

- **统一中继门面 (`design.md` #1)**：`messaging.ts:dispatchMessageRelays` + `dispatchAgentMessageRelays` 统一承载 `POST /messages`、`publishAgent`、`persistLocalPublication`、`chat-streaming.message_completed` 与 `gateway.relayMessage`/`groupReply` 的事务内中继入队，并在提交后广播、唤醒 PA 与投递；打通双 Agent 私聊流式回复与群纯附件中继。
- **PA 观察与视图迁移 (`design.md` #2)**：`schema.sql` 与 `db.ts:231-239`（`messaging-pipeline-views-triggers-v1`）幂等刷新触发器与视图，排除 `running` 占位消息、放行主人关注群话题、清理死事件名、精准排除外部同事影子私聊且保留主人绑定飞书/微信 1:1 影子私聊；事务内 `publishEvent(frame, false)` 不提前唤醒 PA，提交出口统一调用 `wakePersonalEvent` / `wakePersonalForConversation`。
- **PA 纯主人私有域入站信任 (`design.md` #3)**：`personal-agent.ts:sourceFacts` 逐消息权威计算 `trusted_owner_only_agent_sender`（严格要求纯主人私有会话、非 stale 同主人 `owner_only` 助手、非 PA 自身、非 `representedBy`，且保持 `is_owner = false`）；节点侧 `isTrustedPersonalInput` 覆盖 `ingestAdmitted`、`admit`（含手工 `inbox(action="review")`）与 `drainConversationReviews`，外部/非信任附件三路径一致 fail-closed。
- **跨会话原生附件转发与统一上限 (`design.md` #4)**：`MAX_MESSAGE_ATTACHMENTS = 5` 集中定义于 `message-input.ts` 并替换全部 6 处硬编码；`publishAgent` 校权复制正文与 `attachments` 跨会话原生 URL 并通过无副作用只读 `normalizeExistingReferences` 保证同 `operationId` 重试幂等；`personal-actions.ts:prepareChecked` 在 `patch` 模式下合并原卡片源码后再解码图片。
- **队列零队头阻塞、回执汇总、跨 owner 观察与 `resolve_target` (`design.md` #5)**：`canDeliverRelayToNode` 统一 `gateway.send` 与 `relayEligible` 准入并兜底表列回退；`reconcileMessageDeliveryStatus` 统一回执、取消与全员跳过后的消息状态收敛；`observerOwners` 恢复开启个人空间的跨 owner 公司协作观察；`resolve_target` 区分只读与 `create: true` 写创建并支持 PA 成员优先去歧义；`read_messages` 保留纯 `task_cards` 消息；`event-sources.ts` 消除重复广播。
- **L2 静态守卫 (`design.md` #6)**：`scripts/contract-inventory/im-invariants.ts` 已接入 `pnpm inventory:contracts`，拦截绕过统一写入门面的 `INSERT INTO messages`/`relay_tasks` 与硬编码附件上限。

## 历史问题闭环

| Issue ID | 问题描述 | 核验依据 | 状态 |
|---|---|---|---|
| `F1` | 3 份 delta-spec 相对链接导致 `docs_check.py` 报 `[BROKEN_LINK]` | `c7da00a4b` 修正 3 份 delta-spec 链接指向 canonical 规格，`python3 scripts/docs_check.py` 通过（256 sources, 75 routes） | `closed` |
| `F2` | 多 Agent 群部分回执后其余 relay 取消/跳过时 `messages.delivery_status` 卡在 `'pending'` | `c7da00a4b` 抽取 `reconcileMessageDeliveryStatus` 并在 `gateway.ts`/`collaboration.ts`/`relay-delivery.ts`/`messaging.ts` 统一调用，新增回归测试通过 | `closed` |
| `F3` | 缺服务端 `trusted_owner_only_agent_sender` 与批量审核 `drainConversationReviews` 回归测试 | `c7da00a4b` 在 `messaging-pipeline-unification.test.ts:309-339` 与 `pa-pure-owner-private-attachments.test.ts:146-163` 补齐并通过 | `closed` |
| `F4` | `chat-streaming.ts:message_completed` 未与 relay 入队同事务提交 | `c7da00a4b` 将 `message_completed` 包入 `transaction(this.db, ...)`（`publish=false` + `deferDelivery: true`），提交后统一广播/唤醒/投递 | `closed` |
| `F5` | `PersonalAssistant.screenshotReceipt()` 只读查询误传 `create: true` | `c7da00a4b` 将 `resolve(..., create = false)` 默认设为只读，仅 `send()` 显式传 `create = true` | `closed` |
| `F6` | 抽取共享 `canDeliverRelay` 助手并收口 `send()` 全员跳过状态 | `c7da00a4b` 抽取 `canDeliverRelayToNode` 并收口 `send()`；其参数回退回归由 `R2-F1` 闭环 | `closed` |
| `R2-F1` | `canDeliverRelayToNode` 未回退 `task.conversation_id`/`task.message_id` 导致 `relay-delivery.test.ts` 抛 `TypeError` | `17201070d` 为 `canDeliverRelayToNode` 增加字符串守卫与 `fallback` 并在 `messaging.ts:1102` 传入表列回退，`relay-delivery.test.ts` 与相关回归全部通过 | `closed` |

## 验证证据与环境限制

在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification` 独立验证：

| 命令 | 版本 | 结果 | 说明 |
|---|---|---|---|
| `pnpm build` & `pnpm typecheck` | `c7da00a4b` + `@nano/im-server` at `17201070d` | 通过（exit 0） | 全仓 8/8 workspace 包及最新 `im-server` 补丁构建与类型检查通过 |
| `pnpm inventory:contracts` | `17201070d` | 通过（exit 0） | `imInvariantErrors: []`，全部契约检查通过 |
| `python3 scripts/docs_check.py` | `17201070d` | 通过（exit 0） | `256 maintained Markdown sources, 75 required routes` |
| `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --base-ref origin/develop` | `17201070d` | 通过（exit 0） | `32 changed file(s) verified against origin/develop` |
| `pnpm exec vitest run apps/im-server/tests/relay-delivery.test.ts apps/im-server/tests/messaging-pipeline-unification.test.ts apps/im-server/tests/e2e/relay-recovery.test.ts packages/personal-assistant/tests/pa-pure-owner-private-attachments.test.ts` | `17201070d` | 通过（4/4 files, 13/13 tests, exit 0） | `R2-F1` 与全部核心回归用例全绿 |
| 全量 `apps/im-server/tests/` + `packages/personal-assistant/tests/` | `c7da00a4b`（其余 185 files）+ `107fdb9d4`（`node-rpc-release.test.ts` 独立跑）+ `17201070d`（`relay-delivery.test.ts`） | 187/187 可运行后端测试文件通过 | 3 个依赖前端源码的 `*-http-contract.test.ts`（`control/identity/settings`）因本 worktree 未安装 `src/IM/frontend/node_modules` 缺 `zustand` 未在本地运行（属环境限制，交由远端完整 CI 覆盖） |

## Findings

无存活问题。

## 流程收口

- **受审版本**: `17201070ddf042511f5ccb4d879824ae73593e80`
- **最终结论**: `Approved`
- **开放问题**: 无
