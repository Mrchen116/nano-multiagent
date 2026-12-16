# Delta Spec: Gateway Personal Agent (`docs/specs/gateway/personal-agent.md`)

> 归属 unit：`feat-995-pa-settings-management`

## ADDED Requirements

### Requirement: 主 PA 通过成体系工具与专属 Skill 承接节点日常运维及独立助手启停/重连

#### Scenario: 主 PA 独占 `node_management` 与扩展后的 `agent_management`（DSH 与外部 CLI 一致）
- **WHEN** 绑定主 PA 以 DSH 主引擎或外部 CLI 主引擎运行
- **THEN** 主 PA 根会话常驻可见 `node_management` 与扩展后的 `agent_management`（静态参数 schema，保持 Prompt Cache 前缀稳定），并可按需读取 PA 专属内置 Skill `nano-node-management` 与 `nano-agent-management`
- **AND** 宿主自动为 `node_management` 与 `agent_management` 还原 `source_message_id` 短消息引用，为慢控制 RPC（重连验证、刷新引擎目录、保存自定义 ACP 与在线节点详情探测）按请求扩展 Relay 确认超时以接收真实结构化结果；写操作断线回执不确定时返回 `status: "unknown"` 并引导先只读复查再决定是否重试；主机轨迹/日志对 `acp_worker.env_updates[*].value` 脱敏不落明文
- **AND** 普通 Global/SingleThread Agent、内部子 Agent 与话题直交 Worker 均不可见也不可调用 `node_management`、`agent_management` 及对应 PA 专属 Skill；主人在 PA 设置页关闭对应工具后，宿主与服务端均拒绝调用，历史上下文中的 Skill 正文无法绕过

#### Scenario: 只读快速放行与写操作来源/外部事件硬拦截
- **WHEN** 主 PA 在正常主人对话轮次执行只读查询（`node_management(list/get)`、`agent_management(list/get/get_role)`），或在外部事件唤醒轮次（`external_event`）、非主人对话或无主人直接指令来源时尝试触发任意节点/助手写动作
- **THEN** 只读查询免审放行（DSH 侧，外部 CLI 保持外部事件全动作拦截）；所有写动作在 `external_event` 轮次由审批层/CLI 安全网关直接 fail-closed 拒绝，且排除在 `alwaysAllowTools` 之外，须由主人直接发给 PA 的原始消息授权（跨轮确认重试如 `force_unverified: true` 须使用主人新确认消息 ID）
- **AND** 仅在只有主人能看见的会话里说明运行异常与 `failure_category`；对不在首版支持范围的高影响操作（节点在线重启升级、删除或迁移 Agent、修改 PA 自身、密码与 API 密钥、团队安全与远程访问设备），主 PA 不尝试绕过，明确说明边界并给出设置页链接
