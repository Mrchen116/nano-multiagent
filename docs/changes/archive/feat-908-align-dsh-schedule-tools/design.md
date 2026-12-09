# feat-908: 定时任务工具面全面对齐 DSH 0.2.2 并保持主会话产品边界 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/capabilities.ts`：`cron_scheduling` Feature 当前声明 `requires.tools` 为旧 6 工具 `['schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history']`。
  - `packages/product-contracts/src/runtime-rpc-schedule.ts`：`scheduleActions` 当前暴露旧 `create`（6 套多 selector）、`list`（仅数组）、`update`（`expected` 整对象并发）、`delete`（无 `expectedUpdatedAt`）、`run`（仅服务于已决定下线的 `schedule_run`）、`history`（评测/单测诊断辅助仍使用）、`catalog`（将 `paused`/`ended` 折叠为 `'inactive'`）、`jobs`（仅有 `enabled: bool`，无三态 `status`）。
  - `packages/product-contracts/src/node-rpc.ts`、`packages/product-contracts/src/runtime-product-call.ts`、`packages/product-contracts/src/im-control-http.ts`：分别承载节点 cron `jobs` RPC 结构、宿主 `schedule.run`/`schedule.history`/`schedule.delete` 产品调用契约及 IM 控制面 `CronJobSummary` HTTP 契约。
  - `scripts/generate-client-contracts.ts` 生成的 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：同步共享 HTTP/JSON 契约。
- **DSH 集成与运行时**：
  - `packages/dsh-integration/package.json`：已锁定 `@deepseek-ai/dsh-schedule@0.2.2-rc.5`，尚未直接声明公开依赖 `@deepseek-ai/dsh-util-time@0.2.2-rc.5`（已存在于 `pnpm-lock.yaml`）。
  - `packages/dsh-integration/src/features/cron.ts`：手工注册了旧 6 工具（`daily`/`weekly`/`at` schema 缺失格式说明，导致 `HH:mm` 33% 首次 `invalid_rule`；另包含本次决定下线的 `schedule_run` / `schedule_history`），未暴露 DSH 0.2.2 的 `schedule_view` / `schedule_edit`（含暂停/恢复与 `expectedUpdatedAt`）和 `scheduledAtLocal`。
  - `packages/dsh-integration/src/cron-owners.ts`：封装 `ScheduleService` 与逻辑时钟直接表操作；当前 `buildLogicalScheduleRecord` 明确拒绝 `kind: 'rrule'`（L161–162），`catalog()` 将 `paused` 与 `ended` 统一折叠为 `'inactive'`（L675/692），`updateAtLogicalClock` 沿用旧 `expected` 整对象比较而非 `expectedUpdatedAt` / `active`。
  - `packages/dsh-integration/src/index.ts`：`CronOwners` `held` 回调（L240）当前仅豁免 `['catalog', 'history', 'list', 'delete']` 未含 `'view'`；`scheduleHandlers.jobs`（L1070–1076）未透出 `status`；`scheduleHandlers.run`（L1077–1095）随 `schedule_run` 一起下线；`usage()`（L900）统计 `active_schedules`；`schedule.wait.inspect`（L1436）检查 `task.status !== 'active'`；内部只读诊断 `schedule.evidence` 与 `scheduleHandlers.history` 供 `task-execution`、测试及评测复用。
  - `packages/dsh-integration/src/capabilities.ts`、`capability-state.ts`、`policy/approval.ts`：
    - `capabilities.ts:27,166–175` 当前列出旧 6 工具，且仅在 `if (workRole)` 禁用前 4 个 `schedule_*`，普通子 Agent（`isOrdinaryChild(agent)`）仅禁用了 `schedule_run`/`schedule_history`；
    - `capability-state.ts:33` 撤回锁仍引用 `schedule_update`、`schedule_run`；
    - `policy/approval.ts:300` Auto 只读免审表含 `schedule_list`/`schedule_history`，不含 `schedule_view`。
  - `packages/dsh-integration/src/evaluation/halo.ts`、`halo-runtime.ts`、`evals/pa-eval-rig.ts`、`evals/prospective/`：评测工具白名单与离线 `schedule.delete` 宿主桥接当前硬编码旧 6 工具。
- **产品宿主、节点、IM 服务端与随包内置 Skills**：
  - `packages/personal-assistant/src/global-agent.ts`（L1460–1483）：承载本次下线的 `schedule.run` / `schedule.history` 产品调用分支。
  - `packages/personal-assistant/src/store.ts`（L77, L273, L664–668）：`schedule_runs` 表及 `prepareScheduleRun`/`scheduleRuns` 仅服务于 `schedule.run`/`schedule.history`。
  - `packages/personal-assistant/src/schedule-deletions.ts`、`apps/node/src/main.ts`、`apps/node/src/migration.ts`：`ScheduleDeletions` 先落盘 `phase: 'pending'` 意图再调 `action: 'delete'`，且意图不含 `expectedUpdatedAt`、`NodeStore` 无撤销未落定意图方法；`main.ts:1127–1132` 未透传 `expectedUpdatedAt`；`migration.ts:13` 映射旧 6 工具名。
  - `apps/im-server/src/agent-settings.ts`：`settingsSectionDisplay('cron', ...)`（L156–159）通过 `pick(job, ['id','name','instruction','schedule','enabled','delete_after_run'])` 显式投影字段，当前会丢弃 `status`；`readSettingsSnapshot`（L125–143）对 `section === 'cron'` 尚无缺失 `status` 的旧快照安全降级守卫。
  - `packages/personal-assistant/assets/skills/`：`nanoassistant-docs/references/{automation,skills-tools-memory}.md`、`nano-proactive-care/SKILL.md`、`nano-ongoing-work/SKILL.md`、`nano-plugin-development/references/verification.md`、`nano-event-source-development/SKILL.md` 仍指引旧工具名或 `schedule_run` 避坑说明。
- **Web / Desktop / iOS 设置页**：
  - `src/IM/frontend/src/features/settings/agents/schedule-display.ts`、`agent-detail-page.tsx`（`CronCard`）、`i18n/{zh,en}.json`：`CronCard` 按 `job.enabled` 过滤会隐藏所有 `paused` 任务，`formatSchedule` 不识别 `kind: 'rrule'` 会误标为「单次 / Once」。
  - `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`、`AgentSkillsView.swift`（`AgentCronView`）及 Xcode 工程 `src/IM/ios/NanoIM.xcodeproj/project.pbxproj`：`AgentCronJob` 未解码 `status`，`AgentCronView` 未过滤已结束 `ended` 任务、仅显示「启用/停用」且直接平铺原始 JSON 键值（如原始 `rrule` 字符串）。
  - `src/IM/shared/`：存放跨端共享 RRULE 展示校验向量 `schedule-display-vectors.json`，并在 `src/IM/ios/Tests/schedule-display-vectors.json` 建立软链注册至 `project.pbxproj`，供 Vitest 与 Xcode XCTest 共验。

### 既有约束

- **架构与依赖红线**（`AGENTS.md`、`SPEC.md`、`tests/contract/test_runtime_dependency_contract.py`）：
  - 仅 `packages/dsh-integration` 可导入 `@deepseek-ai/*` 公开 `exports`（且必须在 `packages/dsh-integration/package.json` 的 `dependencies` 中显式声明）；禁止修改 DSH 上游包源码或引入 private import。
  - `apps/node`、PA、Channels、IM 不得直接导入 DSH；跨包通信走 `@nano/product-contracts`。
