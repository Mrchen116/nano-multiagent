# Design Review: `feat-908-align-dsh-schedule-tools`

## Round 1

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `2b6be8f3-db66-4030-95ed-b75728ce6b05`, independent of author `d8bb0e83-776c-423a-99e6-4b4ef259a595`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整覆盖需求、现状断言、架构边界、接口与数据流闭合、`deployment-prompt.md`、Agent Context 设计、前端体验与原型边界、delta-spec 与 Milestone。
- **started_at**: `2026-12-09T15:13:21+09:00`
- **completed_at**: `2026-12-09T15:21:44+09:00`
- **duration**: `8m23s`

### Verdict

**Issues Found** — `3 CRITICAL / 5 WARNING`（另附 `2 Recommendations`）

整体架构方向成立（在 `features/cron.ts` 保留主会话收窄边界而不直接挂载跨会话的 `@deepseek-ai/dsh-tool-schedule`、引入公开 `@deepseek-ai/dsh-util-time@0.2.2-rc.5` 统一逻辑时钟 `rrule` 解析、沿用 DSH v2 存量存储不重写物理 `schedule.json`、一次性部署迁移清退旧工具名），但在真实产品组装入口（`apps/im-server/src/agent-settings.ts` 截断 `status` 与 HTTP/RPC schema 可空性冲突）、`ScheduleDeletions` 乐观锁与持久化删除意图的并发/恢复闭环、`deployment-prompt.md` 工具数组顺序确定性（直接影响 `agentConfigurationFingerprint` 导致 `operation_conflict`）以及 delta-spec / 暂停态时间文案 / 运行时子会话与 `view` 预留锁 / iOS 测试命令方面存在需修订缺口。

### Coverage 与证据

1. **现状断言与上游 DSH 公开导出核实（已核实，部分有缺口 → R1-C1, R1-W4, R1-W5）**
   - `@deepseek-ai/dsh-schedule@0.2.2-rc.5`（`node_modules/.pnpm/node_modules/@deepseek-ai/dsh-schedule/package.json`, `lib/types/index.d.ts`, `src/{domain,index,types,update}.ts`）：已核实根导出 `.` 包含 `ScheduleService`、`scheduleDomain`、`formatScheduleLocalTime`、`isRecurringScheduleRecord`、`resolveRecurringOccurrence`、`renderReminderFraming`、`renderRecurringReminderBatchFraming`、`ScheduleInputError`、`scheduleTitle` 等，且底层 `ScheduleService` 原生支持读取/触发存量 `daily`/`weekly`/`at`/`every`/`cron` 与新 `rrule`。
   - `@deepseek-ai/dsh-util-time@0.2.2-rc.5`（`node_modules/.pnpm/node_modules/@deepseek-ai/dsh-util-time/package.json`, `lib/types/index.d.ts`, `src/{rrule,recurrence}.ts`）：已核实根导出 `.` 公开 `RRule`（`RRule.parse(expr, { rejectIneffectiveSetPositions: true })`, `expression`, `timeZone`, `next`, `resolve`）与 `isFourDigitYearInstant`，显式加入 `packages/dsh-integration/package.json` 的 `dependencies` 后符合 `tests/contract/test_runtime_dependency_contract.py`（L223–255）公开导出与依赖声明红线。
   - `@deepseek-ai/dsh-tool-schedule@0.2.2-rc.5`（`src/index.ts`）：已核实其强暴露 `target: 'this_session' | 'new_once' | 'new'` 及 Host 级跨会话 `list`/`view`/`edit`，印证 Decision 1 不直接挂载上游插件的合理性。
   - 核实产品实际组装入口时发现 `design.md` 遗漏 `apps/im-server/src/agent-settings.ts:156–159`（`settingsSectionDisplay('cron')` 显式裁剪字段导致 `status` 丢失 → **R1-C1**）、`packages/dsh-integration/src/capabilities.ts:166–175`（普通子 Agent `isOrdinaryChild` 未禁用前 4 个 `schedule_*` → **R1-W4**）、`packages/dsh-integration/src/index.ts:240`（`held` 回调豁免列表未含 `view` → **R1-W4**），以及 `src/IM/ios/` 无 `Package.swift`（用 `xcodebuild` 而非 `swift test` → **R1-W5**）。

2. **架构判断、职责归属与既有能力复用（架构主线合理；`ScheduleDeletions` 闭环需收口 → R1-C2）**
   - 依赖方向符合 `AGENTS.md` / `SPEC.md` / `test_runtime_dependency_contract.py`：仅 `packages/dsh-integration` 引入 `@deepseek-ai/dsh-util-time` 公开导出，PA/Node/IM/Clients 通过 `@nano/product-contracts` 解耦。
   - 逻辑时钟复用 `@deepseek-ai/dsh-util-time` 的 `RRule` 与 `@deepseek-ai/dsh-schedule` 的 `resolveRecurringOccurrence`（且 `advanceClock` 对 `isRecurringScheduleRecord` 为 `true` 的 `rrule` 含 `COUNT=1` 自动推进并在 `nextScheduledAt === undefined` 时置 `ended`），避免了自研解析器分叉。
   - 删除链路继续由 `packages/personal-assistant/src/schedule-deletions.ts` 承担持久意图与崩溃恢复职责，方向正确，但新增 `expectedUpdatedAt` 乐观锁与现有“先写 `pending` 意图再执行 `action: 'delete'`”及 `recover()` 流程存在冲突（→ **R1-C2**）。

3. **需求覆盖与用户约束核对（核心场景覆盖完整）**
   - 覆盖 `spec.md` 全部 4 条 Requirement / 9 条 Scenario 及 Q1/Q2 澄清结论（不加前端手工创建/编辑/暂停/恢复按钮、不在运行时堆砌旧工具名/多 selector 长期兼容壳）。
   - `evals/pa-eval-rig.ts:615`（`toolAllowlist.includes('schedule_delete')` → `schedule_edit` 与 `expectedUpdatedAt` 透传）、`apps/node/src/migration.ts:13`、`packages/dsh-integration/src/evaluation/{halo,halo-runtime}.ts`、`packages/dsh-integration/src/policy/approval.ts:300`（`schedule_view` 并入免审）、`packages/dsh-integration/src/capability-state.ts:33` 均已在现状与范围中识别。

4. **一次性部署迁移 `deployment-prompt.md` 核对（存在 1 CRITICAL + 1 WARNING → R1-C3, R1-W2）**
   - 已逐项对照 `apps/im-server/src/schema.sql`（L66–92 `agent_profiles`、L247–265 `agent_config_operations`、L710–716 `agent_settings_snapshots`）、`apps/im-server/src/configuration-records.ts:42`、`packages/personal-assistant/src/configuration.ts:24,27` 验证表名、列名、状态值与 `operations` JSON 路径：全部真实存在且准确。
   - 验证边界符合 `docs/changes/README.md#一次性部署提示词`：功能/幂等/失败回滚演练留在隔离副本（M1），生产阶段仅停服前盘点、仓外备份、单事务/原子替换与有限只读核对，未将生产测试写入或额外重启演练塞进部署流程。
   - **缺陷**：① Step 3 L58 “在原位置/末尾” 允许 IM DB 与 Node `config.yaml` 产出不同顺序的 `tool_allowlist`，而 `agentConfigurationFingerprint`（`packages/product-contracts/src/configuration.ts:60,76`）对数组保序哈希，会直接触发 `operation_conflict`（→ **R1-C3**）；② Step 1 L42 `OR section = 'cron'` 未区分是否缺少 `status`，升级后重新运行盘点将永久误报不跳过（→ **R1-W2**）。

