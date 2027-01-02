# gateway (personal_assistant) Specification

> 对齐: feat-1248
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

`personal_assistant`(Node Gateway)是个人助手产品的**常驻进程节点网关**:把外部 IM / 内置 Web IM 的入站消息路由到正确的 Agent、通过产品 RuntimePort 按 Agent 配置接入由 Node 管理的 DSH 子进程（默认 `main_runtime = "dsh"`）或由 Node 进程内 `@nano/cli-runtime` 编排的本机外部 CLI 主运行引擎子进程（`codex` / `claude` / `antigravity`）、按工作模式处理结果投递,由 PA 管理 Heartbeat 策略并接入 Node 权威共享宿主持久 Cron 调度、与可选的中心 IM 服务做配置同步与状态上报。它运行在用户机器上,通常在 NAT 后面。

它对外承担的可观察职责:① 终端用户在任一通道发消息能被正确的 Agent 接受，single_thread 的回复回到原通道原目标，全局 Agent 自主摄取 Inbox 并显式选择发言目标; ② 群聊按各 Agent 配置与命令寻址规则触发;③ 运维者用启停命令把它当后台服务管理（含无任何 LLM API 配置时的纯本机外部 CLI 节点启动与就绪）; ④ IM 服务在线时它主动连出、注册节点、周期心跳、同步配置、中继 Web IM 消息;⑤ IM 离线时按模式保持本地自治，显式投递的可用性以目标链路为准;⑥ 进程重启后会话映射自动恢复,Heartbeat 错过周期不补跑；Cron 使用共享宿主持久调度并按一次性/周期语义及跨主运行引擎热切换后的最新活跃会话恢复。

**显式不负责**：不实现 Agent Loop、不直接执行模型/工具、不代管原生执行日志；这些分别由 DSH 运行时或用户本机已安装的外部 CLI 原生执行循环负责。IM 拥有账号、团队成员资格与聊天（一个 IM 服务即一个团队）。Node 管理运行时子进程与分区路由；PA 通过产品 RuntimePort 接入，只有 `packages/dsh-integration` 使用公开 DSH exports，外部 CLI 主运行引擎仅由零 DSH 依赖的 `packages/cli-runtime` 承载。旧 Coding CLI 已退役，边界见 [SPEC](../../../SPEC.md)。

## Canonical Areas

本包长青行为契约按 area 拆分维护。`spec.md` 是入口索引;具体 Requirement/Scenario 以同目录下的 area 文档为准。

