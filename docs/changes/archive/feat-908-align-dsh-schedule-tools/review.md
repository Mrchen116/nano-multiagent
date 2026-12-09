# feat-908-align-dsh-schedule-tools: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[deployment-prompt.md](deployment-prompt.md)
- 实际 `executed_base` / `validated_at`：`73212b4fd8739f0cfd622603d3337c92069b3c2e` / `ca0361eca07144491d7d34dfbcd99ed0c0cb7349`（首轮审查）；修复补丁 `2d84576195d1bb07a7f0ca5d812d344968dca924`（定向 closure 复核）
- 最终 `effective_base` / `effective_through` 与保留依据：`73212b4fd8739f0cfd622603d3337c92069b3c2e` / `2d84576195d1bb07a7f0ca5d812d344968dca924`（后续提交仅含本 `review.md`、5 份已校对 `delta-spec` 归并及目录归档，不改变运行时代码、工具契约或前端/iOS 实现）
- 整体结论：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、4 工具面、主/子会话隔离、下线旧工具、乐观锁删除与恢复、逻辑时钟 `rrule`、三态 `status` 投影与旧快照降级、一次性迁移演练及 5 份 `delta-spec` 校对 | `change-code-review` · 独立审查者 编组 1（`daca2e9a-222a-4302-b63c-34b0911dc310`）· full (`ca0361eca`) + patch-closure (`2d8457619`) | **`pass`** | 逐文件审查 diff、复跑 `pnpm typecheck`、`pnpm run check:client-contracts`、`pytest tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check` 及受影响包全部单测（`dsh-integration`、`personal-assistant`、`apps/node`、`apps/im-server`、`product-contracts`、`evals`、`frontend` 全绿）；校对 5 份 `delta-spec` 与 `docs/specs/im/spec.md` 计数 `30 → 31` 对齐；`migration-rehearsal.md` 覆盖 9 组指纹保真、不提权、快照精准清理、中断续跑、三轮幂等与回滚。首轮 F1/F2/F3 于 `2d8457619` 全部关闭，新增 `BYHOUR`/`BYMINUTE`/`BYSECOND` 双端解析逐行核验通过。 |
| 主会话 4 工具 Schema（含完整 `RRULE_HELP`、主会话限定 `LIST_DESCRIPTION`、无 `target`）、`tool:schedule` 提示条件、普通子会话/Worker 零暴露及随包内置 Skills 一致性 | `agent-context-review` · 独立审查者 编组 1（`daca2e9a-222a-4302-b63c-34b0911dc310`）· full (`ca0361eca`)，补丁未改 Context 沿用有效 | **`pass`** | 亲读 `M1-align-dsh-schedule-tools/evidence/context-capture.json` 原始捕获与 `features/cron.ts`/`capabilities.ts` 源码，复跑 `cron.test.ts` 与 `logical-clock-schedule-tools.test.ts` 的 `llm/stream` 拦截，确认 4 工具定义、提示词注入条件、子会话零暴露、跨轮零工具抖动及内置 Skills 零旧工具名残余。限制：本编组基于受控 provider 捕获与装配审查，真实模型端到端交互由编组 2 覆盖。 |
| 主会话与 L1/L2 普通子会话 KV Cache 前缀稳定性 | `verify-context-cache-prefix` · 独立审查者 编组 1（`daca2e9a-222a-4302-b63c-34b0911dc310`）· full (`ca0361eca`) + patch-closure (`2d8457619`) | **`pass`** | 独立复跑 Anthropic 线层前缀回放 `context-cache-prefix-provider.test.ts`（2/2 PASS）、`global-child-tools.test.ts`（6/6 PASS）及 `logical-clock-schedule-tools.test.ts`（2/2 PASS），静态工具集净减 2 项且未新增动态上下文写手。限制：本机仅安装 OpenJDK 1.8 且无 `tla2tools.jar`，未执行 TLC 形式化检验（核对 `.agents/skills/verify-context-cache-prefix/*.tla` 确认模型不区分具体 `schedule_*` 工具名，无新增状态迁移类）。 |
| 真实隔离栈 + 真实模型（`codexOAuth:gpt-6.2-sol`）对话创建/列出/查看详情/修改/暂停/恢复/删除全旅程与主会话隔离 | `product-journey-review` · 独立审查者 编组 2（`9b1ea803-cdb8-4193-a4c9-c49ee4997e97`）· full (`ca0361eca`) + closure (`2d8457619`) | **`pass`** | 在隔离实测栈（`http://127.0.0.1:49325`）完成 10 轮真实自然语言对话：一次性（`COUNT=1`）、每周多天、每月最后一个工作日（`BYSETPOS=-1`）与每日共 4 次 `schedule_create` 全部**一次通过（0 `invalid_rule` 重试）**；`schedule_list`（26–35ms）与 `schedule_view`（22ms）免审直通；完整验证 `active`/`paused` 切换、修改、带 `expectedUpdatedAt` 删除与设置页手工删除；`/im/v1/conversations` 全程仅原主会话 `c_dwoup9`，零新独立会话。限制：未在实时墙钟下等待远期提醒到期触发（到期投递与 `lastDelivery` 已由逻辑时钟与原生集成测试覆盖）。 |
| Web/Desktop（真实 Chromium 宽/窄视口中英文）与原生 iOS（Xcode 模拟器单元测试 + 视图审查）设置页三态展示与 `RRULE` 可读文案 | `frontend-experience-review` · 独立审查者 编组 2（`9b1ea803-cdb8-4193-a4c9-c49ee4997e97`）· full (`ca0361eca`) + closure (`2d8457619`) | **`pass`** | 复验 `2d8457619`：在真实 Chromium 宽视口（1440×900，zh/en）与窄视口（390×844，zh）亲自审看收起/展开/空态截图，确认带 `BYHOUR=9;BYMINUTE=30` 的每周计划正确显示「每周周一、周三、周五 09:30（Asia/Shanghai）」/「Weekly on Mon, Wed, Fri at 09:30 (Asia/Shanghai)」，`active`/`paused` 徽章清晰区分、`paused` 绝不展示陈旧时间戳（`hasTimeTag: false`）、`COUNT=1` 标为单次、展开详情含原规则且无多余手工按钮、宽窄屏零溢出；iOS `ScheduleDisplayTests` 于 iPhone 17 Pro 模拟器 3/3 PASS（含全部 19 组共享向量）。限制：iOS 侧按 `docs/development/frontend-experience.md` 采用共享向量 + Xcode 模拟器单元测试与视图结构审查，未录真机交互视频。 |

