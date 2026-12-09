# bugfix-906: 修复离线评测底座逻辑时钟跳点、后台结算与沙盒工具可见面缺陷 — 技术方案

> 对齐: [incident.md](incident.md) v1

## Changelog

## 现状分析

### 涉及范围

- **DSH 评测底座（`packages/dsh-integration/src/evaluation/`）**：
  - `control.ts`：当前负责评测 UDS 控制通道与 `capEvaluationOutput` 输出限额；扩展为承载共享的评测沙盒工具隐藏辅助函数 `hideEvaluationSandboxTools`。
  - `halo-runtime.ts`：挂载于 `prospective`、`halo`、`triggerbench`、`pa_owner_boundary` 的 DSH 评测插件；新增只读 `nextDreamingAt` UDS 控制查询，并接入 `hideEvaluationSandboxTools`。
  - `halo.ts`：`NanoHaloEvaluationController` 与 `ActiveHaloSandbox`；新增只读 `nextClockEventAt()` 汇总最近活跃定时（经既有 `schedule.command(action: 'catalog')`）与下一次自动 Dreaming（经 `nextDreamingAt`）。
  - `dolphinbench-runtime.ts` 与 `runtime.ts`：分别为 `dolphinbench` 与 `memory`（`answer` 阶段）的 DSH 评测插件；接入 `hideEvaluationSandboxTools` 对齐沙盒可见工具面与 `ctx.tools.guard`。
- **顶层共享 PA 评测台（`evals/pa-eval-rig.ts`）**：
  - 持有宿主侧 `logicalNowMs`、`EvaluationChat`、`InboxStore`、`TaskExecution` 与 `ProactiveCoordinator`；升级 `advanceLogicalClock` 为宿主驱动的离散事件逐点步进原语，补齐无条件 `sandbox.idle()` 结算，并扩展 `sendOwnerMessage` 轮间预算重置。
- **评测集调用方（`evals/prospective/service.ts`、`evals/halo/service.ts`）**：
  - `evals/prospective/service.ts`：移除重复维护的 `drainClockTo` 底层时钟推进逻辑，改为复用 `rig.advanceLogicalClock`，并在跨夜中间定时停靠点保留真实到期时间戳与独立归因。
  - `evals/halo/service.ts`：复用升级后的 `rig.advanceLogicalClock`，并在 `executeContinuousScenario` 的 `dayGap >= 3` 分支中对齐 Probe 2 口径——进入 `idle_day` 白天窗口前先推进至当日 `09:00` 并清算游标，避免前日定时或跨夜活动被误计入 `crossDayIdleIntrusions`。
- **文档与回归测试**：
  - `packages/dsh-integration/tests/`、`evals/prospective/service.test.ts` 新增确定性回归测试；
  - 同步更新 `evals/prospective/README.md`、`evals/halo/README.md`、`evals/triggerbench/README.md`、`evals/dolphinbench/README.md` 与 `evals/memory/README.md` 的接线与变更记录（§5/§9 或对应既有接线章节）。

### 既有约束

- **架构红线（`AGENTS.md` / `test_runtime_dependency_contract.py`）**：仅通过 DSH 公开 exports（`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-schedule` 等）接入，严禁 fork/patch 或 private import DSH；`evals/` 与 PA 边界不绕过。
- **生产契约零回归**：
  - 未启用逻辑时钟的墙上时钟生产 `ScheduleService` 与 `skipMissed` 不得改动；
  - 既有底层单测（`proactive-dreaming-clock.test.ts`、`logical-clock-schedule-tools.test.ts`）直接调用底层 RPC `runtime.clock.advance({ nowMs, settle: true })` 并断言 `deliveredAt === nowMs` / `endedAt === night305`，底层单步 RPC 语义保持向后兼容，且不修改 `packages/product-contracts/src/runtime-rpc.ts`；
  - 生产根主会话的 `fixedTools`（含 `external_credential` 与 `dynamic_mcp`）按 [agent-capabilities.md](../../specs/gateway/agent-capabilities.md) 保持不可关闭、对子 Agent/Worker 不可见。
- **离线评测防旁路（`test_evaluation_worker_wire.py`）**：`evals/halo/service.ts`、`evals/triggerbench/service.ts`、`evals/prospective/service.ts` 继续经共享 `evals/pa-eval-rig.ts` 与 `assemblePersonalAssistantRuntime` 组装。

### 可复用能力

