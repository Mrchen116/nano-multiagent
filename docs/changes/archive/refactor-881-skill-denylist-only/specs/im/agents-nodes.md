# IM Agents and Nodes Delta

> 目标文件: `docs/specs/im/agents-nodes.md`

## MODIFIED Requirements

### Requirement: PA 产品说明书 skill 可默认启用和关闭

Gateway 当前版本提供产品说明书 skill 时，IM 把它作为普通全局 skill 呈现在 Agent 配置中。新建 Agent 默认不禁用产品说明书；已有 Agent 的 Skill 禁用名单保持权威，资源刷新不改写选择。

#### Scenario: 新建 Agent 默认选中产品说明书

- **WHEN** 用户在在线节点下新建 PA Agent 并查看 skill 选择
- **THEN** 产品说明书出现在全局 skill 列表中并默认选中

#### Scenario: 已有显式选择不因升级改变

- **GIVEN** 某 Agent 已在禁用名单中关闭产品说明书
- **WHEN** Gateway 升级、刷新内置资源并重新连接 IM
- **THEN** 该 Agent 原有禁用选择保持不变，产品说明书显示为未选中

#### Scenario: 用户关闭或重新开启产品说明书

- **WHEN** 用户在 Agent 配置中取消或重新选中产品说明书并成功保存
- **THEN** 该 Agent 后续新回复分别不再使用或恢复使用产品说明书

### Requirement: node.register 首见 agent 时以上报种子值落库，且不伪造创建恢复凭据（bugfix-404-M2 / bugfix-467）

IM 处理 `node.register` 时,对帧中**首次出现**(无既有 profile)的 agent,以帧内种子值落库: `workspace_root` 与 `workspace_is_default` 分别只取 `agent_workspaces` 与 `agent_workspace_is_default` 的 Gateway 声明；旧帧缺失任一值时保存为未知(`null`)，绝不从 IM 的 home 或 Agent ID 推导路径。skills / tool_allowlist 取 `agent_skills` / `agent_tool_allowlist` 上报值，且 Skill 选择模式仅接受 `explicit_denylist`：若帧内携带 `explicit_allowlist` / `default_discovery`，或省略 `agent_skills_selection_modes` 却携带非空 `agent_skills`，IM 必须拒绝该注册（防止旧节点白名单被静默反转为禁用名单）；仅当帧未携带 `agent_skills` 或为空数组且省略 mode 时按 `explicit_denylist` + 空列表落库。已存在 profile 的用户配置保持不被注册改写；仅尚未知的 workspace root/provenance 可由后续 Gateway 声明补全。帧可选的 `agent_create_operations` 仅在该 agent 首见、值对应 IM 已保留的同一 node/agent 创建 operation 时写入待认领标记；它不改变普通注册的语义，也不凭自身创建或重开恢复资格。

#### Scenario: 首见 agent 用上报值落库

- **GIVEN** IM 中无 agent X 的 profile
- **WHEN** 收到 `node.register`,`agent_workspaces["X"]` 为非默认绝对路径 P, `agent_skills["X"]` 为禁用技能列表 S、`agent_skills_selection_modes["X"]` 为 `explicit_denylist`, `agent_tool_allowlist["X"]` 为工具列表 T
- **THEN** agent X 的 profile 落库 workspace_root=P、skills=S、skills_selection_mode=`explicit_denylist`、tool_allowlist=T, `GET /im/v1/agents` 广播 P 且 `workspace_is_default=false`

#### Scenario: 已确认的 profile 不被重注册改写

- **GIVEN** agent X 的 profile 已存在、其 workspace root/provenance 已由 Gateway 确认(含用户特意清空的 skills / tool_allowlist)
- **WHEN** 再次收到 `node.register`(无论帧内上报何值)
- **THEN** profile 的 workspace_root / skills / tool_allowlist 均保持既有值

#### Scenario: 注册声明与固定工作模式冲突

- **GIVEN** Agent 已有创建时确定的工作模式
- **WHEN** Gateway 注册声明与其冲突
- **THEN** 注册返回明确的冲突原因，原工作模式保持，失败的连接不被登记为在线
- **AND** 修正声明后可以正常注册

#### Scenario: 旧帧未声明 workspace 时保持未知

- **GIVEN** IM 中无 agent Y 的 profile
- **WHEN** 收到不含 `agent_workspaces` / `agent_skills` / `agent_tool_allowlist` 字段的 `node.register`
- **THEN** agent Y 的 `workspace_root` 与 `workspace_is_default` 均为 `null`,skills / tool_allowlist 落库为空且 `skills_selection_mode` 为 `explicit_denylist`

#### Scenario: 拒绝旧模式或省略模式却携带非空技能列表的注册种子

- **GIVEN** 某节点在 `node.register` 帧中上报了 `explicit_allowlist` / `default_discovery`，或省略了 `agent_skills_selection_modes` 却携带非空 `agent_skills`
- **WHEN** IM 校验该 `node.register` 帧
- **THEN** IM 拒绝本次注册并返回明确校验错误，不将该非空技能列表静默按 `explicit_denylist` 落库

### Requirement: 配置 API 表达 Skill 禁用名单与旧选择模式

Agent profile 的公开配置、创建默认值与保存结果统一表达单一 Skill 禁用名单语义（`skills_selection_mode=explicit_denylist`）：`skills` 保存禁用名称，空列表表示默认启用全部已发现 Skill；勾选代表启用，单项或分组编辑保存取消项。Web、iOS、配置创建 API 与 PA 聊天创建（`agent_creation`）均默认初始化为空禁用名单。系统不再接受或兼容 `explicit_allowlist`、`default_discovery` 及在线 `skills/migrate` 迁移接口：HTTP 配置与预览入口收到旧模式或携带非空 `skills`/`skill_ids` 却省略模式时返回 `422` 校验错误；非 HTTP RPC 与持久化存储读取遇到未迁移的旧模式或缺失模式时返回明确校验错误，绝不静默反转。

#### Scenario: 显式空选择在配置页和后续回复中一致

- **GIVEN** 用户在 Agent 配置页显式取消所有 Skill 并保存成功
- **WHEN** 用户重新打开配置页或在既有聊天开始下一轮回复
- **THEN** 配置页显示保存时所有候选均未选择；之后新增名称默认启用
- **AND** 新回复不重新启用已保存的禁用名称

#### Scenario: 保存后聊天候选立即采用新选择

- **GIVEN** 用户已在既有聊天打开过 SlashPicker，浏览器仍缓存旧 Skill 候选
- **WHEN** 用户在 Agent 配置页成功禁用部分或全部当前 Skill 后立即回到该聊天
- **THEN** SlashPicker 重新解析候选，不在缓存有效期内继续显示已禁用 Skill

#### Scenario: 全入口默认初始化为空禁用名单并拒绝历史旧模式

- **WHEN** 用户通过 Web、iOS、配置创建 API 或 PA 聊天 `agent_creation` 创建独立 Agent（未显式禁用 Skill）；或外部调用方提交 `explicit_allowlist` / `default_discovery`，或在携带非空 `skills` / `skill_ids` 时省略 `skills_selection_mode`
- **THEN** 新建 Agent 均以空禁用名单（`explicit_denylist` + `[]`）落库并应用到节点，此后新增 Skill 默认可用
- **AND** HTTP 配置与预览入口拒绝上述非法模式请求并返回 `422`，非 HTTP RPC 与存储读取边界显式报错，已下线的在线 `skills/migrate` 接口不再暴露
