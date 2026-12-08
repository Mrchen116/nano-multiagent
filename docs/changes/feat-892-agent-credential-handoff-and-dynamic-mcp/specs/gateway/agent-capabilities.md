# Delta Spec: Gateway Agent Capabilities (`feat-892`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: 全局主 Agent 保留默认工具并具备固定基础能力

（说明：在既有 Global 固定基础工具之上，将通用凭据与动态 MCP 基础设施工具 `external_credential` 与 `dynamic_mcp` 同时纳入 Global / PA 与 `single_thread` 根主会话的固定基础能力，所有子 Agent 与 Worker 均不继承。）

#### Scenario: 固定基础工具与可配置工具区分
- **GIVEN** 用户创建或编辑 Global（含 PA）或 `single_thread` 主 Agent
- **WHEN** 查看和调整工具配置
- **THEN** `external_credential` 与 `dynamic_mcp` 作为全部根主会话的固定基础设施工具保持可用且对所有子 Agent 与 Worker 不可见
- **AND** Global 既有固定基础工具（`inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`send_message`、`download_attachment`、`delegate_worker`、`read_worker` 及 PA 专属 `personal_sources`、`send_user_message`）与隐藏规则保持不变，`single_thread` 仍不继承 Global 专属协调工具

### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖

（说明：在既有静态 `tool_allowlist`、上下文四工具与 `plugin_manager` 工作区自建工具增量之外，当前根 Agent 已授权动态挂载的官方 MCP 工具自动并入该根 Agent 的有效工具集，不扩大其他 Agent、子 Agent 或 Worker 的工具权限。）

#### Scenario: 动态挂载的官方 MCP 工具自动并入当前根 Agent 有效工具集且不外泄给子 Agent
- **GIVEN** 某主 Agent 配置了显式 `tool_allowlist`（含空名单或非空名单）
- **WHEN** 该根 Agent 通过宿主按需挂载一个已授权官方 MCP 服务
- **THEN** 该 MCP 暴露的原生工具立即可被当前根 Agent 调用，无需手工将其加入静态 `tool_allowlist`
- **AND** 同节点上的其他 Agent、以及该 Agent 派出的任何子 Agent 或外部 CLI Worker 均不会自动获得该动态 MCP 工具；卸载后该工具立即从当前根 Agent 有效工具集移除

## ADDED Requirements

### Requirement: PA 与普通 Agent 通用安全凭据交接、动态 MCP 按需挂载与受控 CLI 凭据交付

Gateway SHALL 为 PA 与普通 Agent 根会话提供统一的通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付能力（不向外部或内部子 Worker 暴露）：
1. **按 Agent 与目标严格隔离**：即使多个普通 Agent 共享同一运行宿主，凭据存储、清理栅栏与动态 MCP 挂载均按 Agent 严格隔离，并锁定用户确认的不可变目标绑定（MCP 规范化端点/命令、CLI 命令与固定脚本前缀、预留 SSH 契约），禁止未绑定目标或跨 Agent 使用；Agent 永久删除时同步卸载动态 MCP 并清除全部凭据。
2. **动态按需挂载、跨重启复用与干净卸载**：按单个 Agent 作用域按需连接、无落盘探活、热挂载与卸载 Streamable HTTP / stdio 官方 MCP；校验失败不保存凭据；验通后可在当前对话与后续新会话/节点重启后静默复用，撤销或卸载后立即移除。
3. **受控 CLI 凭据交付**：通过单次受控命令执行按声明注入临时环境变量或私有临时文件（命令退出立即删除），禁止裸绑定通用解释器/Shell 绕过目标限制，且不污染普通 `bash` 环境。
4. **全出口精确值防回流脱敏与路径守卫**：节点在所有运行分区阻止通过常规文件/附件读取凭据库与节点私钥，并对所有已解析凭据的原文及 URL 编码在工具正常返回、错误消息、展示卡片、溢出存储与代码执行输出中执行精确脱敏。
5. **外部通道安全引导**：PA 在飞书/微信等外部通道遇到缺凭据任务时，不在外部通道索要明文，而是引导用户经不携密链接回到 Crewden 主人私聊填写同一受保护卡片，验通后自动续办回发原外部会话。

#### Scenario: 动态挂载官方 MCP、隔离同宿主普通 Agent、重启静默复用并在撤销后干净卸载
- **GIVEN** 同一节点上存在 Agent A 与 Agent B（可为同宿主的两个普通 Agent 或 PA 与普通 Agent）
- **WHEN** Agent A 经主人确认受保护卡片验证并动态挂载某官方 MCP（如高德官方 MCP）
- **THEN** Agent A 在原对话自动续办并直接调用官方原生工具完成查询，在后续对话或节点重启后可静默复用而无需重新弹卡
- **AND** Agent B 及任何子 Agent/Worker 均看不到该动态挂载的 MCP 工具、也无法访问 Agent A 的凭据；Agent A 撤销该凭据后立即卸载对应 MCP 工具

#### Scenario: CLI 受控凭据交付不污染普通 Shell 且全出口回显凭据自动脱敏
- **GIVEN** Agent 已通过统一受保护卡片取得某受控 CLI 目标的凭据
- **WHEN** Agent 执行该受控 CLI 命令，且该命令或某已挂载 MCP 工具在正常输出、错误消息或长输出中回显了凭据原文或其 URL 编码形式
- **THEN** 返回给模型上下文、聊天工具展示卡片与持久化溢出记录的内容均已将该凭据替换为脱敏占位
- **AND** 临时凭据文件在命令退出后立即删除，后续无关普通 `bash` 命令无法获取该凭据