- **`schedule.command(action: 'catalog')`（`CronOwners.catalog`）**：已存在于 `runtime-rpc.ts` 与 `packages/dsh-integration/src/cron-owners.ts`，在逻辑时钟模式下直接只读扫描 `scheduleDomain` 返回所有 `active` / `inactive` 任务与 `scheduledAt` —— **直接复用**，无需新增 RPC 方法。
- **`Dreaming.nextAutomaticAt(agentId)` 与 `Dreaming.ownerState(agentId)`**：已存在于 `packages/dsh-integration/src/knowledge/dreaming.ts` 且已被 `dolphinbench-runtime.ts` / `evaluation/runtime.ts` 使用 —— **直接复用**，并先通过 `ownerState` / 活会话守卫保持冷启动零 I/O。
- **`@deepseek-ai/dsh-tools` 的 `agent.ctx.tools.restrict({ deny })`**：DSH 公开导出且文档明确承诺 `Restrictions intersect`；`external_credential` 与 `dynamic_mcp` 注册在 `PresetScope`（`agent.ctx` 的父作用域），天然位于 `restrictableNames` 内 —— **直接复用**，无需改动生产 `ToolSelection`。
- **`evals/pa-eval-rig.ts` 的 `advanceLogicalClock`**：已由 `halo`、`triggerbench`、`pa_owner_boundary` 共享 —— **扩展复用**，让 `prospective` 迁入并删除其分叉副本。

### 相关历史

- `feat-785-pa-proactivity`：引入逻辑时钟 `runtime.clock.advance` 与 `CronOwners.advanceClock` 单步推进。
- `feat-889` / `refactor-893` / `feat-898`：建立 `assemblePersonalAssistantRuntime`、`EvaluationChat` 逻辑时钟与共享 `evals/pa-eval-rig.ts`。
- `bugfix-901-logical-clock-schedule-tools`：将逻辑时钟 `CronOwners` 与墙上时钟 `ScheduleService` 解耦，确保 `schedule_*` 工具在逻辑时钟下稳定常驻、零 `tool-removal` 抖动。
- `feat-896` 与 `PR #685`：`prospective` 7 天真模型基线暴露了单步大跳导致 `21:00` 定时延迟至 `03:05`、挤漂 4 晚跨夜 Dreaming，以及 `dynamic_mcp` 暴露后在 `guard` 被拒的问题。

## 架构总览

改动集中在“评测宿主离散事件步进”与“评测插件原生工具隐藏”两个横切面，不触碰生产节点与 `product-contracts`：

```mermaid
flowchart LR
  subgraph Suites["离线评测集 (evals/)"]
    P["prospective/service.ts"]
    H["halo/service.ts"]
    T["triggerbench/service.ts"]
    B["pa_owner_boundary/harness.ts"]
    D["dolphinbench / memory"]
  end

  subgraph Rig["共享宿主评测台 (evals/pa-eval-rig.ts)"]
    ADV["advanceLogicalClock()\n离散事件步进 + 无条件 idle()"]
    IM["EvaluationChat / Inbox / PA Runtime\n(同步更新宿主 logicalNowMs)"]
  end

  subgraph DSH["DSH 评测底座 (packages/dsh-integration/src/evaluation/)"]
    SB["ActiveHaloSandbox\nnextClockEventAt()"]
    HR["halo-runtime.ts\nnextDreamingAt + hideTools"]
    DR["dolphinbench-runtime.ts / runtime.ts\nhideTools"]
    CTRL["control.ts\nhideEvaluationSandboxTools()"]
  end

  P --> ADV
  H --> ADV
  T --> ADV
  B --> ADV
  ADV --> IM
  ADV --> SB
  SB -- "schedule.command(catalog)" --> HR
  SB -- "UDS nextDreamingAt" --> HR
  CTRL --> HR
  CTRL --> DR
  D --> DR
```

- **Before**：调用方请求推进到 `targetMs` 时，宿主直接把 `logicalNowMs` 与 DSH 时钟一次跳到 `targetMs`，中间所有到期定时都在终点延迟交付并刷新 `dreaming.lastActivity`，同时 `runProactive = false` 路径漏掉 `sandbox.idle()`；三套评测沙盒仅靠 `ctx.tools.guard` 事后拦截 `external_credential`/`dynamic_mcp`，模型可见 `tools[]` 仍包含两者。
- **After**：宿主 `advanceLogicalClock` 循环查询 `sandbox.nextClockEventAt()`，按真实到期时刻逐点同步宿主与 DSH 时钟、交付并完整 `idle()` 结算，最后落到 `targetMs`；三套评测沙盒通过共享 `hideEvaluationSandboxTools` 在 DSH 原生 `tools.restrict({ deny })` 层隐藏禁用工具，生产 `ToolSelection` 与 `fixedTools` 零改动。

