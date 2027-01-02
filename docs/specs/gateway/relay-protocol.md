# gateway (personal_assistant) - Relay Protocol Specification

> 对齐: feat-1252
> 上级: [gateway (personal_assistant) Specification](spec.md)
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

Gateway 与 IM 之间工具调用、附件、终态收口、图片、授权、用量、思考、fork、同节点历史会话 distill prompt 委托和自进化通知的中继契约。

## Requirements

### Requirement: Gateway 为同节点历史会话生成 distill prompt

IM 请求已选择的同节点 source conversations 的 distill prompt 时，Gateway 用自己持有的 durable
conversation/session binding 在本机解析迁移后DSH历史的可读导出paths，并复核 execution Agent 的
`conversation-skill-distiller` 和对应DSH原生Skill加载能力。它以 request_id 返回当前普通
`conversation-skill-distiller` 消息格式的 prompt 或 actionable error。Gateway 不返回 transcript 内容，也不执行
模型或 skill；后续由 IM 固定路由的普通聊天 relay 回到同一 Gateway 并按该 prompt 读取本机 paths。对已有
external shadow conversation，Gateway 先查常规 `web_relay` binding；仅当它不存在时，才用 IM 从已授权 shadow
record 附带的既有 external identity 查常规 external binding。这个 fallback 不成为 browser 或 ordinary relay 字段。

#### Scenario: 本机 binding 生成可直接预填的 prompt
- **GIVEN** 所有 source conversation/Agent 与 execution Agent 都属于当前 Gateway，且 source 有本机可读 binding
- **WHEN** Gateway 收到 `node.distill.prompt.request`
- **THEN** 它以相同 request_id 和 node_id 返回当前 distiller 格式的 prompt，包含 slash command、全部本机历史导出paths、execution Agent 与 scope
- **AND** 不读取 transcript、不启动模型、不创建 session 或 skill

#### Scenario: 任一 source 不能解析时不返回部分 prompt
- **GIVEN** 至少一个 source binding 缺失、path 不可读或不是当前 Gateway 的本机 source
- **WHEN** Gateway 收到 prompt request
- **THEN** 它以相同 request_id 和 node_id 返回可理解错误而非部分 prompt
- **AND** 不读取其余 transcript、不启动模型、不创建 session 或 skill

#### Scenario: execution Agent 缺少 distiller 能力时不返回 prompt
- **WHEN** Gateway 收到 prompt request，但 execution Agent 缺少 `conversation-skill-distiller` 或对应DSH原生Skill加载能力
- **THEN** 它以相同 request_id 和 node_id 返回可理解错误
- **AND** 不读取 transcript、不启动模型、不创建 session 或 skill

#### Scenario: 已有 external shadow source 沿用 external binding
- **GIVEN** source 是同节点的已有 external shadow conversation，且没有 `web_relay` binding、但其既有 external binding 存在
- **WHEN** Gateway 收到由 IM 授权 shadow record 补充 external identity 的 prompt request
- **THEN** Gateway 用该 external binding 解析本机历史导出path 并返回当前格式 prompt
- **AND** browser 不获得或提交 external identity

#### Scenario: 开发态不适配旧内核档案
- **WHEN** source指向迁移前旧内核历史
- **THEN** 返回明确不支持的错误，不生成部分prompt，也不读取或删除旧档案。

### Requirement: Gateway 中继工具调用时执行中即转发参数侧展示

Gateway 把内核工具调用事件中继给 IM 时,工具开始执行的中继帧携带 presenter 在该阶段产出的参数侧展示: `summary` 经 `output` 字段转发,参数侧 `detail` 原样转发;工具执行结束的中继帧携带含结果的完整展示。Gateway 纯透传 presenter 字段,不按工具语义增删。

#### Scenario: 工具执行中的中继帧携带参数侧展示
- **GIVEN** 一个其 presenter 在执行开始即产出 presentation 的工具被调用
- **WHEN** Gateway 中继该工具的 `tool_start` 事件给 IM
- **THEN** `tool_call_upserted` 帧携带 presenter 的 `summary`(写入 `output`)与参数侧 `detail`
- **AND** presenter 在执行开始未产出 `detail` 的工具,该帧不含 `detail`