- **产品边界红线**（`spec.md`、`docs/specs/gateway/heartbeat-cron.md`）：
  - 定时任务只能归属创建它的当前主会话（`target: { kind: 'session', sessionId: agent.session.id }`）；不向模型开放 `new` / `new_once` 或跨会话查看/修改；子 Agent 禁止操作定时任务且不可见定时工具声明。
  - 历史旧工具白名单（`schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history`）通过一次性部署迁移（`deployment-prompt.md`）收口，不在产品运行时堆砌长期兼容旧工具名或旧多 selector 入参的双轨代码。
- **跨端契约与门禁**：
  - 修改 `packages/product-contracts` 须同步运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 并通过 `pnpm run check:client-contracts`；涉及前端与 iOS 共享展示须通过五端对齐矩阵门禁与双端测试。
  - 修改 `packages/personal-assistant/assets/skills/` 与工具 schema 触发 `agent-context-review` 及 `verify-context-cache-prefix`。

### 可复用能力

| 现有能力 | 处置 | 理由 |
|---|---|---|
| `@deepseek-ai/dsh-schedule@0.2.2-rc.5`（`ScheduleService`、`scheduleDomain`、`formatScheduleLocalTime`、`isRecurringScheduleRecord`、`resolveRecurringOccurrence`、`renderReminderFraming`、`renderRecurringReminderBatchFraming`） | **用** | 原生提供 v2 存储、`rrule` 创建/编辑/暂停/恢复/删除、`expectedUpdatedAt` 乐观锁、`scheduledAtLocal` 时区渲染、`lastDelivery` 及既有 `daily`/`weekly`/`at`/`every`/`cron` 存量记录读取与到期推进 |
| `@deepseek-ai/dsh-util-time@0.2.2-rc.5`（公开导出 `RRule`、`isFourDigitYearInstant`） | **用** | 与 `@deepseek-ai/dsh-schedule` 内部共用完全一致的 RFC 5545 解析器与错误分类，零分叉实现逻辑时钟 `rrule` 创建、编辑与恢复校验 |
| `@deepseek-ai/dsh-tool-schedule@0.2.2-rc.5` | **不用（仅对齐其 4 工具 schema/文案/错误码）** | 上游插件将 `target: 'this_session' \| 'new_once' \| 'new'` 硬编码为必填参数且 `list/view/edit` 为 Host 全局跨会话视图，违反 Nano 主会话隔离与 `schedule.delete` 产品清理边界 |
| `packages/personal-assistant/src/schedule-deletions.ts`（`ScheduleDeletions`）与 `store.ts` | **改** | 保留持久删除意图、恢复重试与用户删除通知，扩展 `expectedUpdatedAt` 持久化与冲突撤销（`deleteScheduleDeletion`），并清理已下线的 `prepareScheduleRun` / `scheduleRuns` 死代码 |
| `apps/im-server/src/agent-settings.ts`（`settingsSectionDisplay` / `readSettingsSnapshot`） | **改** | 白名单投影补入 `status` 并对缺失 `status` 的旧 `cron` 缓存快照比照 `usage`/`configuration` 安全降级为 `unavailable` |
| `src/IM/frontend/src/features/settings/agents/schedule-display.ts` 与 `AgentCronView` | **改** | 沿用现有 `CronCard` 与 `AgentCronView` 卡片结构，扩展支持 `rrule` 人类可读格式化与 `active`/`paused` 双状态展示，隐藏 `ended` 历史 |
| `docs/changes/archive/refactor-881-skill-denylist-only/deployment-prompt.md` | **参考** | 沿用其仓外备份、在途操作检查、单事务 SQLite 更新、原子替换节点 YAML 与幂等/回退结构 |

### 相关历史

- `feat-787-dsh-022-upgrade`：升级 DSH `0.2.2-rc.5` 时，为了不打破存量 `schedule_update`/`schedule_delete` 白名单而在 `features/cron.ts` 手工重写了旧 4 工具，遗漏了旧字段格式说明并停留在 `0.2.1` 交互模型。
- `bugfix-901-logical-clock-schedule-tools`：将 `features/cron.ts` 的工具可见性改为绑定 `nanoScheduleOwner`（区分 `'native'` / `'logical'` 模式），避免了逻辑时钟卸载工具的问题；本 unit 直接沿用该 `nanoScheduleOwner` 机制。
- `bugfix-906-eval-infra-clock-and-sandbox`：完善了离散逻辑时钟步进与评测沙箱工具隐藏；本 unit 在此基础上补齐逻辑时钟对 `rrule` 与 `view`/`edit` 的完整支持。

## 架构总览

本 unit 将 Nano 的定时工具面从“手工保留的 DSH 0.2.1 遗留 6 工具壳”彻底升级收口为“**主会话收窄版 DSH 0.2.2 原生 4 工具范式**”，移除冗余的 `schedule_run` / `schedule_history` 模型工具，并打通三态状态（`active` / `paused` / `ended`）与 `rrule` 可读展示到 Web / Desktop / iOS 设置页：

- **Before**：
  - 模型侧看到 6 工具：`schedule_create`（6 套缺描述 selector + 简陋 `rrule`）、`schedule_list`（仅 active 数组）、`schedule_update`（整对象 `expected` 并发、无暂停/恢复）、`schedule_delete`、`schedule_run`（易误导模型原地等待的异步自唤醒）、`schedule_history`。
  - 逻辑时钟模式拒绝 `rrule`；`catalog`/`jobs` 将 `paused` 与 `ended` 压成 `inactive`/`enabled: false`；`agent-settings.ts` 裁剪 `status`；Web 隐藏 `paused`、把 `rrule` 误标成单次；iOS 平铺原始键值并暴露 `ended` 历史。
- **After**：
  - 模型侧仅看到与 DSH `0.2.2` 完全对齐的 **4 个工具**：`schedule_create`（纯 `rrule` + DSH 原生完整 `RRULE_HELP` 与示例）、`schedule_list`（限定当前主会话，支持 `active` / `limit` / `offset` 分页与 `scheduledAtLocal`/`lastDelivery`）、`schedule_view`（详情查询含 `lastDelivery`，免分类审核）、`schedule_edit`（统一 `update` / `delete`，支持 `title`/`prompt`/`rrule`/`active`/`expectedUpdatedAt`）；均锁死当前主会话、无 `target` 跨会话参数；普通子 Agent 与 Worker 均不可见全部 4 项。
  - 下线模型侧 `schedule_run` 与 `schedule_history` 工具，以及 `schedule.run` / `schedule.history` 产品调用、`scheduleActions.run` / `scheduleHandlers.run` 与 `NodeStore.prepareScheduleRun` / `scheduleRuns`（内部只读诊断 RPC `schedule.evidence` 与 `scheduleActions.history` 继续仅作为宿主/测试/评测诊断接口保留，不暴露给模型）。
  - 逻辑时钟模式通过公开 `@deepseek-ai/dsh-util-time` 的 `RRule` 实现与原生 `ScheduleService` 同构的 `create`/`list`/`view`/`edit`/`delete`；`catalog`/`jobs` 经 `agent-settings.ts` 完整透出必填三态 `status: 'active' | 'paused' | 'ended'`（旧快照在 `readSettingsSnapshot` 安全降级为 `unavailable`）；Web / Desktop / iOS 统一展示 `active` 与 `paused` 任务，将 `rrule` 渲染为本地化可读规律、`paused` 态明确替换陈旧时间戳为已暂停文案并在详情内保留原始规则与删除入口。
  - 存量 `tool_allowlist` 中的旧名 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 由 [deployment-prompt.md](deployment-prompt.md) 按唯一确定性数组顺序一次性迁移/清退，产品运行时不保留旧工具名或旧多 selector 创建逻辑。

