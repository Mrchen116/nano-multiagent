# gateway (personal_assistant) - Routing and Delivery Specification

> 对齐: feat-1265
> 上级: [gateway (personal_assistant) Specification](spec.md)
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

入站触发、运行中插话、回复定位、会话映射、产品投递工具和用户可见失败反馈的 Gateway 契约。

## Requirements

### Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义

Gateway MUST 将普通 assistant 回复中的可交付图片与文字按原顺序交付到当前聊天；Agent 向已有原生 IM 聊天或已授权的外部通道会话（飞书私聊、「团队公开」飞书群聊、个人微信绑定本人私聊）以自身身份显式调用 `send_message` 时，可在 `local_images` 中传入绝对路径发送本地光栅图片（单图最多 10 MiB，静态图片且宽高各不超过 4096 像素），亦可在 `local_files` 中传入绝对路径发送通用本地文件（单文件最多 25 MiB、光栅图片最多 10 MiB，拒绝 0 字节文件），作为受保护附件或平台原生图片/文件消息随该次发送交付并同步至对应内部 IM 会话。卡片可依附件顺序引用同条消息的图片。支持本地 PNG/JPEG/WebP 产物和既有可获取受控图片。Agent 可直接引用获准读取并向目标发送的本地文件，不要求位于固定交付目录；附件引用本身不授予额外权限。显式发送沿用工具权限判断（含私有证据人工审批保护、协作范围前置拦截与公开过程卡片本机路径脱敏），普通图片回复执行同等发送权限判断。普通回复每气泡最多五个不同来源，显式发送中的已有附件、`local_images` 与 `local_files` 按 `attachments → local_images → local_files` 顺序合计最多五个位置，重复位置也计入上限，同组内重复路径不重复上传，均支持 `receipt_of` 回执查询恢复。

#### Scenario: 本地产物跨机器查看
- **WHEN** 用户请求 Agent 展示其通过工具准备的本地图片
- **THEN** 原聊天可以直接查看图片和说明，无需用户访问运行机器。

#### Scenario: 图片语法不绕过权限
- **WHEN** 回复引用无权读取或未准备为可交付产物的文件
- **THEN** 图片不发送，失败反馈给 Agent 按现有权限规则处理，用户正文不出现内部失败占位。

#### Scenario: 图文与文件投递保持入口路由
- **WHEN** 飞书或个人微信触发的 run 产生中间或最终图文/文件回复（含显式 `send_message(local_images / local_files)`）
- **THEN** 原外部聊天和内部影子会话收到等价图文与文件附件（外部平台以正文消息紧跟原生图片/文件消息呈现，影子会话合并为同一条带附件消息）
- **WHEN** 内部 IM 影子会话触发同类回复
- **THEN** 只在内部 IM 显示，不回写飞书或个人微信。

#### Scenario: IM 离线不阻塞飞书或微信图片与文件
- **GIVEN** 飞书或个人微信通道可用、中心 IM 暂不可用
- **WHEN** 普通或全局 Agent 在外部会话产生图片或通用文件发送，随后 IM 恢复
- **THEN** 外部聊天先收到图文或文件，节点本机暂存已验权媒体并在 IM 恢复后幂等补齐相同附件的历史（完成后释放本地暂存），不重复发送外部消息。

#### Scenario: 局部图片或文件失败
- **WHEN** 图片或文件不可读、为空、格式不支持、超限或上传失败
- **THEN** 该候选在发布前被拦截，具体失败对象、原因和修正方向返回 Agent；Agent 可修正后重新交付，用户不会收到内部错误占位或声称全部附件已发出的不完整成品。

#### Scenario: 普通文本和示例保持原语义
- **WHEN** Agent 回复纯文字或代码中的 Markdown 图片示例
- **THEN** 保持原有文字，示例不触发文件读取或图片发送。

#### Scenario: Agent 向已有聊天显式发送图片或通用文件
- **GIVEN** Agent 已有可投递的原生 IM 聊天目标或已授权外部通道目标（飞书私聊、「团队公开」飞书群聊、个人微信本人私聊）
- **WHEN** Agent 通过 `send_message` 发送其准备的本地图片或通用文件及说明
- **THEN** 目标会话与有读取资格的原生/影子会话成员可直接查看图片或下载文件，刷新后仍可回看；有效团队成员可读公开群附件，私密群/私聊非成员与其他无资格者持同一 URL 仍不能读取
- **AND** 同次投递重试复用原快照与上传回执，已知过时的群候选不准备外发资源；资源准备后提交前再次复核，过时草稿不公开，已准备资源不冒充已送达消息。

#### Scenario: 卡片和附件对应同一批图片
- **WHEN** Agent 显式提交本地图片及引用这些图片的解释卡片
- **THEN** 图片以指定顺序随消息交付，重复引用同一来源时只准备一次，公开正文和发送过程不披露本地路径

#### Scenario: PA 显式发送图片与文件
- **WHEN** PA 向非纯主人私有域原生 IM 会话或非主人飞书私聊发送本地图片或通用文件
- **THEN** 现有外发审核覆盖全部待发内容和真实受众（单条待审核静态图片支持最多 9 张、单张最多 10 MiB、合计最多 36 MiB，普通显式 `attachments`/`local_images`/`local_files` 数组槽位上限仍保持 5 个；发往非主人飞书私聊时，仅放行经审核的可审阅 UTF-8 文本 ≤ 256 KiB 与静态光栅图片，不可审阅二进制文件 fail-closed 拦截，飞书群聊继续禁止 PA 外发）。审核通过且发送前的受众与哈希复核一致时才向目标会话交付
- **WHEN** PA 向已绑定的主人原生私聊或主人飞书/微信外部单聊发送本地图片或合规通用文件（≤ 25 MiB）
- **THEN** 按本人私聊权限直接投递至目标单聊并同步影子会话附件

#### Scenario: 提交状态未知
- **WHEN** Agent 在发图或发文件回执丢失后以相同目标和 `receipt_of` 查询原操作
- **THEN** 已确认时返回原消息回执，未确认时保留真实状态，查询不重复发布消息

#### Scenario: 发送本地图片或文件需要人工确认
- **WHEN** 本地图片或文件发送的权限判定要求转人工且当前权限卡无法提供私有的待发证据
- **THEN** Agent 得到未发送状态和原因，群友不会收到可在不知晓待发对象时放行的权限卡或包含本地路径的通知

### Requirement: PA 为每条真人消息固定模型侧发生时间与实际入口

Gateway 对来自内置 Web IM 或外部 Channel 的真人消息，在不改变用户可见正文的前提下，为送入 Agent 的每条新 user message 固定一个稀疏 context envelope。时间优先采用 Channel 提供的消息发生时间；来源没有合法时间时，采用 Gateway 同步接受该消息时一次固定的接收时间；已知用户时区时，两者都按该消息发生时固定的用户时区呈现为带 offset 的 ISO 时间；未获得用户时区时保留明确 UTC，不猜测用户所在地。入口按该条消息实际经过的 Channel 标为 `Web IM`、`Feishu` 或 `WeChat`，不从共享 shadow conversation 推断，也不附加 Direct/Group、Bot ID、chat ID、host 或 IP。

同一消息在 group buffer、normal submit、active steer、retry 和 history replay 中复用同一个固定 envelope；本 requirement 不改变 active steer 的接受、消费、持久化、失败处理或恢复语义。群聊继续保留既有 `[sender]`；模型侧新增 context 不写入 IM message body。PA 顶层会话的 system prompt 只保留稳定 timezone，不再把 session 创建时刻称为当前时间；动态时间只随新真人 user message 追加。Heartbeat、cron、subagent 与内部通知不获得真人消息 envelope；没有选择该行为的 Coding CLI 保持既有 prompt/message semantics。

#### Scenario: 长会话中的新消息各自保留发生时间
- **GIVEN** 用户在同一 PA 会话的不同时间先后发送两条真人消息
- **WHEN** 后一条消息进入 Agent context
- **THEN** 两条消息各自携带固定的发生时间，Agent 可判断先后与时段
- **AND** system prompt 不把会话创建时刻继续表述为当前时间

