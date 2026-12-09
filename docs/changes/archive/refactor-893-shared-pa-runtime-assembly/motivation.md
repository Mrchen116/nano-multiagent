# refactor-893: 收口生产与离线评测共享的 PA 运行时装配并补充克制同步约束

## Relations

- Depends on: `feat-885`, `feat-889`
- Blocks: 无
- Related: `refactor-840`

## 原始诉求

> 反思一个问题，我们在开发的时候不就应该考虑到评测集接线可能需要更新吗，为啥需要我们人工去看，发现需要更新，才更新，而没有在开发中正常维护，这是skill的问题嘛
>
> 你合计组织，把1和2做了，2做的尽量克制，不要太重了
>
> 合理组织unit

**Agent 解读**：
- **目标 1（代码架构治本）**：将生产节点（`apps/node/src/main.ts`）与离线评测底座（`evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`）重复手抄的 Personal Assistant（PA）核心运行时装配（`GlobalAgent` + `TaskContext` + `TaskExecution` + `ProactiveCoordinator` + 逻辑时钟绑定与周期 tick + `task.execution.changed` / `task.wait.validate` 钩子）收口到 `@nano/personal-assistant` 导出的共享装配模块，并补齐 `EvaluationChat` 的后置挂载钩子与轻量合约测试防护，从构造上避免生产与评测接线静默漂移。
- **目标 2（克制的项目流程同步规则）**：在 `docs/development/change-workflow.md` 紧邻《随包内置 Skill 同步》补充精简、克制的《离线评测底座同步》小节，仅约定共享装配优先与受影响离线评测底座核对，不引入新的重型矩阵、人工豁免样板或重型独立门禁脚本。

## 澄清记录

- Q1: 是否先做项目规则止血，还是把共享装配重构与克制规则一起落地为正式 change unit？
  A: 用户明确指令“你合计组织，把1和2做了，2做的尽量克制，不要太重了”并补充“合理组织unit”，授权直接按单一 `refactor` Full unit 合理组织并端到端推进。

## 现状痛点

1. **同一套 PA 核心运行时在生产与多个离线评测宿主中被重复手抄**：
   - `apps/node/src/main.ts` 手工构造并交叉绑定 `TaskExecution`、`GlobalAgent`、`TaskContext`、`ProactiveCoordinator`、`logicalClock` 的 `useClock` / `tickNode`、`task.execution.changed` 帧与 `task.wait.validate` 命令。
   - `evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts` 各自手抄了一套独立的实例化与绑定逻辑。
   - 由于 `useClock`、`onGatewayFrame`、`taskRuntimeHooks`、`taskStop` 等均为可选钩子，当 `feat-885` 在 `apps/node/src/main.ts` 新增 `tasks.useClock`、`tasks.expireDueEventCues` 与 `task.wait.validate` 接线时，`evals/halo/service.ts` 编译无报错且测试无告警，产生静默漂移，直到 `feat-889` 人工核对才补齐 4 处缺口；而 `evals/dolphinbench/service.ts` 与 `evals/owner-chat-product.ts` 至今也未统一接入逻辑时钟与任务钩子。
2. **现有合约测试未拦截“绕过共享装配手抄接线”**：
   - `tests/contract/test_evaluation_worker_wire.py` 仅核对 Python `run.py` 与 TS `service.ts` 的 RPC op 名称一致，不核对宿主是否复用统一 PA 运行时装配。
3. **本仓开发流程文档缺少对离线评测底座的轻量反向提醒**：
   - `docs/development/change-workflow.md` 已覆盖《五端对齐矩阵》与《随包内置 Skill 同步》，但未提及修改 PA 运行时装配或离线评测宿主桥接时需同步核对 `evals/` 底座。

## 目标状态

1. `@nano/personal-assistant` 提供单一、深接口的共享装配入口 `assemblePersonalAssistantRuntime`，集中维护 `GlobalAgent`、`TaskContext`、`TaskExecution` 与显式配置的 `ProactiveCoordinator` 之间的内部交叉连线、统一时钟切换（`useClock`）、规范化逻辑时钟 tick（`tickLogicalClock`）、watcher 启停以及 `task.execution.changed` / `task.wait.validate` / `EvaluationChat` 桥接钩子。
2. `apps/im-server/src/evaluation.ts` 的 `EvaluationChat` 支持在 PA 运行时装配完成后通过 `attachTaskRuntimeHooks` 绑定网关帧与等待校验钩子，消除评测宿主的前置可变变量绕路。
3. `apps/node/src/main.ts`、`evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts` 全部切换至 `assemblePersonalAssistantRuntime`，消除手抄重复装配。
4. `tests/contract/test_evaluation_worker_wire.py` 增加轻量静态合约检查，确保生产 `apps/node/src/main.ts` 与 `evals/` 宿主不绕过 `assemblePersonalAssistantRuntime` 直接裸实例化 `GlobalAgent`、`TaskContext`、`TaskExecution` 或 `ProactiveCoordinator`。
5. `docs/development/change-workflow.md` 补充克制精简的《离线评测底座同步》小节，指向上述共享装配与合约检查，不增加冗余流程负担。

