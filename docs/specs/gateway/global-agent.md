# gateway (personal_assistant) - Global Agent Specification

> 对齐: feat-1269
> 上级: [gateway (personal_assistant) Specification](spec.md)

## Purpose

全局 Agent 跨聊天持续工作、Inbox 摄取、内部委派、显式投递、群聊及私聊发送前复核和主上下文控制的 Gateway 契约。

## Requirements

### Requirement: 全局 Agent 跨聊天保持连续的工作认知

#### Scenario: 使用另一个聊天中已读取的相关条件
- **GIVEN** 全局 Agent 已在 A 聊天读取并确认一项工作约束
- **WHEN** 它在 B 聊天处理与该约束相关的事项
- **THEN** 它能沿用该约束，用户不必仅因换了聊天而重新说明

### Requirement: 依据配置接收信号，并自主安排读取

#### Scenario: 忙碌期间有其他聊天的新请求
- **GIVEN** 全局主 Agent 正在处理工作
- **WHEN** 其他聊天发来符合接收条件的新请求
- **THEN** 新请求保留供其读取，不因收到请求就强制中断当前工作
- **AND** 范围内直接找 Agent 的新输入或已到期的普通消息在主 Agent 下一次模型请求前提供 Inbox 系统提醒，不必等当前任务结束；已开始的模型请求和工具执行不被硬中断
- **AND** 下一次模型请求前积累的多条应提醒的新输入合并为至多一条新的 Inbox 系统提醒；各条消息正文仍完整保留供 Inbox 读取
- **AND** 合并提醒直接提供各未读会话的名称、私聊/群聊类型、可读取引用、未读消息数和实际 @ 本 Agent 的消息数；计数来自未读消息元数据，不把私聊、回复或找主人的消息等同于 @ 本 Agent
- **AND** 提醒与主动 check 逐会话展示本次可见未读消息中最晚的原始发送时间，时间明确时按新到旧排列，未知时间不冒充新消息。
- **AND** 提醒进入模型上下文后，再到达的新输入可以在后续模型请求中触发新提醒
- **AND** 提醒不包含新消息正文或代表真人授权，正文与来源仍通过 Inbox 主动读取；原发送前复核继续生效
- **AND** Agent 可直接使用提醒中的会话引用按需 read，或继续当前工作；check 仅在需要刷新摘要时主动调用，不是读取正文的前置要求
- **AND** 用户能在工作视图中查看其后续读取和处理过程

#### Scenario: 空闲时收到符合触发条件的输入
- **GIVEN** 全局主 Agent 空闲
- **WHEN** 收到符合该 Agent 触发配置的输入
- **THEN** 它能开始处理，不要求用户额外操作才能唤醒

#### Scenario: 普通群聊更新遵循各 Agent 配置
- **WHEN** 群内有未提及某个全局 Agent 的普通更新
- **THEN** 「团队公开」（`team`）下在所参与群内立即可读，「项目级」（`project`）下在所参与的未解散私密群内立即可读，遇到下一条高优消息或自首条积压起十分钟，先到者触发一次合并提醒；无新增不唤醒，持续来信不延后期限。「私有」（`owner_only`）下仅接收同主人私密专属群（仅含主人本人及同主人名下 Agent）的更新，不接收含外部成员群聊的消息
- **AND** PA 自己作为成员参与的群聊同样遵守其所选两档规则。

#### Scenario: PA 通过主人观察未参与聊天
- **WHEN** PA（无论处于「团队公开」还是「私有」）通过主人权限接收自己未参与且未被排除聊天的更新
- **THEN** 它们按 [personal-agent](personal-agent.md) 的主人目标和背景规则保存和通知，保留旁观身份；主人直接请求仍及时通知且可读取相关背景。

### Requirement: 全局模式向目标群或私聊发言前复核应处理的新消息

#### Scenario: 没有新消息时正常发言
- **GIVEN** 全局 Agent 准备向内置 Web IM 群或已有私聊发送消息
- **WHEN** 目标会话没有它尚未读取、按其配置需要处理的新消息
- **THEN** 可以正常发言，不需要用户批准或额外触发

#### Scenario: 目标群的新更正被考虑
- **GIVEN** 全局 Agent 正准备向内置 Web IM 群回答一项安排
- **WHEN** Gateway 在发言前收到该群按 Agent 配置需要处理的新更正
- **THEN** 旧草稿不先公开，Agent 读取新信息后重新判断再交付
- **AND** 新信息不影响原结论时可保留原文；是否允许静默仍遵循原有规则

#### Scenario: 复核期间又收到适用的新消息
- **GIVEN** 全局 Agent 已因目标群更正开始复核
- **WHEN** Gateway 在其正式发言前再次收到该群按配置需要处理的新更正
- **THEN** 后续发言继续考虑新更正，不把第一次复核当作永久通行证

#### Scenario: 其他群及仅作背景的更新不阻塞发送
- **GIVEN** 全局 Agent 准备向 A 群发送消息
- **WHEN** 只有 B 群的新消息，或 A 群按其配置仅作背景的普通更新
- **THEN** 这些消息不阻塞本次向 A 群发言，也不因复核改变它们原有的处理与唤醒规则

#### Scenario: 草稿和复核归属员工工作视图
- **WHEN** 用户查看全局 Agent 的工作视图
- **THEN** 可以展开查看真实未发送草稿、所涉目标会话与复核过程
- **AND** 未发送草稿不作为目标会话的正式发言出现，也不触发其他 Agent 接话

#### Scenario: 私聊补充在旧答发送前到达
- **GIVEN** 全局 Agent 正准备向 Web 或飞书私聊回答
- **WHEN** 该目标出现它尚未读取且按配置需要处理的新补充
- **THEN** 旧稿不先公开，Agent 读取补充后重新判断再交付
- **AND** 飞书真实会话和 Web 镜像定位到同一目标时，两侧接收的新输入均参与复核
- **AND** 正在执行的工具不被硬中断，其他聊天与仅作背景的输入不阻塞该私聊

#### Scenario: 私聊复核后再次有补充
- **WHEN** Agent 读取新输入后重新发言前，该私聊又出现需处理的新输入
- **THEN** 新发言继续复核，不复活已拦截的旧发送调用

#### Scenario: 外部群聊与真实投递回执保持
- **WHEN** 全局 Agent 向外部群聊发送，或私聊发言已经进入投递
- **THEN** 外部群聊保持原有规则，已投递消息不因后到输入被撤回
- **AND** 外部回复经原 Channel 投递，不能仅保存 Web IM 镜像就确认已发送

### Requirement: 全局模式不通过聊天命令重置工作上下文

#### Scenario: 全局 Agent 收到重置命令
- **GIVEN** Agent 使用全局模式
- **WHEN** 用户在群聊或单聊中向它发送被识别为控制命令的 `/new`
- **THEN** 它明确提示“全局模式不支持按聊天重置”
- **AND** 不清空或切换全局工作上下文，不因该命令中断正在推进的工作

#### Scenario: 单 Thread 模式继续使用重置命令
- **GIVEN** Agent 使用单 Thread 模式
- **WHEN** 用户发送符合现有规则的 `/new`
- **THEN** 继续按现有规则重置对应聊天的工作上下文，不因新增全局模式改变其行为

### Requirement: 停止命令强制停止实际触达的 Agent

#### Scenario: 从一个聊天停止跨聊天工作的 Agent
- **GIVEN** 全局 Agent 正在处理来自其他聊天的工作
- **WHEN** 用户的 `/stop` 按现有命令寻址规则触达该 Agent（且来源并非已被移交给 Worker 的话题）
- **THEN** 该 Agent 的当前主执行被强制停止，不等待它主动读取收件箱或自行决定是否停止
- **AND** 保留已有全局上下文与未读消息，停止结果沿命令来源反馈；其他已被移交给独立直交 Worker 的话题不受该主时间线 `/stop` 误杀

#### Scenario: 在被移交话题内发送 `/stop` 仅中止该话题 Worker 并归还话题
- **GIVEN** 全局 Agent 或 PA 已将某条话题移交给直交 Worker，同时主 Agent 可能正在处理其他聊天的独立工作
- **WHEN** 人类用户在该被移交话题内发送被识别为控制命令的 `/stop`
- **THEN** 宿主仅立即中止该话题对应的直交 Worker、解除该话题移交并向该话题发送简短停止确认，将此前尚未回复的人类业务消息（不含 `/stop` 命令本身）按原始顺序回流主 Agent 并附中止交接通知唤醒主 Agent，不强行取消主 Agent 正在处理的其他无关工作
- **AND** 发在被移交话题内的其他根控制命令（`/new`、`/compact`、`/effort`、`/workflows`、`/config`）继续按既有根控制命令路径处理，不直投该 Worker

#### Scenario: 停止范围由既有路由决定
- **WHEN** 一个群中的 `/stop` 按既有规则触达一组 Agent
- **THEN** 各被触达 Agent 分别按自身模式处理停止，不将命令扩散到未被触达的其他 Agent
- **AND** 无活动执行时保留现有的空闲反馈规则

#### Scenario: subagent 停止规则不因全局模式改变
- **GIVEN** 被停止的全局 Agent 已委派普通后台 subagent
- **WHEN** `/stop` 在非移交目标强制停止该 Agent
- **THEN** 普通 subagent 是否停止以及其后续通知，继续遵循既有停止机制，不新增统一级联停止规则

### Requirement: 全局模式的压缩命令作用于主工作上下文

#### Scenario: 从聊天压缩全局主上下文
- **GIVEN** Agent 使用全局模式
- **WHEN** 用户向它发送符合现有寻址规则的 `/compact` 或 `/compact <关注点>`
- **THEN** 按现有手动压缩规则压缩该 Agent 的全局主上下文，并向命令来源说明结果
- **AND** subagent 上下文继续遵循各自原有机制，不随本命令统一压缩

### Requirement: Inbox 读取与聊天历史读取具有不同的消费语义

全局 Agent 可以依据提醒中已交付的待读来源快照直接选择摄取消息，也可主动 check 刷新；只有完整内容进入可恢复的主上下文才清除对应待读。聊天发现／历史查询不修改 Agent Inbox 或人的聊天已读状态。

#### Scenario: 只查看摘要或历史
- **WHEN** 全局 Agent 查看 Inbox 摘要或回查某聊天历史
- **THEN** 本 Agent 待读数量和人的聊天已读状态不因该查看推进

#### Scenario: 分页、分段及失败
- **WHEN** 一次读取只返回部分内容，或正文持久摄取失败
- **THEN** 未完整摄取的部分仍可重读，不因页面最大序号被跨过
- **AND** 图片与附件来源不被替换成已完整摄取的虚假声明
- **AND** 续页保持原查询快照；IM 断连导致在线历史暂不可续读时，原游标可在恢复后重试；缓存历史明确标出仅含已接收记录及权限确认时间
- **AND** 普通文件附件按其描述和读取入口摄取，不因误认图片而持续阻塞向来源群回复

#### Scenario: 受限的聊天访问
- **WHEN** Agent 查询它不可访问的聊天，或子 Agent 尝试消费全局主 Inbox
- **THEN** 请求被拒绝，不扩大访问权限或改变消费位置

#### Scenario: 模型读取简洁且可操作的 Inbox 结果
- **WHEN** 全局 Agent 查看或读取 Inbox
- **THEN** 来源摘要为所有 Global（包括 PA）提供真实可读名称、私聊/群聊类型、待读数量和实际 @ 本 Agent 的未读消息数；普通 check 在输出预算内列全，超过预算时可继续读取且不遗漏来源
- **AND** read 保留消息与发送者稳定身份、真实名字、秒级 UTC 时间和有序正文／多模态内容；内部回执、分片及重复路由字段不进入模型上下文
- **AND** 只有存在后续页、不完整内容或读取错误时才附相应信息；精简展示不影响持久摄取确认、用户请求的权限识别或人的聊天已读状态

### Requirement: Inbox 与会话查询使用同一查看者视角的名称

