# gateway/agent-capabilities.md (delta for feat-932)

## MODIFIED Requirements

### Requirement: 节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测

> 既有条款衔接说明：本 Requirement 扩展同文档既有三条执行引擎条款——`节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新`、`Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变` 与 `在线节点支持免重启热更新开放执行引擎集合与工具审批模型`——节点开放集合 `gateway.worker_runtimes` 与 Agent `worker_policy` 允许在既有 4 个内置引擎（`dsh`、`codex`、`claude`、`antigravity`）之外纳入节点已定义的本地自定义 ACP v1 引擎（`acp:<slug>`），既有内置引擎行为与向后兼容规则保持不变。

节点可在既有内置执行引擎之外，通过 `acp:<slug>` 命名空间配置本地自定义 ACP v1 外部执行引擎（包含显示名称、启动命令、字面参数、可选启动模式与自定义环境变量）。节点作为唯一写入方将非敏感定义落入节点本地配置，将通过控制面写入的环境变量明文单独保存在受 Layer 1 文件/附件路径守卫保护的节点本机受限密文文件（不经 IM/前端明文回传，同时兼容运维手写节点配置中的环境变量），更新后免重启热生效并扇出全部活跃运行分区，同时触发无 `shell: true` 的零 Token ACP v1 探测（按配置指纹维护缓存与分类故障状态），并对自定义环境变量值执行 Worker/主 Agent 级全出口精确脱敏；编辑、关闭或删除自定义 ACP 引擎不强杀正在运行的既有 Worker；若节点上仍有任意 Agent 将该 `acp:<slug>` 引擎作为 `main_runtime`，节点拒绝删除该引擎并返回受影响助手列表。

#### Scenario: 在线新增或编辑本地自定义 ACP 引擎、密文隔离并免重启生效
- **GIVEN** 目标节点在线且调用方具备节点拥有者权限
- **WHEN** 通过节点管理接口或本地配置新增/编辑一个 `acp:<slug>` 自定义执行引擎（含显示名称、命令、字面参数、可选启动模式与三态环境变量更新补丁）
- **THEN** 节点原子保存非敏感定义与专属环境变量密文、按最新配置指纹失效旧缓存、免重启更新活跃分区的运行目录，并执行零 Token ACP v1 握手探测
- **AND** 返回的能力目录项仅暴露 `env_keys` 键名而不返回明文值；未修改的既有环境变量密文保持不变，置空键被清除
- **AND** 若命令可正常完成 ACP v1 握手且上报模型列表，引擎标记为可用且探测就绪（`ready_for_main = true`）；若握手成功但未上报模型列表，引擎仍标记为可用且 `ready_for_main = true`，并说明默认跟随引擎自身模型；若找不到命令、握手失败、超时或未登录，则标记不可用（`ready_for_main = false`）并在常规快照中保留分类原因与终端登录引导

#### Scenario: 删除或编辑自定义 ACP 引擎不中断在途任务且防止零引擎状态与主引擎引用破坏
- **GIVEN** 某 `acp:<slug>` 引擎已启用且存在正在运行的后台 Worker，或正被节点上某个 Agent 用作 `main_runtime`
- **WHEN** 节点拥有者修改或删除该自定义 ACP 引擎
- **THEN** 若存在任意 Agent 将该引擎配置为 `main_runtime`，或删除会导致节点开放引擎集合为空，节点明确拒绝删除并返回受影响助手或需先启用其他引擎的提示；合法删除后清除其配置与专属密文并从节点开放集合移除
- **AND** 正在运行中的既有 Worker 不被强行中止，继续按原会话完成汇报、接收补充或停止

#### Scenario: 自定义环境变量隔离注入、受 Layer 1 路径守卫保护且全出口精确脱敏
- **GIVEN** 某 `acp:<slug>` 引擎配置了包含敏感值的自定义环境变量
- **WHEN** 同节点任意 Agent 尝试读取或发送该密文文件，或节点探测/分区启动该引擎执行任务时子进程在工具输出、汇报、审批摘要、错误信息或工作历史中回显了该环境变量值
- **THEN** Layer 1 文件与附件路径守卫阻止读取或外发该密文文件；该环境变量仅注入对应目标子进程，不污染节点其他进程或其他执行引擎
- **AND** 该引擎专属精确脱敏器对探测错误摘要、Work 视图明细、持久化历史、汇报/终局唤醒、审批卡摘要与只读观测输出执行脱敏，不暴露明文且不误伤同分区无关 Agent 的常规文本

## ADDED Requirements

### Requirement: 每个主 Agent 可选用 DSH、内置外部 CLI 或本地自定义 ACP v1 引擎作为主运行引擎，并支持零 Token 认证/握手探测、零 DSH 能力检查与随时热切换

