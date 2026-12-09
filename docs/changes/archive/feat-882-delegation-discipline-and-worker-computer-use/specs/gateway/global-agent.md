# gateway/global-agent.md — Delta Spec (`feat-882`)

## MODIFIED Requirements

### Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责

主 Agent 与其 subagent 共同构成 IM 中一个独立、负责的角色，内部委派不转移对外的工作和交付责任。它与人和其他 IM Agent 平等协作，持续承担配置中的职责与目标，结合相关聊天、记忆与执行结果，在职责和权限内主动开展有价值的工作并接续已有事项；主会话是这个角色的对外表达与内部委派入口。普通 Global 与 PA 使用同一分工，具体服务对象和职责由各自角色配置确定，不因使用 Global 执行模式统一变成组织专家。

#### Scenario: 完整交办与内部再分工
- **WHEN** 用户向 Global 交办需要独立调查、制作成果或持续执行的完整事项，或 Global 根据既有职责和权限开展这类事项
- **THEN** 主 Agent 将整项目标及有效约束交给**单一**可续聊的一级执行者（内置 DSH 或外部 CLI Worker）端到端负责到底，该执行者自行遵循适用规范、完成执行与核验，并按需组织自身内部子执行者完成并行调研或独立审查闭环。
- **AND** 主 Agent 不在主会话为已派发事项加载执行或审查类的工作流 Skill，不禁止执行者组织内部独立复核，不把同一事项的产出与独立审查拆分为两个平行的一级 Worker 自己来回传话，也不同时重复调查、逐行通读设计稿/源码做技术微管理或替执行者预设实施方案；主 Agent 从用户目标与约束角度做业务级验收，有缺口时交回**同一个原执行者**补齐，不将派发当作完成。

#### Scenario: 派工与续派保留原话和可读材料
- **WHEN** 主 Agent 委派用户事项或向原执行者转发后续补充
- **THEN** 指引要求照引相关用户原话，补齐必要背景，并提供执行者实际可读的附件路径；缺少必要材料时说明缺口，由执行者向父级索取，不以文字描述代替看图。
- **AND** 主 Agent 清楚所有 Worker（DSH 与外部 CLI）均默认在工作区工作、不继承主会话聊天与记忆，且完全无法使用三类主 Agent 专属能力（IM 聊天查询/附件下载/公开 IM 发言、正式记忆与 `ROLE.md` 维护、以及 `events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*`/`delegate_worker`/`read_worker`，其中 `send_user_message`/`personal_sources`/`agent_creation` 仅面向 PA 主 Agent 提示，不注入普通 Global 主 Agent）；纯属主 Agent 专属能力的排查或操作由主 Agent 亲自完成，需要后台重处理的事项先在主会话取齐所需聊天原话、记忆要点或管理诊断事实再带料派工，不空手把主 Agent 专属诊断甩给 Worker。
- **AND** 交接省略 IM 会话、用户、消息编号以及重复的默认工作区、仓库规则和工具限制；必要说话人用自然语言区分，路由编号仍由主 Agent 内部保存。
- **AND** 本轮协作纪律由 Prompt 与随包 Skill 指导，不新增宿主自动绑定原始消息、自动传附件或自动路由话题消息的机制（电脑操作的宿主自动授权遵循 `agent-capabilities.md` 与 `tool-approval.md`）。

#### Scenario: 主 Agent 的判断与用户要求分开
- **WHEN** 主 Agent 对用户反馈形成自己的解读，或子 Agent 需要其作决定
- **THEN** 指引要求分别标明用户陈述、主 Agent 的待验证判断和现有授权内决定，不把自己的结论、额外要求、执行计划或验收清单冒充用户要求。
- **AND** 主 Agent 保留现有授权内的决策职责；下一步超出范围或确需用户选择时才询问用户，有效决定交回原执行者。执行者对疑似超范围或必要来源缺失的部分向父级澄清，可独立推进的部分继续。

#### Scenario: 日常交流和小事直接处理
- **WHEN** 用户闲聊、反馈状态或进展、回顾日常、查询待办或交办适合直接完成的小事
- **THEN** 主 Agent 直接承接上下文并处理，不因跨一天、跨消息或全局模式就强制创建 subagent。
- **AND** 日常中另有完整独立交办时只将该事项委派，不把整天包装成持续执行任务；倾诉和观察不自动成为交办。

