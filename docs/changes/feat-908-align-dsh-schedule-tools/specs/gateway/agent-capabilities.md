# Delta Spec: Gateway Agent Capabilities (`feat-908`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖

> 同 Requirement 下其余未列出 Scenario 保持不变。

#### Scenario: 启用 Cron 能力提供允许的原生调度工具
- **GIVEN** 某 Agent 启用了 Cron Feature 并已将其全部依赖工具保存到 `tool_allowlist`
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集包含 `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`、`schedule_run`、`schedule_history` 六项；合法关闭 Cron 后按最终工具选择提供，用户单独重新启用的工具不因 Feature 关闭而拒用

### Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离

> 同 Requirement 下其余未列出 Scenario 保持不变。

#### Scenario: 开启 Feature 展开完整依赖
- **WHEN** 用户开启 Feature 或创建采用默认 Feature 的 Agent
- **THEN** 交互式回复需要 `send_message`、`skill` 和 `nano-interactive-ui`；插件开发与管理（`plugin_management`，默认开启）需要 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query` 和 `nano-plugin-development`；电脑操作（`computer_use`，普通助手默认关闭、新建个人助手 PA 在节点支持时默认开启）需要 `computer_use` 工具和 `nano-computer-use` Skill；Task 需要 `task_graph` 与 Cron Feature；`skill-creator` 是固定内置指导，不再属于可选 Feature 或 Skill 名单，其实际操作遵守工具权限；Cron 需要 `schedule_create/list/view/edit/run/history`；Heartbeat 需要 `read`。
- **AND** 内置 document 消费不依赖旧 memory 条目工具；主 Agent/普通 child 对正式记忆只读，文件工具不能直接修改正式库。Dreaming 使用自己的受限维护工具集，不暗中开启父业务工具；缺少可运行所需资源须显示不可用，不能假报运行。
- **AND** 默认开启 Task 的初始配置同时开启 Cron；依赖缺失时显式启用动作失败，已关闭 Skill 不冒充可加载。
