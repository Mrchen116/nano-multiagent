# gateway (personal_assistant) - Service Lifecycle Specification

> 对齐: feat-1173
> 上级: [gateway (personal_assistant) Specification](spec.md)
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

同源首次安装、空节点设置、后台服务管理、IM 长连接、断线恢复和节点绑定的 Gateway 契约。

## Requirements

### Requirement: Windows 受管电脑按当前用户的登录自启设置运行

#### Scenario: 默认登录和异常退出恢复
- **GIVEN** 用户已绑定 Windows 10 或 11 x64 电脑，使用默认自启设置。
- **WHEN** 用户重新登录原 Windows 账号，或登录期间后台程序意外退出且故障消失。
- **THEN** 原电脑在网络可用时恢复在线，原助手可以继续回复；关闭安装窗口不影响后台运行。

#### Scenario: 停止和关闭登录自启
- **WHEN** 用户主动停止后台程序。
- **THEN** 程序保持停止至用户再次启动，或在仍启用自启时重新登录。
- **WHEN** 用户关闭并应用登录自启设置，重启并登录。
- **THEN** 原电脑保持离线，用户可以手动启动，继续使用原绑定和工作区。设置应用失败时能看到实际状态及恢复操作。

### Requirement: Windows 受管电脑复用已经下载的运行环境

#### Scenario: 仅应用变更的更新
- **GIVEN** 已安装的运行环境完整可用，IM 选择的新 Windows 版本继续使用相同内容。
- **WHEN** 用户更新电脑端。
- **THEN** 新应用使用既有运行环境，用户只需下载有变化的应用内容及版本说明、校验所需的小型文件。

### Requirement: macOS Gateway 的登录自启意图和稳定运行环境由本地配置拥有

`gateway.autostart` 选择 Gateway 是否在当前 macOS 用户登录后自动运行，缺省值为
`true`；`gateway.environment` 提供手工后台运行和登录自启共同使用的稳定运行环境。
配置变更只在下一次有效启动或 `restart` 时应用，显式 `--foreground` 不修改登录服务。

#### Scenario: 缺省配置默认开启登录自启
- **GIVEN** macOS Gateway 配置没有写 `gateway.autostart`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** Gateway 在当前用户的登录服务下运行，启动结果明确显示登录自启和意外退出恢复已启用

#### Scenario: 显式开启登录自启
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: true`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** Gateway 在当前用户的登录服务下运行，启动结果明确显示登录自启和意外退出恢复已启用

#### Scenario: 显式关闭登录自启
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: false`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** 当前 Gateway 仍以普通后台方式运行，启动结果明确显示登录自启已关闭
- **AND** 当前用户下一次登录时不会因此配置自行启动 Gateway

