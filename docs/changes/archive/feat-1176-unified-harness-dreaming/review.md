# feat-1176-unified-harness-dreaming: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)、[specs/im/agent-work.md](specs/im/agent-work.md)
- 实际 `executed_base` / `validated_at`：`dfff76c95f2d6fc9cade5c436065c618a94abf6a` / `630cca667054b342f4de8cbec4ce527c2212f552`（独立复审覆盖 `155d90953` → `1f6cafb02` → `630cca667`）
- 最终 `effective_base` / `effective_through` 与保留依据：`505dd6a5e2d5695dbc54a401fde55b99f7ed4820` / `29c1a72a88bf368794e0e571379f496eb177b725`（合并 `origin/develop` 仅引入与本单语义正交的 Desktop LAN/Shell、iOS Locale 及前端 Work 控件改动，无冲突，且已通过合并后全量构建、类型检查与契约/回归测试验证；原 `1f6cafb02` 与 `630cca667` 的独立审查结论完整保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 共享调度控制面、PA 无条件刷新、两阶段 `DSH ↔ CLI` 热切换与 `SPEC.md` 边界 | `change-code-review`（独立审查者 `Gate 4 Code and Context Reviewer`，full + Round 2/3 closure） | pass | 核验 `dfff76c95..630cca667` 全量 diff；`pytest tests/contract/test_runtime_dependency_contract.py` 17/17 通过；`dreaming-schedule.ts` 零 DSH/PA/IM/Node 依赖；`global-agent.ts` 每次 `memory.sources.refresh` 精确触发一次新鲜 `pa.sources` 刷新（复用 `peekPendingForDreaming` 同次刷新，否则无条件补刷）；`agent-configuration-service.ts` 两阶段交接覆盖 `!transition` 与 `transition` 且遵循先落正式仓再清 SQLite 顺序；`evaluateDreamingTiming` 与 `cli-dreaming-runner.ts:1108-1115` / `dreaming.ts:650-659` 严格执行单夜 3 次重试上限与次日跨槽重置（`cli-dreaming-schedule-and-retry.test.ts`、`cli-dreaming-wake-and-prelaunch.test.ts`、`pa-sources-refresh-and-handoff.test.ts`、`dreaming-hotswitch-handoff.test.ts` 全绿）。 |
| DSH 单一边界状态机韧性、禁假绿灯与 `descendants.ts` 预启动失败闭合 | `change-code-review`（独立审查者 `Gate 4 Code and Context Reviewer`，full + Round 2/3 closure） | pass | `createBoundaryTracker()`（`memory-source-view.ts`）由 `safeBoundary`、`qualifiedEvents`、`MemorySources.freeze` 与 `children` 统一复用，合法跨过 `TOOL_NOT_STARTED` 与已关闭历史轮未闭合调用，真实孤立 `tool/result` 显式阻断并经 `freezeTarget` 尾部 `step/end` 不变量与 `dreaming.ts:693` 阻断假绿灯；预启动失败写 `childSessionId = dreaming-<runId>`、`identityRecorded = false`、`model_request_state = 'none'`，`descendants.ts:193,294-296` 返回耐久空页；`dreaming-boundary-resilience.test.ts`、`dreaming-prelaunch-and-handoff.test.ts`、`memory-source-boundary.test.ts`、`dreaming-scheduling.test.ts`、`dreaming-recovery.test.ts` 全绿。 |
| 外部 CLI Dreaming 整合上下文、`proactivity-signals.md` 物理隔离与前台唤醒去重 | `agent-context-review`（独立审查者 `Gate 4 Code and Context Reviewer`，full + Round 2 closure，Round 3 `retained`） | retained | 直接读取 `1f6cafb02` 真实 Codex（`codex-cli 0.177.3` + `gpt-6.3-astra`）两周期 `dreaming-child-sessions.json`、`cli-ledger.sqlite3`、实时 DSH PA 压缩轨迹与 `consolidationPrompt(role, { sandbox: true })`：确认注入 `ROLE.md` `<role_content>`、紧凑 `<memory_index>`、沙箱内相对路径锚定的 `<proactivity_signals>`、交互卡片/附件与任务拍板去重提示，彻底消除 `git commit` 与 `source_history` 矛盾；Cycle 1 写观察池至 SQLite 且磁盘物理不存在，Cycle 2 晋升入 `MEMORY.md` 并将 SQLite 显式置 `NULL`；`slot.memoryNotice` 在仅策略变更唤醒时保留；`630cca667` 仅改跨夜计数重置，零 Context 影响。 |
| 最终 delta-spec 校对（`gateway/agent-capabilities.md`、`im/agent-work.md`） | `change-code-review`（独立审查者 `Gate 4 Code and Context Reviewer`，`corrected-delta`） | aligned | Round 3 核对 `docs/changes/feat-1176-unified-harness-dreaming/specs/gateway/agent-capabilities.md` 与 `specs/im/agent-work.md` 全部 Scenario 均与 `630cca667` 实现及测试逐条对齐，`./scripts/docs-check` 通过。 |
| DSH P0 韧性、失败记录可见性、统一外部 CLI 调度、观察池两轮晋升及 `DSH ↔ CLI` / `CLI ↔ CLI` 热切换真实旅程 | `product-journey-review`（独立审查者 `Gate 4 Product Journey Reviewer`，Round 2 full on `1f6cafb02`，Round 3 `retained`；后续补跑真实 `agy 1.6.4` 全场景实测） | retained | 独立查询实时隔离日常栈（`http://127.0.0.1:49619`，node `wt-nano-e2e-feat-1176-7710`）IM Work API、聊天时间线、SQLite、Git 历史与 `e2e-inspect-trace.py`：1）DSH PA 完成真实 Dreaming（`dreaming-fd6c12b4-...`，commit `ec942e9`），`daily-growth` 触发真实 DSH 预启动失败并在 live IM Work API 呈现 `status: "failed"`、`model_request_state: "none"`、`host_receipt` 可读原因、`/trajectory` 优雅返回 404（无 500）、聊天零告警、无新增固定失败状态栏；2）`daily-family` 完成 `DSH → Codex`（`dreaming-dream-50816b5c-3cd`，commit `05b2e8e`）`→ DSH → 切回后继续 DSH Dreaming`（`dreaming-f7af66f9-...`，commit `10f77d2`），两条偏好无损共存于 `MEMORY.md` 且磁盘无 `proactivity-signals.md`；3）真实 Codex（`codex-cli 0.177.3`）两周期完成 `seen: 1 → 晋升 MEMORY.md → SQLite 置 NULL`，PA 预启动失败（`sources_refresh_failed` / `codex_not_logged_in`）双失败记录落库；4）真实 Antigravity（`/Users/czj/.local/bin/agy 1.6.4`，`gemini-4-neon`）补测全部通过（0 次修复轮次、0 次 `git` 越界）：Global 两周期完成 `seen: 1 → 晋升免打扰禁区`（`dream-72550f19-8cd`、`dream-ace9ef7a-22a`）、PA 双预启动失败（`sources_refresh_failed` / `antigravity_not_logged_in` 均为 `model_request_state: "none"`）与来源边界隔离（`dream-45ff226f-987`，排除群组密文 0 泄漏）、以及真实 `Antigravity (agy 1.6.4) → Codex (0.177.3)` 热切换连续性（`dream-7fc7d421-681 → dream-0673a988-56d`，Codex 承接 AGY 写入 SQLite 的 `seen: 1` 观察信号晋升入 `MEMORY.md` 并置 `NULL`）；5）剩余环境边界：本机 `claude 2.1.332` 未登录，对应适配路径由 `signature.test.ts`（11/11）与 `custom-acp-main-runtime.test.ts`（4/4）覆盖；`630cca667` 仅修跨夜计数重置，旅程结论有效保留。 |

