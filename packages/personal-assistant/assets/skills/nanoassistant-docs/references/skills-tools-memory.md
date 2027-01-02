# Skills、Tools、Features 与文档记忆

当前连接的节点数据根（`<nodeDataRoot>`）由配置 `gateway.environment.NANO_OWNER_CONFIG_ROOT` 指定，其次取同名环境变量，均未设置时才回退到 `~/.nanoassistant/`。新建连接通常使用该连接的配置目录。Agent Home（`<agentHome>`）位于 `<nodeDataRoot>/agents/<agentId>/`，核对路径时优先使用宿主提供的实际值。

## Skills

Skill 是按需加载的专业知识或工作流，不会因为处于启用状态就自动在每个普通任务中加载全文。

- 运行时在提示中提供可见 skill 的名称与描述；相关问题命中后，Agent 用 `skill` 工具读取 `SKILL.md`，再用 `read` 读取入口指定的 reference。
- `skill` 是可选工具；关闭后 Agent 仍可能看到候选名称，但无法读取正文。
- Skill 发现源按工作区标准目录、Agent 私有目录、用户全局目录与节点托管内置目录分层：项目级 `<workspace>/.agents/skills/`（主标准）、Agent 私有专属目录 `<agentHome>/skills/`（按 Agent 隔离、不污染用户 Git 工作区、允许所属 Agent 派出的后台 Worker 继承，删除 Agent 时随 Agent Home 一并清理，在设置页归入本地分组）、项目只读兼容目录 `<workspace>/.claude/skills/` 与 `<workspace>/.codex/skills/`、用户全局 `~/.agents/skills/`（及只读兼容 `~/.claude/skills/`、`<workspace>` 外 `~/.codex/skills/`），以及节点统一托管的随包内置目录 `<nodeDataRoot>/builtin-skills/{root,shared,personal,single-thread,computer}/`（其中 `root/` 仅主 Agent 可见，`shared/` 同时对所有 DSH / 外部 CLI Worker 可见，PA 的 `personal/` 仅对 PA 根主 Agent 可见，`single-thread/` 仅遗留单线程模式挂载、对 Global 与 Worker 物理隔离，`computer/` 存放受 `computer_use` Feature 门控的 `nano-computer-use`，仅在开启该 Feature 时对主 Agent 与所有 Worker 可见）。
- 随 PA 包发布的内置 skills 是产品托管内容（如 `nano-ecosystem`、`nano-memory`、`nano-role-agreement`、`nano-ongoing-work`、`nano-proactive-care`、`nano-event-source-development`、`nano-agent-creation`、`nano-agent-management`、`nano-node-management`、`nano-interactive-ui`、`nano-plugin-development`、`nano-computer-use` 与 `nanoassistant-docs`）。不再随包静态预置 27 个 `lark-*` 飞书技能包；`nano-ecosystem` 为 Global 与 PA 根主 Agent 共用的统一官方生态目录（零预装、按需分层披露、三层隔离落点：官方配套 Skill 按需装入当前 Agent 私有目录 `<agentHome>/skills/`、CLI/仓库装入共享工具目录 `<nodeDataRoot>/tools/` 或系统 PATH、凭据与动态 MCP 按 Agent 隔离；涵盖飞书 `lark-cli`、高德、飞猪、携程、抖音官方 CLI、滴滴与美团跑腿；既有可选 `nano-social-tools` 独立保留用于单条公开抖音链接读取与下载）。Gateway 启动时原子刷新 `<nodeDataRoot>/builtin-skills/`，自动清理已退役随包目录（含旧随包 `lark-*`、`nano-pa-ecosystem`、`tripai-skill`），绝不混入用户的 `~/.agents/skills/` 或 `<workspace>/.agents/skills/`；需要定制内置 skill 时请复制为新名称放到标准用户目录。
- `nano-ecosystem`、`nano-proactive-care` 与 `nano-event-source-development` 仅面向 `global` 模式主 Agent（含 PA 与全局数字员工）展示并默认启用，`single_thread` 模式会自动隐藏；`nano-agent-creation`、`nano-agent-management` 与 `nano-node-management` 仅面向主 PA 根会话可见；`conversation-skill-distiller` 位于 `single-thread/` 分区，仅对遗留 `single_thread` 模式可见，对 `global` 模式（含 PA 及后台 Worker）物理隐藏。`nano-computer-use` 与「电脑操作」（`computer_use`）Feature 强绑定：普通 Global / SingleThread 助手默认关闭该 Feature 并自动隐藏此 skill；新建个人助手（PA）在节点支持时默认开启该 Feature 并自动装配此 skill。
- Agent 的 Skill 选择采用禁用名单（黑名单）模式：新发现或随版本新增的可选 Skill 默认启用，用户明确禁用的 Skill 在升级与重启后继续保持禁用。当前产品手册名为 `nanoassistant-docs`，关闭后 Agent 不再调用本手册。