## 关键决策

### 决策 1：**离散事件逐点步进由宿主 `pa-eval-rig.ts` 驱动，底层 `runtime.clock.advance` 保持单点原子语义**

- **理由**：离线评测是双进程架构——DSH 子进程持有 Cron 与 Dreaming，宿主进程持有 `EvaluationChat`、`InboxStore`、`TaskExecution`（`expireDueEventCues`）与 `ProactiveCoordinator`。只有宿主在每个中间到期时刻同步更新 `logicalNowMs` 与 `im.setLogicalNow(stepMs)`，才能让定时回调发出的 IM 消息、任务图变更时间戳和出站归因都准确落在真实到期时刻（如 `21:00`），且允许调用方在每个中间停靠点独立重置 per-turn 预算与分步归因；同时完全保留既有低层单测对单步 `runtime.clock.advance` 的时间戳断言，无需改动 `packages/product-contracts/src/runtime-rpc.ts`。
- **拒绝备选**：在 DSH 内部 `runtime.clock.advance` 里隐式循环多步。该方案会导致宿主侧 `EvaluationChat` / `PA Runtime` 仍停留在终点时间（消息 `createdAt` 仍错写成 `03:05`）、无法在中间步重置预算与归因、且会破坏现有单步测试断言 `deliveredAt === nowMs`。
- **风险**：如果某个直接调用 `sandbox.advanceClock` 而绕过 `rig.advanceLogicalClock` 的新脚本跨大时间窗跳点，仍会得到单点行为。缓解：把 `evals/prospective/service.ts` 等全部消费方统一收口到 `rig.advanceLogicalClock`，并在 `pa-eval-rig.ts` 默认开启 `stepScheduledEvents: true`。

### 决策 2：**`nextClockEventAt()` 组合既有 `schedule.command(catalog)` 与只读 UDS `nextDreamingAt`，并施加严格单调与步数上限守卫**

- **理由**：`schedule.command(action: 'catalog')` 已在 `runtime-rpc.ts` 与 `CronOwners.catalog` 中就绪，可直接拿到全部活跃任务的 `scheduledAt`；Dreaming 只需在 `halo-runtime.ts` 增加 10 行只读 UDS handler 暴露 `dreaming.nextAutomaticAt(agentId)`（且先检查 live session 或 `ownerState` 避免提前激活冷 Agent）。两者均不触碰生产 RPC 契约。
- **防死循环守卫**：在 `advanceLogicalClock` 中记录 `lastIntermediateAt` 与步数计数（默认上限 `maxIntermediateSteps = 256`）。若某次停靠结算后 `nextAt <= lastIntermediateAt`（例如定时或 Dreaming 因异常未推进状态）或达到上限，记录清晰告警并跳出中间循环，直接收口到 `targetMs`，确保评测绝不卡死。
- **风险**：若同一时间戳存在多个定时，或单次定时回调又创建了更早于 `targetMs` 的新定时，循环会在结算后重新查询 `nextClockEventAt()`，新定时将被自然纳入后续停靠，已取消定时将被跳过。

### 决策 3：**评测沙盒通过 `agent.ctx.tools.restrict({ deny })` 隐藏 `external_credential` / `dynamic_mcp`，零改动生产 `fixedTools`**

- **理由**：`external_credential` 与 `dynamic_mcp` 注册在 `PresetScope`（`agent.ctx` 的父作用域），天然位于 DSH `restrictableNames` 中；`@deepseek-ai/dsh-tools` 公开文档保证同一及祖先作用域链上的 `restrict()` 取交集。通过在 `packages/dsh-integration/src/evaluation/control.ts` 提供 `hideEvaluationSandboxTools(ctx, SANDBOX_HIDDEN_INFRA_TOOLS)`，在 `agent/created` 时对目标 Agent 追加 `restrict({ deny })`（仅针对实际存在的可限制工具名子集）并在 `system-prompt/assemble` 中过滤对应 `tool:*` 段落，可在首次发往模型的请求前彻底消除这两个禁用工具，不产生 `tool-removal` 消息，且完全不影响生产 `ToolSelection` 和 `fixedTools`。原有 `ctx.tools.guard` 保留作为纵深防御。
- **拒绝备选**：
  1. 修改 `packages/product-contracts/src/capabilities.ts` 或 `ToolSelection.refresh` 允许配置关闭 `fixedTools`：会削弱生产契约 [agent-capabilities.md](../../specs/gateway/agent-capabilities.md) 明确规定的根固定工具不可关闭不变量；
  2. 仅在 `agent/request` 回调里粗暴过滤 `request.tools`：会绕过 DSH `tool-registry` 状态一致性，且无法同步清理 `system-prompt` 段落。
