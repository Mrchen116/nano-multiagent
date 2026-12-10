# bugfix-918: 修复 PA 正文转发原生附件缺失结构化附件条目与双 Agent 私聊按会话 ID 回复不触发中继

## Relations

- Related: `bugfix-914-pa-disclosure-review-context-and-images`、`feat-902`

## 原始报告

- 用户原话：
  - 「家庭助手这个事情为啥断了，哪里的问题？PA的问题还是健康助手的问题」（附 Crewden 截图：与「家庭健康助手」私聊，11:25 收到 PA 转发提示、11:38 用户回复确认归档、任务创建后一直停在等待中）
  - 「立刻彻底修复」

## 现象 / 复现

1. **PA 正文 Markdown 链接转发原生 IM 附件后，接收方 Agent 看不到可下载附件入口**：
   - 2026-12-10 11:25 / 11:31（`+09:00`），`personal-agent`（PA）按系统提示词在双 Agent 私聊 `c_bn8sop` 中通过正文 Markdown 链接转发了来自微信影子会话 `c_3t3r1y` 的 6 张图片与 2 份聊天记录 ZIP（消息 `ac09ac7b`、`42f1382d`）。
   - IM 服务端确实将这 8 个文件复制到 `c_bn8sop` 的 `message_images`（`storage_name='pa-...'`）并把正文链接重写为 `/im/v1/conversations/c_bn8sop/attachments/<new_id>`，但两条消息的 `attachments_json` 均为空数组 `[]`。
   - 11:38 `family-health-assistant` 调用 `read_messages(target="c_bn8sop")` 与 `inbox(action="read")` 时，只看到正文纯文本中的相对路径，没有任何结构化 `attachment` 块与 `attachment_id`（`a_xxxxxx`），因此无法调用 `download_attachment(attachment_id)`，只能把任务 `tg_1a74a568` 设为 `waiting` 并到 `c_bn8sop` 向 PA 请求补发实际附件。
2. **双 Agent 私聊中，对方 Agent 按 `conversation_id` 回复后，PA / 对端 Agent 永远收不到中继**：
   - 11:38:59，`family-health-assistant` 调用 `send_message(target="c_bn8sop", reply_to_message_id="c6863fe2", ...)` 发送消息 `7200d3e7` 请求 PA 补发附件。
   - 消息成功落盘，`c_bn8sop` 中 PA（`u_pyclgrtz`）的 `unread_count` 变为 1，但 `relay_tasks` 与 `pa_source_events` 对消息 `7200d3e7` 均为 0 条；PA 后续在 11:51、12:00 心跳 `inbox(action="check")` 均返回 `sources: []`，以为转发已完成，整条任务链彻底死锁。

## 根因

### 缺陷 1：PA `persistLocalPublication` 仅把显式 `payload.attachments` 落入 `attachments_json`，遗漏正文中提取并复制的原生 IM 附件

- **代码定位**：`apps/im-server/src/personal-actions.ts`（`attachments()` L101-156、`persistLocalPublication()` L388-425，经 `fc31e61d2` 重构保留原逻辑）。
- **为什么会进来**：
  - PA 的系统提示词（`packages/dsh-integration/src/personal-security.ts:638`）明确规定转发已有原生 IM 附件时将其 Markdown 资源链接放入 `text`，而非受 5 个上限约束的 `attachments` 参数；`bugfix-914` 也明确支持正文 Markdown 链接单条最多转发 9 张图片。
  - `personal-actions.ts::attachments()` 确实用正则从 `content + interactive.source` 提取所有 `/im/v1/conversations/<cid>/(images|attachments)/<id>` 链接、完成快照与内容审核并在 `persistLocalPublication()` 中复制到目标会话 `message_images`、重写 URL，但第 407 行传给 `messaging.insertMessage` 的附件数组只写了 `payload.attachments.map(...)`，没有把正文中被复制并重写的资源同步并入 `messages.attachments_json`。
  - 接收方 Agent 的 `inbox.ts:933-944`、`work.ts:608` 与 `tool-references.ts:500-529` 统一只从结构化 `message.attachments` 生成 `attachment` 块和短 `attachment_id`，而 `download_attachment(attachment_id)`（`global-agent.ts:1616-1629`）只接受该短 ID，导致正文转发的文件在 Agent 侧完全不可下载。
