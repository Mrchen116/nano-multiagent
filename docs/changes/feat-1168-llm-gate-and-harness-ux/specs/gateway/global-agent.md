# Delta: Gateway Global Agent Specification

> Target: `docs/specs/gateway/global-agent.md`
> Change Unit: `feat-1168`

## MODIFIED Requirements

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
- **AND** 经 `nano-host` / `nano-computer` 进入的高危产品工具由宿主依据当前（或后台 Worker 冻结的）`ActiveTurnContext` 强制裁决：`external_event` 轮次对全部高危动作与第三方 MCP 调用强制 fail-closed；无人值守轮次对 `external_credential(request|clear|run_cli)` 与 `dynamic_mcp(mount|unmount)` 执行独立 fail-closed；`dynamic_mcp(action="call")` 与顶层代理工具走一致门禁；`computer_use` 的只读观察免审直通、`desktop:read_clipboard` 严守系统剪贴板硬边界、普通写操作在节点具备可用独立 AI 安全审核时结合 `host_observation` 经节点安全审核模型判定，在节点零 LLM API 时与普通工具拉平（保留确定性硬边界，主人交互轮次直接执行，不逐次弹人工审批卡）

#### Scenario: 15 分钟空闲自动休眠、按需秒级唤醒与底层会话丢失自愈重建
- **GIVEN** 一个外部 CLI 主 Agent 持续空闲超过配置阈值（默认 15 分钟，`900_000 ms`）且无在途运行轮次、无挂起人工审批、无缓冲待处理事件
- **WHEN** 宿主执行空闲回收，随后新的聊天消息、Cron 提醒或 Worker 回报抵达；或在此期间用户手动清空了外部 CLI 本地会话存储导致恢复原会话失败
- **THEN** 空闲超时时宿主优雅关闭外部 CLI 常驻进程以释放内存与句柄，同时完整保留 `cli_session_id` 与宿主事件账本；新事件到达时自动拉起进程并恢复原会话无缝接续
- **AND** 若底层外部 CLI 明确报告原会话不存在或损坏（`session not found` / `invalid session`），宿主不无限报错，而是自动开启全新 CLI 会话，由 `SessionRehydration` 注入完整角色职责（`ROLE.md`）、正式记忆、活跃任务图与近期关键对话摘录平滑接续，并在 Work 记录中写入透明的系统恢复说明

#### Scenario: 本机外部 CLI 未登录或订阅限流时按各引擎规则归类健康异常并自动暂停周期后台唤醒直至恢复
- **GIVEN** 某个外部 CLI 主 Agent 在本机的底层 CLI 登录凭据过期/登出，或触发订阅配额限流
- **WHEN** 该外部 CLI 主 Agent 在对话或后台唤醒中遭遇鉴权失败或限流失败
- **THEN** 宿主按各引擎结构化错误规则（含认证失效时复测零 Token 认证探针）准确归类为 `cli_auth_required` 或 `cli_rate_limited`，复用既有 `agent.health.report` 通道上报至 IM，呈现橙黄运行异常态、明确修复建议与一键切换主运行引擎入口
- **AND** 异常态期间宿主自动暂停该 Agent 的 Heartbeat 与 Proactive 周期后台唤醒以避免循环报错消耗配额，待用户重新登录、配额恢复、重试成功或切换至可用引擎后自动恢复健康态与正常调度

#### Scenario: Native 的对外回复
- **WHEN** Native 主 Agent 使用原生子 Agent
- **THEN** 主 Agent 收到提醒，让帮手仅向它报告，由主 Agent 对外发送。外部 CLI 可能共享同一助手的工具，提醒不保证硬隔离。既有来源、审批及工具权限继续生效。