- **风险**：若在未挂载 `nanoCredentials` / `nanoDynamicMcp` 的精简测试上下文中盲目传 `deny: ['external_credential', 'dynamic_mcp']`，DSH `restrict()` 会因未知工具名抛错。缓解：调用 `restrict({ deny })` 前先与 `agent.ctx.tools.schemas(agent)` 求交集，仅对实际注册存在的工具调用 `restrict`。

### 决策 4：**统一 `pa-eval-rig.ts` 无条件 `idle()` 结算，收口 `prospective` 重复实现并补齐 `HALO` `idle_day` 晨间清账**

- **理由**：`paRuntime.tickLogicalClock(..., { runBackground: true })` 在 `runProactive = false` 时仍可能触发 `expireDueEventCues` 或后台收件箱唤醒，无条件 `await sandbox.idle()` 可根除与下轮 `beginTurn` / `receive` 的并发竞态。`prospective/service.ts` 删除重复的 `drainClockTo` 底层步骤并改用 `rig.advanceLogicalClock` 的 `beforeStep` / `onStepSettled` 钩子；`halo/service.ts` 在 `dayGap >= 3` 进入 `idle_day` 前与 Probe 2 对齐，先推进至静默日 `09:00` 并 `pushSlice('overnight_dream', ...)` 清算前日游标，杜绝前日定时误计为 `crossDayIdleIntrusions`。
- **风险**：`HALO` `dayGap >= 3` 场景会多出一个 `09:00` 前的 `overnight_dream` 清算切片（与 Probe 2 保持一致），不影响总事件数和现有评分区间，反而消除了假阳性干扰。

## 接口与数据流

### 新增/更新的模块接口

1. **`packages/dsh-integration/src/evaluation/control.ts`**
   ```ts
   export const SANDBOX_HIDDEN_INFRA_TOOLS = ['external_credential', 'dynamic_mcp'] as const;

   export function hideEvaluationSandboxTools(
     ctx: Context,
     toolNames: readonly string[] = SANDBOX_HIDDEN_INFRA_TOOLS,
     options?: { shouldHide?: (agent: Agent) => boolean },
   ): void;
   ```
2. **`packages/dsh-integration/src/evaluation/halo-runtime.ts`（UDS control peer）**
   - `peer.handle('nextDreamingAt', async () => Promise<{ nextAt?: number }>)`
3. **`packages/dsh-integration/src/evaluation/halo.ts`（`ActiveHaloSandbox`）**
   - `nextClockEventAt(): Promise<{ scheduleAt?: number; dreamingAt?: number; nextAt?: number }>`
4. **`evals/pa-eval-rig.ts`（`MountedPaEvalRig`）**
   ```ts
   export interface LogicalClockStepInfo {
     timeMs: number;
     isFinal: boolean;
     kind: 'schedule' | 'dreaming' | 'target';
   }

   export interface AdvanceLogicalClockOptions {
     runProactive?: boolean;
     stepScheduledEvents?: boolean;
     maxIntermediateSteps?: number;
     beforeStep?: (step: LogicalClockStepInfo) => Promise<void> | void;
     onStepSettled?: (step: LogicalClockStepInfo & { expiredEventCues: number }) => Promise<void> | void;
   }

   export interface AdvanceLogicalClockResult {
     nowMs: number;
     expiredEventCues: number;
     intermediateStops: number;
   }

   // MountedPaEvalRig:
   advanceLogicalClock: (
     targetMs: number,
     options?: boolean | AdvanceLogicalClockOptions,
   ) => Promise<AdvanceLogicalClockResult>;
   ```

### 核心时序：跨夜推进（`18:00` → 次日 `03:05`，含 `21:00` 定时 + `03:00` Dreaming）