来源命名遵循 [IM 私聊名称投影](../im/conversations-messages.md#requirement-私聊名称按实际查看者投影)，以实际 Agent 为查看者；PA 的主人读取权限不替代 PA 的展示视角。

#### Scenario: 私聊被用户改名后读取
- **WHEN** 用户修改私聊会话名后 Agent 再查询或读取该会话
- **THEN** Inbox 显示同一个新标题，身份和回复目标不变

### Requirement: 聊天工具提供连续的查询到发送路径
#### Scenario: 已知群聊查询成员并沟通
- **WHEN** 全局Agent查询指定聊天信息并使用返回身份私信或群内提及
- **THEN** 得到完整成员及可直接使用的身份，消息到达选定对象
#### Scenario: 未读与历史辨认同一发送者
- **WHEN** Agent读取同一聊天的未读和历史
- **THEN** 发送者身份、聊天类型与内容表达一致，历史查询不消费Inbox

#### Scenario: 外部聊天发送者没有 IM 身份映射
- **WHEN** 读取外部来源消息，现有记录未关联真实 IM 用户
- **THEN** 明确显示外部来源身份，不将代记账号作为可私信发送者；平台身份已知时保留该身份，未知历史只保留已知显示名，回复仍发往原聊天

#### Scenario: Crewden 站内消息回链仅限站内有权限对话使用
- **WHEN** Agent 通过历史消息读取、检索或会话上下文获得 Crewden 站内会话或消息链接（`.../chat/<conversation_id>` 与 `.../chat/<conversation_id>?message_id=<message_id>`），并在 Crewden 站内对话或外部系统工具中引用该会话或消息内容
- **THEN** 在 Crewden 站内私聊或群聊中，仅当当前接收方有权访问原会话或原消息时可附上站内链接；不得把接收方无权查看的私密会话链接跨权限贴入公开或他人对话
- **AND** 向任何外部系统工具输出正文或参数（包括外部文档创建/编辑、外部邮件、PR 评论、外部 CRM 备注及第三方外部聊天）时，严禁包含 Crewden 站内会话或消息链接，改用自然语言说明时间、人物与事实背景

### Requirement: 全局未获准动作由主 Agent 继续处理

#### Scenario: 自动拒绝或审核故障
- **WHEN** 全局消息驱动的主 Agent 或其普通 child 动作未获准
- **THEN** 不弹权限卡片、不挂权限 Future；原因交回主 Agent，由其选择合规替代、普通聊天询问或说明停止；故障不归咎于用户未授权。
- **AND** 工具失败或单项动作被拒绝不代表事项完成；主 Agent 检查执行错误并选择有用的允许动作，或向原用户说明具体阻塞和所需决定，不直接静默放弃。替代方案不得通过更换工具、通道、身份或伪装相同动作绕过拒绝。

#### Scenario: 正常发送询问
- **WHEN** Agent 在发起事项的合适聊天中澄清具体操作
- **THEN** 宿主确认是绑定本人私聊时不调用 LLM 审核；其他收件人和群聊按完整目标和正文审核，正常询问适用协作/回复例外；结果中的 accepted、held_for_revalidation 或错误按实际状态保留，不把受理或暂缓描述为已送达。
- **AND** 某条公开消息被拒绝不等于禁止所有澄清；向原用户说明阻塞或询问的独立消息按收件人适用审核或本人私聊免审，不夹带被拒绝发布的内容。结果或问题实际送达后可安静等待；无待办的后台轮次仍可不发送公开消息，并按内部收尾要求结束。

#### Scenario: 只向绑定本人私聊免 LLM 审核
- **WHEN** Agent 公开 send_message 的真实收件人由产品绑定及平台身份解析为本人，且目标为私聊
- **THEN** 不调用 LLM 分类器，仍遵守工具限制、平台身份和可写权限，并按实际投递结果记录状态。
- **AND** 其他人、其他公开 Agent 和任何群聊仍审核；不因群由本人创建、本人参与或原群有来信而免审，也不因正文自称“给本人”或通用工具白名单而免审。未知身份不获得本人豁免。
- **AND** 飞书使用当前 app/ownerOpenId 与真实私聊身份，不以影子会话归属替代实际收件人。分类器获得固定消息投递语义及宿主解析的发送者/收件人事实，独立审核正文是否适合受众，不把工具形式的正常回复本身判成未经授权发布。

#### Scenario: 主会话创建、恢复与运行配置刷新
- **WHEN** 全局主 session 新建，或既有/恢复主 session 在空闲后继续接收事项、刷新运行配置
- **THEN** 保留未获准动作返回主 Agent 的交互选择；仅读取已有绑定不替换忙碌运行的配置，后续接续在提交前沿共享运行配置入口应用该选择。
- **AND** 该会话被 Heartbeat 复用时仍按实际自动入口的原 fallback 处理，不改变普通 global wake 和普通 child 的返回路由。

### Requirement: Inbox 保留工具形态与多来源授权语义

#### Scenario: 同页包含真人与 Agent
- **WHEN** Agent 读取实际 Inbox 消息
- **THEN** 审批获得工具调用、带 target/channel/sender/id/text/partial 及实际 reply 字段的宿主附加上下文，并保留真人、Agent、系统及未知来源；只有明确真人原话可表达人工意图，Agent 转述、自动事件与引用不升级。
- **AND** 主 Agent 与审批模型收到同一份应用来源说明；外部真人身份只沿 Gateway 已有 user 映射，不根据名称或正文推断。

#### Scenario: 多聊天提议与简短回复
- **WHEN** Agent 已通过 send_message 对不同聊天提出不同问题，某一用户回复
- **THEN** 历史发送目标/正文和该回复来源共同交给模型判断；同范围明确同意可继续，无关回复不凭全局时间邻近扩大授权；不要求新建专用确认实体。

#### Scenario: Inbox wake
- **WHEN** Gateway 因有未读消息唤醒全局主 session
- **THEN** wake 是系统通知；实际发送者身份与原话通过后续 Inbox read 提供，不能凭运行 origin=HUMAN 把通知当确认。

### Requirement: 等待确认可继续独立事项并按原来源恢复

#### Scenario: 其他聊天有工作
- **WHEN** 当前事项在等待用户回复
- **THEN** 待确认动作保持未执行，Agent 可完成独立工作，无事则 idle，回复到来后重新处理原事项。

#### Scenario: 普通跨轮或重启压缩后回复
- **WHEN** 用户回答旧问题
- **THEN** 根据当前可见问答与 CC 实时/恢复规则判断；必要时通过 conversations 查询背景后重述确认，查询旧消息不产生新的 live Inbox 投影，不复认证旧授权，也不要求用户重提完整任务。

#### Scenario: 连续拒绝
- **WHEN** 普通 global wake 或 global child 的拒绝次数达到阈值
- **THEN** 不变成弹窗等待、不因计数放行，后续新动作仍能接受分类；Heartbeat（包括复用全局主 session）和独立 Cron 按各自自动入口继续原有 fallback；普通 global child 仍返回主 Agent，不因 BACKGROUND_TASK 调度值切到该 fallback。

### Requirement: Inbox 保留真人消息原发生时间和已知用户时区

#### Scenario: owner 从飞书发来早间消息
- **GIVEN** 可信映射的 owner 时区为 Asia/Shanghai，飞书消息原时间为 UTC 01:00
- **WHEN** 全局 Agent 从 Inbox 读取消息
- **THEN** time 为该日 09:00:00+08:00，包含 offset，保留实际消息来源；不会因飞书原时间字段未映射而返回 null。

#### Scenario: 历史消息不随当前时区变化
- **GIVEN** 消息接收时固定了原发生时间及用户时区
- **WHEN** 用户换时区后 Agent 再读历史
- **THEN** 该消息仍使用原时间快照。

### Requirement: 全局轮次区分内部收尾与公开交付

#### Scenario: 模型空返回
- **WHEN** 全局 Agent 的模型请求返回空响应错误
- **THEN** 使用运行时既有重试策略恢复，耗尽后报告失败，不因全局模式把错误当作成功结束。

#### Scenario: 已交付或无需公开更新
- **WHEN** Global 已通过 send_message 实际交付文字或卡片，或本轮没有值得公开的新信息
- **THEN** 使用简短非空的私有结语说明已交付、已沟通的阻塞或无需公开回复的原因，不要求 NO_REPLY，也不重复公开发送收尾。
- **AND** Task 自动续跑与 shared 交互卡片引导遵循同一规则；SingleThread 保留其静默交付协议。

### Requirement: 全局 Agent 在任务执行期间主动沟通

#### Scenario: 简单请求直接交付
- **WHEN** 用户提出简单请求
- **THEN** 直接发送结果，不单独发送受理确认或回答预告。

#### Scenario: 接到真人任务
- **WHEN** 全局 Agent 读取到真人交办的长任务，且用户未要求不回复
- **THEN** 系统要求它在开始或委派主要工作前，向原会话简短说明具体事项与预期结果；已授权的工作不因这次告知等待再次批准。

#### Scenario: 职责内主动开展工作
- **WHEN** 全局 Agent 准备在既有职责和权限内主动开展较大事项，且用户或既定指引未要求静默
- **THEN** 主 Agent 在开始或委派前，向相关工作会话简短说明具体事项与预期结果，再继续已授权的工作，不将告知变成额外审批。
- **AND** 消息受众与私有信息边界保持，日常小事直接处理，执行中的普通进展不逐条外发。

#### Scenario: 长任务过程更新
- **WHEN** 全局 Agent 处理长任务或多步骤任务
- **THEN** 系统要求它通过显式消息发送对用户有用的成果、影响交付的重要变化、需其介入的阻塞或约定节点更新，合并内部阶段进展；用户主动询问状态或明确要求汇报频率时及时回应并遵守约定。
- **AND** 确认和进度通常为一两句话，避免重复状态、工具日志或空闲播报；用户明确不回复的要求仍受尊重。
- **AND** 确认和进度不代表最终结果已交付，内部草稿不算向用户更新。

#### Scenario: 内部进展无需父级介入
- **GIVEN** 主 Agent 已委派工作，执行者可按当前授权和要求继续
- **WHEN** 收到普通进展或受理回执，且没有新决定、更正或需要持久保存的状态变化
- **THEN** 不回复“收到/继续”、不重复交办，不因这条消息自动重读或改写工作笔记，也不逐条转述给用户；可按现有规则私有收尾。
- **AND** 执行者自行完成常规步骤和可恢复问题，将发现汇总在成果中；不逐步汇报等待批准继续，按原生模式报告成果，主 Agent 不因随后完成通知重复回复或向用户交付。

#### Scenario: 必要沟通和最终交付保持
- **WHEN** 用户首次交办、主动询问状态、提出更正/停止/接续，或工作出现需上级处理的阻塞、影响交付的重要变化、约定汇报节点或最终成果
- **THEN** 按实际来源及时处理、联系原执行者或向用户反馈，保留所需授权、状态和真实投递检查；普通进展的静默不吞掉这些必要行动。
- **AND** 内部阶段进展合并到用户有价值的更新，执行者所需的新资料或决定由父级明确返回；不增加固定限频或消息丢弃规则。

### Requirement: PA 跨渠道主人交办一致性

主人 Web 私聊和已绑定主人飞书私聊均作为主人直接交办来源，原始授权由服务端持久身份事实确认。主会话继续使用同一个 Inbox、工具和调度，按来信渠道回复；其他会话中的主人消息作为背景事实，不自动获得私聊授权。

#### Scenario: 主人飞书交办可引用原始授权
- WHEN 主人在已绑定飞书单聊发起需要主人授权的操作
- THEN PA 可引用该条原始消息执行授权范围内的操作，不要求主人转到 Web 重复交办

#### Scenario: 单一接入
- WHEN 一条飞书消息镜像进入持久来源事件并经历重试或重启
- THEN PA 主会话只接入一次，保留原渠道、发送者和时间

### Requirement: 全局输入的持久接收与工作记录上传独立

#### Scenario: 旧记录未同步仍接收新交办
- **GIVEN** 工作记录补传失败或积压，节点仍能持久接收消息
- **WHEN** 用户向全局 Agent 或 PA 发送符合原触发规则的交办
- **THEN** 输入持久保留并可唤醒处理，不等待旧记录完成中心同步。

#### Scenario: 执行运行时暂不可用
- **WHEN** 节点已持久接收输入而执行进程暂不可用，随后执行进程恢复
- **THEN** 自动继续原输入，回执暂不可达不阻止待办恢复；重复投递和重启不重复执行已接受的相同输入。

#### Scenario: 持久通知在冷重启时中断
- **WHEN** 运行时已接受通知但该轮因进程结束而中断，Inbox 中仍有对应的未读交办
- **THEN** 保留原消息与通知身份并自动继续未读交办；部分来源已消费时仍按实际通知边界恢复
- **AND** 已消费内容不重新交办，用户主动停止不会被当成进程中断自动继续。

#### Scenario: 主及各级子会话在进程恢复后自动继续
- **WHEN** 原执行进程退出或失去文件系统进展，主会话或各级 continuable 子会话的最近执行被原生恢复标记为 interrupted
- **THEN** 按原会话身份、原生子会话组合、当前权限与持久历史自动续原任务；原消息已被 Inbox Read 消费也不需要真人重新发消息。
- **AND** 恢复系统通知明确原授权不扩大、保留已完成工具结果，并列出已恢复的直接子会话，避免重新派工；结果未知的外部动作须先核实实际状态，不能盲目重放。
- **AND** 已完成、明确失败、用户取消或停止范围内的旧任务不因进程恢复重开；停止后的新任务按其自己的执行时间判断，不被旧停止记录永久阻断。
- **AND** 一次性 fork 缺少原生可恢复组合时，保留异常结束事实并通知父会话，自动唤醒负责的主会话继续原任务、核实后处理，不伪造同一 fork 已恢复执行。
- **AND** 其他 Agent 的接单不等待该会话检查历史。

### Requirement: 查询回复与必要控制不受无关轨迹积压阻塞

#### Scenario: 查询聊天并向原目标回复
- **GIVEN** 目标访问与必要权威事实可用，历史工作记录同步失败
- **WHEN** Agent 查询聊天并准备发送回复
- **THEN** 不等待无关历史同步，仍按原权限、来源证据与新消息复核处理；旧草稿被要求重读时不会自动发布。

#### Scenario: 停止与权限决定
- **WHEN** 用户按现有规则停止 Agent 或响应权限请求，且实时通路可用
- **THEN** 控制作用于真实执行，不等待历史过程全部上传，不因重试绕过撤销或审批边界。

### Requirement: Super 模式下 Global / PA 主 Agent 可统一只读观测名下全部一级 Worker 且克制读取

Global / PA 主 Agent 通过固定只读工具 `read_worker` 统一查看自己派发出的全部一级 Worker（覆盖内置 DSH、Codex CLI、Claude Code、Antigravity CLI 与节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），按“列表（`list`）→ 轻量摘要（`summary`）→ 对话/活动深读（`read`）”分层按需获取状态与历史；外部 CLI Worker 的过程历史独立于 Work 同步确认本地持久化，DSH Worker 直接只读其原生会话日志，均不唤醒或打扰目标 Worker、不触发人工审批、也不将 Worker 输出升级为真人授权。

#### Scenario: 统一列出与轻量摘要查看跨运行时一级 Worker
- **GIVEN** 某个 Global / PA 主 Agent 先后派发了 DSH 与外部 CLI 运行时（含本地自定义 ACP v1 引擎 `acp:<slug>`）的多个一级 Worker（含进行中与已结束状态）
- **WHEN** 主 Agent 调用 `read_worker(action="list")`（可选按活跃/终态筛选与分页）或对指定 Worker 调用 `read_worker(action="summary", worker_id=...)`
- **THEN** 列表按最近更新优先返回跨全部运行时的稳定 `worker_id`、任务标题、运行时（含自定义 ACP 引擎的 `runtime_display_name` 快照，可用时）、当前状态、已执行轮次、已结算累计 Token 用量（可用时）与时间信息，无匹配时返回明确空列表而非报错
- **AND** 轻量摘要返回状态、运行时、已执行轮次、已结算累计 Token 用量（可用时，部分轮次缺失时显式标记）、时间、最近若干条单行关键活动摘要及有界最近汇报或错误摘要，并对自定义环境变量敏感值保持脱敏；不向目标 Worker 发消息、不打断运行中任务、也不唤醒已空闲 Worker
- **AND** 一级 Worker（DSH 与全部外部 CLI）每轮结束向主 Agent 发送终局唤醒通知时，顺带附带该 Worker 的已执行轮次与已结算累计 Token 摘要（可用时），不改变原有消息来源语义且无需主 Agent 额外查询 `read_worker`；永久删除 Agent 清理原生会话时不将任何非 `dsh` 外部 Worker 的会话 ID 误作 DSH 原生会话删除
- **AND** 摘要区分最近交办与历史汇报、错误，给出已有记录的定位及可确认的轮次。明确的协助、审批或内部依赖信号有效时给出等待原因，解除后不沿用。终局输出可读与执行状态分开，计划和进度不能单独证明结果可用，也不视为验收或送达。归属不可靠时不认定为当前结果。

#### Scenario: 按需深读对话或活动记录并支持分页、单条续读与脱敏
- **GIVEN** 某个 Worker 存在多轮对话、较长回复或多步工具执行记录
- **WHEN** 主 Agent 调用 `read_worker(action="read", worker_id=...)` 查看对话（默认 `view="messages"`）或执行活动（`view="activity"`）
- **THEN** `messages` 仅呈现父级交办/追问、Worker 回复/汇报及系统状态或拦截通知，过滤常规工具调用噪声；`activity` 额外呈现紧凑的工具调用步骤摘要、状态与受预算约束的结果
- **AND** 单次返回遵守总字符与单条长度预算，历史页按原始记录顺序排列，仅在仍有更早历史时返回 `next_cursor`；被截断条目附 `item_id` 与 `next_text_offset` 支持定向单条续读
- **AND** 返回内容对常见凭据/密钥及该自定义 ACP 引擎的敏感环境变量值做脱敏处理并标记，不返回内联图片原始二进制数据
- **AND** 可按摘要记录直接定位，有来源时按需提供命令、输出、退出码、耗时、文件操作与变更片段、计划或待办。明确缺失和截断，不替用户重跑。

#### Scenario: 从上次读取恢复变化
- **WHEN** 父级按相同 Worker 与视图的检查点继续读
- **THEN** 增量页按变化顺序包含新增和原位结算的记录，保留原记录定位，按预算续取。无法接续时明确拒绝或提示缺口及恢复办法。

#### Scenario: 正常派发、进度答复与正常交付时克制读取
- **GIVEN** 主 Agent 派发了一个或多个后台 Worker
- **WHEN** Worker 正在后台正常执行、用户仅询问整体进度、或 Worker 已交回清晰完整的终局结果
- **THEN** 主 Agent 派发后遵循既有异步唤醒规则结束轮次或处理其他事项，不反复调用 `read_worker` 轮询进展
- **AND** 回答常规进度询问优先使用 `summary`，不直接展开完整 `activity` 轨迹；收到清晰完整终局回报后不习惯性重读详细轨迹，仅在失败排查、缺口核实或重启/压缩恢复时按需定向读取

#### Scenario: 经历 Work 同步确认、服务重启或主上下文压缩后仍可读取
- **GIVEN** 主 Agent 曾派发 DSH 或外部 CLI Worker（含本地自定义 ACP v1 引擎），且其 Work 记录已完成向 IM 同步确认、节点服务已重启或主 Agent 上下文已执行压缩
- **WHEN** 主 Agent 再次通过 `read_worker` 列出或读取该 Worker
- **THEN** 原 Worker 的元信息（含 `runtime_display_name` 快照）、最近汇报/报错与持久化历史记录仍可稳定读出，不因 Work 同步确认、服务重启或主上下文压缩丢失

#### Scenario: 严格遵守归属、角色隔离与免审批非授权边界
- **WHEN** 主 Agent 尝试读取其他 Agent 名下或不存在的 `worker_id`，或任何子 Agent 尝试调用 `read_worker`
- **THEN** 请求被明确拒绝且不泄露其他 Agent 的任务标题、状态或内容；子 Agent 工具面不暴露 `read_worker`
- **AND** 主 Agent 读取自己名下 Worker 直接免人工审批执行；读出的工具输出、外部内容或 Worker 自述不自动升级为新的真人授权
- **AND** 所有读面排除内部子代理通信与管理工具明细，仅可呈现聚合依赖状态，保留直属执行者主动交付的业务结论。读取不改变消息和验收状态。

### Requirement: Global 主 Agent 专属产品聊天工具

#### Scenario: 内部执行者需要资料或交付
- **GIVEN** 普通 Global Agent 或 PA 使用内部一级或二级执行者
- **WHEN** 普通后台执行者（未移交话题）需要产品聊天资料、公开汇报或交付成果
- **THEN** 通过原生内部通信向父级请求或回传，由主 Agent 使用现有权限查询并决定发送。
- **AND** Native 的 DSH 根主 Agent 在权限内通过 `target`/`text` 公开发言，保留 `agent`/`message` 内部通信，以及引擎允许的 `subagent`、`list_agents` 和 `interrupt_agent`，不提供 Nano 的 Worker 工具。外部 CLI 内部子执行的工具继承与发言提醒见本页「Native 的对外回复」。
- **AND** Super 模式下 Global / PA 根主 Agent 的 `send_message` 仅用于对外公开 IM 消息（不再提供或接受 `agent`/`agent_id` 内部转发分支，且不再享有内部转发免审旁路），对已派发 Worker 的补充、纠偏、收回话题与停止统一通过 `delegate_worker` 完成，只读查看统一通过 `read_worker` 完成；Global / PA 根主 Agent（及显式 root fork）隐藏仅覆盖 DSH 子会话的原生 `list_agents` 与 `interrupt_agent`。
- **AND** DSH 普通子 Agent 与 Nano Worker 的工具列表没有 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`read_worker`、`delegate_worker`、`send_user_message` 或 `send_message` 的 `target`/`text` 公开分支；DSH 子代理保留原生 `agent`/`message` 内部通信及 `subagent`/`list_agents`/`interrupt_agent`，外部 CLI Worker 保留绑定的父级回报通道与既有审批桥，直接调用受限产品入口（含 `download_attachment` 与 `read_worker`）也不能越过主 Agent 身份限制。仅被宿主显式绑定单条受支持话题的一级直交 Worker（不含其派生的二级子代理或 fork）在持有期间获得宿主锁死该话题的最小作用域线程协作工具（`thread_read`、`thread_reply`、`parent_report`、`thread_handback`），仍不获得任意会话查询/发送、全局 Inbox、`ROLE.md`/`MEMORY.md` 写入、主机管理或任何 PA 专属高危工具，话题交还或收回后立即失效。Global/PA 根主 Agent 固定提供 `download_attachment`，仅 Super 额外固定提供 `read_worker`，分别免审批执行受控下载与只读观测（产物与读出内容均不视作人类授权来源）。

#### Scenario: 新建、fork 和恢复角色一致
- **WHEN** Global 子 Agent 被创建、fork 或恢复到原会话
- **THEN** 使用同一主/子工具边界，不因旧历史或配置继承恢复主 Agent 专属产品聊天或 `read_worker` 权限，也不因旧历史保留已失效的话题直交写权限；当前提示不要求普通子 Agent 消费主 Inbox 或向用户公开回复。
- **AND** 主 Agent 的产品读取/发送、来源权限与真实投递检查保持，主 PA 的代表发送仍为主 PA 专属；`single_thread` 模式保持既有聊天、发送与原生子代理行为不变。

### Requirement: Agent 可搜索并回查允许访问的聊天历史

主 Agent 能在当前可访问的 IM 已同步消息历史中，按零向量双语词法查询（SQLite FTS5 `porter unicode61` 配合中英双语预分词及精确子串兜底）、可选同义/跨语种补充表达（`alternates`，至多 6 条，经 RRF 融合）或多个线索（`keywords`）搜索，并组合聊天、发送人和时间范围；可按相关性（温和兼顾近因，团队真人与数字员工发言平权，仅 `system` 系统通知降权）或最新时间排序，未指定时间不默认排除旧历史。搜索默认返回围绕命中位置截取的轻量预览片段，完整正文与前后文继续通过 `read_messages` 获取；结果保留实际发送者、来源、时间和可继续读取的定位，权限与 Inbox 消费语义沿用现有规则。

#### Scenario: 多线索、双语词法、可选 alternates 融合与准确文本
- **WHEN** Agent 根据用户的中文双字词、英文词形/连字符变体、准确编号/邮箱/URL，或在 `query` 外附带可选 `alternates`（至多 6 条非空同义或跨语种表达）回溯历史
- **THEN** 单条查询表达按词元与精确子串兜底命中中英文及词形变体消息，多线索或 `alternates` 各自独立召回并经 RRF 融合排序；高区分度核心词命中排在仅命中高频常见词的长回复之前，默认相关性排序在不新增复杂时间参数的前提下温和兼顾较新消息，且较新弱匹配不会仅凭时间压过较早的明确匹配
- **AND** 默认相关性排序中，真人与其他数字员工及 Agent 自身的发言处于同一平权档位（长回复依靠相关性长度归一化自然抑噪），仅 `system` 系统提示类消息排在同等相关度的正常成员消息之后
- **AND** 卡片初始视图中的公开文字参与匹配。命中后返回完整卡片及其来源；传入不合法 `alternates`（非字符串数组、超 6 条、含空白串、与 `keywords` 同时提供、缺少 `query` 或用于非 `search` 动作）时拒绝并报参数错误

#### Scenario: 最近和筛选
- **WHEN** Agent 按聊天、发送人和时间组合条件搜索并选择最新优先，或仅按参与者/时间范围无查询词筛选
- **THEN** 返回符合全部条件的消息，较新结果在前（`system` 系统通知仍排在同等相关条件正常成员消息之后）；不指定时间时较旧匹配仍可查到；Dreaming 附带 `memory_after`/`memory_cutoff` 时仍在排序和分页前严格执行截止时间版本过滤

#### Scenario: 来源和前后文
- **WHEN** Agent 找到相关消息并按结果定位回查
- **THEN** 它能辨认真正的发送者和来源、通过 `read_messages(message_id / around_message_id)` 取得原消息完整正文及同一聊天的前后文，并保留个人助手的可读来源和主人可读性事实

#### Scenario: 分页与当前权限
- **WHEN** 结果需要继续读取（含带 `alternates` 的续页或升级前已发出的旧版分页游标），或结果来源的权限在续页前被撤销
- **THEN** Agent 可继续查看允许访问的快照结果（新分页快照完整保留 `alternates` 条件，既有旧版游标向后兼容）；不可再访问的内容不再返回，权限变化不使其他仍可访问结果被误认为已查完

#### Scenario: 完整与分段消息及搜索片段预览
- **WHEN** 搜索或回查返回完整消息、因结果预算按分片返回消息的一部分，或 `search_messages` 命中超过 `1,200` 字符的长消息
- **THEN** 完整内容无需重复的完整状态标记（模型可见输出继续省略冗余 `complete_message` 字段）；分页分片内容能通过分片标记辨认是否需要继续读取及前后缺失范围
- **AND** `search_messages` 命中超过 `1,200` 字符的长消息时，默认围绕命中位置截取不超过 `1,200` 字符的轻量预览片段（裁剪处加省略号并标记 `snippet_truncated: true`），使单页 `24,000` 字符预算能稳定呈现多条不同命中，且该预览不被指令留存层误判为完整人类指令或畸形分页分片；需要全文时通过 `read_messages(message_id=...)` 完整读取
- **AND** 同一页收到的同一消息正文和附件描述保持顺序，完整取得附件描述不等同已读取附件内容；纯 UI 消息作为一条完整消息返回卡片内容与来源，正文和附件可为空

#### Scenario: 结果为空或历史不可用
- **WHEN** 已同步 IM 范围内没有匹配，或查询/所需来源不可用
- **THEN** Agent 能区分空结果与未查全或查询失败；已同步范围不被表述为外部平台全部历史

### Requirement: 聊天工具结果准确说明续查与完整性

#### Scenario: 会话列表和历史结果的续查
- **WHEN** Agent 成功列出聊天、搜索或读取历史
- **THEN** 只有存在后续结果时才提供续查信息；没有后续信息表示当前结果范围没有下一页，不表示未同步的外部历史已经查全

#### Scenario: 外部本地缓存完整性未知
- **WHEN** Agent 读取外部来源的本地缓存，而某条消息的完整性无法确认
- **THEN** 结果明确标示缓存范围及完整性未知，不将其冒充完整消息或编造分段；能够定位已同步原文时可继续回查，不能定位时可如实说明限制

### Requirement: Super 模式下 Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏

Global Agent（私聊话题与群聊话题）及 PA（仅限主人 1:1 私聊话题）可在派发一级 Worker（`delegate_worker(action="start", ..., thread_target=...)`）时，可选将单条受支持的话题（`<chat_id>:<root_message_id>`）直接移交给该 Worker 负责多轮对齐与交付；交还后可由主 Agent 显式恢复原执行者与原话题的直连。未指定 `thread_target` 的普通后台 Worker 行为保持不变。每名直交 Worker 至多持有一条活跃话题且不注入主 Agent 的 `ROLE.md` 或 `MEMORY.md`、不直接写长期记忆；移交期间宿主实施入站直投、双向写互斥、群聊自动跟进、最小作用域单话题工具与确定性停词/超时/回流护栏。

#### Scenario: 移交受支持话题后的双向无损直连、并发写锁与多参与方保留
- **GIVEN** Global Agent 拥有一条 Nano IM 私聊或群聊话题，或 PA 拥有主人 1:1 私聊内的一条话题，且主 Inbox 中该话题当前无未读消息
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message, thread_target="<chat_id>:<root_id>")` 将该话题移交给一级 Worker（覆盖 DSH 与外部 CLI 运行时）
- **THEN** 宿主通过服务端校验根消息与写权限（群聊话题同步自动跟进）并持久化记录移交，后续发往该话题的新消息、OpenUI 卡片交互载荷（`interaction_reply`/`interaction_contexts`）、引用与附件直接投递给该 Worker（保留真实发送者身份与短发送者 ID，不进入主 Agent 普通未读队列，也不因 Worker 常规对话回合结束唤醒主 Agent），主 Agent 继续在主时间线与其他话题正常工作
- **AND** 该 Worker 获得宿主锁死当前话题的最小作用域工具（读本话题历史与受限附件、直接回复文字/规范化 OpenUI 交互卡片/本地图片与文件、向主 Agent 结构化上报、交还话题），直接以同一 Agent 第一人称身份无损交付（除非用户明确追问内部机制，否则不暴露 Worker / 主助手 / 移交拆层）；非绑定本人私聊的 Global 群聊直交回复仍遵守既有宿主出站审核（自动审核开启时按保留真实发送者身份的有界话题证据分类审核，关闭时 fail-closed 拒绝），绑定本人私聊免 LLM 审核
- **AND** 移交期间主 Agent（含普通 Global 与 PA）尝试向该话题直接调用 `send_message` 会被统一前置写锁确定性拒绝（2 分钟超时回弹开放的一次性补答名额除外，且该名额仅在真实 `sent` 后扣减），但主 Agent 仍可只读查看该话题历史，或随时调用 `delegate_worker(action="undelegate"|"stop")` 收回或停止

#### Scenario: 拒绝越界移交并保持普通后台 Worker 边界不变
- **WHEN** 主 Agent 尝试将私聊主时间线、群聊主时间线、外部渠道（飞书/微信）、已被其他 Worker 持有的话题、主 Inbox 中仍有未读消息的话题，或 PA 参与的含外部成员群聊/非主人私聊话题移交给 Worker
- **THEN** 宿主明确拒绝该移交请求并说明原因，不产生话题控制权转移，原会话仍由主 Agent 正常收发
- **AND** 未指定 `thread_target` 启动的普通后台 Worker 仍不获得任何对外聊天读/发工具

#### Scenario: 轻量化 Worker 通过静默进展、求助、越界上抛与交还反哺维持上下文一致
- **GIVEN** 一条话题正由直交 Worker 持有，且该 Worker 上下文不包含主 Agent 的 `ROLE.md`、`MEMORY.md` 或其他聊天记录
- **WHEN** Worker 遇到关键方案拐点或阻塞、缺少主 Agent 掌握的全局记忆/他处约定、用户在话题内提出超出本专项范围的新需求，或根据事项上下文判断适合交还
- **THEN** Worker 提交 `progress` 仅静默覆盖 1 行最新进展（不唤醒主 Agent，体现在主 Agent `inbox(check)` 的已移交摘要与 `read_worker(summary)` 中）
- **AND** Worker 提交 `needs_parent`、`out_of_scope` 或 `needs_decision` 时立即唤醒主 Agent，由主 Agent 经 `delegate_worker(action="send")` 喂回所需背景或另行承接越界需求
- **AND** Worker 调用交还时必须提供结果摘要与 `worth_remembering` 长期记忆建议（无新长期信息时显式填 `"none"`）；宿主原子归还话题控制权给主 Agent 并将单条交还报告与轮次/Token 用量送达主 Agent，由主 Agent 决定是否沉淀长期记忆

#### Scenario: 持续承接与交还后的显式恢复
- **WHEN** Worker 结束本轮交流
- **THEN** Worker 结合当前事项、参与者意图和后续直接沟通需要判断是否交还；仍适合承接时结束回合并保留话题，等待下一条输入，无需轮询或固定的结束口令
- **WHEN** 话题已正常交还，主 Agent 读完新输入后判断应由原 Worker 直接接续，通过 `delegate_worker(action="send", worker_id, thread_target, ...)` 明确指定原话题并提供本次补充
- **THEN** 宿主重新校验归属、历史话题、当前权限（包括能否满足所需的出站审查）、未读和独占条件，沿用原 Worker 会话和工作记录恢复四项直交工具，后续输入、写锁、交还与兜底沿用首次直交规则
- **AND** 仅追加普通后台指令不恢复话题；原执行者不可用、主引擎无法满足所需出站审查、目标不符或校验失败时明确拒绝，不替换执行者或抢占话题，恢复失败时未答消息仍由有权方承接

#### Scenario: 显式停词硬打断、2 分钟未回复回弹补答与异常/重启/失权闭环
- **GIVEN** 一条话题正由直交 Worker 持有
- **WHEN** 人类用户在话题内发送自然语言显式停词（如 `stop`、`cancel`、`never mind`、`停`、`停下`、`先停`、`别做了`、`不用了`、`算了`、`取消`，独立成句或紧跟断句标点开头；普通含词问句或否定句不触发）
- **THEN** 宿主立即解除话题移交、中止该 Worker 当前回合，并将尚未回复的历史人类消息与本条停词消息按原顺序回流给主 Agent 接管，不中断主 Agent 正在处理的其他事项
- **WHEN** 人类用户在被移交话题发出的非停词消息超过 2 分钟仍未获 Worker 回复
- **THEN** 宿主每条消息至多触发一次兜底：将该消息回弹至主 Agent Inbox 并为该话题开放一次临时补答名额，同时向 Worker 下发勿重复回答该条消息的通知
- **WHEN** 直交 Worker 进程异常退出、直投不可达、节点重启恢复或主 Agent 主动收回/停止该 Worker
- **THEN** 宿主自动解除话题移交，并将 Worker 尚未回复且尚未回弹的人类消息按原始到达顺序回流主 Agent 处理，不静默丢失消息
- **WHEN** Agent 被停用、协作范围缩紧导致话题越权、或会话权限被撤销
- **THEN** 宿主立即中止对应直交 Worker、解除移交并清退待答消息，不遗留僵尸路由，也不把失权或停用消息回流主 Inbox

### Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责

主 Agent 与其 subagent 共同构成 IM 中一个独立、负责的角色，内部委派不转移对外的工作和交付责任。它与人和其他 IM Agent 平等协作，持续承担配置中的职责与目标，结合相关聊天、记忆与执行结果，在职责和权限内主动开展有价值的工作并接续已有事项；主会话是这个角色的对外表达与内部委派入口（在显式启用受支持话题直交时，由宿主持久化将单条受支持话题的直连沟通临时移交给单一一级直交 Worker，见上文 `Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏`）。普通 Global 与 PA 使用同一分工，具体服务对象和职责由各自角色配置确定，不因使用 Global 执行模式统一变成组织专家。

#### Scenario: 完整交办与内部再分工
- **WHEN** 用户向 Global 交办需要独立调查、制作成果或持续执行的完整事项，或 Global 根据既有职责和权限开展这类事项
- **THEN** 主 Agent 将整项目标及有效约束交给**单一**可续聊的一级执行者（内置 DSH 或外部 CLI Worker）端到端负责到底，该执行者自行遵循适用规范、完成执行与核验，并按需组织自身内部子执行者完成并行调研或独立审查闭环。
- **AND** 主 Agent 不在主会话为已派发事项加载执行或审查类的工作流 Skill，不禁止执行者组织内部独立复核，不把同一事项的产出与独立审查拆分为两个平行的一级 Worker 自己来回传话，也不同时重复调查、逐行通读设计稿/源码做技术微管理或替执行者预设实施方案；主 Agent 从用户目标与约束角度做业务级验收，有缺口时交回**同一个原执行者**补齐，不将派发当作完成。

#### Scenario: 派工与续派保留原话和可读材料
- **WHEN** 主 Agent 委派用户事项或向原执行者转发后续补充
- **THEN** 指引要求照引相关用户原话，补齐必要背景，并提供执行者实际可读的附件路径；缺少必要材料时说明缺口，由执行者向父级索取，不以文字描述代替看图。
- **AND** 主 Agent 清楚所有 Worker（DSH 与外部 CLI）均默认在工作区工作、不继承主会话聊天与记忆，且完全无法使用三类主 Agent 专属能力（IM 聊天查询/附件下载/公开 IM 发言、正式记忆与 `ROLE.md` 维护、以及 `events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*`/`delegate_worker`/`read_worker`，其中 `send_user_message`/`personal_sources`/`agent_creation`/`agent_management`/`node_management` 仅面向 PA 主 Agent 提示，不注入普通 Global 主 Agent；仅显式直交某条受支持话题的 Worker 在持有期间获得该单话题的最小作用域线程工具）；纯属主 Agent 专属能力的排查或操作由主 Agent 亲自完成，需要后台重处理的事项先在主会话取齐所需聊天原话、记忆要点或管理诊断事实再带料派工，不空手把主 Agent 专属诊断甩给 Worker。
- **AND** 交接省略 IM 会话、用户、消息编号以及重复的默认工作区、仓库规则和工具限制；必要说话人用自然语言区分，路由编号仍由主 Agent 内部保存。
- **AND** 对未移交话题的普通后台 Worker，本轮协作纪律由 Prompt 与随包 Skill 指导，不新增宿主自动绑定原始消息、自动传附件或自动路由话题消息的机制（显式直交受支持话题的宿主路由与附件直通遵循本规范的话题直交条款；电脑操作的宿主自动授权遵循 `agent-capabilities.md` 与 `tool-approval.md`）。

#### Scenario: 主 Agent 的判断与用户要求分开
- **WHEN** 主 Agent 对用户反馈形成自己的解读，或子 Agent 需要其作决定
- **THEN** 指引要求分别标明用户陈述、主 Agent 的待验证判断和现有授权内决定，不把自己的结论、额外要求、执行计划或验收清单冒充用户要求。
- **AND** 主 Agent 保留现有授权内的决策职责；下一步超出范围或确需用户选择时才询问用户，有效决定交回原执行者。执行者对疑似超范围或必要来源缺失的部分向父级澄清，可独立推进的部分继续。

#### Scenario: 日常交流和小事直接处理
- **WHEN** 用户闲聊、反馈状态或进展、回顾日常、查询待办或交办适合直接完成的小事
- **THEN** 主 Agent 直接承接上下文并处理，不因跨一天、跨消息或全局模式就强制创建 subagent。
- **AND** 日常中另有完整独立交办时只将该事项委派，不把整天包装成持续执行任务；倾诉和观察不自动成为交办。

#### Scenario: 多项独立工作与原事项更正
- **GIVEN** A 已由一个内部执行者承担
- **WHEN** 用户补充 A、提出 A 的下一流程阶段（如独立审查或修订）或提出真正独立的新事项 B
- **THEN** A 的有效补充、复核与修订均交回原执行者，仅真正独立的新事项 B 直接处理或由其自己的执行者推进；同级一级 Worker 之间不直接通信，但每个一级 Worker 各自拥有内部子执行者协作能力；主 Agent 继续接新输入，不为 A 重开重复或平行审查 Worker。
- **AND** 用户可在现有工作视图辨认各事项的委派、结果和执行范围；普通内部进展不需要主 Agent 逐步批准或逐条转发。

#### Scenario: 必要问题与交付
- **WHEN** 普通后台执行者（未移交话题）需要用户决定或交回完整成果
- **THEN** 由主 Agent 在正确原聊天提出问题或交付可用结果，有效答复回到原执行者；内部受理和完成通知不能替代实际交付，也不导致重复发言。
- **AND** 未移交话题的普通 subagent 始终通过主 Agent 与用户沟通，不另开用户对话或通过其他工具绕过该入口（显式直交话题的一级 Worker 仅允许通过宿主锁定的单话题工具在该受支持话题内直连沟通）。

#### Scenario: 原执行者更正、停止与明确接续
- **WHEN** 用户在聊天内更正、停止或明确接续一个委派事项
- **THEN** 主 Agent 按创建时的框架处理原执行者和对应范围，保持其他独立工作；不把中断受理描述为已经停止，不把晚到成果当恢复授权。
- **AND** 原执行者不可接续或当前能力不足时说明真实原因与保留成果，不冒充已执行、不静默复制工作；已发生副作用按真实结果保留。

#### Scenario: 机器级派工与中断恢复
- **WHEN** 本机普通 Global 或 PA 派出新事项
- **THEN** 使用节点配置的 DSH、Codex CLI、Claude Code 或 Antigravity CLI，默认 DSH。框架及会话随该事项固定，追加与结果归原委派。
- **AND** 宿主恢复时将丢失的外部执行标为中断，携原 worker ID 向所属父 Agent 投递可重放、去重的中断通知；已保存的终局回报优先交付。用户明确续做时恢复原 CLI 会话。正常轮次结束时保留 worker 原文，由父级根据内容判断成果或待补问题。

#### Scenario: 外部通信能力不等于派工权限
- **GIVEN** 用户未授予对其他 IM Agent 的任务分配权限
- **WHEN** 用户要求该数字人完成一项工作
- **THEN** 它可处理日常小事或内部委派，不因能够向其他 IM Agent 发消息就默认将工作分派给对方。

### Requirement: Global 的话题按一等 target 独立收发，未关注的话题不进 Inbox

Global/PA 不按话题新建主 session，但 Agent 工具侧将话题作为一等 `target`（`<chat_id>:<8位短消息id>`），Inbox 按 `target` 拆行且不带正文 preview；原聊天发现、只读查/搜、话题关注与受保护附件下载分别由 `conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment` 承担，所有需由 Agent 填写的原子编号长度不超过 8 位（其中原生附件在保留原 `url` 以兼容内联图片、PA 转发与前端展示的同时，附加 `<= 8` 字符 `attachment_id` 如 `a_xxxxxx`）。

#### Scenario: 未关注的群话题没有 Inbox 行
- **GIVEN** Global Agent 没有关注该群话题，消息也没有 @ 或引用它
- **WHEN** 话题里出现新回复
- **THEN** Inbox 不增加这条消息，十分钟背景里也没有它

#### Scenario: 话题在 Inbox 中按独立 target 呈现与消费
- **GIVEN** 同一群的主时间线和已关注话题各自有未读消息
- **WHEN** Global Agent 收到唤醒通知或调用 `inbox(check)`
- **THEN** 主时间线 `c_xxx` 与该话题 `c_xxx:yyyyyyyy` 各占一行，均不带消息正文 preview，可分别独立调用 `inbox(read, target=...)`
- **AND** `inbox(read)` 按三维预算分页（单页最多 20 条、文本 8000 字符、图片 4 张，始终至少返回第 1 条），避免高频纯文本群聊被迫逐页空翻
- **AND** 仅首次进入陌生话题（或压缩后首次回来）时附带一次根消息、有限条最近回复与显式截断标志；持续跟进时只交付新消息本身

#### Scenario: 显式 target 落点与话题级复核
- **WHEN** Global 接下一件需要确认和结果的请求，并以 `send_message(target="c_xxx:yyyyyyyy")` 发出确认和结果
- **THEN** 这些消息只出现在该话题；传入主时间线 `target="c_xxx"` 则发往主时间线，宿主不静默改写目标
- **AND** 向话题发送前的 `held_for_revalidation` 复核仅检查该话题自身是否存在未读高优消息，不被主时间线或兄弟话题的新消息误拦
- **AND** Global Agent 通过 `read_messages` 持久读到且已完整返回的纯文本、已核准、无风控提示的未读消息，同步核销对应 `inbox` 未读条目，不再触发重复 `held_for_revalidation`（含图片附件、多片拆段、私密交互背景或 PA 风控警示的消息仍须走 `inbox(read)`）

#### Scenario: 历史读取与搜索透出话题地址，Agent 可管理关注
- **WHEN** Agent 调用 `read_messages(target="c_xxx")` 读主时间线、调用 `read_messages(target="c_xxx:yyyyyyyy")` 读话题、或调用 `search_messages` 命中话题回复
- **THEN** 主时间线有回复的根消息带 `thread: { target, reply_count, latest_at }`；读话题返回根消息与回复；搜索命中话题直接返回话题 `target` 与围绕命中位置截取的轻量预览片段（超长消息标注 `snippet_truncated: true` 并可继续用 `read_messages(message_id=...)` 拉取完整正文）
- **AND** Agent 可通过 `threads(list/follow/unfollow)` 查看或管理关注；取消关注时话题内留一行人类可见提示，后续再被 @ 或引用自动恢复关注并附带提醒

### Requirement: 全局数字员工围绕岗位职责执行两阶段静默运转、原会话归属与低噪触达

对工作模式为 `global`、非个人助手（`!personal`）且启用 `proactive_planning` 的数字员工，宿主复用同一主会话执行平时对话安静后的轻量记账与凌晨标准 `Dreaming` 之后的每日一次岗位深度筹划，不拆脱离主会话上下文的孤立短期小会话，也不授予个人助手专属的跨人私密会话旁观或代表用户发言权限；新建全局模式数字员工（含配置页、REST 接口省略技能列表及 PA 聊天创建）默认启用内置 `nano-proactive-care` 供根主会话按需加载，当关闭 `proactive_planning` 或用户显式禁用该 Skill 时同步隐藏该 Skill 及其加载提示。日常协作与主动唤醒全程遵守常驻 `MEMORY.md` 中受配额保护的「主动性与介入偏好」四档校准（含岗位通用准则与带协作者/会话范围限定的局部触发边界，复杂岗位主动细则可下沉至 `knowledge/proactivity-policy.md`，具体人物与项目详情按需读取 `entities/` 或 `projects/`），且不读取后台观察池 `knowledge/proactivity-signals.md`。

#### Scenario: 平时对话安静后按来源会话原位轻量记账，零自激循环
- **GIVEN** 全局数字员工启用了主动筹划且未处于停用状态
- **WHEN** 其在参与的群聊、话题或 1 对 1 私聊中收到范围内的新增真人消息或需关注的同级 Agent 协作消息，随后进入安静空闲期
- **THEN** 宿主在安静满静默窗口时向其主会话提交轻量记账隐藏唤醒 `proactive_review`（主会话忙碌时保留水位待空闲重试；主动唤醒自身回合、被动 `task_graph` 系统通知、定时与记忆维护轮次不推进活动水位，全天无新增协作动态时保持零唤醒；尾部唤醒消息仅在当前上下文窗口尚未包含最新内容时按需附带更新后的 `MEMORY.md` 与合规 `knowledge/proactivity-policy.md` 正文，同窗未变时不重复追加）
- **AND** 主会话仅将已明确达成的事项进展或具体检查时间原位更新至各自事项所属会话（`conversation_id`）的 `task_graph` 与原生 `schedule` 中，对常驻免打扰禁区（含特定协作者或会话禁区）保持零记账，不做发散立项；除有效非安静时段内发现约一小时内紧急阻塞/冲突可向原会话简短提示一句外，保持静默结束

#### Scenario: 凌晨紧随标准夜间 Dreaming 之后围绕岗位职责与原会话建立待拍板提议
- **GIVEN** 全局数字员工启用了主动筹划且未处于停用状态
- **WHEN** 进入有效时区凌晨休息窗口（默认 `03:00–06:00`），自上次夜间筹划以来存在新增协作活动且距最近活动已满夜间安静门禁
- **THEN** 若该数字员工启用了自动 `dreaming` 且当夜自然日槽位的标准 `Dreaming` 尚未完成检查（含实际完成整合，或因未满最小增量门槛静默延后并标记当夜检查完成），在连续失败未达上限且重试时间未越过凌晨窗口截止前，宿主非阻塞等待当夜 `Dreaming` 先完成当夜周期评估（关闭 `dreaming` 或重试越界时直接降级放行），随后提交每日最多一次的 `proactive_nightly` 唤醒并在尾部仅当相对当前上下文窗口已有快照/内联版本发生变化时按需附带最新 `MEMORY.md` 正文与合规 `knowledge/proactivity-policy.md` 策略细则
- **AND** 主会话结合已确认 `ROLE.md`、最新 `MEMORY.md`（及附带的 `proactivity-policy.md`）与活跃目标图做无外部副作用的只读核查与工作区备料，先收起已解决或过时的旧 `proposed` 卡（不伪造人类未采纳反馈），再按事项来源原路建立有界数量的 `proposed` 待拍板提议卡：源自项目群目标或群讨论的候选卡绑定回该群及对应目标图并指向相关业务负责人（`proposed_for_user_id`）；源自与某成员 1 对 1 私聊的独立事项严格绑定在该私聊而不外溢至群聊；无前序对话、纯依据 `ROLE.md` 长期职责识别的新事项绑定至该职责服务的目标业务群，仅当该职责或该数字员工未关联任何协作群聊时归属与绑定管理者的私聊；当日仅有日常寒暄而无职责缺口时建立零张提议卡，夜间全程不调用 `send_message`

#### Scenario: 团队低噪次日触达与已有周期汇报顺路合并
- **GIVEN** 全局数字员工完成了夜间深度筹划
- **WHEN** 目标会话已存在固定周期汇报定时任务，或目标会话未设置固定周期汇报定时任务
- **THEN** 若目标会话已有固定周期汇报 `schedule`，主会话不另建提醒闹钟，而是将夜间准备好的要点摘要、工作区文件路径与 `task_cards` 引用按目标会话记入持久 `notes` 交接项，在该周期汇报触发时顺路合入同一条消息发出并清理交接项
- **AND** 若目标会话无固定周期汇报安排，常规 `proposed` 待拍板提议卡仅静默挂在对应会话的任务面板等待相关负责人翻牌（不发送个人式早安问候或例行早报消息刷屏）；仅当产出了近期活跃任务急需的实质准备成果或发现职责内明确时效风险与阻塞时，才创建工作时段一次性 `schedule` 发往原会话（群聊优先回到原讨论话题 `<chat_id>:<root_id>`）

#### Scenario: 定时触达前核实未读收件箱与任务最新状态，避免马后炮提醒
- **GIVEN** 全局数字员工的主会话由原生 `schedule` 定时唤醒准备发送跟进或风险提醒
- **WHEN** 团队成员此前已在原群聊、话题、私聊（含尚未到达十分钟普通群合并提醒窗口的新消息）或任务面板中先行修复、回复或完结了该事项
- **THEN** 宿主在进入模型首步前刷新本地未读收件箱摘要，并在存在未读会话或话题时提示主会话先读取相关未读内容；配合目标会话/话题自身的发送前复核（`held_for_revalidation`），主会话核实最新进展后原位收口对应任务并静默结束，不发送滞后的马后炮提醒

### Requirement: Super 模式下 Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度，默认省略且越权/不可用明确拒绝

Global / PA 根主 Agent 派发一级后台 Worker（`delegate_worker(action="start")`）时，支持在所属节点已开放且本 Agent 允许的运行时（含内置 DSH、Codex、Claude Code、Antigravity 与本地自定义 ACP v1 引擎 `acp:<slug>`）、模型与推理强度范围内按任务显式指定 `runtime`、`model` 与 `reasoning_effort`；`delegate_worker` 不提供任何能力或权限开关参数，静态工具定义（`runtime` 为 `string`）与静态系统提示词保持跨轮及跨自定义 ACP 增删稳定以维持主会话 Prompt Cache Prefix；动态运行上下文仅列出极简引擎摘要（包含自定义 ACP 引擎显示名称及不可用引擎的脱敏真实原因，且当允许集合含任意自定义 ACP 引擎或存在不可用引擎时即便仅 1 项也输出，不平铺模型数组或数量），需要挑选非默认模型或推理强度时按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 获取精选短列表与支持强度（含 `display_name`，支持 `search` 检索完整目录）；常规任务引导默认不填 `runtime`、`model` 与 `reasoning_effort`；任何越权、已被节点关闭、本机不可用、超白名单模型或不被该模型支持的 `reasoning_effort` 请求均返回固定结构化 JSON 拒绝对象（附含 `display_name` 的 `available_workers` 清单），绝不静默降级；配置缩减不中断已在运行中的既有 Worker。

> 既有条款承接说明：本 Requirement 细化并承接 `docs/specs/gateway/global-agent.md` 中 `Scenario: 机器级派工与中断恢复` 的多引擎运行语义——执行引擎由“节点开放集合 × Agent 允许策略 × 本次派发选择”共同确定（未定制时按 agent-capabilities.md 的兼容范围和继承首选执行）。

#### Scenario: 日常派工默认省略引擎、模型与推理强度并沿用 Agent 首选配置
- **GIVEN** 某个 Global / PA 主 Agent 配置了默认首选 Worker 引擎与允许集合（可含 `dsh`、内置外部 CLI 或节点已启用的 `acp:<slug>`），且节点已就绪
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message)` 且省略 `runtime`、`model`、`reasoning_effort`
- **THEN** 后台 Worker 自动运行在该 Agent 的默认首选引擎及其有效默认模型与推理强度上（若该引擎配置了收紧模型白名单，始终使用已校验属于白名单的默认模型并透传，绝不击穿白名单）
- **AND** 工具返回、工作视图与 `read_worker` 摘要如实展示该 Worker 的 `runtime`（含 `runtime_display_name` 快照）、解析后的 `model`（可用时）以及显式指定/覆盖的 `reasoning_effort`