#### Scenario: 工具执行结束的中继帧携带完整展示
- **GIVEN** 同一工具调用执行结束
- **WHEN** Gateway 中继该工具的 `tool_end` 事件给 IM
- **THEN** `tool_call_completed` 帧携带 presenter 的 `summary`(写入 `output`)与含结果的完整 `detail`

### Requirement: Skills 使用统计 WS RPC

#### Scenario: IM 前端通过 gateway 读取 skill 使用统计

- **WHEN** IM 用 `node.skills.usage.request` 请求指定 Agent 的技能使用统计
- **THEN** Gateway 从该 Agent 可用的技能目录（含共享目录）聚合属于该 Agent 的统计，使用 `node.skills.usage` 返回与请求关联的聚合结果。

#### Scenario: 各技能目录均无该 Agent 的统计

- **WHEN** 所有可用技能目录都没有该 Agent 的使用记录
- **THEN** 返回空的技能列表。

### Requirement: 通道中继去重并把多媒体附件透传给内核

Web IM 中继通道对收到的 relay 帧去重，重启后仍能识别已处理的帧，避免同一消息重复处理。图片等附件按标准结构随入站消息传递，通道层不执行 ASR/OCR 等业务解析。

#### Scenario: 重复 relay 帧只处理一次
- **GIVEN** 中继通道已处理过某 relay 帧
- **WHEN** 同一去重键的 relay 帧再次到达(含进程重启后)
- **THEN** 该帧被去重丢弃,不二次进入入站流水线

#### Scenario: 单线程会话的终态回执已无中继目标

- **GIVEN** Gateway 已记录本轮投递结果，仍需向 IM 补报完成或失败
- **WHEN** IM 对这条回执明确返回该节点的 relay task 不存在
- **THEN** Gateway 在本地结束这条回执的重试，继续恢复其他会话。已有消息、执行证据与投递结果保留
- **AND** 未发送、结果未知及其他拒绝仍保留待重试的回执；中间阶段的回执继续按原错误处理

#### Scenario: 附件随入站消息透传
- **WHEN** relay 帧携带图片附件
- **THEN** 通道把附件 url(及可选 content_type)放入入站消息元数据,随消息提交给内核,通道层不做内容解析

### Requirement: 入站普通文件不会被按图片处理

入站消息按附件类型投影。普通文件保留名称、类型和来源，明确内容尚未读取；不自动赋予文件读取权限，不以图片损坏中断文字要求。single_thread 与 global 均保持此基本语义。

#### Scenario: 普通文件或图文文件混合
- **WHEN** 用户发送文字及普通文件，或文字、有效图片与普通文件的混合消息
- **THEN** 文字与有效图片正常进入上下文，普通文件保留描述并明确未读取，不报告图片损坏

### Requirement: 历史附件失败不阻断新请求且群上下文接收后消费

单会话 Agent 的群缓冲只有在内核接受输入后才消费；准备/接收失败不能提前移除，处理中后来到达的消息不被误消费。

#### Scenario: 历史图片不可用
- **WHEN** 群缓冲中图片无法下载、超大或损坏，而新请求触发 Agent
- **THEN** 保留历史文字、有效附件和新请求，不可用图片明确标记未读取及原因，不让该图片阻断新请求
- **AND** 失败说明进入上下文不代表图片内容已被读取

#### Scenario: 当前失败或接收失败
- **WHEN** 当前图片使本轮停止，或本轮输入未被内核接受
- **THEN** 群缓冲仍保留给后续正常请求

#### Scenario: 接收期间新增上下文
- **WHEN** 一批缓冲被接受时又有其他背景消息到达
- **THEN** 仅本次被接受的缓冲被消费，后来消息保留；正常后续请求不重复已接受的背景

当前消息的异常图片继续遵循既有“异常图片本轮停下、明确告知用户、可重发”契约。

### Requirement: run 进入终态时对在飞 tool_call 按原因收口

