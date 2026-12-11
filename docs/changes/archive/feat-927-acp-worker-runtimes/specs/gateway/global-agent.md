# gateway/global-agent.md (delta for feat-927)

## MODIFIED Requirements

### Requirement: Global / PA 主 Agent 可统一只读观测名下全部一级 Worker 且克制读取

Global / PA 主 Agent 通过固定只读工具 `read_worker` 统一查看自己派发出的全部一级 Worker（覆盖内置 DSH、Codex CLI、Claude Code、Antigravity CLI 与节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），按“列表（`list`）→ 轻量摘要（`summary`）→ 对话/活动深读（`read`）”分层按需获取状态与历史；外部 CLI Worker 的过程历史独立于 Work 同步确认本地持久化，DSH Worker 直接只读其原生会话日志，均不唤醒或打扰目标 Worker、不触发人工审批、也不将 Worker 输出升级为真人授权。

#### Scenario: 统一列出与轻量摘要查看跨运行时一级 Worker
- **GIVEN** 某个 Global / PA 主 Agent 先后派发了 DSH 与外部 CLI 运行时（含本地自定义 ACP v1 引擎 `acp:<slug>`）的多个一级 Worker（含进行中与已结束状态）
- **WHEN** 主 Agent 调用 `read_worker(action="list")`（可选按活跃/终态筛选与分页）或对指定 Worker 调用 `read_worker(action="summary", worker_id=...)`
- **THEN** 列表按最近更新优先返回跨全部运行时的稳定 `worker_id`、任务标题、运行时（含自定义 ACP 引擎的 `runtime_display_name` 快照，可用时）、当前状态、已执行轮次、已结算累计 Token 用量（可用时）与时间信息，无匹配时返回明确空列表而非报错
- **AND** 轻量摘要返回状态、运行时、已执行轮次、已结算累计 Token 用量（可用时，部分轮次缺失时显式标记）、时间、最近若干条单行关键活动摘要及有界最近汇报或错误摘要，并对自定义环境变量敏感值保持脱敏；不向目标 Worker 发消息、不打断运行中任务、也不唤醒已空闲 Worker
- **AND** 一级 Worker（DSH 与全部外部 CLI）每轮结束向主 Agent 发送终局唤醒通知时，顺带附带该 Worker 的已执行轮次与已结算累计 Token 摘要（可用时），不改变原有消息来源语义且无需主 Agent 额外查询 `read_worker`；永久删除 Agent 清理原生会话时不将任何非 `dsh` 外部 Worker 的会话 ID 误作 DSH 原生会话删除

#### Scenario: 按需深读对话或活动记录并支持分页、单条续读与脱敏
- **GIVEN** 某个 Worker 存在多轮对话、较长回复或多步工具执行记录
- **WHEN** 主 Agent 调用 `read_worker(action="read", worker_id=...)` 查看对话（默认 `view="messages"`）或执行活动（`view="activity"`）
- **THEN** `messages` 仅呈现父级交办/追问、Worker 回复/汇报及系统状态或拦截通知，过滤常规工具调用噪声；`activity` 额外呈现紧凑的工具调用步骤摘要、状态与受预算约束的结果
- **AND** 单次返回遵守总字符与单条长度预算，页内按时间正序排列，仅在仍有更早历史时返回 `next_cursor`；被截断条目附 `item_id` 与 `next_text_offset` 支持定向单条续读
- **AND** 返回内容对常见凭据/密钥及该自定义 ACP 引擎的敏感环境变量值做脱敏处理并标记，不返回内联图片原始二进制数据

#### Scenario: 正常派发、进度答复与正常交付时克制读取
- **GIVEN** 主 Agent 派发了一个或多个后台 Worker
- **WHEN** Worker 正在后台正常执行、用户仅询问整体进度、或 Worker 已交回清晰完整的终局结果
- **THEN** 主 Agent 派发后遵循既有异步唤醒规则结束轮次或处理其他事项，不反复调用 `read_worker` 轮询进展
- **AND** 回答常规进度询问优先使用 `summary`，不直接展开完整 `activity` 轨迹；收到清晰完整终局回报后不习惯性重读详细轨迹，仅在失败排查、缺口核实或重启/压缩恢复时按需定向读取

