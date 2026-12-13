# im/agents-nodes.md (delta for feat-939)

## ADDED Requirements

### Requirement: 管理者可在设置重新连接 Global 与个人助手

#### Scenario: 主引擎无响应
- **WHEN** 管理者在已有助手的设置中确认重新连接
- **THEN** Web、Desktop 和 iOS 明确提示对当前工作的影响并反馈结果。重连仅重置已保存配置对应的主执行连接，下一次工作按需建立，不提交表单草稿，不承诺模型已经恢复。离线、权限不足、停用或无法安全中断时不得报成功。

### Requirement: 创建和变更主引擎前由所属电脑验证真实回复

#### Scenario: Global 或个人助手创建、替换引擎、模型或 API 连接信息、重新连接
- **WHEN** 用户提交候选或重连已保存的配置
- **THEN** 事前说明对象和可能的少量额度开销。验证可取消，不重复提交。同次同候选已通过的真实试答必须复用，未试答的模型不能复用。验证通过后进入应用，节点确认后才提示生效。浏览和非执行配置变更不触发验证。

#### Scenario: 取消、超时或失败
- **WHEN** 验证未通过
- **THEN** 保留草稿和原运行，过期结果不能应用。说明可确认的原因和后续操作。仅验证超时或无法标准验证时可在提示风险后显式选择仍然切换。应用被拒绝或结果待确认时据实区分。

#### Scenario: 编辑 API 连接草稿
- **WHEN** Web、Desktop 或 iOS 用户更新地址或密钥
- **THEN** 同一提交自动衔接验证和确认，验证中取消或离开不保存，只有原操作能确认。明确提示可能使用少量额度和应用结果，风险例外保存不得显示为已验证。

## MODIFIED Requirements

### Requirement: 页面完成模型连接

节点 owner 可选择内置服务商、填写自定义 API（支持 `OpenAI Chat Completions`、`OpenAI Responses`、`Anthropic Messages` 与 `Gemini API`），或启动可选的原生 Codex 授权；API 接入为默认路径，不自动扫描开发者代理配置。状态区分等待、验证、成功和失败。已有服务编辑首错即停。新增服务仅在超时或无法标准验证后允许显式接受风险，例外保存不算验证成功，凭据不回显或进入安装材料。Web 和 Desktop 的 API 验证区分显示本机验证器无法启动、准备超时、模型请求超时，以及脱敏后的上游失败原因（鉴权失败、接口路径不可用、Anthropic 地址末尾误带 `/v1`、模型不可用、限流/额度不足、上游服务异常、网络不可达或空响应）。

#### Scenario: 验证与失败恢复
- **WHEN** 用户测试连接
- **THEN** 以节点实际模型请求结果显示可用或对应的脱敏修复建议（不回显密钥或敏感请求头）；等待、失败、重试不丢失电脑绑定、当前草稿或原可用连接。

### Requirement: API 接入与日常模型服务管理共用电脑上下文

#### Scenario: 首次 API 接入
- **WHEN** 新用户打开模型接入步骤
- **THEN** 可在双页签中进入内置服务商与自定义 API 选择（零 API 且本机有已就绪外部 CLI 时同步提供免 API 外部 CLI 页签），保持简洁单模型流程并支持四类协议（含 `Gemini API` 及强制密钥）、按协议查看准确地址示例与 Anthropic 末尾 `/v1` 提醒、填写模型并测试（内置目录模型自动继承推理能力）；订阅登录为可选路径，不要求开发者本机代理。

#### Scenario: 日常新增和编辑
- **WHEN** 用户从常驻模型服务入口选择自己的电脑
- **THEN** 可查看、新增、编辑服务及多个模型；自定义 API 支持切换四类协议并同步更新地址示例（OpenAI 带 `/v1`、Anthropic Messages 不带 `/v1` 且输入末尾 `/v1` 时给出非阻塞提醒、Gemini 带 `/v1beta` 且新建与编辑均强制要求密钥）、点击「获取可用模型」搜索勾选上游列表（保留不在候选中的已有手填模型与已编辑字段，失败或空态可回退手动填写）、在每个模型的「模型能力」中开关并编辑推理等级（Gemini 按四档固定值约束）；内置服务商模型保存后自动继承目录推理能力；密钥不回显，同源编辑留空可沿用原凭据，不向不同源地址发送原密钥；其他用户不能管理这些服务。
- **AND** 电脑离线或未连接时明确显示恢复入口，不把无法读取呈现为无配置。