run 进入失败/取消终态(含 idle 看门狗收尸路径)时,Gateway 必须对该轮所有仍处于 running 的 tool_call 经原通道下发一个终态,并标注中断原因,使消费者侧不再有工具停留在「运行中」。中断原因区分两类:工具因自身 deadline(如命令 `timeout`)到点被掐 → 标「执行超时」(耗时过长);run 因 idle 看门狗 liveness 收尸或进程异常/中断 → 标「已中断」(卡死/中断)。已完成的 tool_call 终态不被改写。

#### Scenario: 工具自身 deadline 命中后在飞工具收口为执行超时
- **GIVEN** 某轮有一个设了自身超时的工具(如带 `timeout` 的命令)已开始执行(已发 tool_start)
- **WHEN** 该工具到达自身 deadline 被掐
- **THEN** 该工具经原通道收到终态,原因标注为「执行超时」,区别于「已中断」

#### Scenario: 看门狗 liveness 收尸后在飞工具收口为已中断
- **GIVEN** 某轮有一个工具已开始执行(已发 tool_start)但该轮在判定窗口内无任何 liveness 心跳
- **WHEN** 该轮被 idle 看门狗判定失去进展并收尸
- **THEN** 该在飞工具经原通道收到终态,原因标注为「已中断」,不再停留运行中

#### Scenario: 异常终止后在飞工具收口为已中断
- **GIVEN** 某轮有在飞工具,run 因进程异常/中断进入终态(非看门狗超时)
- **WHEN** run 进入终态
- **THEN** 该在飞工具经原通道收到终态,原因标注为「已中断」

#### Scenario: 已完成工具不被收口逻辑改写
- **GIVEN** 同一轮里其他工具已正常完成(含执行出错但已返回结果的)
- **WHEN** run 进入终态做在飞工具收口
- **THEN** 这些已完成工具的终态保持不变

#### Scenario: 在飞工具收口仍保留其原始调用参数
- **GIVEN** 某轮有一个工具在飞,其开始执行时已带出原始调用参数(如 bash 的命令与 description)
- **WHEN** run 进入终态对该在飞工具收口(看门狗超时或异常终止)
- **THEN** 下发的终态仍携带该工具的原始调用参数(仅状态改为失败 + 标注原因),消费者据此能看出是哪条命令被中断,而非只剩工具名

### Requirement: 用户经 IM 发送的图片被 Agent 看到，且在后续轮次仍可追问

用户在 IM 会话里给 agent 发送图片时，agent 当轮即能基于图片内容作答；在同一会话的后续轮次，用户即便只发文字追问那张图，agent 仍能据其作答。异常图片不致中断会话，图片触发模型错误后会话仍可继续。

#### Scenario: 发图即问，当轮可答
- **WHEN** 用户在一条消息里同时发送一张图片和关于该图的问题
- **THEN** agent 当轮基于图片内容作答，而非表示看不到图

#### Scenario: 上一轮发图，下一轮只发文字仍可追问
- **GIVEN** 用户上一轮发过图片并得到基于该图的回复
- **WHEN** 用户在同一会话下一轮只发文字追问这张图
- **THEN** agent 仍能基于上一轮那张图作答

#### Scenario: 异常图片本轮停下、明确告知用户、可重发
- **WHEN** 用户发送一张异常（超大 / 损坏 / 无法获取）的图片
- **THEN** 本轮即以明确提示作答，说明这张图未送达模型及原因和可操作建议（如换小图重发）
- **AND** 本轮不产生模型对该图的回答（不让 agent 对未送达的图片编造内容），会话不崩溃，用户可重新发送

#### Scenario: 图片触发模型错误后会话仍可继续
- **GIVEN** 用户发送的图片导致了一次模型调用出错
- **WHEN** 用户在同一会话后续发送文字消息
- **THEN** agent 正常回复该文字，会话未因那张图持续失败（不会每轮都因这张图卡住）

### Requirement: Gateway 向 IM 中继的工具调用携带授权决策

Gateway 把内核工具执行事件中继到 IM 时，除既有的 reason 徽标 / emoji / presentation detail 外，一并透传「该工具调用是否经用户显式授权/拒绝」的标识；自动放行的调用不携带。

