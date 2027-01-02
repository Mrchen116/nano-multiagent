## MODIFIED Requirements

### Requirement: 全局主 Agent 保留默认工具并具备固定基础能力

#### Scenario: 新建全局 Agent 时保留正常执行能力
- **WHEN** 用户新建全局 Agent
- **THEN** 除读取收件箱、查阅聊天、显式发言、委派、Worker 只读观测、跨引擎历史回查及通用凭据/动态 MCP 的固定基础工具外，仍默认拥有现有创建流程提供的工具
- **AND** 不因选择全局模式变成只能统筹、不能正常查询或执行的空工具 Agent

#### Scenario: 显式分叉保留前缀并拒绝回查
- **WHEN** DSH 主根通过 `subagent_fork` 创建显式分叉
- **THEN** 为保持前缀一致，分叉可以看到同名 `read_handoff` 声明，但执行必定在进入产品桥前拒绝，不得取得历史内容
- **AND** 普通子会话、Worker 和 Dreaming 无回查权限

#### Scenario: 固定基础工具与可配置工具区分
- **GIVEN** 用户创建或编辑 Global（含 PA）或 `single_thread` 主 Agent
- **WHEN** 查看和调整工具配置
- **THEN** `external_credential` 与 `dynamic_mcp` 作为全部根主会话（Global / PA 与 `single_thread`）的固定基础设施工具不可关闭，且对所有子 Agent 与 Worker 不可见
- **AND** Global 继续固定 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`send_message`、`download_attachment`、`delegate_worker`、`read_worker`（Personal Global 另外固定 `personal_sources` 与 `send_user_message`），Global / PA 根主 Agent 运行时隐藏原生 `subagent`、`list_agents` 与 `interrupt_agent`；其他工具继续按默认选择及依赖规则配置，`single_thread` 和子 Agent 仍不继承 Global 根会话专属协调固定项
- **AND** 所有根主会话固定提供只读 `read_handoff`，没有前任时只能获得空历史；不授予独立子会话、Worker 或后台整理任务。外部原生助手共享工具身份时沿用同一根的受限范围，不能据此取得额外来源。

### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖

本条的静态工具选择规则适用于 `single_thread` 及 Global／PA 主会话的可配置工具；Global／PA 普通内部执行者遵循本 area 的分层工作能力条目，不套用主会话的普通工具名单。主 Agent 启用 `plugin_manager` 时，不与既有工具名冲突的已启用 workspace 自建工具按本 area 的“Agent 可在 workspace 自助安装原生工具”有限并入有效集合；不扩大业务工具或子任务的数据权限。当前根 Agent 已授权动态挂载的官方 MCP 工具自动并入该根 Agent 的有效工具集（卸载即移出），不扩大其他 Agent、子 Agent 或 Worker 的工具权限。默认上下文机制（`dsh-agent-context` 插件）启用时，所有 Agent（含子 Agent）固定保留 `notes/history/new_context/get_context_remaining` 四个仅管理当前执行会话的工具；停用该插件即从运行时撤销其注册并从 `fixed_tools` 与能力目录移除。根主 Agent 的有效集为配置集合、对应角色固定基础项（含全模式根固定项 `external_credential`、`dynamic_mcp`、`read_handoff`）及当前根 Agent 已授权动态 MCP 工具的并集；其他工具（含 `cordis_inspect_list` 与 `cordis_inspect_query`）仍按配置限制，能力特性联动规则不变。固定项及创建默认值以本 area 的“全局主 Agent 保留默认工具并具备固定基础能力”为准；子工具继续既有继承和角色限制，不因主工具固定或根动态 MCP 挂载而扩大数据权限。

Feature 关闭不额外否决已选择工具，插件开发与管理、任务图、记忆、Skill 管理和定时工具均遵守同一规则。工具自己的操作、授权与必要服务保留；Feature 专属指导、主动注入、后台复盘或自动续跑不随单工具启用。