#### Scenario: 编辑模型服务的验证反馈
- **WHEN** 用户在 Web、桌面或 iOS 编辑服务
- **THEN** 说明验证范围遵循[节点的按实际变化验证规则](../gateway/agent-capabilities.md#scenario-按实际变化验证)，保存成功时不暗示全部模型都通过了本次试答。
- **AND** 验证失败保留草稿，可继续修改。展示节点返回的出错模型和 HTTP 状态。403 提示检查模型权限与服务访问策略。

#### Scenario: 未完成保存保留草稿
- **WHEN** 测试失败、取消、离线或版本冲突
- **THEN** 显示可行动反馈并保留当前草稿，不宣称保存成功，也不静默覆盖另一页面的修改。

#### Scenario: 依赖保护
- **WHEN** 用户试图移除被助手使用的模型或服务（含移除该电脑上最后一个 LLM API 服务商）
- **THEN** 依赖校验仅拦截仍配置为内置引擎（`main_runtime = "dsh"`）并引用该模型/服务的助手，或仍引用该模型的节点级审核模型/显式 DSH Worker 默认配置，展示受影响项并要求先更换后再删除；桌面和手机均可完成上述操作
- **AND** 仅使用本机外部 CLI 作为主运行引擎的助手不阻断移除该电脑上的最后一个 LLM API 服务商；全部依赖解除并成功移除后，节点保持在线、DSH 分区安全回落 `dormant` 且所有外部 CLI 助手继续正常运行

### Requirement: Agent 配置中心可读可改，版本乐观锁，新运行配置由既有聊天下一轮新回复采用

前端经 `/im/v1/agents/*` 读写 Agent 展示与运行配置，配置以 `profile_version` 乐观锁持久化。展示字段更新立即反映在 UI；model、有序 `model_fallbacks`、其可空 `reasoning_effort`、skills、tools 与运行 features 等配置由 Gateway 在每个既有聊天下一轮新回复开始时采用，并保持该聊天历史。完整配置不在已进行的整轮中切换。Global 或个人助手主动切换主引擎或模型先验证候选，再有界结束可中断主轮并交接；可调用工具的取消选择例外地立即收缩，新增工具仍等待当前执行空闲后的完整配置应用，不中断已开始的工具调用。IM 自有字段在 live 快照合并时仍以持久值为准。公开 Agent profile 和能力目录都不提供 `system_prompt` 或上游请求参数。缺省或空的 `model_fallbacks` 与从未配置等价。

本次取消选择若会撤销仍被开启 Feature、有效业务责任或正在执行的工具调用需要的能力，保存先被拒绝；只有通过依赖与占用校验的变更才进入上述生效流程。普通运行中不因此阻止无关配置更新。

#### Scenario: 读配置暴露稳定字段集
- **WHEN** 前端读取 Agent 配置
- **THEN** 响应保留既有稳定配置字段、可空 `reasoning_effort`、有序 `model_fallbacks` 及 profile version
- **AND** 角色正文通过独立 ROLE 接口读取，配置不含 `custom_prompt` 或 `system_prompt`

#### Scenario: 新离线请求不产生配置操作
- **GIVEN** Agent 所属节点当前不可达
- **WHEN** 用户或客户端提交新的配置修改
- **THEN** 页面禁用提交，服务端拒绝该请求且不创建新候选操作或修改已提交配置
- **AND** 先前已经接受的操作继续使用原操作标识确认结果，不因断线被删除或标成功

#### Scenario: PATCH 经 Gateway 可恢复 apply 后持久化运行配置并保持乐观锁
- **GIVEN** 节点当前可达，且没有阻止本次修改的未确认操作
- **WHEN** 前端带当前 profile version 保存配置
- **THEN** IM 先持久化候选 configuration operation，并取得 owning Gateway 对完整候选配置的成功 apply operation 结果，再持久化 profile
- **AND** 成功响应与随后读取反映持久值；过期 version 被拒且不覆盖新值

#### Scenario: 既有聊天下一轮新回复采用成功保存的运行配置
- **GIVEN** 某聊天已形成历史且当前没有新回复在开始
- **WHEN** 用户成功更新 Agent 运行配置后回到该聊天发消息
- **THEN** 下一轮新回复使用更新后的模型、备用列表和推理强度，并延续原聊天历史

#### Scenario: 保存的推理强度必须属于 Gateway apply 时的有效模型目录
- **GIVEN** Agent 明确选择模型 M，或继承 Gateway 的平台默认模型 M
- **WHEN** 前端保存 M 的推理强度
- **THEN** Gateway 在 apply 时以 M 的当前能力验证该选择并确认其本地配置已落地后，IM 才持久化
- **AND** 当目录已更新而该强度失效时返回冲突、不写新 profile，也不表示保存成功

#### Scenario: 保存的备用模型必须属于 Gateway apply 时的有效模型目录
- **GIVEN** 该节点当前可用模型目录
- **WHEN** 前端保存 `model_fallbacks`
- **THEN** Gateway 在 apply 时确认每一项都在目录中、与当时有效主模型不同，并去重保序
- **AND** 目录外的项返回冲突、不写新 profile

#### Scenario: Gateway 成功 apply 后 IM 乐观锁失败会恢复 Gateway 原配置
- **GIVEN** Gateway 已成功 apply 一个候选 Agent 配置
- **WHEN** IM 以该请求的 profile version 持久化时发现并发配置已先保存
- **THEN** IM 在返回冲突前请求 Gateway 恢复之前已确认的完整配置，前端不显示候选配置已保存

#### Scenario: 已落盘但 ACK 丢失的配置操作可恢复而不伪装旧值成功
- **GIVEN** IM 已保存一个 Agent 配置 operation，Gateway 已落盘候选配置和 applied receipt
- **WHEN** ACK frame 丢失、连接重连或 IM 在 profile 持久化前重启
- **THEN** IM 使用同一 operation id 重试或查询 Gateway operation status
- **AND** 结果仍不可确认时 API 返回 `503 config_apply_pending`，页面显示正在确认且禁止重复编辑，不把旧 profile 显示为已经保存的当前配置
- **AND** 完整请求已收到后，HTTP 连接允许等待既有节点确认流程返回；不因短于该流程的 socket 空闲超时提前断开。请求体接收时限与大小限制继续生效。

#### Scenario: 配置接口遇到代理错误页面
- **WHEN** 加载或保存 Agent 配置时，代理返回 HTML 或其他非业务 JSON 错误
- **THEN** 页面显示当前语言的简短服务器响应提示和 HTTP 状态，保留正在编辑的内容，不展示代理页面源码，也不自动重发修改请求
- **AND** 业务 JSON 中的待确认状态、冲突原因与操作标识继续用于原有恢复流程

#### Scenario: 创建 Agent 的已应用结果丢失后可恢复
- **GIVEN** Gateway 已创建并为某 create operation 持久化 applied receipt
- **WHEN** IM 未收到 create ACK 或在写入 profile 前重启
- **THEN** IM 通过该 operation status 得到 canonical Agent payload 后创建 profile
- **AND** 同一 operation 重试不会在 Gateway 创建第二个 workspace 或第二次发布配置

#### Scenario: live 合并保留 IM 自有字段
- **GIVEN** 持久 profile 含 IM 自有运行字段
- **WHEN** IM 拉取并合并 Gateway live snapshot
- **THEN** live payload 省略这些字段时不把持久值清空

#### Scenario: heartbeat cadence 返回真实配置值
- **WHEN** 前端读取某 Agent 的 heartbeat cadence
- **THEN** 返回该 Agent 的真实 `heartbeat.every` 配置值；未配置时体现为默认 `30m`

### Requirement: Agent 创建与编辑支持选择及随时热切换主运行引擎，并按引擎收敛能力项、展示切换风险提示

Web 与 Desktop 的 Agent 创建和编辑页面（覆盖 Global、PA 与 SingleThread）提供「主运行引擎」选择（`内置引擎 (LLM API)`、所属节点支持的本机外部 CLI `Codex` / `Claude Code` / `Antigravity` 以及节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），支持随时热切换；选用外部 CLI 或自定义 ACP 时，按引擎目录显示名称与已探测模型目录呈现模型与推理强度选择（未上报模型列表的自定义 ACP 仍支持「跟随引擎默认」）、隐藏不适用项，保持精简单条风险提示层级（PA 清晰覆盖 `team` 档及 `owner_only` 向同主人 `project`/`team` 助手转发的无独立披露审核风险），编辑已有 Agent 变更主运行引擎时在保存区提示开启新上下文并保护活跃 DSH 任务；当节点尝试删除正被任意助手用作 `main_runtime` 的自定义 ACP 引擎时明确拦截并展示受影响助手提示。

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

#### Scenario: 随时热切换主运行引擎前明示开启新上下文，遇活跃 DSH 专属任务时友好阻断
- **GIVEN** 一个已存在的 Agent 当前正在使用内置引擎（`dsh`）或某个外部 CLI 主运行引擎
- **WHEN** 管理者在编辑页将其主运行引擎切换至另一个已就绪引擎并点击保存
- **THEN** Global 和 PA 在保存区预告额度和可能中断当前处理，点击保存直接验证。仅存量 SingleThread 切换主引擎保留确认弹窗。切换前告知本次切换会保留身份、聊天记录、未读消息、职责、正式记忆、任务图、定时任务、已授权凭据、动态 MCP 与历史工作记录，但新引擎将开启全新对话上下文（仅按会话独立附带近期关键背景交接）
- **AND** 提交时 Global 与个人助手按真实回复验证约定检查候选并保护后台任务，SingleThread 保持原有等待策略。节点确认后展示生效的引擎配置；若从内置 DSH 切出时节点返回存在运行中的 DSH 专属后台子 Agent 或 Workflow，页面保留草稿并清晰提示待结束的活跃任务，不破坏原配置

### Requirement: Agent 配置保存与聊天实际采用状态分离

IM 持久化 Agent 配置并用 `profile_version` 做乐观锁；保存成功表示新的期望配置可供 Gateway 同步，不表示所有既有聊天已经采用。名称、头像、描述等展示字段不会被解释为模型上下文缓存边界。运行配置真正应用到某个聊天时，由 Gateway 单独上报实际采用事实。

#### Scenario: 运行配置成功保存后由各聊天惰性采用
- **GIVEN** 同一 Agent 有多个既有聊天
- **WHEN** 用户成功保存会改变后续模型请求的配置
- **THEN** IM 持久化新配置并通知 Gateway
- **AND** 不在保存时向所有休眠聊天批量插入配置边界

#### Scenario: 纯展示字段保存不产生运行边界
- **WHEN** 用户只修改 Agent 名称、头像或描述并保存
- **THEN** 配置读取反映新展示信息，但既有聊天不出现上下文缓存边界

#### Scenario: 保存失败不产生实际采用事实
- **WHEN** Agent 配置因版本冲突、校验或网络错误未保存
- **THEN** IM 不产生配置已采用的聊天边界，既有配置保持权威
- **AND** 配置页仅在保存或冲突处理区反馈同一次失败。版本冲突时可先核对最新配置，保留草稿或明确放弃，不自动覆盖。

### Requirement: 新建助手按目标电脑推荐可用主引擎

#### Scenario: 自动选择与拒绝
- **WHEN** 手动新建、首次创建个人助手或主 PA 代建，含重新选择电脑
- **THEN** 默认使用有有效 API 模型的内置引擎，否则使用目标电脑首个主引擎就绪的外部 CLI 或自定义 ACP，无就绪项时不推荐且阻止创建。换电脑重新读取选择，不带入原电脑的模型与推理配置。
- **AND** PA 的 options 以 defaults.main_runtime 表达推荐，无可用项为 null。明确指定或跨团队克隆的主引擎在目标不可用时拒绝，不隐式改选。复用已受理操作不重新选择。

#### Scenario: 内置主模型显示与保存
- **WHEN** 在 Web、桌面或 iOS 新建助手、首次创建个人助手或配置主模型
- **THEN** 内置主引擎只提供电脑实际配置的 API 模型。仅一个时直接显示它，多个时提供具体选择。预选目录中有效的电脑首选模型，否则预选第一项。外部 CLI 与 ACP 保留跟随引擎默认。
- **AND** 内置引擎新建时保存具体模型，PA 代建的 defaults.default_model 也返回具体模型。之后电脑调整默认模型不改变已保存的主模型。

#### Scenario: 公开签名与简述独立
- **WHEN** 普通助手经界面、PA 或跨团队复制新建，含提供私人简述
- **THEN** 适用本页的非个人助手签名规则，有简述也按普通全局助手默认自动生成规则处理。只有明确手写签名才发布对应输入，清空后停止自动更新。
