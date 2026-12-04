# gateway/agent-capabilities.md (delta for bugfix-857)

## RENAMED Requirements

- FROM: `### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底`
- TO: `### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新`

## MODIFIED Requirements

### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新

执行节点通过 `gateway.worker_runtimes` 多选配置决定向本节点 Global / PA Agent 开放的后台执行引擎集合（兼容存量单选 `gateway.worker_runtime`），在 POSIX 平台统一使用包含标准系统目录与常见用户级 CLI 目录（如 `~/.local/bin`）的服务搜索路径执行发现与实际 Worker 调度；通过各外部 CLI 原生协议执行零 Token 消耗的动态模型发现并由常驻节点唯一持久化至 `<ownerRoot>/worker-models-cache.json`；常规能力读取（`node.capabilities.resolve` / `agent.capabilities.resolve`）与本机桥接只读快照（`local.workers.snapshot`）零阻塞秒回缓存快照，启动后在后台异步对已缓存或未探测的可用外部 CLI 执行一次单飞自愈刷新并在目录相对启动快照变化时广播 `node.capabilities.changed`，显式刷新通过独立节点 RPC `node.workers.refresh`（直返最新目录并由 IM 即时失效节点能力缓存）与本机桥接 `local.workers.refresh`（广播 `node.capabilities.changed` 失效能力缓存）单飞执行。

#### Scenario: 多选开放与存量单选配置平滑兼容
- **GIVEN** 执行节点配置了多个合法执行引擎，或升级自仅含历史单选 `gateway.worker_runtime` 的节点配置
- **WHEN** 节点启动加载配置、校验保存或向 IM 上报节点能力
- **THEN** 节点拒绝保存零开放引擎或含非法引擎名的配置；存量单选节点自动读取为仅开放原单一引擎，不静默扩大开放集合
- **AND** POSIX 平台下服务启动环境、探测路径与实际外部 CLI Worker 启动路径共用同一服务搜索路径（含常见用户级 CLI 目录且保留用户显式 `gateway.environment.PATH` 最高优先级）
- **AND** `node.capabilities.resolve`、`agent.capabilities.resolve` 与本机桥接 `local.workers.snapshot` 均零阻塞返回全部受支持引擎的开放状态、本机可执行探测状态、模型探测状态、默认模型与可用模型快照

#### Scenario: 零 Token 动态发现、本地快照缓存、启动后台自愈与独立单飞刷新
- **GIVEN** 节点已配置内置引擎且本机安装了一个或多个外部 CLI 引擎
- **WHEN** 节点启动后在后台执行首次自愈刷新、用户经 Desktop 或 Agent 配置页触发独立刷新通道，或真实外部 Worker 会话在任一分区握手观察到新模型
- **THEN** 内置 DSH 直接投影节点已注册模型及各模型支持的推理强度档位；Codex（`model/list` 含 `supportedReasoningEfforts`）、Claude Code（本地控制面 `initialize` 含 `supportedEffortLevels`）与 Antigravity（独立临时目录 `session/new` 读取 `configOptions` 中 `model` 与 `thought_level`）均在不发送真实对话请求、零 Token 消耗前提下获取最新可用模型与支持的推理强度并由节点唯一原子写入本地快照缓存，单飞防重入、单引擎超时隔离且扇出全部活跃运行时分区
- **AND** 冷启动或常规读取立即秒回上次成功缓存结果避免空白，同时启动后对全部本机可用外部 CLI 异步执行一次非阻塞后台刷新，若刷新后的目录相对启动快照发生变化则主动广播 `node.capabilities.changed` 失效 IM 能力缓存；新模型只要被本机 CLI 报出即直接透传可用，不依赖客户端发版硬编码
- **AND** 某外部引擎因未登录或超时未能返回完整模型列表时标记明确状态并保留已有可用缓存不清空，不阻塞不填模型的常规派发