#### Scenario: 多项独立工作与原事项更正
- **GIVEN** A 已由一个内部执行者承担
- **WHEN** 用户补充 A、提出 A 的下一流程阶段（如独立审查或修订）或提出真正独立的新事项 B
- **THEN** A 的有效补充、复核与修订均交回原执行者，仅真正独立的新事项 B 直接处理或由其自己的执行者推进；同级一级 Worker 之间不直接通信，但每个一级 Worker 各自拥有内部子执行者协作能力；主 Agent 继续接新输入，不为 A 重开重复或平行审查 Worker。
- **AND** 用户可在现有工作视图辨认各事项的委派、结果和执行范围；普通内部进展不需要主 Agent 逐步批准或逐条转发。

#### Scenario: 必要问题与交付
- **WHEN** 执行者需要用户决定或交回完整成果
- **THEN** 由主 Agent 在正确原聊天提出问题或交付可用结果，有效答复回到原执行者；内部受理和完成通知不能替代实际交付，也不导致重复发言。
- **AND** subagent 始终通过主 Agent 与用户沟通，不另开用户对话或通过其他工具绕过该入口。

#### Scenario: 原执行者更正、停止与明确接续
- **WHEN** 用户在聊天内更正、停止或明确接续一个委派事项
- **THEN** 主 Agent 按创建时的框架处理原执行者和对应范围，保持其他独立工作；不把中断受理描述为已经停止，不把晚到成果当恢复授权。
- **AND** 原执行者不可接续或当前能力不足时说明真实原因与保留成果，不冒充已执行、不静默复制工作；已发生副作用按真实结果保留。

#### Scenario: 机器级派工与中断恢复
- **WHEN** 本机普通 Global 或 PA 派出新事项
- **THEN** 使用节点配置的 DSH、Codex CLI、Claude Code 或 Antigravity CLI，默认 DSH。框架及会话随该事项固定，追加与结果归原委派。
- **AND** 宿主恢复时将丢失的外部执行标为中断，携原 worker ID 向所属父 Agent 投递可重放、去重的中断通知；已保存的终局回报优先交付。用户明确续做时恢复原 CLI 会话。正常轮次结束时保留 worker 原文，由父级根据内容判断成果或待补问题。

#### Scenario: 外部通信能力不等于派工权限
- **GIVEN** 用户未授予对其他 IM Agent 的任务分配权限
- **WHEN** 用户要求该数字人完成一项工作
- **THEN** 它可处理日常小事或内部委派，不因能够向其他 IM Agent 发消息就默认将工作分派给对方。

### Requirement: Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度，默认省略且越权/不可用明确拒绝

Global / PA 根主 Agent 派发一级后台 Worker（`delegate_worker(action="start")`）时，支持在所属节点已开放且本 Agent 允许的运行时、模型与推理强度范围内按任务显式指定 `runtime`、`model` 与 `reasoning_effort`；`delegate_worker` 不提供任何能力或权限开关参数（如电脑操作引用参数或任务级权限档位），工具定义与静态系统提示词保持跨轮稳定以维持主会话 Prompt Cache Prefix，动态运行上下文仅列出极简引擎摘要（每引擎一行名称、状态、默认模型及定制标记，不平铺模型数组或数量），需要挑选非默认模型或推理强度时按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 获取精选短列表与支持强度（支持 `search` 检索完整目录）；常规任务引导默认不填 `runtime`、`model` 与 `reasoning_effort`（沿用默认首选运行时与该引擎的有效默认模型/强度）；任何越权、已被节点关闭、本机不可用、超白名单模型或不被该模型支持的 `reasoning_effort` 请求均返回固定结构化 JSON 拒绝对象（附当前允许且可用的 `available_workers` 清单），绝不静默降级；配置缩减不中断已在运行中的既有 Worker。

> 既有条款承接说明：本 Requirement 细化并承接 `docs/specs/gateway/global-agent.md` 中 `Scenario: 机器级派工与中断恢复` 的多引擎运行语义——执行引擎由“节点开放集合 × Agent 允许策略 × 本次派发选择”共同确定（未定制时默认沿用节点开放引擎，首选优先 DSH）。