- **原始设计意图与必须保住的不变量**：
  - 必须保留 `personal-actions.ts` 的审核快照完整性（`validate()` 仍只校验冻结的 `payload.attachments` 与 `attachment_snapshots`，不改变 `payload_digest` 或引入 5 个上限阻断 `bugfix-914` 的 6–9 图转发）。
  - 仅在 `persistLocalPublication()` 落库时，把显式 `payload.attachments`（保持原顺序）与 `payload.content` 中实际引用且已完成复制的 `snapshots` 去重合并为 `deliveredAttachments` 写入 `messages.attachments_json`。
  - **仅出现在 `interactive.source` 中、未出现在 `payload.content` 或 `payload.attachments` 的交互卡片内嵌图片**不额外拼进 `message.attachments`，避免交互卡片资源重复显示为独立附件。

### 缺陷 2：`Messaging.publishAgent` 仅在 `targetKind === "agent_id"` 时调用 `relayMessage`，按 `conversation_id` 回复 1:1 Agent 私聊直接漏中继

- **代码定位**：`apps/im-server/src/messaging.ts`（`publishAgent()` L747-776，由 `39f159d9f` 迁入）。
- **为什么会进来**：
  - 当 Agent A 首次用 `send_message(target="agent_B")` 发起私聊时，`targetKind === "agent_id"`，命中 L772 的 `this.ctx.gateway.relayMessage(m, target, ...)`。
  - 当 Agent B 收到消息后，其 `inbox` / `read_messages` 提供的回复目标是会话 ID（如 `target="c_bn8sop"`）；Agent B 按该 `target` 回复时，`publishAgent` 算出 `targetKind = "conversation_id"`，跳过 L772；紧接着 L776 调用的 `groupReply(m.id)`（`apps/im-server/src/gateway.ts:1078`）因 `c?.type !== "group"` 直接返回。
  - 同时，对于双 Agent 私聊（如 `PA <-> 健康助手`），主人不是会话成员，`personal_observation_event`（`schema.sql:582-608`）按设计只服务于主人参与会话的观察（非主人参与的 PA 私聊如同事/Agent 私聊均通过 `relay_tasks` 投递，避免双路重复投递与字段不对称风险），因此一旦 `publishAgent` 漏掉 `relayMessage`，对端 PA / Agent 就彻底失联。
- **原始设计意图与必须保住的不变量**：
  - 无论 Agent 调用 `send_message` 时传入的是 `agent_id`、`user:<agent_user_id>` 还是已存在的 `conversation_id`，只要目标会话是 `direct` 且存在其他非 stale Agent 成员（`peerAgentId !== agentId`），都必须通过 `this.ctx.gateway.relayMessage(m, target, \`agent-dm:${m.id}:${peerAgentId}\`)` 走完整权控与幂等中继。
  - 继续通过 `relayMessage` 强制校验对端 `lifecycle`、`agentAvailable`、`canActorAccess`、`chatAllowed`（保护 `owner_only` 边界）以及 `personal && !this.ctx.personal!.messageAllowed(personal, m)`（保护 PA 排除会话与联系人屏蔽边界），不绕过任何既有安全闸门，也不改动 `personal_observation_event` 触发器以免引入同事/Agent 私聊双路重复投递。
  - 不对发送者自身（`peerAgentId === agentId`）、人机 1:1 私聊中的人类成员或群聊（仍由 `groupReply` 处理）产生多余 relay。

## 契约增量说明