```mermaid
flowchart LR
  subgraph Model["主会话 Agent (root only · 4 tools)"]
    T1["schedule_create (rrule)"]
    T2["schedule_list / schedule_view"]
    T3["schedule_edit (update / pause / resume / delete)"]
  end

  subgraph Int["packages/dsh-integration"]
    Cron["features/cron.ts<br/>锁死 current main session<br/>拒绝 subagent / 无 target 参数"]
    Owners["CronOwners<br/>native: ScheduleService<br/>logical: scheduleDomain + dsh-util-time RRule"]
    Appr["NanoApproval<br/>list / view 只读免审"]
  end

  subgraph Host["apps/node + packages/personal-assistant"]
    Del["ScheduleDeletions + NodeStore<br/>持久化 expectedUpdatedAt<br/>冲突撤销意图 / 恢复保锁"]
  end

  subgraph Clients["apps/im-server + Web / Desktop / iOS"]
    API["agent-settings.ts 保留 status<br/>readSettingsSnapshot 旧快照降级"]
    UI["CronCard & AgentCronView<br/>展示 active + paused / 可读 RRULE / 暂停不显过期时间"]
  end

  T1 & T2 & T3 --> Cron
  Cron -->|"create / list / view / edit(update)"| Owners
  Cron -->|"edit(delete)"| Del --> Owners
  Cron -.-> Appr
  Owners -->|"catalog / jobs (status: active|paused|ended)"| API --> UI
```

*图 1：全面对齐 DSH 0.2.2 后的 4 工具调用与数据流边界——模型侧精简为 4 项工具，删除经 `ScheduleDeletions` 保乐观锁闭环，三态状态经 `agent-settings.ts` 完整透传至三端设置页。*

## 关键决策

### 1. 在 `features/cron.ts` 实现“主会话收窄版 DSH 0.2.2 四工具面”，不直接挂载 `@deepseek-ai/dsh-tool-schedule`，同步下线 `schedule_run` 与 `schedule_history`
- **理由**：
  - `@deepseek-ai/dsh-tool-schedule@0.2.2-rc.5` 强暴露 `target: 'this_session' | 'new_once' | 'new'` 必填参数且允许跨会话列出/查看/编辑任意 Host 任务，与 Nano「定时任务严格归属当前主会话、不创建脱离 IM 路由的野生会话」的产品红线冲突；同时删除动作必须经 `nanoProduct.call('schedule.delete')` 走 `ScheduleDeletions` 持久清理与通知。
  - 在 `features/cron.ts` 复用 DSH `0.2.2` 的 4 个工具参数名、错误码、`TITLE_HELP`/`RRULE_HELP` 说明和 `ModelTask` 返回格式（含 `scheduledAtLocal`、`status`、`updatedAt`、`lastDelivery`），仅移除 `target` 参数、将 `LIST_DESCRIPTION` 明确改写为主会话限定文案并按 `agent.session.id` 强过滤。
  - 遵循用户决定彻底下线历史遗留的 `schedule_run`（在主对话里异步排一条消息唤醒自己容易诱导模型原地等待或重复触发，直接按用户要求当场执行更自然）与 `schedule_history`（`schedule_view` / `schedule_list` 已自带 `lastDelivery` 最近投递回执），并清理 `schedule.run`/`schedule.history` 产品调用、`scheduleActions.run`/`scheduleHandlers.run` 与 `NodeStore.prepareScheduleRun`/`scheduleRuns` 死代码（注：新库不再建 `schedule_runs` 表，而在 `NodeStore.purgeAgent` 删除 `sessions` 前查询 `sqlite_master`，若旧 `node.sqlite3` 仍存在 `schedule_runs` 表则先执行 `DELETE FROM schedule_runs WHERE agent_id=?` 以满足外键约束，不存在该表时才跳过；内部诊断 RPC `schedule.evidence` 与 `scheduleActions.history` 仅保留给 `task-execution`、测试和评测使用，不暴露给模型）。
- **拒绝备选**：直接挂载 `ToolSchedule` 并靠运行时 Hook 拦掉 `target !== 'this_session'`（工具 schema 仍向模型宣传 `new`/`new_once` 且无法阻断 Host 级跨会话列举）；保留 `schedule_run`/`schedule_history`（增加无效工具 Schema Token 与模型误用风险）。
- **风险**：未来升级 DSH `0.2.3+` 若 `RRULE_HELP` 或 `ScheduleEditRequest` 新增字段，需在升级 unit 中同步 `features/cron.ts`（与既有 `dsh-integration` 集成层升级纪律一致）。

### 2. 彻底退场旧工具名与旧多 selector 创建入参，存量白名单走一次性部署迁移
- **理由**：遵循用户明确决策“旧的直接做一次性迁移就完了，别搞一堆兼容”及 `docs/changes/README.md` 规定。`cron_scheduling` 的工具集合统一收口为 4 项：`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`；`schedule_create` 仅接收 `{ title, prompt, rrule }`，不再在运行时代码维护 `after_seconds`/`at`/`every_seconds`/`daily`/`weekly`/`cron` 创建壳或 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 别名。存量 IM 数据库 `agent_profiles`、`agent_settings_snapshots` 与节点 `config.yaml` 中的 4 个旧工具名由 [deployment-prompt.md](deployment-prompt.md) 按唯一确定性顺序规则一次性迁移/清退。
- **关于存量已保存定时任务记录**：`@deepseek-ai/dsh-schedule@0.2.2-rc.5` 底层 `ScheduleRecord` 与 `ScheduleService` 自身已原生支持读取、触发、编辑和删除历史上以 `daily`/`weekly`/`at`/`every`/`cron` 落盘的记录（且部分 `every` 或 Vixie `cron` 语义无严格 1:1 RRULE 等价），因此不强行重写 `schedules/<hash>/schedule.json` 物理记录；`ScheduleRecord` 类型投影沿用 DSH 公开联合体，模型仅在新建或改写规则时提交标准 `rrule`。
- **拒绝备选**：在 `features/cron.ts` 同时接受旧 6 种 selector 并自动转成 `rrule`（维护双轨解析与时区边界转换，违背“别搞一堆兼容”的决策）。

### 3. 逻辑时钟模式引入公开 `@deepseek-ai/dsh-util-time` 的 `RRule`，与原生 `ScheduleService` 共用同一解析与推进语义
- **理由**：`@deepseek-ai/dsh-schedule@0.2.2-rc.5` 根导出未重新导出 `createRRuleScheduleRecord`，但其底层依赖 `@deepseek-ai/dsh-util-time@0.2.2-rc.5` 在根导出公开了 `RRule` 与 `isFourDigitYearInstant`，而 `@deepseek-ai/dsh-schedule` 自身公开了 `resolveRecurringOccurrence`、`isRecurringScheduleRecord`、`formatScheduleLocalTime`、`scheduleTitle`。在 `packages/dsh-integration/package.json` 显式声明 `@deepseek-ai/dsh-util-time@0.2.2-rc.5` 依赖，即可在 `CronOwners` 逻辑时钟路径完整实现与原生一致的 `rrule` 创建、更新、暂停、恢复（含过期任务无未来发生点拒收 `not_future`）、`expectedUpdatedAt` 乐观锁与 `advanceClock` 到期推进，完全遵守 `test_runtime_dependency_contract.py` 公开导出红线。
- **拒绝备选**：在逻辑时钟模式自写简化 RRULE 解析器（极易与 DSH 真实解析器在 DST、闰年、`BYSETPOS` 等边界产生分叉，导致评测失真）。

