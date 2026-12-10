# IM 客户端、Agent、协作权限与模型

## IM 与多端入口

Web IM 是默认浏览器入口；macOS / Windows Desktop 客户端复用同一主界面并提供本机节点图形化管理，原生 iOS 客户端提供同步聊天、任务、权限审批、Work 与助手配置。

### 账号、空间与协作权限

- 新注册用户立即拥有个人空间；加入公司空间需申请并获批。
- 节点、Agent 配置与私有资产归属各自 owner；在公司空间内，可见性、会话权限、Work 轨迹与披露审核按 Agent 的协作范围（`collaboration_scope`）控制：
  - **团队公开（`team`）**：公司有效成员可查找、发起私聊/群聊协作；普通全局 Agent 的 Work 与原生轨迹对公司成员开放。
  - **项目级（`project`）**：仅对主人及当前与该 Agent 同处未解散私密群的成员可见、可私聊，并开放对应 Work 与轨迹（仅独立 Agent 可选）。
  - **私有（`owner_only`）**：对其他成员隐藏，仅与主人及同主人名下 Agent 通信，不开放外部协作与他人的 Work 访问。
- **Personal Assistant（PA）** 支持「团队公开」或「私有」两档，但其私人配置、来源限制与 Work 视图始终仅主人可见；即便在「团队公开（`team`）」档下，PA 依然唯一服务于主人本人——对外仅在主人授权范围内协作，或对外部来信做无隐私泄露的礼貌回复与转达，不会在未经主人授权时直接替非主人承接独立工作。代表主人发言时须有明确委托并使用专属 `send_user_message`，受主人写权限与披露边界约束。
- 长时间登录和短暂断线会自动刷新身份、恢复事件流；切换账号后严格按账号与服务隔离数据。

### 会话、消息、交互卡片与 Work 视图

- `direct` 会话用于一对一连续聊天；`group` 会话用于多人与多个 Agent 协作，群内回复策略与成员权限决定响应边界。
- 外部渠道（飞书、个人微信）对话在 IM 中镜像为独立 shadow conversation，便于在内部统一查看与管理。
- 支持图片与通用文件附件（本地文件发送上限 25 MiB），桌面端可直接粘贴剪贴板图片；上传失败不会破坏已加入的附件。
- **交互式卡片（`intelligent_ui`）**：启用该 Feature 且适合可视化说明/对比/编辑时，Agent 可通过 OpenUI 发出交互卡片（具体语法与动作规则由 `nano-interactive-ui` Skill 承载）。私聊卡片状态可作为后续提问背景；群聊仅在显式点击卡片动作后提交状态。
- **任务活卡片（`task_graph`）**：启用任务图时，Agent 可在消息中嵌入实时同步的任务卡，用户可在聊天和任务面板中查看、批准 `proposed` 提议卡、更新进度或切换状态。
- **Work 视图**：`global` 模式 Agent 的跨聊天主工作轨迹、后台 Worker 执行明细、Dreaming 整理回执与关联会话在 Work 视图按权限展示；`single_thread` 的工具过程在消息气泡内呈现。

### 消息时间与入口上下文

- PA 自动向模型提供每条真人消息的实际入口（Web IM、飞书、个人微信等）和发生时间；外部历史补取沿用原消息时间，来源没有可用时间时使用 Gateway 接收时间。时间按用户/节点有效时区呈现。
- 这些上下文只提供给模型，不写入可见聊天正文，也不需要用户手动配置。

### 工具过程与权限

- Agent 调用工具时，聊天气泡的“过程”区域（或全局 Agent 的 Work 视图）展示运行中、完成、超时、中断或拒绝状态，可展开查看参数、结果与结构化详情。
- 需要人工批准的工具会按运行模式分流处理：权限卡仅提供**允许本次**与**拒绝**（可附理由，传给当前运行），不再提供“仅本会话允许 / 总是允许”按钮。其中聊天内（及飞书、个人微信）权限审批适用于 `single_thread` 会话；`global` 根/子执行被拦截时直接把原因回报给主 Agent，不在群聊或外部渠道弹出权限卡；外部 CLI Worker 升级审批只以主人专属卡片发往主人的内部 IM 私聊，不发往飞书或微信。同时支持配置自动审批规则（`cc` / `codex`）与审核模型。
- `/stop` 用于中断正在进行的 Agent run，中断后任务与后台 Worker 进入明确终态，不会由后台事件自动恢复。若某个话题（Thread）当前已移交直交 Worker（`delegate_worker(..., thread_target=...)`），在该话题内发送 `/stop` 或显式停词（如「停下」「取消」「stop」「cancel」）仅立即中止该话题的直交 Worker 并归还主助手，不会误杀主助手正在处理的其他工作；在主时间线发送 `/stop` 也不会误杀其他话题中独立运行的直交 Worker。若话题内新人类消息超过 2 分钟未被直交 Worker 回复，宿主会自动将其回灌主助手并为主助手开放 1 次临时回复额度，主助手也可随时通过 `delegate_worker(action="undelegate"|"stop", worker_id=...)` 主动收回话题控制权。
- Workflow 或后台 Worker 到达终态后，后续普通回复的“过程”区域可展开查看原始返回、来源、状态、用量与耗时，刷新后仍可回看。