## Features 与工具依赖

Agent 的高级运行特性通过 `features` 控制，并与必备工具、Skills 或前置 Feature 联动；关闭某项被依赖的工具或 Skill 前须先关闭依赖它的 Feature：

| Feature | 默认状态 | 适用模式 | 强制依赖 |
|---|---|---|---|
| `intelligent_ui` | 默认开启 | 全部 | 工具 `send_message`、`skill`；Skill `nano-interactive-ui` |
| `plugin_management` | 默认开启（仅 `dsh` 主引擎） | 全部（外部 CLI 主引擎不适用） | 工具 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query`；Skill `nano-plugin-development` |
| `computer_use` | 普通助手默认关闭；新建 PA 在节点支持时默认开启 | 全部 | 工具 `computer_use`；Skill `nano-computer-use` |
| `task_graph` | 默认开启 | 全部 | Feature `cron_scheduling`；工具 `task_graph` |
| `proactive_planning` | 默认开启 | 仅 `global`（含 PA） | Feature `task_graph`；工具 `task_graph` |
| `dreaming` | 默认开启 | 文档记忆模式 | 无额外静态工具依赖 |
| `cron_scheduling` | 单独默认关闭（随 `task_graph` 联动开启） | 全部 | 全部 4 个定时工具：`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` |
| `heartbeat` | 默认关闭 | 全部 | 工具 `read` |

- 存在开启的 `task_graph` 或未完成 active 定时安排时，无法直接关闭 `cron_scheduling`。
- 关闭 `cron_scheduling` 后，高阶用户仍可单独勾选 `schedule_create` 等单个工具按单工具语义使用，不会反向开启 Feature。
- **`computer_use` 主人专属与免手工引用边界**：开启「电脑操作」特性后，主会话与委派 Worker 调用 `computer_use` 均无需手工传递 `request_ref`，由宿主自动核验当轮节点主人身份与单次系统剪贴板边界（支持自然语言直接请求）；非主人同事、外部事件、无人值守或网页/文档夹带指令均自动拦截，即使 Global Agent 被授权服务团队亦不向同事开放主机电脑控制。

## Tools 与执行权限

每个 Agent 的实际可用工具由「模式固定工具面 + `tool_allowlist`（静态白名单）+ 已启用的 Agent 私有/节点共享插件工具」共同决定：

- **固定工具面**：`global` 根主 Agent 固定具备 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`send_message`、`read_handoff`、`external_credential`、`dynamic_mcp`（PA 另固定 `personal_sources`、`send_user_message`）；仅 Super 额外提供 `delegate_worker`、`read_worker`；`single_thread` 根主 Agent 亦固定具备 `read_handoff`、`external_credential` 与 `dynamic_mcp`。
- **主引擎交接**：`read_handoff` 只读本次切换关联且仍允许查看的历史，可按引用或游标补读。它不会消费未读、执行旧命令或恢复旧授权。没有可用前任时不会提供历史。
- **子 Agent 与 Worker**：外部 CLI 原生子 Agent 可能继承同一助手的 MCP 工具，Native 主 Agent 通过指令要求它们只向主 Agent 汇报。宿主不向 DSH 普通子 Agent 或后台 Worker（无论是 DSH、Codex / Claude / Antigravity 还是节点配置的本地自定义 ACP v1 外部 CLI）开放主 Agent 专属工具（IM 聊天与公开消息、正式记忆与角色、`crewden`、`agent_creation`、`agent_management`、`node_management`、`events`、`propose_event_source`、`plugin_manager`、`workflow`、`task_graph`、`schedule_*`、`read_handoff`、`external_credential`、`dynamic_mcp` 及动态挂载的 `mcp__*` 工具）。
- **话题直交**：当主 Agent 显式通过 `delegate_worker(action="start", thread_target=...)` 将单个 Crewden IM 话题（Global 支持私聊与群聊 Thread，PA 仅支持主人 1:1 私聊 Thread）直交某个 Worker 时，宿主仅在移交活跃期内向该 Worker 挂载 4 个锁定目标话题的受限工具（`thread_read`、`thread_reply`、`parent_report`、`thread_handback`），使其以同一 Agent 身份直接与话题内用户多轮沟通、收发 OpenUI 卡片与附件，但不注入 `ROLE.md` / `MEMORY.md`、不可写正式记忆；活跃期内若人类消息 2 分钟未获回复则触发主助手 1 次兜底回复额度，主助手亦可通过 `delegate_worker(action="undelegate"|"stop", worker_id=...)` 主动收回，交还或中止后工具立刻收回。Agent 根据事项和参与者意图判断是否继续直连，结束当前回合可以保留话题。正常交还后，主 Agent 可在读完新消息后用 `delegate_worker(action="send", worker_id, thread_target, ...)` 让原 Worker 恢复原话题直连；不带目标的续派不改变话题归属。恢复需重新校验当前权限、审核能力与话题状态。
- **Worker 能力**：DSH Worker 与全部外部 CLI Worker（含本地自定义 ACP v1 引擎）在工作区操作、标准与共享内置 Skills、已启用插件工具（经受控桥接与审批）及开启后由宿主自动授权并兜底安全与并发保护的 `computer_use` 上保持能力对等（`delegate_worker` 不保留能力开关参数）。默认无摘要换窗包 `dsh-agent-context` 启用时，会话内上下文工具（`notes`、`history`、`new_context`、`get_context_remaining`）在显式空业务白名单下仍保持可用。
- **可配置工具**：如 `read`、`write`、`edit`、`apply_patch`、`glob`、`grep`、`bash`、`skill`、`web_fetch`、`web_search`、`task_graph`、`memory_maintenance`、`schedule_*`、`plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query`、`workflow`、`computer_use`、`crewden`（主 PA）、`agent_creation`（主 PA）、`agent_management`（主 PA）、`node_management`（主 PA）等，以目标节点当前 capabilities 和 Agent 保存的选择为准。旧版 `memory` 工具在默认文档记忆模式下已下线并从标准工具目录过滤。
- **PA 产品内部事件线索（`<product-event-clues>`）**：仅面向绑定主 PA 根会话；由服务端按对象合并电脑离线影响与团队入队申请等内部状态变化，普通变化随下次常规运行、主动筹划或定时汇总附带，仅电脑持续离线且影响正在进行或临近交付的任务时才触发最多一次有界紧急唤醒。PA 须先通过既有只读工具按当前权限核实实时状态，已恢复或被他管处理时静默，且线索本身不授予任何审批、配置变更或对外披露权限。
- **外部 CLI 主引擎边界**：当主 Agent 使用本机外部 CLI（`codex` / `claude` / `antigravity`）或自定义 ACP（`acp:<slug>`）运行时，符合当前角色、配置和授权的产品工具（`inbox`、`send_message`、`task_graph`、`schedule_*`、`read_handoff`、`external_credential`、`dynamic_mcp`、`computer_use`、`crewden`、`agent_creation`、`agent_management`、`node_management` 等）通过宿主 MCP 网关提供并受宿主机安全门禁保护；Super 架构的外部 CLI 主 Agent 严禁调用自身原生 Subagent，长任务统一通过 `delegate_worker` 派工；DSH 专属的 `notes`/`history`/`new_context`/`get_context_remaining`、`/compact`、`plugin_manager`、`workflow` 与 DSH 工作区插件不适用（由沙箱版 Dreaming、`<agentHome>/proactive/` 交接文件与宿主 `HostScheduler` 承接自动整理与定时能力；切回 `dsh` 时磁盘既有插件源码无损恢复）。

### Web 搜索

- 显式设置 `DSH_WEB_SEARCH_PROVIDER` 时按指定 provider 执行；未显式指定时，优先顺序为：配置了 `SEARXNG_URL` → SearXNG；否则配置了 `BRAVE_API_KEY` → Brave；否则若存在可用的官方 DeepSeek 凭据 → DeepSeek 搜索；否则回退 DuckDuckGo。
- 原生 `web_search` 接收 `queries` 数组，结果数由节点配置决定；provider 不可用时明确报错，不静默切换。需要读取网页正文时再用 `web_fetch`。

## 文档记忆、角色约定与会话连续性

区分四类持续信息，避免混淆：

1. **聊天历史与独立上下文窗**：属于具体 conversation 或全局主会话。默认启用 `dsh-agent-context`（`notes`、`history`、`new_context`、`get_context_remaining`）支持无摘要换窗与按需回查原始历史；workspace 不再自动生成可读聊天副本。
2. **角色约定（`<agentHome>/ROLE.md`）**：用户或管理员确认的长期职责、分工与合作方式（上限 2,000 UTF-16 码元），由 `nano-role-agreement` 指导对话维护或通过配置页编辑；多个 Agent 共用同一代码仓时各自独立维护。
3. **文档记忆（Document Memory + Dreaming）**：默认记忆模式。正式记忆保存在 Agent Home 下的 Markdown 记忆仓（`<agentHome>/memory/`）中并受独立 Git 版本追踪，入口 `MEMORY.md`（上限 8,000 UTF-16 码元，按模块化 H2 组织；动态焦点区上限 2,500 码元；全局模式另含 `## 主动性与介入偏好` 常驻分区，上限 2,000 码元），全库目录由宿主 0-LLM 自动维护在按需读取的 `_index.md`（不进日常常驻上下文），结项事项归档在 `workstreams/completed/`（专家 `projects/completed/`）（详细组织规范见 `nano-memory` Skill）：
   - **只读与写入分工**：前台主 Agent 和子任务只用普通文件工具只读正式记忆（严禁读取 Dreaming 专用的单次隐式信号池 `knowledge/proactivity-signals.md`）；正式记忆只能由后台 **Dreaming** 整理写入，且 `_index.md` 由宿主在校验通过后自动生成提交。
   - **当轮更正与显式整理**：用户明确要求记住、纠正或停用某项记忆时，当前对话立即遵守，持久落盘由后续 Dreaming 完成（自动 Dreaming 默认增量门槛为 `minSourceTokens = 2000` 并保留新空白仓/人类任务反馈/`maxDeferDays` 快通道；用户要求立刻整理时可调用 `memory_maintenance(action="run", request_ref=...)`；查询待整理积压以 `memory_maintenance(action="status")` 返回的 `maintenance.backlog` 为准）。
