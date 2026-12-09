# gateway/global-agent.md — Delta Spec (`feat-880`)

## MODIFIED Requirements

### Requirement: Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度，默认省略且越权/不可用明确拒绝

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
- **WHEN** 主 Agent 尝试派发到未允许/已关闭/不可用的引擎（含默认首选已被节点关闭且省略 `runtime` 的情况）、超出模型白名单或不存在的模型、或目标模型不支持的 `reasoning_effort`（不再因默认首选为 DSH 而拒绝附带 `computer_request_ref`）
- **THEN** 工具返回固定结构化拒绝 JSON（`{ ok: false, code, message, available_workers }`），不静默改用其他引擎、模型或推理强度执行
- **AND** 若节点或 Agent 配置随后缩减并移除了某引擎，该 Agent 此前已启动并运行中的对应引擎 Worker 不被强行中止，`delegate_worker(send / stop)` 与 `read_worker` 继续正常工作
