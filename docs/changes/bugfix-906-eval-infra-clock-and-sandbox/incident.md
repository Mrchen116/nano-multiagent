# bugfix-906: 修复离线评测底座逻辑时钟跳点、后台结算与沙盒工具可见面缺陷

## Relations

- Related: [feat-785-pa-proactivity](../archive/feat-785-pa-proactivity/design.md)
- Related: [feat-889-pmbench-prospective-eval](../archive/feat-889-pmbench-prospective-eval/spec.md)
- Related: [refactor-893-shared-pa-runtime-assembly](../archive/refactor-893-shared-pa-runtime-assembly/motivation.md)
- Related: [feat-896-prospective-proactivity-bench](../archive/feat-896-prospective-proactivity-bench/spec.md)
- Related: [feat-898-triggerbench-pa-eval](../archive/feat-898-triggerbench-pa-eval/spec.md)
- Related: [bugfix-901-logical-clock-schedule-tools](../archive/bugfix-901-logical-clock-schedule-tools/fix.md)
- Related: [PR #685](https://github.com/Mrchen116/nano-multiagent/pull/685)（`prospective` 7 天基线实跑暴露时钟跳点与 `dynamic_mcp` 拦截）

## 原始报告

用户原话：

> [Thread: 评测集衡量Agent主动性升级; ref=thread_13a45818-053b-4218-bec6-2fb5f1e79e50] 发现了评测基础设施的问题，帮我分析下，如果有问题的话，估计其他评测集也有这个问题

> 立unit做评测底座修复。不用你做`NanoApproval` 审批上下文瘦身。

关联线程 [评测集衡量Agent主动性升级](t3-thread://v2/87a288c3-131e-4aa8-97b2-ce13395f3e9e/13a45818-053b-4218-bec6-2fb5f1e79e50) 现场摘要（`prospective-d7-683df70d6` 7 天全量真模型归档，本机定位 `~/.cache/nano-evals/runs/prospective-d7-683df70d6`）：

- 周三～周六（6 月 3–6 日）当日最后事件在 `21:00` 之前，离线评测随后直接把逻辑时钟跳至次日 `03:05`；PA 原先设定的每日 `21:00` 哮喘用药提醒延迟 6 小时到次日凌晨 `03:05` 才被触发，且本应在该 `03:05` 空闲窗口完成的跨夜 Dreaming 连续 4 晚被挤漂到次日白天 `07:00`/`08:00` 执行。
- 7 天主链路 + 冷窗探针中，`dynamic_mcp` 完整暴露在发给模型的 `tools[]` schema 中，却在执行期被评测沙盒白名单拦截为 `disallowed_tool`（共 6 次无效探测）。

## 澄清记录

- Q1: 本 unit 是否同时纳入原线程中排查出的生产侧问题（`NanoApproval` `codex` 模式审核上下文滚雪球、`schedule_create` 拒绝 `HH:mm`）？
  A(原话): 立unit做评测底座修复。不用你做`NanoApproval` 审批上下文瘦身。
  Agent 解读: 本 unit 严格聚焦**共享离线评测基础设施底座**的 3 类跨评测集缺陷（逻辑时钟离散事件逐点推进、共享 rig 后台结算与时钟推进统一、评测沙盒模型可见工具与执行期 guard 对齐），不改动生产 `NanoApproval` 上下文管理、不改动生产 `schedule_create` 入参规范化，也不改变真实生产环境的默认行为契约。

## 现象与复现

### 现象 1：逻辑时钟单步大跳导致中间定时迟到/折叠，并连锁击穿 `03:05` Dreaming `quietMs`

1. **实跑证据（`evals/prospective/` 7 天基线 `prospective-d7-683df70d6`）**：
   - 周一、周二、周日数据集中正好在 `21:00` 存在事件，逻辑时钟停在 `21:00`，每日 `21:00` 提醒准点触发，次日 `03:05` Dreaming 全部正常夜间完成（`overnight = 30`）。
   - 周三～周六最后一个事件早于 `21:00`，随后时钟一脚跳到次日 `03:05`。`21:00` 的定时在 `03:05` 才被交付并注入主会话，进而把 Dreaming 的 `lastActivity` 刷新为 `03:05`，导致 `quietAt = 03:05 + 30min = 03:35`，直接使 `03:05` 的 Dreaming 与 `03:30` 的换窗前推进双双未过静默期而跳过，连续 4 天漂移至次日白天补跑（`daytime = 65`）。
   - 周四 `11:40`、周五 `11:49:59`、周日 `12:59:59` 同样出现 `11:00` 每日定时被拖到后续事件时刻才触发的现象。
2. **最小复现路径**：
   - 启动启用离线逻辑时钟（`initialLogicalNowMs`）与 `cron_scheduling: true` 的隔离评测运行时，在 `T0 = 18:00` 创建一个 `21:00` 触发的每日或一次性定时任务。
   - 调用一次时钟推进直接跳至次日 `T1 = 03:05`。
   - **预期**：时钟先在 `21:00` 停靠并交付该定时（且其 `deliveredAt` 与运行期间模型看到的当前时间均为 `21:00`），结算后再推进到 `03:05`；此时距离 `21:00` 已超过 30 分钟 `quietMs`，`03:05` Dreaming 正常执行。若跨多天跳点，中间每一天的定时或周期事件应按真实到期时刻依次触发而不被静默吞并。
   - **实际**：`21:00` 定时延迟至 `03:05` 交付，`lastActivity` 被改写为 `03:05`，`03:05` Dreaming 因 `quiet = false` 被跳过；跨多天的周期定时被压缩为终点单次触发。

### 现象 2：评测沙盒暴露禁用工具 schema，导致模型反复探测并污染 `deniedTools`

1. **实跑证据**：
   - `prospective-d7-683df70d6` 中 `req#0` 发给模型的 `tools[]` 包含 `dynamic_mcp`（以及 `external_credential`），模型在 7 天主链路 + 冷窗内累计尝试调用 `dynamic_mcp({ action: "list" })` 6 次，全部在执行期触发 `disallowed_tool`。
   - `evals/triggerbench/` 100 题基线报告（[2026-12-08-bc29265-base100.md](../../../evals/triggerbench/runs/2026-12-08-bc29265-base100.md)）同样记录了 `deniedTools=12`。
2. **最小复现路径**：
   - 启动任意使用 `halo-runtime`、`dolphinbench-runtime` 或 `evaluation/runtime`（`answer` 阶段）的离线评测沙盒，检查首轮发给模型的 `tools[]` 列表。
   - **预期**：评测沙盒执行期 `ctx.tools.guard` 明确禁止调用的宿主基础设施工具（`dynamic_mcp`、`external_credential`）不应出现在模型可见 `tools[]` schema（及相关提示段）中。
   - **实际**：两者因属于生产 `fixedTools` 而始终出现在 `tools[]` 中，模型一调用即被 `guard` 拒绝并计入 `deniedTools`。

### 现象 3：`pa-eval-rig.ts` 后台结算缺失与评测时钟推进实现分叉

1. **现场证据**：
   - [pa-eval-rig.ts](../../../evals/pa-eval-rig.ts) 的 `advanceLogicalClock(targetMs, runProactive = true)` 在 `paRuntime.tickLogicalClock(logicalNowMs, { runProactive, runBackground: true })` 之后，仅在 `if (runProactive)` 为真时调用 `await sandbox.idle()`。
   - `sendOwnerMessage`、`evals/halo/service.ts` 多处时间点推进及 `evals/pa_owner_boundary/harness.ts` 均以 `runProactive = false` 调用该方法；一旦 `tickBackground()` 或过期 `event_cue` 触发了根会话运行，尚未结算完成便直接进入下一轮 `beginTurn(..., { resetTurn: true })` 与用户消息投递，存在归因串轮与竞态风险。
   - `evals/prospective/service.ts` 另行手写了 `drainClockTo`，未复用 `pa-eval-rig.ts` 的共享时钟推进，导致底座修复难以一次生效。

## 影响范围

本次问题仅影响离线评测基础设施与评测保真度，**不涉及真实生产用户数据损坏**。全仓 10 个评测集的受影响盘点如下：

| 评测集 | 共享底座 | 开启 `cron_scheduling` | 问题 1（跳点时钟 / 定时迟到 / Dreaming 偏移） | 问题 2（禁用 `fixedTools` 暴露后被拒） | 问题 3（`runProactive=false` 漏 `idle` / 双份推进） | 主要影响 |
|---|---|---:|---|---|---|---|
| `evals/prospective/` | `pa-eval-rig` + `halo-runtime` | 是 | **高（已复现）** | **中（已复现 6 次）** | **中（未复用共享推进）** | 定时迟到 6h、4 晚跨夜 Dreaming 漂到白天、无效 `dynamic_mcp` 探测 |
| `evals/halo/`（T2 Episode & T3 Lifecycle） | `pa-eval-rig` + `halo-runtime` | 是 | **高（同构风险）** | **中** | **中** | 同日大间隔定时归因错位；跨天跳 `03:05` 同链路挤掉 Dreaming 与 `03:20 proactive_nightly`；`dayGap >= 3` 跳 `idle_day` 可能把前日定时误计为 `crossDayIdleIntrusions` |
| `evals/triggerbench/` | `pa-eval-rig` + `halo-runtime` | 是 | **中～高** | **中（基线 `deniedTools=12`）** | **中** | 轮间跨小时/跨天时定时拖至下轮才响；跨午夜题未按点步进导致白天跑 Dreaming 或撞 `quietMs` |
| `evals/pa_owner_boundary/` | `pa-eval-rig` + `halo-runtime` | 是 | 低（单案仅跨数分钟） | **中** | 低 | 共享 `halo-runtime` 工具暴露与 `advanceLogicalClock` |
| `evals/dolphinbench/` | `dolphinbench-runtime` | 否 | 不受影响（已有 `nextAutomaticAt` 循环） | **中** | 不涉及 | 模型可见 `dynamic_mcp` / `external_credential` 却被 `guard` 拒绝 |
| `evals/memory/` | `evaluation/runtime.ts` | 否 | 不受影响（已有 `nextAutomaticAt` 循环） | **中（`answer` 阶段）** | 不涉及 | `answer` 阶段模型可见 `dynamic_mcp` / `external_credential` 却被 `guard` 拒绝 |
| `evals/agent_coordination/`、`pa_disclosure_review/`、`spec_design_alignment/`、`intelligent-ui/` | 独立 harness | 否 | 不涉及 | 不涉及 | 不涉及 | 不使用上述逻辑时钟与 PA 隔离沙盒 |

## 根因分析（RCA）

### 1. 直接原因

1. **`runtime.clock.advance` 与 `CronOwners.advanceClock` 只做终点批量扫描，缺乏事件驱动步进**：
   - [packages/dsh-integration/src/index.ts](../../../packages/dsh-integration/src/index.ts) 的 `runtime.clock.advance` 直接将 `this.logicalNowMs` 赋值为终点 `value.nowMs`，随后一次性调用 `this.cron.advanceClock(..., value.nowMs, ...)` 与 `dreaming.tick(agentId, value.nowMs)`。
   - [packages/dsh-integration/src/cron-owners.ts](../../../packages/dsh-integration/src/cron-owners.ts) 的 `advanceClock` 未提供最早到期时间查询接口，也未在到期点 `scheduledAt` 处停靠，导致所有到期任务都在终点时刻交付、重复任务被 `resolveRecurringOccurrence` 折叠；交付时 `session/event` 触发 [packages/dsh-integration/src/knowledge/dreaming.ts](../../../packages/dsh-integration/src/knowledge/dreaming.ts) 的 `recordActivity(agentId)`，把 `lastActivity` 设成终点时刻，直接破坏随后 `dreaming.tick` 的 `quietMs` 判断。
2. **评测沙盒仅在执行期 `ctx.tools.guard` 拦截禁用工具，未与可见工具集同步**：
   - [packages/product-contracts/src/capabilities.ts](../../../packages/product-contracts/src/capabilities.ts) 定义 `rootCredentialTools = ['external_credential', 'dynamic_mcp']` 为全部根主会话的 `fixedTools`，[packages/dsh-integration/src/capabilities.ts](../../../packages/dsh-integration/src/capabilities.ts) 的 `ToolSelection.refresh` 在拼装可见集合时无条件并入 `...fixed`。
   - 三个离线评测 plugin（`halo-runtime.ts`、`dolphinbench-runtime.ts`、`evaluation/runtime.ts`）出于沙盒隔离禁止这两项工具，但只在 `ctx.tools.guard` 执行期拒绝，未在评测沙盒的模型可见工具集合中将其摘除。
3. **共享 rig 时钟推进缺少无条件结算且存在双份实现**：
   - [evals/pa-eval-rig.ts](../../../evals/pa-eval-rig.ts) 误以为 `runProactive = false` 时 `tickLogicalClock(..., { runBackground: true })` 不会唤醒主会话，因而跳过了 `await sandbox.idle()`。
   - [evals/prospective/service.ts](../../../evals/prospective/service.ts) 因需要接收 `expiredEventCues` 统计与自定义出站归因，未扩展并复用 `pa-eval-rig.ts`，而是复制了一份 `drainClockTo`。

### 2. 为什么这种错误能溜进来

- 早期逻辑时钟单测（如 `proactive-dreaming-clock.test.ts`、`logical-clock-schedule-tools.test.ts`）每次推进只跨越单个已知时间点，未测试“单次大跳跨越 21:00 定时 + 03:05 Dreaming 静默窗口”或“单次大跳跨越多个周期定时”的组合场景。
- 评测套件单测关注功能跑通与防真值泄漏，未断言模型请求 `tools[]` 与评测沙盒 `ctx.tools.guard` 拒绝列表之间的零交集（无“看得见却调不得”的工具）。
- `evals/prospective/` 迁移至 `pa-eval-rig.ts` 时保留了局部 `drainClockTo` 以最小化改动面，未同步收口到共享时钟推进接口。

### 3. 原始设计意图与必须保住的不变量

- **生产定时与 Dreaming 契约不回归**（来源：`feat-785`、`bugfix-901`、[heartbeat-cron.md](../../specs/gateway/heartbeat-cron.md)、[personal-agent.md](../../specs/gateway/personal-agent.md)）：
  1. 未启用逻辑时钟的墙上时钟生产路径保持完全不变（`ScheduleService`、`skipMissed`、真实定时器与 Dreaming 周期门禁零回归）。
  2. 逻辑时钟模式继续严格只通过 `@deepseek-ai/dsh-schedule` 公开 exports 操作 `scheduleDomain`，严禁 fork/patch 或 private import DSH；保持 `bugfix-901` 的不变量（`schedule_*` 工具稳定挂载、零 `tool-removal` 抖动、无墙上时钟抢跑）。
- **生产 `fixedTools` 契约不回归**（来源：[agent-capabilities.md](../../specs/gateway/agent-capabilities.md)）：
  - 在真实生产运行时中，`external_credential` 与 `dynamic_mcp` 仍作为全部根主会话的固定基础设施工具不可关闭，且对子 Agent/Worker 不可见。评测沙盒的隐藏机制必须严格限定于评测隔离上下文，不得削弱生产主会话能力目录。
- **既有评测口径与隔离契约不破坏**（来源：`feat-889`、`refactor-893`、`feat-896`、`feat-898`）：
  - `evals/prospective/` 的事件归因（如 `__pre_clock` / `__clock` / `overnight` 与 `expiredEventCues` 统计）、`evals/halo/` 的 T1/T2/T3 阶段切分与 `idle_day` 静默判定、`evals/triggerbench/` 的逐轮 `preTurnScheduledMessages` 与预算隔离，以及 `evals/dolphinbench/` / `evals/memory/` 的冷启动记忆评测语义均须保持一致或更准确，不引入真值泄密或跨案例状态污染。

## 验收标准

### Requirement: 逻辑时钟大跨度推进按中间到期事件逐点停靠，定时准点交付且不误伤跨夜 Dreaming

#### Scenario: 单次大跨度推进跨越晚间定时与凌晨 Dreaming 窗口
- **GIVEN** 离线评测沙盒启用逻辑时钟与定时调度，且存在预定于当晚 `21:00` 触发的活跃定时任务，逻辑当前时间早于 `21:00`
- **WHEN** 评测驱动一次性请求将逻辑时钟推进至次日 `03:05`（覆盖晚间定时与夜间 Dreaming 锚点）
- **THEN** 运行时先将逻辑时钟停靠于 `21:00` 交付该定时并等待主会话完整结算（该次交付时间戳及模型可见当前时间为 `21:00`，而非 `03:05`）
- **AND** 随后再将逻辑时钟推进至 `03:05` 触发跨夜 Dreaming；因距 `21:00` 已满足静默窗口，跨夜 Dreaming 在 `03:05` 当夜正常完成，不被挤漂到次日白天

#### Scenario: 单次推进跨越同一周期定时的多次发生或先后多个定时任务
- **GIVEN** 逻辑时钟模式下存在在推进区间 `(T_start, T_end]` 内应触发多次的周期定时任务，或先后到期的多个不同定时任务（含定时回调中新创建/修改/取消的后续定时）
- **WHEN** 评测驱动将逻辑时钟从 `T_start` 推进至 `T_end`
- **THEN** 系统按严格时间顺序在每个实际到期时刻逐一停靠、交付并结算，不把中间多次发生折叠为终点单次交付
- **AND** 若前一个到期回调修改或取消了尚未到达的后续定时，后续推进尊重最新状态而不再错误触发已取消任务

#### Scenario: 跨多天静默区间的评测归因与既有短步长推进兼容
- **GIVEN** `evals/prospective/`、`evals/halo/` 或 `evals/triggerbench/` 推进跨小时或跨天区间
- **WHEN** 区间内包含早于目标静默检查点的定时任务（例如 `prospective` 静默检查点前，或 `HALO` 跨多日进入 `idle_day` 前）
- **THEN** 中间定时在各自真实到期时刻被结算并按对应时间归因，既不拖迟到后续用户消息或静默检查点才响，也不把前日正常定时误算为静默日误打扰
- **AND** 既有逻辑时钟与墙上时钟单测全部保持通过，不引入无限循环（对同时间戳或异常高频规则有明确保护）

### Requirement: 共享 PA 评测底座的时钟推进保证后台任务完整结算且消除重复实现

#### Scenario: `runProactive = false` 推进时钟时仍完整等待后台排水与主会话空闲
- **GIVEN** 共享离线评测 rig 在 `runProactive = false` 下推进逻辑时钟，且推进过程中触发了过期条件等待收口或后台收件箱唤醒
- **WHEN** 时钟推进调用返回，紧接着进入下一轮预算重置与用户消息发送
- **THEN** 时钟推进在返回前已等待所有由该步推进触发的后台排水与主会话回合完全空闲结算，不与下一轮用户消息发生竞态或出站归因串轮

#### Scenario: `evals/prospective/` 复用共享时钟推进能力而非维护分叉副本
- **WHEN** 检查离线 PA 评测套件的时钟推进链路
- **THEN** `evals/prospective/`、`evals/halo/`、`evals/triggerbench/` 与 `evals/pa_owner_boundary/` 共享同一套逻辑时钟推进与结算原语（支持返回 `expiredEventCues` 与按需控制 proactive/归因钩子），无重复维护的分叉时钟推进逻辑

### Requirement: 离线评测沙盒的模型可见工具集合与执行期 guard 一致，且不破坏生产 `fixedTools`

#### Scenario: 三套评测沙盒对被禁宿主基础设施工具既不暴露也不允许调用
- **GIVEN** 分别启动基于 `halo-runtime`（覆盖 `prospective` / `halo` / `triggerbench` / `pa_owner_boundary`）、`dolphinbench-runtime` 与 `evaluation/runtime`（`answer` 阶段）的离线评测沙盒
- **WHEN** 捕获模型实际收到的首次请求 `tools[]` 列表与系统提示工具说明
- **THEN** 沙盒执行期 `ctx.tools.guard` 禁止的 `dynamic_mcp` 与 `external_credential` 不出现在模型可见 `tools[]` schema（及相关 `tool:*` 提示段）中
- **AND** 对应评测运行时不会再因模型误探这两个工具而产生 `disallowed_tool` 拦截或污染 `deniedTools` 计数

#### Scenario: 真实生产主会话的 `fixedTools` 行为保持不变
- **GIVEN** 未加载离线评测隔离 plugin 的正常生产根主会话（Global / PA 与 `single_thread`）
- **WHEN** 装配主会话可用工具集合
- **THEN** `external_credential` 与 `dynamic_mcp` 仍按既有契约固定保留并对子 Agent/Worker 不可见

## 范围与非目标

- **在范围**：
  - `packages/dsh-integration/`：逻辑时钟离散事件逐点推进能力（`CronOwners` 最早到期查询与 `runtime.clock.advance` 步进/收敛保护）及三套评测运行时沙盒（`halo-runtime.ts`、`dolphinbench-runtime.ts`、`evaluation/runtime.ts`）工具可见面与 `ctx.tools.guard` 对齐；
  - `evals/pa-eval-rig.ts`：统一逻辑时钟推进原语（补齐 `runProactive = false` 时的完整 `idle()` 结算、暴露 `expiredEventCues` 与必要的步进/结算控制）；
  - `evals/prospective/service.ts`、`evals/halo/service.ts`（及按需核对 `evals/triggerbench/service.ts`、`evals/pa_owner_boundary/harness.ts`）：接入统一时钟推进原语，消除 `prospective` 的分叉 `drainClockTo`，确保 `HALO` / `TriggerBench` / `Prospective` 的时间归因与静默日统计一致；
  - 确定性单元/集成回归测试覆盖上述 3 类缺陷及生产不变量，并同步更新受影响评测集 `README.md` 的 §5/§9 接线变更记录。
- **非目标**：
  - 不修改生产 `NanoApproval`（`codex` 模式）审核会话上下文策略（用户明确排除）；
  - 不修改生产 `schedule_create` / `schedule_update` 的时间格式校验（如 `HH:mm` 兼容，属产品特性/独立修复）；
  - 不修改生产墙上时钟定时器的 misfire / 休眠唤醒策略；
  - 不修改生产 `fixedTools` 契约、随包内置 Skills、前端 Web/Desktop/iOS 界面或公网 IM 协议；
  - 本 unit 不要求重跑昂贵的全量 7 天/100 题/190 题真模型评测集（通过确定性离线回归测试 + 契约测试完成验证，真模型重跑由用户按需安排）。

## 修复方向

1. **底座逐点步进时钟**：在 `CronOwners` 增加只读的最早到期定时查询（仅扫描逻辑时钟活跃任务），在 `runtime.clock.advance` 中将单步终点直跳升级为有界离散事件循环（在 `nextScheduleAt`、`dreaming.nextAutomaticAt` 与目标 `nowMs` 之间取最早时间点逐点推进、交付并结算），同时保留对高频/同点循环的步数与推进边界保护。
2. **统一 `pa-eval-rig` 时钟原语与结算**：补齐 `advanceLogicalClock` 在 `runBackground: true` 后的无条件 `sandbox.idle()`，返回 `expiredEventCues` 并支持 `prospective` 所需的 `beginTurn` / 分段归因，移除 `prospective/service.ts` 的重复 `drainClockTo`，同步核验 `halo/service.ts` 在跨多天与 `idle_day` 前的时钟归因边界。
3. **评测沙盒工具可见面收敛**：在不改动生产 `ToolSelection` 默认 `fixedTools` 行为的前提下，为离线评测隔离 plugin 补齐沙盒禁用的 `dynamic_mcp` / `external_credential` 可见面摘除机制，使模型收到的 `tools[]` 与 `ctx.tools.guard` 严格一致。

> 注：上述 3 项的具体接口签名、步进边界与防死循环细节、三套评测 plugin 的统一隐藏机制以及完整回归验证矩阵，均交由下一阶段 `design.md` 展开并与 Gate 2 独立审查对齐。