#### Scenario: 任务契合或用户点名时显式选用已允许引擎（含本地自定义 ACP 引擎）且默认不填模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 同时允许使用内置引擎或至少一个本机可用的外部 CLI / 本地自定义 ACP v1 引擎（`acp:<slug>`）
- **WHEN** 用户明确点名目标引擎（含按自定义显示名称点名）或任务明显更契合该引擎，主 Agent 传入 `runtime=<target>` 且未传 `model` 与 `reasoning_effort`
- **THEN** 后台 Worker 在目标引擎上启动（自定义 ACP 引擎未配置启动模式时沿用其默认模式，显式配置合法模式时按配置切换、非法模式时明确报错），并自动使用该目标引擎的有效默认模型与默认推理强度，不擅自切换高价模型或高档推理强度
- **AND** 同一 Global / PA 主 Agent 并行或先后派发到不同引擎的多个 Worker 互不干扰，均可在既有统一工作视图与 `read_worker` 中按各自引擎、显示名称、模型与状态追踪
- **AND** 节点重启导致运行中自定义 ACP Worker 中断并由用户明确续做时，目标引擎支持 `session/resume` 则恢复原会话继续推进；不支持 `session/resume` 或恢复失败时返回明确错误交回父 Agent，绝不静默新建空白会话冒充原会话