5. **Agent Context Engineering 专项审查（设计模式）（整体清晰，有 1 处实现衔接缺口 → R1-W4，1 条建议 → R1-R2）**
   - 主会话模型：完整沿用 DSH `0.2.2` `RRULE_HELP` 与示例（含 `COUNT=1` 单次规则示例与 `DTSTART;TZID=...`）、输出 `scheduledAtLocal` / `status` / `updatedAt`、移除 `target` 参数防止跨会话/新会话幻觉、随包内置 Skills（`nanoassistant-docs`、`nano-proactive-care`、`nano-ongoing-work`、`nano-plugin-development`、`nano-event-source-development`）同步更新，且静态工具声明首轮固定不破坏 KV Cache 前缀。
   - 子会话/Worker：`ToolSelection.refresh` 需确保普通 DSH 子会话（`isOrdinaryChild`）与 Global Worker 同级移除全部 6 个 `schedule_*` 工具声明，不能遗漏前 4 项（→ **R1-W4**）。
   - Auto 审批模型：`schedule_list` / `schedule_view` / `schedule_history` 只读免审，`schedule_create` / `schedule_edit`（含 update/pause/resume/delete）/ `schedule_run` 保持审核，边界清晰。
   - 实施后观察要点（已覆盖于 `design.md` 审查编组 1）：首轮与续轮出站请求中 6 个 `schedule_*` schema、`tool:schedule` 注入条件、普通子会话/Worker 工具目录及 `verify-context-cache-prefix`。

6. **前端体验专项审查与原型边界检查（设计模式）（原型豁免合理；暂停态时间展示未收口 → R1-W3）**
   - 原型边界（`frontend-experience-review/references/prototype-and-runbook.md`）：仅在现有 `CronCard` 与 `AgentCronView` 卡片中补充 `active`/`paused` 状态标签与 `rrule` 可读文本格式化，不新增页面、弹窗、表单或新操作按钮；Web 跳过 `prototype.html`、iOS 跳过 HTML 原型均符合原型边界规范。
   - 体验缺陷：DSH 暂停任务不清空 `record.scheduledAt`（可能已过期），`design.md` L222 对 Web 给出未收口的“视觉弱化下次执行时间或标注「已暂停」”，L223 对 iOS 要求“展示可读规律与下次本地时间”而未区分暂停态，极易把过期的旧时间戳显示为“下次执行”误导用户（→ **R1-W3**）。

7. **契约层增量（delta-spec）核对（存在 1 处遗漏 → R1-W1）**
   - `specs/gateway/heartbeat-cron.md`、`specs/gateway/tool-approval.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md` 均锚定正确 canonical target，且语义收窄恰当、不误判等价实现。
   - **遗漏**：`specs/gateway/agent-capabilities.md` 仅修改了 `Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`，遗漏了同一 canonical 文件 L928–934 中同样写死 6 工具名的 `Feature SHALL 保证完整依赖并与独立工具行为分离`（`Cron 需要 schedule_create/list/update/delete/run/history`）（→ **R1-W1**）。

8. **Milestone 与本次审查安排核对（拆分与编组合理；iOS 验证命令需修正 → R1-W5）**
   - 单 Milestone（`M1-align-dsh-schedule-tools`）拆分判定合理：共享契约与工具名切换跨 `product-contracts` / `dsh-integration` / `personal-assistant` / `apps/node` / `apps/im-server` / `frontend` / `ios` / `evals` 原子联动。
   - 审查编组 1（`change-code-review` + `agent-context-review` + `verify-context-cache-prefix`）与编组 2（`product-journey-review` + `frontend-experience-review`）覆盖所有重要风险点且合并高效，无冗余 Gate。
   - Runbook 与 M1 退出标准把 iOS 单元测试写成 `swift test`，与实际 Xcode 工程不符（→ **R1-W5**）。

### 历史问题闭环

Round 1 首次审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `apps/im-server/src/agent-settings.ts` 裁剪 `status` 字段且 HTTP / RPC / 快照层的 `status` 可空性契约冲突

- **位置**：`design.md` §现状分析（L13–14, L27–28）、§接口与数据流 §3（L198, L204）、§5（L220）、§Milestones（L293）
- **证据**：
  1. Web `CronCard`（`src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:459`）与 iOS `AgentCronView`（`src/IM/ios/NanoIM/Features/Agents/AgentSkillsView.swift:310`）的实际数据入口均为 `GET /im/v1/agents/:agent_id/settings/sections/cron`。
  2. 该入口在 `apps/im-server/src/agent-settings.ts:156–159` 通过 `settingsSectionDisplay('cron', ...)` 执行白名单投影：`pick(job, ['id','name','instruction','schedule','enabled','delete_after_run'])`，**会直接丢弃 `status` 字段**，而 `design.md` 全文未提及该文件。
  3. 同时，`packages/product-contracts/src/im-control-http.ts:15` 定义 `const cron = scheduleActions.jobs.result.element.extend({sessionId:text.optional()}).array()`，并在 `apps/im-server/src/control-routes.ts:386,396,405` 对实时投影和 `readSettingsSnapshot` 结果执行严格 Zod `parse`。`design.md` L198 将 `scheduleActions.jobs` 的 `status` 设为必填，L204 又将 `node-rpc.ts` `job.status` 设为可选，L220 又要求客户端按缺省 `status` 容错，三层 schema 彼此冲突。
- **未修后果**：
  - 实施时若漏改 `agent-settings.ts:158`，`control-routes.ts:396` 校验立即抛错导致三端设置页全量报 `read_failed`（或若 schema 宽松则静默丢弃 `status`，三端永远看不到 `paused` 状态）。
  - 即便改了 `agent-settings.ts:158`，只要 `im-control-http.ts` 的 `cron` 继承必填 `status` 且 `readSettingsSnapshot` 无旧快照降级守卫，开发态或滚动升级期间读到不含 `status` 的旧节点响应或旧 `agent_settings_snapshots` 缓存会直接在 `control-routes.ts:387,405` 触发未捕获的 500 错误。
- **修订要求**：
  - 在 `design.md` 明确列出 `apps/im-server/src/agent-settings.ts` 改动：`settingsSectionDisplay('cron', ...)` 的 `pick` 白名单增加 `'status'`；
  - 明确收口三层契约的 `status` 可空性（例如：`scheduleActions.jobs` 必填 `status`，`node-rpc.ts` 与 `im-control-http.ts` 的 `cron` 统一设为 `status: scheduleStatus.optional()` 以匹配 L220 过渡容错，或在 `readSettingsSnapshot` 对缺失 `status` 的旧 `cron` 快照比照 `usage`/`configuration` 显式降级为 `unavailable`）。

#### `R1-C2` [CRITICAL] `ScheduleDeletions` 乐观锁（`expectedUpdatedAt`）设计与现有“先落盘意图后执行删除”及崩溃恢复机制冲突

