# Delta Spec: gateway (agent-capabilities)

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-850-remote-node-worker-runtimes`

## ADDED Requirements

### Requirement: 在线节点支持免重启热更新开放执行引擎集合与工具审批模型

执行节点常规能力读取（`node.capabilities.resolve` / `agent.capabilities.resolve`）除返回引擎探测快照外，一并返回当前节点工具审批模型（`tool_approval_model`，未配置时为 `null`，表示跟随各助手自身模型）；在线节点支持经远端控制面或 Desktop 本机桥接对 `worker_runtimes` 与 `tool_approval_model` 执行权威校验、串行原子落盘与免重启热生效，将最新开放引擎目录、活跃会话委派配置与审批模型路由实时生效至全部活跃分区及待启分区投影，并通知 IM 刷新能力缓存，不中断运行中的 Agent 与既有 Worker。

#### Scenario: 在线节点免重启热更新开放引擎集合与工具审批模型
- **GIVEN** 执行节点在线、未处于版本升级切换或恢复拦截态，且存在活跃或待启运行时分区及已绑定 Agent
- **WHEN** 节点拥有者经远端控制面或 Desktop 本机桥接更新 `worker_runtimes`（至少保留 1 个合法引擎）或更新/清除 `tool_approval_model`（非空时须属于节点当前已注册模型）
- **THEN** 节点在共享串行写队列内完成校验与原子落盘，无需重启守护进程即可将最新引擎目录、分区内存 Agent 配置投影与审批模型路由实时生效（若新开放了未探测的外部 CLI，则立即返回当前快照并异步触发单飞探测刷新后再次广播），同时通知 IM 失效能力缓存
- **AND** 即使并发触发模型服务保存/删除，串行写队列与权威字段保留机制确保 `tool_approval_model` 不被旧草稿静默覆盖；若提交零引擎、非法引擎名或未注册审批模型，节点拒绝写入并返回明确错误码，不破坏既有配置