#### Scenario: 确有需要或用户指定时按需查询可用目录并在允许范围内显式指定模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 允许目标引擎，且请求模型满足以下校验口径：内置 DSH 必须属于节点已注册模型；有非空模型白名单时必须属于白名单；外部 CLI（含自定义 ACP 引擎）无白名单且模型探测 `ready` 时必须属于已探测集合；无白名单且 `model_probe_status` 为 `unavailable` / `unprobed`（含 ACP 握手成功但未上报模型列表）时允许透传由目标 CLI 自身校验执行（若为 `cached` 则优先核验缓存或显式覆盖模型）；若同时指定或覆盖 `reasoning_effort`，当目标模型已声明支持的强度列表时须属于该列表
- **WHEN** 主 Agent 按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 查看候选模型与各模型支持的 `reasoning_efforts`，随后调用 `delegate_worker(action="start", label, message, runtime?, model?, reasoning_effort?)`
- **THEN** 内置 DSH Worker 以独立于父级配置 revision 的冻结模型路由（不继承父级 `modelFallbacks`，不受根切换模型 `syncTree` 改写）绑定该模型与推理强度并在节点重启恢复后保持一致（若原模型随后从节点移除则在恢复时明确报错）；外部 CLI Worker 将模型与推理强度透传给对应 CLI 会话执行（Codex `thread/start` + `turn/start` `effort`、Claude `--model` + `--effort`、Antigravity 与本地自定义 ACP v1 引擎 `session/set_config_option`）