#### Scenario: 经用户授权的工具调用被中继
- **WHEN** 内核报出一次经用户允许的工具调用执行
- **THEN** Gateway 中继给 IM 的该工具调用数据携带「经用户授权允许」标识

#### Scenario: 经用户拒绝的工具调用被中继
- **WHEN** 内核报出一次经用户拒绝的工具调用
- **THEN** Gateway 中继的该工具调用数据携带「经用户拒绝」标识

#### Scenario: 单 Thread 多人卡片决定返回原执行
- **GIVEN** Gateway 上报一张带稳定请求与执行身份的批准卡
- **WHEN** IM 转交任一聊天真人成员的决定，并可能在重连后重传
- **THEN** Gateway 仅处理与原请求匹配的执行，同一请求只生效一次，已结束请求不触发新的工具执行；解析结果及实际决定反馈到同一聊天。

### Requirement: 缓存使用量随 token 用量中继到 IM

#### Scenario: 一轮回复带缓存命中
- **WHEN** 一轮带缓存命中的助手回复经 Gateway 中继
- **THEN** IM 收到的该轮 token 用量里包含命中缓存的输入量与总输入量（不被 Gateway 丢弃）

### Requirement: 整轮多段思考按时序中继到 IM

#### Scenario: 含多段思考的一轮回复
- **WHEN** 一轮带多段思考的助手回复经 Gateway 中继（含只思考、不输出正文的回合）
- **THEN** IM 收到的该轮消息包含全部思考段，且每段带可还原其与工具调用时序的次序信息

#### Scenario: 只思考不输出正文的回合
- **WHEN** 某回合只产生思考、没有正文
- **THEN** 其思考作为该轮过程的一部分中继到 IM，且不因此产生一条空正文消息

#### Scenario: 既无正文也无思考的回合
- **WHEN** 某回合既无正文也无思考
- **THEN** 不向 IM 中继该回合（不产生空消息）

### Requirement: Gateway 可靠上报聊天实际采用的配置边界

当某聊天首次采用不同的有效运行配置时，Gateway 先持久记录稳定的配置边界 intent。已有 IM 用户消息锚点的 intent 直接进入 durable outbox，外部 channel 尚无锚点时保持 pending，取得锚点后才进入 outbox。Gateway 经既有 WebSocket 串行 ACK 通道发送 `agent.config.boundary`，只有 IM durable success ACK 才删除 outbox item；断线、error ACK 或进程重启后保留并继续处理。该事实不复用 run report 或 message delivery receipt，也不携带 prompt、完整配置、secret、工具参数或变更字段明细。

#### Scenario: IM 断线后重放配置边界
- **GIVEN** Gateway 已持久记录聊天配置边界，但 IM 暂时断线
- **WHEN** 连接恢复或 Gateway 重启后重新注册
- **THEN** Gateway 重放同一 `agent.config.boundary`，直到收到 durable success ACK
- **AND** 重放使用相同幂等身份

#### Scenario: error ACK 保留待投递事实
- **WHEN** IM 因归属、锚点或持久化错误返回 error ACK
- **THEN** Gateway 不删除本地 outbox item，也不把 error ACK 当作已交付
- **AND** 可重试错误退避重放，确定性校验错误保留为可诊断状态，均不阻塞其他待投递事实

### Requirement: 外部 channel 影子镜像以稳定事件身份可恢复补写

外部入站 adapter 在规范化消息上提供 typed provider-stable event identity，包含 connector/account identity 与 provider message/event/delivery id；Gateway 不从松散 metadata、`external_chat_id` 或文本 hash 推导它。Gateway 在运行前持久记录该 identity 与 canonical payload。IM 可用时，Gateway 按固定顺序幂等找建影子聊天、创建用户消息、按稳定输出身份补写 Agent 回复，再投递锚定配置边界；IM 离线时外部回复不等待，Gateway 重启或 IM 恢复后重放未完成步骤。

#### Scenario: IM 离线时外部回复继续
- **GIVEN** 外部消息已持久进入影子同步流程，IM 当前不可达
- **WHEN** Agent 完成回复
- **THEN** 回复照常投递到外部 channel，待补写步骤保持可恢复

