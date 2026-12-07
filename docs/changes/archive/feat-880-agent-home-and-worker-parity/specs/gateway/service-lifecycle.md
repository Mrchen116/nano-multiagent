# Gateway Service Lifecycle Delta

> 目标文件: `docs/specs/gateway/service-lifecycle.md`

## MODIFIED Requirements

### Requirement: Gateway 的默认本机 home 与默认 Agent workspace 有唯一归属

Gateway 的默认本机 config、持久状态与节点共享扩展（`~/.nanoassistant/plugins/plugins.json`）归入 `~/.nanoassistant/`；每个 Agent 的个体资产与运行维护态归入 `~/.nanoassistant/agents/<agent-id>/`（`ROLE.md`、`HEARTBEAT.md`、`memory/`、`memory-backups/`、`maintenance/`、`plugins/`、`workflows/`）；随包内置 Skill 统一独立托管于 `~/.nanoassistant/builtin-skills/`；未显式指定 workspace 的 Agent 创建纯产出默认工作台 `~/.nanoassistant/workspaces/<agent-id>/`。本地 config 中显式的 `agents[].workspace_root` 或 `node.workspace_base` 仍优先，外部代码仓不被移动，且不再向 `<workspace>` 写入 `.nanoassistant/` 或 `<workspace>/.nanoassistant/config.yaml`。

#### Scenario: 未指定 workspace 的 Agent 落到默认产品 home
- **WHEN** Gateway 创建一个未显式提供 workspace_root 的 Agent
- **THEN** 回报并使用 `~/.nanoassistant/workspaces/<agent-id>/` 作为其本机 workspace

#### Scenario: 存量节点升级自动幂等迁移旧目录布局
- **GIVEN** 升级前节点的 Agent 在 `<workspace>/.nanoassistant/` 存有角色、记忆、巡检、插件或工作区 Skill，且 `~/.nanoassistant/skills/` 或 `~/.nanoassistant/plugins.json` 存有既有用户资产
- **WHEN** 升级后启动节点（包括多 Agent 共用同一旧工作区或重复启动）
- **THEN** 各 Agent 个体资产完整迁入各自 `~/.nanoassistant/agents/<agent-id>/`，旧工作区用户 Skill 迁入 `<workspace>/.agents/skills/`，旧全局非内置用户 Skill 迁入 `~/.agents/skills/`，旧全局 `plugins.json` 迁入 `~/.nanoassistant/plugins/plugins.json`
- **AND** 仅当关联同一工作区的全部已配置 Agent 均已落盘迁移收据后，原 `<workspace>/.nanoassistant/` 才归档移出至仓外备份；重复启动或中断续跑不覆盖或丢失数据

### Requirement: IM 服务在线时 Gateway 主动连出并保持双向通信

Gateway 始终**主动**向 IM 服务发起 WebSocket 持久连接(因其在 NAT 后,不能被反向连接)。连接上后注册节点、周期发心跳;经该连接接收下行的 Web IM 消息中继、配置同步、Agent 创建/能力解析、手动 heartbeat 触发。

#### Scenario: 连接后注册节点并周期心跳
- **GIVEN** 配置了 IM 服务地址
- **WHEN** Gateway 启动并连上 IM 服务 WebSocket
- **THEN** 首帧发 `node.register`(携带 node_id、agent 列表与四组 per-agent 种子映射——`agent_workspaces` / `agent_workspace_is_default` / `agent_skills` / `agent_tool_allowlist`；均为 agent_id → 本地 config 解析值的映射，供 IM 在首次落库时建立 profile；其中 workspace root/provenance 是 Gateway 对本机状态的声明，IM 不自行推导；对由 IM `agent.create` 创建且仍持久化 create operation 的 Agent，另带 `agent_create_operations` 映射；重连重发同帧内容一致), 随后在线期间周期发 `node.heartbeat`(含 `node_id` / `status=online` / `agent_count`), IM 服务据此刷新节点状态

#### Scenario: register ACK 是业务发送门禁且握手有界
- **GIVEN** Gateway transport 已连上 IM，但 `node.register` 尚未被确认
- **WHEN** register send 阻塞、IM 不返回 ACK 或明确拒绝该 control frame
- **THEN** Gateway 在默认 10 秒 handshake deadline 内断开该 socket并进入有界 reconnect backoff，期间不发送业务 FIFO
- **AND** ACK 一旦收到即开放业务发送并结束 handshake deadline；随后的配置收敛 callback 不被该 deadline 取消

#### Scenario: runtime workspace_root 以本地 config 为准,IM 镜像值不进入 runtime
- **GIVEN** IM 中某 agent profile 的 workspace_root 为路径 A,Gateway 本地 config 为路径 B
- **WHEN** Gateway 同步 agent 配置并处理该 agent 的会话(含 heartbeat)
- **THEN** session / heartbeat 实际读写路径 B,路径 A 不被读写;其余公开配置字段(Custom Instructions / skills / tool_allowlist / features 等)仍以 IM 镜像为准同步