- **位置**：`design.md` §关键决策 #4（L124–126）、§接口与数据流 §2（L172–184）
- **证据**：
  1. `design.md` L125 要求：“当乐观锁不匹配时在底层直接返回 `{ id, deleted: false, code: 'schedule_conflict' }` 且**不落盘删除意图**，由 `schedule_edit` 统一映射为 `{ id, code: 'schedule_conflict' }`。”
  2. 实际 `packages/personal-assistant/src/schedule-deletions.ts:29–58` 的执行顺序是：先调 `action: 'jobs'`（无 `updatedAt` 字段），在 L41 **先调用 `store.createScheduleDeletion(intent)` 落盘 `phase: 'pending'` 意图**，随后才在 `execute(intent)` L51 调用 `runtime.request('schedule.command', { action: 'delete', ... })`。
  3. 当 `action: 'delete'` 返回 `{ id, deleted: false, code: 'schedule_conflict' }` 时，现有 `execute(intent)` L52–55 检查任务仍在列表中并直接 `throw new Error('Native Schedule deletion is unconfirmed')`——这会导致：① `features/cron.ts` 的 `runForRootSession` 把异常吞成 `internal_error` 而非 `schedule_conflict`；② `node.sqlite3` 的 `schedule_deletions` 表遗留僵尸 `pending` 意图；③ `ScheduleDeletionIntent` 未持久化 `expectedUpdatedAt`、`NodeStore` 无删除意图清理方法，后续 `ScheduleDeletions.recover()` 重放 `action: 'delete'` 时不带 `expectedUpdatedAt`，会**静默强删已被并发修改的定时任务**。
  4. 仅在落盘前做一次 `view` 预检无法消除“预检通过 → 落盘意图 → 并发编辑发生 → `action: 'delete'` 返回 `schedule_conflict`”的 TOCTOU 竞态窗口。
- **未修后果**：带 `expectedUpdatedAt` 的 `schedule_edit(action="delete")` 遇并发冲突时返回错误码失真（`internal_error`）、留下死锁/僵尸删除意图，甚至在节点重启恢复后击穿乐观锁误删用户刚修改的新日程。
- **修订要求**：
  - 在 `design.md` 完整闭合 `ScheduleDeletions` + `NodeStore` + `apps/node/src/main.ts` 的乐观锁与恢复状态机：① `ScheduleDeletionIntent` 增加可选 `expectedUpdatedAt?: string | null` 字段并在 `execute()` 与 `recover()` 透传给 `schedule.command({ action: 'delete' })`；② 可选前置比对减少无效写盘，且当 `action: 'delete'` 返回 `{ id, deleted: false, code: 'schedule_conflict' }` 时，通过 `NodeStore` 删除/撤销该 `pending` 意图（新增 `deleteScheduleDeletion(operationId)`）并直接返回 `{ id, deleted: false, code: 'schedule_conflict' }`，不抛错、不发删除通知；③ `recover()` 遇到 `schedule_conflict` 时将其视为终态中止并清理意图，绝不丢弃 `expectedUpdatedAt` 重试；④ `apps/node/src/main.ts:1130–1132` 校验并透传可选 `expectedUpdatedAt`。

#### `R1-C3` [CRITICAL] `deployment-prompt.md` 工具白名单插入位置不唯一（“在原位置/末尾”），会破坏 `agentConfigurationFingerprint` 一致性并触发 `operation_conflict`

- **位置**：`deployment-prompt.md` §2 Step 3（L58, L73）
- **证据**：
  1. `deployment-prompt.md` L58 规定：“移除 `'schedule_update'` 与 `'schedule_delete'`，**在原位置/末尾**按序补入 `'schedule_view'` 与 `'schedule_edit'` 并去重，其余工具名与顺序原样保留。”
  2. 实际 `packages/product-contracts/src/configuration.ts:60,76` 的 `agentConfigurationFingerprint` 对对象键排序，但**严格保留 `tool_allowlist` 数组元素顺序**参与 SHA-256 哈希。
  3. 用户下次在设置页修改该 Agent 任意配置时，`apps/im-server/src/control.ts:259` 用 IM DB `agent_profiles.tool_allowlist_json` 计算 `expected_previous_fingerprint`，`packages/personal-assistant/src/configuration.ts:64–68` 将其与节点 `config.yaml` 的 `agentConfigurationFingerprint(current)` 比对，两者数组顺序哪怕只差一位即直接以 `operation_conflict` 拒绝保存。
- **未修后果**：若部署执行时 IM DB 与节点 `config.yaml` 分别采用了“原位置”和“末尾”两种不同插入策略，所有受迁移 Agent 在上线后都会持续遭遇 `operation_conflict`，无法通过 Web/iOS 保存任何配置修改。
- **修订要求**：
  - 在 `deployment-prompt.md` 锁定唯一确定性算法供 IM DB 与所有节点 `config.yaml` 共同遵守（例如：记录首个命中 `'schedule_update'` 或 `'schedule_delete'` 的索引，在该位置依次插入 `'schedule_view'`、`'schedule_edit'`，移除其余所有 `'schedule_update'`/`'schedule_delete'`，再按首次出现顺序去重）；
  - 在迁移后只读核对中补充“IM DB `agent_profiles.tool_allowlist_json` 与对应在线节点 `config.yaml` `tool_allowlist` 顺序及内容完全一致”的核验项。

#### `R1-W1` [WARNING] Delta-spec `specs/gateway/agent-capabilities.md` 遗漏第二处 6 工具依赖声明（`Feature SHALL 保证完整依赖并与独立工具行为分离`）

- **位置**：`docs/changes/feat-908-align-dsh-schedule-tools/specs/gateway/agent-capabilities.md`、`design.md` §契约层增量（L248, L251）
- **证据**：
  - Canonical `docs/specs/gateway/agent-capabilities.md` 中有两处列出 Cron 依赖工具：
    1. L881 / L909：`Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖` → `Scenario: 启用 Cron 能力提供允许的原生调度工具`（delta 已改）；
    2. L928 / L932：`Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离` → `Scenario: 开启 Feature 展开完整依赖`（原文仍为 `Cron 需要 schedule_create/list/update/delete/run/history`，delta **完全遗漏**）。
  - 此外，`specs/im/ios-client.md` 新增了一条 Requirement，按 `docs/specs/CONTRIBUTING.md:14,30`，归并时需同步更新 `docs/specs/im/spec.md` `Canonical Areas` 的 Requirement 计数以通过 `./scripts/docs-check`。
- **未修后果**：归并后 `docs/specs/gateway/agent-capabilities.md` 内部自相矛盾（L909 要求 `view/edit`，L932 仍要求 `update/delete`）。
- **修订要求**：
  - 在 `specs/gateway/agent-capabilities.md` 补充 `### Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离` 下的 `#### Scenario: 开启 Feature 展开完整依赖`（同步更新为 `schedule_create/list/view/edit/run/history`，并注明同 Requirement 下未变更的其余 Scenario 保持不变）；
  - 在 `design.md` §契约层增量中注明合并 `im/ios-client` 新增 Requirement 时同步更新 `docs/specs/im/spec.md` 计数。

#### `R1-W2` [WARNING] `deployment-prompt.md` 跳过判据中 `OR section = 'cron'` 在迁移重启后会产生永久误报

- **位置**：`deployment-prompt.md` §2 Step 1（L27, L35–45）、§2 Step 3（L63–71）
- **证据**：
  - L42 查询 `agent_settings_snapshots` 时使用无条件 `OR section = 'cron'`，并将该查询计数为 `0` 作为 L45 的跳过判据之一。
  - 新版本启动后，只要用户访问过任一 Agent 的定时任务设置页，IM 就会写入带三态 `status` 的新版 `section = 'cron'` 快照。后续若因滚动部署新节点或二次核对重跑该检查，查询 #2 恒返回 `> 0`，无法命中跳过判据。
  - 另：L27 写“执行以下 4 项只读检查”，但编号仅列 1–3（在途操作检查单独成项），L45 称“上述 1、2、3 三项”，编号表述略有不一致。
