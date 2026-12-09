# gateway (personal_assistant) - Global Agent Specification — Delta

> 目标: `docs/specs/gateway/global-agent.md`
> 变更单元: `feat-907`

## ADDED Requirements

### Requirement: Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏

Global Agent（私聊话题与群聊话题）及 PA（仅限主人 1:1 私聊话题）可在派发一级 Worker（`delegate_worker(action="start", ..., thread_target=...)`）时，可选将单条受支持的话题（`<chat_id>:<root_message_id>`）直接移交给该 Worker 负责多轮对齐与交付；未指定 `thread_target` 的普通后台 Worker 行为保持不变。每名直交 Worker 至多持有一条活跃话题且不注入主 Agent 的 `ROLE.md` 或 `MEMORY.md`、不直接写长期记忆；移交期间宿主实施入站直投、双向写互斥、群聊自动跟进、最小作用域单话题工具与确定性停词/超时/回流护栏。

#### Scenario: 移交受支持话题后的双向无损直连、并发写锁与多参与方保留
- **GIVEN** Global Agent 拥有一条 Nano IM 私聊或群聊话题，或 PA 拥有主人 1:1 私聊内的一条话题
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message, thread_target="<chat_id>:<root_id>")` 将该话题移交给一级 Worker（覆盖 DSH 与外部 CLI 运行时）
- **THEN** 宿主持久化记录该话题移交（群聊话题自动执行跟进），后续发往该话题的新消息与附件直接投递给该 Worker（保留真实发送者身份，不进入主 Agent 普通未读队列，也不因 Worker 常规对话回合结束唤醒主 Agent），主 Agent 继续在主时间线与其他话题正常工作
- **AND** 该 Worker 获得宿主锁死当前话题的最小作用域工具（读本话题历史与附件、直接回复文字/OpenUI 交互卡片/本地图片与文件、向主 Agent 结构化上报、交还话题），直接以同一 Agent 身份无损交付；非绑定本人私聊的 Global 群聊直交回复仍遵守既有宿主出站分类审核，绑定本人私聊免 LLM 审核
- **AND** 移交期间主 Agent 尝试向该话题直接调用 `send_message` 会被确定性拒绝（2 分钟超时回弹开放的一次性补答名额除外），但主 Agent 仍可只读查看该话题历史，或随时调用 `delegate_worker(action="undelegate"|"stop")` 收回或停止

#### Scenario: 拒绝越界移交并保持普通后台 Worker 边界不变
- **WHEN** 主 Agent 尝试将私聊主时间线、群聊主时间线、外部渠道（飞书/微信）、已被其他 Worker 持有的话题，或 PA 参与的含外部成员群聊/非主人私聊话题移交给 Worker
- **THEN** 宿主明确拒绝该移交请求并说明原因，不产生话题控制权转移，原会话仍由主 Agent 正常收发
- **AND** 未指定 `thread_target` 启动的普通后台 Worker 仍不获得任何对外聊天读/发工具

#### Scenario: 轻量化 Worker 通过静默进展、求助、越界上抛与交还反哺维持上下文一致
- **GIVEN** 一条话题正由直交 Worker 持有，且该 Worker 上下文不包含主 Agent 的 `ROLE.md`、`MEMORY.md` 或其他聊天记录
- **WHEN** Worker 遇到关键方案拐点或阻塞、缺少主 Agent 掌握的全局记忆/他处约定、用户在话题内提出超出本专项范围的新需求，或任务完成/阶段挂起准备收尾
- **THEN** Worker 提交 `progress` 仅静默覆盖 1 行最新进展（不唤醒主 Agent，体现在主 Agent `inbox(check)` 的已移交摘要与 `read_worker(summary)` 中）
- **AND** Worker 提交 `needs_parent`、`out_of_scope` 或 `needs_decision` 时立即唤醒主 Agent，由主 Agent 经 `delegate_worker(action="send")` 喂回所需背景或另行承接越界需求
- **AND** Worker 调用交还时必须提供结果摘要与 `worth_remembering` 长期记忆建议；宿主原子归还话题控制权给主 Agent 并将单条交还报告与轮次/Token 用量送达主 Agent，由主 Agent 决定是否沉淀长期记忆

#### Scenario: 显式停词硬打断、2 分钟未回复回弹补答与异常/重启保序回流
- **GIVEN** 一条话题正由直交 Worker 持有
- **WHEN** 人类用户在话题内发送显式停词（如 `stop`、`cancel`、`never mind`、`停`、`停下`、`先停`、`别做了`、`不用了`、`算了`、`取消`，独立成句或紧跟断句标点开头；普通含词问句或否定句不触发）
- **THEN** 宿主立即解除话题移交、中止该 Worker 当前回合，并将尚未回复的历史人类消息与本条停词消息按原顺序回流给主 Agent 接管，不中断主 Agent 正在处理的其他事项
- **WHEN** 人类用户在被移交话题发出的非停词消息超过 2 分钟仍未获 Worker 回复
- **THEN** 宿主每条消息至多触发一次兜底：将该消息回弹至主 Agent Inbox 并为该话题开放一次临时补答名额，同时向 Worker 下发勿重复回答该条消息的通知
- **WHEN** 直交 Worker 进程异常退出、节点重启恢复或主 Agent 主动收回/停止该 Worker
- **THEN** 宿主自动解除话题移交，并将 Worker 尚未回复且尚未回弹的人类消息按原始到达顺序回流主 Agent 处理，不静默丢失消息

## MODIFIED Requirements

### Requirement: 停止命令强制停止实际触达的 Agent

#### Scenario: 从一个聊天停止跨聊天工作的 Agent
- **GIVEN** 全局 Agent 正在处理来自其他聊天的工作
- **WHEN** 用户的 `/stop` 按现有命令寻址规则触达该 Agent（且来源并非已被移交给 Worker 的话题）
- **THEN** 该 Agent 的当前主执行被强制停止，不等待它主动读取收件箱或自行决定是否停止
- **AND** 保留已有全局上下文与未读消息，停止结果沿命令来源反馈

#### Scenario: 在被移交话题内发送 `/stop` 仅中止该话题 Worker 并归还话题
- **GIVEN** 全局 Agent 或 PA 已将某条话题移交给直交 Worker，同时主 Agent 可能正在处理其他聊天的独立工作
- **WHEN** 人类用户在该被移交话题内发送被识别为控制命令的 `/stop`
- **THEN** 宿主仅立即中止该话题对应的直交 Worker、解除该话题移交并按原始顺序回流未答消息交还主 Agent，不强行取消主 Agent 正在处理的其他无关工作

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
- **AND** 普通子 Agent 的工具列表没有 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`read_worker`、`delegate_worker`、`send_user_message` 或 `send_message` 的 `target`/`text` 公开分支；仅被宿主显式绑定单条受支持话题的一级直交 Worker 在持有期间获得宿主锁死该话题的最小作用域线程协作工具（读本话题、回复本话题、结构化上报主 Agent、交还话题），仍不获得任意会话查询/发送、全局 Inbox、`ROLE.md`/`MEMORY.md` 写入、主机管理或任何 PA 专属高危工具，话题交还或收回后立即失效。Global/PA 根主 Agent 将 `download_attachment` 与 `read_worker` 纳入固定产品工具面，并免审批直接执行受控下载与只读观测（产物与读出内容均不视作人类授权来源）。

#### Scenario: 新建、fork 和恢复角色一致
- **WHEN** Global 子 Agent 被创建、fork 或恢复到原会话
- **THEN** 使用同一主/子工具边界，不因旧历史或配置继承恢复主 Agent 专属产品聊天或 `read_worker` 权限，也不因旧历史保留已失效的话题直交写权限；当前提示不要求普通子 Agent 消费主 Inbox 或向用户公开回复。
- **AND** 主 Agent 的产品读取/发送、来源权限与真实投递检查保持，主 PA 的代表发送仍为主 PA 专属；`single_thread` 模式保持既有聊天、发送与原生子代理行为不变。