#### Scenario: 经历 Work 同步确认、服务重启或主上下文压缩后仍可读取
- **GIVEN** 主 Agent 曾派发 DSH 或外部 CLI Worker（含本地自定义 ACP v1 引擎），且其 Work 记录已完成向 IM 同步确认、节点服务已重启或主 Agent 上下文已执行压缩
- **WHEN** 主 Agent 再次通过 `read_worker` 列出或读取该 Worker
- **THEN** 原 Worker 的元信息（含 `runtime_display_name` 快照）、最近汇报/报错与持久化历史记录仍可稳定读出，不因 Work 同步确认、服务重启或主上下文压缩丢失

#### Scenario: 严格遵守归属、角色隔离与免审批非授权边界
- **WHEN** 主 Agent 尝试读取其他 Agent 名下或不存在的 `worker_id`，或任何子 Agent 尝试调用 `read_worker`
- **THEN** 请求被明确拒绝且不泄露其他 Agent 的任务标题、状态或内容；子 Agent 工具面不暴露 `read_worker`
- **AND** 主 Agent 读取自己名下 Worker 直接免人工审批执行；读出的工具输出、外部内容或 Worker 自述不自动升级为新的真人授权

### Requirement: Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度，默认省略且越权/不可用明确拒绝

Global / PA 根主 Agent 派发一级后台 Worker（`delegate_worker(action="start")`）时，支持在所属节点已开放且本 Agent 允许的运行时（含内置 DSH、Codex、Claude Code、Antigravity 与本地自定义 ACP v1 引擎 `acp:<slug>`）、模型与推理强度范围内按任务显式指定 `runtime`、`model` 与 `reasoning_effort`；`delegate_worker` 不提供任何能力或权限开关参数，静态工具定义（`runtime` 为 `string`）与静态系统提示词保持跨轮及跨自定义 ACP 增删稳定以维持主会话 Prompt Cache Prefix；动态运行上下文仅列出极简引擎摘要（包含自定义 ACP 引擎显示名称及不可用引擎的脱敏真实原因，且当允许集合含任意自定义 ACP 引擎或存在不可用引擎时即便仅 1 项也输出，不平铺模型数组或数量），需要挑选非默认模型或推理强度时按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 获取精选短列表与支持强度（含 `display_name`，支持 `search` 检索完整目录）；常规任务引导默认不填 `runtime`、`model` 与 `reasoning_effort`；任何越权、已被节点关闭、本机不可用、超白名单模型或不被该模型支持的 `reasoning_effort` 请求均返回固定结构化 JSON 拒绝对象（附含 `display_name` 的 `available_workers` 清单），绝不静默降级；配置缩减不中断已在运行中的既有 Worker。

> 既有条款承接说明：本 Requirement 细化并承接 `docs/specs/gateway/global-agent.md` 中 `Scenario: 机器级派工与中断恢复` 的多引擎运行语义——执行引擎由“节点开放集合 × Agent 允许策略 × 本次派发选择”共同确定（未定制时默认沿用节点开放引擎，首选优先 DSH）。