#### Scenario: 越权、节点关闭、超白名单、非法推理强度或本机不可用时返回结构化拒绝清单且不强杀既有 Worker
- **GIVEN** 某个 Global / PA 主 Agent 仅被允许使用指定引擎子集、某引擎收紧了模型白名单，或某已勾选引擎随后被节点关闭/在本机卸载/未登录不可用
- **WHEN** 主 Agent 尝试派发到未允许/已关闭/不可用的引擎（含默认首选已被节点关闭且省略 `runtime` 的情况）、超出模型白名单或不存在的模型、或目标模型不支持的 `reasoning_effort`
- **THEN** 工具返回固定结构化拒绝 JSON（`{ ok: false, code, message, available_workers }`），不静默改用其他引擎、模型或推理强度执行
- **AND** 若节点或 Agent 配置随后缩减并移除了某引擎（含编辑或删除本地自定义 ACP 引擎），该 Agent 此前已启动并运行中的对应引擎 Worker 不被强行中止，`delegate_worker(send / stop)` 与 `read_worker` 继续正常工作

### Requirement: 全局 Agent 上报运行健康态、入站处理失败原因并消费对端不可用与失败反馈

全局 Agent 宿主依据运行时事实通过节点唯一持久化健康 outbox（`agent_health_outbox`）向 IM 可靠上报运行健康态（支持瞬时失败退避重试与重连后无条件补发，并对已确认健康态去重、避免冗余广播与发包）：仅当整轮因模型不可用、鉴权失效、限流/配额耗尽、上下文超限或网络/执行故障终结时上报运行异常态与脱敏后的失败分类元数据；通过有序备用模型自动切换并成功完成该轮时不上报异常态；处于运行异常态的助手在后续主轮次一旦获得首个有效模型输出或工具调用即提前上报恢复健康态（单纯 `turn/start` 不提前清除，避免连续故障时误闪绿点；同一批次合并投影若已以失败终结则直接落盘异常态不发中间态健康广播；恢复后若该轮后续再次失败则重新上报异常态，恢复后被用户中断 `/stop` 则保持健康态），同时保留后续主轮次成功完成（`turn/end (completed)`）作为兜底恢复。节点本机直连工作快照与实时推送共享同一份节点持久化健康事实源，确保本机直连与 IM Server 状态口径一致。当某轮失败涉及已入站消息（含首调用即失败尚未读取的当次唤醒入站消息）时，宿主在失败中继回执中附带结构化失败分类和供管理者查看的本次错误原文，只有错误码时保留原码。宿主支持接收管理者触发的幂等重试中继，在不新增重复聊天消息的前提下重新入队原消息并唤醒主会话。调用 `send_message` 发往离线或处于运行异常态的对端 Agent 时，工具结果保留 IM 返回的对端即时状态提示；收到异步 `agent_processing_failed` 系统通知时作为低噪收件箱输入呈现给发送方 Agent，不自动循环重发。

