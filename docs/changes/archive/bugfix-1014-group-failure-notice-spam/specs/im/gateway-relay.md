# Delta Spec: IM - Gateway Relay (`docs/specs/im/gateway-relay.md`)

## MODIFIED Requirements

### Requirement: 全局 Agent 运行健康态与入站处理失败结构化系统提示及重试

IM 持久化维护每个全局 Agent（以及配置为外部 CLI 主运行引擎的 SingleThread Agent）的当前运行健康态（`healthy` / `degraded`、故障分类——含外部 CLI 专属分类 `cli_auth_required` 与 `cli_rate_limited`、连续失败次数、最近失败时间及仅管理者可见的模型名、轮次与受限脱敏详情），并在健康态变化时随 `agent.status_changed` 实时推送给有权限的客户端。当全局 Agent 上报入站中继处理失败时，IM 不再把发送方原消息的 `delivery_status` 倒退标为 `failed`（包括因去重或静默规则未落盘系统提示的场景），并按以下规则收敛对应会话（含原话题）中的 `system_notice.kind = "agent_processing_failed"` 持久化系统提示：

1. **非寻址群聊旁听、旁观中继与失败防环回流自身静默**：对于群聊中未显式寻址到该 Agent 的普通主时间线消息（非私聊、非 `@mention`、非引用回复该 Agent、非针对该 Agent 的交互卡片回复、非群话题寻址），以及 PA 旁观者（`delivery = "observer"`）、`context_only` 中继或失败防环回流消息自身（`failure_bounce = true` / `system_notice.kind = "agent_processing_failed"`），IM 仍推进 `agent_health = degraded` 与中继终态，但**不**在会话中插入 `agent_processing_failed` 系统提示，也不触发反向回流。
2. **单轮多中继合并**：同一失败轮次（相同 `turn_id` 与当前 `health_epoch`）在同一 `(conversation_id, thread_root_id, failed_agent_id)` 作用域内结算多条寻址中继时，IM 至多持久化 **1 条** `agent_processing_failed` 系统提示，并将其重试锚点（`source_message_id` / `relay_task_id`）收敛至该轮最新一条寻址消息（若同轮同时存在真人 `sender_type = "user"` 与 Agent 寻址消息，优先保留最新真人寻址消息为重试锚点；已触发过重试的提示不再被迟到同轮回执覆盖锚点）。
3. **Agent 发起消息每健康周期上限**：当另一 Agent 发出的寻址消息触发降级 Agent 失败时，IM 在当前 `(conversation_id, failed_agent_id, health_epoch)` 内至多插入 **1 条**公开 `agent_processing_failed` 系统提示（与 `agent_failure_bounces` 防风暴口径一致）；同一未恢复故障期内尚未收到回流的其他不同发信 Agent 仍可获得至多一次单向脱敏防环回流（路由与 `source_message_id` 精确匹配该发信 Agent 本次失败消息所在主时间线或话题，不混入无关话题历史），且绝不再次投递给故障方 Agent。
4. **真人显式寻址即时反馈**：真人发出的显式寻址消息（私聊、`@mention`、引用回复、交互回复或群话题）在每个独立失败轮次均保留即时系统提示与单条重试锚点，不施加时间窗口或消息条数冷却抑制。

IM 向 Agent 发送消息接口的返回体在目标对端 Agent 当前离线或处于 `degraded` 态时附带即时状态字段。IM 为失败方 Agent 的管理者提供幂等 `retry-processing` 端点，校验管理者归属后在不新建重复用户/对端气泡的前提下重投原入站请求，并随重试执行结果原地更新原系统提示的状态（`retrying` → `recovered` / `failed`）。所有面向非管理者人类及跨 Agent 的响应与事件均在服务端剥离模型名、轮次与技术详情。