- **未修后果**：在已完成迁移的环境中复跑检查时无法自动跳过，误触发停服和清除有效的新版 `cron` 缓存快照。
- **修订要求**：将 Step 1（盘点/跳过判据）与 Step 3（清理/提交前断言）中 `section = 'cron'` 的条件收窄为仅匹配缺失 `status` 的旧快照，例如 `section = 'cron' AND EXISTS (SELECT 1 FROM json_each(data_json) WHERE json_type(value, '$.status') IS NULL)`；同时统一 L27 的检查项编号。

#### `R1-W3` [WARNING] Web `CronCard` 与 iOS `AgentCronView` 对 `paused` 任务的“下次执行时间”呈现未收口，存在展示过期旧时间戳误导用户的风险

- **位置**：`design.md` §5（L222–223）、`specs/im/agents-nodes.md`（L11–13）、`specs/im/ios-client.md`（L9, L14）
- **证据**：
  - `@deepseek-ai/dsh-schedule/src/index.ts:196–214` 中，暂停任务（`active: false`）只将 `status` 改为 `'paused'`，保留旧的 `record.scheduledAt`（暂停跨越原触发点后即为过去时间）。
  - `design.md` L222 对 Web 保留了未收口二选一（“视觉弱化下次执行时间**或**标注「已暂停」”），L223 对 iOS 笼统写“行副标题展示可读规律与下次本地时间”，未定义 `paused` 态的展示行为。
- **未修后果**：在 Web/Desktop 或 iOS 上查看已暂停任务时，用户看到“下次执行：2026年12月1日 09:00（已过时间）”与“已暂停”并存，误以为任务漏跑或仍会触发。
- **修订要求**：在 `design.md` §5 明确收口双端 `paused` 态的时间槽位规则：当 `status === 'paused'` 时，不再将陈旧 `scheduledAt` 展示为“下次执行 / Next run”，而是在该槽位明确显示已暂停文案（例如 Web 下次执行区显示“已暂停（恢复后继续）”/ “Paused”，iOS 副标题仅展示可读规律与状态胶囊、不附带过期“下次触发时间”），并保持三端一致。

#### `R1-W4` [WARNING] `packages/dsh-integration` 两处实际组装点遗漏：普通子 Agent 禁用集（`capabilities.ts`）与 `CronOwners` 预留锁豁免（`index.ts`）

- **位置**：`design.md` §现状分析（L20–21）、§接口与数据流 §4（L215）
- **证据**：
  1. `packages/dsh-integration/src/capabilities.ts:166–175`：当前仅在 `if (workRole)`（L166）中禁用 `'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete'`，而 `if (isOrdinaryChild(agent) || workRole)`（L167）仅禁用了 `'schedule_run', 'schedule_history'`。若只做工具名替换，`isOrdinaryChild(agent)`（单会话或嵌套普通 DSH 子 Agent）仍会在模型工具声明中看到 `schedule_create`/`list`/`view`/`edit`，与 `design.md` L215“子会话仍完全不可见”矛盾。
  2. `packages/dsh-integration/src/index.ts:240`：`this.cron = new CronOwners(ctx, process.env.DSH_HOME!, (agentId, action) => !['catalog', 'history', 'list', 'delete'].includes(action) && ...)` 未将只读动作 `'view'` 列入豁免；且 `index.ts:1073` 的 `scheduleHandlers.jobs` 通过 `...schedule` 解构透传字段，需明确写出透出 `status` 且避免非 schedule 字段（如若 `catalog` 扩展字段）污染 `schedule` 对象。
- **未修后果**：普通子 Agent 暴露不可用定时工具 schema 浪费上下文并诱导误调；`cron_scheduling` 配置准备阶段只读 `schedule.command(action='view')` 被误拦截。
- **修订要求**：在 `design.md` 明确：① `capabilities.ts:167` 将全部 6 个 `schedule_*` 工具统一归入 `if (isOrdinaryChild(agent) || workRole)` 禁用集；② `index.ts:240` 将 `'view'` 加入只读豁免列表 `['catalog', 'history', 'list', 'view', 'delete']`，并明确 `scheduleHandlers.jobs`（L1073）透出 `status` 字段。

#### `R1-W5` [WARNING] `Runbook for Reviewer` 与 M1 退出标准将 `src/IM/ios` 测试命令写为 `swift test`，与实际 Xcode 工程不符

- **位置**：`design.md` §Runbook for Reviewer（L284）、§Milestones（L293）
- **证据**：`src/IM/ios/` 是 Xcode 工程（`src/IM/ios/NanoIM.xcodeproj`），目录中不存在 `Package.swift`，执行 `swift test` 会直接失败。仓库实际的 iOS 单测构建与运行方式见 `src/IM/ios/README.md:31,55`（`xcodebuild ... -project src/IM/ios/NanoIM.xcodeproj`），且新增的 `ScheduleDisplay.swift`、测试文件及 `src/IM/ios/Tests/schedule-display-vectors.json -> ../../shared/schedule-display-vectors.json` 软链均需注册到 `NanoIM.xcodeproj/project.pbxproj`。
- **未修后果**：实施或审查按 Runbook 执行失败，或遗漏将新 Swift 文件与共享向量注册到 `project.pbxproj` 导致未参与编译测试。
- **修订要求**：将 `swift test` 替换为本仓 `src/IM/ios/README.md` 约定的 `xcodebuild` 单元测试命令，并在 M1 范围/验证说明中注明 `NanoIM.xcodeproj/project.pbxproj` 文件注册与 `Tests/schedule-display-vectors.json` 软链约定。

### Recommendations

- **`R1-R1`**：明确注明 `schedule_list` 的 `limit` 范围与默认值选择。`@deepseek-ai/dsh-schedule@0.2.2-rc.5` 导出的常量为 `DEFAULT_LIST_LIMIT = 100`、`MAX_LIST_LIMIT = 500`，而 `design.md` L142/L200 指定为 `1–100`（默认 `20`）。单会话日程量小，收窄为 `20 / 100` 合理，但建议在设计中注明为刻意收窄（避免实施时误引入上游常量与 `runtime-rpc-schedule.ts` Zod 校验冲突）。
- **`R1-R2`**：移植 DSH `0.2.2` 工具描述到 `features/cron.ts` 时，明确替换 `@deepseek-ai/dsh-tool-schedule/src/index.ts:203` 的 `LIST_DESCRIPTION`（原文含 `"including tasks created from other sessions"`），改写为限定当前主会话（`"bound to this main Session"`），避免模型误以为可以查询或编辑其他会话的日程。


### Author Resolutions

