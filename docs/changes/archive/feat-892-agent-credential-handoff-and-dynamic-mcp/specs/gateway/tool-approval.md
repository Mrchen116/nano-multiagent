# Delta Spec: Gateway Tool Approval (`feat-892`)

> 目标契约: `docs/specs/gateway/tool-approval.md`

## ADDED Requirements

### Requirement: 通用凭据交接与动态 MCP 工具遵循来源隔离、独立 fail-closed 与续办交互审批边界

Gateway 对 `external_credential`、`dynamic_mcp` 与动态挂载的 `mcp__*` 工具执行以下审批规则：
1. 只读状态查询（`external_credential(status)`、`dynamic_mcp(list)`）直接放行；真人私聊直接触发的 `external_credential(request)` 允许直接发起受保护卡片（由真人在卡片上显式核对目标并提交完成授权）。
2. `external_credential` 与 `dynamic_mcp` SHALL NOT 因 `alwaysAllowTools` 被静默放行；变更或执行动作（`clear`、`run_cli`、`mount`、`unmount`）及动态挂载的 `mcp__*` 工具继续遵循既有 Auto 审核或显式人工审批策略。
3. 外部事件（`external_event`）、定时任务（`schedule`）、心跳（`heartbeat`）及其他无人值守来源对 `external_credential(request | clear | run_cli)` 与 `dynamic_mcp(mount | unmount)` 实施独立 fail-closed 拒绝，**不受 `unattendedFallback: 'allow'` 影响**。
4. 经活态核验属于主人合法授权的 `single_thread` 凭据续办轮，在工具审批路由中按有人值守交互会话处理并保留原主人请求上下文，避免在关闭 Auto 时被误判为无人值守而直接拒绝。

#### Scenario: 外部事件与无人值守来源独立 fail-closed 拒绝凭据与动态挂载操作
- **GIVEN** 某 Agent 即使配置了 `unattendedFallback: 'allow'` 或包含 `alwaysAllowTools`
- **WHEN** 外部事件、定时任务或心跳轮尝试调用 `external_credential(request | clear | run_cli)` 或 `dynamic_mcp(mount | unmount)`
- **THEN** 宿主直接 fail-closed 拒绝，不发起凭据卡片、不挂载/卸载 MCP、也不执行受控 CLI

#### Scenario: `single_thread` 凭据续办轮保留交互审批路由而不被误拒
- **GIVEN** 一个关闭 Auto 审批的普通 `single_thread` Agent，主人在私聊卡片完成高德 MCP 凭据验证并触发自动续办
- **WHEN** 续办轮调用刚挂载的高德原生 MCP 工具或受控 CLI 命令
- **THEN** 该调用按有人值守交互路由进入正常审批流程（而非按无人值守被静默拒绝），且保留原主人请求作为审核依据
