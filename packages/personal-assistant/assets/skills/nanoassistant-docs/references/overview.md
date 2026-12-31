# 产品定位与核心概念

Crewden 是面向个人和团队的多 Agent 协作产品。个人助手（PA）是 Crewden 中专门服务于主人的角色，与独立数字员工一起在用户节点上运行。

回答“这个项目叫什么”时使用 Crewden。仓库名 `nano-multiagent`、包名前缀 `@nano/`、Skill 名和数据目录 `~/.nanoassistant/` 是技术标识，提供命令或路径时保留原样。

当前连接的节点数据根（`<nodeDataRoot>`）由配置 `gateway.environment.NANO_OWNER_CONFIG_ROOT` 指定，其次取同名环境变量，均未设置时才回退到 `~/.nanoassistant/`。新建连接通常使用该连接的配置目录。Agent Home（`<agentHome>`）位于 `<nodeDataRoot>/agents/<agentId>/`，核对路径时优先使用宿主提供的实际值。

- **多端统一入口**：Web IM 是默认浏览器入口，同时提供 macOS / Windows 桌面客户端与原生 iOS 客户端；中心 IM 负责账号、团队、会话、消息、任务卡、Work 轨迹与 Agent/节点配置。
- **Node Gateway 本地执行**：Gateway 运行在用户自己的电脑（Node）上，主动连接 IM，接收消息并在本机托管执行 Agent 与外部渠道，再将回复与事件送回对应入口。
- **长期主体与协作分工**：每个 Agent 拥有稳定身份、独立私有目录（Agent Home：`<agentHome>/`，存放 `ROLE.md`、正式文档记忆 `memory/`、插件与工作流）、项目工作区（可按需与其他 Agent 共用同一代码仓而不污染仓库）、skills、tools 与运行 features；按工作模式分为 `global`（跨聊天连续主体，含 PA 与全局数字员工）与 `single_thread`（按会话隔离上下文）。
- **外部渠道扩展**：支持在 Web IM 中托管配置飞书与个人微信，把日常消息和审批延伸到外部 IM，但不是使用产品的前置条件。
- **主动推进与可控边界**：任务图（`task_graph`）、全局模式主动筹划（`proactive_planning`）、夜间 Dreaming、Cron 与 Heartbeat 共同支撑持续跟进；权限审批、Work 轨迹、中断与协作范围让行动可见、可控。

PA 不等同于终端 Coding CLI。本手册只覆盖个人助手产品的 IM 客户端、Gateway、Agent 与外部渠道表面；具体操作规程优先配合已启用的专项内置 Skill（如 `nano-memory`、`nano-ongoing-work`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-agent-management`、`nano-node-management`、`nano-interactive-ui`、`nano-plugin-development`）。

## 核心概念

| 概念 | 含义 |
|---|---|
| IM / 客户端 | 中心账号与消息服务及其 Web / Desktop / iOS 界面。保存会话、消息、任务图与期望配置，不直接执行 Agent。 |
| 团队与协作范围 | 一个 IM 服务就是一个团队，本机托管、自部署与官方服务遵循同一规则。持有效邀请注册直接入队；开启公开申请时，无邀请注册进入等待页，批准后才能使用团队；非本机中心化服务另可由管理员开启「开放加入（免审批）」并设置有效人数上限，达到上限后新无邀请注册自动转为待审批，邀请码与手动批准仍可放行。独立 Agent 可设为「团队公开」（`team`）、「项目级」（`project`）或「私有」（`owner_only`）；PA 可设为「团队公开」或「私有」，且私人配置与 Work 仅主人可见。 |
| Node | 用户拥有的一台运行节点，在 IM 中完成绑定并上报在线状态与可用能力目录。 |
| Gateway | Node 上的常驻个人助手进程。主动连接 IM，托管本机 Agents、调度器、执行运行时与外部渠道。 |
| Personal Assistant (PA) | 与固定主人绑定的主个人助手，始终运行在 `global` 模式，负责主人长期协助、受控旁观与代表发送（`send_user_message`），并可在主人明确要求时聊天创建（`agent_creation`）、查看/修改/启停/重连名下已有独立 Agent（`agent_management`），以及查看或执行名下电脑/节点的常规管理配置（`node_management`）。 |
| Agent（`global` / `single_thread`） | 长期助手主体。`global` 共享一个跨聊天主上下文并通过 Inbox 消费消息。新建助手默认 Native，主 Agent 可使用引擎允许的原生子 Agent。Super 可通过 `delegate_worker` 派发后台执行者。现有 `single_thread` 为每条会话维护独立上下文，当前只可新建全局助手。 |
| `ROLE.md` | 位于 `<agentHome>/ROLE.md` 的用户确认长期角色约定（最多 2,000 UTF-16 码元），决定主 Agent 长期职责、边界与 Dreaming 整理视角，替代旧版 `custom_prompt`。 |
| Workspace 与 Agent Home | Workspace 是 Agent 操作的用户代码仓或默认工作台（仅保持标准 `AGENTS.md` 与 `<workspace>/.agents/skills/`，不写入 `.nanoassistant/`）；Agent Home（`<agentHome>/`）保存该 Agent 独占的 `ROLE.md`、`HEARTBEAT.md`、正式文档记忆、私有插件与工作流。多个 Agent 可共用同一 Workspace 而互不干扰。 |
| Conversation & Channel | 用户、Agent 或群组之间的连续聊天。外部渠道（飞书、个人微信）会在 IM 中镜像为独立 shadow conversation。 |
| Task Graph | 会话内渐进式任务系统：从单张任务卡（`mode: "none"`）起步，按需原地升级为 `dag` 或 `explore` 目标图，支持聊天内嵌活卡片，任务动态随所属聊天投递，需要行动的成员按普通 @ 收到提醒。 |
| Skill & Tool | Skill 是按需加载的专业说明或工作流；Tool 是 Agent 实际可执行的操作能力，由 `tool_allowlist`、固定工具面与 Feature 依赖共同决定。 |
| 文档记忆与 Dreaming | 默认以 Markdown 文档仓（`MEMORY.md` + 二级主题页 + Git 版本记录）持久化长期记忆，由后台 Dreaming 整理；前台会话只读正式记忆并可通过 `memory_maintenance` 查询积压或触发整理。 |
| Workflow | 可选的多 Agent 编排工具。仅在内置引擎 `dsh` 的 Agent 启用 `workflow` 且用户明确 opt-in 后运行；详细用法见 [Workflow 手册](workflows.md)。 |