#### Scenario: 全局 Agent 处理失败生成持久系统提示且不倒退标红原消息
- **GIVEN** 人类或 Agent A 在会话中发出一条已落盘且寻址到全局 Agent B 的消息并中继给 B
- **WHEN** B 所在节点上报 `agent.health.report(degraded)` 及该中继的 `node.delivery_receipt(failed)`
- **THEN** 原消息保持 `completed` 而不变为 `failed`
- **AND** 该会话幂等新增一条 `agent_processing_failed` 系统提示，Owner 可见完整分类/模型/脱敏详情与重试能力，非 Owner 仅见脱敏分类且不可重试
- **AND** 若发送方为另一 Agent A，IM 在本轮未恢复故障周期内仅向 A 单向投递一次脱敏提示，绝不再中继给 B

#### Scenario: 群聊非寻址普通消息、旁观中继与失败防环回流自身失败不刷屏且不标红原消息
- **GIVEN** 全局模式 Agent B 位于群聊 G 且处于模型不可用状态（或团队多 Agent 共享不可用上游模型）
- **WHEN** 群成员发送未寻址到 B 的普通群消息、B/PA 以旁观（`delivery = "observer"`）或 `context_only` 中继接收该消息，或另一 Agent 在处理 `failure_bounce` 失败通知自身时也遭遇模型失败，随后节点上报 `node.delivery_receipt(failed)`
- **THEN** IM 将对应 Agent 的 `agent_health` 更新为 `degraded` 并推送 `agent.status_changed`
- **AND** 会话不新增任何 `agent_processing_failed` 系统提示，不触发反向回流，且原消息保持 `completed` 不倒退标为 `failed`

#### Scenario: 同一失败轮次在同会话同话题的多条寻址中继合并为一条提示并锚定最新消息
- **GIVEN** 全局模式 Agent B 的同一次失败轮次 `turn_id` 结算了群聊 G 同一主时间线（或同一话题）内的多条寻址消息 M1（较早）与 M2（较晚）
- **WHEN** 节点先后上报 M1 与 M2 的 `node.delivery_receipt(failed, turn_id)`（无论到达顺序）
- **THEN** 该作用域内仅存在 **1 条** `agent_processing_failed` 系统提示，在尚未触发重试（`retry_count = 0`）的前提下其重试锚点收敛至较晚的寻址消息 M2（若同轮混有真人与 Agent 消息则真人优先），M1 与 M2 均保持 `completed`
- **AND** 同轮跨不同话题或不同会话的寻址消息仍各自独立至多生成 1 条提示

#### Scenario: Agent 发起的消息在同一健康周期内每会话至多生成一条公开失败提示
- **GIVEN** 全局模式 Agent B 处于持续 `degraded` 状态（`health_epoch = E`）
- **WHEN** Agent A（以及另一位于主时间线或不同话题的 Agent C）在周期 E 内多次向群聊 G 或私聊中的 B 发送寻址消息并在多个轮次失败
- **THEN** 会话在周期 E 内仅生成 **1 条**公开 `agent_processing_failed` 系统提示；Agent A 仅首次收到脱敏回流，尚未回流的 Agent C 亦可获本周期至多一次脱敏回流（携带 Agent C 本次失败消息的 `source_message_id` 与所属话题/主时间线上下文，不串入原通知所在其他话题历史），所有原消息保持 `completed`
- **AND** B 恢复 `healthy` 后再次故障进入新周期 `E'` 时，允许在 `E'` 内重新生成 1 条新的提示

#### Scenario: 真人显式寻址在新失败轮次保留即时提示且无冷却吞没
- **GIVEN** 群聊 G 中已存在全局模式 Agent B 上一失败轮次的 `agent_processing_failed` 系统提示
- **WHEN** 真人用户在新的轮次再次显式 `@B`（或私聊、引用回复、交互回复、话题跟进）且该新轮次失败
- **THEN** IM 不因时间或消息条数冷却吞没该次反馈，立即为新轮次生成 1 条指向本次真人消息的系统提示供管理者重试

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