#### Scenario: 登录自启关闭未完整应用时不虚报成功
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: false`
- **WHEN** 运维者执行有效的默认启动或 `restart`，但原登录服务无法停止或其持久定义无法删除
- **THEN** 命令返回非零且不显示登录自启已关闭
- **AND** 产品不启动可能与旧登录服务竞争的普通后台 Gateway

#### Scenario: 只编辑配置不改变当前运行方式
- **WHEN** 运维者修改 `gateway.autostart`，但尚未在停止状态执行默认启动或执行 `restart`
- **THEN** 当前 Gateway 的运行方式保持不变，产品不把尚未应用的配置显示为已生效

#### Scenario: 配置环境在两种后台模式中保持一致
- **GIVEN** 配置提供一个或多个 `gateway.environment` 字符串键值
- **WHEN** Gateway 经普通后台模式或 macOS 登录服务启动
- **THEN** Gateway 运行时及其子进程都使用这些配置值，且配置值优先于同名的启动进程环境
- **AND** 登录服务定义和启动反馈不复制或显示这些配置值
- **AND** 本次显式 CLI 控制优先于同名配置环境，不能被配置静默取消
- **AND** 未显式配置 `PATH` 时，macOS 登录服务仍可发现系统目录及 Homebrew 常用目录中的命令

#### Scenario: 持久代理配置作用于真实网络客户端
- **GIVEN** 无头节点（非 Desktop 宿主托管）通过 `gateway.environment` 显式启用 `NODE_USE_ENV_PROXY=1` 并提供 HTTP/HTTPS 代理及 NO_PROXY
- **WHEN** Gateway 应用配置后发出 HTTP、原生 fetch 或通道 WebSocket 请求
- **THEN** 公网请求使用配置的代理，包括配置应用前已经初始化的原生客户端
- **AND** NO_PROXY 匹配的本机/内网请求直连，工具子进程继承同一环境
- **AND** 配置代理不可用时请求明确失败，不静默降级公网直连

### Requirement: 启用登录自启的 macOS Gateway 由系统保持运行

#### Scenario: 用户登录后自动运行
- **GIVEN** Gateway 已成功应用登录自启
- **WHEN** 对应 macOS 用户进入新的登录会话
- **THEN** 无需手工执行 Gateway 命令，Gateway 自动运行并恢复节点与消息入口

#### Scenario: Gateway 意外退出后自动恢复
- **GIVEN** 启用登录自启的 Gateway 正在运行
- **WHEN** Gateway 进程意外退出
- **THEN** macOS 自动启动新的 Gateway 进程，Gateway 随后恢复节点与消息入口

#### Scenario: 人工停止只暂停当前登录会话
- **GIVEN** Gateway 已成功应用登录自启
- **WHEN** 运维者执行 `stop`
- **THEN** Gateway 在当前登录会话中保持停止，不被立即自动拉起
- **AND** 若 `gateway.autostart` 仍为 `true`，下一次登录仍会自动运行

### Requirement: 登录自启应用失败时 Gateway 降级运行并如实失败

#### Scenario: 登录服务应用失败后降级为普通后台进程
- **GIVEN** macOS Gateway 配置要求启用登录自启
- **WHEN** 运维者执行有效的默认启动或 `restart`，但登录服务定义、加载或启动确认失败
- **THEN** 产品先确保没有残留的受管 Gateway，再以普通后台方式运行一个 Gateway
- **AND** 启动结果同时显示 Gateway 当前已运行、登录自启和意外退出恢复未生效，以及可供排查的原始错误
- **AND** 命令返回非零退出码，使自动化不会把降级运行误判为完整成功

### Requirement: Gateway 的默认本机 home 与默认 Agent workspace 有唯一归属

节点数据根 `<nodeDataRoot>` 按 `gateway.environment.NANO_OWNER_CONFIG_ROOT`、进程的 `NANO_OWNER_CONFIG_ROOT`、`~/.nanoassistant/` 的顺序解析。setup/pair 新建配置时指定该连接的配置目录。除非另有说明，本文及能力契约中的 `~/.nanoassistant/` 下的 Agent 和节点资产路径以回退配置为例，实际按当前连接的数据根解析。

Gateway 的持久状态与节点共享扩展（`<nodeDataRoot>/plugins/plugins.json`）归入 `<nodeDataRoot>/`；每个 Agent 的个体资产与运行维护态归入 `<nodeDataRoot>/agents/<agent-id>/`（`ROLE.md`、`HEARTBEAT.md`、`memory/`、`memory-backups/`、`maintenance/`、`plugins/`、`workflows/`）；随包内置 Skill 统一独立托管于 `<nodeDataRoot>/builtin-skills/`；未显式指定 workspace 的 Agent 创建纯产出默认工作台 `<nodeDataRoot>/workspaces/<agent-id>/`。本地 config 中显式的 `agents[].workspace_root` 或 `node.workspace_base` 仍优先，外部代码仓不被移动，且不再向 `<workspace>` 写入 `.nanoassistant/` 或 `<workspace>/.nanoassistant/config.yaml`。

#### Scenario: 未指定 workspace 的 Agent 落到默认产品 home
- **WHEN** Gateway 创建一个未显式提供 workspace_root 的 Agent
- **THEN** 回报并使用 `~/.nanoassistant/workspaces/<agent-id>/` 作为其本机 workspace

#### Scenario: 存量节点升级自动幂等迁移旧目录布局
- **GIVEN** 升级前节点的 Agent 在 `<workspace>/.nanoassistant/` 存有角色、记忆、巡检、插件或工作区 Skill，且 `~/.nanoassistant/skills/` 或 `~/.nanoassistant/plugins.json` 存有既有用户资产
- **WHEN** 升级后启动节点（包括多 Agent 共用同一旧工作区或重复启动）
- **THEN** 各 Agent 个体资产完整迁入各自 `~/.nanoassistant/agents/<agent-id>/`，旧工作区用户 Skill 迁入 `<workspace>/.agents/skills/`，旧全局非内置用户 Skill 迁入 `~/.agents/skills/`，旧全局 `plugins.json` 迁入 `~/.nanoassistant/plugins/plugins.json`
- **AND** 仅当关联同一工作区的全部已配置 Agent 均已落盘迁移收据后，原 `<workspace>/.nanoassistant/` 才归档移出至仓外备份；重复启动或中断续跑不覆盖或丢失数据

### Requirement: 运维者用启停命令把 Gateway 当后台服务管理

默认启动让 Gateway 在后台运行并尽快返回；macOS 与受管 Windows x64 电脑根据 `gateway.autostart` 选择当前用户
登录服务或普通后台进程，其余平台保持普通后台进程。`stop` / `restart` 按配置定位并
管理该进程；显式 `--foreground` 仅作 debug/高级模式。单实例状态防止对同一 config
重复启动。`stop`/`restart` 必须先停止新入站、heartbeat、cron 和 dispatch 生产者，
再收拢内核运行，最后关闭 IM/channel 资源；进行中的操作进入明确终态，终态事件有机会
完成投递；关闭阶段的次要错误不得覆盖导致进程退出的最早真实错误。启动命令等待 Node 与 DSH 初始化和持久恢复完成，并写入 PID、process birth、ready 和 runtime_pid；通道连接仍由日志与 IM 节点状态呈现。

#### Scenario: 默认启动后台运行并尽快返回
- **WHEN** 运维者执行 `pnpm pa`（无子命令）
- **THEN** Gateway 根据当前平台和已应用配置在登录服务或普通后台进程中启动，命令确认 Node 与 DSH 完成初始化和持久恢复后打印 pid、IM service 状态和日志路径并返回
- **AND** macOS 与受管 Windows x64 电脑额外明确显示登录自启的应用状态，其他平台保持既有普通后台启动反馈
- **AND** 运行时 readiness 由 `status` 和状态文件呈现，通道连接由 `gateway.log` 或 IM 节点状态呈现

#### Scenario: 重复启动被单实例锁拦下
- **GIVEN** 某 config 已有一个存活的 Gateway
- **WHEN** 运维者对同一 config 再次发起默认启动
- **THEN** 启动被拒，提示 Gateway 已运行；需替换时先 `stop` 或使用 `restart`
- **AND** 本次命令不替换运行实例，也不宣称配置变更已经应用

#### Scenario: stop 终止 Gateway 并清理当前运行状态
- **WHEN** 运维者执行 `pnpm pa stop`
- **THEN** 对应 Gateway 先优雅停止。超时后 Unix 升级 SIGKILL，Windows 强制收拢已核实归属的进程树并确认其全部退出，随后清理运行状态文件并报告 `STOPPED`；没有所属活动实例时也完成停止，`status` 返回 `NOT RUNNING`
- **AND** 对登录服务管理的 Gateway，当前登录会话中的自动重拉同时停止

#### Scenario: stop 无法停止登录服务时不越过失败
- **GIVEN** 当前 Gateway 由 macOS 登录服务管理
- **WHEN** 运维者执行 `stop`，但产品无法从当前登录会话停止该服务
- **THEN** 命令返回非零且不报告 Gateway 已停止
- **AND** 产品不再单独终止进程或启动替代实例，保留当前运行状态供继续排查

#### Scenario: start stop restart 对同一 config 串行且死进程遗留锁自动回收
- **WHEN** 同一 config 的多个 lifecycle 命令并发执行
- **THEN** 命令经同一个 config-scoped lock 串行化，且 `restart` 在一次持锁期间完成 stop、应用目标运行方式和 start
- **AND** 若此前持锁的 lifecycle 命令或 Gateway 运行租约进程被强制结束而遗留锁目录，后续 lifecycle 命令与受管监督校验持锁进程身份后立即回收失效锁并继续执行，不被死进程遗留锁阻塞或永久跳过恢复

#### Scenario: stop 只向已证明的进程实例发信号
- **GIVEN** `.gateway-state.json` 记录 PID、resolved config 和 process birth
- **WHEN** 运维者执行 `stop`
- **THEN** 每次发信号前重新核对 PID 的 live birth，不向已复用该 PID 的无关进程发信号
- **AND** 状态缺少 birth 或同 config 下 live birth 改变时 fail closed，不发信号并保留证据；config 不匹配时先核实记录 PID 的 live birth（缺 birth 视为不可证实并 fail closed）：仍存活则不发信号并保留证据、返回结构化 `gateway_config_mismatch` 并在桌面检查与节点管理界面中提示，已退出或 PID 已复用则仅在持锁变更操作中安全清理陈旧 `.gateway-state.json`（记日志）后继续启动/接管；首次跨运行时迁移先正常停止旧版本，不借旧 PID 自动采纳新身份

#### Scenario: stop 收拢活动运行后终止 Gateway
- **GIVEN** Gateway 有活动 Agent run 或权限等待
- **WHEN** 运维者执行 `stop` 或 `restart`
- **THEN** Gateway 停止生产新工作，活动操作进入明确终态，内核 Task 被收拢后进程退出，日志不出现 ContextVar cross-Context 二次异常

#### Scenario: 真实故障在关闭后仍是主要错误
- **WHEN** Gateway 因运行故障进入关闭流程
- **THEN** 日志保留原始首因；任何资源关闭失败只作为次要诊断，不替换首因

### Requirement: 高成本低 prompt cache 命中模型调用留下可定位告警

Gateway 每次模型调用独立观察已归一的总输入 token 与缓存读取 token；当 provider 明确报告缓存命中数据、总输入超过 30,000 且缓存命中率低于 80% 时，在既有 `gateway.log` 写一条 warning。warning 固定包含 model、agent_id、session_id、input_tokens、cache_read_tokens 与 cache_hit_rate_percent，不包含 prompt 或用户文本；阈值不提供额外配置。没有 `agent_id` 的非 Gateway 运行、缓存字段未返回、总输入不超过 30,000 或命中率不低于 80% 时不写此 warning。

#### Scenario: 运维者从 warning 定位高成本缓存未命中会话
- **GIVEN** Gateway 的某次模型调用返回总输入 30,001 token 和 `cache_read_tokens=0`
- **WHEN** 该次调用结束
- **THEN** `gateway.log` 出现低 prompt cache 命中 warning，包含该调用的 model、agent_id、session_id、input_tokens、cache_read_tokens 与 cache_hit_rate_percent
- **AND** 运维者可用 `agent_id + session_id` 定位该 Agent workspace 下对应 `.nanoassistant/sessions/<session_id>.jsonl`
- **AND** warning 不包含该次调用的 prompt 或用户文本

#### Scenario: 缓存数据未知或无需告警时保持静默
- **WHEN** provider 未返回缓存读取字段，或某次调用的总输入不超过 30,000，或缓存命中率不低于 80%
- **THEN** Gateway 不为该次调用写低 prompt cache 命中 warning

### Requirement: Gateway lifecycle timing 由 Gateway 配置拥有

后台启动、停止和轮询只读取 `gateway:` 下的 lifecycle timing。

#### Scenario: 加载 Gateway lifecycle timing
- **GIVEN** config 提供 `gateway.startup_timeout_seconds`、`gateway.shutdown_grace_seconds` 或 `gateway.poll_interval_seconds`
- **WHEN** Gateway 加载配置
- **THEN** 对应 timing 用于后台启动、停止或轮询
- **AND** 未提供的字段使用 Gateway 默认值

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

### Requirement: 断线后自动重连且保持投递与权限边界

临时连接失败、心跳超时或服务关闭后，Gateway 自动重连（指数退避、有上限），使用仍有效的凭据重新注册并恢复新消息收发；明确撤权或账户停用终止自动重连。连接层将未确认的在途帧结算为投递结果未知，将未发送帧结算为未发送，不自行重放或建立离线业务队列。已有 PA 业务持久恢复按其自身契约处理，不由传输层推断业务成功或自动重复副作用。注册 ACK 后的节点绑定和 Agent 配置收敛在后台运行,不得占住业务收发路径;控制面工作失败仅保留诊断,不使已连接 Gateway 失去中继能力。业务帧等待远端 IM ACK 使用 10 秒默认上限,不得因正常的跨机往返延迟而主动断线。断线期间外部 IM 主路径(通道 → Gateway → 内核)仍可用。

#### Scenario: 重连不盲目重放未确认业务帧
- **GIVEN** 一帧 `conversation.query` 已发出但 socket 在收到 ack 前断开
- **WHEN** Gateway 重连成功
- **THEN** 新连接先注册；连接层不自动重放那帧 conversation.query，调用方收到投递结果未知并按自身持久化契约处理。

#### Scenario: 慢控制面收敛不阻塞已恢复的业务中继
- **GIVEN** Gateway 已收到 `node.register` ACK，但节点绑定或 IM 上的 Agent 配置读取缓慢或暂时失败
- **WHEN** 用户随后经 Web IM 发送消息，或 Gateway 上行一条业务帧
- **THEN** 该消息与业务帧仍在既有连接上继续中继
- **AND** 控制面收敛在后台继续；失败只留下可诊断日志，不关闭该连接

#### Scenario: 正常远端 ACK 延迟不触发重连
- **GIVEN** Gateway 已向远端 IM 发送一条业务帧
- **WHEN** IM 在超过 1 秒、但未超过默认 10 秒业务 ACK 上限时确认该帧
- **THEN** Gateway 接受该 ACK 并维持当前连接，不把这次延迟当作断线重连

#### Scenario: 重连采用指数退避并封顶
- **WHEN** IM 服务持续不可达,Gateway 反复重连
- **THEN** 重连间隔按指数退避增长直到上限(不无限激增、不放弃)

#### Scenario: control rejection 与普通断线使用同一退避
- **WHEN** IM 以 protocol error 拒绝 `node.register` 或 `node.heartbeat`
- **THEN** Gateway 断开当前 socket，结算在途及排队帧，并在下一次连接前执行既有指数退避
- **AND** backoff 只在新连接的 register ACK 后重置，不能因 transport connect 成功但注册失败而形成热循环

#### Scenario: send yield 内到达的匹配响应不会丢失
- **GIVEN** 一帧已经取得唯一 wire owner 并对 transport 可见，但本地 `send()` coroutine 尚未返回
- **WHEN** IM 在该窗口返回匹配 ACK、channel result 或 generic error
- **THEN** Gateway 把响应结算给同一 owner且只结算一次；wrong type/request 不释放 owner，后继 FIFO 不会永久阻塞

#### Scenario: IM 离线时外部 IM 主路径仍可用
- **GIVEN** IM 服务不可达
- **WHEN** 外部通道来一条入站消息
- **THEN** 该消息照常走通道 → Gateway → 内核 → 回发,Agent 执行不受 IM 离线影响(本地自治)

#### Scenario: 临时中断后无需人工干预
- **WHEN** 休眠或网络中断后连接条件恢复且授权有效
- **THEN** 节点无需重启、重新绑定或登录即可重新上线；用户新发送的消息可获得 Agent 回复。

#### Scenario: 权限终止
- **WHEN** 节点被撤权或账户停用
- **THEN** 节点停止自动重连，不继续接收业务消息。

### Requirement: 首次连新 IM 实例时支持自动确认节点绑定

首次绑定需要本机证明设备身份，并由有效目标账号接受绑定。账号与设备的归属、重试和换绑范围见[设备绑定](../im/agents-nodes.md#requirement-设备绑定把节点归属到当前用户)。

#### Scenario: 自动化首次绑定
- **GIVEN** 隔离自动化环境已配置有效的目标账号登录凭据
- **WHEN** 运维者使用 `--auto-bind` 或 `NANO_MULTIAGENT_AUTO_BIND=1` 完成首次绑定
- **THEN** 节点使用该账号完成确认，无需打开浏览器。未能验证账号或设备身份时，绑定不能成功。

#### Scenario: 默认首次绑定
- **WHEN** 首次绑定正在等待目标账号接受
- **THEN** 节点给出绑定链接并打开浏览器，用户登录后确认目标账号；全新空设备无需在终端重复确认。

#### Scenario: 已绑定节点正常启动
- **WHEN** 已绑定节点使用现有有效设备身份正常启动
- **THEN** 沿用既有绑定连接 IM，无需重复确认账号。

### Requirement: 节点产品与执行运行时状态分别可观察且由节点统一管理

#### Scenario: 启动后区分在线和可执行
- **WHEN** 个人助手节点启动并连接IM，但执行运行时尚未就绪
- **THEN** 状态如实区分渠道在线与Agent可执行，不把接收连接成功当作模型已可工作；就绪后既有个人助手入口可用。

#### Scenario: 执行运行时退出后恢复
- **WHEN** 执行运行时退出而节点产品仍可运行
- **THEN** 保留已接收业务输入、发送回执和真实中断状态；受管恢复后新会话按正确数字人配置恢复，不能把未知结果伪装成成功或盲目重放副作用。

#### Scenario: 个人助手启动依赖恢复
- **GIVEN** 已启用的个人助手在恢复时因共享运行时不可用而无法读取模型配置，连续重试已经耗尽
- **WHEN** 共享运行时重新就绪
- **THEN** 仍然启用的目标助手能自行恢复并继续处理原会话已接收的消息，已有输入、执行及回执沿用原身份。无需重启节点或重发消息，也不会为此重启无关助手。
- **AND** 已停用或删除的助手维持原意图；同一不可用状态不会持续重置子进程崩溃预算。

#### Scenario: 执行进程存活但文件系统不再前进
- **WHEN** 执行运行时仍响应进程通信，但异步本地文件系统探测持续不完成
- **THEN** 节点每 15 秒进行至多一个探测，30 秒清醒宽限内仍未完成则回收所属运行时和工具子进程，重新加载持久状态；睡眠或时钟跳变后重新给予完整宽限，不以模型或工具执行时长判断故障。
- **AND** 成功健康探测重置连续失败预算，连续恢复失败仍受三次上限约束；原任务及新消息沿[主及子会话恢复](global-agent.md#scenario-主及各级子会话在进程恢复后自动继续)处理，不能把仅进程在线当作任务已恢复。
- **AND** 托管 Windows 进程使用对应探针的接收回执分别判断调度等待与文件检查。已经开始的文件检查仍使用 30 秒清醒宽限。终止命令失败后，节点重新核实当前仍存活的所属进程树并重试，然后恢复原收件箱中的消息。
- **AND** 运行时回收与 Gateway 关停交叠时，保留对原子进程的所有权直到确认退出。其他分区、投递和存储分别完成关闭。

#### Scenario: 停止所属进程
- **WHEN** 运维者停止该节点
- **THEN** 停止新的工作接收/派发并收拢节点管理的运行时和子任务，保留需要恢复的业务事实，不停止其他节点或无关进程。

#### Scenario: 旧Coding CLI退役
- **WHEN** 用户安装最终迁移版本并查看启动入口
- **THEN** 个人助手启停、IM管理和客户端入口继续可用，旧自研Coding CLI不再作为产品入口或运行依赖。

#### Scenario: 部署更新后持久运行状态加载当前版本
- **GIVEN** 运维者保留节点的持久运行状态并更新代码或锁定依赖
- **WHEN** 从目标部署版本启动 Gateway
- **THEN** DSH 加载该部署的插件与依赖，不沿用旧 checkout 的依赖链接
- **AND** 既有会话、工作区与身份不因路径修复被删除
- **AND** 受管依赖入口被同名普通文件或目录占用时，明确失败并保留其内容

### Requirement: 电脑端可在模型与助手为空时上线设置

安装器连接已有 IM，自动准备当前用户目录中的运行依赖与私有配置，不要求部署 IM 或手写 YAML。节点绑定后可在未配模型、未建 Agent 时保持出站连接并接收设置操作；重复安装保留配置与数据。

#### Scenario: 空节点
- WHEN 用户首次安装并确认绑定
- THEN 无需预先配置模型即可在页面看见电脑并开始配置；不会伪造已可执行的助手。

#### Scenario: 重复与失败
- WHEN 安装重跑或下载/依赖步骤失败
- THEN 保留现有节点和数据，显示继续/恢复方法，不切换到未准备好的版本。

#### Scenario: macOS 安装准备 Computer Use
- **WHEN** 用户通过官方在线安装入口安装带有 Computer Use Skill 的 macOS 版本
- **THEN** 安装器准备官方 CuaDriver CLI，已有官方 CuaDriver 应用时复用
- **AND** Agent 的 Shell 可调用该 CLI，屏幕录制与辅助功能权限仍由 macOS 管理
- **WHEN** 用户在私有离线源模式下安装 macOS 自包含后台节点
- **THEN** 安装器给出明确提示并跳过公网 CuaDriver 下载，不阻断节点启动与设备绑定

#### Scenario: 零外网无预装运行时环境完成自包含 Unix Headless 首次安装
- **GIVEN** 目标机器为受支持的 Unix 平台（Linux x64 / Linux arm64 / macOS arm64 / macOS x64），无公网访问权限且未预装 Node.js / pnpm，而内网 IM 私有软件源已发布该平台的自包含离线安装包
- **WHEN** 用户执行内网 IM 提供的一键后台节点安装命令
- **THEN** 安装器自动识别本机系统与架构，仅从内网 IM 与受信私有源下载并校验自包含运行时与应用归档，完成装配并启动向该内网 IM 的设备绑定，全程不访问任何公网地址
- **AND** 若当前私有软件源未发布本机系统与架构的离线包，安装器清晰提示缺失平台与当前已发布平台列表并安全退出，不回退公网，也不破坏既有安装

### Requirement: 受管电脑按一次明确授权安全切换固定版本

#### Scenario: 准备和切换
- **WHEN** 用户发起该电脑更新（包含通过私有离线源安装的四平台自包含 Unix Headless 节点）
- **THEN** 电脑仅从官方源或安装时持久化的受信私有发布源下载并校验服务指定版本（私有源安装的离线节点严格拒绝指向公网的未受信更新源），离线自包含节点在零外网环境下复用已缓存的同哈希运行时并完成装配验证，完整准备成功且现有任务安全结束后才切换；关闭网页不取消已授权更新。

#### Scenario: 失败与数据保留
- **WHEN** 更新失败或用户在切换前取消
- **THEN** 保留身份、模型、助手、聊天和文件；下载失败不停止旧程序，新程序启动失败尝试恢复原版本，恢复结果如实可见。

#### Scenario: 新旧安装与重复运行
- **WHEN** 首次安装，或旧用户按一次性指引升级，或用户重复执行安装入口
- **THEN** 受管安装具备后续按钮更新能力，不重建现有身份和配置；相同版本复用，版本切换不因旧进程在线被误报成功。

### Requirement: Agent 停用终止全部受管执行并持续禁止唤醒

#### Scenario: 停止整个 Agent
- **WHEN** 主人停用 Agent
- **THEN** 立即禁止新执行，并停止跨聊天主会话、所有层级子 Agent、前后台 Bash、持久终端及其他受管后台工作
- **AND** 不等待模型决定是否停止，其他独立 Agent 继续工作
- **AND** 按 DSH 的平台受管范围确认清理，未确认全部停止时不能报告已停用

#### Scenario: 自动输入与恢复
- **GIVEN** Agent 被停用
- **WHEN** 收到消息、提及、Task、Heartbeat、Schedule、子任务回报或自动恢复信号
- **THEN** 均不能启动模型或工具，不能补发旧输出；停用跨节点重启和重连保持

#### Scenario: 节点离线时请求停用
- **WHEN** 节点尚未收到停用请求
- **THEN** 中心保留意图并阻断新的中心路由，明确等待节点确认；重连时先应用停用后处理普通恢复

#### Scenario: 节点重新同步已确认的停用
- **WHEN** 节点重新同步同一停用版本，且本地有对应执行实例的已停止凭证
- **THEN** 保持或恢复已停用状态，已提交的永久删除可以按原范围重试
- **AND** 缺少匹配凭证时，节点仍须确认受管执行已停止才能开始清理

#### Scenario: 保留记录和管理能力
- **WHEN** Agent 已停用或全部 Agent 均停用
- **THEN** 已有工作记录和历史仍按原权限可读，生命周期、模型设置及已保存普通配置等不需执行的管理仍可用，读取历史不唤醒 Agent
- **AND** 依赖执行的插件操作与能力探测保留最近已知信息并明确不可执行，不为读取临时启动停用 Agent

#### Scenario: 共享运行时与现有数据
- **GIVEN** 节点使用既有共享普通 Agent 运行目录
- **WHEN** 多个普通 Agent 工作，或主人停用其中一个 Agent
- **THEN** 保持原有运行数据与身份，无需拆分历史目录；停用只清理目标 Agent 的受管执行，不退出或重启其共享 host
- **AND** 其他 Agent 的执行不受影响，原有 PA 隔离保持；拓扑以仓库 `SPEC.md` 为权威

#### Scenario: 已提交的外部动作
- **WHEN** 停用前外部系统已经接受动作，或进程已超出 DSH 可管理范围
- **THEN** 保留真实结果或未知状态，不把停止描述成副作用回滚；不扩展到其他独立 Agent 或远端服务

### Requirement: Agent 永久删除只清理目标独占数据，并以持久结果确认

#### Scenario: 完成已确认的清理
- **GIVEN** 产品确认目标普通、Global 或个人助手 Agent 已停止，所有者授权永久删除
- **WHEN** 节点确认完成删除
- **THEN** 该 Agent 的独占原生会话、子会话、轨迹、执行记录及自动触发已移除，旧会话无法继续或恢复
- **AND** 一并清理该 Agent 独占的 `~/.nanoassistant/agents/<agent_id>/` 私有目录，并按原确认结果删除或保留专用默认工作台；外部代码仓或与其他 Agent 共享的 workspace、其他 Agent 私有目录及共享资源完整保留

#### Scenario: 永久删除个人助手时关闭并清理专属个人助手分区与恢复消费者
- **GIVEN** 一个运行在节点上的个人助手（使用独立 DSH 个人助手分区、外部 CLI 主运行引擎或曾经历 `DSH ↔ CLI` 热切换的混合历史）已完成停用确认并收到永久删除指令
- **WHEN** 节点执行该个人助手的永久删除流程
- **THEN** 节点在目标已确认停稳前提下不触碰其他 Agent 所在的普通分区，先注销该个人助手分区对应的恢复/知识/工作流定时消费者并完整关闭卸载其专属运行时分区子进程，再清理该个人助手专属分区目录、`agentHome`、定时任务、凭据槽、动态 MCP 挂载、外部通道、事件源及本地配置登记
- **AND** 同节点上其他正在运行的普通或 Global Agent 以及用户本机外部 CLI 全局配置均不受影响；全部清理确认完成后节点才上报删除完成

#### Scenario: 节点通过能力协商声明个人助手删除支持
- **WHEN** 支持个人助手永久删除的节点向 IM 注册连接
- **THEN** 节点在注册能力中声明个人助手删除支持；未声明该能力的旧节点在个人助手删除查询、重试与重连补发路径均被识别为需要升级电脑端，不向旧节点下发会导致拒绝的个人助手删除指令

#### Scenario: 中断后的重试
- **WHEN** 已确认的清理因中断或失败重试，或节点重启/重连后存在本地孤儿删除围栏
- **THEN** 历史会话工作区归属校验先对路径执行 `realpath`（不存在叶子时逐级回溯最近存在祖先）与跨 OS 盘符/UNC/分隔符/大小写归一化，容忍符号链接与等价路径表达
- **AND** 节点严格按是否进入破坏性清理两阶段落盘：未动数据前失败（`stop`/`plan`）自动回滚节点账本与 DSH 围栏（单目标无扫描清理，不影响同节点兄弟 Agent）并免重启恢复可用；一旦进入清理（`purgeStarted` / `purged`）则禁止回滚，若 `purge` 中途失败则重试时重新执行完整清理（不跳过 `purge`），并在删除私有目录前释放本进程句柄与执行退避重试（覆盖 Windows `EPERM`/`EBUSY`）；旧版缺失 `purged` 标记的记录保守禁止盲回滚
- **AND** 节点注册收到包含 `known_deletion_agent_ids` 的 ACK 后、启动执行运行时前对账本地孤儿围栏：未动数据的孤儿围栏在磁盘层静默自动恢复且不唤醒 `dormant` DSH 进程；已进入破坏性清理的孤儿围栏不恢复，保留原 `workspace` 上报 `agent.deletion.orphan_incomplete` 引导用户重试完成清理；配置保存命中删除围栏时返回结构化错误码（`agent_deletion_requested` / `agent_deletion_cleanup_incomplete`）
- **AND** 重启不重新创建或注册已删除的身份

#### Scenario: 同节点的其他 Agent 持续运行
- **GIVEN** 目标 Agent 已确认停止，同节点其他 Agent 正在执行
- **WHEN** 节点清理目标 Agent 的数据
- **THEN** 清理可与其他 Agent 的执行并行完成，共享运行时持续服务，其他 Agent 的在途执行、接收新工作及读取历史继续按原路径进行

#### Scenario: 删除共用代码仓的一个 Agent 不影响另一 Agent 与仓库
- **GIVEN** Agent A 与 Agent B 共享同一代码仓目录
- **WHEN** 永久删除 Agent A
- **THEN** 仅清理 `~/.nanoassistant/agents/<agentA>/` 与其独占会话记录，代码仓及 Agent B 的 `~/.nanoassistant/agents/<agentB>/` 与插件状态完好无损

### Requirement: 产品运行时 RPC 在业务操作与结果消费前校验数据

#### Scenario: 参数不符合所调用的方法

- **WHEN** 产品运行时收到已知产品方法的请求，其必需参数缺失或类型错误
- **THEN** 该调用以参数错误结束，处理端不会执行所请求的业务操作。

#### Scenario: 返回值不符合原请求

- **WHEN** 运行时返回的成功结果缺少该方法必需的数据或字段类型错误
- **THEN** 产品调用方将该请求判为失败，不用这个结果确认操作、创建产品绑定或推进消费进度；允许的旧结果及合法业务拒绝继续按原语义处理。

### Requirement: Desktop 受管节点按单实例接管已有配置并复用已下载运行环境

#### Scenario: 平滑接管同一 IM 连接的已有后台节点配置
- **GIVEN** 本机对应 IM 连接目录下已存在由命令行脚本或 Windows 轻量后台安装器建立的节点配置、凭据与工作区
- **WHEN** Crewden Desktop 在同一用户权限下接管该连接配置并启动本机节点
- **THEN** 在同一配置级生命周期锁下先正常停用旧的独立后台启动入口，再以受管版本启动唯一节点实例，完整保留原 `node_id`、设备凭据、模型配置与工作区目录，不出现双实例竞争

#### Scenario: 纯业务与应用界面更新复用既有运行环境缓存
- **GIVEN** 本机已存在校验通过的受管运行环境缓存，且 IM 指定的新 Desktop 版本继续引用相同运行环境摘要
- **WHEN** 用户执行 Desktop 受管更新
- **THEN** 更新过程直接复用本地已有运行环境缓存，仅下载并校验发生变化的应用或桌面壳归档及版本描述元数据

#### Scenario: 本机配置原子更新与启动失败回退
- **WHEN** 本机管理入口提交一级委派 Worker 框架、运行环境变量、专用自动审批模型变更（以及无头节点的代理变更）
- **THEN** 节点先完成完整配置与模型引用校验再原子写入；若需要重启且新进程未能在超时内完成初始化与运行时就绪，自动恢复更新前已验证可用的配置并重新拉起原可用实例，向调用方返回明确失败原因

#### Scenario: Desktop 受管节点统一接入宿主本地动态代理并在异常重启或早起后自动对齐代次
- **GIVEN** 节点由 Crewden Desktop 托管运行（macOS 经受管启动环境注入，Windows 经托管宿主读取本机受保护运行时代理描述文件）
- **WHEN** Gateway 或受管更新 Worker 应用环境并发起公网 IM HTTP/WS、模型请求、自动更新、`web_fetch`/`web_search`、托管外部渠道或派生本机 CLI 子进程请求
- **THEN** 受管节点优先采用宿主提供的本地动态代理入口并忽略遗留 `config.yaml` 中的旧托管代理键，使桌面端切换系统代理、手动代理（含 SOCKS5 与 Basic 认证）或直连模式时免重启热生效，修改非代理节点设置亦不因遗留代理键被误触发重启，且真实上游代理密码不暴露在节点或子进程环境中
- **AND** 若桌面宿主异常退出后以新代次重启，或 Windows 登录计划任务早于桌面宿主启动，托管监督与启动路径检测到运行中节点的代理代次不匹配后自动执行一次平滑重启以重新挂接当前活跃本地代理入口

### Requirement: 节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI 及混合历史 Agent

节点服务不再要求配置文件必须存在至少一个 LLM API 服务商（`llm.providers`）才能启动、上线或报告 `ready: true`；当节点无任何 `main_runtime = "dsh"` 活跃 Agent 时，DSH 执行分区保持 `dormant` 懒分区态（不拉起子进程且不影响节点就绪、模型服务状态查询或节点升级）；DSH 分区仅在节点确实存在 DSH 主 Agent、运行 DSH 后台 Worker 或用户显式触发 LLM API 测试/登录时按需激活；永久删除外部 CLI 或曾经历 `DSH ↔ CLI` 热切换的混合历史 Agent（含个人助手）时，仅清理节点侧自有目录、账本、专属历史分区目录与归属该 Agent 的历史会话，绝不触碰用户外部 CLI 全局安装或账号配置。

#### Scenario: 无任何 LLM API 配置的节点正常启动就绪并保持零 DSH 进程
- **GIVEN** 节点的 `config.yaml` 中 `llm.providers` 为空（无任何 API Key），本机已安装并登录至少一个受支持的外部 CLI（或暂未安装等待用户在引导页接入）
- **WHEN** 运维者、Desktop 或自动启动脚本启动节点服务并连接 IM 服务，或查询本机就绪态、`configuration.catalog` 与 `model.setup(action="status")`
- **THEN** DSH 分区维持 `dormant` 态且整体 `RuntimePartitions.available === true`、本机状态上报 `ready: true`，整个节点进程树不拉起任何 DSH 子进程
- **AND** 节点直接响应内置 API 服务商静态目录与三家 CLI 认证就绪目录，所有配置为外部 CLI 主运行引擎的 Agent 可正常收发消息、执行定时任务、派发一级 Worker 与运行沙箱 Dreaming

#### Scenario: 节点内首次新增或切入 DSH 主 Agent 时按需懒启动 DSH 分区，全部切出后自动收敛回 dormant
- **GIVEN** 一个已零 API 启动的节点随后补充了 LLM API 服务商并新建了 `main_runtime = "dsh"` 的主 Agent，或将已有外部 CLI Agent 热切换至 `dsh`
- **WHEN** 该 DSH 主 Agent 完成配置应用并进入就绪态
- **THEN** 节点按需激活 DSH 执行分区并正常承载该 DSH 主 Agent，`model.setup.*` 仅向活跃 DSH 分区广播，DSH 与外部 CLI 主 Agent 互不干扰地共存于同一节点
- **AND** 若节点内全部 `dsh` 主 Agent 随后均被停用、删除或热切换为外部 CLI（且无运行中的 DSH 后台 Worker），DSH 分区在空闲收敛后安全回到 `dormant` 态，不破坏任何运行中的外部 CLI 主 Agent 也不导致节点变为不可用

#### Scenario: 永久删除外部 CLI 或混合历史 Agent 时两路安全清理且不破坏外部 CLI 本机账号配置
- **GIVEN** 一个已停止的外部 CLI 主 Agent（含个人助手，或曾经历 `DSH ↔ CLI` 热切换、同时留有历史 DSH 会话文件/历史个人助手分区目录与 CLI 事件账本的混合历史 Agent）拥有节点侧 `agentHome`（含 `cli-ledger.sqlite3`、`downloads/inbox/`、临时 Dreaming 沙箱、`HostScheduler`、`HostCredentialVault`、`HostDynamicMcpProxy` 与 `RuntimeHandoffStore` 记录）及用户本机外部 CLI 全局配置目录（如 `~/.codex`、`~/.claude` 等）
- **WHEN** 管理者通过永久删除流程删除该已停止的 Agent
- **THEN** 节点优雅停止其残留外部 CLI 子进程（若有）；对普通或 Global Agent 仅将明确属于 DSH 的历史会话 ID 交由 DSH 清理链路处理（绝不将任何外部 CLI 会话 ID 误作 DSH 原生会话删除）；对外部 CLI 或混合历史个人助手则直接关闭/回收其专属历史个人助手分区目录而不启动多余的 DSH 进程，并清理该 Agent 在节点侧的全部 CLI 账本、下载媒体、热交接记录、宿主 Cron、凭据槽、动态 MCP 挂载与事件源
- **AND** 用户本机外部 CLI 的全局安装、登录态、配置与其他 Agent 的外部 CLI 会话均保持完整不受影响

### Requirement: 受管节点跟随已确认的局域网团队换址

#### Scenario: 桌面成员更改已绑定的内网地址
- **WHEN** Desktop 已核对原团队编号，准备切换地址
- **THEN** 运行中的节点须确认空闲才允许停机切换。保留原配置目录、节点身份、工作区与凭据。手动停止的节点不因此启动。
- **AND** 冷启动或重连遇到不同编号时不向错误目标发送登录凭据，不按凭据失效清理原会话。