## 用户侧验收标准（不变性）

本次为面向内部运行时装配与研发流程文档的重构，不改变任何终端用户交互、IM 协议、客户端界面、模型可见提示词或评测评分口径。既有用户与评测运维人员的使用方式保持不变：Node 节点照常处理私聊/群聊、主动规划、任务停机、任务等待校验与逻辑时钟推进；HALO / DolphinBench / LongMemEval 离线评测照常运行并保持既有隔离、防泄密与结果格式。

### Requirement: 生产 Node 节点的 PA 消息、任务与主动调度行为不变

#### Scenario: 正常壁钟模式启动与停机
- **GIVEN** 节点未启用 `logicalClock`，且配置了 Global PA、外部事件源与主动规划
- **WHEN** 节点启动并随后收到停机信号
- **THEN** 节点照常启动 `TaskExecution` 到期巡检与 `ProactiveCoordinator` 轮询，停机时在关闭 DSH runtime 前停止 watcher、在关闭后停止 `GlobalAgent`，与变更前一致

#### Scenario: 隔离逻辑时钟模式推进到期与主动周期
- **GIVEN** 节点启用了 `LogicalClockController`
- **WHEN** 逻辑时钟推进到 `event_cue` 到期时间或主动规划窗口
- **THEN** `GlobalAgent`、`TaskExecution` 与 `ProactiveCoordinator` 统一读取逻辑时钟，按既有顺序触发 `expireDueEventCues`、`heartbeat.tick` 与 `proactiveCoordinator.tick`，与变更前一致

#### Scenario: 任务变更通知与等待校验链路不变
- **GIVEN** IM 服务端下发 `task.execution.changed` 通知或 `task.wait.validate` 节点命令
- **WHEN** 节点处理对应帧或命令，或用户在对话中触发任务停机
- **THEN** 节点照常执行任务恢复、schedule 等待校验与任务停机，结果与变更前一致

### Requirement: 离线评测底座运行语义与可复用性不变且不再静默分叉

#### Scenario: HALO / DolphinBench / LongMemEval 离线评测宿主通过共享装配运行
- **GIVEN** 分别启动 HALO、DolphinBench 或 LongMemEval（`owner-chat-product`）的离线评测产品宿主
- **WHEN** 评测注入历史对话/事件、推进逻辑时钟或触发 `task_graph` 网关回调
- **THEN** 各宿主经统一装配完成 `GlobalAgent` / `TaskContext` / `TaskExecution`（及 HALO 的 `ProactiveCoordinator`）联动，既有测试与单题流程通过，外部事件、任务等待校验与逻辑时钟时间保持一致

### Requirement: 研发流程新增规则克制且不阻断常规非装配变更

#### Scenario: 修改无关功能或普通文档时不增加额外样板负担
- **GIVEN** 后续变更不涉及 PA 运行时装配或离线评测底座
- **WHEN** 开发者按 `docs/development/change-workflow.md` 推进 change unit 并运行 CI
- **THEN** 无需填写新增矩阵或人工豁免声明，原有门禁行为与变更前一致

## 影响范围

- `packages/personal-assistant/src/runtime-assembly.ts`（新增共享装配模块）与 `packages/personal-assistant/src/index.ts`（导出）
- `packages/personal-assistant/tests/runtime-assembly.test.ts`（新增共享装配单元测试）
- `apps/im-server/src/evaluation.ts`（`EvaluationChat.attachTaskRuntimeHooks`）与 `apps/im-server/tests/evaluation-logical-clock.test.ts`（补充后置挂载测试）
- `apps/node/src/main.ts`（迁移到 `assemblePersonalAssistantRuntime`）
- `evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`（迁移到 `assemblePersonalAssistantRuntime` 与 `attachTaskRuntimeHooks`）
- `tests/contract/test_evaluation_worker_wire.py`（补充共享装配合约守卫）
- `docs/development/change-workflow.md`（新增克制的《离线评测底座同步》小节）
- `evals/halo/README.md`、`evals/dolphinbench/README.md`（§5/§9 简明记录共享装配收口）与 `evals/memory/README.md`（仍属 legacy 格式，仅在既有接线章节简明记录共享装配收口，不改评分口径、不迁移 9 节模板）

## 迁移与回滚策略

- **行为不变保证**：
  1. `assemblePersonalAssistantRuntime` 仅封装现有构造参数、交叉绑定、时钟切换与 tick 调用顺序，不改变 `GlobalAgent`、`TaskContext`、`TaskExecution`、`ProactiveCoordinator` 内部状态机或持久化 schema。
  2. `EvaluationChat` 保持构造函数原有 `onGatewayFrame` / `taskRuntimeHooks` 参数完全向后兼容，仅增加 `attachTaskRuntimeHooks` 方法。
  3. 回归验证覆盖 PA 单测、IM evaluation 测试、DSH evaluation 测试、Memory CLI adapter 测试、Node 构建/测试及 Python 合约测试。
- **回滚策略**：纯代码装配层与文档收敛，无数据库或配置迁移；若发现回归，可直接 revert 本 unit 提交恢复原各宿主内联构造代码，零数据风险。