### 4. `ScheduleDeletions` 持久化 `expectedUpdatedAt` 并在冲突时撤销未落定意图，闭合崩溃恢复与并发竞态
- **理由**：生产中删除定时任务必须先记录 `ScheduleDeletionIntent` 以保障崩溃后补齐清理与通知；而 DSH `0.2.2` 的 `schedule_edit(action="delete")` 支持携带 `expectedUpdatedAt` 乐观锁。为彻底消除“先落盘意图 → 并发编辑发生 → `action: 'delete'` 返回 `schedule_conflict` → 抛错变 `internal_error` 或重启 `recover()` 丢弃 `expectedUpdatedAt` 强删已修改任务”的缺陷，完整闭合状态机：
  1. `ScheduleDeletionIntent` 增加可选字段 `expectedUpdatedAt?: string | null`，由 `apps/node/src/main.ts` 与 `evals/pa-eval-rig.ts` 校验（允许 `undefined | null | string`）并透传至 `ScheduleDeletions.delete`；
  2. `NodeStore` 新增 `deleteScheduleDeletion(operationId: string)`；
  3. `ScheduleDeletions.execute(intent)` 将 `intent.expectedUpdatedAt` 透传给 `schedule.command({ action: 'delete' })`；当底层返回 `{ id, deleted: false, code: 'schedule_conflict' }` 时，立即调用 `store.deleteScheduleDeletion(intent.operationId)` 清理该 `pending` 意图、不触发 `notify`/`repair`，向调用方返回 `{ id, deleted: false, code: 'schedule_conflict' }`（由 `schedule_edit` 映射为 `{ id, code: 'schedule_conflict' }`）；
  4. 崩溃恢复 `ScheduleDeletions.recover()` 重放 `execute(intent)` 时同样携带持久化的 `intent.expectedUpdatedAt`，遇到 `schedule_conflict` 直接撤销意图并作为终态中止，绝不丢弃乐观锁强删已被修改的任务。
- **拒绝备选**：仅在 `createScheduleDeletion` 前做一次 `view` 预检（仍存在 TOCTOU 竞态窗口，且崩溃后 `recover()` 会绕过乐观锁）；绕过 `ScheduleDeletions` 直接调 `ScheduleService.edit({ action: 'delete' })`（丢失 Nano 持久删除审计/重试闭环）。

### 5. `status: 'active' | 'paused' | 'ended'` 跨全链路保持必填一致，IM 服务端显式投影与旧快照安全降级，三端暂停态不展示陈旧“下次执行时间”
- **理由**：
  - **契约与投影闭环**：`scheduleActions.catalog` 与 `scheduleActions.jobs`、`im-control-http.ts` 的 `cron`（及生成的 `GeneratedContracts.swift`）统一要求必填 `status: 'active' | 'paused' | 'ended'`（保留 `enabled: status === 'active'`）；`packages/dsh-integration/src/index.ts:1070–1076` 的 `scheduleHandlers.jobs` 显式构造并透出 `status`（避免无关字段混入 `schedule`）；`apps/im-server/src/agent-settings.ts:156–159` 的 `settingsSectionDisplay('cron', ...)` 将 `'status'` 加入 `pick` 白名单并校验每项含合法三态 `status`（缺省时返回 `502` → `read_failed`，与 `currentUsage` 一致）；`readSettingsSnapshot`（L125–143）对 `section === 'cron'` 校验每条快照记录具备合法 `status`，若遇到升级前滞留的旧快照则安全降级为 `{ source: 'unavailable', captured_at: null, data: null, error: null }`，彻底杜绝 `control-routes.ts:387,405` 的 500 校验崩溃。
  - **业务语义一致**：`active_schedules`（关闭 Cron 阻断计数）、`schedule.wait.inspect`（`task.status !== 'active'` 判为 `'inactive'`）语义均保持严格一致。
  - **暂停态时间呈现明确收口**：DSH 暂停任务保留原 `record.scheduledAt`（跨过触发点后即为陈旧过去时间）。因此三端明确约定：当 `status === 'paused'` 时，**绝不将陈旧 `scheduledAt` 展示为「下次执行 / Next run」**——Web/Desktop 在下次执行槽位替换为「已暂停（恢复后继续）」/「Paused (resumes when reactivated)」，iOS 副标题仅展示可读规律与「已暂停」胶囊、不附带过期下次触发时间。
  - **跨端共享向量**：Web `schedule-display.ts` 与 iOS `ScheduleDisplay.swift` 共同消费 `src/IM/shared/schedule-display-vectors.json`（iOS 经 `src/IM/ios/Tests/schedule-display-vectors.json` 软链并注册至 `project.pbxproj`），准确判定 `COUNT=1` 为「单次 / Once」而非重复计划，并将常见 `RRULE` 与存量规则格式化为中英文可读文案。
- **关于前端原型**：本 unit 仅在现有 `CronCard` 与 `AgentCronView` 卡片内补齐状态标签（运行中/已暂停）、暂停态时间槽位文案和 `rrule` 文本格式化，不新增页面、弹窗、表单或新交互按钮，按 `frontend-experience-review` 原型边界判据无需独立 HTML 原型，直接由双端单测与浏览器/视图检查验证。

## 接口与数据流

### 1. 模型可见工具契约（`packages/dsh-integration/src/features/cron.ts`，共 4 项）

| 工具名 | 参数 Schema（均 `additionalProperties: false`） | 关键返回与错误码 | 并发/审批属性 |
|---|---|---|---|
| `schedule_create` | `title: string`（必填，`TITLE_HELP`）、`prompt: string`（必填）、`rrule: string`（必填，复用 DSH `0.2.2` 完整 `RRULE_HELP` 及示例） | 成功返回 `ModelTask`（含 `id`, `kind: 'rrule'`, `title`, `prompt`, `rrule`, `scheduledAt`, `scheduledAtLocal`, `status`, `updatedAt`, `lastDelivery?`）；错误码：`invalid_prompt \| invalid_rule \| invalid_time_zone \| not_future \| frequency_too_high \| time_out_of_range \| subagent_session \| internal_error` | 写操作，过审批 |
| `schedule_list` | `active?: boolean`（`true` 仅 active，`false` 仅 paused/ended，省略为全部）、`limit?: integer`（**刻意收窄**为单会话 `1–100`、默认 `20`，不采用 DSH Host 级 `DEFAULT_LIST_LIMIT = 100 / MAX_LIST_LIMIT = 500`，工具描述与 `runtime-rpc-schedule.ts` 保持一致）、`offset?: integer`（>=0，默认 0） | 描述明确限定为当前主会话（`"List scheduled tasks bound to this main Session. Active tasks come first, ordered by scheduledAt."`，**显式移除**上游 `LIST_DESCRIPTION` 的 `"including tasks created from other sessions"`）；返回 `{ items: ModelTask[], shown, total, limit, offset }`；错误码：`invalid_rule \| subagent_session \| internal_error` | `isConcurrencySafe: true`；Auto 只读免审 |
| `schedule_view` | `id: string`（必填） | 校验归属当前主会话；成功返回 `ModelTask`（含 `lastDelivery` 最近投递回执），不存在或属他会话返回 `{ id, code: 'schedule_not_found' }` | `isConcurrencySafe: true`；Auto 只读免审 |
| `schedule_edit` | `id: string`（必填）、`action: 'update' \| 'delete'`（必填）、`title?: string`、`prompt?: string`、`rrule?: string`、`active?: boolean`、`expectedUpdatedAt?: string` | `delete` 拒绝携带 patch 字段（`invalid_selector`），走 `nanoProduct.call('schedule.delete', { id, expectedUpdatedAt? })`，返回 `{ id, deleted: true }` / `{ id, code: 'schedule_not_found' \| 'schedule_conflict' }`；`update` 需至少一项 patch 字段，校验主会话归属后调 `edit`，返回 `ModelTask` 或冲突/未找到/校验错误 | 写操作，过审批；`CapabilityState` 撤回锁含 `schedule_create`/`schedule_edit` |

