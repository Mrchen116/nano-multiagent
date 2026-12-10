# refactor-919: 收口消息投递与 PA 观察管线并根治同源基础链路缺陷

## Relations

- Depends on: bugfix-918
- Blocks: feat-920
- Related: bugfix-914

## 原始诉求

> 0e839967-0ec2-4e08-b5d9-aa16733093ea 你看这个session，为啥agent之间互发消息这么基础的能力都没打通，现在是否还有其他类似的基础问题，应该怎么避免？是否能做形式化验证来保证这些基础链路全打通，X上potato的观点，我不确定我们是否适用
>
> 我想继续往下，告诉我你的完整计划。不是非要做形式化，只是说，我希望学习下potato的这个方法论，根治问题。但不用完全照做
>
> Phase 1（收口代码 + 修全本次审计的基础问题 + 2 条静态检查）和 Phase 2（fast-check 参考模型测试 + E2E 必保活 + 清理 mock 模板）拆成 2 个连续的 Full change unit。我同意。上一个pr已经merge完了。你来推进吧，两个unit在一个pr做。pr提交后给我审核。
>
> @[Quote] 你觉得应该怎么样
> （引用：主人自己的 owner_only Global Agent（如健康助手）往 PA 发结构化附件（文件/图片），目前 PA 节点侧会 fail-closed 拒收——你期望的是像出站 preparePureOwnerPrivate 一样默认信任直通，还是仍然要走某种独立内容审阅？）

## 澄清记录

- Q1: 主人自己的 `owner_only` Global Agent 往 PA 发结构化附件（文件/图片）应默认信任直通还是继续走独立内容审阅？
  A: 用户征求 Agent 建议并授权按最优工程方案推进。采纳与出站 `preparePureOwnerPrivate` 对称的信任边界：在纯主人私有域会话（`isPureOwnerPrivateConversation`，仅含主人与同主人 `owner_only` 助手，不含任何外部成员或 `team`/`project` 助手）中，由服务端逐消息权威核验发送者为当前有效且同主人的 `owner_only` 助手时，该助手发往 PA 的消息（含结构化附件与正文）默认信任直通，同时严格保持 `is_owner = false`（不赋予主人委托授权或 `/stop`、`/new` 控制权）；非纯主人私有域（外部同事、外部群、或同主人 `team`/`project` 助手，以及曾发消息但后续被移出的非 `owner_only` 发送者）发往 PA 的非主人附件在自动入站、批量审核与手工 `inbox(action="review")` 三条路径一致保持 fail-closed。
- Q2: 拆分方式与交付节奏？
  A: 拆为两个连续 Full change unit（`refactor-919` 负责代码收口、基础链路根治与静态检查；`feat-920` 负责 `fast-check` 参考模型测试、E2E 必保活与清理 mock 模板），在 `bugfix-918` 合入后的 `origin/develop` 基线上通过同一个 PR 交付审核。

## 现状痛点

围绕会话 `0e839967` 的全矩阵只读审计显示，`bugfix-918` 仅局部修补了 `publishAgent` 的直聊中继和 `personal-actions` 的正文附件落库，系统底层仍存在以下同源结构性缺陷：

1. **消息提交与中继路径严重分裂**：`messaging.ts:send`、`messaging.ts:publishAgent`、`personal-actions.ts:persistLocalPublication`、`chat-streaming.ts:message_completed` 各自手写中继入队与附件处理逻辑，并存在 `messaging.ts:enqueueRelays` 与 `gateway.ts:relayMessage` 两套平行 `INSERT INTO relay_tasks` 实现：
   - **Single-Thread Agent 双 Agent 私聊回传黑洞**：`chat-streaming.ts:131` 在 `message_completed` 时只调用 `ports.groupReply(m.id)`，遇到 `direct` 会话直接返回，导致 Single-Thread Agent 在双 Agent 私聊中的回复永远不会中继给对方 Agent（含 PA 与其他 Global/Single-Thread Agent）。
   - **群聊纯附件消息被静默吞掉**：`gateway.ts:1080` 的 `groupReply` 判空未检查 `m.attachments.length`。
   - **`publishAgent` 事务外中继与附件转发断层**：`publishAgent` 在事务外调用 `relayMessage`；`publicationAttachments` 拒绝跨会话原生附件 URL，导致 Global Agent 及 PA 发往主人私聊无法跨会话转发原生 IM 附件；同时 `publishAgent` 未对 `p.text` 执行 `validateReferences`。
   - **附件数量上限多处硬编码分裂**：`personal-actions.ts:102, 273`、`messaging.ts:648, 680, 831`、`message-records.ts:147` 各自硬编码 `5`；PA 交互卡片 `patch` 含原有图片时在 `prepareChecked` 漏解码原图导致 `409 attachment_content_review_unavailable`。