#### Scenario: 来源时间优先且缺失时固定 Gateway 接收时间
- **GIVEN** 一条消息带有合法 Channel occurrence time，另一条没有合法来源时间
- **WHEN** Gateway 为两条消息建立 model context
- **THEN** 第一条采用 Channel occurrence time，第二条采用各自进入 Gateway 时一次固定的 receipt time
- **AND** 后续 buffer、retry 或 replay 不重新读取当前时钟

#### Scenario: 飞书历史补拉沿用消息原发生时间
- **GIVEN** Gateway 在一条飞书群触发消息前通过 provider history API 补拉到先前漏收的真人消息，且该历史消息带合法 create time
- **WHEN** 补拉消息进入 group buffer 并随触发消息提供给 Agent
- **THEN** 该消息采用 provider create time，而不是本次补拉或触发发生的时间

#### Scenario: 同一 shadow context 按逐消息实际入口标注
- **GIVEN** 飞书或个人微信聊天与 Web IM shadow conversation 共享同一 DSH session
- **WHEN** 用户先从飞书或个人微信发送消息，随后从 Web IM 继续
- **THEN** Agent 看到前一条来自 `Feishu` 或 `WeChat`、后一条来自 `Web IM`
- **AND** 两条消息都不因 conversation 的外部来源属性而被标成同一入口

#### Scenario: 群聊延续 sender 语义但不重复 chat type
- **GIVEN** Web IM 或飞书群聊中有多名参与者发送消息
- **WHEN** buffered 与当前消息一起进入 Agent context
- **THEN** 每条新消息同时保留实际 Channel、固定时间与既有 `[sender]`
- **AND** envelope 不额外输出 Direct/Group 或内部 routing identity

#### Scenario: model envelope 不污染用户可见正文
- **WHEN** 用户在 Web IM、飞书、个人微信或 shadow conversation 查看、复制或搜索消息
- **THEN** message body 仍是用户原文，不含模型侧 time/Channel prefix

#### Scenario: 功能启用前的旧历史不补造 context
- **GIVEN** 既有 transcript 或 group buffer row 没有可靠 occurrence time/actual Channel marker
- **WHEN** 功能启用后继续原 conversation
- **THEN** 旧内容保持原样，不用当前时间或当前入口补 stamp
- **AND** 此后新收到的真人消息开始使用固定 envelope

#### Scenario: 自动输入保留各自来源
- **WHEN** Heartbeat、Cron、子 Agent 或内部通知产生消息
- **THEN** 消息保留各自可信的来源与发生时间，不附加真人消息的 time/Channel envelope。

### Requirement: 入站消息按四步决策路由并回发原通道原目标

聊天路由先应用协作范围。下列聊天触发和回发场景以消息已获准送达为前提。

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 Agent 身份解析与未知 Agent 拒绝适用于两种模式；global 的入站持久接受后交 Inbox，不预建等待主模型回复的聊天消息。

任一通道（外部 IM 或内置 Web IM）收到一条入站消息时，Gateway 依次决策：路由到哪个 Agent、用哪个会话、是否串行排队、回复发回哪个通道目标。同一会话的回复**只**回发原通道原目标，不跨通道混发。idle 看门狗按 **liveness 心跳**判定一轮是否仍有进展——执行静默长工具、等待主模型返回和自动整理上下文三类“活着但安静”的窗口都有周期性 liveness 心跳，看门狗不再以“无业务输出事件”判卡死；等待用户权限决策同样依赖持续 liveness。只有判定窗口内既无业务事件也无 liveness 心跳时才判失去进展并收尾；`permission_resolved` 是审批结束事件，不是运行失活。

#### Scenario: 直聊消息被默认 Agent 处理并把回复发回原通道
- **GIVEN** 一个配置了至少一个 Agent 的 Gateway,且消息未显式指定 `agent_id`
- **WHEN** 终端用户经某通道发来一条直聊消息
- **THEN** 消息被路由到命中的 Agent(显式 `agent_id` → channel/chat 绑定 → 节点默认 Agent),交内核执行, 最终 Agent 回复经原通道的出站路由回发到发起会话