## Findings 与关闭

- **G1-F1（CRITICAL / confirmed → closed）**：`packages/cli-runtime/src/knowledge/dreaming-schedule.ts`、`cli-dreaming-runner.ts`、`packages/dsh-integration/src/knowledge/dreaming.ts` — Round 1 检出单夜 3 次重试上限（`DREAMING_MAX_NIGHTLY_RETRIES = 3`）未在自动调度中执行，可能每 2 小时重复写失败 Work 记录；Round 2 检出 `CliDreamingRunner.execute()` 在重置计数前先覆盖 `state.lastAttempt` 导致次夜跨槽重置失效。
  - **Resolution**：在 `dreaming-schedule.ts` 新增 `effectiveNightlyFailures()` 并在 `evaluateDreamingTiming()` / `computeDreamingNightlyStatus()` 强制单夜 3 次上限（超限推至次日 `03:00`），并在 `dreaming.ts:650-659` 与 `cli-dreaming-runner.ts:1108-1115` 写入新 `lastAttempt` 前先完成跨槽清零。
  - **独立关闭依据**：`Gate 4 Code and Context Reviewer` Round 3 于 `630cca667` 核验实现与 `cli-dreaming-unified-contract.test.ts:607-616`（Night 2 首败 `failures === 1` 且 `+5m` 正常重试成功），确认关闭。
