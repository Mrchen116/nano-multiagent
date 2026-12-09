# Delta Spec: Gateway Agent Capabilities (`feat-892`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: 全局主 Agent 保留默认工具并具备固定基础能力

#### Scenario: 新建全局 Agent 时保留正常执行能力
- **WHEN** 用户新建全局 Agent
- **THEN** 除读取收件箱、查阅聊天、显式发言、委派、Worker 只读观测及通用凭据/动态 MCP 的固定基础工具外，仍默认拥有现有创建流程提供的工具
- **AND** 不因选择全局模式变成只能统筹、不能正常查询或执行的空工具 Agent

#### Scenario: 固定基础工具与可配置工具区分
- **GIVEN** 用户创建或编辑 Global（含 PA）或 `single_thread` 主 Agent
- **WHEN** 查看和调整工具配置
- **THEN** `external_credential` 与 `dynamic_mcp` 作为全部根主会话（Global / PA 与 `single_thread`）的固定基础设施工具不可关闭，且对所有子 Agent 与 Worker 不可见
- **AND** Global 继续固定 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`send_message`、`download_attachment`、`delegate_worker`、`read_worker`（Personal Global 另外固定 `personal_sources` 与 `send_user_message`），Global / PA 根主 Agent 运行时隐藏原生 `subagent`、`list_agents` 与 `interrupt_agent`；其他工具继续按默认选择及依赖规则配置，`single_thread` 和子 Agent 仍不继承 Global 根会话专属协调固定项

### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖

本条的静态工具选择规则适用于 `single_thread` 及 Global／PA 主会话的可配置工具；Global／PA 普通内部执行者遵循本 area 的分层工作能力条目，不套用主会话的普通工具名单。主 Agent 启用 `plugin_manager` 时，不与既有工具名冲突的已启用 workspace 自建工具按本 area 的“Agent 可在 workspace 自助安装原生工具”有限并入有效集合；不扩大业务工具或子任务的数据权限。当前根 Agent 已授权动态挂载的官方 MCP 工具自动并入该根 Agent 的有效工具集（卸载即移出），不扩大其他 Agent、子 Agent 或 Worker 的工具权限。默认上下文机制（`dsh-agent-context` 插件）启用时，所有 Agent（含子 Agent）固定保留 `notes/history/new_context/get_context_remaining` 四个仅管理当前执行会话的工具；停用该插件即从运行时撤销其注册并从 `fixed_tools` 与能力目录移除。根主 Agent 的有效集为配置集合、对应角色固定基础项（含全模式根固定项 `external_credential` 与 `dynamic_mcp`）及当前根 Agent 已授权动态 MCP 工具的并集；其他工具（含 `cordis_inspect_list` 与 `cordis_inspect_query`）仍按配置限制，能力特性联动规则不变。固定项及创建默认值以本 area 的“全局主 Agent 保留默认工具并具备固定基础能力”为准；子工具继续既有继承和角色限制，不因主工具固定或根动态 MCP 挂载而扩大数据权限。

Feature 关闭不额外否决已选择工具，插件开发与管理、任务图、记忆、Skill 管理和定时工具均遵守同一规则。工具自己的操作、授权与必要服务保留；Feature 专属指导、主动注入、后台复盘或自动续跑不随单工具启用。

Gateway 为上述主会话构建可配置工具集时，以该 Agent 配置的 `tool_allowlist` 为静态白名单单一来源（升级前未显式记录 `plugin_management` 且包含 `plugin_manager` 的存量配置按承接规则隐式包含 `cordis_inspect_list` 与 `cordis_inspect_query`）：除已启用上下文插件的四个内部工具、全模式根固定项 `external_credential`/`dynamic_mcp`、当前根 Agent 已授权动态挂载的官方 MCP 工具以及启用 `plugin_manager` 时的已启用 workspace 自建工具增量外，非空时 Agent 静态业务工具集**恰为**有效选中的这些（列表外的默认工具不提供，即默认文件/web/只读自省工具均可被用户禁用）；**显式为空时该 Agent 没有可选业务工具，但启用中的上下文内部工具、根固定基础设施工具 `external_credential`/`dynamic_mcp` 及已授权动态挂载的官方 MCP 工具仍可用**。会话执行层按同一有效集强制：名单外工具调用（含模型未按声明自由发挥的调用）被拒且不产生副作用，调用方收到含工具名与「未在本会话启用」语义的错误结果。能力特性启用时，完整 `requires` 中的工具经界面依赖展开已落在该 Agent 的 `tool_allowlist` 里，Gateway 不在运行时另行注入——业务工具集按配置侧存储的 `tool_allowlist` 兑现；四个上下文内部工具按插件启停状态挂载或卸载，预览、下发和实际执行保持一致。

