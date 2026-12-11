# im/gateway-relay.md (delta for feat-928)

## MODIFIED Requirements

### Requirement: 全局 Agent 运行健康态与入站处理失败结构化系统提示及重试

IM 持久化维护每个全局 Agent（以及配置为外部 CLI 主运行引擎的 SingleThread Agent）的当前运行健康态（`healthy` / `degraded`、故障分类——含外部 CLI 专属分类 `cli_auth_required` 与 `cli_rate_limited`、连续失败次数、最近失败时间及仅管理者可见的模型名、轮次与受限脱敏详情），并在健康态变化时随 `agent.status_changed` 实时推送给有权限的客户端。当全局 Agent 上报入站中继处理失败时，IM 不再把发送方原消息的 `delivery_status` 倒退标为 `failed`，而是在对应会话（含原话题）幂等落入一条 `system_notice.kind = "agent_processing_failed"` 的持久化系统提示；若原消息由另一 Agent 发出，IM 在当前未恢复故障期内至多向原发送方 Agent 单向回流一次脱敏后的该系统提示，且绝不再次投递给故障方 Agent。IM 向 Agent 发送消息接口的返回体在目标对端 Agent 当前离线或处于 `degraded` 态时附带即时状态字段。IM 为失败方 Agent 的管理者提供幂等 `retry-processing` 端点，校验管理者归属后在不新建重复用户/对端气泡的前提下重投原入站请求，并随重试执行结果原地更新原系统提示的状态（`retrying` → `recovered` / `failed`）。所有面向非管理者人类及跨 Agent 的响应与事件均在服务端剥离模型名、轮次与技术详情。

#### Scenario: 全局 Agent 处理失败生成持久系统提示且不倒退标红原消息
- **GIVEN** 人类或 Agent A 在会话中发出一条已落盘消息并中继给全局 Agent B
- **WHEN** B 所在节点上报 `agent.health.report(degraded)` 及该中继的 `node.delivery_receipt(failed)`
- **THEN** 原消息保持 `completed` 而不变为 `failed`
- **AND** 该会话幂等新增一条 `agent_processing_failed` 系统提示，Owner 可见完整分类/模型/脱敏详情与重试能力，非 Owner 仅见脱敏分类且不可重试
- **AND** 若发送方为另一 Agent A，IM 在本轮未恢复故障周期内仅向 A 单向投递一次脱敏提示，绝不再中继给 B

#### Scenario: 管理者幂等重试失败的入站处理并在成功后原地收敛
- **GIVEN** 会话中存在一条 `retry_state = "failed"` 的 `agent_processing_failed` 系统提示
- **WHEN** 失败方 Agent 的管理者调用 `retry-processing`
- **THEN** 提示原地更新为 `retrying` 并向目标节点下发携带原消息的独立重试中继，重复调用不产生第二个并发中继
- **AND** 重试中继回报 `completed` 后，原提示原地更新为 `recovered`；非管理者调用返回 403

#### Scenario: 外部 CLI 主 Agent（含 Global、PA 与外部 CLI SingleThread）未登录或订阅限流上报专属分类并支持恢复收敛
- **GIVEN** 某个主运行引擎为 `codex`、`claude` 或 `antigravity` 的 Global、PA 或 SingleThread Agent 在本机遭遇认证失效或订阅配额触顶
- **WHEN** 节点识别并经 `agent.health.report` 上报 `cli_auth_required` 或 `cli_rate_limited`（附经脱敏的诊断详情）
- **THEN** IM 持久化该 Agent 的 `degraded` 健康态与专属故障分类并经 `agent.status_changed` 推送至有权限客户端（非管理者视角仍剥离模型名与技术细节）
- **AND** 当用户修复终端登录、限流解除后再次交互成功，或管理者热切换至其他可用主运行引擎成功完成处理时，节点上报 `healthy`，IM 实时收敛健康态并推送恢复事件