- **`R1-C1`** — `accepted`：核实 `apps/im-server/src/agent-settings.ts:156–159`（`settingsSectionDisplay('cron')`）确实通过 `pick` 裁剪掉了 `status`，且 `control-routes.ts:386,396,405` 对实时投影和快照结果均做严格 Zod 校验。已修订 `design.md`（§现状分析、§可复用能力、§关键决策 #5、§接口与数据流 §3、§5、§Milestones）：明确在 `agent-settings.ts` 的 `pick` 白名单加入 `'status'` 并校验三态合法性，同时在 `readSettingsSnapshot` 对缺失 `status` 的旧 `cron` 缓存快照比照 `usage`/`configuration` 安全降级为 `unavailable`；全链路 `scheduleActions.jobs` / `im-control-http.ts` / 生成产物统一为必填三态 `status`（`node-rpc.ts` 线层容许接收检查并由 `settingsSectionDisplay` 强制校验），移除原 §5 中矛盾的客户端缺省回退表述。
- **`R1-C2`** — `accepted`：核实 `packages/personal-assistant/src/schedule-deletions.ts:29–58` 先落盘 `phase: 'pending'` 意图再调 `action: 'delete'`，且现有 `execute`/`recover` 未保存 `expectedUpdatedAt` 也无冲突清理机制。已修订 `design.md`（§现状分析、§架构总览、§关键决策 #4、§接口与数据流 §2、§Milestones）：完整定义 `ScheduleDeletionIntent.expectedUpdatedAt?: string | null` 持久化、`NodeStore.deleteScheduleDeletion(operationId)` 冲突撤销方法、`execute()` 在收到 `schedule_conflict` 时立即撤销 `pending` 意图并跳过通知/修复、`recover()` 携原 `expectedUpdatedAt` 重放并在冲突时终态清理，以及 `apps/node/src/main.ts` 与 `evals/pa-eval-rig.ts` 参数校验与透传。
- **`R1-C3`** — `accepted`：核实 `packages/product-contracts/src/configuration.ts:60,76` 的 `agentConfigurationFingerprint` 严格保留 `tool_allowlist` 数组顺序。已修订 `deployment-prompt.md`（§1、§2 Step 3、§4）与 `design.md`（§风险与回退、§一次性部署迁移、§Milestones）：锁定唯一确定性算法（首个命中 `schedule_update`/`schedule_delete` 的索引处原地插入 `schedule_view`、`schedule_edit`，移除全部旧项后按首次出现去重），IM DB 与全部节点 `config.yaml` 共享同一算法，并在迁移隔离验证与生产只读核对中增加 IM DB 与节点 `config.yaml` 元素顺序及 `agentConfigurationFingerprint` 一致性核验。
- **`R1-W1`** — `accepted`：核实 `docs/specs/gateway/agent-capabilities.md:928–934` 存在第二处 Cron 6 工具列举。已修订 `specs/gateway/agent-capabilities.md` 补齐 `Feature SHALL 保证完整依赖并与独立工具行为分离` 下的 `开启 Feature 展开完整依赖` Scenario，并在 `design.md` §契约层增量、§本次审查安排及 §Milestones 中显式注明合并 `im/ios-client` 新增 Requirement 时同步更新 `docs/specs/im/spec.md` 的 Requirement 计数。
- **`R1-W2`** — `accepted`：已修订 `deployment-prompt.md`（§2 Step 1 盘点/跳过判据、§2 Step 3 清理/提交前断言、§4 核对），将 `section = 'cron'` 的条件精确收窄为 `section = 'cron' AND EXISTS (SELECT 1 FROM json_each(data_json) WHERE json_type(value, '$.status') IS NULL)`，仅命中缺失 `status` 的旧快照，并统一 Step 1 编号表述（3 项盘点 + 必检在途操作检查）。
- **`R1-W3`** — `accepted`：核实 DSH 暂停任务保留原 `record.scheduledAt`。已修订 `design.md`（§关键决策 #5、§接口与数据流 §5、§五端对齐矩阵）、`specs/im/agents-nodes.md` 与 `specs/im/ios-client.md`：明确三端在 `status === 'paused'` 时均不展示陈旧或过期的原 `scheduledAt` 时间戳（Web/Desktop 下次执行槽位固定显示「已暂停（恢复后继续）」/「Paused (resumes when reactivated)」，iOS 副标题仅展示可读规律与「已暂停」状态胶囊）。
- **`R1-W4`** — `accepted`：核实 `packages/dsh-integration/src/capabilities.ts:166–175` 与 `packages/dsh-integration/src/index.ts:240,1073`。已修订 `design.md`（§现状分析、§接口与数据流 §1/§3/§4、§本次审查安排、§Milestones）：明确将全部 6 个 `schedule_*` 工具统一归入 `if (isOrdinaryChild(agent) || workRole)` 禁用集；在 `index.ts:240` 将 `'view'` 加入只读豁免列表 `['catalog', 'history', 'list', 'view', 'delete']`；明确 `scheduleHandlers.jobs`（L1073）显式投影 `status` 字段。
- **`R1-W5`** — `accepted`：核实 `src/IM/ios/` 为 Xcode 工程（无 `Package.swift`），以 `src/IM/ios/README.md` 约定的 `NANO_IOS_SIMULATOR_ID=<设备UDID> ./src/IM/ios/scripts/build.sh unit-test` 运行单元测试。已修订 `design.md`（§现状分析、§接口与数据流 §5、§五端对齐矩阵、§Runbook for Reviewer、§Milestones），替换 `swift test` 为 `build.sh unit-test`，并注明 `ScheduleDisplay.swift`、`ScheduleDisplayTests.swift` 与 `src/IM/ios/Tests/schedule-display-vectors.json` 软链须注册到 `NanoIM.xcodeproj/project.pbxproj`。
- **`R1-R1`** — `accepted`：已在 `design.md` §接口与数据流 §1 明确注明 `schedule_list` 的 `limit` 范围为单会话刻意收窄（`1–100`、默认 `20`，区别于 DSH Host 级 `100 / 500`），与 `runtime-rpc-schedule.ts` 校验保持一致。
- **`R1-R2`** — `accepted`：已在 `design.md` §接口与数据流 §1、§4 与 §本次审查安排中明确要求改写上游 `LIST_DESCRIPTION`，移除 `"including tasks created from other sessions"`，改为明确限定当前主会话。