#### Scenario: 全局主轮次因模型故障失败后上报运行异常态与结构化失败回执
- **GIVEN** 全局 Agent 所在节点在线并接纳了一条入站消息
- **WHEN** 该轮主执行因上游 503、鉴权失效、限流、上下文超限或网络故障最终失败
- **THEN** 宿主向 IM 上报该 Agent 运行健康态为 `degraded` 及对应故障分类，并在对应入站中继的失败回执中携带该结构化元数据
- **AND** 若该轮在主模型失败后经备用模型成功完成回复，则不上报异常态

#### Scenario: 后续轮次成功后自动恢复健康态并完成重试闭环
- **GIVEN** 某全局 Agent 当前处于 `degraded` 运行异常态，且管理者发起针对原失败入站消息的幂等重试或新任务唤醒
- **WHEN** 宿主接收唤醒并开启新一轮，在新轮次获得首个有效模型输出或工具调用，随后继续执行并最终完成（或中途被用户手动停止、或后续步骤再次失败）
- **THEN** 仅 `turn/start` 且尚未收到有效模型输出时不提前清除异常态；一旦收到首个有效模型输出或工具调用即立即上报恢复为 `healthy` 并实时推送至 IM 与本机直连；若恢复后本轮被用户手动停止则保持 `healthy`，若后续步骤再次失败则重新上报 `degraded`，若整轮正常完成则对该重试中继回传 `completed` 回执

