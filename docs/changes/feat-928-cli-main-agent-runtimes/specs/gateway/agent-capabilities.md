# gateway/agent-capabilities.md (delta for feat-928)

## ADDED Requirements

### Requirement: 每个主 Agent 可选用 DSH 或本机外部 CLI 作为主运行引擎，并支持零 Token 认证探测、零 DSH 能力检查与随时热切换

每个主 Agent（Global、PA 与 SingleThread）通过 `main_runtime` 声明主运行引擎（`'dsh' | 'codex' | 'claude' | 'antigravity'`，缺省为 `'dsh'`）；同一节点允许 DSH 与多个外部 CLI 主 Agent 共存且互不干扰。节点对三家外部 CLI 执行零 Token 认证状态探测并在登出时立即清除旧模型缓存，确保能力目录准确反映安装与登录就绪态；当 `main_runtime` 为 `'dsh'` 时，双处配置指纹（共享契约与中心服务）均省略该字段以保持与存量节点的 100% 兼容，既有 DSH 能力与行为零退化；当 `main_runtime` 为外部 CLI 时，节点直接通过零 DSH 依赖路径返回模型/推理强度目录与配置预览，按引擎自动排除 DSH 专属特性（如 `plugin_management`），并允许已创建的 Global、PA 与 SingleThread Agent 随时在 `CLI ↔ CLI` 与 `DSH ↔ CLI` 之间按会话隔离热切换主运行引擎。

#### Scenario: 零 API 节点按纯 Node 路径完成三家 CLI 认证探测并返回配置目录且不启动 DSH
- **GIVEN** 节点未配置任何 LLM API 服务商（`llm.providers` 为空），本机已安装并登录至少一个受支持的外部 CLI（或存在已登出的旧缓存 CLI）
- **WHEN** 节点启动、收到刷新请求，或 IM/客户端向该节点请求 `configuration.catalog`、`configuration.preview`、`configuration.selection` 或 `model.setup(action="status")`
- **THEN** 节点通过零 Token 认证探针（`codex login status`、`claude auth status`、`agy login --status`，严禁 `shell: true`）在信任模型缓存前核验各 CLI 认证态；一旦某 CLI 已登出则立即清除其旧模型缓存并标为 `ready_for_main = false`（`unready_reason = "not_logged_in"`）
- **AND** 节点在纯 Node 宿主内直接返回受支持的主运行引擎就绪目录、已发现模型/推理强度与零 DSH 静态内置 API 服务商目录，不拉起任何 DSH 子进程；未配置 LLM API 时 `'dsh'` 标为 `unready_reason = "no_llm_api"`，不阻塞已就绪外部 CLI 的创建与编辑

#### Scenario: 为 Global、PA 与 SingleThread 选择外部 CLI 主运行引擎并按统一口径校验模型与推理强度
- **GIVEN** 节点本机存在至少一个 `ready_for_main = true` 的外部 CLI 主运行引擎
- **WHEN** 管理者为 Global、PA 或 SingleThread 创建或更新 Agent，指定 `main_runtime` 为该外部 CLI，并留空 `default_model`（跟随 CLI 默认）或指定具体模型与推理强度
- **THEN** 当目标引擎 `model_probe_status` 为 `ready` 或 `cached` 时，非空 `default_model` 必须命中已探测模型目录且 `reasoning_effort` 须属于该模型声明支持的强度列表；当 `model_probe_status` 为 `unavailable` 或 `unprobed`（仅模型列表发现失败但 CLI 已就绪）时，允许留空或显式透传模型 ID 交由目标 CLI 校验执行
- **AND** `capabilities` 校验自动按 `main_runtime !== "dsh"` 排除 `dshOnly` 特性（`plugin_management`）并认可外部 CLI 原生 `read`/`skill` 对 `heartbeat` 与 `intelligent_ui` 的满足关系，不依赖节点是否配置 LLM API，也不改变同节点上其他 DSH Agent 的任何配置或行为

#### Scenario: 外部 CLI 主 Agent 清晰禁用 DSH 专属能力且 DSH 主 Agent 双指纹与高级能力零退化
- **GIVEN** 节点上同时运行一个 `main_runtime = "dsh"` 主 Agent 与一个外部 CLI 主 Agent
- **WHEN** 显式提交针对外部 CLI 的 DSH 专属配置项，或系统生成配置目录与指纹回执
- **THEN** 若创建或更新外部 CLI 主 Agent 时显式指定非空 `model_fallbacks`、非空 `approval_mode` 或 `features.plugin_management = true`，服务端与节点明确返回 `422 unsupported_for_main_runtime` 拒绝，绝不静默忽略；外部 CLI 不启用工作区 DSH/Cordis 插件、DSH Workflow/PTC 与消息点历史分叉
- **AND** `main_runtime = "dsh"` 主 Agent 在共享契约（`agentConfigurationFingerprint`）与中心服务（`candidateFingerprint`）两处均省略 `main_runtime` 键，历史配置回执指纹 100% 兼容，所有 DSH 原生高级能力保持零退化

