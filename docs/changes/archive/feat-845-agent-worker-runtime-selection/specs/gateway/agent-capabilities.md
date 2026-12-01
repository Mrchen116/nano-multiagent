# gateway/agent-capabilities.md (delta for feat-845)

## ADDED Requirements

### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底

执行节点通过 `gateway.worker_runtimes` 多选配置决定向本节点 Global / PA Agent 开放的后台执行引擎集合（兼容存量单选 `gateway.worker_runtime`），通过各外部 CLI 原生协议执行零 Token 消耗的动态模型发现并由常驻节点唯一持久化至 `<ownerRoot>/worker-models-cache.json`；常规能力读取（`node.capabilities.resolve` / `agent.capabilities.resolve`）零阻塞秒回缓存快照，显式刷新通过独立节点 RPC `node.workers.refresh`（直返最新目录并由 IM 即时失效节点能力缓存）与本机桥接 `local.workers.refresh`（广播 `node.capabilities.changed` 失效能力缓存）单飞执行。

#### Scenario: 多选开放与存量单选配置平滑兼容
- **GIVEN** 执行节点配置了多个合法执行引擎，或升级自仅含历史单选 `gateway.worker_runtime` 的节点配置
- **WHEN** 节点启动加载配置、校验保存或向 IM 上报节点能力
- **THEN** 节点拒绝保存零开放引擎或含非法引擎名的配置；存量单选节点自动读取为仅开放原单一引擎，不静默扩大开放集合
- **AND** `node.capabilities.resolve` 与 `agent.capabilities.resolve` 均零阻塞返回全部受支持引擎的开放状态、本机可执行探测状态、模型探测状态、默认模型与可用模型快照

#### Scenario: 零 Token 动态发现、本地快照缓存与独立单飞刷新
- **GIVEN** 节点已开放内置引擎及一个或多个本机已安装的外部 CLI 引擎
- **WHEN** 节点启动后台预热、用户经 Desktop 或 Agent 配置页触发独立刷新通道，或真实外部 Worker 会话在任一分区握手观察到新模型
- **THEN** 内置 DSH 直接投影节点已注册模型；Codex（`model/list`）、Claude Code（本地控制面 `initialize`）与 Antigravity（独立临时目录 `session/new` 读取 `configOptions`）均在不发送真实对话请求、零 Token 消耗前提下获取最新可用模型并由节点唯一原子写入本地快照缓存，单飞防重入、单引擎超时隔离且扇出全部活跃运行时分区
- **AND** 冷启动或暂未完成刷新时优先呈现上次成功缓存结果避免空白；新模型只要被本机 CLI 报出即直接透传可用，不依赖客户端发版硬编码
- **AND** 某外部引擎因未登录或超时未能返回完整模型列表时标记明确状态，不阻塞不填模型的常规派发，且允许高阶配置手动输入模型标识

### Requirement: Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变

Global / PA Agent 配置支持可选的 `worker_policy`：缺省（`null`）表示动态跟随所属节点当前已开放的全部引擎（默认首选优先 DSH，否则取节点开放列表首项，各引擎默认沿用其默认模型且开放全部可用模型，且在双端共享规范化下保持存量配置 fingerprint 兼容）；显式定制时可缩减为节点开放集合的非空子集、指定默认首选，并按单个引擎覆盖默认模型或收紧允许模型白名单；实时节点边界校验由节点权威执行，SingleThread 模式不受影响。

#### Scenario: 未定制的新建与存量 Global / PA Agent 动态跟随节点开放引擎
- **GIVEN** 某 Global / PA Agent 未单独定制执行引擎策略（`worker_policy` 为 `null`）
- **WHEN** 所属节点后续新勾选开放了额外的执行引擎
- **THEN** 该 Agent 自动获得新开放的执行引擎且默认首选优先保持为内置 DSH（未开放 DSH 时取节点开放列表首项），IM 与 Node 双端共享同一规范化逻辑，存量 Agent 的配置 fingerprint 不因升级发生破坏性变化

#### Scenario: 显式定制 Agent 引擎子集、默认首选与单引擎模型策略并严格校验
- **GIVEN** 用户为某 Global / PA Agent 提交显式 `worker_policy`
- **WHEN** IM 执行静态语法/模式校验与在线门禁并由节点执行权威配置校验与持久化
- **THEN** 节点验证 `allowed_runtimes` 非空且为节点当前已开放引擎的子集、`default_runtime` 属于 `allowed_runtimes`；当某引擎配置非空 `allowed_models` 白名单时，若 `default_model` 已设置则必须属于 `allowed_models`，若 `default_model` 留空则仅在该引擎已知默认模型明确属于 `allowed_models` 时放行，否则拒绝并要求显式指定属于白名单的默认模型；内置 DSH 指定的模型必须属于节点已注册模型
- **AND** 节点随后新开放引擎不会自动扩大已显式定制 Agent 的允许集合；SingleThread 模式提交非空 `worker_policy` 被拒绝，原有聊天与子代理行为保持不变