`no spec delta`：本次修复恢复现有规范已声明的两项基础能力——PA 转发的原生 IM 附件可被接收方打开/下载，以及双 Agent 私聊双向正常送达——不新增或变更跨端协议字段及产品边界，不修改 `docs/specs/`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与回归审查 | 两处修复是否完整覆盖 PA 经审转发（含 6 图与 ZIP）、纯主人私有域转发、交互卡片内嵌图不污染附件，以及双 Agent / Agent-to-PA 私聊按 `conversation_id` 双向中继与既有权限/屏蔽/去重不变量？ | `change-code-review` | 独立代码审查核对最终 diff、`apps/im-server` 与 `packages/personal-assistant` 针对性回归测试及本地构建/门禁检查 |

## 修复

1. **PA 正文转发原生附件同步落入 `messages.attachments_json`**：
   - 修改 `apps/im-server/src/personal-actions.ts` 的 `persistLocalPublication()`：在完成 `snapshots` 复制至目标会话 `message_images` 并构造 `copies` 映射后，先保留显式传入的 `payload.attachments`（按原序重写 URL），再把 `payload.content` 正文中实际引用且已复制的 `snapshots` 去重追加进 `deliveredAttachments` 传入 `messaging.insertMessage(...)`。
   - 仅出现在 `payload.interactive.source` 中的卡片内嵌图片不会被加入 `deliveredAttachments`；审核阶段 `validate()` 与 `payload_digest` 保持不变，6–9 图经审转发与纯主人私有域转发两条路径均统一受益。
2. **双 Agent 私聊按 `conversation_id` 回复补齐直聊中继**：
   - 修改 `apps/im-server/src/messaging.ts` 的 `publishAgent()`：将原仅检查 `targetKind === "agent_id"` 的分支扩展为检查目标会话 `chat.type === "direct"`，遍历会话中除发送者自身外的其他非 stale Agent 成员，统一调用 `this.ctx.gateway.relayMessage(m, target, \`agent-dm:${m.id}:${peerAgentId}\`, threadRelayMetadata(db, m.id, peerAgentId))`，同时保留直聊话题回复所需的 `thread_root_message_id` 与线程上下文元数据。
   - 复用 `relayMessage` 既有权限/生命周期/协作范围/`personal.messageAllowed` 过滤与幂等键，同时不改动 `personal_observation_event` 触发器，避免给非主人参与的 PA 私聊引入双路重复投递。
3. **回归测试**：
   - 新增 `apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts`，修前复现两项故障（6 图正文转发 `attachments` 长度为 0；健康助手按 `conversation_id` 回复 PA 时 `relay_tasks` 数为 0），修后完整验证 6 图/ZIP 经审转发、`work.query` 读取结构化附件、显式与正文重复链接去重、纯主人私有域转发、交互卡片内嵌图不污染附件，以及 Agent-to-PA / Agent-to-Agent 按 `conversation_id` 中继与排除会话/非 Agent 私聊边界。

Platform-Parity-Exempt: 本次修复仅调整 `apps/im-server` 落库结构化附件补齐与双 Agent 直聊中继逻辑，未新增或修改共享契约字段、事件类型及任何客户端渲染/交互逻辑。

## 验证

- 针对性回归（6 套件 57 用例）：`pnpm exec vitest run apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts apps/im-server/tests/personal-disclosure.test.ts apps/im-server/tests/personal-images.test.ts apps/im-server/tests/personal-agent.test.ts apps/im-server/tests/agent-privacy-groups-and-pa.test.ts apps/im-server/tests/pa-disclosure-and-unreadable-attachments.test.ts` → 57/57 通过。
- 整仓构建与契约门禁：`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`./scripts/docs-check` 全部通过。
- 扩展回归：`apps/im-server/tests` 全部 130 个后端套件 665/665 通过（仅 3 个依赖未安装前端 `node_modules` 的前端合同套件跳过）；`packages/personal-assistant/tests/{inbox,tool-references,global-agent}.test.ts` 99/99 通过。
- 独立代码审查与收口详见 [review.md](review.md)。