2. **PA 观察触发器与流式消息/群话题/事务唤醒冲突**：
   - `schema.sql:582-608` 的 `personal_observation_event` 未过滤 `delivery_status = 'running'`：Single-Thread Agent `turn_start` 立刻唤醒 PA，导致 observer PA 永久丢弃后续 `message.completed` 正文，participant PA 在 `groupReply` 到达时抛出 `Relay input identity conflict` 并反复重试。
   - `personal_observation_event` 群话题仅查 `agent:<pa>` 关注记录，盲掉主人在 PA 旁观群话题中的发言/回复；同时监听了从未写入 `conversation_events` 的死事件类型 `conversation.membership_changed` / `task_graph.changed`。
   - `publishEvent` 在 `publish === false`（未提交事务内）提前唤醒 PA；而 `source.revoked` 和任务权限撤销未在事务提交后触发 PA 唤醒。
3. **PA 入站附件与权限/队列状态机不对称**：
   - `global-agent.ts` 对所有非主人 participant 消息的附件一刀切 `failAttachmentInput`，连同主人 `owner_only` 私有助手在纯私有私聊里发回给 PA 的附件也被拒收；而手工 `inbox(action="review")` 路径又漏掉该检查形成绕过。
   - `RelayDelivery.drain` 存在永久队头阻塞：`team` PA 切 `owner_only` 后若残留外部群的 observer `task_context` relay，`relayEligible` 返回 `true` 而 `gateway.send` 拒绝并直接 `break`，卡死该节点投递队列。
   - `conversation-access.ts:observerOwners` 要求跨 owner 双 Agent 私聊的参与者 `space_id === 'company:default'`，开启 `personal_space_enabled` 后双方主人均无法观察跨 owner 双 Agent 私聊。
   - `owner_direct_agent_messages` 视图在 `m.sender_source_id IS NULL` 分支漏判外部同事影子私聊（且 `db.ts:124-146` 的历史迁移会覆写视图），导致主人在 Web IM 向外部同事影子私聊发消息被误判为 `owner_direct = true`。
   - 其他已核实基础缺口：`work.ts` PA `resolve_target` 在读查询中附带 `create=true` 写副作用且在 owner-DM 与 PA-DM 并存时因歧义返回 `null`；`resolveTarget` 未阻止自聊且未包事务会留孤儿会话；`work.ts` `read_messages` 丢弃纯任务卡片消息；`event-sources.ts` 重复广播 `message.created`；`gateway.ts` 多 Agent 群回执单边覆盖 `messages.delivery_status`。

## 目标状态

1. **统一消息提交与投递脊柱**：将 IM 服务端的消息中继入队收口为唯一事务内分发门面，统一处理直聊、群聊、话题、纯附件消息与联系人屏蔽，消除双套 `relay_tasks` 写入实现与分叉分支。
2. **打通基础通信 6 条不变量**：双向可达性（含 Single-Thread 流式回复与 Global/PA 工具发送）、附件往返与跨会话转发一致性、流式终态不污染 PA Inbox、权限与观察唯一真源、投递队列零永久队头阻塞、以及静态门禁守住单一写入口与统一附件常量。
3. **建立 L2 静态守卫**：在 `scripts/contract-inventory` 中自动拦截绕过统一门面直接 `INSERT INTO messages` / `INSERT INTO relay_tasks` 的新增代码，以及新增硬编码附件上限。