4. **任务与定时工作文件（热意图层）**：持续承诺与一次性条件等待（`scheduled` / `human_reply` / `event_cue` / `external_state`）统一记在 `task_graph`（不在 workspace 另建平行 Markdown 任务台账，也不把一次性条件等待混入 `MEMORY.md` 主动偏好区）；定时记录由运行时 Schedule 持有，可选 Heartbeat 清单位于 `<agentHome>/HEARTBEAT.md`。对话换窗后宿主会在新窗口首步单次恢复活跃的 `doing`/`waiting` 清单，兼顾不遗忘与 KV Cache 稳定。

## 自建插件与工具

使用内置引擎 `dsh` 的 Agent 默认开启「插件开发与管理」（`plugin_management`）运行特性，联动启用 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query` 工具与 `nano-plugin-development` Skill；启用 `plugin_manager` 后可以创建、安装、更新和停用当前 Agent 私有的标准 DSH 插件（存放于 `<agentHome>/plugins/`，节点级共享扩展清单位于 `<nodeDataRoot>/plugins/plugins.json`），启用只读检查工具时可查看宿主服务、事件、插件配置 Schema 与可见工具声明。关闭该运行特性后，高阶用户也可在全量工具列表中单独启用某项只读检查工具而不反向开启特性。插件可提供工具、提示词、私有服务、受支持局部监听和高级压缩引擎；新增独立工具名自动可用并实时展示在配置页展开的全量工具列表中，原有工具禁用、显式空集合及子任务限制保持。

创建、配置或排障时，加载可用的 `nano-plugin-development` Skill；完整开发说明、当前 API 查询与模板集中在该 Skill，本手册只说明产品用法。用户明确禁用该 Skill 时尊重选择，不强制加载。请通过 `skill` 工具按名称加载，不从手册所在分区推测其他 Skill 的路径。

用户可在 Agent 设置的“插件”页查看已安装、关闭或失败的插件。关闭会撤销整个包及其受管资源，保留源码和安装；卸载是单独的移除操作。两者仅作用于当前 Agent，不影响共用同一 workspace 的其他 Agent。网页忙碌时等待空闲边界，不需额外保存或重启会话。同名停用插件更新保持停用，重新开启是明确操作。网页管理权限与 Agent 能否调用管理工具分开。

本地插件安装及选择在重启后保留；更新自己的源码后可由 Agent 重装，不直接编辑安装产物。配置路径由管理入口提供，不修改节点公共 profile。必须区分安装成功、业务效果与持续生效；失败按真实诊断处理，要求重启的更新不能报告已经在线生效。构建脚本仍需用户明确授权。

插件压缩引擎作用于当前 Agent，接管自动与人工压缩，关闭后恢复默认方式；无需停用宿主引擎。定时任务与消息交付仍使用已有 Crewden 产品入口。

这些插件是可信本地代码，Agent 私有 profile 不是操作系统沙箱。身份、权限、凭据、Inbox 路由、交付、节点生命周期和其他 Agent 由宿主管理。DSH Web UI 插件不会自动扩展 Web IM、Desktop、原生 iOS、飞书或微信界面。根主 Agent 可通过内置的 `external_credential`（端到端加密聊天内受保护凭据卡片与受控单次 CLI 交付）和 `dynamic_mcp`（按需动态挂载/卸载官方 Streamable HTTP 或 stdio MCP 并在重启后静默复用）安全接入外部服务，凭据明文不进入聊天记录或模型上下文，且全出口自动精确脱敏。
