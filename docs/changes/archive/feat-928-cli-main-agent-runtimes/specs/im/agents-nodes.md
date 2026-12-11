# im/agents-nodes.md (delta for feat-928)

## ADDED Requirements

### Requirement: 无 LLM API 的新用户可通过本机已就绪外部 CLI 或本地自定义 ACP v1 引擎完成首次引导并自由切换路径

托管 IM 与自部署 IM 的首次设置引导不再将填写 LLM API 设为唯一前置条件：`POST /im/v1/nodes/:node_id/setup`（`action: "status"` 与 `action: "refresh_cli"`）直接返回节点经零 Token 认证探针与 ACP v1 握手探测核实后的本机外部引擎就绪目录（`main_runtimes`，包含内置外部 CLI 与节点已配置的 `acp:<slug>` 自定义 ACP 引擎）与零 DSH 静态内置 API 服务商目录；首次引导 Step 2 采用紧凑双页签保持 Desktop 一屏呈现，无 LLM API 的新用户可直接选用本机就绪的外部 CLI 或在 Step 2 页签内通过共享弹窗直接添加并探测本地自定义 ACP v1 引擎跳过 API 配置，并通过 `POST /im/v1/personal-agent`（携带 `main_runtime` / `default_model` / `reasoning_effort`）完成个人助手创建，同时完整保留既有 LLM API 接入体验，两种路径互不干扰且可随时补充或切换。

#### Scenario: 节点已检测到本机就绪外部 CLI 或自定义 ACP 引擎且无 LLM API 时在首次引导直接选用并创建个人助手
- **GIVEN** 新用户已完成电脑绑定且该电脑尚未配置任何 LLM API 服务商，但本机已安装并登录至少一个受支持的外部 CLI（如 Claude Code、Codex 或 Antigravity），或用户希望接入一个支持 stdio ACP v1 协议的本地自定义 Agent
- **WHEN** 用户在 Web 或 Desktop 进入首次设置的 Step 2 引擎接入步骤，直接选择已就绪引擎或在 Step 2 内点击「添加自定义 ACP 引擎」保存并完成 ACP v1 探测
- **THEN** 页面顶部以紧凑双页签（「使用本机 CLI（免 API）」与「配置 LLM API 服务商」，适配 Desktop 一屏视口不挤压表单）默认聚焦本机 CLI 页签，列出本机内置外部 CLI 与已配置自定义 ACP 引擎（显示名称与 `ACP` 标识）、就绪状态与可选模型；新增自定义 ACP 探测就绪后自动刷新并选中该引擎
- **AND** 用户选择就绪外部引擎后无需填写任何 API Key 即可推进至 Step 3 定义个人助手（若默认选中 `team` 档位，在协作范围下方紧贴展示 1 条紧凑风险提示），创建时透传 `main_runtime` / 模型 / 推理强度并进入私聊获得真实回复

#### Scenario: 节点同时无 LLM API 与无可用外部 CLI 时展示双路径并列引导并在就绪后无阻塞推进
- **GIVEN** 新用户已完成电脑绑定，该电脑既未配置 LLM API 也未检测到任何已登录的受支持外部 CLI
- **WHEN** 用户查看首次设置引导页 Step 2
- **THEN** 页面在同一视口内清晰并列呈现两条接入路径：配置 LLM API 服务商，或在本机终端安装并登录受支持的外部 CLI（附各 CLI 未安装/未登录原因与「刷新检测」按钮）
- **AND** 用户在终端完成任意受支持外部 CLI 登录后点击「刷新检测」（`action: "refresh_cli"` 或刷新节点能力缓存），页面即时识别为就绪并允许直接进入 Step 3 创建助手，不丢失当前电脑绑定与已填草稿

#### Scenario: 已配置 LLM API 的用户与默认 API 路径体验保持完全不变
- **GIVEN** 电脑已配置 LLM API 服务商，或用户选择通过配置 LLM API 接入
- **WHEN** 用户完成首次引导、管理模型服务或创建默认（`main_runtime = "dsh"`）助手
- **THEN** Step 2 默认聚焦既有 API 路径，原有内置服务商、四类自定义 API 协议、测试连接、推理能力与创建助手流程、视觉层级与默认选项保持 100% 既有体验，不强制展示或强迫启用外部 CLI

### Requirement: Agent 创建与编辑支持选择及随时热切换主运行引擎，并按引擎收敛能力项、弹窗确认切换与展示风险提示

Web 与 Desktop 的 Agent 创建和编辑页面（覆盖 Global、PA 与 SingleThread）提供「主运行引擎」选择（`内置引擎 (LLM API)`、所属节点支持的本机外部 CLI `Codex` / `Claude Code` / `Antigravity` 以及节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），支持随时热切换；选用外部 CLI 或自定义 ACP 时，按引擎目录显示名称与已探测模型目录呈现模型与推理强度选择（未上报模型列表的自定义 ACP 仍支持「跟随引擎默认」）、隐藏不适用项，保持精简单条风险提示层级（PA 清晰覆盖 `team` 档及 `owner_only` 向同主人 `project`/`team` 助手转发的无独立披露审核风险），编辑已有 Agent 变更主运行引擎保存前统一通过确认弹窗（`confirmRuntimeSwitch`）提示开启新上下文并保护活跃 DSH 任务；当节点尝试删除正被任意助手用作 `main_runtime` 的自定义 ACP 引擎时明确拦截并展示受影响助手提示。