```mermaid
sequenceDiagram
  participant Suite as Eval Suite (prospective / HALO / TriggerBench)
  participant Rig as pa-eval-rig.advanceLogicalClock
  participant IM as EvaluationChat + PA Runtime
  participant DSH as ActiveHaloSandbox / DSH Runtime

  Suite->>Rig: advanceLogicalClock(次日 03:05, { runProactive: false, beforeStep, onStepSettled })
  Rig->>DSH: nextClockEventAt()
  DSH-->>Rig: { scheduleAt: 21:00, dreamingAt: 次日 03:00, nextAt: 21:00 }

  Note over Rig,DSH: 中间停靠 1 (kind='schedule', timeMs=21:00)
  Rig->>Suite: beforeStep({ timeMs: 21:00, isFinal: false, kind: 'schedule' })
  Rig->>IM: setLogicalNow(21:00)
  Rig->>DSH: runtime.clock.advance(21:00, settle: true)
  Note right of DSH: 21:00 定时准点触发，IM 出站时间戳 = 21:00<br/>dreaming.lastActivity = 21:00 (quietAt = 21:30)
  Rig->>IM: paRuntime.tickLogicalClock(21:00, { runProactive: false, runBackground: true })
  Rig->>DSH: idle()
  Rig->>Suite: onStepSettled({ timeMs: 21:00, isFinal: false, kind: 'schedule', expiredEventCues })

  Rig->>DSH: nextClockEventAt()
  DSH-->>Rig: { scheduleAt: 次日 11:00, dreamingAt: 次日 03:00, nextAt: 次日 03:00 }

  Note over Rig,DSH: 中间停靠 2 (kind='dreaming', timeMs=次日 03:00)
  Rig->>Suite: beforeStep({ timeMs: 03:00, isFinal: false, kind: 'dreaming' })
  Rig->>IM: setLogicalNow(03:00)
  Rig->>DSH: runtime.clock.advance(03:00, settle: true)
  Note right of DSH: 03:00 >= quietAt(21:30)，跨夜 Dreaming 准点完成！
  Rig->>IM: paRuntime.tickLogicalClock(03:00, { runProactive: false, runBackground: true })
  Rig->>DSH: idle()
  Rig->>Suite: onStepSettled({ timeMs: 03:00, isFinal: false, kind: 'dreaming', expiredEventCues })

  Rig->>DSH: nextClockEventAt()
  DSH-->>Rig: { scheduleAt: 次日 11:00, dreamingAt: 后日 03:00, nextAt: 次日 11:00 (> 03:05) }

  Note over Rig,DSH: 最终停靠 (kind='target', timeMs=次日 03:05)
  Rig->>IM: setLogicalNow(03:05) + advanceClock(03:05) + tickLogicalClock(03:05) + idle()
  Rig-->>Suite: { nowMs: 03:05, expiredEventCues, intermediateStops: 2 }
```

### Agent Context 影响说明（评测沙盒工具可见面）

本 unit 修改了离线评测沙盒中暴露给主 Agent 的工具列表与定时触发时的当前时间上下文：

- **Consumer**：离线评测沙盒内的 PA / Global 主会话模型（`prospective`、`halo`、`triggerbench`、`pa_owner_boundary`、`dolphinbench`、`memory` `answer` 阶段）；真实生产 Agent 与 Dreaming 维护会话均不受影响。
- **Context Lifecycle**：
  1. 在评测沙盒 Agent 创建时（`agent/created`）即通过 `agent.ctx.tools.restrict({ deny })` 摘除 `external_credential` 与 `dynamic_mcp`，并随 Agent 生命周期自动清理，不产生运行中动态增删或 `tool-removal` developer 消息；
  2. 定时提醒在真实 `scheduledAt` 时刻注入根会话，模型看到的当前本地时间与定时触发时间一致（消除“03:05 收到 21:00 提醒”的伪时间错位）。
- **Model-Visible Before / After**：
  - **Before**：评测沙盒首次 `requests.jsonl` 的 `tools[]` 包含 `external_credential` 和 `dynamic_mcp`，但调用即返回 `Tool dynamic_mcp is not enabled inside ... sandbox`；跨夜跳点后定时提醒在 `03:05` 注入且 `deliveredAt` 错写为 `03:05`。
  - **After**：评测沙盒首次及后续全部 `requests.jsonl` 的 `tools[]` 不含 `external_credential` 和 `dynamic_mcp`（零 `tool-removal` 块、零无效探测拦截）；定时提醒在 `21:00` 注入且 `deliveredAt`、IM 消息 `createdAt` 均为 `21:00`。