## Round 2

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `2b6be8f3-db66-4030-95ed-b75728ce6b05`, same reviewer as Round 1, independent of author `d8bb0e83-776c-423a-99e6-4b4ef259a595`)
- **review_mode**: `delta`
- **mode_reason**: 本轮改动为针对 Round 1 全部 8 项问题（`R1-C1`–`R1-C3`, `R1-W1`–`R1-W5`）及 2 项建议（`R1-R1`–`R1-R2`）的有界设计修订，未改变原始需求、顶层架构边界或 Milestone 拆分；核验所有改动范围与波及面，未受影响项引用 Round 1 证据。
- **started_at**: `2026-12-09T15:26:37+09:00`
- **completed_at**: `2026-12-09T15:27:28+09:00`
- **duration**: `51s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

Round 1 提出的全部 3 项 CRITICAL、5 项 WARNING 及 2 项 Recommendations 均已实质闭环，且未引入新缺陷或契约矛盾；方案已具备进入实施阶段（`M1-align-dsh-schedule-tools`）的完整前提。

### Coverage 与证据

1. **IM 服务端 `agent-settings.ts` 与跨层 `status` 契约闭环（本轮增量核实）**
   - 核对 `design.md`（L28, L55, L74, L137–139, L212, L218, L220–224, L239, L319）：已明确将 `apps/im-server/src/agent-settings.ts` 纳入改动——`settingsSectionDisplay('cron', ...)` 将 `'status'` 加入 `pick` 白名单并校验三态合法性（缺失则 `502`）；`readSettingsSnapshot` 对缺失 `status` 的旧 `cron` 快照比照 `usage`/`configuration` 安全降级为 `{ source: 'unavailable', captured_at: null, data: null, error: null }`；`scheduleActions.jobs`、`im-control-http.ts` 与三端前端/iOS 均统一使用必填三态 `status`，不再存在 schema 与客户端回退表述冲突。

2. **`ScheduleDeletions` 乐观锁与崩溃恢复状态机（本轮增量核实）**
   - 核对 `design.md`（L27, L54, L93, L129–135, L183–198, L303, L319）：已完整闭环 `ScheduleDeletionIntent.expectedUpdatedAt?: string | null` 持久化、`NodeStore.deleteScheduleDeletion(operationId)`、`execute()` 在收到 `{ id, deleted: false, code: 'schedule_conflict' }` 时立即撤销 `pending` 意图并跳过通知/修复、`recover()` 携持久化 `expectedUpdatedAt` 重放并在冲突时终态清理，以及 `apps/node/src/main.ts` / `evals/pa-eval-rig.ts` 参数校验与透传。

3. **`deployment-prompt.md` 确定性数组顺序与旧快照精准筛选（本轮增量核实）**
   - 核对 `deployment-prompt.md`（L17–22, L27–52, L60–82, L89, L100–104）与 `design.md`（L75, L121, L281–282, L292–294, L319）：已锁定唯一确定性工具名映射算法（首个命中下标原地插入 `'schedule_view'`、`'schedule_edit'`，移除其余旧项并按首次出现去重），确保 IM DB 与节点 `config.yaml` 产出完全一致的数组顺序与 `agentConfigurationFingerprint`，并增补隔离指纹比对与生产只读顺序一致性核对。
   - 在本机 `node:sqlite`（`DatabaseSync`）实测 Step 1/3 的 SQLite 查询（`section = 'cron' AND EXISTS (SELECT 1 FROM json_each(data_json) WHERE json_type(value, '$.status') IS NULL)`）：空数组 `[]` 与含 `status: "active"` 的新版快照均返回不命中，缺失 `status` 的旧 `cron` 快照与含 `schedule_update` 的 `configuration` 快照精确命中；Step 1 编号（3 项盘点 + 必检在途操作检查）亦已一致。

4. **Delta-spec、三端暂停态体验、运行时子会话与 iOS 验证命令（本轮增量核实）**
   - 核对 `specs/gateway/agent-capabilities.md`（L7–24）：补齐 `Feature SHALL 保证完整依赖并与独立工具行为分离` 下的 `开启 Feature 展开完整依赖` Scenario（更新为 `schedule_create/list/view/edit/run/history`）并保留同 Requirement 下未变更 Scenario 说明；`design.md`（L273, L276, L319）明确注明归并 `im/ios-client` 新增 Requirement 时同步更新 `docs/specs/im/spec.md` `Canonical Areas` 计数。
   - 核对 `design.md`（L141, L240–248, L257–260, L306）、`specs/im/agents-nodes.md`（L15）与 `specs/im/ios-client.md`（L9, L15）：三端暂停态时间槽位确定收口——Web/Desktop 固定显示「已暂停（恢复后继续）」/「Paused (resumes when reactivated)」，iOS 副标题仅展示可读规律与「已暂停」胶囊，绝不展示陈旧过期 `scheduledAt`。
   - 核对 `design.md`（L20–22, L159, L224, L234）：明确将全部 6 个 `schedule_*` 工具移入 `capabilities.ts:167` 的 `if (isOrdinaryChild(agent) || workRole)` 禁用集；`index.ts:240` `held` 豁免列表补入 `'view'`；`index.ts:1070–1076` `scheduleHandlers.jobs` 显式投影 `status`。
   - 核对 `src/IM/ios/scripts/build.sh`（L20–23）与 `design.md`（L32–33, L251, L260, L304, L310, L319）：已将 `swift test` 全部替换为实际存在的 `NANO_IOS_SIMULATOR_ID=<设备UDID> ./src/IM/ios/scripts/build.sh unit-test`（自动串联 `check-http-transports.py`、`native-http-projections.ts` 与 `xcodebuild -only-testing:NanoIMTests test`），并注明 `ScheduleDisplay.swift`/`ScheduleDisplayTests.swift` 及 `Tests/schedule-display-vectors.json` 软链注册至 `NanoIM.xcodeproj/project.pbxproj`。

5. **未受影响范围（`retained_from: Round 1`）**
   - `@deepseek-ai/dsh-schedule@0.2.2-rc.5`、`@deepseek-ai/dsh-util-time@0.2.2-rc.5`、`@deepseek-ai/dsh-tool-schedule@0.2.2-rc.5` 公开导出与依赖边界（`tests/contract/test_runtime_dependency_contract.py`）、`specs/gateway/heartbeat-cron.md`、`specs/gateway/tool-approval.md`、`spec.md` 需求映射、前端原型豁免判定及单 Milestone / 两编组审查安排在本轮均无实质改动，沿用 Round 1 已核实证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | Round 2 核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L28, L55, L139, L220–224 明确补齐 `agent-settings.ts` `pick` 含 `'status'`、必填校验及 `readSettingsSnapshot` 旧 `cron` 快照降级为 `unavailable`，跨层契约统一为必填三态 `status` | `closed` |
| `R1-C2` | `accepted` | `design.md` L27, L54, L129–135, L183–198 完整闭环 `ScheduleDeletionIntent.expectedUpdatedAt` 持久化、`NodeStore.deleteScheduleDeletion` 冲突撤销、`execute()`/`recover()` 冲突终态中止及 `main.ts`/`pa-eval-rig.ts` 透传 | `closed` |
| `R1-C3` | `accepted` | `deployment-prompt.md` L60–64, L82, L100, L104 锁定唯一确定性原地替换去重算法并纳入 IM DB 与节点 `config.yaml` 顺序及 `agentConfigurationFingerprint` 核对 | `closed` |
| `R1-W1` | `accepted` | `specs/gateway/agent-capabilities.md` L16–24 补齐 `Feature SHALL 保证完整依赖并与独立工具行为分离` Scenario；`design.md` L273, L276, L319 注明同步更新 `docs/specs/im/spec.md` 计数 | `closed` |
| `R1-W2` | `accepted` | `deployment-prompt.md` L27, L35–48, L69–80 收窄为 `json_type(value, '$.status') IS NULL` 并经本机 `node:sqlite` 实测验证；Step 1 编号已统一 | `closed` |
| `R1-W3` | `accepted` | `design.md` L141, L240–248、`specs/im/agents-nodes.md` L15、`specs/im/ios-client.md` L9, L15 明确三端 `paused` 态均不展示陈旧过期 `scheduledAt` | `closed` |
| `R1-W4` | `accepted` | `design.md` L20–22, L159, L224, L234 明确全部 6 个 `schedule_*` 工具移入 `capabilities.ts:167` `isOrdinaryChild \|\| workRole`、`index.ts:240` 豁免 `'view'`、`index.ts:1070–1076` 显式投影 `status` | `closed` |
| `R1-W5` | `accepted` | 核实 `src/IM/ios/scripts/build.sh:20–23`；`design.md` L32–33, L260, L304, L310, L319 均替换为 `NANO_IOS_SIMULATOR_ID=<UDID> ./src/IM/ios/scripts/build.sh unit-test` 并注明 `project.pbxproj` 与软链注册 | `closed` |
| `R1-R1` | `accepted` | `design.md` L152 明确标注 `schedule_list` `limit` 为单会话刻意收窄（`1–100`、默认 `20`） | `closed` |
| `R1-R2` | `accepted` | `design.md` L116, L152, L233, L267 明确改写上游 `LIST_DESCRIPTION` 为限定当前主会话 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。


## Round 3

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `2b6be8f3-db66-4030-95ed-b75728ce6b05`, same reviewer as Rounds 1–2, independent of author `d8bb0e83-776c-423a-99e6-4b4ef259a595`)
- **review_mode**: `full`
- **mode_reason**: Round 2 之后用户变更了需求与核心工具面边界（Q3 决定下线 `schedule_run` 与 `schedule_history`，将模型侧定时工具面由 6 项收口为与 DSH `0.2.2` 一致的 4 项），波及 `spec.md`、`product-contracts`、`personal-assistant`（`global-agent.ts`/`store.ts`）、`dsh-integration`、`deployment-prompt.md` 与 3 份 delta-spec，按 `change-design-reviewer` 规则启用 `full` 模式重审全链路。
- **started_at**: `2026-12-09T15:36:45+09:00`
- **completed_at**: `2026-12-09T15:38:30+09:00`
- **duration**: `1m45s`

### Verdict

**Issues Found** — `1 CRITICAL / 0 WARNING`（另附 `1 Recommendation`）

下线 `schedule_run` 与 `schedule_history` 收口为 DSH `0.2.2` 四工具面的整体方案、`deployment-prompt.md` 的 4 旧工具确定性迁移/防提权规则、以及 3 份 delta-spec 均与 `spec.md` 高度一致；但在 `packages/personal-assistant/src/store.ts` 移除 `schedule_runs` 建表与清理的设计处存在 **SQLite 外键约束缺陷**（`R3-C1`），若按当前写法实施将导致存量生产节点删除曾运行过 `schedule_run` 的 Agent 时 `purgeAgent` 报 `FOREIGN KEY constraint failed`。

### Coverage 与证据

1. **4 工具收口与全仓清理链路核实（发现 1 CRITICAL → R3-C1）**
   - `packages/product-contracts/src/capabilities.ts:64`（4 工具 `schedule_create`/`list`/`view`/`edit`）、`runtime-rpc-schedule.ts:47`（移除 `scheduleActions.run`，保留 `scheduleActions.history` 仅作内部测试/评测只读诊断 RPC）、`runtime-product-call.ts:55–56`（移除 `'schedule.run'` 与 `'schedule.history'`）：核对无跨包遗留调用方；`evals/pa-eval-rig.test.ts` 与 `packages/product-contracts/tests/runtime-rpc.test.ts` 的诊断调用由保留的 `scheduleActions.history` 继续承接。
   - `packages/dsh-integration/src/`：`features/cron.ts`（仅注册 4 工具）、`index.ts:1077–1095`（移除 `scheduleHandlers.run`）、`capabilities.ts:27,167`（`MAIN_AGENT_EXCLUSIVE_TOOLS` 与 `isOrdinaryChild || workRole` 均收口为 4 工具）、`capability-state.ts:33`（撤回锁更新为 `['schedule_create', 'schedule_edit']`）、`policy/approval.ts:300`（只读免审更新为 `['schedule_list', 'schedule_view']`）、`evaluation/{halo,halo-runtime}.ts` 与 `apps/node/src/migration.ts:13` 均已覆盖。
   - 历史事件只读兼容面（`schedule-evidence.ts:15,24`、`work-projection.ts:29,32`、`AgentWorkModels.swift:61`）保留对既有 JSONL 轨迹中历史 `triggerKind: 'manual'` 记录的只读投影，不破坏旧工作历史渲染。
   - **`packages/personal-assistant/src/store.ts`（L65, L77, L271–290）发现缺陷**：`NodeStore` 开启了 `PRAGMA foreign_keys=ON;`（L65），历史建表 `schedule_runs` 含无级联外键 `session_id TEXT NOT NULL REFERENCES sessions(session_id)`（L77），`purgeAgent`（L271–289）先删 `schedule_runs` 再删 `sessions`。`design.md` L221 误将方法名写为 `deleteAgent` 且给出“移除对 `schedule_runs` 的强假定清理，或仅在旧库存在该表时条件跳过”——两条路径都会在存量生产库执行 `DELETE FROM sessions` 时触发外键约束失败（→ **R3-C1**）。

2. **`deployment-prompt.md` 4 旧工具清退与防提权算法核实（通过）**
   - 核对 `deployment-prompt.md`（L12–22, L32–52, L64–90, L108–112）：`RETIRED = {'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'}`，`EDIT_LEGACY = {'schedule_update', 'schedule_delete'}`。
   - 边界推演验证通过：含 `update`/`delete`（含同时含 `run`/`history`）在 `firstEditIdx` 原地插入 `schedule_view`/`schedule_edit` 并剔除全部 4 个 `RETIRED` 后按首次出现去重；仅含 `run`/`history`（`firstEditIdx === -1`）仅移除这两项而不额外赋予 `schedule_view`/`schedule_edit`；已迁移数组二次执行零变更；IM DB 与节点 `config.yaml` 数组顺序及 `agentConfigurationFingerprint` 完全一致；Step 1/3 SQL 均完整覆盖 4 个旧工具名及 `json_type(value, '$.status') IS NULL`。

3. **Agent Context Engineering 专项审查（设计模式，本轮增量核实，通过）**
   - 主会话模型工具集从 6 项净减为 4 项（与 DSH `0.2.2` 同构），降低首轮 Tool Schema Token 并消除 `schedule_run` 诱导异步自触发原地等待的隐患；`schedule_list` / `schedule_view` 自带 `lastDelivery` 覆盖最近一次触发核对诉求；内置 Skills（含 `nano-plugin-development/references/verification.md:9` 旧 `schedule_run` 指引与 `nanoassistant-docs/references/{automation,skills-tools-memory}.md`）已纳入同步清单。
   - 普通子 Agent、Worker 与 Auto 审批模型边界均同步收口为 4 工具（`schedule_list`、`schedule_view` 只读免审；`schedule_create`、`schedule_edit` 过审批）。

4. **Delta-spec 核实（通过，附 1 条合并清晰度建议 → R3-R1）**
   - `specs/gateway/heartbeat-cron.md`：更新了 `Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行`（主段 + `关闭两项 Feature...` + `配置与任务管理即时生效` + 明确移除 `立即运行与执行历史` Scenario）、`自动任务执行保留配置任务与实时人工同意的区别`（移除手动运行）、`Cron SHALL 保护生效安排并兑现单工具操作`；核对 canonical `docs/specs/gateway/heartbeat-cron.md` 全文无残留 `schedule_run` / `schedule_history` / 手动运行矛盾条款。
   - `specs/gateway/agent-capabilities.md`：两处 Requirement（L11–14 与 L20–24）均已同步收口为 4 工具 `schedule_create/list/view/edit`。
   - `specs/gateway/tool-approval.md`：两处 Scenario（L11–21）均已移除 `schedule_history` 与 `schedule_run`。

5. **未受影响范围（`retained_from: Round 1 & Round 2`）**
   - 上游 `@deepseek-ai/dsh-schedule@0.2.2-rc.5` 与 `@deepseek-ai/dsh-util-time@0.2.2-rc.5` 公开导出与逻辑时钟设计（Round 1）、`ScheduleDeletions` 乐观锁与冲突清理状态机（Round 2）、`apps/im-server/src/agent-settings.ts` 投影与旧快照降级（Round 2）、Web/Desktop/iOS 设置页 `rrule` 格式化与暂停态时间隐藏及 `specs/im/{agents-nodes,ios-client}.md`（Round 2）、以及 iOS `build.sh unit-test` 与 `project.pbxproj` 注册规范（Round 2）均保持有效，沿用前两轮核实证据。

### 历史问题闭环

Round 1 全部问题已于 Round 2 `closed`；Round 2 无遗留问题。

### Issues

#### `R3-C1` [CRITICAL] `NodeStore` 移除 `schedule_runs` 建表后，`purgeAgent` 若移除或跳过清理会在存量生产库触发 `FOREIGN KEY constraint failed`

- **位置**：`design.md` §关键决策 #1（L118）、§接口与数据流 §3（L221）
- **证据**：
  1. 实际 `packages/personal-assistant/src/store.ts:65` 开启了 `PRAGMA foreign_keys=ON;`。
  2. `packages/personal-assistant/src/store.ts:77` 在所有既有生产节点 `node.sqlite3` 中已创建表 `schedule_runs (input_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, schedule_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(session_id), requested_at TEXT NOT NULL)`——**引用 `sessions(session_id)` 且未声明 `ON DELETE CASCADE`**。
  3. `packages/personal-assistant/src/store.ts:271–289` 的清理方法名为 **`purgeAgent`**（而非 `design.md` L221 所写的 `deleteAgent`），当前在 L273 先 `DELETE FROM schedule_runs WHERE agent_id=?`，再于 L289 执行 `DELETE FROM sessions WHERE agent_id=?`。
  4. `design.md` L221 写作：“移除 `store.ts` 的 `prepareScheduleRun` / `scheduleRuns` 与新建表 `schedule_runs`（`deleteAgent` 移除对 `schedule_runs` 的强假定清理，或仅在旧库存在该表时条件跳过，避免新库报错）”——无论是“移除清理”还是“旧库存在该表时跳过”，只要存量 `node.sqlite3` 的 `schedule_runs` 中存在该 Agent 的任意历史记录，执行 `purgeAgent` 时 L289 `DELETE FROM sessions WHERE agent_id=?` 就会因外键约束直接抛 `SQLITE_CONSTRAINT_FOREIGNKEY`。
- **未修后果**：升级后的生产节点删除历史上曾触发过 `schedule_run` 的 Agent 时，`NodeStore.purgeAgent` 事务直接报错失败，导致 Agent 永久无法完成清理删除。
- **修订要求**：
  - 将 `design.md` L118 与 L221 中的方法名更正为 `NodeStore.purgeAgent`；
  - 明确规定安全行为：新库不再创建 `schedule_runs` 表，但 `purgeAgent` 在删除 `sessions` 之前**必须检查旧库是否存在 `schedule_runs` 表**（`SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_runs'`），**存在时必须执行 `DELETE FROM schedule_runs WHERE agent_id=?`**（仅在表不存在时跳过），确保新库不报 `no such table`、存量生产库不报 `FOREIGN KEY constraint failed` 且不破坏版本回退。