#### Scenario: 恢复后补齐原影子时间线
- **WHEN** IM 恢复或 Gateway 重启并重放同一外部事件
- **THEN** Gateway 复用稳定事件身份补齐唯一用户消息与 Agent 回复
- **AND** 配置边界只在用户消息锚点确认后投递，并位于该消息之前

#### Scenario: IM 写入成功后本地标记前崩溃
- **GIVEN** IM 已创建某影子消息，但 Gateway 在记录返回 id 前崩溃
- **WHEN** Gateway 重启并重放同一步骤
- **THEN** IM 按 caller idempotency key 返回原消息，时间线不产生重复或孤儿消息

#### Scenario: Feishu 入站映射稳定事件身份
- **WHEN** Feishu adapter 规范化一条 provider message event
- **THEN** Gateway 收到的 typed identity 以该 app identity 区分 connector account，并以 provider message id 区分事件
- **AND** 重放同一 provider event 复用同一影子同步记录

#### Scenario: 外部 adapter 缺少稳定事件身份
- **GIVEN** 一个 external adapter 无法为某入站提供 provider-stable message/event/delivery id
- **WHEN** Gateway 接收该入站
- **THEN** 外部 Agent 回复仍可继续，但该事件不创建 durable 影子同步或配置边界，并暴露可诊断降级状态
- **AND** Gateway 不以聊天 id、回复文本或文本 hash 伪造事件身份

#### Scenario: Agent 镜像使用稳定输出身份
- **GIVEN** 同一外部事件的 Agent 执行已产生最终回复或带 Kernel message id 的可见输出
- **WHEN** Gateway 因重启或响应后崩溃而重放影子镜像
- **THEN** 最终回复按事件与执行的 final identity 去重，其他输出按事件、执行、output kind 与 logical output id 去重
- **AND** 回复文本变化或 provider response id 是否已返回不改变 source identity

### Requirement: Gateway 受 IM 委托对某 agent 会话按 fork 点 fork 出独立新会话

IM 不持有 conversation↔session 映射、也不直读 Gateway 侧会话日志，故「让分支单聊的 agent 记得历史」由 Gateway 受委托完成。Gateway 收到 IM 的 fork 请求后：复制**源会话在指定 fork 点那一刻所用的上下文视图**（源若已压缩则含当时的压缩摘要；未压缩则为到 fork 点的完整内容），生成一个独立的新会话，并把请求里的新 conversation 预绑定到该新会话——之后该新会话的首条入站消息命中预绑定、agent 带着「与源在 fork 点时一致」的记忆回复。新会话独立：对它的后续追加不回流源会话。

#### Scenario: 受委托 fork 后新会话带源在 fork 点的记忆
- **GIVEN** 一个迁移后已有多轮对话的Agent会话，IM 经 WS RPC 请求对它在某 agent 回复处 fork 出新 conversation
- **WHEN** Gateway 处理该 fork 请求
- **THEN** Gateway 生成一个新会话，其上下文 = 源会话在该 fork 点那一刻所用的视图；新 conversation 被绑定到该新会话；该会话首条入站消息复用此绑定、不另建空会话
- **AND** 用户在新 conversation 继续对话时，agent 表现出对这段历史的记忆

#### Scenario: fork 复刻源在 fork 点的上下文（含压缩态），与源体验一致
- **GIVEN** 源会话在 fork 点之前曾发生过上下文压缩（喂模型时历史被摘要替代）
- **WHEN** Gateway 受委托 fork 该会话到该 fork 点
- **THEN** 新会话复制的是源在该 fork 点的视图（含当时已生效的压缩摘要），与源在该点的记忆一致——不还原压缩前的完整原始历史（不比源记得更多），也不丢失源当时已有内容

#### Scenario: fork 点之后的源历史不进入新会话、两会话独立
- **GIVEN** fork 点之后源会话还有更晚的对话
- **WHEN** fork 完成后用户在新会话与源会话各自继续对话
- **THEN** 新会话不含 fork 点之后的源历史；两会话各自独立演进，互不影响对方记忆