#### Scenario: 已创建 Agent（含 SingleThread 多会话）在 CLI ↔ CLI 与 DSH ↔ CLI 之间随时热切换并保护活跃 DSH 专属任务
- **GIVEN** 一个已创建的 Global、PA 或参与多个私聊/群聊的 SingleThread Agent 已有历史聊天、未读收件箱、`ROLE.md`、`MEMORY.md`、TaskGraph、Cron 安排、受管凭据、已挂载动态 MCP 与历史工作记录
- **WHEN** 管理者在配置中将该 Agent 的 `main_runtime` 在 `CLI ↔ CLI` 或 `DSH ↔ CLI` 之间切换并应用配置
- **THEN** 若当前从 `dsh` 切出且该 Agent 仍有运行中的 DSH 专属后台子 Agent 或 Workflow，节点明确拒绝本次切换并提示待结束的活跃任务，原配置与运行态不变
- **AND** 满足切换条件时，系统等待该 Agent 全部活跃会话空闲、刷齐历史 Work 同步（跨分区切换标记旧 `global_main` 为 `retired` 以便历史 DSH 会话仍可查看原生轨迹），并按 `(agent_id, conversation_id)` 独立生成有界热交接摘要（每会话 ≤ 8 KiB，SingleThread 各私聊/群聊严格隔离绝不串话），随后批量轮换目标分区会话绑定并自动将既有 DSH 专属配置字段规范化为目标引擎合法值
- **AND** 切换前后原有 Agent 身份、IM 群聊/频道关系、未读消息、职责、正式记忆、任务图、外部事件源、共享宿主定时提醒、已授权外部凭据、已挂载动态 MCP 与历史工作记录全部延续保留；磁盘工作区内的 DSH 插件文件在 `DSH → CLI` 时完整保留不删，日后切回 `CLI → DSH` 时 `plugin_management` 与既有工作区插件恢复生效（`model_fallbacks`/`approval_mode` 回到干净 DSH 默认值供按需重配），崩溃重启按已持久化 `config.yaml` 幂等收敛

### Requirement: 外部 CLI 主 Agent 通过隔离沙箱版 Dreaming 自动整理正式记忆

开启 Dreaming 能力的外部 CLI 主 Agent 在夜间统一调度或手动触发时，由节点宿主在隔离临时沙箱目录内调用对应外部 CLI（使用与主会话隔离的无状态短期调用）执行两阶段记忆整理（提取与整合），严格物理隔离受保护信号与索引文件，经宿主确定性校验通过后原子回写正式记忆目录并通知主会话感知更新，不依赖 DSH 运行时也不污染主会话上下文。

#### Scenario: 触发后台 Dreaming 时隔离复制记忆目录并物理剔除受保护信号与索引文件
- **GIVEN** 一个已启用 Dreaming 的外部 CLI 主 Agent 积累了近期对话账本与正式记忆文件（含 `memory/knowledge/proactivity-signals.md` 与 `memory/_index.md`）
- **WHEN** 到达每日 Dreaming 调度窗口或管理者手动触发 Dreaming
- **THEN** 宿主将允许编辑的 `memory/` 文件复制到临时隔离沙箱目录（`stage/`），物理剔除 `memory/knowledge/proactivity-signals.md`（相对 `memory/` 为 `knowledge/proactivity-signals.md`）与 `memory/_index.md`，并将有界增量对话摘录提供给无状态外部 CLI 两阶段执行
- **AND** Dreaming 执行全程与主会话进程隔离，不占用或污染主会话上下文，也不启动任何 DSH 子进程

#### Scenario: 沙箱结果经确定性格式与长度校验后原子回写并通知主会话同步
- **GIVEN** 外部 CLI 在沙箱目录内完成了记忆提取与整合写入
- **WHEN** 宿主对沙箱产物执行确定性校验（校验 `MEMORY.md` UTF-16 长度上限、合法文件名、禁止写入受保护路径与允许目录边界，以及乐观并发版本检查）并通过
- **THEN** 宿主将合法变更原子提交回 Agent 正式 `memory/` 目录，由宿主确定性重新生成 `memory/_index.md`，推进整理游标并向 Work 与 `knowledge.facts` 写入独立 Dreaming 整理回执
- **AND** 下一轮唤醒主 Agent 时通过运行时上下文摘要告知正式记忆已更新，使主 Agent 自然承接新沉淀的长期事实与偏好

#### Scenario: 校验失败经有界自动纠错仍不合规或引擎未登录/限流时安全中止且不污染现有记忆
- **GIVEN** 外部 CLI 在沙箱内产出了超长 `MEMORY.md`、非法文件名或越界修改，或当前外部 CLI 处于未登录/限流异常态
- **WHEN** 宿主检测到校验不通过或运行异常
- **THEN** 对格式或长度校验不通过的情况，宿主最多向沙箱 CLI 发起 2 轮带精确错误原因的纠错；仍不合规则放弃提交并清理临时沙箱目录，原正式 `memory/` 目录与游标保持毫发无损，同时在独立 Dreaming 记录中留下可诊断失败原因
- **AND** 若外部 CLI 处于未登录或限流异常态，本次 Dreaming 直接中止且不推进游标，待健康态恢复后于下一次调度重试