## 用户侧验收标准（不变性）

现有用户与 Agent 的核心聊天、群聊、PA 观察、披露审核和权限隔离体验保持一致，并在以下基础链路中彻底消除静默吞消息、附件断层与状态卡死：

### Requirement: 任意允许通信的双方（人、Global Agent、Single-Thread Agent、PA）双向收发可靠可达

#### Scenario: Global Agent 或 PA 与 Single-Thread Agent 私聊双向互通
- **GIVEN** 同主人（或允许协作的跨主人）环境下，PA 或 Global Agent 与一个 `single_thread` Agent 建立私聊
- **WHEN** 发起方向 `single_thread` Agent 发送私聊消息，且 `single_thread` Agent 通过正常流式回复完成应答
- **THEN** 发起方（Global Agent 或 PA）通过统一中继可靠收到该完整回复（无主人 PA 参与私聊不重复产生冗余观察事件），不丢正文、不卡等待

#### Scenario: 群聊中 Agent 发送纯附件消息仍可唤醒其他 Agent
- **GIVEN** 一个包含多个 Agent 的群聊
- **WHEN** 其中一个 Agent 发送仅含附件、正文为空的消息
- **THEN** 群内其他符合投递条件的 Agent 可正常收到中继消息与结构化附件

#### Scenario: PA 在流式回复场景中不丢失正文且不触发身份冲突
- **GIVEN** PA 作为旁观者（observer）或群成员（participant）处于含 `single_thread` Agent 的会话
- **WHEN** `single_thread` Agent 发起流式回复（先 `running` 占位再 `completed` 终态）
- **THEN** PA 仅在终态收到完整回复正文；作为旁观者不丢失正文，作为群成员不发生 `Relay input identity conflict`

#### Scenario: PA 旁观主人参与的群话题时可正常接收更新
- **WHEN** 主人在 PA 旁观（且未排除）的群聊话题中发言、被 @ 或收到该话题的后续回复
- **THEN** PA 及时收到对应观察更新，不因 PA 未单独关注该话题而被静默忽略；主人未关注且未涉及 PA 的群话题仍不打扰观察批

### Requirement: 附件转发、下载与纯主人私有域入站保持对称且不削弱对外安全边界

#### Scenario: 纯主人私有域中 `owner_only` 助手发往 PA 的消息与结构化附件可正常接收与下载
- **GIVEN** 主人名下的 `owner_only` 助手与 PA 在纯主人私有会话中协作
- **WHEN** 该 `owner_only` 助手向 PA 发送正文或文件/图片附件
- **THEN** 服务端逐消息核实会话为纯主人私有且发送者为同主人 `owner_only` 助手，PA 正常接收入站消息并获得可用 `attachment_id` 完成下载，同时该消息仍保持非主人身份（不可触发主人委托授权或控制指令）

#### Scenario: 非纯主人私有域或历史非私有发送者入站附件维持 fail-closed 且不可通过手工重审绕过
- **GIVEN** 外部同事、外部群、`team`/`project` 助手（含发送消息后被移出私密群的历史发送者）向 PA 参与的会话发送带结构化附件的消息
- **WHEN** 消息进入自动输入审核、批量审核或 PA 手工调用 `inbox(action="review")` 重试
- **THEN** 三条路径一致保持 fail-closed 拒收，不出现手工重审或成员变动绕过附件限制的缺口

#### Scenario: Global Agent 与 PA 向主人私聊可跨会话转发有权访问的原生 IM 附件
- **GIVEN** Global Agent 或 PA 有权读取源会话中的原生 IM 附件
- **WHEN** 其向有权写入的目标会话（含 PA 向主人私聊）转发该原生附件 URL（含相同 `operationId` 重试）
- **THEN** 服务端自动校权并复制到目标会话且写入结构化附件列表，重试幂等返回同一消息不误报 409，接收方可正常读取并下载相同字节内容

