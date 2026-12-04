# gateway/global-agent.md (delta for feat-845)

## ADDED Requirements

### Requirement: Global / PA 主 Agent 可按需选择允许的 Worker 运行时与模型，默认省略且越权/不可用明确拒绝

Global / PA 根主 Agent 派发一级后台 Worker（`delegate_worker(action="start")`）时，支持在所属节点已开放且本 Agent 允许的运行时与模型范围内按任务显式指定 `runtime` 与 `model`；工具定义与静态系统提示词保持稳定以维持主会话 Prompt Cache Prefix，动态引擎/模型目录经非前缀运行上下文按需提供；常规任务引导默认不填 `runtime` 与 `model`（沿用默认首选运行时与该引擎的有效默认模型）；任何越权、已被节点关闭、本机不可用或超白名单模型的派发请求均返回固定结构化 JSON 拒绝对象（附当前允许且可用的 `available_workers` 清单），绝不静默降级；配置缩减不中断已在运行中的既有 Worker。

> 既有条款承接说明：本 Requirement 细化并承接 `docs/specs/gateway/global-agent.md` 中 `Scenario: 机器级派工与中断恢复` 的多引擎运行语义——执行引擎由“节点开放集合 × Agent 允许策略 × 本次派发选择”共同确定（未定制时默认沿用节点开放引擎，首选优先 DSH）。

#### Scenario: 常规任务默认省略引擎与模型，自动沿用默认首选与默认模型
- **GIVEN** 某个 Global / PA 主 Agent 允许使用多个执行引擎并存在默认首选引擎
- **WHEN** 用户交办常规任务且未要求特定引擎或模型，主 Agent 调用 `delegate_worker(action="start", label, message)` 省略 `runtime` 与 `model`
- **THEN** 后台 Worker 自动运行在该 Agent 的默认首选引擎及其有效默认模型上（若该引擎配置了收紧模型白名单，始终使用已校验属于白名单的默认模型并透传，绝不击穿白名单）
- **AND** 工具返回、工作视图与 `read_worker` 摘要如实展示该 Worker 的 `runtime` 与解析后的 `model`（可用时）

#### Scenario: 任务契合或用户点名时显式选用已允许引擎且默认不填模型
- **GIVEN** 某个 Global / PA 主 Agent 同时允许使用内置 DSH 与至少一个本机可用的外部 CLI 引擎（Codex / Claude Code / Antigravity）
- **WHEN** 用户明确点名目标引擎或任务明显更契合该引擎，主 Agent 传入 `runtime=<target>` 且未传 `model`
- **THEN** 后台 Worker 在目标引擎上启动，并自动使用该目标引擎的有效默认模型，不擅自切换高价模型
- **AND** 同一 Global / PA 主 Agent 并行或先后派发到不同引擎的多个 Worker 互不干扰，均可在既有统一工作视图与 `read_worker` 中按各自引擎、模型与状态追踪

#### Scenario: 确有需要或用户指定时在允许范围内显式指定模型并持久冻结
- **GIVEN** 某个 Global / PA 主 Agent 允许目标引擎，且请求模型满足以下校验口径：内置 DSH 必须属于节点已注册模型；有非空模型白名单时必须属于白名单；外部 CLI 无白名单且模型探测 `ready` 时必须属于已探测集合；外部 CLI 无白名单且 `model_probe_status` 为 `unavailable` / `unprobed`（无可用列表可核验）时允许透传由目标 CLI 自身校验执行（若为 `cached` 则优先核验缓存或显式覆盖模型）
- **WHEN** 主 Agent 调用 `delegate_worker(action="start", label, message, runtime?, model=<target_model>)`
- **THEN** 内置 DSH Worker 以独立于父级配置 revision 的冻结模型路由（不继承父级 `modelFallbacks`，不受根切换模型 `syncTree` 改写）绑定该模型并在节点重启恢复后保持一致（若原模型随后从节点移除则在恢复时明确报错）；外部 CLI Worker 将该模型透传给对应 CLI 会话执行（Codex `thread/start`、Claude `--model`、Antigravity `session/set_config_option`）

#### Scenario: 越权、节点关闭、超白名单或本机不可用时返回结构化拒绝清单且不强杀既有 Worker
- **GIVEN** 某个 Global / PA 主 Agent 仅被允许使用指定引擎子集、某引擎收紧了模型白名单，或某已勾选引擎随后被节点关闭/在本机卸载不可用
- **WHEN** 主 Agent 尝试派发到未允许/已关闭/不可用的引擎（含默认首选已被节点关闭且省略 `runtime` 的情况）、超出模型白名单或不存在的模型，或在默认首选为 DSH 时附带 `computer_request_ref` 且未指定外部 CLI 引擎
- **THEN** 工具返回固定结构化拒绝 JSON（`{ ok: false, code, message, available_workers }`），不静默改用其他引擎或模型执行
- **AND** 若节点或 Agent 配置随后缩减并移除了某引擎，该 Agent 此前已启动并运行中的对应引擎 Worker 不被强行中止，`delegate_worker(send / stop)` 与 `read_worker` 继续正常工作