Gateway 为上述主会话构建可配置工具集时，以该 Agent 配置的 `tool_allowlist` 为静态白名单单一来源（升级前未显式记录 `plugin_management` 且包含 `plugin_manager` 的存量配置按承接规则隐式包含 `cordis_inspect_list` 与 `cordis_inspect_query`）：除已启用上下文插件的四个内部工具、全模式根固定项 `external_credential`、`dynamic_mcp`、`read_handoff`、当前根 Agent 已授权动态挂载的官方 MCP 工具以及启用 `plugin_manager` 时的已启用 workspace 自建工具增量外，非空时 Agent 静态业务工具集**恰为**有效选中的这些（列表外的默认工具不提供，即默认文件/web/只读自省工具均可被用户禁用）；**显式为空时该 Agent 没有可选业务工具，但启用中的上下文内部工具、根固定基础设施工具 `external_credential`、`dynamic_mcp`、`read_handoff` 及已授权动态挂载的官方 MCP 工具仍可用**。会话执行层按同一有效集强制：名单外工具调用（含模型未按声明自由发挥的调用）被拒且不产生副作用，调用方收到含工具名与「未在本会话启用」语义的错误结果。能力特性启用时，完整 `requires` 中的工具经界面依赖展开已落在该 Agent 的 `tool_allowlist` 里，Gateway 不在运行时另行注入——业务工具集按配置侧存储的 `tool_allowlist` 兑现；四个上下文内部工具按插件启停状态挂载或卸载，预览、下发和实际执行保持一致。

#### Scenario: 用户禁用某默认工具后该工具不再提供
- **GIVEN** 某 Agent 的合法 `tool_allowlist` 被设为不含某默认工具的非空显式集，且没有开启的 Feature 需要该工具
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集不含被禁的默认工具（下发给模型的工具列表里没有它）

#### Scenario: 显式空名单拒绝业务工具但保留上下文内部操作与根基础设施工具
- **GIVEN** single_thread Agent 的 `tool_allowlist` 显式为空，所有依赖业务工具的 Feature 均关闭
- **WHEN** 用户与该 Agent 会话，模型尝试调用可选业务工具
- **THEN** 可选业务工具不执行，用户在会话中看到含工具名与未启用语义的明确反馈
- **AND** 已启用的上下文机制仍可调用四个内部工具（停用后它们也不可调用）；根固定工具 `external_credential`、`dynamic_mcp`、`read_handoff` 与当前根 Agent 已授权动态挂载的官方 MCP 工具仍可用

#### Scenario: 显式工具白名单不被默认集合自动扩宽
- **GIVEN** single_thread PA agent 已持久化显式记录了 `features.plugin_management` 的合法非空 `tool_allowlist`
- **WHEN** Gateway 为该 agent 创建新 session
- **THEN** session 的静态业务工具只启用该白名单列出的工具；除已启用上下文插件的四个内部工具、根固定工具 `external_credential`、`dynamic_mcp`、`read_handoff` 及当前根 Agent 已授权动态挂载的官方 MCP 工具外，仅在启用 `plugin_manager` 时按当前已启用 workspace 插件集合增加不冲突的自建工具名
- **AND** 若白名单不含 `skill`、`apply_patch` 或 `cordis_inspect_list`，session 不启用未列出的对应工具

#### Scenario: 启用 Cron 能力提供允许的原生调度工具
- **GIVEN** 某 Agent 启用了 Cron Feature 并已将其全部依赖工具保存到 `tool_allowlist`
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集包含 `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` 四项（不再提供已下线的 `schedule_run`/`schedule_history`）；合法关闭 Cron 后按最终工具选择提供，用户单独重新启用的工具不因 Feature 关闭而拒用

#### Scenario: Gateway 上报能力时标记 skill 默认开启
- **WHEN** Gateway 向 IM 上报当前节点可配置工具
- **THEN** 工具列表包含 `skill`、`cordis_inspect_list` 与 `cordis_inspect_query`
- **AND** 上述工具的 `default_on` 均为 true