#### Scenario: IM 推送 agent.create 时在节点落地工作区并回非空 workspace_root
- **WHEN** IM 服务经下行请求在本节点创建一个 Agent
- **THEN** Gateway 在本地建该 Agent 工作区、注册进 live 路由,并在回包中返回非空 `workspace_root`(绝对路径);该 Agent 配置写回本地持久化 config

#### Scenario: 节点能力提供默认 workspace 路径模板
- **WHEN** IM 请求 `node.capabilities`
- **THEN** Gateway 复用默认 workspace resolver 返回 canonical `default_workspace_template`，Agent ID
  位置保留为 `{agent_id}` 占位符
- **AND** 该模板只供创建页展示；默认 `agent.create` 仍在 Gateway 本机重新解析最终路径

#### Scenario: IM 创建 operation 由 Gateway 原样持久化并回显
- **GIVEN** 下行 `agent.create` 携带 `create_operation_id` X
- **WHEN** Gateway 成功持久化新 Agent
- **THEN** 本地 Agent config 保存 X，`agent.created` 回包携带同一 X，之后的 `node.register` 在
  `agent_create_operations` 为该 Agent 广告 X
- **AND** Gateway 对同一 Agent 的恢复式 `agent.create` 仅接受同一 X；不同或缺失 X 不得把既有
  Agent 变为新的创建结果

#### Scenario: IM 请求当前 Agent 配置时返回 live 快照
- **WHEN** IM 服务请求某 Agent 的当前配置
- **THEN** Gateway 返回该 Agent 的 live 配置快照(display_name / skills / tool_allowlist / collaboration_scope / default_model / workspace_root / features)，角色正文由 Agent 私有目录 `ROLE.md` 的独立接口读写，不属于 live 配置快照

#### Scenario: IM 经 RPC 请求读取 HEARTBEAT.md 预览内容（feat-394-M13 决策 G）
- **WHEN** IM 服务下发 `node.heartbeat.md.request`（含 agent_id / workspace_root）
- **THEN** Gateway 按 `agent_id` 读取 `~/.nanoassistant/agents/<agent_id>/HEARTBEAT.md`，回帧 `node.heartbeat.md`（含 content；文件不存在则 content 为空串）；IM 进程**绝不**直读 gateway 侧文件（IM 与 gateway 可跨机），共享同一 workspace 的多个 Agent 各自读取自己的 `HEARTBEAT.md`

#### Scenario: IM 经 RPC 请求列出 cron 任务（feat-394-M13 决策 G）
- **WHEN** IM 服务下发 `node.cron.jobs.request`（含 agent_id / workspace_root）
- **THEN** Gateway 读取 `<workspace_root>/.nanoassistant/cron/jobs.json`，回帧 `node.cron.jobs`（含 jobs 列表；文件不存在则 jobs 为空列表）

#### Scenario: IM 经 RPC 请求删除某条 cron 任务（feat-394-M13 决策 G）
- **WHEN** IM 服务下发 `node.cron.delete.request`（含 agent_id / workspace_root / job_id）
- **THEN** Gateway 从 `jobs.json` 中移除匹配 job_id 的条目并回写，回帧 `node.cron.delete`（含 deleted: true/false）；job_id 不存在时 deleted 为 false，不报错

### Requirement: Agent 永久删除只清理目标独占数据，并以持久结果确认

#### Scenario: 完成已确认的清理
- **GIVEN** 产品确认目标普通或 Global Agent 已停止，所有者授权永久删除
- **WHEN** 节点确认完成删除
- **THEN** 该 Agent 的独占原生会话、子会话、轨迹、执行记录及自动触发已移除，旧会话无法继续或恢复
- **AND** 一并清理该 Agent 独占的 `~/.nanoassistant/agents/<agent_id>/` 私有目录，并按原确认结果删除或保留专用默认工作台；外部代码仓或与其他 Agent 共享的 workspace、其他 Agent 私有目录及共享资源完整保留

#### Scenario: 中断后的重试
- **WHEN** 已确认的清理因中断或失败重试
- **THEN** 节点保留禁止目标运行的状态，按已确认范围继续，未确认清理完成时返回等待或失败原因
- **AND** 重启不重新创建或注册已删除的身份

#### Scenario: 同节点的其他 Agent 持续运行
- **GIVEN** 目标 Agent 已确认停止，同节点其他 Agent 正在执行
- **WHEN** 节点清理目标 Agent 的数据
- **THEN** 清理可与其他 Agent 的执行并行完成，共享运行时持续服务，其他 Agent 的在途执行、接收新工作及读取历史继续按原路径进行

#### Scenario: 删除共用代码仓的一个 Agent 不影响另一 Agent 与仓库
- **GIVEN** Agent A 与 Agent B 共享同一代码仓目录
- **WHEN** 永久删除 Agent A
- **THEN** 仅清理 `~/.nanoassistant/agents/<agentA>/` 与其独占会话记录，代码仓及 Agent B 的 `~/.nanoassistant/agents/<agentB>/` 与插件状态完好无损