## Agent 与节点配置

### 创建 Agent

- **配置页创建**：只能在当前 owner 已绑定且 online 的节点下创建。Node 分配并返回 `workspace_root`（创建后不可经普通配置更新修改）；`agent_id` 为稳定身份，显示名称、描述、头像等可独立修改；候选项（models、skills、tools、features）来自目标在线 Gateway 实时上报目录。
- **在聊天中创建（主 PA）**：主人可向主 PA 明确要求创建长期独立 Agent，由 PA 调用 `agent_creation`（配合 `nano-agent-creation` Skill）先对齐用途、职责与关键使用场景，技术配置默认沿用目标电脑推荐项并仅按需微调，确认后提交创建并写入初始 `ROLE.md`。如需沿用已有 Agent 的电脑与工作目录，PA 可先通过 `agent_management` 查询确认。

### 工作模式与角色约定（`ROLE.md`）

- **工作模式（`work_mode`）**：
  - `global`（默认，PA 固定为此模式）：一个跨聊天持续演进的主上下文，通过 Inbox 接收所有授权聊天并显式选择发言目标，将独立耗时事项交给后台 Worker（`delegate_worker`）推进。
  - `single_thread`：每个会话独立上下文，回复直接回到原会话。
- **角色约定（`ROLE.md`）**：存放于 `~/.nanoassistant/agents/<agentId>/ROLE.md`，已替代旧版 `system/custom prompt`（PA 明确不提供 `custom_prompt`），上限 2,000 UTF-16 码元。用户可在配置页直接编辑（即使多个 Agent 共用同一代码仓也各自独立可编辑），或在私聊中与主 Agent 确认后保存（遵循 `nano-role-agreement` Skill）。`ROLE.md` 同时服务于主 Agent 的长期分工判断、主动筹划与 Dreaming 记忆整理。

### 修改、停用与删除 Agent

可配置的运行能力包括模型与备用链、推理强度、协作范围、`ROLE.md`、自动审批策略、skills、tools、features 与通道。`work_mode`（工作模式）与 `workspace_root` 在创建后固定，不能通过普通配置更新修改；如需更换工作模式，请新建 Agent。

- 保存成功表示期望配置已持久化并可同步；同一聊天的下一轮新回复采用最新完整配置并保留历史，进行中的回复不会中途切换。
- 连续多次保存只会在下一轮应用最终配置；配置冲突或同步失败时不会以半成品混合配置继续运行。
- 独立 Agent 支持按需停用/重新启用；已停用的独立 Agent 支持永久删除（均在配置页受控执行）。
- **在聊天中查看与修改已有独立 Agent（主 PA）**：主 PA 可通过独立工具 `agent_management`（配合 PA 专属 `nano-agent-management` Skill）随时查询主人名下其他独立 Agent 的运行电脑、在线状态、启停状态、工作目录、常规配置与 `ROLE.md`（跨电脑、无需共同群、离线可查只读快照），并在主人直接明确指令下按局部 patch 与版本乐观锁更新常规配置或 `ROLE.md`（不含删除、跨电脑迁移、修改 `workspace_root`/`work_mode` 或修改 PA 自身配置）。

## 模型与推理强度

- Agent 的 `default_model` 决定新回复主模型，未选时回退 Gateway 平台默认模型；支持配置有序 `model_fallbacks` 备用链与粘性切换（自动任务如 Heartbeat/Cron 也共用同一备用链）。
- 修改模型后，既有会话历史完整保留并在下一轮切换生效。
- `llm.providers[].models[]` 可声明可选 `context_window`；未声明或非法时采用默认上限。
- 判断“我的 Agent 当前使用哪个模型”时，读取 Agent 当前配置或 live snapshot，不要引用示例占位值。

### 推理强度与 `/effort`

可调推理强度由当前模型和 Gateway 配置决定，IM 不预设固定档位列表。

- 所选模型支持可调推理强度时，创建/编辑页显示“推理强度”选择器，保存为该 Agent 的默认档位。
- 在聊天输入框开头输入 `/effort <档位>`（或从 slash 面板选择）可只为**当前会话**临时调整推理强度，不修改 Agent 配置；`/new` 开启新会话后恢复默认值。
- 修改 Agent 模型后，仅当新模型仍支持当前会话的临时档位时才保留，否则恢复新模型默认值。
- 在群聊中选择某个 Agent 的 `/effort` 候选会填入 `@Agent /effort `，仅影响被点名 Agent。
- `/effort ultracode` 仅在启用 `workflow` 且当前模型支持 `xhigh` 时出现，详见 [Workflow 手册](workflows.md)。
