# IM - Gateway Relay Specification

> 对齐: feat-1252
> 上级: [IM Specification](spec.md)

## Purpose

IM 与 Gateway 之间 WebSocket、中继任务、离线边界、后台通知、自进化通知归因、liveness 看门狗和授权决策持久化的契约。

## Requirements

### Requirement: Gateway 经 /im/ws/gateway 持久双向连接，协议帧契约稳定

Node Gateway 主动向 IM 建立 `/im/ws/gateway` 持久连接，用于实时消息、回执、必要控制与小体积权威元数据。工作记录批量补传使用独立、按节点授权的同步入口；补传失败不阻断实时沟通。既有上行 `agent.config.boundary` 仍仅在配置边界 durable insert 成功后返回 success ACK。非法、不支持或持久化失败的帧返回稳定错误信封，不静默丢弃或崩连接。

#### Scenario: 非 JSON 帧返回 invalid_message 错误信封
- **WHEN** Gateway 经 `/im/ws/gateway` 发非 JSON 文本
- **THEN** 收到稳定 `invalid_message` 错误信封。

#### Scenario: 不支持的消息类型返回 unsupported_message_type
- **WHEN** Gateway 发 `{type:"unknown.type", payload:{}}`
- **THEN** 收到稳定 `unsupported_message_type` 错误信封。

#### Scenario: 配置边界保留 durable ACK 与必要顺序
- **WHEN** Gateway 上行 `agent.config.boundary`
- **THEN** ACK 表示 IM 已完成 durable insert 或幂等命中；同一配置边界及相关操作的因果顺序保持，不因历史工作记录补传而等待。

#### Scenario: 工作记录同步失败不拆实时连接
- **GIVEN** 实时通路仍可用
- **WHEN** 节点工作记录同步请求失败或超时
- **THEN** 消息、回执、停止与权限响应仍可通过实时连接，历史记录可以稍后恢复。

### Requirement: Gateway 上报实际配置边界并在 durable ACK 后完成投递

本条按 conversation/首条用户消息定位的配置边界及 Scenario 适用于 `single_thread`。global 的实际配置应用事实随主工作轮次经工作记录同步，作用域和持久回看见 [agent-work](agent-work.md)；不为全局主上下文构造聊天锚点。

Gateway 经 `/im/ws/gateway` 上行 `agent.config.boundary`，将某聊天真正采用新运行配置的事实关联到首条用户消息。IM 校验当前已注册 node 与 Agent profile 的管理归属一致、该 Agent 是聊天成员且锚点消息属于该聊天，幂等持久化成功后才返回 success ACK；持久化或关联校验失败返回稳定 error ACK。重复上报同一边界复用既有条目，不产生重复时间线项。

#### Scenario: 配置边界持久化后返回成功 ACK
- **GIVEN** Gateway 当前已注册，node 与 Agent profile 的管理归属一致、该 Agent 是聊天成员且锚点消息属于该聊天
- **WHEN** Gateway 上行一条新的 `agent.config.boundary`
- **THEN** IM 持久化唯一配置边界后返回 success ACK
- **AND** 当前聊天成员的历史读取与用户事件流最终可见该边界；未参与聊天的 Agent 管理者不因此取得读取资格

#### Scenario: 重复上报复用同一边界
- **GIVEN** 某配置边界已持久化但 Gateway 未收到 ACK
- **WHEN** Gateway 以相同幂等身份重发
- **THEN** IM 返回同一成功结果，时间线不新增第二条边界

#### Scenario: 归属或持久化失败不返回成功 ACK
- **WHEN** node／profile 管理归属、Agent 聊天成员关系或锚点关联不一致，或 IM 无法持久化边界
- **THEN** IM 返回稳定 error ACK，不把该边界发布给浏览器

#### Scenario: 跨管理归属群上报配置边界
- **GIVEN** C 管理的 Agent 与 A 同在 A 创建的群
- **WHEN** C 的已注册 Gateway 上报该 Agent 新采用配置的边界
- **THEN** 群成员看到正确边界，不因 conversation owner 与 node owner 不同被拒；未在群内的 Agent 或错误节点仍被拒。

### Requirement: 消息中继与流式回复幂等,投递回执推进状态