- **System Prompt 注入**：`tool:schedule` 段落检测 `schedule_create` 或 `schedule_edit` 存在时注入既有 `MANAGEMENT_AUTHORIZATION`（内容不变，触发条件替换 `schedule_update` → `schedule_edit`）。
- **运行时预留锁豁免**：`packages/dsh-integration/src/index.ts:240` 中 `CronOwners` 的 `held` 回调豁免列表更新为 `['catalog', 'history', 'list', 'view', 'delete']`，确保配置准备期不误拦只读 `view`。

### 2. 主流程时序（编辑 / 暂停 / 恢复 / 乐观锁删除与恢复）

```mermaid
sequenceDiagram
  participant M as 主会话模型
  participant C as features/cron.ts
  participant S as CronOwners (native / logical)
  participant D as ScheduleDeletions + NodeStore

  alt action = "update" (改时间 / 暂停 active=false / 恢复 active=true)
    M->>C: schedule_edit({ id, action: "update", active?, rrule?, expectedUpdatedAt? })
    C->>S: editSessionSchedule / editAtLogicalClock (校验 sessionId 归属)
    alt 恢复过期任务且无新 rrule
      S-->>C: ScheduleInputError("not_future")
      C-->>M: { code: "not_future", message }
    else 乐观锁不匹配
      S-->>C: { id, code: "schedule_conflict" }
      C-->>M: { id, code: "schedule_conflict" }
    else 成功
      S-->>C: ModelTask (含最新 status / scheduledAtLocal / updatedAt)
      C-->>M: ModelTask
    end
  else action = "delete"
    M->>C: schedule_edit({ id, action: "delete", expectedUpdatedAt? })
    C->>D: nanoProduct.call("schedule.delete", { id, expectedUpdatedAt? })
    D->>D: 落盘 ScheduleDeletionIntent (含 expectedUpdatedAt)
    D->>S: schedule.command(action: "delete", { id, expectedUpdatedAt? })
    alt 乐观锁冲突
      S-->>D: { id, deleted: false, code: "schedule_conflict" }
      D->>D: deleteScheduleDeletion(operationId) 撤销 pending 意图 (recover 同逻辑)
      D-->>C: { id, deleted: false, code: "schedule_conflict" }
      C-->>M: { id, code: "schedule_conflict" }
    else 删除成功
      S-->>D: { id, deleted: true }
      D->>D: 标记 phase="deleted" 并按 actor 决定 notify/repair
      D-->>C: { id, deleted: true }
      C-->>M: { id, deleted: true }
    end
  end
```

*图 2：`schedule_edit` 更新、暂停/恢复与删除两条分支的主会话归属校验、持久化乐观锁与冲突清理闭环。*

### 3. 跨包共享契约与 IM / Node 服务端组装变更

- **`packages/product-contracts/src/capabilities.ts`**：
  - `cron_scheduling.requires.tools` → `['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit']`。
- **`packages/product-contracts/src/runtime-rpc-schedule.ts`**：
  - `scheduleStatus = z.enum(['active', 'paused', 'ended'])`。
  - `modelTask` 扩展 `record` 增加 `scheduledAtLocal: text`、`status: scheduleStatus`、`updatedAt: text.optional()`、`lastDelivery: deliverySummary.optional()`。
  - `scheduleActions.catalog` 结果项 `status: scheduleStatus`。
  - `scheduleActions.jobs` 结果项新增必填 `status: scheduleStatus`（保留 `enabled: bool` = `status === 'active'`、`delete_after_run: bool`）。
  - `scheduleActions.create` 入参收口为 `{ title, prompt, rrule }`，返回 `modelTask`。
  - `scheduleActions.list` 入参支持 `{ active?: bool, limit?: int(1..100), offset?: int(>=0) }`，返回 `{ items: modelTask[], shown, total, limit, offset }`。
  - 新增 `scheduleActions.view`（入参 `{ id }`，返回 `modelTask | { id, code: 'schedule_not_found' }`）。
  - 移除 `scheduleActions.update` 与 `scheduleActions.run`，新增 `scheduleActions.edit`（入参 `{ id, action: 'update' | 'delete', title?, prompt?, rrule?, active?, expectedUpdatedAt? }`，返回 `modelTask | { id, deleted: true } | { id, code: 'schedule_not_found' | 'schedule_conflict' } | { code, message }`）；保留 `scheduleActions.history` 作为内部测试与评测只读诊断 RPC（不暴露为模型工具）。
  - `scheduleActions.delete` 入参增加可选 `expectedUpdatedAt: text.nullable().optional()`，返回联合体增加 `{ id, deleted: false, code: 'schedule_conflict' }`。
- **`packages/product-contracts/src/node-rpc.ts`**：`job` 对象新增 `status: z.enum(['active', 'paused', 'ended']).optional()`（RPC 线层容许接收检查，由 IM `settingsSectionDisplay` 强制校验必填）。
- **`packages/product-contracts/src/runtime-product-call.ts`**：移除 `'schedule.run'` 与 `'schedule.history'`；`'schedule.delete'` 入参增加 `expectedUpdatedAt: z.string().nullable().optional()`。
- **`packages/product-contracts/src/im-control-http.ts`**：继续沿用 `scheduleActions.jobs.result.element.extend({sessionId:text.optional()}).array()`，对 HTTP 客户端统一输出必填 `status: 'active' | 'paused' | 'ended'`。
- **`packages/personal-assistant/src/global-agent.ts` 与 `store.ts`**：移除 `global-agent.ts:1460–1483` 的 `schedule.run`/`schedule.history` 分支；移除 `store.ts` 的 `prepareScheduleRun` / `scheduleRuns` 与新建表 `schedule_runs`；在 `NodeStore.purgeAgent`（`store.ts:271–289`）删除 `sessions` 前，通过 `sqlite_master` 检查 `schedule_runs` 是否存在——若旧 `node.sqlite3` 存在该表则**必须执行 `DELETE FROM schedule_runs WHERE agent_id=?`**（满足 `PRAGMA foreign_keys=ON` 下 `schedule_runs.session_id REFERENCES sessions(session_id)` 外键约束，避免永久删除 Agent 报 `SQLITE_CONSTRAINT_FOREIGNKEY`），仅当表不存在时跳过；新增 `deleteScheduleDeletion(operationId)` 支持冲突撤销。
- **`apps/im-server/src/agent-settings.ts`**：
  - `settingsSectionDisplay('cron', ...)`（L156–159）：`pick` 白名单扩展为 `['id','name','instruction','schedule','status','enabled','delete_after_run']`，且校验每条记录含合法三态 `status`（否则 `fail(502, 'Cron result is unavailable')`）；
  - `readSettingsSnapshot`（L125–143）：当 `section === 'cron'` 且快照中存在非数组或任一项缺少合法三态 `status` 时，安全降级返回 `{ source: 'unavailable', captured_at: null, data: null, error: null }`，杜绝旧快照导致 `control-routes.ts` 报 500。