### Recommendations

- **`R3-R1`**：在 `specs/gateway/heartbeat-cron.md` L25（`### Requirement: 自动任务执行保留配置任务与实时人工同意的区别` 下）明确标注 `替换原 Cron及手动运行的来源 Scenario`，与 L9（`移除原 立即运行与执行历史 Scenario`）写法保持一致，防止归并 canonical spec 时因 Scenario 改名误保留旧条目。


### Author Resolutions

- **`R3-C1`** — `accepted`：核实 `packages/personal-assistant/src/store.ts:65,77,271–289` 启用了 `PRAGMA foreign_keys=ON` 且 `schedule_runs.session_id REFERENCES sessions(session_id)` 无 `ON DELETE CASCADE`，清理方法为 `NodeStore.purgeAgent`。已修订 `design.md`（§关键决策 #1、§接口与数据流 §3、§Runbook for Reviewer）：修正方法名为 `NodeStore.purgeAgent`，明确新库停止创建 `schedule_runs` 表，在 `purgeAgent` 删除 `sessions` 前查询 `sqlite_master`，存在遗留 `schedule_runs` 表时必须先执行 `DELETE FROM schedule_runs WHERE agent_id=?`（仅在表不存在时跳过），并在单测中覆盖新库与含 `schedule_runs` 行旧库的 `purgeAgent` 回归验证。
- **`R3-R1`** — `accepted`：已在 `specs/gateway/heartbeat-cron.md` 明确标注 `Cron 到期运行的来源` 替换原 `Cron及手动运行的来源` Scenario，确保 delta-spec 归并无歧义。


