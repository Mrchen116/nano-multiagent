# Delta Spec: im/gateway-relay

> Target: `docs/specs/im/gateway-relay.md`

## MODIFIED Requirements

### Requirement: 消息中继与流式回复幂等,投递回执推进状态

以下消息及显式投递的幂等、回执规则继续适用。Global Inbox 的 `accepted` 仅确认节点持久接纳并停止相同输入重投，不推进用户可见已送达；`sent` 和 `read` 分别依据[逐人回执](../../../../specs/im/conversations-messages.md#requirement-真人发送的普通聊天消息提供逐人回执)的模型送达与读取事实推进，不能把 transport ACK 当作模型接收。global 入站 recipient 的 completed 仅表示已持久交给 Inbox，不代表主 Agent 已阅读或完成工作；无模型运行期间的预建回复气泡，后续发言是显式发送的独立消息。工作进展见 [agent-work](../../../../specs/im/agent-work.md)。

同一消息以相同 `idempotency_key` 重复中继时,IM 复用同一 relay 任务,**不产生重复消息/重复投递**。同一 Agent 流式回复增量以稳定 `idempotency_key` 重传时,IM 只追加和发布一次,因此 Gateway 在 ACK 丢失后重连补发不会使用户看到重复正文。Gateway 上行 `node.delivery_receipt` 按该消息全部未取消中继任务的汇总回执状态推进 `messages.delivery_status`, 并回流到前端可见的消息投递状态。所有终态聊天消息（普通发送、Agent 显式发布、PA 审核提交与 Single-Thread 流式完成）经由统一事务内投递分发逻辑生成中继任务。

#### Scenario: 重复 idempotency_key 不产生第二条中继
- **GIVEN** 一条消息已用某 `idempotency_key` 中继过
- **WHEN** 同一消息以同一 `idempotency_key` 再次中继
- **THEN** 复用同一中继任务(不新建),终端用户侧不出现重复消息

#### Scenario: 重传同一流式回复增量只显示一次
- **GIVEN** IM 已将某 Agent `message_delta` 以稳定 `idempotency_key` 追加到一条 running 回复
- **WHEN** Gateway 因 ACK 丢失或重连再次发送同一增量
- **THEN** IM 返回成功确认，但不再次追加正文，也不向用户流发布第二条相同 delta

#### Scenario: 投递回执推进消息投递状态
- **WHEN** Gateway 上行该消息的 `node.delivery_receipt`(先 `sent` 后 `completed`，或 Global Agent 上行 `accepted`/`sent`)
- **THEN** 当该消息全部未取消中继任务均已收到回执且无失败时，`messages.delivery_status` 推进至 `completed`；前端读取/事件流可见终态

#### Scenario: 多节点群独立投递
- **GIVEN** 群内 Agent 分属多个 Gateway，其中一台离线
- **WHEN** 不同真人成员按既有触发规则交办工作
- **THEN** 每个目标 Agent 收到真实发送者的输入，在线节点继续交付；离线目标显示真实未完成状态，不阻断其他目标。

#### Scenario: 双 Agent 私聊中流式回复与按会话 ID 回复均可靠中继
- **GIVEN** 两个允许协作的 Agent（含 Global Agent、Single-Thread Agent 或 PA）处于同一私聊会话
- **WHEN** 任一方通过 `conversation_id` 显式发送或通过流式 `message_completed` 完成回复
- **THEN** 服务端在统一事务内分发入口为对端活跃 Agent 生成 `relay_tasks`（携带完整话题元数据），不因目标寻址方式或流式路径而静默丢弃

#### Scenario: 群聊纯附件 Agent 消息正常中继
- **GIVEN** 群聊中存在多个活跃 Agent
- **WHEN** 其中一个 Agent 发送正文为空但包含结构化附件的终态消息
- **THEN** 其他符合协作与话题规则的群内 Agent 正常收到该中继消息

#### Scenario: 多 Agent 群回执按全员任务终态汇总消息投递状态
- **GIVEN** 一条群聊消息生成了多个目标 Agent 的中继任务
- **WHEN** 部分节点先返回 `accepted` / `sent` / `completed`，或任一节点返回 `failed`
- **THEN** 只要仍有未取消任务未收到任何回执（`receipt_status IS NULL`），消息保持 `pending`；当全部未取消任务均收到回执时，若存在 `failed` 则落 `failed`（且不被后续其他节点的 `sent`/`completed` 覆写），否则落 `completed`

#### Scenario: 协作范围收紧不造成节点投递队列永久队头阻塞
- **GIVEN** 某节点队列中存在因 Agent 协作范围收紧或权限撤回而不可再投递的 `queued` 中继任务（含已保留只读观察的 `task_context` 任务）
- **WHEN** `RelayDelivery.drain` 扫描并尝试投递该节点队列
- **THEN** 投递准入与发送检查保持同一口径；不可投递任务自动取消结算并继续投递后续合法任务，不永久阻塞同一节点的其他消息