- **G1-F2（WARNING / confirmed → closed）**：`packages/cli-runtime/src/runtime/cli-main-runtime.ts:473,529,1986` — 主动唤醒仅注入 `<proactive-policy>`（未注入 `<updated-formal-memory>`）时误清空了 `slot.memoryNotice`。
  - **Resolution**：返回 `includesMemory: clearMemoryNotice`，仅在实际注入 `<updated-formal-memory>` 时抑制 `slot.memoryNotice`。
  - **独立关闭依据**：`Gate 4 Code and Context Reviewer` Round 2 于 `1f6cafb02` 核验代码与 `cli-dreaming-unified-contract.test.ts:484-511` 回归测试，确认关闭。
- **G1-F3（WARNING / confirmed → closed）**：`packages/cli-runtime/src/knowledge/dreaming-prompts.ts`、`cli-dreaming-runner.ts:1679` — 外部 CLI 沙箱整合系统提示沿用 DSH 完整文案，包含与 `SANDBOX RULES` 冲突的 `git commit`、`source_history` 及 3 轮修复指令。
  - **Resolution**：为 `consolidationPrompt(role, { sandbox })` 增加 `sandbox: true` 分支，剔除 DSH 专属工具与 `git commit` 指令并对齐 2 轮修复契约。
  - **独立关闭依据**：`Gate 4 Code and Context Reviewer` Round 2 于 `1f6cafb02` 核验源码、单测与真实 Codex 两周期运行结果（0 git 命令、0 修复轮次），确认关闭。
- **G2-F1（CRITICAL / confirmed → closed）**：`packages/dsh-integration/src/knowledge/dreaming.ts`、`tests/dreaming-scheduling.test.ts`、`tests/dreaming-recovery.test.ts` — `Dreaming.owner()` 无条件调用 `this.documents.forConfig(config)` 导致轻量调度测试报 `TypeError`，且 `dreaming-recovery.test.ts:129` 仍断言预启动失败 `runs.size === 0`。
  - **Resolution**：改为 `resolveAgentHome()` 懒解析并守卫 `forConfig`，更新 `dreaming-recovery.test.ts` 断言新契约（1 条 `state: 'failed'`、`identityRecorded: false` 预启动失败记录）。
  - **独立关闭依据**：`Gate 4 Product Journey Reviewer` Round 2 于 `1f6cafb02` 实跑 `dreaming-scheduling.test.ts`（2/2）与 `dreaming-recovery.test.ts`（8/8）全绿，确认关闭。
- **G2-F2（CRITICAL / confirmed → closed）**：实时 IM Work API 与真实 Codex PA 预启动失败记录在 Round 1 未实际触发失败态。
  - **Resolution**：在实时隔离栈 `daily-growth` 触发真实 DSH 预启动失败并核验 live IM Work API（`dreaming-061d9d16-...`，`status: "failed"`、`model_request_state: "none"`、`/trajectory` 404）；在真实 Codex PA 脚本补充 `real-codex-pa` 双预启动失败记录。
  - **独立关闭依据**：`Gate 4 Product Journey Reviewer` Round 2 于 `1f6cafb02` 独立直查 live IM Work API、聊天时间线与 `pa-agent-home/cli-ledger.sqlite3`，确认关闭。