以下消息及显式投递的幂等、回执规则继续适用。 Global Inbox 与话题直接委派直答路径的 `accepted` 仅确认节点持久接纳并停止相同输入重投，不推进用户可见已送达；`sent` 和 `read` 分别依据[逐人回执](conversations-messages.md#requirement-真人发送的普通聊天消息提供逐人回执)的模型送达与读取事实推进（覆盖 DSH 主会话、External CLI 主引擎、话题直接委派直答 worker 与 SingleThread 群聊），不能把 transport ACK、入队或回复完成本身当作模型接收，也不得在话题直答中跳过 `sent`/`read` 直接 `completed`。global 入站 recipient 的 completed 仅表示已持久交给 Inbox 或已完成该条中继结算，不代表主 Agent 已阅读或完成工作；无模型运行期间的预建回复气泡，后续发言是显式发送的独立消息。工作进展见 [agent-work](agent-work.md)。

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

### Requirement: 外部 shadow live frame 携带稳定消息身份与源时间线事实

Gateway 为 external shadow Agent 气泡上行 live frame 时，可在 `turn_start` 提供稳定来源消息身份，在思考/工具 frame 提供共享过程序号，在 terminal frame 提供 source elapsed。IM 以该身份幂等建立消息，并按来源顺序和耗时持久化；没有这些字段的普通 Gateway run 保持既有序号与耗时语义。

#### Scenario: turn_start 重试返回同一消息
- **GIVEN** IM 已按某 external shadow 来源身份建立 Agent 气泡
- **WHEN** Gateway 因 ACK 丢失重发相同 `turn_start`
- **THEN** IM 返回原 message id，不新增消息、不重复增加未读
- **AND** 已有正文、过程或 terminal 状态不被重置

#### Scenario: external shadow 过程顺序实时与恢复一致
- **WHEN** Gateway 上行带来源过程序号的思考与工具 frame
- **THEN** IM 按该序号持久化并实时下发过程项
- **AND** 随后的 terminal snapshot 与历史读取保持相同过程顺序

#### Scenario: external shadow terminal 使用 source elapsed
- **WHEN** Gateway 为 external shadow Agent 气泡上行带 source elapsed 的 terminal frame
- **THEN** IM 持久化并下发该耗时，live terminal 与离线 terminal snapshot 使用同一值

### Requirement: IM 是可选中心服务,离线与中继关闭都不连累外部 IM 主路径

以下外部 IM 自动回复及离线完整主路径 Scenario 适用于 `single_thread`。global 在 IM 离线时仍可本地接受和读取已收到消息；显式投递依赖既有目标解析/投递链的实际可用性，不可用明确失败，不能报告发送成功。global 的工作记录本地持久并在重连同步，见 [agent-work](agent-work.md)。两种模式均不在 IM 内执行 agent。

IM 整体离线时,经 Node Gateway Channel 的外部 IM 主路径仍可用(Gateway 本地自治);中继单独关闭时,IM 仍作为配置中心独立可用。IM 不直接调用 agent 内核,所有 Agent 执行经 Node Gateway 中继。

#### Scenario: IM 离线不影响外部 IM 主路径
- **GIVEN** IM 服务不可达
- **WHEN** 终端用户经外部 IM 与 Agent 交互
- **THEN** Node Gateway 本地自治继续处理,主路径不受 IM 可用性影响

#### Scenario: 关闭中继后配置中心仍可用
- **GIVEN** 中继能力被关闭
- **WHEN** 前端访问 Agent 配置 / 节点管理等配置中心接口
- **THEN** 这些接口照常可用(仅 Web IM 聊天链路停用)

### Requirement: 后台 agent 通知实时到达在线用户,无需刷新

以下后台普通回复、气泡及 message-scoped sidecar Scenario 适用于 `single_thread`。global 的后台返回及综合过程进入 [agent-work](agent-work.md) 的工作轨迹，不因任务完成自动创建聊天消息；显式发送的消息仍沿原实时投递链。

Agent 的任意后台任务完成后回发给人类用户的通知，与前台回复一样实时到达：在线浏览器无需刷新即可看到一次性完整终态消息，不经历可见空泡或“生成中”。既有 background Bash 继续保留这条文本气泡契约。对后台 subagent / Workflow，同一消息还持久保存结构化后台返回，作为“过程”中的可归因原始结果。消息只进入存储、要刷新才显示，或实时可见但刷新后丢失 sidecar，都不满足本契约。

#### Scenario: 后台通知在在线用户流中实时长出气泡
- **GIVEN** 用户浏览器已建立用户流连接(`/im/ws/user`)
- **WHEN** 该用户某个 Agent 的后台任务完成并回发通知，包括 background Bash
- **THEN** 浏览器收到一帧 `op:"event"`、`event_type:"message.created"`，消息内容即最终全文、投递状态 `completed`；用户无需刷新即可看到该气泡

#### Scenario: subagent 与 Workflow 气泡同时携带结构化后台返回
- **GIVEN** 用户浏览器已建立用户流连接(`/im/ws/user`)
- **WHEN** 后台 subagent 或 Workflow 结束并由 parent Agent 回发普通回复
- **THEN** 浏览器收到的终态消息正文是主 Agent 的最终回复
- **AND** `background_returns` 含对应 task id/type、status、原始 result/error，以及存在的 agent/run identity、usage、duration 和 artifact locator

#### Scenario: 历史读取恢复相同后台返回
- **GIVEN** 含后台返回的消息已经送达
- **WHEN** 用户刷新、重连或重新打开会话历史
- **THEN** 同一消息恢复内容相同、顺序相同的后台返回过程项

#### Scenario: 同一后台通知重发不产生重复气泡
- **GIVEN** 某条后台通知已送达并在会话中显示
- **WHEN** Gateway 重启后按同一 task id 重发
- **THEN** 会话不新增第二条气泡，原消息中的后台返回也只保留一条

#### Scenario: 一条回复消费多条后台通知
- **WHEN** parent 在同一 round boundary 消费多条后台 notification 并形成一条回复
- **THEN** IM 按消费顺序持久化多条后台返回，每条按自己的 task id 幂等

#### Scenario: idle 后台回复只有结构化返回时仍实时可见
- **WHEN** Gateway 投递的 `agent.message` 正文为空，但 `background_returns` 非空
- **THEN** IM 接受并持久化该消息，在同一 `message.created` 中完整发布 sidecar，浏览器显示可展开过程项
- **AND** 不制造占位文本；只有正文与 sidecar 都为空时才拒绝消息

### Requirement: Gateway 可原子回滚未形成用户回复的 provisional 消息

Gateway 为普通聊天预先创建的 `running` agent 消息是 provisional 状态。若 Agent 最终选择协议静默, Gateway 发送 `message_discarded`;IM 在同一事务内留下可重放 tombstone、删除 provisional 消息及其 message-scoped 过程事件,并恢复会话 preview / last_message_at / unread_count。浏览器收到 tombstone 后按 message_id 移除占位气泡;重复 discard 幂等,刷新历史也不得重新出现该消息。

#### Scenario: NO_REPLY 回滚 running 占位且断线后不复活
- **GIVEN** 某群聊 Agent run 已创建 running 占位消息
- **WHEN** Gateway 判定完整 assistant message 为静默 token 并发送 `message_discarded`
- **THEN** IM 删除该消息并广播 `message.discarded`,会话投影恢复到该消息出现前
- **AND** 在线浏览器移除占位;断线客户端重放 tombstone 或刷新历史后同样看不到该消息

### Requirement: 中继看门狗按 liveness 判存活,不误杀活着但安静的消息

中继看门狗判定某 `running` 消息是否失去进展时，依据其存活信号是否仍在刷新：agent run 在“活着但安静”窗口内产生的 liveness 心跳（执行静默长工具 / 等待主模型返回 / 自动整理上下文 / 等待用户权限决策，四类同源）必须推进该消息的存活判定（推进最近事件时间戳或刷新通用存活标记），使活跃 run 不被误判为卡死。看门狗对上述窗口不按类型分别豁免。只有在判定窗口内既无新事件也无 liveness 心跳的消息才被回收为 `failed`；维持存活信号的 Gateway/内核崩溃后心跳停止，存活信号 stale 超过回收阈值时，该消息仍被正常回收，不永久停留 running。

#### Scenario: 活跃长工具的消息不被误收
- **GIVEN** 某 running 消息对应的 run 正在执行静默长工具并周期产生 liveness 心跳
- **WHEN** 看门狗扫描
- **THEN** 该消息因存活信号持续刷新而不被判超时收尾

#### Scenario: 等待 LLM 的消息不被误收
- **GIVEN** 某 running 消息对应的 run 长时间等待 LLM 返回但连接活着并周期产生 liveness 心跳
- **WHEN** 看门狗扫描
- **THEN** 该消息不被判超时收尾

#### Scenario: 自动整理上下文的消息不被误收
- **GIVEN** 某 running 消息对应的 run 正在自动整理过长上下文，且持续产生 liveness 心跳
- **WHEN** 看门狗扫描
- **THEN** 该消息不被判超时收尾
- **AND** 摘要完成后同一消息仍可照常收到 Gateway 的最终回复

#### Scenario: 等待权限的消息不被误收
- **GIVEN** 某 running 消息对应的 run parked 等待用户权限决策、Gateway 存活并周期产生 liveness 心跳
- **WHEN** 看门狗扫描
- **THEN** 该消息不被判超时收尾,无需 permission 专用豁免;用户决定后仍能继续

#### Scenario: 真静默消息仍被兜底收尾
- **GIVEN** 某 running 消息在判定窗口内无任何新事件(含心跳)、存活信号 stale 超过回收阈值
- **WHEN** 看门狗扫描
- **THEN** 该消息被翻为 `failed` 并推 `relay.failed`,徽标随之收口,不永久停留 running

### Requirement: 工具调用的授权决策随消息持久化与下发

IM 持久化并下发的工具调用数据，在原有字段（status / reason / detail / emoji / duration）之外，携带 「该工具调用是否经用户显式授权/拒绝」的标识。该标识在实时下发（WebSocket）与历史加载（REST）两条路径上一致，页面刷新后不丢失；无标识的历史工具调用保持兼容（不携带该字段）。

#### Scenario: 经用户授权的工具调用在历史加载中保留标识
- **GIVEN** 一条已落库的 agent 消息，其中某工具调用经用户授权允许
- **WHEN** 客户端重新加载该会话历史
- **THEN** 该工具调用数据携带「经用户授权允许」标识

#### Scenario: 旧工具调用无标识仍可加载
- **GIVEN** 一条历史消息的工具调用是在本能力上线前落库的、无授权标识
- **WHEN** 客户端加载该会话
- **THEN** 该工具调用正常加载，不携带授权标识、不报错

#### Scenario: 单 Thread 群成员操作任意现有批准选项
- **GIVEN** 不同 Gateway 的 Agent 同在群内，其中一个单 Thread Agent 等待批准
- **WHEN** 非管理者群成员操作其批准卡的现有任一选项
- **THEN** 决定送达产生该请求的 Agent 执行；聊天显示同一决定和提交者，其他 Agent 的执行不被误操作。

#### Scenario: 并发决定与离线确认
- **GIVEN** 多人操作同一张卡，或节点离线、确认迟到
- **WHEN** 决定提交、重试或服务重连
- **THEN** 同一请求只有一个生效决定，不重复执行工具；仅提交成功时显示等待确认，收到真实完成结果后才显示已生效。

#### Scenario: 全局模式保留自动审批
- **WHEN** 全局 Agent 在协作中执行需要授权判断的操作
- **THEN** 仍按既有自动审批和主动沟通处理，不新增工具批准卡，也不绕过授权判断。

### Requirement: IM 持久接收并实时发布结构化自进化 system notification

IM 接收 Gateway 的自进化 system notification 时，校验来源 AgentProfile 属于当前已认证 node，synthetic agent user 属于目标 conversation，并以当时的 `AgentProfile.display_name` 保存来源快照。IM 按 Gateway 的稳定 session-event 投递身份幂等持久化来源、更新对象与 system message；首次成功写入后经 canonical `message.created` 发布完整消息，重放只返回原消息。历史 REST 与实时事件暴露同一结构化 notice。普通或历史 system message 不带 notice 时继续按原正文工作。

#### Scenario: 合法来源通知持久化并实时发布
- **GIVEN** 来源 Agent 是目标 conversation 的参与者
- **WHEN** Gateway 上行包含来源 Agent id 与更新对象的 self-evolution system notification
- **THEN** IM 持久化 `sender_type=system` 的消息及来源显示名快照
- **AND** 在线浏览器无需刷新即可从 `message.created` 收到完整 notice

#### Scenario: 刷新后读取相同快照
- **GIVEN** 用户已实时看到一条 self-evolution system notification
- **WHEN** 用户刷新或重新进入 conversation 并读取历史
- **THEN** REST 返回与实时事件相同的来源 Agent、显示名快照和更新对象

#### Scenario: commit 后 ACK 丢失不产生重复通知
- **GIVEN** IM 已持久化并发布一条 self-evolution system notification，但 ACK 未到达 Gateway
- **WHEN** Gateway 以相同 session-event 投递身份重发
- **THEN** IM 返回首次创建的同一 message id，不再插入消息或发布第二个 `message.created`

#### Scenario: 来源 Agent 不属于 node 或会话时拒绝归因
- **WHEN** Gateway 上报的来源 AgentProfile 不属于当前已认证 node、profile/当前显示名不存在或其 synthetic agent user 不是目标 conversation 的参与者
- **THEN** IM 返回稳定 error ACK，不持久化也不向浏览器发布这条错误归因的通知

#### Scenario: 旧 system message 保持兼容
- **WHEN** IM 读取或接收一条没有结构化 notice 的普通或历史 system message
- **THEN** 消息仍以既有 content 和 system sender 语义返回，不因缺少 notice 失败

### Requirement: 配置边界使用聊天成员用户流的持久事件与恢复语义

配置边界持久为 conversation event，并经 `/im/ws/user` 的 canonical `op:"event"` 信封发布，`event_type` 为 `agent.config.changed`。它与消息事件共享 成员范围内的 event id、resume replay、high-water 去重和 `resync_required` 语义；浏览器 payload 只含定位与展示所需字段，不暴露 runtime fingerprint、profile provenance、prompt、完整配置、secret、工具参数或变更字段明细。

#### Scenario: 在线浏览器实时收到配置边界
- **GIVEN** 当前聊天成员的浏览器已连接 `/im/ws/user`
- **WHEN** IM 持久化一条配置边界
- **THEN** 浏览器收到带唯一 event id 的 `agent.config.changed` event 信封
- **AND** payload 可定位 conversation、agent 与锚点消息

#### Scenario: 断线恢复重放配置边界
- **GIVEN** 浏览器断线期间 IM 持久化了配置边界
- **WHEN** 浏览器用 `after_event_id` 恢复用户流
- **THEN** 边界按既有 replay 规则补发，live/replay 不产生重复时间线项
- **AND** 超出恢复窗口时浏览器收到既有 `resync_required` 并从 REST 恢复权威时间线

### Requirement: Gateway HTTP 数据操作使用当前注册连接的运行凭据

已授权 Gateway 成功注册后取得绑定当前有效设备身份与 node 的不透明运行凭据，用于消息镜像和附件等机器数据操作。它与真人 access JWT 不互相替代，不授予人的聊天或配置管理权限。仅工作记录专用同步入口允许使用当前有效绑定、账号与设备 epoch 的持久机器身份，不要求实时 WS 在线；该例外不扩展到消息镜像、附件或其他机器数据及真人入口。

#### Scenario: 机器为非管理者的聊天交付图片
- **GIVEN** B 与 A 管理的 Agent 私聊，A 本人不是成员
- **WHEN** A 的 Gateway 用当前运行凭据及所属 Agent 上传或读取该聊天附件
- **THEN** 操作按 node／Agent／聊天关系成功，B 能看到图文交付；A 的普通真人 JWT 仍无法读取 B 的原聊天和附件。

#### Scenario: 运行凭据过期或节点身份不匹配
- **GIVEN** 设备被交接、管理者被停用、连接临时凭据已失效，或请求 Agent 不属于该 node
- **WHEN** 客户端使用旧运行凭据或伪造 node／Agent 关系执行机器操作
- **THEN** 请求被拒，不通过降级为 owner 读取或加入真人成员恢复；除受限 Work 同步入口外，绑定/恢复后的设备凭据只用于同一节点重新注册，其他 HTTP 数据操作仍要求该设备当前注册在线；Work 专用凭据也不能绕过当前 binding、账号和 epoch 撤销。

#### Scenario: shadow 代记不冒充真人
- **GIVEN** Gateway 正在镜像其已有外部来源聊天
- **WHEN** 用运行凭据提交外部真人消息或 Agent 富消息
- **THEN** 沿用原来源身份、幂等及调和语义；普通真人 JWT 不能用同一机器入口冒充 Agent、system 或外部真人。

#### Scenario: 外部镜像核实当前机器管理者
- **WHEN** Gateway 准备或恢复外部消息镜像
- **THEN** 通过当前机器运行凭据查询 `GET /im/v1/gateway/identity`，只取得当前 node_id 与 owner_id，校验节点一致后沿用已有 owner 调和与写入路径。
- **AND** 不使用真人 `/me` 或节点管理列表、不信任本地旧 owner 作为授权证据；真人凭据或失效机器身份不能使用此查询。

#### Scenario: 机器凭据仅限机器数据入口
- **WHEN** 用 Gateway 运行凭据请求账号、策略、设备绑定、完整配置管理或真人用户流
- **THEN** 请求被拒；正常 owner JWT 的管理能力保持不变。

#### Scenario: 自演化创建技能后继续启用自己的技能
- **WHEN** 当前已注册且管理者 active 的 Gateway 为自身节点 Agent 调用 `POST /im/v1/agents/{agent_id}/skills/enable`
- **THEN** 仅接受 profile_version 和要启用的技能 ID，按现有 optimistic locking / Gateway apply 协议合并到已有技能列表，保留工作模式、工具、模型及其他完整配置。
- **AND** 真人凭据、其他节点 Agent、过期版本、停用或已交接机器被拒绝；该入口不授予完整配置、团队策略或他人设备管理权限。

#### Scenario: 实时连接断开时独立补传 Work
- **GIVEN** 节点的当前绑定、账号与设备 epoch 仍有效，实时 WS 暂时断开
- **WHEN** Gateway 使用其持久机器身份调用仅属于本节点的 Work 同步入口
- **THEN** 可以补传和核对本节点工作记录，不因缺少活动 WS 临时凭据而拒绝。

#### Scenario: Work 同步设备被撤销或交接
- **WHEN** 绑定或账号已失效，或设备已交接且旧 epoch 不再有效
- **THEN** 旧机器身份的 Work 上传、查询和未完成分块提交被拒绝，不能恢复旧权限。

#### Scenario: 持久机器身份不能跨用其他入口
- **WHEN** 使用 Work 同步采用的持久机器身份请求消息镜像、附件、账号、完整配置或真人用户流
- **THEN** 请求被拒，其他入口仍执行原本的认证和授权规则。

### Requirement: 已授权更新的切换阶段持久等待新消息

#### Scenario: 切换期间发送和刷新
- **WHEN** 用户向正在切换版本的电脑发送消息并刷新页面
- **THEN** 消息保留并显示等待电脑更新完成，不被普通离线报错要求重发；该电脑恢复后继续处理且不重复回复。

#### Scenario: 多电脑与访问变更
- **WHEN** 消息接收方包含更新中的电脑与其他电脑，或等待期间权限发生变化
- **THEN** 其他电脑继续正常接收；恢复后仍按当前成员资格和设备归属投递，不能借等待绕过权限。

#### Scenario: 普通离线
- **WHEN** 目标电脑未处于有效更新切换过程而离线
- **THEN** 消息成功保存后保留待投递并在同身份节点恢复时自动交付，不以普通离线误报消息未保存，也不冒充正在更新或已可处理。

#### Scenario: 取消与恢复失败
- **WHEN** 更新取消且原节点恢复接入
- **THEN** 主动重放暂存消息，不依赖断线重连。
- **WHEN** 更新进程中断且电脑尚未恢复
- **THEN** 已暂存消息显示电脑恢复后继续处理、无需重发；聊天入口提供恢复提示，不无限显示正常更新；同身份节点恢复后继续投递。

#### Scenario: 等待任务时的短暂准备
- **WHEN** 电脑等待现有任务结束并反复检查是否可切换
- **THEN** 聊天不反复提示等待更新。实际进入切换后才显示，若必须恢复则明确提示恢复，解除等待后移除。

### Requirement: 已持久保存的消息在节点暂不可达时保留并自动投递

#### Scenario: 中心已保存而节点离线
- **WHEN** 用户发送消息，IM 已持久保存消息和目标投递任务，但目标节点暂不可达
- **THEN** 返回已保存的同一消息，保留待投递状态，不把暂时离线误报为消息未保存
- **AND** 节点恢复后自动投递，重试不产生第二条消息。

#### Scenario: 一个目标暂不可达
- **WHEN** 群聊消息的部分 Agent 不可达，其他目标仍可用
- **THEN** 各目标独立接收和恢复，晚到或重复确认不使已有终态回退，不阻断其他目标。

### Requirement: 实时请求确认与工作同步具有独立恢复边界

#### Scenario: 节点凭据保护能力与注册连接一致
- **WHEN** 已绑定节点上线，主人查询该节点的凭据提交方式
- **THEN** IM 按当前归属、密钥登记、有效在线连接和兼容策略返回目标。旧节点在兼容期允许原操作，严格模式拒绝旧协议的敏感写入，不影响无密读取、清单恢复和已有身份管理。

#### Scenario: 业务请求确认迟到
- **WHEN** 某请求超时后收到迟到确认，或同类其他请求正在进行
- **THEN** 确认只归属原请求，不误完成其他请求；结果未知的有副作用操作按原身份核对，不盲目重新执行。

#### Scenario: 历史积压与多节点恢复
- **WHEN** 大量历史记录积压或节点同时重连
- **THEN** 节点的正常消息与必要控制仍有处理机会，单节点补传不使其他用户的通信等待其清空历史。

### Requirement: IM 与节点通过独立事件源调和、提案发布、静音兜底服务卡与带代际校验的持久事件投递帧完成同步

IM 与节点复用既有 `/im/ws/gateway` 长连接承载外部事件源的期望状态加密清单调和、携带跨重启单调 `observed_seq` / 覆盖进度 / 缺口（`coverage_gap`）与 `incident_id` 的节点状态与近期事件回执、对话事件源提案发布（`event_source.proposal.create`，含普通提案与同源故障修复提案）、LLM 不可用时的宿主静音兜底服务卡幂等更新（`event_source.service_card.upsert` / `event_source.service_card.upsert.result`）、节点注册能力位协商（`node.register.capabilities.event_source_poll_v1`），以及公网 Webhook 事件的持久化投递与显式回执确认；公网事件中继使用独立于聊天消息的持久队列，入队时记录目标 Agent 当前生命周期代际，节点离线时暂存、上线补投，并在目标 Agent 停用时立即清理待投递队列，防止重新启用后补跑停用前的旧事件。

#### Scenario: 节点临时离线后恢复连接自动补投公网推送事件，Agent 停用重启用不回放旧事件
- **GIVEN** 目标全局模式 Agent 处于启用状态并启用了自定义外部推送事件源，所属节点临时离线
- **WHEN** 外部系统向 IM 公网入口推送有效事件，随后节点恢复在线连接
- **THEN** IM 将已持久化且生命周期代际仍有效的待投递事件经节点连接重放至节点，直到收到节点显式受理回执后才标记完成
- **AND** 若节点重复收到同一投递帧，按事件唯一标识幂等返回回执且不重复入箱或唤醒
- **WHEN** 目标 Agent 被主人停用，随后又重新启用
- **THEN** 停用时刻已入队未投递的事件被标记为停用丢弃，重新启用后不向节点回放停用前积压的旧事件，而重启用后到达的新事件按新生命周期代际正常受理并投递


### Requirement: IM 与节点之间通过通用加密通道中继受保护凭据请求与终态持久唤醒（覆盖 PA 与普通 Agent）

IM SHALL 为已绑定节点的 **PA 与普通 Agent** 提供通用受保护凭据中继契约：节点经通用凭据请求接口发起卡片创建、清理栅栏与续办活态核验；IM 校验节点归属、Agent 生命周期版本及目标会话准入后持久化非密请求元数据与待验挂接规格，**绝不持久化凭据明文**。
- 普通 Agent 仅允许在其主人本人的一对一非外部私聊中创建与提交受保护凭据卡片（旁观者、非主人同事与多人协作群聊一律拒绝）。
- PA 在飞书/微信等外部通道触发缺凭据任务时，IM 将受保护卡片落点固定在 PA 的 Crewden 主人私聊，返回不含任何秘密的回链供外部通道引导，并在验通后自动续办回复原外部会话。
用户在客户端提交密文后，IM 经 `node.credential.handoff` 中继密文至目标节点验通，校验失败返回 HTTP 422（含脱敏错误说明），终态冲突返回 HTTP 409（含权威终态）。终态（`verified` / `cancelled` / `expired`）达成时，IM 原子持久化唤醒状态并在断线重连后可靠交付，保证原请求只自动续办一次；永久删除 Agent 时同步清理该 Agent 的全部凭据请求与待唤醒记录。

#### Scenario: 普通 Agent 与 PA 均可通过通用中继完成密文投递与持久唤醒
- **GIVEN** 某节点在线并已注册有效加密公钥，其上的 PA 或普通 Agent 在主人本人一对一私聊中创建了受保护凭据请求
- **WHEN** 主人在客户端提交加密密文并经节点验通
- **THEN** IM 不记录明文，将请求推进至 `verified` 并原子持久化唤醒，节点在实时收到通知或断线重连拉取后按去重键仅续办原会话一次并确认消费

#### Scenario: PA 在外部通道触发缺凭据任务时提供不携密 Crewden 回链并续办回发
- **GIVEN** 主人在飞书或微信向 PA 发起需要新凭据的任务
- **WHEN** PA 发起受保护凭据请求
- **THEN** IM 将受保护卡片创建在 PA 的 Crewden 主人私聊并返回不含秘密的跳转链接；主人进入 Crewden 完成填写验通后，PA 自动续办原请求并将结果回复回原外部会话

#### Scenario: 非主人、旁观者或非一对一私聊提交与越权创建被拒绝
- **WHEN** 旁观者、非 Agent 主人同事尝试提交或取消卡片，或节点尝试在多人协作群聊、已解散会话或停用 Agent 上创建凭据卡片
- **THEN** IM 明确拒绝该请求，不向节点转发密文，也不产生唤醒记录

#### Scenario: 终态冲突返回 409 权威状态且不重复触发唤醒
- **GIVEN** 某凭据卡片已在另一端提交成功、取消或过期
- **WHEN** 另一台仍停留在旧界面的客户端尝试再次提交或取消该卡片
- **THEN** IM 返回 HTTP 409 并附带权威终态，不再次向节点投递密文，也不新增唤醒记录

### Requirement: 全局 Agent 运行健康态与入站处理失败结构化系统提示及重试

IM 持久化维护每个全局 Agent（以及配置为外部 CLI 主运行引擎的 SingleThread Agent）的当前运行健康态（`healthy` / `degraded`、故障分类——含外部 CLI 专属分类 `cli_auth_required` 与 `cli_rate_limited`、连续失败次数、最近失败时间及仅管理者可见的模型名、轮次与健康摘要），并在健康态变化时随 `agent.status_changed` 实时推送给有权限的客户端。当全局 Agent 上报入站中继处理失败时，IM 不再把发送方原消息的 `delivery_status` 倒退标为 `failed`（包括因去重或静默规则未落盘系统提示的场景），并按以下规则收敛对应会话（含原话题）中的 `system_notice.kind = "agent_processing_failed"` 持久化系统提示：

1. **非寻址群聊旁听、旁观中继与失败防环回流自身静默**：对于群聊中未显式寻址到该 Agent 的普通主时间线消息（非私聊、非 `@mention`、非引用回复该 Agent、非针对该 Agent 的交互卡片回复、非群话题寻址），以及 PA 旁观者（`delivery = "observer"`）、`context_only` 中继或失败防环回流消息自身（`failure_bounce = true` / `system_notice.kind = "agent_processing_failed"`），IM 仍推进 `agent_health = degraded` 与中继终态，但**不**在会话中插入 `agent_processing_failed` 系统提示，也不触发反向回流。
2. **单轮多中继合并**：同一失败轮次（相同 `turn_id` 与当前 `health_epoch`）在同一 `(conversation_id, thread_root_id, failed_agent_id)` 作用域内结算多条寻址中继时，IM 至多持久化 **1 条** `agent_processing_failed` 系统提示，并将其重试锚点（`source_message_id` / `relay_task_id`）收敛至该轮最新一条寻址消息（若同轮同时存在真人 `sender_type = "user"` 与 Agent 寻址消息，优先保留最新真人寻址消息为重试锚点；已触发过重试的提示不再被迟到同轮回执覆盖锚点）。
3. **Agent 发起消息每健康周期上限**：当另一 Agent 发出的寻址消息触发降级 Agent 失败时，IM 在当前 `(conversation_id, failed_agent_id, health_epoch)` 内至多插入 **1 条**公开 `agent_processing_failed` 系统提示（与 `agent_failure_bounces` 防风暴口径一致）；同一未恢复故障期内尚未收到回流的其他不同发信 Agent 仍可获得至多一次单向脱敏防环回流（路由与 `source_message_id` 精确匹配该发信 Agent 本次失败消息所在主时间线或话题，不混入无关话题历史），且绝不再次投递给故障方 Agent。
4. **真人显式寻址即时反馈**：真人发出的显式寻址消息（私聊、`@mention`、引用回复、交互回复或群话题）在每个独立失败轮次均保留即时系统提示与单条重试锚点，不施加时间窗口或消息条数冷却抑制。

IM 向 Agent 发送消息接口的返回体在目标对端 Agent 当前离线或处于 `degraded` 态时附带即时状态字段。IM 为失败方 Agent 的管理者提供幂等 `retry-processing` 端点，校验管理者归属后在不新建重复用户/对端气泡的前提下重投原入站请求，并随重试执行结果原地更新原系统提示的状态（`retrying` → `recovered` / `failed`）。所有面向非管理者人类及跨 Agent 的响应与事件均在服务端剥离模型名、轮次与技术详情。

#### Scenario: 全局 Agent 处理失败生成持久系统提示且不倒退标红原消息
- **GIVEN** 人类或 Agent A 在会话中发出一条已落盘且寻址到全局 Agent B 的消息并中继给 B
- **WHEN** B 所在节点上报 `agent.health.report(degraded)` 及该中继的 `node.delivery_receipt(failed)`
- **THEN** 原消息保持 `completed` 而不变为 `failed`
- **AND** 该会话幂等新增一条 `agent_processing_failed` 系统提示，Owner 可见分类、模型、本次错误原文与重试能力，非 Owner 仅见脱敏分类且不可重试
- **AND** 若发送方为另一 Agent A，IM 在本轮未恢复故障周期内仅向 A 单向投递一次脱敏提示，绝不再中继给 B

#### Scenario: 群聊非寻址普通消息、旁观中继与失败防环回流自身失败不刷屏且不标红原消息
- **GIVEN** 全局模式 Agent B 位于群聊 G 且处于模型不可用状态（或团队多 Agent 共享不可用上游模型）
- **WHEN** 群成员发送未寻址到 B 的普通群消息、B/PA 以旁观（`delivery = "observer"`）或 `context_only` 中继接收该消息，或另一 Agent 在处理 `failure_bounce` 失败通知自身时也遭遇模型失败，随后节点上报 `node.delivery_receipt(failed)`
- **THEN** IM 将对应 Agent 的 `agent_health` 更新为 `degraded` 并推送 `agent.status_changed`
- **AND** 会话不新增任何 `agent_processing_failed` 系统提示，不触发反向回流，且原消息保持 `completed` 不倒退标为 `failed`

#### Scenario: 同一失败轮次在同会话同话题的多条寻址中继合并为一条提示并锚定最新消息
- **GIVEN** 全局模式 Agent B 的同一次失败轮次 `turn_id` 结算了群聊 G 同一主时间线（或同一话题）内的多条寻址消息 M1（较早）与 M2（较晚）
- **WHEN** 节点先后上报 M1 与 M2 的 `node.delivery_receipt(failed, turn_id)`（无论到达顺序）
- **THEN** 该作用域内仅存在 **1 条** `agent_processing_failed` 系统提示，在尚未触发重试（`retry_count = 0`）的前提下其重试锚点收敛至较晚的寻址消息 M2（若同轮混有真人与 Agent 消息则真人优先），M1 与 M2 均保持 `completed`
- **AND** 同轮跨不同话题或不同会话的寻址消息仍各自独立至多生成 1 条提示

#### Scenario: Agent 发起的消息在同一健康周期内每会话至多生成一条公开失败提示
- **GIVEN** 全局模式 Agent B 处于持续 `degraded` 状态（`health_epoch = E`）
- **WHEN** Agent A（以及另一位于主时间线或不同话题的 Agent C）在周期 E 内多次向群聊 G 或私聊中的 B 发送寻址消息并在多个轮次失败
- **THEN** 会话在周期 E 内仅生成 **1 条**公开 `agent_processing_failed` 系统提示；Agent A 仅首次收到脱敏回流，尚未回流的 Agent C 亦可获本周期至多一次脱敏回流（携带 Agent C 本次失败消息的 `source_message_id` 与所属话题/主时间线上下文，不串入原通知所在其他话题历史），所有原消息保持 `completed`
- **AND** B 恢复 `healthy` 后再次故障进入新周期 `E'` 时，允许在 `E'` 内重新生成 1 条新的提示

#### Scenario: 真人显式寻址在新失败轮次保留即时提示且无冷却吞没
- **GIVEN** 群聊 G 中已存在全局模式 Agent B 上一失败轮次的 `agent_processing_failed` 系统提示
- **WHEN** 真人用户在新的轮次再次显式 `@B`（或私聊、引用回复、交互回复、话题跟进）且该新轮次失败
- **THEN** IM 不因时间或消息条数冷却吞没该次反馈，立即为新轮次生成 1 条指向本次真人消息的系统提示供管理者重试

#### Scenario: 管理者幂等重试失败的入站处理并在成功后原地收敛
- **GIVEN** 会话中存在一条 `retry_state = "failed"` 的 `agent_processing_failed` 系统提示
- **WHEN** 失败方 Agent 的管理者调用 `retry-processing`
- **THEN** 提示原地更新为 `retrying` 并向目标节点下发携带原消息的独立重试中继，重复调用不产生第二个并发中继
- **AND** 重试中继回报 `completed` 后，原提示原地更新为 `recovered`；非管理者调用返回 403

#### Scenario: 外部 CLI 主 Agent（含 Global、PA 与外部 CLI SingleThread）未登录或订阅限流上报专属分类并支持恢复收敛
- **GIVEN** 某个主运行引擎为 `codex`、`claude` 或 `antigravity` 的 Global、PA 或 SingleThread Agent 在本机遭遇认证失效或订阅配额触顶
- **WHEN** 节点识别并经 `agent.health.report` 上报 `cli_auth_required` 或 `cli_rate_limited`（附经脱敏的诊断详情）
- **THEN** IM 持久化该 Agent 的 `degraded` 健康态与专属故障分类并经 `agent.status_changed` 推送至有权限客户端（非管理者视角仍剥离模型名与技术细节）
- **AND** 当用户修复终端登录、限流解除后再次交互成功，或管理者热切换至其他可用主运行引擎成功完成处理时，节点上报 `healthy`，IM 实时收敛健康态并推送恢复事件

#### Scenario: 查看具体失败
- **WHEN** 管理者查看新产生的首次或再次处理失败提示
- **THEN** 可读取该次运行时返回的错误原文，保留换行、完整文本和原始内容。仅有错误码时提供错误码。重试再次失败更新该条详情，健康摘要和公共回执不替代该次错误。

### Requirement: 原请求的重试结局独立于当前助手健康

#### Scenario: 重试中更换连接或停用
- **WHEN** 原重试已完成、再次失败或被中断，包括尚未读取消息就被中断
- **THEN** 仅对应尝试可以原地结束重试卡，中断可识别并可重试。其他消息成功不能替代原请求的成功，旧回执不能覆盖新尝试，停用再启用不遗留永久重试。