每个主 Agent（Global、PA 与 SingleThread）通过 `main_runtime` 声明主运行引擎（`'dsh' | 'codex' | 'claude' | 'antigravity' | 'acp:<slug>'`，缺省为 `'dsh'`）；同一节点允许 DSH、内置外部 CLI 与本地自定义 ACP v1 主 Agent 共存且互不干扰。节点对三家内置外部 CLI 执行零 Token 认证状态探测并在登出时立即清除旧模型缓存，对节点已配置的本地自定义 ACP v1 引擎按 ACP v1 握手探针结果映射主引擎就绪态（握手成功含 `no_models` 时 `ready_for_main = true`；命令缺失、未登录、握手失败/超时分别映射 `not_installed` / `not_logged_in` / `acp_handshake_failed`），确保能力目录准确反映安装与登录就绪态；当 `main_runtime` 为 `'dsh'` 时，双处配置指纹（共享契约与中心服务）均省略该字段以保持与存量节点的 100% 兼容，既有 DSH 能力与行为零退化；当 `main_runtime` 为外部 CLI 或本地自定义 ACP 引擎时，节点直接通过零 DSH 依赖路径返回模型/推理强度目录与配置预览，按引擎自动排除 DSH 专属特性（如 `plugin_management`），并在自定义 ACP 引擎不支持 `session/resume` 或 `session/load` 时自动经由会话上下文重水合保持连续对话，同时允许已创建的 Global、PA 与 SingleThread Agent 随时在 `CLI/ACP ↔ CLI/ACP` 与 `DSH ↔ CLI/ACP` 之间按会话隔离热切换主运行引擎。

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
- **AND** 满足切换条件时，系统等待该 Agent 全部活跃会话空闲、刷齐历史 Work 同步（跨分区切换标记旧 `global_main` 为 `retired` 以便历史 DSH 会话仍可查看原生轨迹），并按 `(agent_id, conversation_id)` 独立生成有界热交接摘要（每会话 ≤ 8 KiB，SingleThread 各私聊/群聊严格隔离绝不串话），随后批量轮换目标分区会话绑定并自动将既有 DSH 专属配置字段规范化为目标引擎合法值
- **AND** 切换前后原有 Agent 身份、IM 群聊/频道关系、未读消息、职责、正式记忆、任务图、外部事件源、共享宿主定时提醒、已授权外部凭据、已挂载动态 MCP 与历史工作记录全部延续保留；磁盘工作区内的 DSH 插件文件在 `DSH → CLI/ACP` 时完整保留不删，日后切回 `CLI/ACP → DSH` 时 `plugin_management` 与既有工作区插件恢复生效（`model_fallbacks`/`approval_mode` 回到干净 DSH 默认值供按需重配），崩溃重启按已持久化 `config.yaml` 幂等收敛

### Requirement: 外部 CLI 与自定义 ACP 主 Agent 通过隔离沙箱版 Dreaming 自动整理正式记忆

开启 Dreaming 能力的外部 CLI 与本地自定义 ACP 主 Agent 在夜间统一调度或手动触发时，由节点宿主在隔离临时沙箱目录内调用对应引擎（使用与主会话隔离的无状态短期调用，对自定义 ACP 复用节点配置的启动参数与脱敏环境变量）执行两阶段记忆整理（提取与整合），严格物理隔离受保护信号与索引文件，经宿主确定性校验通过后原子回写正式记忆目录并通知主会话感知更新，不依赖 DSH 运行时也不污染主会话上下文。

#### Scenario: 触发后台 Dreaming 时隔离复制记忆目录并物理剔除受保护信号与索引文件
- **GIVEN** 一个已启用 Dreaming 的外部 CLI 或自定义 `acp:<slug>` 主 Agent 积累了近期对话账本与正式记忆文件（含 `memory/knowledge/proactivity-signals.md` 与 `memory/_index.md`）
- **WHEN** 到达每日 Dreaming 调度窗口或管理者手动触发 Dreaming
- **THEN** 宿主将允许编辑的 `memory/` 文件复制到临时隔离沙箱目录（`stage/`），物理剔除 `memory/knowledge/proactivity-signals.md`（相对 `memory/` 为 `knowledge/proactivity-signals.md`）与 `memory/_index.md`，并将有界增量对话摘录提供给无状态外部引擎两阶段执行
- **AND** Dreaming 执行全程与主会话进程隔离，不占用或污染主会话上下文，也不启动任何 DSH 子进程

#### Scenario: 沙箱结果经确定性格式与长度校验后原子回写并通知主会话同步
- **GIVEN** 外部引擎在沙箱目录内完成了记忆提取与整合写入
- **WHEN** 宿主对沙箱产物执行确定性校验（校验 `MEMORY.md` UTF-16 长度上限、合法文件名、禁止写入受保护路径与允许目录边界，以及乐观并发版本检查）并通过
- **THEN** 宿主将合法变更原子提交回 Agent 正式 `memory/` 目录，由宿主确定性重新生成 `memory/_index.md`，推进整理游标并向 Work 与 `knowledge.facts` 写入独立 Dreaming 整理回执
- **AND** 下一轮唤醒主 Agent 时通过运行时上下文摘要告知正式记忆已更新，使主 Agent 自然承接新沉淀的长期事实与偏好

#### Scenario: 校验失败经有界自动纠错仍不合规或引擎未登录/限流时安全中止且不污染现有记忆
- **GIVEN** 外部引擎在沙箱内产出了超长 `MEMORY.md`、非法文件名或越界修改，或当前外部引擎处于未登录/限流异常态
- **WHEN** 宿主检测到校验不通过或运行异常
- **THEN** 对格式或长度校验不通过的情况，宿主最多向沙箱引擎发起 2 轮带精确错误原因的纠错；仍不合规则放弃提交并清理临时沙箱目录，原正式 `memory/` 目录与游标保持毫发无损，同时在独立 Dreaming 记录中留下可诊断失败原因
- **AND** 若外部引擎处于未登录或限流异常态，本次 Dreaming 直接中止且不推进游标，待健康态恢复后于下一次调度重试
