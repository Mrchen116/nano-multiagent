# Delta Spec: IM Personal Agent (`docs/specs/im/personal-agent.md`)

> 归属 unit：`feat-995-pa-settings-management`

## ADDED Requirements

### Requirement: PA 查看与管理主人名下电脑日常配置遵守主人来源与节点控制边界

#### Scenario: 查询主人名下电脑列表与单台电脑实时配置
- **WHEN** 可信主 PA 调用节点管理只读查询（`list` 或 `get`）
- **THEN** IM 服务端仅返回当前主人名下未吊销（`revoked_at IS NULL`）的电脑记录，包含与电脑设置页一致的 `status`（`online` / `offline` / `degraded`）、实时连接态 `connected`、版本、最近心跳、最近连接报错、过滤后的非 stale/非删除中助手摘要（`agent_count === agents.length`，且仅在 `presence === 'degraded'` 时附带 `failure_category`）以及只读可用更新状态（不含触发或取消升级能力）
- **AND** `get` 在目标电脑在线且未升级时同步返回紧凑的实时后台执行引擎目录（`source` 统一归一化为 `builtin` / `custom_acp`）、已启用后台引擎列表、已注册模型列表、工具审批模型与自定义 ACP 引擎元数据（仅 `env_keys`，绝不返回环境变量值）；目标电脑离线、升级中或目录读取超时时省略 `runtime_settings` 并明确返回 `runtime_error`（`{ code: "node_offline" | "node_updating" | "timeout" | "runtime_settings_unavailable", message }`），不误报为空

#### Scenario: 按主人原始指令执行节点日常运维修改
- **WHEN** 可信主 PA 携带主人直接发给 PA 的原始消息来源与有效代际，提交节点别名修改（`rename`）、刷新后台执行引擎目录（`refresh_workers`）、更新后台执行引擎或审批模型（`update_runtime_settings`）、新增/编辑自定义 ACP 引擎（`upsert_acp_worker`）或删除自定义 ACP 引擎（`delete_acp_worker`）
- **THEN** IM 服务端在写前与异步返回后复核主 PA 有效绑定、代际、主人直接发给 PA 的合法消息身份溯源（`ownerMessage`，证明消息来自直达 PA 的主人本人而非旁观/他人/代发，不宣称机器语义校验自然语言意图）、PA 已启用 `node_management` 工具以及目标节点归属，复用与 HTTP 设置接口一致的节点校验与 RPC 链路落盘生效，刷新节点能力缓存并回报最新状态及设置页链接
- **AND** `rename` 拒绝空白、含控制字符或超过 80 字符的别名，并在离线节点上允许更新 IM 持久化别名（保留既有连接开关并如实回报节点当前状态）；其余 4 个节点写动作在目标电脑离线或升级中时明确拒绝（`node_offline` / `node_updating`）；清空至零个后台引擎、指定未注册审批模型、删除正被助手用作主运行引擎的自定义 ACP（`acp_worker_in_use_by_main_agent`）或删除最后一个已启用引擎（`cannot_delete_last_enabled_runtime`）时明确拒绝且原配置不变
- **AND** 服务端返回值与错误详情绝不回显 `env_updates` 中的敏感环境变量值

## MODIFIED Requirements

### Requirement: PA 查看与修改主人名下其他独立 Agent 遵守主人来源与既有配置边界

（完整保留既有 `list`/`get`/`update`/`get_role`/`update_role` 与离线/并发/越权保护 Scenarios，并增量补充以下 Scenarios：）

#### Scenario: 返回独立 Agent 生命周期状态并按主人指令启用或停用
- **WHEN** 可信主 PA 查询名下其他独立 Agent（`list` / `get`）后，携带主人原始直接消息来源、`expected_lifecycle_revision` 与目标启用状态提交 `set_enabled`（或在 `observed === 'stop_unconfirmed'` 时提交 `retry_stop: true`）
- **THEN** `list` 返回 `lifecycle_observed`，`get` 返回完整 `lifecycle`（`desired`、`observed`、`revision`、`applied_revision`、`error_code`）
- **AND** IM 服务端在双阶段复核权限后复用既有 `AgentLifecycles.change`（以 `owner_user_id` 作为操作人）持久化变更并下发控制命令（离线电脑亦允许提交并进入待确认态；停用冻结受管执行并中断在途消息），精确区分 `unchanged`（仅非重试且非幂等重放且先前已确认处于目标态）、`applied`（已确认生效）与 `pending_confirmation`（等待电脑确认）；参数冲突（如 `retry_stop: true` 与 `enabled: true`）、版本冲突（`revision_conflict`）、非 `stop_unconfirmed` 误传 `retry_stop`、停止未确认时尝试启用（`stop_not_confirmed`）、目标为 PA 自身/他人 Agent/待删除 Agent 时明确拒绝

#### Scenario: 按主人原始指令验证并重连独立 Global Agent 主引擎
- **WHEN** 可信主 PA 携带主人原始直接消息来源，对主人名下已启用的其他独立 Global Agent 提交 `reconnect`
- **THEN** IM 服务端在按目标 Agent 串行队列、检查/恢复在途配置操作及双阶段复核权限后，按该助手已保存的主引擎配置先向在线且未升级的电脑执行真实回复验证（`node.runtime.verify`）；验证通过即消费一次性票据调用 `agent.runtime.reconnect` 并返回 `status: "reconnected"`（不修改配置、不向模型暴露原始票据）
- **AND** 验证明确失败时拒绝重连并返回 `status: "verification_failed"` 及失败类别（即使传 `force_unverified: true` 也绝不绕过）；仅验证超时或不支持标准验证时（`unsupported` 归一化为 `verification_code: "unsupported"`）拒绝自动重连并返回 `status: "verification_uncertain"`，只有主人明确同意后以新一轮确认消息 ID 与 `force_unverified: true` 重试才允许以未验证例外执行重连；目标正忙（`status: "busy"`, `code: "agent_busy"`）、重连失败（`status: "failed"`, `code: "agent_unavailable" | "runtime_verification_expired" | "recovery_failed"`）、在途配置未完结（`config_operation_pending`）、为 `single_thread`、已停用、电脑离线或升级中（`node_updating`）时明确拒绝且不强行中断当前工作
