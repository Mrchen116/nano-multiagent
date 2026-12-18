# Gateway Global Agent Specification (delta for feat-1003)

## MODIFIED Requirements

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
