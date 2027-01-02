## MODIFIED Requirements

### Requirement: Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变

以下后台策略生效和可用性检查限于 Super。Native 仅保留结构有效的策略，切回时重新校验。Global / PA Agent 配置支持可选的 `worker_policy`：缺省（`null`）表示动态跟随所属节点当前已开放的全部引擎（只取兼容项，优先同款主引擎，否则按节点默认顺序，各引擎默认沿用其默认模型且开放全部可用模型，且在双端共享规范化下保持存量配置 fingerprint 兼容）；显式定制时可缩减为节点开放集合的非空子集、指定默认首选，并按单个引擎覆盖默认模型或收紧允许模型白名单；实时节点边界校验由节点权威执行，SingleThread 模式不受影响。

#### Scenario: 未定制的新建与存量 Global / PA Agent 动态跟随节点开放引擎
- **GIVEN** 某 Global / PA Agent 未单独定制执行引擎策略（`worker_policy` 为 `null`）
- **WHEN** 所属节点后续新勾选开放了额外的执行引擎
- **THEN** 该 Agent 自动获得新开放且兼容的执行引擎且首选已开放且兼容的同款主引擎，否则按节点默认顺序，IM 与 Node 双端共享同一规范化逻辑，存量 Agent 的配置 fingerprint 不因升级发生破坏性变化

#### Scenario: 显式定制 Agent 引擎子集、默认首选与单引擎模型策略并严格校验
- **GIVEN** 用户为某 Global / PA Agent 提交显式 `worker_policy`
- **WHEN** IM 执行静态语法/模式校验与在线门禁并由节点执行权威配置校验与持久化
- **THEN** 节点验证 `allowed_runtimes` 非空且为节点当前已开放引擎的子集、`default_runtime` 属于 `allowed_runtimes`；当某引擎配置非空 `allowed_models` 白名单时，若 `default_model` 已设置则必须属于 `allowed_models`，若 `default_model` 留空则仅在该引擎已知默认模型明确属于 `allowed_models` 时放行，否则拒绝并要求显式指定属于白名单的默认模型；内置 DSH 指定的模型必须属于节点已注册模型；当配置了单引擎默认 `reasoning_effort` 且目标模型已声明支持的强度集合时须属于该集合
- **AND** 节点随后新开放引擎不会自动扩大已显式定制 Agent 的允许集合；SingleThread 模式提交非空 `worker_policy` 被拒绝，原有聊天与子代理行为保持不变

#### Scenario: 主引擎选择与后台开放范围独立
- **WHEN** 新建或切换到 Super，或首次定制模型、白名单或推理强度
- **THEN** 主引擎不自动加入后台开放范围，须至少有一个兼容开放项。首次定制模型沿用当前有效首选，失效的显式首选须修订，不静默替换。