- **G2-F3 & G2-F4（CRITICAL / WARNING / confirmed → closed）**：缺少端到端 `Dreaming.start()` 跨 `TOOL_NOT_STARTED` / `closed_turn_unclosed_call` 测试、热切换切回 DSH 后继续 Dreaming 实证、重启恢复 `lastActivityAt` 与 `CLI ↔ CLI` 连续性覆盖。
  - **Resolution**：在 `dreaming-boundary-resilience.test.ts` 新增端到端 `Dreaming.start()` 整合测试，在实时栈完成 `daily-family` 切回 DSH 后二次真实 Dreaming，并补充重启 `lastActivityAt` 与 `CLI ↔ CLI` 自动化测试。
  - **独立关闭依据**：`Gate 4 Product Journey Reviewer` Round 2 于 `1f6cafb02` 独立实测并验证全部 4 条旅程 `pass`，确认关闭。
- **无存活 findings**（仅留 2 条 `INFO` 级既有背景备注：分区切换时旧分区残留通知被 `validateOrigin` 正常拦截的日志噪声；本机 `claude 2.1.332` 未登录的客观环境边界；注：初版审查误查 `antigravity` 命令名，后已核实本机 `/Users/czj/.local/bin/agy 1.6.4` 已登录并补齐真实 Antigravity 全场景实测）。

## 流程收口

- 重要目标和关键设计覆盖：DSH 源流边界韧性（`TOOL_NOT_STARTED`、已关闭历史轮、真实孤立阻断与禁假绿灯）、预启动失败呈现于既有 Global/PA Work Dreaming 记录（零聊天告警、无新增固定状态栏）、全 Harness 统一调度/攒批/退避/`proactive_nightly` 门控、PA 来源无条件自动刷新、纯交互卡片/附件/任务拍板完整纳入、`ROLE.md` 注入、`proactivity-signals.md` SQLite 物理隔离与晋升置空、`memory_maintenance(status)` 结构化返回，以及 `DSH ↔ CLI` / `CLI ↔ CLI` 两阶段热切换连续性全部完整落地并独立验收。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agent-work.md` 均经独立代码审查确认 `aligned` 并完成 canonical 归并。
- 版本变化后保留 / 补验的判断与依据：`1f6cafb02 → 630cca667` 仅修改 `cli-dreaming-runner.ts` 跨夜计数清零顺序并由 Group 1 Round 3 独立关闭，`agent-context-review` 与 `product-journey-review` 无影响按 `retained` 保留；`630cca667 → 29c1a72a8` 为无冲突合并 `origin/develop`（`505dd6a5e`），所有变更文件正交无语义回归；CI 回归收口仅含 `global-agent.ts` 同次 `memory.sources.refresh` 去重（避免 `peekPendingForDreaming` 内外重复调用两次 `pa.sources`，不改变外部契约）、更新 `memory-source-boundary.test.ts` 的 `SafeBoundaryResult` 断言及按 400 行契约拆分新增测试文件，无 Context/UI/Spec 变更。
- 关键旅程录屏（适用时）：不适用。依据：用户 Q3 明确要求不新增或修改任何前端页面组件、布局或固定常驻失败状态栏，本次变更完全位于节点运行时与持久化/投影逻辑，无新视觉界面或交互路径变更。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-1176` 停止隔离服务、关闭 `tmux` 会话 `nano-e2e-feat-1176`、删除 `/tmp/nano-e2e-feat-1176`、`/tmp/nano-e2e-feat-1176-codex-evidence` 及 `/tmp/nano-login.json`，并经 `lsof -nP -iTCP:49619` 核实端口与进程全部释放，无残留；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1176-unified-harness-dreaming` 按 PR 规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档至 `docs/changes/archive/feat-1176-unified-harness-dreaming/`，推送分支 `unit/feat-1176-unified-harness-dreaming` 并向 `develop` 创建 PR，不自动 merge。