#### Scenario: 同会话轮次串行、不同会话并行
- **WHEN** 一个会话已有回复在执行，其他会话也收到消息
- **THEN** 同一会话中需要另起回复的消息按序处理，其他会话可独立推进。当前轮次采纳新输入的时机见[忙时插话](#requirement-agent-正在回复时用户仍能继续发消息并被及时采纳)。

#### Scenario: 失去 liveness 后释放同会话队列
- **GIVEN** 同一会话的前一轮已开始运行,但在判定窗口(120 秒)内既无业务事件也无任何 liveness 心跳,另一条需要独立回复的消息仍在等待
- **WHEN** Gateway 判定前一轮失去进展
- **THEN** Gateway 取消前一轮并上报失败,随后消费后一条消息,不得让该会话永久阻塞

#### Scenario: 执行静默长命令期间不被 idle 看门狗误杀
- **GIVEN** 某轮正在执行一个耗时远超判定窗口、其间无标准输出的命令
- **WHEN** 命令持续在执行(有周期性 liveness 心跳)
- **THEN** 该轮不被看门狗取消,命令跑完结果正常返回

#### Scenario: 等待 LLM 返回期间不被 idle 看门狗误杀
- **GIVEN** 某轮长时间等待 LLM 返回但连接活着(有周期性 liveness 心跳)
- **WHEN** 等待时长超过判定窗口
- **THEN** 该轮不被看门狗误判卡死

#### Scenario: 自动整理上下文期间不被 idle 看门狗误杀
- **GIVEN** 某轮正在自动整理过长上下文且摘要仍正常推进（有周期性 liveness 心跳）
- **WHEN** 等待时长超过判定窗口
- **THEN** Gateway 不把该轮误判为 idle 超时
- **AND** 该轮后续普通消息连同已有上下文照常进入对话并得到正常回复

#### Scenario: 等人工权限决策期间不被 idle 看门狗误杀
- **GIVEN** 某轮已发起一个需要授权的工具,正等待用户在权限卡片上决策
- **WHEN** 用户离开或关闭页面，但运行时仍持续发出该轮的 liveness 心跳
- **THEN** 该轮不被 idle 看门狗取消；用户随后批准则工具正常执行
- **AND** 审批等待与其他执行阶段使用同一 liveness 判据；运行时死亡、断连或心跳停止仍会超时，不因一张旧权限卡永久免检

#### Scenario: 路由到未知 Agent 被拒
- **WHEN** 入站消息显式指定一个 Gateway 未注册的 `agent_id`
- **THEN** Gateway 拒绝该路由(返回明确错误),不创建会话也不执行

#### Scenario: 同群跨账号输入保持真实身份
- **GIVEN** 不同账号与该 Gateway 的 Agent 共同参与一个 IM 群
- **WHEN** 群内不同的人按既有规则向该 Agent 发消息或插话
- **THEN** 消息保留实际发送者，按同一聊天和 Agent 执行上下文处理，回复回到该群；不会因发送者不是 Gateway 管理者而另建会话或忽略输入。

### Requirement: Gateway 为已接收的普通消息维持可见恢复交付

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 未摄取正文留在持久 Inbox，恢复其信号与主上下文，不创建按原聊天自动投递的恢复 batch。

Gateway 在非用户终态前已接受、但尚未进入模型上下文的普通消息，必须在 执行运行时给出可验证的恢复 batch 后继续由原聊天交付；恢复的最终文本一次发送，已接受消息各自只收到一次 terminal delivery status。

#### Scenario: 真中断前已接收的插话由同一聊天继续交付
- **GIVEN** Agent 的当前 run 确实因非用户原因终止，且 Gateway 已接受一条尚未进入模型上下文的普通消息
- **WHEN** 执行运行时创建并结算该消息的关联恢复 batch
- **THEN** Gateway 在原聊天接收恢复 run 的结果并一次完成该普通消息
- **AND** 用户不必重发，也不会收到超时或重复回复

#### Scenario: 无法验证或无法创建恢复 batch 时明确收口
- **GIVEN** Gateway 正在等待已接受普通消息的恢复 batch
- **WHEN** 执行运行时明确结算为无 successor/无法恢复，或后继 descriptor 与已接受消息不匹配
- **THEN** Gateway 只将尚未恢复的消息收口为失败并释放会话
- **AND** 不把无关 run 的输出投到原聊天，也不无限等待

#### Scenario: 显式控制命令不进入恢复
- **GIVEN** 某会话有活动 run 或正在等待恢复的已接受普通消息
- **WHEN** 用户发送精确 `/stop` 或精确 `/new`
- **THEN** Gateway 分别保持既有停止或重开语义，并抑制已知恢复 run 的可见输出
- **AND** 其他自然语言文本仍按普通消息处理，不触发停止或重开

### Requirement: 群聊新消息按各 Agent 的接收策略触发，控制命令按目标生效

两种模式先按协作范围过滤，再处理命令和优先级：处于「团队公开」（`team`）的 Agent 可接收所参与群的消息；处于「项目级」（`project`）的 Agent 可接收所参与未解散站内私密群的消息（不参与公开群）；处于「私有」（`owner_only`）的 Agent 仅接收同主人私密专属群（仅含主人本人及同主人名下 Agent）的消息，不接收任何含外部成员群聊的消息。下述群背景自动带入、按群创建 Session、普通正文/过程气泡及 `/new` 的重开效果适用于 `single_thread`；global 将可见更新存入 Inbox，仅有效实时触发推进唤醒，不自动摄取正文；命中的 global Agent 对 `/new` 在原聊天明确答复不支持。全局模式对应行为以 [global-agent](global-agent.md) 为准。

允许接收该群消息时，私聊、真实提及、回复或引用本 Agent 及时触发，普通群消息累计到下次高优或十分钟。触发后仍可按相应工作模式保持静默。裸 `/stop` 与内置 Web IM 群聊中的精确裸 `/new` 独立于普通消息策略：前者中断实际触达的活动 Agent，后者按各 Agent 的工作模式处理。`/compact`、`/compact <关注点>` 和 `/effort <level>` 仍须明确指向目标 Agent。

#### Scenario: 团队协作、项目级私密群与专属私密群下未点名的普通群消息作为背景
- **GIVEN** 一个 `single_thread` Agent 在其有权接收的群中（「团队公开」群、「项目级」所参与的未解散私密群，或「私有」下的同主人私密专属群）
- **WHEN** 群里来了一条未提及或回复该 Agent 的普通消息
- **THEN** 暂存为该群背景。同群下一条高优或十分钟先到者使其取得积压；忙时在下一次模型请求前取得，空闲时有积压才启动。跨群正文分隔，同批只交付一次，且不将该群会话劫持绑定为主人心跳主会话。

#### Scenario: 群聊被 @提及触发并把上下文带入当轮
- **GIVEN** 该 Agent 的群上下文 buffer 里已缓冲了若干条未点名消息
- **WHEN** 群里来了一条 @该 Agent 的消息
- **THEN** Gateway 创建/复用该群会话,把缓冲的消息(各带 `[sender]` 前缀)与当前消息一并提交给内核执行

#### Scenario: 群聊 Agent 输出 NO_REPLY 时不发言
- **WHEN** 群聊一轮运行的最终回复文本为 `NO_REPLY`
- **THEN** Gateway 不把 token 作为正文 delta 投递;若该轮已有用于 running/工具过程的 provisional 气泡则在终态回滚,最终不留下消息行、列表摘要、未读数或桌面通知

#### Scenario: 群聊 Agent 互相 @ 的 fan-out 回复输出 NO_REPLY 时不发言
- **GIVEN** 群聊里 Agent A 的回复 @ 了 Agent B,把 B 拉起(agent-to-agent fan-out),或某 Agent 的后台任务在群聊会话产生回复
- **WHEN** 被拉起的 Agent 判断无需接话,输出 `NO_REPLY`(或心跳静默 token `HEARTBEAT_OK`)
- **THEN** Gateway 对该 fan-out / 后台投递同样抑制,用户在群里看不到 `NO_REPLY` 字面量,该消息也不落库
- **AND** 静默 token 不作为 Agent 发言继续 fan-out,其他 Agent 的群上下文 buffer / run 不得收到该 token

#### Scenario: Web IM 群聊裸 `/new` 按各 Agent 工作模式处理
- **GIVEN** 一个含 single_thread Agent 的内置 Web IM 群聊，其中该 Agent 有权接收该群消息
- **WHEN** 用户发送精确的裸 `/new`
- **THEN** 每个 single_thread Agent 分别重开自己的群会话并在原群确认；Global Agent 反馈不支持重置并保留其原工作上下文
- **AND** 重开后，面向该 single_thread Agent 的普通消息不携带其旧群会话上下文

#### Scenario: 群聊压缩仍需明确目标
- **GIVEN** 一个有权接收该群消息的 Agent 在某群聊中
- **WHEN** 用户发送未 @该 Agent、也非回复该 Agent 的 `/compact` 或 `/compact <关注点>`
- **THEN** Gateway 不压缩该 Agent 的群会话，也不发送控制确认
- **WHEN** 用户通过结构化 mention、文本 `@Agent` 或回复该 Agent 发送 `/new`、`/compact` 或 `/compact <关注点>`
- **THEN** Gateway 只在被指向 Agent 的群会话上执行命令，并在同一群返回控制确认

#### Scenario: 群聊推理档位始终需要明确目标
- **GIVEN** 群内一个或多个 Agent 有权接收该群消息
- **WHEN** 用户发送指向 Agent A 的 `/effort <level>`，Gateway 向参与者 fan-out relay
- **THEN** 只有 Agent A 处理该命令；其他 Agent 不创建会话、不改写 session effort，也不把命令交给模型

### Requirement: 用户可用文本命令切换当前 Agent 会话

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 命令路由与入站幂等仍通用；global 的 `/new` 拒绝不重置主上下文。

Gateway 在已路由的 direct chat，或明确指向 Agent 的 group chat 中，把精确的 `/new` 作为当前 Gateway session 的新会话命令。命令确认留在原聊天，既有可见历史不删除；后续普通消息使用新的 DSH session。若原 session 正在执行，Gateway 先撤销并收敛旧 run 的所有尚未完成用户可见输出，再中断它；已排队但尚未提交的旧输入不能在新会话执行，旧 run 的 stream、final reply 或 external mirror 也不得在新会话确认之后抵达。`/new` 之外带有额外文本的 slash 消息按普通用户消息处理。

#### Scenario: `/new` 保留可见历史并切换后续上下文
- **GIVEN** 用户与某 Agent 已在一个 direct chat 中进行多轮对话
- **WHEN** 用户发送精确的 `/new`
- **THEN** 原聊天显示开始新会话的确认，既有可见消息仍可阅读
- **AND** 后续普通消息由新的 DSH session 处理，不携带旧会话上下文

#### Scenario: 运行中开始新会话
- **GIVEN** 当前 Gateway session 有正在执行或已接受但尚未提交的用户工作
- **WHEN** 用户发送 `/new`
- **THEN** Gateway 中断已执行的旧 run，丢弃未提交的旧输入，并确认旧操作已停止且新会话已就绪
- **AND** 不再向该聊天投递旧 run 的 stream、final reply 或 external mirror，也不把旧输入提交到新 DSH session
- **AND** 若旧 run 已有 provisional bubble，Gateway 在新会话确认前将其以无正文的终态关闭或丢弃

#### Scenario: 重放同一入站 `/new` 不重复切换会话
- **GIVEN** Gateway 已成功处理一个带稳定入站 identity 的 `/new`
- **WHEN** 外部 provider 或 relay 重放同一条入站消息
- **THEN** Gateway 复用第一次的新会话结果和控制确认
- **AND** 不创建第二个 DSH session，也不因第二次切换丢弃第一次切换后的用户输入

#### Scenario: 新会话发布失败不吞掉旧 run 输出
- **GIVEN** 当前 Gateway session 的 old run 已产生一条尚未投递的 stream、terminal reply 或 external mirror
- **AND** 用户发送 `/new` 后，Gateway 已临时暂停该 old run 的可见输出
- **WHEN** 新 DSH session 无法持久发布为当前 binding
- **THEN** Gateway 保持原 binding 与后续上下文，不发送“已开始新会话”确认
- **AND** 暂挂的 old run output 以原 identity 恰好一次恢复投递，old run 后续输出仍可见

### Requirement: 用户可安全地手动压缩当前 Agent 会话

以下按聊天寻址及 `/new` 切换的 Scenario 适用于 `single_thread`；global 将相同 focus、幂等、FIFO 预留、失败不改上下文和来源反馈作用于主 Session。消息被读入/提交的执行不得越过压缩预留边界，接收 Inbox 本身不被阻塞。全局模式对应行为以 [global-agent](global-agent.md) 为准。

Gateway 在已路由的聊天中把精确的 `/compact` 和 `/compact <关注点>` 作为当前 DSH session 的手动压缩命令。非空关注点仅指导这次摘要保留重点；它不作为普通用户 turn 写入会话。无论当前 session 是否有 active 或 queued work，Gateway 都接受该命令并立即预留其 FIFO 位置：在此前工作完成后执行压缩，且后续普通消息不得越过该压缩边界。若 `/new` 在已排队的压缩执行前切换会话，Gateway 不在新会话上执行该旧压缩，并在同一聊天说明其未执行。Gateway 在同一聊天明确区分成功、无需压缩、未执行和失败；失败不得改变调用前上下文。其他 slash 文本按普通用户消息处理。

#### Scenario: 空闲会话按关注点压缩
- **GIVEN** 当前聊天已有可压缩的历史，其中含认证方案和未完成事项
- **WHEN** 用户发送 `/compact 保留认证方案与未完成项`
- **THEN** Gateway 在原聊天确认已按该关注点压缩
- **AND** 随后的 Agent run 可从压缩摘要延续认证方案和未完成事项，关注点本身不成为一条普通 user message

#### Scenario: 当前没有可压缩会话
- **GIVEN** Gateway 尚未为当前聊天建立 DSH session，或已有 session 但没有新的可压缩历史
- **WHEN** 用户发送 `/compact`
- **THEN** Gateway 在原聊天说明无需压缩
- **AND** 不为该 no-op 创建空 DSH session，也不改变已有会话上下文

#### Scenario: 忙碌时压缩排队并成为后续消息的 FIFO 屏障
- **GIVEN** 当前 session 有 active 或 queued run
- **WHEN** 用户发送 `/compact`
- **THEN** Gateway 接受该命令并预留 FIFO 位置，待此前工作完成后在该 session 上执行压缩
- **AND** 该命令之后到达的普通消息在压缩完成后才执行，不得越过压缩边界
- **GIVEN** 当前 session 空闲但手动压缩无法生成或持久提交摘要
- **WHEN** 用户发送 `/compact`
- **THEN** Gateway 报告压缩未完成，后续运行仍使用压缩前上下文

#### Scenario: `/new` 不执行先前排队的压缩
- **GIVEN** 当前 session 有尚未执行的 `/compact`
- **WHEN** 用户在该压缩执行前发送 `/new`
- **THEN** Gateway 切换到新 DSH session，且不在新会话或旧会话执行该先前排队的压缩
- **AND** Gateway 在原聊天说明该压缩请求未执行

#### Scenario: 重放同一入站压缩不产生第二个压缩边界
- **GIVEN** Gateway 已成功处理一个带稳定入站 identity 的 `/compact <关注点>`
- **WHEN** 外部 provider 或 relay 重放同一条入站消息
- **THEN** Gateway 复用第一次的压缩结果和控制确认
- **AND** 当前 DSH session 不产生第二个 compaction record，关注点不作为重放 identity

### Requirement: /stop 控制命令中断当前运行

聊天控制仅对当前协作范围内的输入生效。

命令语法、实际触达范围和原聊天反馈适用于两种模式。以下“当前运行/会话”在 single_thread 指聊天绑定，在 global 指实际触达 Agent 的主工作上下文；global 控制记录归工作轨迹，停止不清 Inbox，也不新增对子任务的级联停止。全局模式对应行为以 [global-agent](global-agent.md) 为准。

终端用户发 `/stop`(支持 `/stop`、`@agent /stop`、`/stop @agent` 形式)可中断该会话当前活动运行;无活动运行时返回友好提示而非报错。

#### Scenario: /stop 中断正在执行的运行
- **GIVEN** 某会话有一轮正在执行
- **WHEN** 用户向该会话发 `/stop`
- **THEN** 当前运行被中断,用户收到「已停止当前操作。」,该 /stop 动作记入会话历史

#### Scenario: 无运行时 /stop 返回友好提示
- **WHEN** 某会话当前无活动运行而用户发 `/stop`
- **THEN** 用户收到「当前没有正在执行的操作。」,不抛错

#### Scenario: 群聊裸 /stop 不受 @ 提及门控限制
- **GIVEN** 群里某 Agent 使用团队协作 且正在运行
- **WHEN** 用户发裸 `/stop`(不 @ 任何 Agent)
- **THEN** 该 `/stop` 仍送达群内 Agent 并中断正在运行的那个;当前无运行的 Agent 不受影响、不在群里发任何反馈(幂等无副作用)

### Requirement: Agent 正在回复时，用户仍能继续发消息并被及时采纳

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 忙时接收至 Inbox，由主 Agent 自主读取，不强制把新正文注入安全边界。

用户不必等 Agent 把当前这条回复彻底做完，就能再发消息；Agent 会尽快把新消息纳入考虑，而不是把它晾到当前回复结束之后才理。

#### Scenario: Agent 忙着做事时插一句，很快被采纳
- **GIVEN** Agent 正在回复用户的上一条消息（在一步步做一件要花点时间的事）
- **WHEN** 用户在它还没回复完时又发一条消息
- **THEN** Agent 很快把这条新消息纳入考虑并据此调整方向，而不是等当前这件事整个做完才理它

#### Scenario: 插话不打断 Agent 手头正在做的事
- **GIVEN** Agent 手头有一件事正在做（哪怕这件事很慢、在重试）
- **WHEN** 用户在此期间插一句
- **THEN** Agent 手头这件事照常做完，这条插话在它做完手头这步之后才被采纳（不被硬生生打断）

#### Scenario: 连发多条，按发送顺序全部被听到
- **GIVEN** Agent 正在回复用户
- **WHEN** 用户在它回复完之前一连发了好几条消息
- **THEN** 这些消息按发送先后全部被 Agent 纳入考虑，不丢、不乱序

#### Scenario: Agent 空着时发消息，照常回复
- **GIVEN** Agent 当前没有在回复任何东西
- **WHEN** 用户发一条消息
- **THEN** Agent 照常开始回复，和一直以来一样

#### Scenario: 群里插话，发言人身份和上下文不丢
- **GIVEN** 一个群聊里 Agent 正在回复
- **WHEN** 某个成员在它回复期间插一句
- **THEN** Agent 看到的这条插话仍带着「谁说的」以及群里该有的上下文，和平时在群里收到消息一样（群聊体验不变）
- **AND** 即使几个成员几乎同时插话，每条插话各自的「谁说的」和上下文都完整保留，不会互相串掉或丢失

### Requirement: 对插话的回复出现在插话下方，并随 Agent 做事逐步显示

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 的过程与轮次归工作页，聊天仅显示显式发出的消息。

#### Scenario: 对插话的回复排在插话下方，并随做事逐步显示
- **GIVEN** Agent 正在回复用户，会话里已经有它这条回复
- **WHEN** 用户在它回复期间又发一条消息
- **THEN** Agent 针对这条新消息的回复出现在这条新消息**下方**（按发送先后排），并随 Agent 一步步做事在那里逐步显示出来，直到给出最终回复
- **AND** 用户发这条新消息**之前** Agent 已经在说/在做的那部分，仍留在上一条回复里，那条回复正常结束

### Requirement: 配置更新不改变正在进行的回复与被其采纳的插话

Gateway 为正在进行的回复保持其开始时的 Agent 运行配置。配置更新期间到达、且成功被当前回复采纳的插话继续属于同一配置代次；只有随后真正开始的新回复使用最新配置。

#### Scenario: 回复进行中修改配置
- **GIVEN** Agent 正在使用配置 A 回复
- **WHEN** 用户把 Agent 更新为配置 B
- **THEN** 当前回复继续使用 A，下一轮新回复使用 B

#### Scenario: 配置更新后的插话进入当前回复
- **GIVEN** 当前回复使用配置 A，Agent 已更新为 B
- **WHEN** 用户插话被当前回复采纳
- **THEN** 该插话与当前整轮继续使用 A，不在同一轮中混入 B

### Requirement: 实际配置边界最终可靠同步到 Web IM

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 采用新配置的事实归主 Session 的工作轮次，使用工作记录的持久同步，不伪造聊天/用户消息锚点；纯展示变化和保存失败仍不产生边界。

当既有聊天的一轮新回复首次采用不同的有效运行配置时，Gateway 为该聊天和首条用户消息产生稳定、可重试的配置边界事实。IM 暂时离线或 Gateway 重启不会永久丢失该事实；重复投递不会产生重复边界。外部 channel 的业务回复不因 IM 暂时离线而被阻塞，恢复后其 Web IM 影子聊天补齐边界，外部平台不收到伪造消息。边界只携带定位、幂等和代次证明所需的非敏感身份。

#### Scenario: Web IM 新回复采用新配置
- **GIVEN** 既有 Web IM 聊天的有效运行配置已改变
- **WHEN** 首条用户消息真正开始使用新配置
- **THEN** Gateway 把配置边界关联到该聊天和该用户消息，供 IM 持久显示

#### Scenario: IM 断线后最终补齐唯一边界
- **GIVEN** Gateway 已实际采用新配置，但 IM 连接暂时不可用
- **WHEN** IM 连接恢复，或 Gateway 在恢复前重启
- **THEN** 同一配置边界最终投递成功且至多显示一次

#### Scenario: 外部 channel 不等待 Web IM 标记
- **GIVEN** 用户在外部 channel 的既有对话中触发新配置，IM 暂时离线
- **WHEN** Agent 完成回复
- **THEN** 回复照常发回外部 channel
- **AND** IM 恢复后影子聊天补齐原用户消息、Agent 回复与其前唯一配置边界，外部 channel 不收到边界文本

#### Scenario: Gateway 在影子同步中断后恢复
- **GIVEN** 外部消息已进入本地可恢复同步流程，IM 写入某一步后 Gateway 尚未记录成功
- **WHEN** Gateway 重启并重放同一外部事件
- **THEN** IM 复用同一影子聊天、用户消息和 Agent 回复，配置边界仍唯一且锚点正确

#### Scenario: 纯展示变化与保存失败不产生边界
- **WHEN** Agent 只发生展示信息变化，或配置保存没有成功
- **THEN** Gateway 不产生实际运行配置边界

### Requirement: 会话映射与实际运行配置状态持久化，进程重启后续接不丢历史

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 按 Agent 持久绑定唯一主 Session，已读取的不同聊天内容可在该上下文关联使用；不迁移旧聊天绑定或合并旧历史。

Gateway 持久化聊天与内核会话的绑定及该聊天实际采用的运行配置身份。配置更新不删除绑定；同一聊天在原内核会话应用最新配置。进程重启后恢复同一绑定、历史与实际配置状态。升级前没有配置身份的旧绑定惰性建立基线，不因部署升级产生虚假配置提示。

#### Scenario: 重启后同一通道会话续接原内核会话
- **GIVEN** 某通道聊天已绑定内核会话并跨过一次配置更新
- **WHEN** Gateway 重启后同一聊天再来消息
- **THEN** 恢复原内核会话及实际配置状态，保留配置边界两侧历史，不退回旧配置

#### Scenario: Agent 配置更新不删除休眠聊天绑定
- **GIVEN** 同一 Agent 有多个已持久化聊天，其中一些休眠
- **WHEN** Agent 运行配置更新
- **THEN** 这些绑定均保留；休眠聊天在自己下一次新回复时才采用最新配置

#### Scenario: 旧绑定首次恢复不产生虚假边界
- **GIVEN** 升级前绑定没有持久运行配置身份
- **WHEN** 升级后首次恢复并继续该聊天
- **THEN** Gateway 建立兼容基线并延续原会话，不仅因软件升级产生“Agent 配置已更新”边界

#### Scenario: 不同聊天保持隔离
- **GIVEN** 同一 Agent 有直聊、群聊和外部 channel 多个独立聊天
- **WHEN** 配置更新后各自继续
- **THEN** 每个聊天只延续自己的历史和配置边界，不读取其他聊天内容

#### Scenario: 未知会话键返回空绑定
- **WHEN** 查询从未绑定的会话键
- **THEN** 返回空绑定且无副作用

### Requirement: 内核中的产品工具可把 Agent 产出的消息投递到目标会话

以下工具显式指定目标、权限校验和真实投递结果适用于两种模式。当前群来源的复核适用于 single_thread；global 按其目标群已接收范围复核，无隐含当前聊天。全局模式对应行为以 [global-agent](global-agent.md) 为准。

内核中运行的产品工具(如 `send_message`)可把 Agent 产出的消息投递到另一目标会话;模型参数 `target` 使用聊天成员的短 `user_id` 或短 `conversation_id`，人和 Agent 均以 `user_id` 联系。外部 Inbox 在镜像尚未同步时返回的临时 `local:` 目标也可原样用于回复，Gateway 在同步恢复后解析到原聊天。Gateway 经 live IM 连接路由到目标会话,目标直聊不存在且符合该 Agent 可见与协作范围时创建、已存在则复用;当发送方 Agent 处于「私有」（`owner_only`）且目标为外部同事或含外部成员会话，或处于「项目级」（`project`）且目标为公开群或无共同未解散私密群的圈外成员时，IM 明确拒绝并返回对应范围限制说明；IM 连接不可用时返回明确错误而非静默丢弃。

#### Scenario: IM 在线时投递成功并回执
- **GIVEN** Gateway 的 IM 连接已激活且目标符合发送方 Agent 的协作范围（「团队公开」、「项目级」下的同项目私密群/成员及内部会话，或「私有」下的主人及同主人内部会话）
- **WHEN** 工具发起投递 `{target, text}`
- **THEN** 消息经 IM 连接投递到目标会话,投递返回 `ok=True` 与目标会话标识

#### Scenario: 私有或项目级助手向越界目标投递被明确拒绝
- **GIVEN** 发送方 Agent 处于「私有」（`owner_only`）或「项目级」（`project`）
- **WHEN** 「私有」助手尝试向外部成员或含外部成员会话投递，或「项目级」助手尝试向公开群或未共享任何未解散私密群的圈外成员发起投递
- **THEN** 投递被拒绝且不产生对外消息，返回明确说明当前协作范围限制的错误信息

#### Scenario: IM 连接不可用时返回明确错误
- **WHEN** IM 连接缺失或未连接时收到投递请求
- **THEN** 投递返回 `ok=False` 并附带错误说明(不静默丢消息)

#### Scenario: 缺必填字段时拒绝投递
- **WHEN** 投递请求缺 `text` 或 `target`
- **THEN** 投递返回 `ok=False` 与字段校验错误

#### Scenario: 当前群工具发送遇到尚未采纳的新消息
- **GIVEN** 当前群运行的发送工具准备向同群投递正文
- **WHEN** 该运行在投递提交前接受了本轮尚未采纳的新消息
- **THEN** 工具明确回报正文未发送、需要结合新消息继续处理，不产生群发言；之后仍由原运行按原回复规则继续
- **AND** 网络失败保留原错误语义，不把未发送当成功回执

### Requirement: 后台任务完成后 Gateway 把 Agent 回复中继回原 IM 对话

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准。 global 的后台结果与主 Agent 综合正文归工作轨迹；只有显式发言进入聊天，不按最后聊天自动回传，也不另复制一份 Inbox 通知。

用户让 Agent 后台执行长任务后，主轮先回复已启动；任务结束时，Gateway 把消费该 `<task-notification>` 后产生的普通 Agent 回复投递回原 IM 对话。既有 background Bash 继续以第二条文本回复送达。对内置 Web IM 的后台 subagent / Workflow，回复还携带与 notification 同源的结构化后台返回，让用户核对原始 result 或 error 与来源；对不提供内部过程时间线的外部 IM，继续只投递普通文本。重复投递经稳定 identity 去重，不产生重复消息或重复后台返回。

#### Scenario: 后台 Bash 完成后用户在 IM 对话收到包含结果的第二条回复
- **GIVEN** 用户经 IM 直聊让 Agent 后台执行一个命令（如 `run_in_background: sleep 30 && echo X`）
- **WHEN** 主轮返回“已启动”，任务在后台完成
- **THEN** 用户在同一 IM 对话收到第二条 Agent 回复，内含后台任务输出（如“X”）
- **AND** 本 unit 不要求该 Bash 回复增加结构化后台返回过程项

#### Scenario: 后台 Agent 完成后 Web IM 收到正文与可归因返回
- **GIVEN** 用户经 Web IM 让 Agent 以 `run_in_background=true` 派发一个 subagent
- **WHEN** 主轮已返回“已启动”，subagent 稍后完成并由 parent 生成综合回复
- **THEN** 用户在同一对话收到第二条普通 Agent 回复
- **AND** 该回复同时携带 subagent 的 task/agent identity、status、未经主 Agent 改写的 result/error、usage、duration 与 output artifact

#### Scenario: 后台 Workflow 使用相同投递通路
- **GIVEN** 用户经 Web IM 启动一个 Workflow
- **WHEN** Workflow completed、failed 或 stopped，parent 生成综合回复
- **THEN** Gateway 用相同消息 sidecar 携带 Workflow task/run identity、terminal value、usage、diagnostics 与 resume hint
- **AND** 不把 terminal 当作 launch ToolCall 的后续更新

#### Scenario: 后台 Workflow 终态 continuation 使用原 parent session runtime
- **GIVEN** Workflow 所属 parent session 的持久 runtime 选择了特定 model 与 effort，且该 session 在终态通知到达时没有 active run
- **WHEN** Gateway 因该通知启动普通综合回复
- **THEN** continuation 使用原 parent session 持久化的 model 与 effort
- **AND** 不回落到进程默认模型，也不借用其他 session 的 runtime

#### Scenario: 外部 IM 保持普通文本回复
- **WHEN** 同一后台返回来自飞书等外部 channel
- **THEN** Gateway 仍把主 Agent 的普通文本回复发回原聊天
- **AND** 不新增外部卡片、raw XML 或 Web 专用过程字段

#### Scenario: Gateway 重启不产生重复的后台回复
- **GIVEN** 某后台任务回复及其结构化返回已投递到 IM 对话
- **WHEN** Gateway 重启后同一 task 的事件被重放
- **THEN** 该对话中不出现重复的第二条回复，同一消息中也不出现重复后台返回

### Requirement: self-evolution 维护过程不作为 Agent 聊天文本投递

Gateway 只把含非空真实更新对象的 self-evolution structured result 作为既有 system notification 投递；飞书触发时，该产品化更新通知按普通消息的触发源路由在原 chat 显示一行等价 Bot 文本。review side-chain 的 prompt、工具过程、完成确认、无更新说明与失败文本均属于后台维护信息，不形成内部 IM 或外部 channel 的普通 Agent 消息。该隔离不改变普通后台 Agent 明确面向用户产生结果的投递语义。

#### Scenario: memory review 完成后只显示 structured notice

- **GIVEN** 用户的一轮正常聊天触发后台 memory review
- **WHEN** review 保存 memory 并生成完成确认
- **THEN** 用户只收到正常 Agent 回答与既有 memory-updated system notification；飞书触发时原 chat 收到同一结果的一行 Bot 通知
- **AND** 不收到 review prompt、工具状态或完成确认的普通聊天气泡

#### Scenario: 无更新或失败的 review 保持私有

- **WHEN** self-evolution review 得出无需更新或执行失败
- **THEN** 用户不收到 `Nothing to save.`、错误文本或其他 side-chain 回复
- **AND** 该后台结果不改变前台回答的完成状态
- **AND** 没有成功的 memory/skills 写操作时不产生 system notification

#### Scenario: 普通后台 Agent 结果继续投递

- **WHEN** 非 self-evolution 的后台 Agent 按既有语义产生用户可见文本
- **THEN** Gateway 继续把该文本投递到原内部 IM 或外部 channel

### Requirement: agent 回复失败时即时反馈真实原因

本条以下按聊天绑定、处理和自动展示的规则及 Scenario 适用于 `single_thread`。全局模式对应行为以 [global-agent](global-agent.md) 为准：global 在对应工作轮次记录真实失败/中断状态的同时，由宿主向 IM 上报运行健康态及入站处理失败的结构化分类元数据，由 IM 持久生成带明确主语的系统提示（不把发送方消息倒退标为失败），节点断连时显示不可确认或离线。

当一轮 agent 回复因故无法完成时,Gateway 即时把该条回复在消息级翻为失败态并附带可读的真实失败原因, 归属到对应 agent。该即时反馈不依赖 IM 的 idle 看门狗;看门狗仅在「整个节点失联、无法发出任何反馈」时作为最后兜底。

#### Scenario: run 失败即时翻为失败态
- **GIVEN** 用户向某 agent 发了一条消息,该 agent 开始回复
- **WHEN** 这一轮回复在中途失败(例如超长会话腾挪后仍无法继续)
- **THEN** 该条回复在数秒内翻为失败态,携带可读的真实失败原因,并归属到该 agent
- **AND** 用户无需等待约两分钟才看到一句笼统的「relay idle」超时提示

#### Scenario: 节点失联时看门狗仍兜底
- **GIVEN** 一条 agent 回复处于进行中
- **WHEN** 整个节点失联、无法发出任何终态反馈
- **THEN** IM 的 idle 看门狗在静默窗口后仍把该回复兜底翻为失败,避免其永久停在进行中

### Requirement: 内置当前群运行在发言提交前复核已接受消息

本条当前群上下文、插话和过程分段规则及 Scenario 适用于 `single_thread`。global 没有隐含当前群，其显式发送执行独立的目标群复核。全局模式对应行为以 [global-agent](global-agent.md) 为准。

仅内置普通群运行启用；普通正文、同群发送工具及回到该群继续运行的后台结果采用相同规则。复核只处理已按原策略被当前运行接受的新消息，不新增静默许可、触发条件或冲突暂停。

#### Scenario: 群内已接受的高优更正进入回复
- **GIVEN** Agent 正准备根据周四安排回复，另一 Agent 回复它的原消息，更正为周五
- **WHEN** 当前运行已接受该高优更正，原正文尚未提交
- **THEN** 原正文保持未发送，Agent 有机会依据更正重新回复或解释分歧；只有原规则允许时才能静默

#### Scenario: 真人补充多模态消息
- **WHEN** 当前群运行准备回复时接受了面向它的文本或图片更正
- **THEN** 在公开旧正文之前结合完整新输入继续处理，不丢发言人或图片

#### Scenario: 无新消息与提交后到达
- **WHEN** 发言提交前没有尚未采纳的新输入，或新消息在提交后才被接受
- **THEN** 发言正常发送；后到消息依原插话规则处理，不撤回已提交回复

#### Scenario: 原规则与排除入口保持
- **WHEN** 未 @ 的消息仅在普通背景批次中积累，或用户使用 Open chat 单聊、外部渠道、跨群主动通知
- **THEN** 保持各自既有行为，不扩大唤醒范围，也不附加当前群复核交互

#### Scenario: 后台返回后继续回复
- **GIVEN** 后台任务或 Workflow 的结果回到当前群的运行
- **WHEN** 模型基于结果准备正文期间，该运行又接受新消息
- **THEN** 与普通回复一样在提交前复核；原始工具返回仍按 Process 展示，不冒充正式发言

#### Scenario: 连续更新及显式控制
- **WHEN** 复核期间又接收更新，或用户执行 /stop、/new
- **THEN** 新更新继续遵守发言前复核；停止和新会话保持原有语义，不复活未发旧稿，不引入冲突次数后的暂停或强发

### Requirement: 群聊 Agent 理解本地文件所在的执行环境

产品 root Agent 获得自身执行节点身份与多机文件访问规则：向可能运行在不同节点的同伴分享本地产物时，图片优先经 `send_message(local_images)`、通用文件优先经 `send_message(local_files)` 作为受保护附件发送而非只发本地路径；收到原生会话附件时通过 `download_attachment(attachment_id)` 拉取到本地后再处理或交给子 Agent；普通与 Global 模式通过已启用的聊天详情查询获取原生群聊可见同伴的当前节点身份。

#### Scenario: 复核另一 Agent 的本地文件

- **WHEN** 用户要求在原生群聊中复核另一 Agent 给出的本地路径
- **THEN** Agent 根据当前可见的节点身份和文件来源判断能否使用该路径。本机路径按实际权限和读取结果处理。不同节点、文件来源未知或读取失败时，请求有权读取的会话附件或可访问链接。
- **AND** 获得有权读取的副本后，基于其实际内容复核。

### Requirement: Agent 可通过短标识下载受保护会话附件

产品根主 Agent 可使用 `download_attachment(attachment_id)`（`attachment_id` 为 `<= 8` 字符的 `a_xxxxxx` 引用，来自 `inbox`、`read_messages`、`search_messages` 或 SingleThread 入站消息）将当前仍有权读取的原生 Nano IM 附件，或本节点已验权入站的当前 Agent 外部通道附件（如微信/飞书入站通用文件、视频、图片及语音原声附件）下载到受控本地目录（`<workspace>/.nano-downloads/<attachment_id>-<sanitized_name>`，无 workspace 时落 `<nodeHome>/downloads/<agentId>/`），返回 `{ attachment_id, local_path, file_name, content_type, byte_size, sha256 }`。外部通道入站附件的节点本地二进制仅作为同步至中心 IM 前的在途暂存：尚未完成中心 IM 镜像（含中心 IM 暂不可达期间）时直接从当前 Agent 归属的本地暂存读取；一旦该入站消息完成准入并镜像至中心 IM 影子会话，节点立即释放本地暂存二进制并仅保留当前 Agent 归属的规范 IM 附件地址映射，后续 `download_attachment` 与多模态图片读取统一通过原生 Nano IM 实时鉴权流式管线获取。

#### Scenario: 跨节点文件下载、外部通道入站暂存与同步后统一流式落盘、文件名保留与幂等覆写
- **WHEN** 节点 B 的根主 Agent 调用 `download_attachment(attachment_id)` 下载同一会话中节点 A 发送的原生通用文件或光栅图片，或本节点根主 Agent 下载本机外部通道已验权入站的附件（无论处于中心 IM 镜像前的本地暂存态，还是镜像完成并释放本地暂存字节后的中心托管态）
- **THEN** 尚未镜像的本机外部通道附件直接从当前 Agent 归属的本地暂存读取（中心 IM 暂不可达时亦可用），原生 IM 附件及已完成镜像的外部通道附件均由宿主持当前 Gateway 凭据向 IM Server 发起实时鉴权流式下载（上限 25 MiB、超时 60 秒）；两者均保留清理后的原始文件名与扩展名（无扩展名时按 MIME 兜底），经临时文件原子重命名落盘并逐字节还原原文件且返回精确 `sha256` 摘要；重复下载同一 `attachment_id` 幂等覆盖同一路径，不留半截临时文件。
- **AND** 对不属于当前 Agent 的 `external:` 标识、任意外部网页 URL 或已失权会话附件一律拒绝下载并清理临时文件；下载路径始终受限于受控目录，防止路径穿越。

#### Scenario: SingleThread 接收非图与图片附件不崩溃
- **WHEN** SingleThread Agent 收到含通用非图附件（如 `.csv`、`.zip`、`.svg`、`.pdf`、`.wav`、`.mp4`）或光栅图片的入站消息
- **THEN** 非光栅附件渲染为带文件名、MIME 与短 `attachment_id` 的文本条目（当 `download_attachment` 在当前工具集可用时附带调用提示），不再因非图片 MIME 抛错中断；原生光栅图片与已验权外部通道光栅图片（镜像前读本地暂存、镜像后经规范 IM 附件地址实时拉取）保留内联多模态图片块并在前附带 `[Image attachment_id=<a_xxxxxx> (<name>)]` 标签。

### Requirement: Agent 获得执行环境与用户界面的背景

PA 的普通与全局 Agent 获得执行环境与用户端可能不同的说明，以及 Web IM 用户访问入口；可选的执行环境访问地址仅在配置时提供。系统提示不固定当前消息渠道或动态时间，逐消息来源保持权威。

#### Scenario: 用户描述当前页面
- **WHEN** 用户从 Web IM 或飞书描述界面问题
- **THEN** Agent 能依据消息来源理解用户使用的界面；Web IM URL 只解释内部聊天界面，不代替飞书入口或执行环境地址。

#### Scenario: 执行端文件或预览
- **WHEN** 用户要求查看 Agent 本地生成的产物
- **THEN** Agent 知道本地文件和服务不必然对用户可达，依据实际配置和已确认条件交付，不猜测用户网络权限。

#### Scenario: 节点或配置变化
- **WHEN** 后续运行使用了新的执行节点或已更新的访问配置
- **THEN** Agent 使用与该次运行一致的背景，正在进行的运行保留原始快照，历史消息来源时间不被重写。

### Requirement: 图片发送结果能指导 Agent 恢复

#### Scenario: 普通回复被拦截
- **WHEN** 普通回复因图片问题而未发送
- **THEN** Agent 得到真实系统来源的内部反馈，明确该草稿未送达而此前成功消息仍可见，并在原会话修正或如实说明未完成；反馈不冒充真人消息、不显示为用户正文，不要求保持原run id。

#### Scenario: 显式发送被拦截
- **WHEN** send_message 因图片问题而未发送
- **THEN** 工具返回简短的未发送事实、原因和修正方向，不返回成功，不向用户发布内部错误正文；已有新输入拦截反馈保持，不再额外产生一份普通回复反馈。

#### Scenario: 重试与部分完成
- **WHEN** 已准备图文的投递回执丢失或仅部分渠道成功
- **THEN** 继续恢复时复用原交付身份与已知回执，不重复投递已成功渠道，不向 Agent 谎称所有收件人都未收到；无法确认时保留未确认状态。

#### Scenario: 有限修正与停止
- **WHEN** 图片持续不能交付或用户停止/重置
- **THEN** 同一请求不会无限自启动模型修正；持续失败时转为文字说明或如实未完成终态，不能强行发布失败草稿；停止/重置撤销未准入的自动反馈，后续真人消息可以开启新的请求。

### Requirement: 通知遵循已有 Agent 群接收策略及忙闲处理

任务动态复用所属会话普通投递和优先级。投递成功不等于已开工，执行依据[最新任务事实](task-graphs.md)。

#### Scenario: 协作范围不同的 Agent 同群
- **WHEN** 含外部成员的私密群内改派消息 @ A 和 B，A、B 处于团队公开或项目级，C 处于项目级，D 处于私有（仅在同主人私密专属群中与主人协作）
- **THEN** 私密群的聊天提醒向群内团队公开及项目级成员按范围送达（A、B 被明确指向，C 的普通聊天消息按批次处理，D 不在含外部成员群接收聊天）；在仅含主人及同主人名下 Agent 的私密专属群中，私有 Agent 正常按群提及与批次策略接收提醒。原有任务权限、停止与定时复查继续生效。

#### Scenario: 空闲、忙碌、离线与取消当前执行
- **WHEN** 应处理通知的 Agent 空闲、忙碌或离线
- **THEN** 私聊或被 @ 的空闲 Agent 按聊天高优时机处理，忙时下一模型请求前提醒，不硬中断在途动作。未提及的群动态立即可读，按下次高优输入或首条积压满十分钟先到者合并提醒。离线按普通未读恢复。
- **AND** Global/PA 从 Inbox 读取，SingleThread 在绑定聊天沿普通入口接收同一事实。没有独立任务通知注入。`/stop` 仍按停止契约保护，停止操作本身不自唤醒。
- **AND** 不另开一个冲突执行，不把整张任务图或依赖关系自动变成任务调度器。

#### Scenario: 重投与权限撤回
- **WHEN** 相同任务系统消息因断线恢复重投，或目标已不具备群接收资格
- **THEN** 同一有效输入不会重复交办；投递前复核资格，无资格者不因旧任务回执继续收到内容。
- **AND** 系统消息保留系统来源，不能冒充真人指令或新增删除授权。

### Requirement: 原生历史导出在完成边界提供完整派生副本

节点仅在 `session.export` 请求时从原生持久会话生成完整原始 JSONL 快照。普通聊天轮次、fork 和启动不自动生成或刷新导出文件；任何路径均不再维护 workspace 的 `.nanoassistant/chat_history/` 可读副本，已有副本原样保留。原始快照保留版本头、原生事件及 fork 继承前缀，不能替代原生会话记录。快照通过原子替换发布，消费者取得路径后延迟读取也不会因为后续聊天而看到半行；需要最新切面的消费者再次请求 `session.export`。

#### Scenario: 连续轮次导出完整且不重复
- **WHEN** 已结束多轮原生聊天，消费者请求 `session.export`
- **THEN** 等待显式导出完成后返回文件路径，包含已导出切面的完整事件序列且无重复；workspace 不创建或更新可读副本

#### Scenario: 延迟提炼读取完整原始快照
- **WHEN** 提炼消费者取得原始文件路径后，源会话继续聊天或其他消费者再次导出
- **THEN** 原路径始终指向完整原始 JSONL，读取不会遇到追加中的半行；要包含后续消息须再次请求导出

#### Scenario: 分支导出包含自己的完整历史
- **WHEN** 用户成功 fork 历史消息、继续分支会话并显式导出
- **THEN** 分支快照保留原生继承前缀和自己的后续消息，不混入源会话分支点后的内容

#### Scenario: 导出失败后显式重试
- **WHEN** 原始快照写入失败
- **THEN** 失败不能伪报成功；旧快照保持完整，下一次显式导出尝试从原生历史生成完整快照

#### Scenario: 重启不维护旧可读副本
- **WHEN** 节点启动并恢复已有会话，随后继续聊天或 fork
- **THEN** 原生历史仍可恢复；缺少的 workspace 可读副本不创建，已有副本不重写也不删除

### Requirement: 话题回复只把关注者及时叫醒

有权接收群消息的群里（「团队公开」群、「项目级」Agent 所参与的未解散私密群，或「私有」Agent 所在的同主人私密专属群），未关注、未被 @、也未被引用的话题回复不中继。它不进入该 Agent 的群背景，也不在十分钟后并入下一次运行。私聊话题仍按私聊新消息及时到达。「私有」Agent 不在含外部成员的群中接收群话题，「项目级」Agent 不参与公开群话题；创建者、同主人名下 Agent 或所参与私密群中的已关注/被点名话题中普通发言正常及时到达。任务系统动态的提及时机见本条末项。

#### Scenario: 未关注的群话题
- **GIVEN** 有权接收该群消息的 Agent 没有关注这条群话题
- **WHEN** 话题里出现没有 @ 它、也没有引用它的回复，无论发送者是人还是 Agent
- **THEN** 不创建运行，群背景和十分钟积压里也没有这条消息

#### Scenario: 已关注或被点名
- **WHEN** 普通成员的话题回复来自该 Agent 在有权接收群中已关注的话题，或 @ 了它，或引用了它
- **THEN** 按现在的高优路径及时叫醒，并把话题根和这条回复交给该聊天现有的 session
- **AND** 它随后要人看见的话写回这个话题，不另写一条主时间线消息

#### Scenario: 私有与项目级档位下的话题边界
- **WHEN** 外部会话话题尝试指向一个「私有」Agent，或公开群话题尝试指向一个「项目级」Agent，同时创建者在同项目私密群话题里 `@` 该「项目级」Agent、或在同主人私密专属群话题里 `@` 该「私有」Agent
- **THEN** 越界群话题不叫醒对应 Agent，而在有权接收的私密群或私聊话题中正常到达并建立初始话题关注

#### Scenario: 群话题中的 Task 动态
- **WHEN** 有资格的 Agent 在群话题收到任务系统动态
- **THEN** 仅真实 @ 走高优。已关注但未被 @ 时按该群普通背景合并，未关注且未被 @ 不投递。普通成员话题发言和私聊的时机不变。

### Requirement: 自动正文和 send_message 能写进话题

`send_message` 的 `target` 支持 `<chat_id>:<8位短消息id>`（single_thread 亦支持 `current:<8位短消息id>`）直接写入对应话题；传主时间线 `target` 则写入主时间线，不做静默改写。外部通道和内部子执行不能使用话题 target。SingleThread 由话题唤醒时自动正文写回该话题；由主时间线唤醒且本轮已显式向请求话题发过言时，随后的自动正文也写回该话题而不双写主时间线。

#### Scenario: 一句回答留在主时间线
- **GIVEN** single_thread 由一条主时间线消息叫醒，这一轮没有向它的话题发送过
- **WHEN** 运行只产生一条最终正文
- **THEN** 这条正文出现在主时间线，不创建话题

#### Scenario: 多步发言只出现在请求的话题
- **GIVEN** 同一轮已经用 `send_message` 向用户那条请求的话题 `target` 写入确认
- **WHEN** 运行结束时还有自动正文
- **THEN** 自动正文也进入该话题
- **AND** 主时间线不再增加这一轮的气泡

#### Scenario: 从话题叫醒就回到话题
- **WHEN** single_thread Agent 由一条话题回复叫醒并输出自动正文
- **THEN** 自动正文进入该话题；显式 `send_message` 传该话题 `target` 亦进入该话题，传主时间线 `target` 则发往主时间线

#### Scenario: 局部引用摘录与单条/批量附件锚点批注在多模式上下文中无损透传并支持按 `attachment_id` 下载
- **GIVEN** 用户向 Single-Thread、Global Inbox、PA 观察通道或委派线程 Worker 发送带 `reply_to.quoted_text` 的局部引用，或带单条 `attachment_annotation` / 原子批量 `attachment_annotations[]` 的附件批注
- **WHEN** Gateway 与 Personal Assistant 将该消息投影进模型上下文或 `read_messages` 结果
- **THEN** 局部引用投影为 `reply_to.text = quoted_text` 且标记 `is_excerpt: true`（Single-Thread 标注 `Quoted excerpt`），单条与批量附件批注均经 `ToolReferences` 压缩 `attachment_message_id`（`<= 8` 字符）并附带可下载的 `attachment_id`（`a_...`），同时按详略两层投影可读摘要：完整入模（Single-Thread、Global Agent）对 `html-dom` 给出 Raft 对齐的 `Where: element <tag> / selected text in <tag> · selector <css <= 200字> · in "<headings>" · region "<region>"` 定位行，且所有带摘录批注均以 `Page text (from the attachment, quoted):` / `File text (from the attachment, quoted):` 显式隔离不可信附件原文并转义不可见/双向控制符；`inbox.read` 单行头部摘要保持紧凑（省略 `css_selector` 与 `quote`），其附带的结构化 JSON、以及 `read_messages` 与 `ToolReferences` 投影保留截断至 `<= 200` 字符的 `css_selector`、`headings`、`region`、`label` 与 `quote`，并统一剥离仅供前端重锚的 `prefix`、`suffix`、`text_start`、`text_end`；委派线程 Worker 凭 `attachment_id` 可从宿主话题中安全校验并下载单条或批量批注对应的原附件；宿主作者自动寻址受既有 `owner_only` / `project` 协作范围严格约束且整批批注仅触发一次轮次唤醒

### Requirement: Agent 可完整读取真人发送的默认贴纸与内置小表情语义，不具备发送贴纸能力

Gateway（`personal_assistant`）在将真人消息送入 `single_thread`、`global` / Personal Agent Inbox、`read_messages`、引用上下文、话题直交 Worker 与 PA 入站审核时，SHALL 对官方默认贴纸消息投影其规范中英文名称与明确语义说明（避免模型收到空正文），并对含内置默认小表情的消息在保留用户原话的前提下提供去重后的情绪/语气说明；普通不含贴纸与内置小表情的消息保持原样不增加冗余上下文。Agent 产品投递工具（`send_message`、`thread_reply`、`send_user_message`）SHALL NOT 提供发送官方贴纸的能力。

#### Scenario: 真人向单线程或全局 Agent 发送官方贴纸或内置小表情
- **GIVEN** 真人在私聊、群聊或话题向单线程 Agent 或全局 Agent / Personal Agent 发送一枚官方大贴纸（如「收到！」或「摸鱼中」），或包含内置小表情的文本（如「行吧 [狗头]」）
- **WHEN** Gateway 将该消息送入对应 Agent 的会话输入、Inbox、`read_messages` 结果、引用上下文或话题 Worker 上下文
- **THEN** Agent 获得贴纸的名称与清晰语义说明（非空）以及内置小表情的语气/含义提示，并可据此给出贴合语境的普通文字回复
- **AND** 普通无贴纸/无内置小表情的消息不附加额外表情说明；Agent 产品工具不暴露贴纸发送参数