#### Scenario: Auto 关闭不阻断会话内部上下文管理
- **GIVEN** 当前 Agent 启用了默认上下文机制，自动审批关闭
- **WHEN** 普通、Global、Personal 或子 Agent 保存笔记、恢复历史、查询预算或请求换窗
- **THEN** 仅作用当前执行会话的四工具无需额外审批即可执行，明确的底层拒绝仍保留
- **AND** 其他业务工具继续遵守原审批、选择与发送重验规则；恢复内容不生成新的授权

#### Scenario: 动态挂载的官方 MCP 工具自动并入当前根 Agent 有效工具集且不外泄给子 Agent
- **GIVEN** 某主 Agent 配置了显式 `tool_allowlist`（含空名单或非空名单）
- **WHEN** 该根 Agent 通过宿主按需挂载一个已授权官方 MCP 服务
- **THEN** 该 MCP 暴露的原生工具立即可被当前根 Agent 调用，无需手工将其加入静态 `tool_allowlist`
- **AND** 同节点上的其他 Agent、以及该 Agent 派出的任何子 Agent、Worker 或嵌套子会话均不会自动获得该动态 MCP 工具或其服务端指令；卸载后该工具立即从当前根 Agent 有效工具集移除

### Requirement: 每个主 Agent 可选用 DSH、内置外部 CLI 或本地自定义 ACP v1 引擎作为主运行引擎，并支持零 Token 认证/握手探测、零 DSH 能力检查与随时热切换

每个主 Agent（Global、PA 与 SingleThread）通过 `main_runtime` 声明主运行引擎（`'dsh' | 'codex' | 'claude' | 'antigravity' | 'acp:<slug>'`，缺省为 `'dsh'`）；同一节点允许 DSH、内置外部 CLI 与本地自定义 ACP v1 主 Agent 共存且互不干扰。节点对三家内置外部 CLI 执行零 Token 认证状态探测并在登出时立即清除旧模型缓存，对节点已配置的本地自定义 ACP v1 引擎按 ACP v1 握手探针结果映射主引擎就绪态（握手成功含 `no_models` 时 `ready_for_main = true`；命令缺失、未登录、握手失败/超时分别映射 `not_installed` / `not_logged_in` / `acp_handshake_failed`），确保能力目录准确反映安装与登录就绪态；当 `main_runtime` 为 `'dsh'` 时，双处配置指纹（共享契约与中心服务）均省略该字段以保持与存量节点的 100% 兼容，既有 DSH 能力与行为零退化；当 `main_runtime` 为外部 CLI 或本地自定义 ACP 引擎时，节点直接通过零 DSH 依赖路径返回模型/推理强度目录与配置预览，按引擎自动排除 DSH 专属特性（如 `plugin_management`），并在自定义 ACP 引擎不支持 `session/resume` 或 `session/load` 时自动经由会话上下文重水合保持连续对话，同时允许已创建的 Global、PA 与 SingleThread Agent 随时在 `CLI/ACP ↔ CLI/ACP` 与 `DSH ↔ CLI/ACP` 之间按会话隔离热切换主运行引擎。

#### Scenario: ACP 慢启动与检测超时有可恢复的结果
- **WHEN** 节点探测 ACP 引擎并等待初始化及创建会话
- **THEN** 默认提供 30 秒的 ACP 总探测预算；超时详情注明当前等待阶段并提示重新检测或检查启动/登录状态，不把超时直接描述为协议不支持
- **AND** 显式刷新与自定义 ACP 保存请求的 IM 等待预算容纳该探测；刷新可以替换已缓存的失败状态，未就绪仍不得冒充可用

