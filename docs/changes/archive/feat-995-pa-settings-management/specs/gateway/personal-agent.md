# Delta Spec: Gateway Personal Agent (`docs/specs/gateway/personal-agent.md`)

> 归属 unit：`feat-995-pa-settings-management`

## ADDED Requirements

### Requirement: 主 PA 通过成体系工具与专属 Skill 承接节点日常运维及独立助手启停/重连

#### Scenario: 主 PA 独占 `node_management` 与扩展后的 `agent_management`（DSH 与外部 CLI 一致）
- **WHEN** 绑定主 PA 以 DSH 主引擎或外部 CLI 主引擎运行
- **THEN** 主 PA 根会话常驻可见 `node_management` 与扩展后的 `agent_management`（静态参数 schema，保持 Prompt Cache 前缀稳定），并可按需读取 PA 专属内置 Skill `nano-node-management` 与 `nano-agent-management`
- **AND** 宿主自动为 `node_management` 与 `agent_management` 还原 `source_message_id` 短消息引用，为慢控制 RPC（重连验证、刷新引擎目录、保存自定义 ACP 与在线节点详情探测）按请求扩展 Relay 确认超时以接收真实结构化结果；写操作断线回执不确定时返回 `status: "unknown"` 并引导先只读复查再决定是否重试；主机轨迹/日志对 `acp_worker.env_updates[*].value` 脱敏不落明文
- **AND** 普通 Global/SingleThread Agent、内部子 Agent 与话题直交 Worker 均不可见也不可调用 `node_management`、`agent_management` 及对应 PA 专属 Skill；主人在 PA 设置页关闭对应工具后，宿主与服务端均拒绝调用，历史上下文中的 Skill 正文无法绕过

#### Scenario: 后台与外部事件全动作硬拦截、交互只读免逐次审与写操作来源溯源
- **WHEN** 主 PA 处于外部事件唤醒轮次（`external_event`）或无人值守后台轮次（`schedule` / `heartbeat` / `proactive_review` / `proactive_nightly`），并尝试调用 `node_management` 或 `agent_management` 的任一动作（含只读查询与写操作）
- **THEN** DSH 审批层与外部 CLI 安全网关均直接 fail-closed 拒绝，不向后台或外部事件轮次暴露主人私有电脑与助手配置
- **WHEN** 主 PA 在正常主人交互轮次响应主人明确提出的管理查询，或为执行主人明确管理操作进行必需定位/前置查询（`list` / `get` / `get_role`），或执行写动作
- **THEN** 交互轮次只读查询快速放行，不增加逐步请示或逐次只读审批；所有写动作排除在 `alwaysAllowTools` 之外，须携带主人直接发给 PA 的 `source_message_id`（跨轮确认重试如 `force_unverified: true` 须使用主人新确认消息 ID），由服务端核验消息身份与渠道溯源（注意该校验证明消息来自直达 PA 的主人本人，不替代语义授权的行为遵守）
- **AND** 模型上下文（工具 description 与专属 Skill）明确约束只读仅服务于主人当前明确管理查询或必需前置定位，严禁主动巡检或在旁观/非主人对话中查私有配置；仅在纯主人私域会话披露节点报错与助手 `degraded`/`failure_category`；对首版不支持的高影响操作（节点在线重启升级、删除或迁移 Agent、修改 PA 自身、密码与 API 密钥、团队安全与远程访问设备）明确说明边界并给出设置页链接