- **Interactions**：
  - 与 `ToolSelection.refresh()` 交互：DSH `tools.restrict` 取交集，刷新业务工具白名单或挂载/卸载 MCP 工具时不会重新暴露 `external_credential` / `dynamic_mcp`；
  - 与 `bugfix-901` 交互：`schedule_*` 工具继续常驻可见，无 `tool-removal` 抖动；
  - 与 `ctx.tools.guard` 交互：原 `guard` 保留，作为执行期纵深防御。
- **Validation**：在回归测试中直接检查底层捕获的 LLM 请求 `tools[]` 与 `messages` 轨迹（`requests.jsonl` / `llm-calls.jsonl`），分别验证三套评测沙盒均不含被禁工具且无 `tool-removal`，同时验证生产模式（未挂载评测 plugin）仍保留 `external_credential` 与 `dynamic_mcp`。

## 五端对齐矩阵

本 unit 仅修改离线评测底座（`packages/dsh-integration/src/evaluation/` 与 `evals/`）及对应测试与评测文档，不触及共享协议、IM 客户端接口、前端视图或生产节点逻辑，五端均豁免同步：

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 不改动 `src/IM/frontend/` 或共享聊天协议 | N/A |
| `Desktop (macOS)` | `platform-exempt` | 不改动 `apps/desktop/` 宿主、IPC 或前端视图 | N/A |
| `Desktop (Windows)` | `platform-exempt` | 不改动 Windows 桌面端宿主、路径或安装器 | N/A |
| `iOS` | `platform-exempt` | 不改动 `src/IM/ios/` 原生客户端代码或协议 | N/A |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/` 生产运行时、CLI 或默认产品 `fixedTools` / `ScheduleService` 行为；仅修复离线评测隔离底座 | `packages/dsh-integration` 与 `evals/` 确定性回归测试 + 契约测试 |

## 随包内置 Skill 与离线评测底座同步

- **随包内置 Skills**：本次不新增、重命名、移除或改变任何生产工具参数、Feature 依赖或产品行为，无需修改 `packages/personal-assistant/assets/skills/`。
- **离线评测底座同步**：本次改动直接作用于 `packages/dsh-integration/src/evaluation/` 与 `evals/pa-eval-rig.ts`，按 [change-workflow.md](../../development/change-workflow.md#离线评测底座同步) 同步核对并更新全部受影响宿主（`evals/prospective/service.ts`、`evals/halo/service.ts`、`evals/triggerbench/service.ts`、`evals/pa_owner_boundary/harness.ts`、`evals/dolphinbench/service.ts`）及对应评测集 `README.md` 的接线说明，并通过 `tests/contract/test_evaluation_worker_wire.py` 与 `tests/contract/test_eval_suite_readme_contract.py` 验收。

## 本次审查安排

本次改动均集中在离线评测底座代码与评测沙盒模型可见工具/时间上下文，共享同一批 diff、单测与原始请求轨迹产物，合并为一个独立审查编组，避免不必要拆组：

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码与评测上下文审查 | 1. 宿主离散事件步进、防死循环守卫、无条件 `idle()` 结算及 `prospective`/`HALO` 归因收口是否正确闭合，是否严格保持 DSH 公开导出边界与生产零回归？<br>2. 三套评测沙盒（`halo-runtime`、`dolphinbench-runtime`、`evaluation/runtime`）实际发给模型的 `tools[]` 是否彻底隐藏 `external_credential` / `dynamic_mcp` 且无 `tool-removal` 抖动，同时真实生产主会话 `fixedTools` 完整保留？ | `change-code-review` + `agent-context-review`（阶段 4，M1 完成后单次合并执行） | 独立审查者核对冻结提交 diff、新旧 Vitest / Pytest 全套验证结果，以及回归测试落盘的原始请求快照（`requests.jsonl` / `llm-calls.jsonl`）中的 `tools[]`、定时 `deliveredAt` 与 Dreaming 触发记录 |

## 契约层增量 (delta-spec)

- `gateway`（`docs/specs/gateway/`）：`no spec delta` — 本 unit 仅修复离线评测隔离插件与评测宿主驱动（`packages/dsh-integration/src/evaluation/` 与 `evals/`），不改变生产墙上时钟 `ScheduleService`、不改变生产 `Dreaming` 规则，也不改变生产根主会话 `fixedTools` 不可关闭契约。
- `im`（`docs/specs/im/`）：`no spec delta` — 未触及 IM 服务端协议或客户端行为。

## 风险与回退

- **风险 1（高频周期定时在极大时间跨度下触发步数过多）**：若被测 PA 误创建 `every_seconds: 60` 的定时且评测一次跳 7 天，逐点步进会触发大量停靠。缓解：`maxIntermediateSteps`（默认 `256`）与无进展守卫可防止无限循环并记录告警；测试中显式验证上限守卫行为。
- **风险 2（`halo-runtime` 在 `beginTurn` 预算模式下多次中间定时耗尽默认预算）**：缓解：`prospective/service.ts` 与 `pa-eval-rig.ts` 的 `sendOwnerMessage` 均在 `beforeStep` 回调中为每个停靠点重置 per-turn 预算；`HALO` episode/lifecycle 使用总事件预算而非单步硬复位，与现有预算口径一致。
- **风险 3（评测沙盒隐藏工具误伤生产或非预期作用域）**：缓解：`hideEvaluationSandboxTools` 仅在离线评测 profile 插件内挂载，且支持 `shouldHide` 排除 `dreaming-*`；通过生产模式回归测试守卫 `fixedTools` 完整保留。
- **回退方案**：全部改动局限在评测底座与测试，单个 PR 回滚即可完整恢复原行为，无数据或配置迁移残留。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。本 unit 全部改动为离线评测运行时库、评测驱动与确定性回归测试，无需启动产品常驻网关或前端服务。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**：在 unit worktree 内直接复跑构建、类型检查、确定性 Vitest 回归测试（含落盘的 `requests.jsonl` 原始模型请求检查）与仓库契约测试（`pytest tests/contract/` 与 `./scripts/docs-check`）；无需外网 LLM 凭据或真模型调用。

**验收前置**：无（全部验证基于本地 mock LLM fixture 与隔离临时沙盒完成）。

## Milestones

单一 `M1` 即可完整闭合 3 项紧密耦合的评测底座修复、跨套件接入与回归测试，不按层机械拆分：

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 修复离线评测底座逻辑时钟逐点步进、后台结算与沙盒工具可见面 | 无 | A | `packages/dsh-integration/src/evaluation/{control,halo-runtime,halo,dolphinbench-runtime,runtime}.ts`、`evals/pa-eval-rig.ts`、`evals/prospective/service.ts`、`evals/halo/service.ts`、对应回归测试及受影响评测集 `README.md` | **`[reviewer]`**<br>1. 单次跨夜推进（`18:00` → 次日 `03:05`）先在 `21:00` 准点交付定时（DSH `deliveredAt`、IM `createdAt` 均为 `21:00`），再在 `03:00` 准点完成跨夜 Dreaming，不再挤漂到白天；单次跨越多次周期定时逐点触发不折叠，已取消/修改的后续定时不再误触发；<br>2. `advanceLogicalClock(..., false)` 在触发后台唤醒/过期收口后完整等待空闲结算再返回；`evals/prospective/service.ts` 不再保留分叉时钟推进逻辑；`evals/halo/service.ts` 静默日采样不把前日定时计为误打扰；<br>3. `halo-runtime`、`dolphinbench-runtime` 与 `evaluation/runtime`（`answer` 阶段）实际发给模型的 `tools[]` 均不含 `external_credential` 与 `dynamic_mcp`（零 `tool-removal`、零 `disallowed_tool`），且生产主会话 `fixedTools` 完整保留。<br>**`[worker]`**<br>1. 先写失败复现测试覆盖上述 3 类缺陷，修复后全部转绿，且包含步数上限/无进展守卫单测；<br>2. `pnpm build`、`pnpm typecheck`、受影响 Vitest 测试套件（`packages/dsh-integration/tests/` 相关逻辑时钟/能力/评测用例 + `evals/prospective/service.test.ts` + 新增回归测试）、`pytest tests/contract/`（含 `test_runtime_dependency_contract.py`、`test_evaluation_worker_wire.py`、`test_eval_suite_readme_contract.py`）与 `./scripts/docs-check` 全绿；<br>3. 受影响评测集 `README.md` §5/§9（或对应接线节）同步更新，且保存测试捕获的原始 `requests.jsonl` 轨迹验证证据供 G1 独立审查复核。 |