#### Scenario: 零 API 节点按纯 Node 路径完成内置 CLI 与自定义 ACP 就绪探测并返回配置目录且不启动 DSH
- **GIVEN** 节点未配置任何 LLM API 服务商（`llm.providers` 为空），本机已安装并登录至少一个受支持的内置外部 CLI，或已在节点配置一个可通过 ACP v1 握手的本地自定义 ACP 引擎（或存在已登出的旧缓存 CLI）
- **WHEN** 节点启动、收到刷新请求，或 IM/客户端向该节点请求 `configuration.catalog`、`configuration.preview`、`configuration.selection` 或 `model.setup(action="status")`
- **THEN** 节点通过零 Token 认证探针（`codex login status`、`claude auth status`、`agy login --status`，严禁 `shell: true`）在信任模型缓存前核验内置 CLI 认证态（登出即清除旧模型缓存并标为 `ready_for_main = false` / `unready_reason = "not_logged_in"`），并对节点已配置的 `acp:<slug>` 引擎按 ACP v1 握手结果给出 `ready_for_main` 与分类 `unready_reason`（`not_installed` / `not_logged_in` / `acp_handshake_failed`）
- **AND** 节点在纯 Node 宿主内直接返回受支持的主运行引擎就绪目录、已发现模型/推理强度与零 DSH 静态内置 API 服务商目录，不拉起任何 DSH 子进程；未配置 LLM API 时 `'dsh'` 标为 `unready_reason = "no_llm_api"`，不阻塞已就绪外部 CLI 或自定义 ACP 引擎的创建与编辑

#### Scenario: 为 Global、PA 与 SingleThread 选择外部 CLI 或自定义 ACP 主运行引擎并按统一口径校验模型与推理强度
- **GIVEN** 节点本机存在至少一个 `ready_for_main = true` 的外部 CLI 或自定义 `acp:<slug>` 主运行引擎
- **WHEN** 管理者为 Global、PA 或 SingleThread 创建或更新 Agent，指定 `main_runtime` 为该引擎，并留空 `default_model`（跟随引擎默认）或指定具体模型与推理强度
- **THEN** 当目标引擎 `model_probe_status` 为 `ready` 或 `cached` 时，非空 `default_model` 必须命中已探测模型目录且 `reasoning_effort` 须属于该模型声明支持的强度列表；当 `model_probe_status` 为 `unavailable` 或 `unprobed`（含自定义 ACP 握手成功但 `no_models`）时，允许留空或显式透传模型 ID 交由目标引擎校验执行
- **AND** `capabilities` 校验自动按 `main_runtime !== "dsh"` 排除 `dshOnly` 特性（`plugin_management`）并认可外部 CLI / 自定义 ACP 原生 `read`/`skill` 对 `heartbeat` 与 `intelligent_ui` 的满足关系，不依赖节点是否配置 LLM API，也不改变同节点上其他 DSH Agent 的任何配置或行为

#### Scenario: 外部 CLI 与自定义 ACP 主 Agent 清晰禁用 DSH 专属能力且 DSH 主 Agent 双指纹与高级能力零退化
- **GIVEN** 节点上同时运行一个 `main_runtime = "dsh"` 主 Agent 与一个外部 CLI 或自定义 `acp:<slug>` 主 Agent
- **WHEN** 显式提交针对外部 CLI / 自定义 ACP 的 DSH 专属配置项，或系统生成配置目录与指纹回执
- **THEN** 若创建或更新外部 CLI / 自定义 ACP 主 Agent 时显式指定非空 `model_fallbacks`、非空 `approval_mode` 或 `features.plugin_management = true`，服务端与节点明确返回 `422 unsupported_for_main_runtime` 拒绝，绝不静默忽略；外部 CLI / 自定义 ACP 不启用工作区 DSH/Cordis 插件、DSH Workflow/PTC 与消息点历史分叉
- **AND** `main_runtime = "dsh"` 主 Agent 在共享契约（`agentConfigurationFingerprint`）与中心服务（`candidateFingerprint`）两处均省略 `main_runtime` 键，历史配置回执指纹 100% 兼容，所有 DSH 原生高级能力保持零退化