#### Scenario: fork 失败回包让 IM 可回滚
- **GIVEN** Gateway 处理 fork 请求时失败（如源会话绑定缺失、运行时fork出错）
- **WHEN** Gateway 回复该 WS RPC
- **THEN** 回包标明失败，IM 据此回滚已建的新 conversation；Gateway 不留下半成品绑定

#### Scenario: 分支沿用消息点配置
- **WHEN** 用户从迁移后消息分支
- **THEN** 新会话初始装配使用消息点对应配置快照，不能用当前其他会话配置替代。

#### Scenario: 开发态不兼容旧消息分支
- **WHEN** fork目标是迁移前旧内核消息
- **THEN** 返回明确不支持的错误，不转换旧上下文或生成摘要交接分支。

### Requirement: Gateway 向 IM 中继可本地化且可归因的自进化通知

Gateway 消费某 Agent 的 `self_evolution_review` session event 时，继续把它作为非第一人称 system notification 送往原 IM conversation，同时携带由本次 Gateway delivery incarnation 与 session event 共同确定的稳定投递身份、来源 Agent id 与更新对象语义；不得只发送需要消费者解析的固定英文正文。Gateway 等待 IM 业务 ACK，并确认 ACK 含已持久化的非空 message id；拒绝、超时、断线或 malformed ACK 可被通知 callback 诊断，但不改变后台 review 或前台聊天结果。Gateway 不改变 Coding CLI 的事件或提示行为。

#### Scenario: 群聊自进化事件保留来源 Agent
- **GIVEN** 一个 Gateway session 归属于群聊中的某个 Agent
- **WHEN** 该 session 发布 `self_evolution_review`
- **THEN** Gateway 发往 IM 的 system notification 携带该 session 的来源 Agent id
- **AND** 携带 skills、memory 或两者的结构化更新对象，不要求 IM 从英文正文反推语义

#### Scenario: 单聊沿同一结构化通知路径
- **GIVEN** 一个 Gateway session 归属于 IM 单聊中的 Agent
- **WHEN** 该 session 发布 `self_evolution_review`
- **THEN** Gateway 同样发送结构化来源与更新对象，供 IM 按单聊展示策略渲染

#### Scenario: ACK 丢失后重放保持同一投递身份
- **GIVEN** IM 已持久化一条 self-evolution notification，但 Gateway 未收到 ACK
- **WHEN** Gateway 连接恢复并重发该业务帧
- **THEN** 重发携带与首次相同的 session-event 投递身份，IM 可复用原消息而不是创建第二条

#### Scenario: Gateway 重启后的新事件不碰撞旧通知
- **GIVEN** 旧 Gateway 已投递某 session sequence 的通知，随后 Gateway 进程重启且 Kernel event sequence 从相同数字重新开始
- **WHEN** 新 Gateway 消费重启后的新 self-evolution event
- **THEN** 新 delivery incarnation 使其投递身份不同于历史通知，不被 IM 误判为旧消息重放

#### Scenario: 通知失败不改变后台任务结果
- **WHEN** IM 断线、ACK 超时、拒绝来源归属、返回 malformed ACK 或无法持久化该 system notification
- **THEN** Gateway 记录可诊断失败，但不把通知投递失败变成 self-evolution review 或前台聊天失败

### Requirement: Gateway 在既有消息协议中保留后台返回归因

#### Scenario: idle parent 的后台回复透传 sidecar
- **GIVEN** BACKGROUND_TASK-origin run 的 user-visible assistant event 携带 subagent 或 Workflow 后台返回
- **WHEN** Gateway 以既有 `agent.message` 投递该回复
- **THEN** payload 在文本之外原样携带 `background_returns`
- **AND** 每项至少保留 task id/type、terminal status、原始 result 或 error，以及存在的 agent/run identity、usage、duration 和 artifact locator

