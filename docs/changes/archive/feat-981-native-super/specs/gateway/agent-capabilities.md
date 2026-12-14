## ADDED Requirements
### Requirement: 主引擎遵守每个 Global 和 PA 的架构
#### Scenario: 直接工作与委派
- **WHEN** 助手处理聊天和后续消息
- **THEN** Native 由主引擎直接负责和自主使用可用的原生子 Agent，无 Nano Worker 指令、工具或接管。Super 保留一级 Worker、后台跟进和话题移交。两者均遵守原有消息和权限边界。
#### Scenario: 切换保护
- **WHEN** 主人切换架构
- **THEN** 有进行中的工作或话题移交时拒绝且不打断，空闲时以新执行上下文承接近期背景和未读消息，历史仍可查。明确拒绝时保留原架构；结果未定时显示待确认，恢复原操作且只切换一次。

## MODIFIED Requirements
### Requirement: Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变

以下后台策略生效和可用性检查限于 Super。Native 仅保留结构有效的策略，切回时重新校验。Global / PA Agent 配置支持可选的 `worker_policy`：缺省（`null`）表示动态跟随所属节点当前已开放的全部引擎（默认首选优先 DSH，否则取节点开放列表首项，各引擎默认沿用其默认模型且开放全部可用模型，且在双端共享规范化下保持存量配置 fingerprint 兼容）；显式定制时可缩减为节点开放集合的非空子集、指定默认首选，并按单个引擎覆盖默认模型或收紧允许模型白名单；实时节点边界校验由节点权威执行，SingleThread 模式不受影响。

#### Scenario: 未定制的新建与存量 Global / PA Agent 动态跟随节点开放引擎
- **GIVEN** 某 Global / PA Agent 未单独定制执行引擎策略（`worker_policy` 为 `null`）
- **WHEN** 所属节点后续新勾选开放了额外的执行引擎
- **THEN** 该 Agent 自动获得新开放的执行引擎且默认首选优先保持为内置 DSH（未开放 DSH 时取节点开放列表首项），IM 与 Node 双端共享同一规范化逻辑，存量 Agent 的配置 fingerprint 不因升级发生破坏性变化

#### Scenario: 显式定制 Agent 引擎子集、默认首选与单引擎模型策略并严格校验
- **GIVEN** 用户为某 Global / PA Agent 提交显式 `worker_policy`
- **WHEN** IM 执行静态语法/模式校验与在线门禁并由节点执行权威配置校验与持久化
- **THEN** 节点验证 `allowed_runtimes` 非空且为节点当前已开放引擎的子集、`default_runtime` 属于 `allowed_runtimes`；当某引擎配置非空 `allowed_models` 白名单时，若 `default_model` 已设置则必须属于 `allowed_models`，若 `default_model` 留空则仅在该引擎已知默认模型明确属于 `allowed_models` 时放行，否则拒绝并要求显式指定属于白名单的默认模型；内置 DSH 指定的模型必须属于节点已注册模型；当配置了单引擎默认 `reasoning_effort` 且目标模型已声明支持的强度集合时须属于该集合
- **AND** 节点随后新开放引擎不会自动扩大已显式定制 Agent 的允许集合；SingleThread 模式提交非空 `worker_policy` 被拒绝，原有聊天与子代理行为保持不变