#### Scenario: 在 Global、PA 与 SingleThread 创建与编辑页选择主运行引擎及 CLI 专属模型与推理强度
- **GIVEN** 所属节点在线且配置了 LLM API 与/或检测到本机已就绪外部 CLI
- **WHEN** 管理者在 Global、PA 或 SingleThread 的创建或编辑页面选择某个 `ready_for_main = true` 的外部 CLI 作为主运行引擎
- **THEN** 模型选择区切换为该外部 CLI 已发现的可用模型纯列表（首项「跟随引擎默认」）及对应模型支持的推理强度选项，未安装或未登录的外部 CLI 如实标注原因并禁止提交
- **AND** 当节点同时具备 LLM API 与外部 CLI 时，同一节点下的不同 Agent 可分别独立使用内置引擎或不同的外部 CLI 主运行引擎，互不影响

#### Scenario: 选择外部 CLI 主运行引擎时隐藏 DSH 专属配置并按精简层级展示权限与 PA 风险提示
- **GIVEN** 管理者在创建或编辑页为某 Agent（普通 Global、PA 或 SingleThread）选择了外部 CLI 主运行引擎
- **WHEN** 表单渲染该 Agent 的能力与高级配置区
- **THEN** 表单自动隐藏不适用于外部 CLI 的 DSH 专属配置（备用模型链、Nano 工具审批策略与审核模型、工作区 DSH 插件、DSH Workflow 等），不再要求配置这些字段即可保存；显式通过 API 提交这些非法字段时服务端返回 `422 unsupported_for_main_runtime`
- **AND** 普通 Global / SingleThread 仅在引擎选择器下方展示 1 行静默说明（常规工具遵循该 CLI 自身权限机制、高危宿主动作走人工确认卡）；PA 在协作范围区展示 **1 条紧凑琥珀色风险提示**，明确说明外部 CLI PA 不含 Nano 侧独立入站与外发披露审核器（覆盖 PA `team` 档及 `owner_only` PA 向同主人 `project`/`team` 助手转发场景），严禁堆叠多条冗余横幅

#### Scenario: 随时热切换主运行引擎前通过确认弹窗明示开启新上下文，遇活跃 DSH 专属任务时友好阻断
- **GIVEN** 一个已存在的 Agent 当前正在使用内置引擎（`dsh`）或某个外部 CLI 主运行引擎
- **WHEN** 管理者在编辑页将其主运行引擎切换至另一个已就绪引擎并点击保存
- **THEN** 保存前弹出确认弹窗（`confirmRuntimeSwitch`），清晰告知本次切换会保留身份、聊天记录、未读消息、职责、正式记忆、任务图、定时任务、已授权凭据、动态 MCP 与历史工作记录，但新引擎将开启全新对话上下文（仅按会话独立附带近期关键背景交接）
- **AND** 用户确认后应用切换并收敛展示新引擎配置；若从内置 DSH 切出时节点返回存在运行中的 DSH 专属后台子 Agent 或 Workflow，页面保留草稿并清晰提示待结束的活跃任务，不破坏原配置

## MODIFIED Requirements

### Requirement: API 接入与日常模型服务管理共用电脑上下文

#### Scenario: 首次 API 接入
- **WHEN** 新用户打开模型接入步骤
- **THEN** 可在双页签中进入内置服务商与自定义 API 选择（零 API 且本机有已就绪外部 CLI 时同步提供免 API 外部 CLI 页签），保持简洁单模型流程并支持四类协议（含 `Gemini API` 及强制密钥）、按协议查看准确地址示例与 Anthropic 末尾 `/v1` 提醒、填写模型并测试（内置目录模型自动继承推理能力）；订阅登录为可选路径，不要求开发者本机代理。

#### Scenario: 日常新增和编辑
- **WHEN** 用户从常驻模型服务入口选择自己的电脑
- **THEN** 可查看、新增、编辑服务及多个模型；自定义 API 支持切换四类协议并同步更新地址示例（OpenAI 带 `/v1`、Anthropic Messages 不带 `/v1` 且输入末尾 `/v1` 时给出非阻塞提醒、Gemini 带 `/v1beta` 且新建与编辑均强制要求密钥）、点击「获取可用模型」搜索勾选上游列表（保留不在候选中的已有手填模型与已编辑字段，失败或空态可回退手动填写）、在每个模型的「模型能力」中开关并编辑推理等级（Gemini 按四档固定值约束）；内置服务商模型保存后自动继承目录推理能力；密钥不回显，空输入保留原凭据；其他用户不能管理这些服务。
- **AND** 电脑离线或未连接时明确显示恢复入口，不把无法读取呈现为无配置。

#### Scenario: 未完成保存保留草稿
- **WHEN** 测试失败、取消、离线或版本冲突
- **THEN** 显示可行动反馈并保留当前草稿，不宣称保存成功，也不静默覆盖另一页面的修改。

#### Scenario: 依赖保护
- **WHEN** 用户试图移除被助手使用的模型或服务（含移除该电脑上最后一个 LLM API 服务商）
- **THEN** 依赖校验仅拦截仍配置为内置引擎（`main_runtime = "dsh"`）并引用该模型/服务的助手，或仍引用该模型的节点级审核模型/显式 DSH Worker 默认配置，展示受影响项并要求先更换后再删除；桌面和手机均可完成上述操作
- **AND** 仅使用本机外部 CLI 作为主运行引擎的助手不阻断移除该电脑上的最后一个 LLM API 服务商；全部依赖解除并成功移除后，节点保持在线、DSH 分区安全回落 `dormant` 且所有外部 CLI 助手继续正常运行