#### Scenario: 日常派工默认省略引擎、模型与推理强度并沿用 Agent 首选配置
- **GIVEN** 某个 Global / PA 主 Agent 配置了默认首选 Worker 引擎与允许集合（可含 `dsh`、内置外部 CLI 或节点已启用的 `acp:<slug>`），且节点已就绪
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message)` 且省略 `runtime`、`model`、`reasoning_effort`
- **THEN** 后台 Worker 自动运行在该 Agent 的默认首选引擎及其有效默认模型与推理强度上（若该引擎配置了收紧模型白名单，始终使用已校验属于白名单的默认模型并透传，绝不击穿白名单）
- **AND** 工具返回、工作视图与 `read_worker` 摘要如实展示该 Worker 的 `runtime`（含 `runtime_display_name` 快照）、解析后的 `model`（可用时）以及显式指定/覆盖的 `reasoning_effort`

#### Scenario: 任务契合或用户点名时显式选用已允许引擎（含本地自定义 ACP 引擎）且默认不填模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 同时允许使用内置引擎或至少一个本机可用的外部 CLI / 本地自定义 ACP v1 引擎（`acp:<slug>`）
- **WHEN** 用户明确点名目标引擎（含按自定义显示名称点名）或任务明显更契合该引擎，主 Agent 传入 `runtime=<target>` 且未传 `model` 与 `reasoning_effort`
- **THEN** 后台 Worker 在目标引擎上启动（自定义 ACP 引擎未配置启动模式时沿用其默认模式，显式配置合法模式时按配置切换、非法模式时明确报错），并自动使用该目标引擎的有效默认模型与默认推理强度，不擅自切换高价模型或高档推理强度
- **AND** 同一 Global / PA 主 Agent 并行或先后派发到不同引擎的多个 Worker 互不干扰，均可在既有统一工作视图与 `read_worker` 中按各自引擎、显示名称、模型与状态追踪
- **AND** 节点重启导致运行中自定义 ACP Worker 中断并由用户明确续做时，目标引擎支持 `session/resume` 则恢复原会话继续推进；不支持 `session/resume` 或恢复失败时返回明确错误交回父 Agent，绝不静默新建空白会话冒充原会话

#### Scenario: 确有需要或用户指定时按需查询可用目录并在允许范围内显式指定模型与推理强度
- **GIVEN** 某个 Global / PA 主 Agent 允许目标引擎，且请求模型满足以下校验口径：内置 DSH 必须属于节点已注册模型；有非空模型白名单时必须属于白名单；外部 CLI（含自定义 ACP 引擎）无白名单且模型探测 `ready` 时必须属于已探测集合；无白名单且 `model_probe_status` 为 `unavailable` / `unprobed`（含 ACP 握手成功但未上报模型列表）时允许透传由目标 CLI 自身校验执行（若为 `cached` 则优先核验缓存或显式覆盖模型）；若同时指定或覆盖 `reasoning_effort`，当目标模型已声明支持的强度列表时须属于该列表
- **WHEN** 主 Agent 按需调用 `delegate_worker(action="list_runtimes", runtime?, search?)` 查看候选模型与各模型支持的 `reasoning_efforts`，随后调用 `delegate_worker(action="start", label, message, runtime?, model?, reasoning_effort?)`
- **THEN** 内置 DSH Worker 以独立于父级配置 revision 的冻结模型路由（不继承父级 `modelFallbacks`，不受根切换模型 `syncTree` 改写）绑定该模型与推理强度并在节点重启恢复后保持一致（若原模型随后从节点移除则在恢复时明确报错）；外部 CLI Worker 将模型与推理强度透传给对应 CLI 会话执行（Codex `thread/start` + `turn/start` `effort`、Claude `--model` + `--effort`、Antigravity 与本地自定义 ACP v1 引擎 `session/set_config_option`）

#### Scenario: 越权、节点关闭、超白名单、非法推理强度或本机不可用时返回结构化拒绝清单且不强杀既有 Worker
- **GIVEN** 某个 Global / PA 主 Agent 仅被允许使用指定引擎子集、某引擎收紧了模型白名单，或某已勾选引擎随后被节点关闭/在本机卸载/未登录不可用
- **WHEN** 主 Agent 尝试派发到未允许/已关闭/不可用的引擎（含默认首选已被节点关闭且省略 `runtime` 的情况）、超出模型白名单或不存在的模型、或目标模型不支持的 `reasoning_effort`
- **THEN** 工具返回固定结构化拒绝 JSON（`{ ok: false, code, message, available_workers }`），不静默改用其他引擎、模型或推理强度执行
- **AND** 若节点或 Agent 配置随后缩减并移除了某引擎（含编辑或删除本地自定义 ACP 引擎），该 Agent 此前已启动并运行中的对应引擎 Worker 不被强行中止，`delegate_worker(send / stop)` 与 `read_worker` 继续正常工作
