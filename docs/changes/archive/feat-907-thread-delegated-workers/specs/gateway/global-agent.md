# gateway (personal_assistant) - Global Agent Specification — Delta

> 目标: `docs/specs/gateway/global-agent.md`
> 变更单元: `feat-907`

## ADDED Requirements

### Requirement: Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏

Global Agent（私聊话题与群聊话题）及 PA（仅限主人 1:1 私聊话题）可在派发一级 Worker（`delegate_worker(action="start", ..., thread_target=...)`）时，可选将单条受支持的话题（`<chat_id>:<root_message_id>`）直接移交给该 Worker 负责多轮对齐与交付；未指定 `thread_target` 的普通后台 Worker 行为保持不变。每名直交 Worker 至多持有一条活跃话题且不注入主 Agent 的 `ROLE.md` 或 `MEMORY.md`、不直接写长期记忆；移交期间宿主实施入站直投、双向写互斥、群聊自动跟进、最小作用域单话题工具与确定性停词/超时/回流护栏。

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
- **WHEN** Worker 遇到关键方案拐点或阻塞、缺少主 Agent 掌握的全局记忆/他处约定、用户在话题内提出超出本专项范围的新需求，或任务完成/阶段挂起准备收尾
- **THEN** Worker 提交 `progress` 仅静默覆盖 1 行最新进展（不唤醒主 Agent，体现在主 Agent `inbox(check)` 的已移交摘要与 `read_worker(summary)` 中）
- **AND** Worker 提交 `needs_parent`、`out_of_scope` 或 `needs_decision` 时立即唤醒主 Agent，由主 Agent 经 `delegate_worker(action="send")` 喂回所需背景或另行承接越界需求
- **AND** Worker 调用交还时必须提供结果摘要与 `worth_remembering` 长期记忆建议（无新长期信息时显式填 `"none"`）；宿主原子归还话题控制权给主 Agent 并将单条交还报告与轮次/Token 用量送达主 Agent，由主 Agent 决定是否沉淀长期记忆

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

## MODIFIED Requirements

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

### Requirement: Global 主 Agent 专属产品聊天工具

#### Scenario: 内部执行者需要资料或交付
- **GIVEN** 普通 Global Agent 或 PA 使用内部一级或二级执行者
- **WHEN** 普通后台执行者（未移交话题）需要产品聊天资料、公开汇报或交付成果
- **THEN** 通过原生内部通信向父级请求或回传，由主 Agent 使用现有权限查询并决定发送。
- **AND** Global / PA 根主 Agent 的 `send_message` 仅用于对外公开 IM 消息（不再提供或接受 `agent`/`agent_id` 内部转发分支，且不再享有内部转发免审旁路），对已派发 Worker 的补充、纠偏、收回话题与停止统一通过 `delegate_worker` 完成，只读查看统一通过 `read_worker` 完成；Global / PA 根主 Agent（及显式 root fork）隐藏仅覆盖 DSH 子会话的原生 `list_agents` 与 `interrupt_agent`。
- **AND** 普通子 Agent 的工具列表没有 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`read_worker`、`delegate_worker`、`send_user_message` 或 `send_message` 的 `target`/`text` 公开分支；DSH 子代理保留原生 `agent`/`message` 内部通信及 `subagent`/`list_agents`/`interrupt_agent`，外部 CLI Worker 保留绑定的父级回报通道与既有审批桥，直接调用受限产品入口（含 `download_attachment` 与 `read_worker`）也不能越过主 Agent 身份限制。仅被宿主显式绑定单条受支持话题的一级直交 Worker（不含其派生的二级子代理或 fork）在持有期间获得宿主锁死该话题的最小作用域线程协作工具（`thread_read`、`thread_reply`、`parent_report`、`thread_handback`），仍不获得任意会话查询/发送、全局 Inbox、`ROLE.md`/`MEMORY.md` 写入、主机管理或任何 PA 专属高危工具，话题交还或收回后立即失效。Global/PA 根主 Agent 将 `download_attachment` 与 `read_worker` 纳入固定产品工具面，并免审批直接执行受控下载与只读观测（产物与读出内容均不视作人类授权来源）。

#### Scenario: 新建、fork 和恢复角色一致
- **WHEN** Global 子 Agent 被创建、fork 或恢复到原会话
- **THEN** 使用同一主/子工具边界，不因旧历史或配置继承恢复主 Agent 专属产品聊天或 `read_worker` 权限，也不因旧历史保留已失效的话题直交写权限；当前提示不要求普通子 Agent 消费主 Inbox 或向用户公开回复。
- **AND** 主 Agent 的产品读取/发送、来源权限与真实投递检查保持，主 PA 的代表发送仍为主 PA 专属；`single_thread` 模式保持既有聊天、发送与原生子代理行为不变。

### Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责

主 Agent 与其 subagent 共同构成 IM 中一个独立、负责的角色，内部委派不转移对外的工作和交付责任。它与人和其他 IM Agent 平等协作，持续承担配置中的职责与目标，结合相关聊天、记忆与执行结果，在职责和权限内主动开展有价值的工作并接续已有事项；主会话是这个角色的对外表达与内部委派入口（在显式启用受支持话题直交时，由宿主持久化将单条受支持话题的直连沟通临时移交给单一一级直交 Worker，见上文 `Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏`）。普通 Global 与 PA 使用同一分工，具体服务对象和职责由各自角色配置确定，不因使用 Global 执行模式统一变成组织专家。

#### Scenario: 完整交办与内部再分工
- **WHEN** 用户向 Global 交办需要独立调查、制作成果或持续执行的完整事项，或 Global 根据既有职责和权限开展这类事项
- **THEN** 主 Agent 将整项目标及有效约束交给**单一**可续聊的一级执行者（内置 DSH 或外部 CLI Worker）端到端负责到底，该执行者自行遵循适用规范、完成执行与核验，并按需组织自身内部子执行者完成并行调研或独立审查闭环。
- **AND** 主 Agent 不在主会话为已派发事项加载执行或审查类的工作流 Skill，不禁止执行者组织内部独立复核，不把同一事项的产出与独立审查拆分为两个平行的一级 Worker 自己来回传话，也不同时重复调查、逐行通读设计稿/源码做技术微管理或替执行者预设实施方案；主 Agent 从用户目标与约束角度做业务级验收，有缺口时交回**同一个原执行者**补齐，不将派发当作完成。

#### Scenario: 派工与续派保留原话和可读材料
- **WHEN** 主 Agent 委派用户事项或向原执行者转发后续补充
- **THEN** 指引要求照引相关用户原话，补齐必要背景，并提供执行者实际可读的附件路径；缺少必要材料时说明缺口，由执行者向父级索取，不以文字描述代替看图。
- **AND** 主 Agent 清楚所有 Worker（DSH 与外部 CLI）均默认在工作区工作、不继承主会话聊天与记忆，且完全无法使用三类主 Agent 专属能力（IM 聊天查询/附件下载/公开 IM 发言、正式记忆与 `ROLE.md` 维护、以及 `events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*`/`delegate_worker`/`read_worker`，其中 `send_user_message`/`personal_sources`/`agent_creation` 仅面向 PA 主 Agent 提示，不注入普通 Global 主 Agent；仅显式直交某条受支持话题的 Worker 在持有期间获得该单话题的最小作用域线程工具）；纯属主 Agent 专属能力的排查或操作由主 Agent 亲自完成，需要后台重处理的事项先在主会话取齐所需聊天原话、记忆要点或管理诊断事实再带料派工，不空手把主 Agent 专属诊断甩给 Worker。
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