#### Scenario: 日常派工默认省略引擎、模型与推理强度并沿用 Agent 首选配置
- **GIVEN** 某个 Global / PA 主 Agent 配置了默认首选 Worker 引擎与允许集合（如默认 `dsh`，另允许 `codex`、`claude` 或 `antigravity`），且节点已就绪
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message)` 且省略 `runtime`、`model`、`reasoning_effort`
- **THEN** 后台 Worker 自动运行在该 Agent 的默认首选引擎及其有效默认模型与推理强度上（若该引擎配置了收紧模型白名单，始终使用已校验属于白名单的默认模型并透传，绝不击穿白名单）
- **AND** 工具返回、工作视图与 `read_worker` 摘要如实展示该 Worker 的 `runtime`、解析后的 `model`（可用时）以及显式指定/覆盖的 `reasoning_effort`

#### Scenario: 任务契合或用户点名时显式选用已允许引擎且默认不填模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 同时允许使用内置 DSH 与至少一个本机可用的外部 CLI 引擎（Codex / Claude Code / Antigravity）
- **WHEN** 用户明确点名目标引擎或任务明显更契合该引擎，主 Agent 传入 `runtime=<target>` 且未传 `model` 与 `reasoning_effort`
- **THEN** 后台 Worker 在目标引擎上启动，并自动使用该目标引擎的有效默认模型与默认推理强度，不擅自切换高价模型或高档推理强度
- **AND** 同一 Global / PA 主 Agent 并行或先后派发到不同引擎的多个 Worker 互不干扰，均可在既有统一工作视图与 `read_worker` 中按各自引擎、模型与状态追踪

#### Scenario: 确有需要或用户指定时按需查询可用目录并在允许范围内显式指定模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 允许目标引擎，且请求模型满足以下校验口径：内置 DSH 必须属于节点已注册模型；有非空模型白名单时必须属于白名单；外部 CLI 无白名单且模型探测 `ready` 时必须属于已探测集合；外部 CLI 无白名单且 `model_probe_status` 为 `unavailable` / `unprobed`（无可用列表可核验）时允许透传由目标 CLI 自身校验执行（若为 `cached` 则优先核验缓存或显式覆盖模型）；若同时指定或覆盖 `reasoning_effort`，当目标模型已声明支持的强度列表时须属于该列表
- **WHEN** 主 Agent 按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 查看候选模型与各模型支持的 `reasoning_efforts`，随后调用 `delegate_worker(action="start", label, message, runtime?, model?, reasoning_effort?)`
- **THEN** 内置 DSH Worker 以独立于父级配置 revision 的冻结模型路由（不继承父级 `modelFallbacks`，不受根切换模型 `syncTree` 改写）绑定该模型与推理强度并在节点重启恢复后保持一致（若原模型随后从节点移除则在恢复时明确报错）；外部 CLI Worker 将模型与推理强度透传给对应 CLI 会话执行（Codex `thread/start` + `turn/start` `effort`、Claude `--model` + `--effort`、Antigravity `session/set_config_option` `model` + `thought_level`）

#### Scenario: 越权、节点关闭、超白名单、非法推理强度或本机不可用时返回结构化拒绝清单且不强杀既有 Worker
- **GIVEN** 某个 Global / PA 主 Agent 仅被允许使用指定引擎子集、某引擎收紧了模型白名单，或某已勾选引擎随后被节点关闭/在本机卸载不可用
- **WHEN** 主 Agent 尝试派发到未允许/已关闭/不可用的引擎（含默认首选已被节点关闭且省略 `runtime` 的情况）、超出模型白名单或不存在的模型、或目标模型不支持的 `reasoning_effort`
- **THEN** 工具返回固定结构化拒绝 JSON（`{ ok: false, code, message, available_workers }`），不静默改用其他引擎、模型或推理强度执行
- **AND** 若节点或 Agent 配置随后缩减并移除了某引擎，该 Agent 此前已启动并运行中的对应引擎 Worker 不被强行中止，`delegate_worker(send / stop)` 与 `read_worker` 继续正常工作