- **`packages/dsh-integration/src/index.ts`**：移除 `scheduleHandlers.run`；`scheduleHandlers.jobs`（L1070–1076）显式投影 `{ id, sessionId, name: title, instruction: prompt, schedule, status, enabled: status === 'active', delete_after_run: false }`，仅将规范定时字段放入 `schedule`。
- **生成产物同步**：执行 `pnpm exec tsx scripts/generate-client-contracts.ts` 更新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`，并运行 `pnpm run check:client-contracts` 校验。

### 4. Agent Context Engineering 设计（Context 影响与生命周期）

本 unit 改变了主会话（及子会话工具裁剪）的模型可见工具 Schema、`tool:schedule` 系统提示词条件与随包内置 Skills 指引，属于明确 Context 影响变更：

| Consumer | 模型可见变化（Before → After） | 生命周期、交付与交互约束 | 验证方式 |
|---|---|---|---|
| 主会话执行模型（`single_thread` / Global / PA） | 1) 工具集从 6 项旧工具（`schedule_create(6 selectors) / list / update / delete / run / history`）精简并升级为 DSH 0.2.2 同构的 4 项工具（`schedule_create(rrule) / list(paged) / view / edit(update/pause/resume/delete)`）；<br>2) `schedule_create.rrule` 注入完整 DSH `0.2.2` `RRULE_HELP` 与示例（消除旧版零格式描述导致的 `HH:mm` 33% 首次报错）；`schedule_list` 描述明确限定当前主会话；<br>3) 工具输出新增 `scheduledAtLocal`、`status`、`updatedAt`、`lastDelivery` 供模型直接向用户汇报本地时间、上次触发记录与乐观锁编辑；<br>4) 随包内置 Skills（`nanoassistant-docs`、`nano-proactive-care`、`nano-ongoing-work`、`nano-plugin-development`、`nano-event-source-development`）同步更新为 4 工具名与用法，移除所有 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 引用及旧 `schedule_run` 避坑指引。 | - 静态工具声明随会话创建固定在首轮工具列表，不因轮次动态抖动，且净减少 2 个工具定义，降低首轮上下文开销、保护 KV Cache 前缀；<br>- 关闭 `cron_scheduling` 后仅保留用户显式单选的定时工具，`tool:schedule` 提示仅在 `schedule_create` 或 `schedule_edit` 存在时出现；<br>- 严禁向模型暴露 `target: 'new' \| 'new_once'`，避免模型产生跨会话/新会话幻觉；<br>- `nano-ongoing-work` 与 `nano-proactive-care` 中引用的等待定时创建/清理与新工具名及 `schedule_edit(action="delete")` 保持一致。 | 1) 抓取首轮/续轮与子会话实际组装上下文运行 `agent-context-review` 与 `verify-context-cache-prefix`；<br>2) 单测校验 4 个 `schedule_*` 工具参数与输出 JSON 渲染、错误码、`tool:schedule` 提示条件及不再暴露 `schedule_run`/`schedule_history`；<br>3) 离线逻辑时钟评测回归验证 `rrule` 创建、改期、暂停/恢复、删除全链路零 `invalid_rule` 退化。 |
| 内部子 Agent（含普通 DSH 子会话与 Global Worker） / 外部 Worker | `MAIN_AGENT_EXCLUSIVE_TOOLS` 同步更新为 4 项（`schedule_create`/`list`/`view`/`edit`），且 `capabilities.ts:167` 将**全部 4 个 `schedule_*` 工具**统一归入 `if (isOrdinaryChild(agent) || workRole)` 禁用集（修复原 `isOrdinaryChild` 未禁用前 4 项的缺口）；执行期 `runForRootSession` 继续兜底返回 `subagent_session`。 | 与 `task_graph`、IM 工具同级隔离，确保单会话普通子 Agent、嵌套子会话、Global Worker 与外部 CLI Worker 均不可见且不可调用任何 `schedule_*` 工具。 | 单测核验普通子会话（`isOrdinaryChild`）及 Global Worker 工具目录均不含任何 `schedule_*` 工具且直接调用返回 `subagent_session`。 |
| Auto 审批模型（CC / Codex Auto） | `schedule_list` 与 `schedule_view` 归为只读安全免审（移除已下线的 `schedule_history`）；`schedule_create` 与 `schedule_edit`（含 `update`/`pause`/`resume`/`delete`）继续经审批链路并收到完整参数（`rrule`、`active`、`action`）。 | 避免查看任务列表/详情触发无意义审批模型调用；写/删操作不因工具合并而丢失审核。 | 单测核验 `NanoApproval` 对 `schedule_list`/`schedule_view` 直接 `safe_tool` 放行，对 `schedule_create`/`schedule_edit(update/delete)` 仍触发审核。 |

### 5. Web / Desktop / iOS 设置页 RRULE 与状态展示规范

- **显示过滤规则**：三端基于必填三态 `status` 统一只显示 `status === 'active' || status === 'paused'` 的任务，过滤 `ended` 已结束历史；全部为 `ended` 或空数组时展示空态。
- **状态标签与暂停态时间槽位（确定收口，绝不展示陈旧过期时间戳）**：
  - **Web / Desktop（`CronCard`）**：
    - `active` 态：展示常规「运行中 / Active」状态标签与「下次执行 / Next run」带时区时间；
    - `paused` 态：展示清晰次级「已暂停 / Paused」状态徽章，**且下次执行槽位不再展示陈旧的 `scheduledAt` 时间戳**，固定显示「已暂停（恢复后继续）」/「Paused (resumes when reactivated)」；
    - 保留「单次 / Once」与「重复计划 / Repeating」标签（对于 `kind === 'rrule'`，解析 `RRULE` 中 `COUNT=1` 判为单次，其余判为重复计划），折叠详情内保留原始 `rrule` 文本、执行指令与删除按钮。
  - **iOS（`AgentCronView`）**：
    - `active` 态：状态胶囊显示「运行中 / Active」（`.success`），行副标题展示可读规律 + 下次触发时间；
    - `paused` 态：状态胶囊显示「已暂停 / Paused」（`.warning`），**行副标题仅展示可读规律，不附带过期“下次触发时间”**；
    - 展开详情区展示执行指令、规则原文、任务 ID 及既有受可信状态保护的「删除此任务」按钮，不再把原始 JSON 键直接裸露成无解释的键值对。
- **共享跨端格式化与测试向量（`src/IM/shared/schedule-display-vectors.json`）**：
  - 覆盖：单次 `rrule`（`COUNT=1`）、每日 `rrule`、每周多天 `rrule`（如 `MO,WE,FR`）、每两周 `INTERVAL=2`、每月第 N 天（`BYMONTHDAY`）、每月最后一个工作日（`BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1`）、每年、带 `COUNT > 1` 或 `UNTIL` 的规则、复杂/无法简化规则回退，以及历史存量 `daily`/`weekly`/`every`/`cron`/`at` 记录与 `active`/`paused`/`ended` 列表筛选及暂停态时间隐藏。
  - Web（`schedule-display.ts`）与 iOS（`ScheduleDisplay.swift`，通过 `src/IM/ios/Tests/schedule-display-vectors.json -> ../../shared/schedule-display-vectors.json` 软链并在 `NanoIM.xcodeproj/project.pbxproj` 注册）共同消费该向量并通过双端测试。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 更新 `src/IM/frontend/src/features/settings/agents/{schedule-display.ts,agent-detail-page.tsx}` 与中英文 `i18n`，展示 `active` + `paused` 任务、区分状态徽章、`paused` 态不展示陈旧时间戳、将 `rrule` 翻译为人类可读文案（保留折叠详情原规则与删除）；由前端 Vitest（含共享向量）及真浏览器走查验证（投影至 M1 `[worker]` 与 `[reviewer]`） |
| `Desktop (macOS)` | `shared` | `apps/desktop` 主窗口 WebView 直接加载 `src/IM/frontend` 构建产物，完整共享 Web 设置页的 `rrule` 展示、`active`/`paused` 状态区分、暂停态文案与删除交互，无原生壳额外协议字段变化 |
| `Desktop (Windows)` | `shared` | 同上，Windows Desktop 主窗口共享 `src/IM/frontend` 渲染与控制面 HTTP 契约，无平台专属设置页代码 |
| `iOS` | `native-sync` | 同步生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`；更新 `AgentCronJob` 解码 `status`，新增 `ScheduleDisplay.swift`、`ScheduleDisplayTests.swift` 及 `src/IM/ios/Tests/schedule-display-vectors.json` 软链并注册至 `NanoIM.xcodeproj/project.pbxproj`；更新 `AgentCronView` 仅显示 `active`/`paused`、区分「运行中/已暂停」胶囊、暂停态隐藏过期下次时间并展示可读规律与折叠详情；由 `src/IM/ios/scripts/build.sh unit-test`（Xcode `xcodebuild` 单元测试）验证（投影至 M1 `[worker]` 与 `[reviewer]`） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 跨三系统共享 `packages/product-contracts`、`packages/dsh-integration`、`packages/personal-assistant`、`apps/im-server` 与 `apps/node`（4 工具定时面、下线 `schedule_run`/`schedule_history`、逻辑时钟 `rrule`、`ScheduleDeletions` 乐观锁与冲突清理、`capabilities`/`approval`/`agent-settings`/`migration` 与随包内置 Skills）；由跨包构建、单测、依赖契约测试与隔离迁移演练验证（投影至 M1 `[worker]` 与 `[reviewer]`） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码正确性、契约与 Context/Skill 一致性 | 1) 新 4 工具 schema、主会话隔离、普通子 Agent 与 Worker 全部禁用、下线 `schedule_run`/`schedule_history` 无残余、乐观锁删除与恢复清理、逻辑时钟 `rrule`、三态 `status` 经 `agent-settings.ts` 投影与旧快照降级、以及一次性迁移脚本/提示词是否完整闭合且无遗留旧工具兼容死代码；<br>2) 模型实际可见的工具声明（含完整 `RRULE_HELP` 与主会话限定 `LIST_DESCRIPTION`）、`tool:schedule` 提示条件、随包内置 Skills 及缓存前缀是否一致无漂移；<br>3) `delta-spec` 与 `docs/specs/im/spec.md` 计数归并是否准确。 | `change-code-review` + `agent-context-review` + `verify-context-cache-prefix`（M1 实施完成与收尾前合并执行） | 审查完整 diff、单测/类型检查/契约检查输出、隔离迁移演练证据、以及抓取的首轮/续轮/子会话实际请求上下文快照与缓存前缀核验输出（共享本 unit evidence 目录） |
| 编组 2：真实产品旅程与三端设置页体验验收 | 1) 真实栈中用户通过对话创建一次性/每日/复杂 `rrule` 提醒、查看列表/详情（含 `lastDelivery`）、修改、暂停、恢复与删除是否全部符合 `spec.md` 验收标准；<br>2) Web/Desktop（真实浏览器）与 iOS（Xcode XCTest + 视图结构检查）设置页是否正确展示 `rrule` 可读规律、「运行中 / 已暂停」状态、暂停态不展示过期时间戳与空态，不误标为单次且不暴露已结束历史。 | `product-journey-review` + `frontend-experience-review`（M1 实施后基于同一套隔离运行栈合并验证） | 使用 `./scripts/e2e-up.sh` 启动隔离 IM + Node 栈，执行完整对话旅程 + 真实浏览器走查设置页（宽/窄视口截图存 evidence），并复核 Xcode XCTest 共享向量及视图断言结果 |