| Area | Covers | Requirements |
|---|---|---|
| [Routing and Delivery](routing-delivery.md) | 入站路由、逐消息时间与实际入口、默认贴纸与内置小表情语义读取（人类可发 Agent 仅读不发）、会话控制与图文/文件投递、后台 Agent / Workflow 原始返回、self-evolution 维护隔离与重放去重、按需原始历史导出、跨机文件交接与附件下载 | 27 |
| [Global Agent](global-agent.md) | 跨聊天主上下文、Inbox 消费、聊天搜索与回查、成员查询、完整事项单一执行者、受支持话题可选直交一级 Worker 协作与确定性护栏、话题直委与外部主引擎严格回执语义、跨运行时 Worker 动态引擎与模型选择及越权拒绝边界、外部 CLI 一级 Worker 有界分层热驻留与 fail-closed 回收、统一只读观测与克制读取、日常直接处理、主会话协调交付、纯对外显式发送、目标群及私聊复核与控制命令、任务过程沟通与内部收尾、岗位两阶段主动筹划与原会话低噪触达、主 Agent 专属产品聊天工具、全局运行健康态上报与协作对端不可用及失败反馈、以及外部 CLI / 自定义 ACP 主 Agent 的统一产品工具面/宿主安全门禁/原生子代理禁令/差异化缓冲/15 分钟休眠自愈与限流未登录健康联动 | 33 |
| [Service Lifecycle](service-lifecycle.md) | 同源安装与空节点设置、零 LLM API 启动与 `dormant` 懒启动 DSH 分区及零 DSH 模型目录、主动更新和回退、Desktop 单实例接管与环境复用、节点启停、独立 Agent 停用、永久删除（含个人助手 1:1 独占分区整区卸载与 `pa_deletion_v1` 能力协商、以及外部 CLI 与混合历史 Agent 清理边界）与只读管理、macOS 登录自启与异常恢复、IM WS、reconnect/ack、auto-bind、默认本机 home/workspace、cache warning、受管节点换址与空闲保护 | 21 |
| [Agent Capabilities](agent-capabilities.md) | 主引擎切换后的上下文交接和受限历史回查、模型与运行配置、每个主 Agent 可选 DSH、内置外部 CLI 或节点已配置本地自定义 ACP v1 引擎（`acp:<slug>`）作为主运行引擎（含三家零 Token 认证探针、ACP v1 握手与就绪判定、零 DSH 能力检查、按会话隔离多会话热切换与权威凭据/动态 MCP 延续）、节点多引擎开放（含本地自定义 ACP v1 执行引擎、密文隔离与零 Token 动态模型发现缓存）、在线节点免重启热更新执行引擎与审批模型、Global/PA 的 Native 与 Super 执行架构、执行引擎与单引擎模型策略、Feature 与工具选择（含全局模式主动筹划、宿主浏览器/桌面控制与全模式根固定通用凭据/动态 MCP 能力）、Skill（含 Global 与 PA 根会话共用统一轻量生态目录 `nano-ecosystem`、Agent 私有技能目录隔离与 5 分区内置托管）和插件、委派、上下文与分层主动性记忆校准、统一凌晨 Dreaming（含外部 CLI / 自定义 ACP 沙箱版 Dreaming）及模型调用恢复、原生引擎启动环境、DSH 主执行等待与连续重试摘要 | 82 |
| [Tool Approval](tool-approval.md) | 自动审批策略、审核模型、授权上下文、只读调查、原始指令完整性、共享宿主电脑操作审批及通用凭据/动态 MCP 独立 fail-closed 与续办交互审批边界 | 12 |
| [Heartbeat and Cron](heartbeat-cron.md) | 心跳启停、外部 CLI 异常健康态下后台周期唤醒暂停与恢复、跨主运行引擎共享权威宿主定时工具（含存量 DSH 自动幂等导入）与有效安排、错过触发后的恢复及主会话归属 | 5 |
| [Relay Protocol](relay-protocol.md) | active/idle 后台返回经既有消息协议精确绑定与透传、只读原生轨迹观察、断连重连持久诊断 | 23 |
| [Workflows](workflows.md) | Web/外部 IM 的 Workflow 来源、能力开关、运行时查询控制、权限路由与投递 | 9 |
| [External Channels](external-channels.md) | Feishu 与个人微信外部 channel、扫码连接与仅本人准入、富文本/卡片/合并转发与多模态媒体消息、IM 托管配置、多 Bot 与多 provider 隔离、listener/poller lifecycle、trigger source、reply mirror、运行信息页脚、控制文本、群聊上下文、原生卡片与微信文本权限审批、shadow sync、offline autonomy、隔离、限定附件来源 | 19 |
| [Task Graphs](task-graphs.md) | 会话内渐进式任务图协作、真实 Agent 授权、所属聊天的任务动态与提及提醒、可选定时或静默等待、停止恢复、停用冻结与真人指定恢复、原子修改与未知回执、拒绝后独立推进与显式暂停 | 24 |
| [Personal Agent](personal-agent.md) | 委托操作分级、本人接续与失效回执，跨主人 PA 日常委托与入站发言归属、可信主人与参与关系、团队公开下唯一主人委托与非主人三分流边界、双身份历史、观察背景批次、平时轻量记账与夜间深度筹划及实质早报、来源限制与对外披露及零隐私礼貌回复边界（含外部 CLI PA 跳过独立 LLM 审核并直接快速准入 Inbox、保留确定性宿主边界与两档/跨档转发风险提示）、代表用户发送与原委托延续、消息级准入、主PA安全处置、冻结图片与任务卡审核、按主人明确要求聊天创建与查看/修改名下其他独立 Agent（含启停与主引擎重连）及管理名下电脑日常配置、后台与外部事件全动作硬拦截、收件来源原会话链接与汇报克制附链；通用能力复用 Global | 27 |
| [Event Sources](event-sources.md) | 通用外部主动事件源多实例加密同步与离线自治、宿主防风暴故障期状态机（瞬态屏蔽 0 唤醒、空闲单槽限 1 次知情与静音兜底服务卡）、默认托管单次 `poll` 执行器与 Agent Home 不可变内容摘要包及单库原子游标、`event_source_poll_v1` 能力保护、按源公平配额的独立 Event Inbox 与 `scope_generation` 隔离、主动读箱染污与同源故障修复窄放行边界、内置官方源 Gmail 增量监听与授权失效诊断 | 6 |

## Maintenance Rule

- 新增或修改契约时,优先落到语义最窄的 area 文档;只有包级职责、边界或 area 索引变化才改本入口。
- 同一事实只在一个 area 写全,其他文档通过链接指向 canonical 落点。
- delta-spec 归并时可以修改本入口或任一 area 文档,但每条 Requirement 仍必须保持 `Purpose + Requirement/Scenario` 形态。
