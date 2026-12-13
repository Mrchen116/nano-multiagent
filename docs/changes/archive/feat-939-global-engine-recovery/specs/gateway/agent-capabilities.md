# gateway/agent-capabilities.md (delta for feat-939)

## MODIFIED Requirements

### Requirement: 模型服务修改经验证后持久生效

#### Scenario: 同名上游模型分属不同服务
- **WHEN** 用户给不同服务配置相同上游模型 ID
- **THEN** 助手可以明确选择其中一个，调用使用所选服务的连接与该上游 ID，原有模型引用保持有效。

#### Scenario: 自定义 API 支持四类协议、逐模型推理等级与上游模型发现
- **WHEN** 节点收到自定义 API 的保存请求（协议为 `openai-completions`、`openai-responses`、`anthropic-messages` 或 `google-generative-ai`，模型可携带 `reasoning_efforts`），或收到只读上游模型发现请求
- **THEN** 保存前校验地址、协议、`google-generative-ai` 新建与编辑均须具备有效密钥（不注入本地占位密钥）及 `reasoning_efforts` 合法性（至少包含一个非 `off` 档位、非 `off` 参数值非空、Gemini 仅限四档固定值），验证通过或满足下述显式例外后持久写入配置并同步至运行中 DSH；编辑既有模型服务时未改动的既有手写推理配置保持不变
- **AND** 只读模型发现请求通过节点本机调用上游列表接口，仅在编辑已有服务且本次 `base_url` 与原服务同源时才自动复用已存凭据（不同源绝不跨源发送旧密钥），返回候选模型列表或脱敏错误，不修改既有配置与凭据

#### Scenario: 按实际变化验证
- **WHEN** 用户新建 API 服务，或更改既有服务的地址、有效协议或有效密钥
- **THEN** 验证候选服务的全部模型，每个目标一次，首个失败即停止，全部通过才提交。仅新增服务存在下述显式风险例外。
- **WHEN** 连接不变，用户新增模型、更改上游 ID 或修改模型能力
- **THEN** 只验证候选列表中新增或能力有变化的 ID。仅改服务或模型显示名称、调序或移除模型无需试答。所有保存仍校验版本、字段和在用引用。
- **AND** 试答失败时返回出错模型 ID 和可取得的 HTTP 状态。403 表示请求遭拒，不据此断定密钥错误。保留原连接和配置，不返回凭据或上游正文。

#### Scenario: 成功编辑与失败恢复
- **WHEN** 用户修改连接地址、凭据、协议或模型能力并保存
- **THEN** 编辑连接时应测目标全部通过才替换原配置；既有助手保持引用并在后续调用使用更新连接，刷新及节点重启后保持。
- **AND** 验证失败时返回闭集脱敏诊断错误码及安全标量信息（区分鉴权失败、路径错误、Anthropic 末尾误带 `/v1`、模型不可用、限流/额度、上游 5xx、网络不可达、超时与空响应），绝不包含 API Key、认证头或原始上游响应正文；明确失败或提交前取消不会使原来可用的连接变成失败候选。

#### Scenario: 拒绝旧版本与在用引用移除
- **WHEN** 提交基于旧版本的模型配置，或移除当前主模型、备用模型、默认模型隐式依赖或审批模型引用
- **THEN** 拒绝本次修改并保留有效配置，不静默替换助手选择；Agent 配置与模型服务并发保存仍不能留下悬空引用。

#### Scenario: 凭据限于执行电脑
- **WHEN** 用户提交或再次编辑 API key
- **THEN** 密钥保存在执行电脑的凭据存储中，不经状态查询返回，也不写入 IM 数据库或非敏感配置投影；同源时空输入保留现有凭据。


#### Scenario: 地址或密钥更新
- **WHEN** 客户端分步提交 API 连接草稿进行真实验证
- **THEN** 节点在本次确认前不持久修改服务。取消或过期的草稿不可提交，不向不同源静默发送旧密钥。仅新增服务且确实超时或无法标准验证时允许用户显式确认风险后例外保存，不得将其作为已验证结果。编辑已有服务时改名不试答，修改一个 ID 只试该项，地址或密钥改变则测试全部，含超时在内首错即停，全部通过才提交。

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
- **AND** 满足切换条件时，SingleThread 等待该 Agent 全部活跃会话空闲。Global 和 PA 按主引擎恢复约定先验证候选，再有界收束可中断主轮，混有后台工作时拒绝。随后刷齐历史 Work 同步（跨分区切换标记旧 `global_main` 为 `retired` 以便历史 DSH 会话仍可查看原生轨迹），并按 `(agent_id, conversation_id)` 独立生成有界热交接摘要（每会话 ≤ 8 KiB，SingleThread 各私聊/群聊严格隔离绝不串话），随后批量轮换目标分区会话绑定并自动将既有 DSH 专属配置字段规范化为目标引擎合法值
- **AND** 切换前后原有 Agent 身份、IM 群聊/频道关系、未读消息、职责、正式记忆、任务图、外部事件源、共享宿主定时提醒、已授权外部凭据、已挂载动态 MCP 与历史工作记录全部延续保留；磁盘工作区内的 DSH 插件文件在 `DSH → CLI/ACP` 时完整保留不删，日后切回 `CLI/ACP → DSH` 时 `plugin_management` 与既有工作区插件恢复生效（`model_fallbacks` 回到干净默认值，`approval_mode` 固定为 Codex），崩溃重启按已持久化 `config.yaml` 幂等收敛