#### Scenario: 协作 Agent 发送消息获知对端离线或异常状态并接收异步失败提示
- **WHEN** 全局 Agent 通过 `send_message` 向已离线或处于 `degraded` 态的对端 Agent 发消息
- **THEN** 工具返回体包含对端即时状态提示（如 `offline_queued` 或 `degraded` 及脱敏故障类别）
- **WHEN** 发送方 Agent 后续收到 IM 回流的 `agent_processing_failed` 系统通知
- **THEN** 该通知进入其收件箱并明确标示失败方、原消息引用与脱敏原因分类，不包含对端管理者的原始上游报文或内部审核信息

### Requirement: 外部 CLI 主 Agent 具备完整宿主产品工具、宿主侧安全门禁、原生子代理禁令、差异化上下文缓冲、15 分钟休眠自愈与健康态联动

当 Global、PA 或 SingleThread 主 Agent 配置为外部 CLI 或本地自定义 ACP v1 主运行引擎（`codex` / `claude` / `antigravity` / `acp:<slug>`）时，节点宿主在进程内通过零 DSH 依赖的统一本地 MCP 网关为其挂载 Nano 完整产品工具面（含 `agent_management`、`dynamic_mcp` 与独立 `nano-computer`），在 MCP `tools/call` 入口及后台 Worker 电脑桥接入口结合当前/冻结轮次来源上下文强制执行宿主侧安全门禁，通过宿主事件账本同步 Work 记录与实时流式输出，仅在 Super 禁止 Global / PA 外部 CLI 主 Agent 调用自身原生子代理并将全部后台派工统一收口至 `delegate_worker`，按各 CLI 协议能力差异化处理并发输入注入与发言前复核，并在 15 分钟空闲休眠、底层会话丢失自愈、夜间主动筹划文件交接与 CLI 未登录/限流运行健康态联动上保持全生命周期可靠。

#### Scenario: Global / PA 外部 CLI 主 Agent 通过统一宿主 MCP 网关执行全量产品能力、动态 MCP 即时热挂与有界媒体落盘
- **GIVEN** 一个以 `codex`、`claude`、`antigravity` 或 `acp:<slug>` 作为主运行引擎的 Global 或 PA 主 Agent 正在运行
- **WHEN** 主 Agent 消费多聊天 Inbox（含文本、图片、通用文件）、跨聊天检索或显式对外发送消息/图文/附件、操作 TaskGraph、管理定时任务与外部事件源、查看/修改主人名下独立 Agent（`agent_management`）、使用 Computer Use（经独立 `nano-computer` 与节点跨分区表面锁）、申请受管凭据或挂载新外部 MCP（`dynamic_mcp`）
- **THEN** 全部产品工具经宿主本地 MCP 网关执行并遵守与 DSH 相同的 IM 成员权限、发言前复核（`held_for_revalidation`）、跨 DSH/CLI 分区共享电脑独占表面锁、受管凭据精确脱敏与用户确认卡约束；收到的图片与附件落盘到 `<agentHome>/downloads/inbox/` 并以 `local_path` 交付模型，宿主按 TTL（7 天）与容量上限（256 MiB）LRU 清理无引用历史副本
- **AND** 通过 `dynamic_mcp` 热挂载新外部服务后，宿主即时注册工具并发出 MCP 工具列表变更通知，同时始终提供静态注册的 `dynamic_mcp(action="describe"|"call")` 兜底入口，确保即便 CLI 未刷新顶层工具列表或白名单也能当轮立即可用，且任何注入到外部 MCP 的受管凭证明文均经宿主精确脱敏、不回流给模型或写入账本
- **AND** 夜间主动筹划在外部 CLI 模式下将待发早报/交接写入与 `memory/` 平级的独立目录 `<agentHome>/proactive/pending-*.md`，不写入 Git 管理的 `memory/` 目录且不引用 DSH 专属 `notes` 工具

#### Scenario: Super 的 Global / PA 外部 CLI 主 Agent 禁止调用原生子代理并统一通过 delegate_worker 派工
- **GIVEN** 一个以 `codex`、`claude`、`antigravity` 或 `acp:<slug>` 作为主运行引擎的 Super 模式 Global 或 PA 主 Agent 收到需要并行调研或后台长时处理的任务
- **WHEN** 宿主构建该主 Agent 的首轮启动参数与运行时系统指令，并由主 Agent 发起后台派工
- **THEN** 宿主在首轮系统指令中明确禁止调用外部 CLI 自身原生 Subagent 机制（对 Claude Code 同时在启动参数显式禁用原生子代理工具并在 `onPermission` 拦截兜底拒回），要求全部后台委派统一使用 `delegate_worker`（并继续沿用节点已开放的跨运行时 Worker 策略、话题直交 Worker 与 `read_worker` 只读观测）
- **AND** 派发产生的一级后台 Worker 与既有 DSH 主 Agent 派发的 Worker 一致，统一在 Work 视图中呈现完整派工关系、状态、轮次与汇报，不引入无法观测的嵌套原生子代理黑盒

#### Scenario: SingleThread 外部 CLI 主 Agent 支持实时流式输出、中途停止、会话重置与健康态上报
- **GIVEN** 一个配置为外部 CLI / 自定义 ACP 主运行引擎的 SingleThread Agent 收到用户在私聊或群聊中发送的消息
- **WHEN** 底层 CLI 执行回复、用户触发中途停止、用户执行重置会话，或遭遇底层 CLI 未登录/限流故障
- **THEN** 宿主订阅对应 CLI 的增量文本事件并节流推送到聊天流式气泡与工具时间线，轮末以最终完整消息兜底收口
- **AND** 用户点击停止时，宿主向对应 CLI 发送中断信号并收敛当前轮次状态；用户重置会话时，宿主轮换该会话绑定并开启全新 CLI 上下文；发送 `/compact` 或 `/workflows` 等 DSH 专属斜杠命令或请求消息分叉时返回清晰友好的不支持说明而不报错崩溃
- **AND** 当 SingleThread 外部 CLI 遭遇 `cli_auth_required` / `cli_rate_limited` 时，同步上报 `agent.health.report` 呈现运行异常态并在恢复成功后自动回正

#### Scenario: 多轮并发来消息时按 CLI 协议差异化执行实时 steer 或安全队列合并，并在发送前执行发言前复核
- **GIVEN** 一个外部 CLI 主 Agent 当前正处于运行中轮次（`active_turn`）
- **WHEN** 新的聊天消息、主人催办、后台 Worker 终局回报或定时唤醒同时到达
- **THEN** 对支持同轮注入的 Codex，宿主经 `turn/steer` 在当前轮内及时送达增量上下文；对不支持同轮注入的 Claude Code、Antigravity 与自定义 ACP，宿主不强行打断当前轮，而是将增量事件持久化写入 `PendingContextBuffer`，待当前轮结束后自动合并发起紧凑续跑轮次
- **AND** 当 Global / PA 外部 CLI 主 Agent 调用 `send_message` 发送对外消息前，若目标会话已出现未消费的新消息，宿主按既有发言前复核规则返回 `held_for_revalidation` 并附最新未读增量，要求主 Agent 审阅后再决定是否重发

#### Scenario: 宿主 MCP 网关对高危产品工具与外部事件强制执行 fail-closed 与门禁，CLI 原生工具统一信任对应引擎权限，电脑操作按节点安全审核态分流
- **GIVEN** 一个外部 CLI 或自定义 ACP 主 Agent（含其后台 Worker）在 CLI 层自动放行 `nano-host` 与 `nano-computer` MCP 服务器
- **WHEN** 主 Agent 调用外部引擎原生文件/命令工具，或经 `nano-host` / `nano-computer` 调用宿主产品工具（`external_credential`、`dynamic_mcp`、代理第三方 `mcp__*`、`computer_use`、`propose_event_source`、`agent_creation`/`agent_management`/`node_management`）
- **THEN** 所有第三方外部引擎（Codex / Claude Code / Antigravity / 自定义 ACP）的原生文件/命令工具统一遵循各自原生权限机制，Nano 不叠加第二层独立 LLM 工具审批器；引擎主动升级到宿主的 `onPermission` 请求按有人值守人工审批卡、无人值守 `unattendedFallback` 或外部事件强制拒绝处理
- **AND** 经 `nano-host` / `nano-computer` 进入的高危产品工具由宿主依据当前（或后台 Worker 冻结的）`ActiveTurnContext` 强制裁决：普通 `external_event` 轮次及任一主动调用 `events(action="list"|"read")` 返回非空外部数据（或 Codex 同轮 steer 注入非诊断外部事件）而染污的轮次对全部高危动作、`events(action="stage")`、`propose_event_source` 与第三方 MCP 调用强制 fail-closed；未染污的 `event-source-diagnostic` 故障知情轮维持 fail-closed 仅窄化放行针对故障 `local_plugin` 源的 `events(action="stage")` 与至多 1 张同源修复更新提案（`action="update"`, `origin="fault_repair"`）；三类主引擎统一遵守事件源空闲单槽准入（`onlyIfIdle`、60 秒临近定时让行、`degraded` 态转入 LLM 不可用兜底、升级期按 `channel === 'event-source-diagnostic'` 精确过滤历史残留诊断队列且不丢真人消息）并支持 `events(action="sources", source_id?)` 按 ID 精确回查只读实况；无人值守轮次对 `external_credential(request|clear|run_cli)` 与 `dynamic_mcp(mount|unmount)` 执行独立 fail-closed；`dynamic_mcp(action="call")` 与顶层代理工具走一致门禁；`computer_use` 的只读观察免审直通、`desktop:read_clipboard` 严守系统剪贴板硬边界、普通写操作在节点具备可用独立 AI 安全审核时结合 `host_observation` 经节点安全审核模型判定，在节点零 LLM API 时与普通工具拉平（保留确定性硬边界，主人交互轮次直接执行，不逐次弹人工审批卡）