## Findings 与关闭

### F1 — 冻结提交 `ca0361e` 中 `config/e2e/gateway.yaml` 仍残留旧 4 个定时工具名
- **位置**：`config/e2e/gateway.yaml:37-44`
- **严重度 / 状态**：`CRITICAL` · `CONFIRMED` → **`Closed`**
- **触发条件与影响**：启动 `./scripts/e2e-up.sh` 时 `tool_allowlist` 缺少 `schedule_view`/`schedule_edit` 且残留旧工具名导致依赖校验失败。
- **Resolution**：在 `2d8457619` 将 `config/e2e/gateway.yaml` 更新为 `schedule_create`/`schedule_list`/`schedule_view`/`schedule_edit`。
- **独立关闭依据**：编组 1（`daca2e9a-222a-4302-b63c-34b0911dc310`）核对 `2d8457619` diff 关闭；编组 2 在基于更新配置启动的隔离 E2E 栈上完成全旅程验收。

### F2 — 冻结提交 `ca0361e` 中 4 个原生测试与 1 个事件录制夹具仍使用已移除的 `after_seconds` 入参
- **位置**：`apps/node/tests/single-thread-recovery-native.test.ts:98`、`packages/dsh-integration/tests/{task-execution-limits.test.ts:94,task-execution.test.ts:266/322/328,update-barrier-native.test.ts:23}`、`scripts/fixtures/anthropic_sse_events_recording.py:104`
- **严重度 / 状态**：`CRITICAL` · `CONFIRMED` → **`Closed`**
- **触发条件与影响**：调用收口后的 `schedule.command(action: 'create')` / `schedule_create` 时因缺少 `rrule` 触发 Schema 校验失败。
- **Resolution**：在 `2d8457619` 将 5 处全部更新为标准 RFC 5545 一次性 `rrule`（`DTSTART:...Z\nRRULE:FREQ=DAILY;COUNT=1`）。
- **独立关闭依据**：编组 1 独立复跑 4 个原生测试文件（18/18 PASS）并核对录制夹具关闭。

