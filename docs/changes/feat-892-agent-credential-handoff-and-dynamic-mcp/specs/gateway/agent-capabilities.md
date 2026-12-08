# Delta Spec: Gateway Agent Capabilities (`feat-892`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## ADDED Requirements

### Requirement: PA 与普通 Agent 通用安全凭据交接、动态 MCP 按需挂载与受控 CLI 凭据交付

Gateway SHALL 为 PA 与普通 Agent 根会话提供统一的 `external_credential` 与 `dynamic_mcp` 基础设施能力（不向外部或内部子 Worker 暴露）：
1. **按 `(agentId, targetId, slotId)` 严格隔离与目标绑定**：即使多个普通 Agent 共享同一运行分区，凭据记录、清理栅栏与动态 MCP 挂载均按 `agentId` 隔离，并严格锁定用户确认的目标绑定（MCP 规范化端点/命令、CLI 命令与交付方式、预留 SSH 契约），禁止未绑定目标或跨 Agent 读取；Agent 永久删除时同步卸载动态 MCP 并清除全部凭据槽。
2. **动态按需挂载与卸载官方 MCP**：通过公开 DSH MCP 客户端能力在单个 Agent 作用域内按需连接、探活、挂载与卸载 Streamable HTTP / stdio 官方 MCP，挂载后自动纳入当前 Agent 工具可见集（含配置了 `toolAllowlist` 的场景），同一轮后续模型请求即可直接调用官方原生 `mcp__<server>__*` 工具，撤销或卸载后立即移除。
3. **受控 CLI 凭据交付**：通过 `external_credential(action: "run_cli")` 在单次受控子进程内按声明注入临时环境变量或 `0600` 临时文件（命令退出立即删除），不污染普通 `bash` 环境，且完整经过既有工具审批边界。
4. **精确值防回流脱敏与路径守卫**：节点在所有运行分区启用 Layer 1 凭据库与节点私钥读取守卫，并基于 DSH `tools/post-execute`（早于 spill 落盘，含 PTC 结果与日志）对所有已解析凭据的原文及 URL 编码执行精确子串脱敏；外部事件与无人值守来源对凭据卡片发起、撤销与受控执行默认 fail-closed。

#### Scenario: 动态挂载官方 MCP、隔离同宿主普通 Agent 并在撤销后干净卸载
- **GIVEN** 同一节点上存在 Agent A 与 Agent B（可为同分区的两个普通 Agent 或 PA 与普通 Agent）
- **WHEN** Agent A 经主人确认受保护卡片验证并动态挂载某官方 MCP（如高德官方 MCP）
- **THEN** Agent A 在原对话自动续办并直接调用官方原生 `mcp__*` 工具完成查询，后续对话静默复用
- **AND** Agent B 既看不到该动态挂载的 MCP 工具，也无法访问 Agent A 的凭据槽；Agent A 撤销该凭据后立即卸载对应 MCP 工具

#### Scenario: CLI 受控凭据交付不污染普通 Shell 且回显凭据自动脱敏
- **GIVEN** Agent 已通过统一受保护卡片取得某 CLI 目标的受控凭据
- **WHEN** Agent 执行受控 CLI 命令，且该命令或某已挂载 MCP 工具在正常输出或报错中回显了凭据原文或其 URL 编码形式
- **THEN** 返回给模型上下文及落盘 spill 的内容均已将该凭据替换为脱敏占位
- **AND** 临时凭据文件在命令退出后立即删除，后续无关普通 `bash` 命令无法获取该凭据