#### Scenario: 15 分钟空闲自动休眠、按需秒级唤醒与底层会话丢失自愈重建
- **GIVEN** 一个外部 CLI 主 Agent 持续空闲超过配置阈值（默认 15 分钟，`900_000 ms`）且无在途运行轮次、无挂起人工审批、无缓冲待处理事件
- **WHEN** 宿主执行空闲回收，随后新的聊天消息、Cron 提醒或 Worker 回报抵达；或在此期间用户手动清空了外部 CLI 本地会话存储导致恢复原会话失败
- **THEN** 空闲超时时宿主优雅关闭外部 CLI 常驻进程以释放内存与句柄，同时完整保留 `cli_session_id` 与宿主事件账本；新事件到达时自动拉起进程并恢复原会话无缝接续
- **AND** 若底层外部 CLI 明确报告原会话不存在或损坏（`session not found` / `invalid session`），宿主不无限报错，而是自动开启全新 CLI 会话，由 `SessionRehydration` 注入完整角色职责（`ROLE.md`）、正式记忆、活跃任务图与近期关键对话摘录平滑接续，并在 Work 记录中写入透明的系统恢复说明

#### Scenario: 本机外部 CLI 未登录或订阅限流时按各引擎规则归类健康异常并自动暂停周期后台唤醒直至恢复
- **GIVEN** 某个外部 CLI 主 Agent 在本机的底层 CLI 登录凭据过期/登出，或触发订阅配额限流
- **WHEN** 该外部 CLI 主 Agent 在对话或后台唤醒中遭遇鉴权失败或限流失败
- **THEN** 宿主按各 CLI 结构化错误规则（含认证失效时复测零 Token 认证探针，全局模式下不得绕过探针将普通下游 401 误升格为 `cli_auth_required`）准确归类为 `cli_auth_required` 或 `cli_rate_limited`（附经 `sanitizeFailureDetail` 脱敏的诊断摘要），统一经节点持久化健康 outbox（断网重连与节点重启不丢失）可靠上报至 IM 并同步至本机直连，呈现橙黄运行异常态、明确修复建议与一键切换主运行引擎入口
- **AND** 仅当节点持久化健康事实源处于 `cli_auth_required` 或 `cli_rate_limited` 时，宿主自动暂停该 Agent 的 Heartbeat、定时调度、Dreaming 与 Proactive 周期后台唤醒以避免循环报错消耗配额；待用户重新登录、限流解除后新一轮获得首个有效模型输出、手动恢复或切换至可用引擎时即自动收敛为 `healthy` 并恢复正常调度（手动恢复同步复位内存中的暂停态）

#### Scenario: Native 的对外回复
- **WHEN** Native 主 Agent 使用原生子 Agent
- **THEN** 主 Agent 收到提醒，让帮手仅向它报告，由主 Agent 对外发送。外部 CLI 可能共享同一助手的工具，提醒不保证硬隔离。既有来源、审批及工具权限继续生效。

### Requirement: Global 和个人助手可隔离恢复当前主引擎

#### Scenario: 外部 CLI 失联与长时间无输出
- **WHEN** Codex、Claude Code、Antigravity 或自定义 ACP v1 启动超时、断开或退出
- **THEN** 失效连接不再复用，在途工作按事实终结，后续唤醒优先恢复原会话，明确丢失或不支持恢复时重建并在工作记录说明。已送出且结果不明的操作不自动重放。模型轮次安静、等待审批或长工具本身均不触发强杀。

#### Scenario: 显式恢复、切换模型或主引擎
- **WHEN** 管理者主动恢复 Global 或个人助手的主执行
- **THEN** 宿主只对目标根会话作有界等待与中断，确认安全后才放行后续输入，保留工作记录、记忆和未处理消息。不能安全交接时明确失败，保护共享进程、后台任务及工作流。内置网络恢复、备用模型保持既有行为。跨主引擎时按[主引擎交接规则](agent-capabilities.md)接续当前委托。

#### Scenario: 实际候选验证
- **WHEN** 为 Global 或个人助手验证主引擎
- **THEN** 节点用目标账号、网络和模型独立请求最小真实文本回复。外部引擎使用临时会话，自定义 ACP 必须提交 prompt。不得携带聊天、记忆和工作资料或产生正式工作，拒绝工具授权并在结束时回收。验证不等待旧主轮，不能作为原任务回复。

#### Scenario: 重启助手后自动继续本次中断的会话工作
- **WHEN** 管理者在助手详情确认重启
- **THEN** 按原绑定及已保存配置恢复，独立于试答。仅为本次实际中断的主执行（包括主动工作）提交一次系统续做通知，优先复用会话，无法恢复时使用近期记录并明确重建。提示依照原授权、当前权限和既有结果接续，先核实结果未知的外部动作，不能盲目重复。
- **AND** 空闲不唤醒模型。已停止、失败、完成的旧请求不重开。未处理消息按原投递规则继续。后台工作、工作流和其他助手不被误停。
- **AND** 以中断轮次、实际触发来源及原会话工作状态为准，无人类新消息也能接续。主动复盘沿用原有静默与触达规则。仅在收件箱触发且外部引擎可能需要重建会话时，附带本轮已读消息引用作为可选线索，不替代原目标或授权。无法确认任务时不猜测。
- **AND** 用户主动重启的事实在原会话和丢失上下文后的重建会话中都对助手可见。空闲时留到下次自然唤醒，不能作为新任务或新授权。测试、切换和意外恢复不产生用户主动重启通知。

### Requirement: Agent 通过 Inbox 读取所属聊天的系统动态

#### Scenario: 同一会话的任务与普通消息
- **WHEN** 有资格的 Global 或 PA 收到任务动态和聊天发言
- **THEN** Inbox 按聊天目标和消息顺序提供未读，@ 影响提醒时机，不额外插入任务正文。操作者 Agent 不收自己的回流，重投不重复消费。
- **AND** 系统动态通过系统来源识别，无发信联系人。任务保留实际操作者、消息和会话定位、时间、任务图与节点标识、版本、标题及具体变更。展示、引用和提及不提供真人授权。

### Requirement: 话题直接委派与外部主引擎保持严格回执语义

#### Scenario: 话题直接委派先持久入队，模型实际消费后推进送达与已读
- **WHEN** 处于直接委派状态的话题收到新的真人消息
- **THEN** 节点先持久记录该条待处理消息，再登记 `accepted` 中继接单（此时回执仍为待送达）；仅当直答 worker（DSH 子会话或外部 CLI worker）的模型实际收到该消息正文并产出有效模型输出（或基于已投递消息成功发布 `thread_reply`）时，才推进为已送达与已读
- **AND** 若直答 worker 在模型收到前崩溃或触发 2 分钟超时回退至主会话 Inbox，不得误报已送达或已读，也不得因回复途中新到达的消息而提前将其标为已读

#### Scenario: 外部 CLI 主引擎准确上报收件提醒送达与含图/脱敏消息已读
- **WHEN** 外部 CLI 主引擎（Codex / Claude / Antigravity / ACP）承载一条或多条收件箱提醒（含运行中 `steer` 注入）并在发送后产出有效模型输出
- **THEN** 持久化记录并确认 `inboxDelivered`，触发 `sent` 回执推进至已送达；失败或中断不误报
- **WHEN** 外部 CLI 主引擎调用 `inbox(action="read")` 完整读取含光栅图片或命中密钥脱敏的消息
- **THEN** 宿主按需加载图片并以轻量摘要块完成 `inbox.prepare`（脱敏场景校验消息列表完整性与图片数量），确保 `commitRead` 持久化并推进至已读

### Requirement: 外部 CLI 一级 Worker 采用有界分层热驻留与 fail-closed 回收机制

Global / PA 主 Agent（无论采用 DSH 主引擎还是外部 CLI 主引擎）派发的外部 CLI 一级 Worker（`codex`、`claude`、`antigravity` 及本地自定义 ACP v1 引擎 `acp:<slug>`）在正常完成回合且进程存活、已建立可恢复 `cliSessionId` 时，不再于回合结束 0 秒强杀，而是由宿主共享热池按任务层级与引擎冷启动代价保留热进程（直交话题：`codex`/`claude` 默认 10 分钟，`antigravity`/自定义 ACP 默认 15 分钟；普通后台 Worker 默认 2 分钟），并在有界双层优先 LRU 容量上限（默认每运行分区最多 3 个空闲热 Worker，启动新进程前满池预腾挪，优先淘汰普通后台且禁止后台任务驱逐直交话题）内复用热进程，同时对终结态、交还、能力漂移与空闲意外退出维持确定性 fail-closed 与无损自愈。

#### Scenario: 正常回合结束后分层热驻留、释放独占电脑席位并零冷启动复用
- **GIVEN** Global / PA 主 Agent 已派发一个外部 CLI 一级 Worker 且已建立 `cliSessionId`
- **WHEN** 该 Worker 正常完成当前回合（`completed`，未交还话题、未交付失败且进程存活）
- **THEN** 宿主立即释放该 Worker 持有的 `computer_use` 独占席位，并按其任务层级与运行引擎将其纳入共享热驻留池（直交话题 `codex`/`claude` 默认 10 分钟、`antigravity`/自定义 ACP 默认 15 分钟；普通后台默认 2 分钟）
- **AND** 若在空闲窗口内收到后续消息且底层进程存活、委派模式、插件面、`computer_use` 授权、模型/推理强度及自定义 ACP 配置未漂移，宿主取消空闲定时器并直接复用同一热进程执行，不触发冷启动
- **AND** 若配置或授权发生漂移，宿主先关闭旧进程与桥接，再按最新配置与原 `cliSessionId` 干净重建

#### Scenario: 多话题并发下通过有界优先 LRU 与预腾挪控制内存并在回收后无缝冷恢复
- **GIVEN** 同一节点分区存在多条并发直交话题与普通后台外部 CLI Worker
- **WHEN** 空闲热 Worker 数量超过默认上限（3 个）或即将冷启动新 CLI 进程时热池已满
- **THEN** 宿主优先淘汰最久未使用的普通后台热 Worker，再淘汰最久未使用的直交话题热 Worker（满池且全为直交话题时，新完成的普通后台 Worker 直接即时关闭而不驱逐直交话题；运行中 Worker 永不被热池淘汰）
- **AND** 被淘汰或空闲超时的热 Worker 经进程树清理彻底回收全部子进程与临时桥接文件，同时保留持久化 `cliSessionId` 供后续消息自动冷恢复

#### Scenario: 终结态、交还、停用与休眠即时关闭，空闲意外退出静默清理且不误拆话题
- **WHEN** 外部 CLI Worker 回合以 `failed` 或 `interrupted` 结束、触发 `thread_handback` / `undelegate` / `stop` / 话题 `/stop` / 停词 / 失权解除，或所属主会话执行空闲休眠、停用与节点停机
- **THEN** 宿主立即取消其热池条目并终止该 CLI 进程与桥接（主时间线 `/stop` 仍豁免无关的直交话题热 Worker），确保重新登录或权限变更后下轮拉起全新干净进程
- **WHEN** 处于 `completed` 空闲热驻留态且已记录 `cliSessionId` 的外部 CLI Worker 进程在回合间自行退出
- **THEN** 宿主静默清理该失效进程与桥接，保持 `completed` 状态与既有话题委派不断开，并在下轮消息到来时透明冷恢复原 `cliSessionId`；仅当运行中崩溃或缺少可恢复 `cliSessionId` 时才按失败终止并回流主 Agent