#### Scenario: idle parent 正文为空时按 sidecar 可见
- **GIVEN** Gateway 要投递一条正文为空但 `background_returns` 非空的 idle 后台回复
- **WHEN** Gateway 通过既有 `agent.message` 协议发送 `text:""` 与完整 sidecar
- **THEN** IM 在原会话只创建一条终态消息；消息正文为空且持久保留完整 `background_returns`
- **AND** 在线用户立即收到同一条 `message.created`，刷新或重连后从历史恢复相同 sidecar
- **AND** 不出现占位文本或新增 wire event；`text` 与 `background_returns` 都空时 frame 被明确拒绝

#### Scenario: active parent 在气泡切点绑定 sidecar
- **GIVEN** active run 在 round boundary 消费一条或多条后台 notification
- **WHEN** Gateway 以既有 `injection_consumed` 语义关闭旧气泡并为后续回复打开新气泡
- **THEN** 该批 `background_returns` 按消费顺序进入新气泡的既有 `turn_start` payload
- **AND** 不按当前或最新 conversation message 猜测目标，不新建 Workflow 专属 wire event

#### Scenario: structured return 不进入外部 channel payload
- **WHEN** Gateway 把同一普通回复投递给不支持内部过程时间线的外部 channel
- **THEN** 外部 adapter 只收到既有文本和 reply metadata，不收到 Web IM 专用卡片协议
- **AND** 正文为空时不发送空消息，也不伪造占位文本或卡片

### Requirement: Gateway 为 IM 数据调用使用当前连接的运行凭据

消息镜像与附件等原机器数据继续使用当前注册连接凭据。仅 Work 专用同步采用当前有效设备绑定的持久机器身份，可在 WS 暂断时补传；不得将该身份跨用真人、管理或其他机器入口。

#### Scenario: 短期凭据提交限于当前连接与目标
- **WHEN** 节点收到密封的模型、配对或引擎操作
- **THEN** 核对节点、主人、实际操作及目标，旧连接和过期请求不可用。同一请求在有效窗口内重发不重复执行。登录和扫码的敏感回执只交给持有本次回执密钥的端，兼容旧操作沿用原回执。

#### Scenario: 注册后处理机器 HTTP 数据
- **WHEN** Gateway 完成 owner 登录、绑定及节点注册
- **THEN** 从注册 ACK 获取当前 node 的运行凭据，图片交付／下载和 shadow 数据请求使用该凭据；不把它放入附件 URL、模型输入、外部请求或日志。

#### Scenario: shadow 身份校验与镜像数据分别认证
- **GIVEN** Gateway 正在恢复旧 owner 记录或处理新的外部镜像消息
- **WHEN** 同步流程需要核实当前机器管理者、校验节点归属并向 IM 写入镜像数据
- **THEN** 按 IM 的机器身份契约，通过当前注册运行凭据查询 `GET /im/v1/gateway/identity`，核对当前 node_id 与 owner_id 后沿用已有 owner 调和及镜像路径；不使用真人 `/me` 或节点管理列表，也不信任本地旧 owner 作为授权事实。身份校验失败时保留待同步记录，不改用真人凭据写机器数据；运行凭据仍不能读取账号和设备管理入口。此处对齐既有 IM 规则，不增加外部镜像能力或放宽其认证。

#### Scenario: IM 连接恢复后继续镜像
- **GIVEN** IM 或连接暂时不可用
- **WHEN** Gateway 重连注册成功并重试已有持久镜像或附件操作
- **THEN** 现取新运行凭据并沿用原请求身份，不重复交付；等待 IM 的镜像不阻断外部聊天的既有主路径。

#### Scenario: Work 独立于实时连接恢复
- **GIVEN** 设备绑定、账号和 epoch 有效，但实时连接暂不可用
- **WHEN** Gateway 同步本节点的待补工作记录
- **THEN** 使用仅限 Work 专用入口的持久机器身份，不等待重注册取得临时运行凭据；撤销或交接后旧身份被拒绝。

#### Scenario: 新节点接入不支持可靠同步的旧中心
- **WHEN** 新节点发现中心缺少必要的请求关联或独立 Work 同步能力
- **THEN** 明确要求先升级中心，保留本机输入与待同步记录，不退回以大帧阻塞实时请求的旧路径。