#### Scenario: PA 局部 patch 含已有图片的交互卡片成功提交
- **GIVEN** 目标会话中已存在包含光栅图片的交互卡片
- **WHEN** PA 使用 `patch` 模式更新该卡片文字并提交审核
- **THEN** 既有图片快照被完整纳入核验，不再误报 `409 attachment_content_review_unavailable`

### Requirement: 权限判定、观察视角与投递队列在范围切换后保持一致且永不卡死

#### Scenario: 协作范围切换后节点投递队列不发生队头阻塞
- **GIVEN** 某 `team` PA 在外部群存在未消费的 `task_context` 中继，随后切换为 `owner_only`
- **WHEN** 同一节点上后续产生新的合法消息投递
- **THEN** 不可再投递的旧任务被妥善取消结算，新消息正常按时送达，不卡死整个节点投递队列

#### Scenario: 个人空间用户的跨 owner 双 Agent 私聊可被双方主人观察
- **GIVEN** 两位开启个人空间的公司成员各自的 `team` Agent 在 `company:default` 建立双 Agent 私聊
- **WHEN** 双方主人查询聊天列表、打开历史或接收实时事件
- **THEN** 双方主人均可只读观察该协作私聊

#### Scenario: 主人在 Web IM 向外部同事影子私聊发言不被误判为 `owner_direct`，本人绑定影子私聊保持不变
- **GIVEN** 外部渠道（如飞书/微信）同时存在主人本人的 1:1 影子私聊与外部同事的影子私聊
- **WHEN** 主人经 Web IM 分别向两类影子私聊发送消息
- **THEN** 本人绑定的 1:1 影子私聊继续保留 `owner_direct` 逐人回执与 `owner_only` 可达性；外部同事影子私聊不被误判为 `owner_direct`，不绕过私有范围隔离

#### Scenario: 既有正常消息、PA 首次建私聊、任务卡片查询与多 Agent 群回执保持准确
- **WHEN** PA 首次向同主人助手或同事发私聊、节点查询仅含任务卡片的消息、外部事件源通知失败、或多 Agent 群中部分节点先返回回执
- **THEN** PA 读查询不产生建会话副作用而写发送仍能自动建私聊且在 owner-DM 与 PA-DM 并存时正确命中 PA 私聊；`read_messages` 返回纯任务卡片消息；通知只广播一次；群消息 `delivery_status` 依据全员未取消 relay 的回执终态汇总而不被单个节点回执误覆盖或使 Global Agent 永久停留 `pending`

## 影响范围

- `apps/im-server/src/`: `messaging.ts`、`message-records.ts`、`message-input.ts`、`gateway.ts`、`chat-streaming.ts`、`personal-actions.ts`、`personal-agent.ts`、`schema.sql`、`db.ts`、`conversation-access.ts`、`relay-delivery.ts`、`task-context-access.ts`、`work.ts`、`event-sources.ts`、`collaboration.ts`
- `packages/personal-assistant/src/`: `global-agent.ts`、`personal-assistant.ts`
- `scripts/contract-inventory/`: 新增 IM 写入门面与附件上限常量静态检查规则
- `docs/specs/`: `im/gateway-relay.md`、`im/conversations-messages.md`、`im/personal-agent.md`、`im/task-graphs.md`、`gateway/personal-agent.md`

## 迁移与回滚策略

- **数据与 Schema 迁移**：`schema.sql` 中的触发器与视图在 `db.ts` 历史迁移之后通过显式幂等重建迁移（`DROP TRIGGER/VIEW IF EXISTS` + `CREATE ...`）自动刷新，不会被旧迁移覆盖，不改变任何表列结构，对存量 SQLite 数据库零破坏性迁移，无需一次性部署提示词。
- **行为不变保证**：所有改动严格保持既有 HTTP/WS 协议字段向后兼容，并通过既有全量 `apps/im-server`、`packages/personal-assistant`、`scripts/contract-inventory` 套件回归验证。
- **回滚策略**：纯服务端与节点逻辑收口，无不可逆数据变更，可直接按 Git revert 回滚。