#### Scenario: 用户禁用某默认工具后该工具不再提供
- **GIVEN** 某 Agent 的合法 `tool_allowlist` 被设为不含某默认工具的非空显式集，且没有开启的 Feature 需要该工具
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集不含被禁的默认工具（下发给模型的工具列表里没有它）

#### Scenario: 显式空名单拒绝业务工具但保留上下文内部操作与根基础设施工具
- **GIVEN** single_thread Agent 的 `tool_allowlist` 显式为空，所有依赖业务工具的 Feature 均关闭
- **WHEN** 用户与该 Agent 会话，模型尝试调用可选业务工具
- **THEN** 可选业务工具不执行，用户在会话中看到含工具名与未启用语义的明确反馈
- **AND** 已启用的上下文机制仍可调用四个内部工具（停用后它们也不可调用）；根固定工具 `external_credential` / `dynamic_mcp` 与当前根 Agent 已授权动态挂载的官方 MCP 工具仍可用

#### Scenario: 显式工具白名单不被默认集合自动扩宽
- **GIVEN** single_thread PA agent 已持久化显式记录了 `features.plugin_management` 的合法非空 `tool_allowlist`
- **WHEN** Gateway 为该 agent 创建新 session
- **THEN** session 的静态业务工具只启用该白名单列出的工具；除已启用上下文插件的四个内部工具、根固定工具 `external_credential`/`dynamic_mcp` 及当前根 Agent 已授权动态挂载的官方 MCP 工具外，仅在启用 `plugin_manager` 时按当前已启用 workspace 插件集合增加不冲突的自建工具名
- **AND** 若白名单不含 `skill`、`apply_patch` 或 `cordis_inspect_list`，session 不启用未列出的对应工具

#### Scenario: 启用 Cron 能力提供允许的原生调度工具
- **GIVEN** 某 Agent 启用了 Cron Feature 并已将其全部依赖工具保存到 `tool_allowlist`
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集包含 schedule_create/list/update/delete/run/history 六项；合法关闭 Cron 后按最终工具选择提供，用户单独重新启用的工具不因 Feature 关闭而拒用

#### Scenario: Gateway 上报能力时标记 skill 默认开启
- **WHEN** Gateway 向 IM 上报当前节点可配置工具
- **THEN** 工具列表包含 `skill`、`cordis_inspect_list` 与 `cordis_inspect_query`
- **AND** 上述工具的 `default_on` 均为 true

#### Scenario: Auto 关闭不阻断会话内部上下文管理
- **GIVEN** 当前 Agent 启用了默认上下文机制，自动审批关闭
- **WHEN** 普通、Global、Personal 或子 Agent 保存笔记、恢复历史、查询预算或请求换窗
- **THEN** 仅作用当前执行会话的四工具无需额外审批即可执行，明确的底层拒绝仍保留
- **AND** 其他业务工具继续遵守原审批、选择与发送重验规则；恢复内容不生成新的授权

#### Scenario: 动态挂载的官方 MCP 工具自动并入当前根 Agent 有效工具集且不外泄给子 Agent
- **GIVEN** 某主 Agent 配置了显式 `tool_allowlist`（含空名单或非空名单）
- **WHEN** 该根 Agent 通过宿主按需挂载一个已授权官方 MCP 服务
- **THEN** 该 MCP 暴露的原生工具立即可被当前根 Agent 调用，无需手工将其加入静态 `tool_allowlist`
- **AND** 同节点上的其他 Agent、以及该 Agent 派出的任何子 Agent、Worker 或嵌套子会话均不会自动获得该动态 MCP 工具或其服务端指令；卸载后该工具立即从当前根 Agent 有效工具集移除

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