### Requirement: Gateway 从已认证 IM 注册结果获得用户访问入口

#### Scenario: 注册与后续配置
- **WHEN** Gateway 完成向 IM 的认证注册
- **THEN** 获得 IM 部署明确配置的用户访问入口，用于 PA 运行背景；节点不得把内部连接 URL 或自行提交的值冒充用户入口。

#### Scenario: 部署缺少必需入口
- **WHEN** IM 没有配置用户入口，或 Gateway 对端版本无法提供它
- **THEN** 产生明确的部署配置或协议错误，不向 Agent 注入猜测的入口。

### Requirement: Gateway 为被授权的精确执行提供只读原生轨迹观察

#### Scenario: 中心请求当前节点所属执行
- **GIVEN** 请求经已认证 IM 连接到当前节点，指向该节点全局 Agent 的主执行或真实后代
- **WHEN** IM 发起原生轨迹读取或观察
- **THEN** Gateway 复核本机绑定和执行归属，通过运行时公开读取能力返回真实历史和观察更新。
- **AND** 不因读取而激活或创建 Agent、提交输入、执行工具或修改配置。

#### Scenario: 执行不属于该 Agent 或读取操作越界
- **WHEN** 请求指向其他 Agent 的执行，或要求提交、审批、取消、配置或其他非只读操作
- **THEN** 拒绝请求，不执行部分操作或尝试扩大权限。

### Requirement: 轨迹观察跟随查看生命周期，不改变任务生命周期

#### Scenario: 查看者离开或观察链中断
- **WHEN** IM 关闭某项观察，或其认证连接／节点连接／运行时中断
- **THEN** Gateway 释放对应读取与订阅，旧观察结果不能进入新观察。
- **AND** 不取消实际任务、不重发任务；恢复查看时从原生真实记录继续检查。

#### Scenario: 慢查看者不阻塞执行交付
- **WHEN** 某查看者无法及时接收轨迹更新
- **THEN** 该观察有界失败且可重新读取，不因此阻塞 Agent 执行或正常消息投递。

### Requirement: 原生附件副本不扩大原聊天访问权

#### Scenario: 读取来源于聊天的原生附件
- **WHEN** IM 请求原生记录引用的聊天附件
- **THEN** Gateway 提供可信来源供 IM 按原有媒体权限授权，授权通过后才返回对应字节。
- **AND** 来源无法证明时明确不可预览，不以文件路径或模型声明替代授权证据。

#### Scenario: 读取来源于工作区的原生图片
- **WHEN** 请求图片的可信来源为成功读图工具读取的所属工作区文件
- **THEN** 仅在原生记录确实引用该图片时提供预览；不接受查看者提交的任意文件路径。
- **AND** 来源记录失败使预览不可用，但不会阻断正常业务输入。

### Requirement: 断连及重连过程有安全持久诊断

托管 Node 的 gateway.log 记录节点、时间、阶段、可获的关闭码和安全原因、异常类型/分类、重试次数及退避、注册恢复与中断时长。前台运行可通过 stderr 留存同一诊断。不记录凭据、URL 或消息正文，未知远端关闭原因脱敏；不逐条记录正常心跳。

#### Scenario: 维护者追溯连接故障
- **WHEN** 节点发生连接失败、心跳超时或远端关闭
- **THEN** 持久日志可以关联断线、重试与注册恢复；未知原因明确为未知/脱敏，不捏造网络根因。

### Requirement: 节点在执行中心主动 RPC 前校验请求

#### Scenario: 已关联的请求缺少操作所需字段

- **WHEN** 已认证 IM 发来的已知命令缺少必需的业务身份或携带错误类型的参数
- **THEN** 节点拒绝执行该业务操作，不产生成功回执。原命令若支持明确失败回包，仍使用其已有的关联身份和结果类型。

#### Scenario: 独立升级期间读取合法旧报文

- **WHEN** 对端发送受支持版本的合法请求或回执，带有已允许的缺省字段或提供方扩展
- **THEN** 收端按该命令原有语义处理；回执只确认与其匹配的请求，未确认的持久操作保留恢复身份。