### F3 — Web/Desktop 与 iOS 的 `RRULE` 解析拒绝合法单值 `BYHOUR`/`BYMINUTE`/`BYSECOND`，导致真实模型生成的每周计划退化为「自定义周期」
- **位置**：`src/IM/frontend/src/features/settings/agents/schedule-display.ts`、`src/IM/ios/NanoIM/Features/Agents/ScheduleDisplay.swift`、`src/IM/shared/schedule-display-vectors.json`
- **严重度 / 状态**：`CRITICAL` · `CONFIRMED` → **`Closed`**（编组 2 Finding 1）
- **触发条件与影响**：真实模型 `codexOAuth:gpt-6.2-sol` 生成 `RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=30`，双端原白名单未包含 `BYHOUR`/`BYMINUTE`/`BYSECOND`，导致卡片退化为「自定义周期 / Custom recurrence」。
- **Resolution**：在 `2d8457619` 于 Web `schedule-display.ts` 与 iOS `ScheduleDisplay.swift` 同步支持 `DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY` 下单值合法 `BYHOUR`/`BYMINUTE`/`BYSECOND` 解析（多值与 `HOURLY`/`MINUTELY` 显式时间分量安全回退「自定义周期」），并在 `schedule-display-vectors.json` 新增 3 组共享测试向量，重新构建前端静态产物。
- **独立关闭依据**：编组 1 逐行核验 TS/Swift 同构实现并复跑前端 Vitest（5/5 PASS）；编组 2 在真实 Chromium 宽/窄视口中英文重新审图确认显示「每周周一、周三、周五 09:30（Asia/Shanghai）」/「Weekly on Mon, Wed, Fri at 09:30 (Asia/Shanghai)」并独立复跑 iOS `ScheduleDisplayTests`（3/3 PASS）关闭。

### F4 — 逻辑时钟 `editAtLogicalClock` 在 `paused` 态回传相同 `rrule` 时与上游 `updateScheduleRecord` 存在轻微语义差异
- **位置**：`packages/dsh-integration/src/cron-owners.ts:570`
- **严重度 / 状态**：`INFO` · `CONFIRMED` → **`Closed`**（编组 1 F3）
- **Resolution**：在 `2d8457619` 收口为 `if (sameExistingRule && !resuming)` 与上游完全一致。
- **独立关闭依据**：编组 1 复核 diff 并复跑 `logical-clock-schedule-tools.test.ts`（2/2 PASS）关闭。

**存活 Findings**：无（`0 CRITICAL / 0 WARNING`）。编组 2 记录的 3 条非阻塞 `INFO`（窄屏单次卡片微距、`design.md` 中 `.warning` 与实际 `.warm` 枚举命名微差、并发测试期单次审批延迟）均已确认不阻塞交付。

## 流程收口

- 重要目标和关键设计覆盖：`spec.md` 全部 4 条 Requirement / 9 条 Scenario 与 `design.md` 全部模块边界（4 工具面、下线 `schedule_run`/`schedule_history`、主会话锁定与子 Agent/Worker 零暴露、`ScheduleDeletions` 乐观锁与恢复清理、`NodeStore.purgeAgent` 新旧库兼容、逻辑时钟 `rrule`、三态 `status` 投影与旧快照降级、Web/Desktop/iOS 共享向量与设置页展示、一次性部署迁移演练）均已完整实现并获双编组独立审查通过。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：5 份 `delta-spec` 经编组 1 独立校对 `aligned`，已完整归并至 `docs/specs/{gateway/{heartbeat-cron,agent-capabilities,tool-approval},im/{agents-nodes,ios-client}}.md`，并同步更新 `docs/specs/im/spec.md` 中 `iOS Client` Requirement 计数（`30 → 31`）。
- 版本变化后保留 / 补验的判断与依据：`ca0361eca → 2d8457619` 补丁经编组 1（patch-closure）与编组 2（真实浏览器 + iOS 模拟器 closure）独立复验关闭全部阻塞项，未触及 Context 装配与缓存前缀部分沿用首轮独立通过结论。
- 测试资源回收结果：已完成 `./scripts/e2e-down.sh` 停止全部隔离 IM/Gateway 进程，清理 `.gateway-config.yaml.deletions.sqlite3-{shm,wal}` 与 `/tmp/feat-908-screenshots/`，worktree `git status` 洁净。
- 交付范围与剩余事项：归档本 unit 至 `docs/changes/archive/feat-908-align-dsh-schedule-tools/`，推送 `unit/feat-908-align-dsh-schedule-tools` 并向 `develop` 发起 PR（PR 合入前按流程保留工作树，生产上线按 `deployment-prompt.md` 经 `prod-fleet-deploy` 执行一次性迁移）。