## 契约层增量 (delta-spec)

- `gateway/heartbeat-cron`：[docs/specs/gateway/heartbeat-cron.md](../../specs/gateway/heartbeat-cron.md) → [specs/gateway/heartbeat-cron.md](specs/gateway/heartbeat-cron.md)（MODIFIED `Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行`、`自动任务执行保留配置任务与实时人工同意的区别` 与 `Cron SHALL 保护生效安排并兑现单工具操作`：更新为 DSH 0.2.2 统一日历规则与 4 工具 `schedule_create/list/view/edit`，移除已下线的 `schedule_run`/`schedule_history` 手动运行与历史工具场景，明确暂停态不触发、恢复过期无未来点任务被拒、暂停态不阻断关闭 Cron 且继续锁死主会话归属）。
- `gateway/agent-capabilities`：[docs/specs/gateway/agent-capabilities.md](../../specs/gateway/agent-capabilities.md) → [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)（MODIFIED `Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖` 与 `Feature SHALL 保证完整依赖并与独立工具行为分离`：两处均将 `cron_scheduling` 依赖工具同步更新为 4 项 `schedule_create/list/view/edit`）。
- `gateway/tool-approval`：[docs/specs/gateway/tool-approval.md](../../specs/gateway/tool-approval.md) → [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)（MODIFIED `Nano Auto 的指定查询与会话计划记录不依赖分类审核`：只读免审集合纳入 `schedule_view` 并移除已下线的 `schedule_history`）。
- `im/agents-nodes`：[docs/specs/im/agents-nodes.md](../../specs/im/agents-nodes.md) → [specs/im/agents-nodes.md](specs/im/agents-nodes.md)（MODIFIED `HEARTBEAT.md 只读预览与 cron 任务管理经 WS RPC 代理到 gateway` 中的 `Web 配置页管理当前计划`：展示运行中与已暂停计划并清晰区分状态，暂停态不展示陈旧下次执行时间，准确将 `rrule` 渲染为单次或人类可读重复规律，折叠详情保留原规则与取消操作，继续隐藏已结束历史）。
- `im/ios-client`：[docs/specs/im/ios-client.md](../../specs/im/ios-client.md) → [specs/im/ios-client.md](specs/im/ios-client.md)（ADDED `原生 iOS 定时任务设置页清晰展示日历规则与暂停状态`：同步仅显示运行中与已暂停计划、状态胶囊区分「运行中/已暂停」、暂停态不附带过期下次时间、展示可读规律、详情展开保留指令/原规则/删除；归并时同步将 [docs/specs/im/spec.md](../../specs/im/spec.md) `Canonical Areas` 中 `iOS Client` 的 Requirement 计数 `+1`）。
- `gateway/global-agent`、`gateway/task-graphs`、`gateway/personal-agent`、`im/desktop-client`：`no spec delta`——主 Agent 专属边界、Task Graph `scheduled` 等待验证（仅要求 `status === 'active'`）、PA 主动规则与 Desktop 共享 WebView 语义均已被现有契约覆盖，仅随工具名变更同步随包内置 Skills 文案。

## 风险与回退

- **风险 1：上线时遗漏执行一次性部署迁移，或 IM DB 与节点 `config.yaml` 数组顺序不一致触发 `operation_conflict`**
  - **缓解**：[deployment-prompt.md](deployment-prompt.md) 锁定唯一确定性原地替换/清退去重算法并纳入迁移后顺序一致性核对；`readSettingsSnapshot` 对未清理的旧 `cron` 快照安全降级为 `unavailable` 避免 500。
- **风险 2：评测套件或测试夹具残留旧 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 引用**
  - **缓解**：在 M1 内全仓检索并同步更新 `evals/`、`packages/*/tests/`、`apps/*/tests/`、`src/IM/frontend/src/**/*.test.*` 与 iOS 测试，CI 全量跑绿。
- **风险 3：模型首次切换 `rrule` 时的格式正确率**
  - **缓解**：完整沿用 DSH `0.2.2` 官方打磨的 `RRULE_HELP` 与示例（含一次性 `COUNT=1` 示例），并在 M1 隔离评测/实测中核验一次通过率。