## Round 4

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `2b6be8f3-db66-4030-95ed-b75728ce6b05`, same reviewer as Rounds 1–3, independent of author `d8bb0e83-776c-423a-99e6-4b4ef259a595`)
- **review_mode**: `closure`
- **mode_reason**: 本轮仅修订 Round 3 遗留的 1 项 CRITICAL（`R3-C1` `NodeStore.purgeAgent` 遗留 `schedule_runs` 外键清理）与 1 项 Recommendation（`R3-R1` `heartbeat-cron.md` 替换标注），无其他需求、边界、接口或 Milestone 变化；采用 `closure` 模式核实闭环，未受影响范围沿用 Round 3 `full` 审查证据。
- **started_at**: `2026-12-09T15:39:53+09:00`
- **completed_at**: `2026-12-09T15:40:13+09:00`
- **duration**: `20s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

`R3-C1` 与 `R3-R1` 均已准确闭环，无未解决缺陷；本 unit（4 工具对齐 DSH `0.2.2`、下线 `schedule_run`/`schedule_history`、逻辑时钟 `rrule`、三端设置页与一次性部署迁移）通过 Gate 2 设计审查，可进入 `M1-align-dsh-schedule-tools` 实施阶段。

### Coverage 与证据

- **闭环范围**：逐行核查 `design.md`（L118, L221, L304）与 `specs/gateway/heartbeat-cron.md`（L25），确认 `NodeStore.purgeAgent` 命名修正、遗留 `schedule_runs` 表存在性检查与先删后清 `sessions` 的外键安全顺序、双库（新库 + 含遗留 `schedule_runs` 行旧库）单测验证要求以及 delta-spec 替换说明均已落实。
- **未受影响范围（`retained_from: Round 3`）**：4 工具契约、`deployment-prompt.md`、Agent Context、前端三端展示、iOS `build.sh unit-test` 及全部其余 delta-spec 均未再修改，沿用 Round 3 `full` 审查（及 Round 1–2）已核实证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | Round 4 核实证据 | 状态 |
|---|---|---|---|
| `R3-C1` | `accepted` | `design.md` L118, L221 更正方法名为 `NodeStore.purgeAgent`，明确新库停止建表，在 `purgeAgent` 删除 `sessions` 前查询 `sqlite_master` 并在遗留 `schedule_runs` 存在时必须先执行 `DELETE FROM schedule_runs WHERE agent_id=?`（仅表不存在时跳过）；L304 Runbook 同步纳入新库与含遗留 `schedule_runs` 行旧库清理单测 | `closed` |
| `R3-R1` | `accepted` | `specs/gateway/heartbeat-cron.md` L25 明确标注 `下方 Cron 到期运行的来源 替换原 Cron及手动运行的来源 Scenario` | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。