#### Scenario: 已创建 Agent（含 SingleThread 多会话）在 CLI/ACP ↔ CLI/ACP 与 DSH ↔ CLI/ACP 之间随时热切换并保护活跃 DSH 专属任务
- **GIVEN** 一个已创建的 Global、PA 或参与多个私聊/群聊的 SingleThread Agent 已有历史聊天、未读收件箱、`ROLE.md`、`MEMORY.md`、TaskGraph、Cron 安排、受管凭据、已挂载动态 MCP 与历史工作记录
- **WHEN** 管理者在配置中将该 Agent 的 `main_runtime` 在 `CLI/ACP ↔ CLI/ACP` 或 `DSH ↔ CLI/ACP` 之间切换并应用配置
- **THEN** 若当前从 `dsh` 切出且该 Agent 仍有运行中的 DSH 专属后台子 Agent 或 Workflow，节点明确拒绝本次切换并提示待结束的活跃任务，原配置与运行态不变
- **AND** 满足切换条件时，SingleThread 等待该 Agent 全部活跃会话空闲。Global 和 PA 按主引擎恢复约定先验证候选，再有界收束可中断主轮，混有后台工作时拒绝。随后刷齐历史 Work 同步（跨分区切换标记旧 `global_main` 为 `retired` 以便历史 DSH 会话仍可查看原生轨迹），并为每个 Agent 的每个原会话独立保留有界历史交接依据（SingleThread 各私聊和群聊严格隔离），随后批量轮换目标分区会话绑定并自动将既有 DSH 专属配置字段规范化为目标引擎合法值
- **AND** 切换前后原有 Agent 身份、IM 群聊/频道关系、未读消息、职责、正式记忆、任务图、外部事件源、共享宿主定时提醒、已授权外部凭据、已挂载动态 MCP 与历史工作记录全部延续保留；磁盘工作区内的 DSH 插件文件在 `DSH → CLI/ACP` 时完整保留不删，日后切回 `CLI/ACP → DSH` 时 `plugin_management` 与既有工作区插件恢复生效（`model_fallbacks` 回到干净默认值，`approval_mode` 固定为 Codex），崩溃重启按已持久化 `config.yaml` 幂等收敛

## ADDED Requirements

### Requirement: 主引擎切换后按当前委托接续工作

#### Scenario: 新引擎收到下一条请求
- **WHEN** 同一 Agent 在 DSH 与外部 CLI/ACP 之间双向切换或在不同外部引擎间切换，包括同时切换执行架构、连续切换或切回
- **THEN** 在新上下文中保留本次新输入，交接按可用空间选择已获准的原始历史，不为选择或压缩历史调用模型。没有历史时正常处理新请求
- **AND** 短对话保留完整的相关问答及其顺序。历史过长时优先保留当前事项可定位的原委托、最新真人修正、实际回复、最近变更及执行结果，自动提醒、无关事项和重复工具活动不挤掉这些依据

#### Scenario: 历史包含对外操作与未确认结果
- **WHEN** 用户询问旧引擎的进展或要求继续
- **THEN** 区分已确认送出的内容、内部说明、失败及结果未知的操作。切换、重试和回查本身不触发旧工具、发送、审批、未读推进或任务恢复
- **AND** 历史标明来源、身份和作用范围，不能新增授权。新指令、当前权限和任务状态优先，观察、代言与转述保留各自身份

#### Scenario: 需要未带入的依据
- **WHEN** 用户追问较早的错误、原话或执行结果
- **THEN** 主 Agent 可按当前身份和会话范围查回仍留存且有权读取的原记录，能辨识省略、部分记录和不同时间的结果。切换不删除原始历史
- **AND** 对已撤销、越权、无法关联或缺失的来源不返回受限内容，不虚构结论，必要时仅澄清缺失信息。不同 SingleThread 聊天不能相互取材，Global 和 PA 仍受当前来源、任务及对外披露规则约束
- **AND** 外部引擎未使用宿主回查工具时，仍能在正常对话中按获准的历史引用或明确的失败线索找回原记录。只完成引擎握手不代表已取得历史。
- **AND** 交付前撤权的材料不再交付，已送达的原生历史不承诺抹除，后续取用和恢复须重新核权。