- **回退方案**：
  - 物理存储仍为 `@deepseek-ai/dsh-schedule` v2 `scheduleDomain`（未改变持久化格式）；若上线后需回退，停服切回上一发布版本，并从仓外备份目录还原 IM SQLite 数据库与各节点 `config.yaml`（恢复旧 `tool_allowlist`），重启即可完整回退（期间新建的 `rrule` 任务在上一版本 DSH 0.2.2-rc.5 `ScheduleService` 中同样原生可读可触发）。

## 一次性部署迁移

本 unit 包含面向已部署个人生产环境（IM 服务端 SQLite 数据库与各已绑定生产节点 `config.yaml`）的一次性配置迁移，用于将存量 `tool_allowlist` 及配置快照中的旧工具名 `schedule_update`/`schedule_delete` 按唯一确定性顺序一次性转换为 `schedule_view`/`schedule_edit`，清退已下线的 `schedule_run`/`schedule_history`，并清理不含新三态 `status` 的旧 `cron` 设置快照，从而不在产品代码中维护长期兼容壳。

完整迁移路径解析、停服前盘点、在途操作检查、仓外备份、单事务确定性转换、幂等续跑、回退步骤与隔离/生产验证边界详见 [deployment-prompt.md](deployment-prompt.md)。实施阶段（M1）须在隔离 SQLite + 节点 YAML 副本中完整验证迁移功能（含 `agentConfigurationFingerprint` 顺序一致性）、重复执行幂等性与失败回滚，生产仅执行迁移必需操作与有限只读核对。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node E2E 栈 | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | 核对 `./scripts/e2e-up.sh` 输出的 IM HTTP `/health` 返回 200 且测试节点状态为 `online` |

**Review 驱动方式**：
1. 静态与单元层：运行 `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、`pytest tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check` 及受影响包 Vitest（含 `src/IM/shared/schedule-display-vectors.json` 前端向量测试、IM `agent-settings.ts` 旧快照降级测试、`ScheduleDeletions` 冲突撤销与恢复测试、`NodeStore.purgeAgent` 新库与含遗留 `schedule_runs` 行旧库清理测试及隔离迁移演练测试）；
2. 原生 iOS 单测层：在具备 Xcode 与可用模拟器的 macOS 上运行 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices available` 获取模拟器 UDID，执行 `NANO_IOS_SIMULATOR_ID=<设备UDID> ./src/IM/ios/scripts/build.sh unit-test`（覆盖 `ScheduleDisplayTests` 共享向量测试与既有 iOS 合约测试）；
3. Context 与缓存层：运行受控上下文捕获与 `verify-context-cache-prefix`，核对模型实际可见 4 个 `schedule_*` 工具声明（无 `schedule_run`/`schedule_history`）、`tool:schedule` 提示词、普通子会话/Worker 工具禁用及随包内置 Skills；
4. 真实产品与前端体验层：复用 `./scripts/e2e-up.sh` 隔离栈，在主对话触发 `rrule` 定时创建/列出/查看详情/修改/暂停/恢复/删除旅程，并在真实浏览器核验 Web 设置页 `CronCard`（宽/窄视口）对 `active` + `paused`（暂停态不展示过期时间戳）及 `rrule` 规则的展示与空态；验收完毕运行 `./scripts/e2e-down.sh` 回收隔离资源。

**验收前置**：
- 本机 Node.js / pnpm / Python 3 环境；
- macOS 环境具备 Xcode 与可用 iOS Simulator（用于 `src/IM/ios/scripts/build.sh unit-test`）；
- 若执行真实模型对话旅程或 `verify-context-cache-prefix`，需按 `docs/development/local-development.md` 检查可用模型凭据，离线单测与逻辑时钟回归不依赖外部模型。

## Milestones

> 拆分判定：采用**单 Milestone（`M1-align-dsh-schedule-tools`）**。因为 `cron_scheduling` 工具名集合（4 项 `schedule_create`/`list`/`view`/`edit`，同时下线 `schedule_update`/`delete`/`run`/`history`）与 `scheduleActions` 共享契约贯通 `product-contracts`、`dsh-integration`、`personal-assistant`、`apps/node`、`apps/im-server`、`frontend`、`ios`、`evals` 与随包内置 Skills，必须原子切换才能保持全仓构建、类型检查和契约测试绿灯；强行横切分层只会制造无法独立交付的中间破损状态。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-align-dsh-schedule-tools | 全面对齐 DSH 0.2.2 定时 4 工具面、下线 `schedule_run`/`schedule_history`、逻辑时钟 RRULE 支持、三端设置页展示与一次性迁移 | 无 | A | `packages/product-contracts/`、`packages/dsh-integration/`（含 `package.json` 新增 `@deepseek-ai/dsh-util-time`、`features/cron.ts`、`cron-owners.ts`、`index.ts`、`capabilities.ts`、`capability-state.ts`、`policy/approval.ts`、`evaluation/`）、`packages/personal-assistant/`（`global-agent.ts`、`schedule-deletions.ts`、`store.ts`、随包内置 Skills）、`apps/node/`、`apps/im-server/`（含 `agent-settings.ts` 保留 `status` 与旧 `cron` 快照安全降级）、`src/IM/shared/schedule-display-vectors.json`、`src/IM/frontend/`、`src/IM/ios/`（含重生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`、新增 `ScheduleDisplay.swift`/`ScheduleDisplayTests.swift` 及 `Tests/schedule-display-vectors.json` 软链注册至 `NanoIM.xcodeproj/project.pbxproj`）、`evals/`、`docs/specs/`（含更新 `docs/specs/im/spec.md` Requirement 计数）归并 | `[reviewer]` `spec.md` 全部 4 条 Requirement / 9 条 Scenario 成立：① 主会话 Agent 仅暴露对齐 DSH 0.2.2 的 4 项定时工具（不再暴露 `schedule_run`/`schedule_history`），按 `rrule` 创建一次性/每日/复杂规律定时任务一次成功并返回本地时间，查看列表/详情（含 `lastDelivery`）、修改、暂停、恢复（含过期任务无未来点拒收）与乐观锁删除均限定当前主会话，不产生独立新会话且普通子 Agent 与 Worker 均不可见/不可用；② 只读免审（`schedule_list`、`schedule_view`）、非人工审批隔离与模型备用链保持有效；③ Web/Desktop（真实浏览器宽窄视口）与 iOS 设置页清晰展示 `active`/`paused` 状态、暂停态不展示陈旧时间戳、人类可读 `rrule` 规律（不误标单次）、空态及删除；④ 离线逻辑时钟评测完整支持 `rrule` 创建/编辑/暂停/恢复/推进；⑤ 一次性部署迁移在隔离副本验证存量白名单确定性顺序转换与旧工具清退（`agentConfigurationFingerprint` 一致）、幂等、旧快照精准清理与回滚闭环，Cron 关闭保护与单工具启用规则有效。<br>`[worker]` 全仓 `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、`pytest tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check` 及受影响包 Vitest（`product-contracts`、`dsh-integration`、`personal-assistant`、`apps/node`、`apps/im-server`、`frontend`、`evals`）与 iOS `NANO_IOS_SIMULATOR_ID=<UDID> ./src/IM/ios/scripts/build.sh unit-test`（含 `schedule-display-vectors.json` 双端向量测试）全部通过；完成隔离副本迁移演练（转换顺序与指纹保真、仅含 `run`/`history` 不越权提权、重复幂等、失败回滚）证据、实际请求上下文捕获的 `agent-context-review` 与 `verify-context-cache-prefix` 核验、Web 设置页宽窄视口截图取证、delta-spec 与 `docs/specs/im/spec.md` 计数归并及隔离栈资源回收。 |
