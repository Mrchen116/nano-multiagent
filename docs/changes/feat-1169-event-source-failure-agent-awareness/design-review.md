# Design Review — feat-1169-event-source-failure-agent-awareness

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` Design Mode)
- **target**: `docs/changes/feat-1169-event-source-failure-agent-awareness/` (`spec.md`, `design.md`, `specs/gateway/event-sources.md`, `specs/im/agents-nodes.md`, `M1-event-source-failure-awareness/`)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review covering full grounding, production assembly, security/approval boundaries, Agent Context design, five-platform parity, delta-specs, review arrangement, journey recording plan, and milestone exit criteria.
- **started_at**: `2026-12-26T02:23:01+0900`
- **completed_at**: `2026-12-26T02:28:07+0900`
- **duration**: `5m06s`

### Verdict

**Issues Found** (`3 CRITICAL`, `3 WARNING`, `2 Recommendations`)

### Coverage 与证据

- **现状断言与生产装配入口核验**：
  - 核对 `apps/node/src/main.ts:307-360, 640-660`、`apps/node/src/channel-host.ts:138-188`、`apps/node/src/relay-session.ts:154-205`、`apps/node/src/runtime-recovery.ts:141-162`、`packages/personal-assistant/src/runtime-assembly.ts:163-168`、`packages/personal-assistant/src/global-agent.ts:158-221, 948-950, 1145-1182, 1433-1510, 1682-1740`、`packages/personal-assistant/src/event-sources.ts:41-612`、`packages/personal-assistant/src/gmail-event-source.ts:86-412`、`apps/node/src/event-plugin-host.ts:15-418`、`apps/im-server/src/event-sources.ts:1070-1187`。
  - 发现启动时序与恢复早退问题（见 `R1-C1`）及手动 `retry()` 与 Gmail 瞬时重试阈值交互缺陷（见 `R1-W1`）。
- **设计决定与架构判断（职责/复用/依赖边界）**：
  - **职责归属判断合理**：取消 IM `notifyOwnerFailure`（仅保留状态落库与 `broadcastStatusChanged`）、将故障去重与待送达持久化下沉到节点 `ManagedEventSources`（复用既有 `event-sources.sqlite3` WAL 库）并直推 `GlobalAgent`，避免离线/重连往返且完全符合 `SPEC.md` 包依赖边界（PA 不 import DSH，`product-contracts` 零 `@nano/*` 依赖）。
  - **复用判断合理**：复用 `GlobalAgent` 既有 `session.submit` + `alert_state` 持久化排空范式、复用 `bugfix-1155` 在 Web/Desktop/iOS 既有的站内 `/settings/agents/<id>?view=events` Markdown 链接渲染与设置页 `agent.event_source.status_changed` 订阅，无多余抽象。
  - **安全防线覆盖不完整**：核对 `packages/dsh-integration/src/policy/approval.ts:82-108, 187-399`、`packages/dsh-integration/src/policy/sources.ts:288-340`、`packages/dsh-integration/src/policy/codex-context.ts:93-105, 458-472, 536-620`、`packages/dsh-integration/src/global-mode.ts:223-338`、`packages/dsh-integration/src/computer/host.ts:81, 415-426`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts:190-245, 1430-1560, 2405-2435`、`packages/cli-runtime/src/mcp/security-gate.ts:88-335`、`packages/cli-runtime/src/ledger/dreaming-sources.ts:55-62`。发现 DSH 侧漏掉三处真实安全防线（见 `R1-C2`）。
- **Agent Context 审查（`agent-context-review` 设计模式）**：
  - 沿 `global` 根主 Agent（DSH 与外部 CLI 主引擎）与审批分类器消费链核对 `packages/dsh-integration/src/global-mode.ts:223-295`、`packages/cli-runtime/src/runtime/prompt-builder.ts:55-167`、`packages/cli-runtime/src/mcp/host-gateway.ts:265-305`、`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`、`packages/personal-assistant/src/tool-references.ts:100-145, 630-645` 及 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`。
  - 发现三项模型可见输入与外部 CLI 对齐缺陷（缺 `local_plugin` 非敏感启动路径信息、漏掉外部 CLI `prompt-builder.ts`/`host-gateway.ts`、`owner_target` 短引用投影与可见样例未收口，见 `R1-C3`）。
  - 核实 `nanoassistant-docs` 仅在 `references/skills-tools-memory.md:10-11, 36` 提及 `nano-event-source-development` 与 `events`/`propose_event_source` 归属，未包含已下线的聊天灰字报错说明，无过时冲突。
- **Delta-spec 与 Canonical 契约核验**：
  - 对照 `docs/specs/gateway/event-sources.md` 与 `docs/specs/im/agents-nodes.md` 核验锚点与保留场景。
  - `specs/im/agents-nodes.md` 锚点精确、保留场景完整、修改条款准确；`specs/gateway/event-sources.md` 锚点精确但丢失两条 canonical 既有保留条款（见 `R1-W2`）。
  - `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 均通过（exit 0）。
- **五端对齐矩阵、审查安排、录屏计划与 Milestone**：
  - 五端对齐矩阵五平台名称精确匹配；核对 `src/IM/ios/NanoIM/App/InAppIMLink.swift`、`src/IM/ios/Tests/InAppIMLinkTests.swift:356` 与 `src/IM/ios/NanoIM/App/NanoIMApp.swift:1281`（`AgentEventSourcesView`），确认 iOS `platform-exempt` 理由成立。
  - 审查安排（G1 `change-code-review` + `agent-context-review`、G2 `product-journey-review`）覆盖所有目标，均要求在活着的 `--profile daily` 隔离真栈上取得真实模型轨迹（`scripts/e2e-inspect-trace.py`）与端到端交互证据，未降级为纯单测或桩。
  - 关键旅程录屏计划（Desktop `1440x900` Playwright 录屏转码 MP4 至 `~/.cache/nano-evidence/journeys/feat-1169/` 并抽帧自检）与可见影响相称。
  - 无新增/改版 UI，无需 `prototype.html`；无一次性部署迁移，无需 `deployment-prompt.md`。
  - 发现 `task-execution.ts` 在 Milestone 范围中缺少对应设计说明，以及 Runbook 硬编码本机绝对路径（见 `R1-W3`）。

### Issues

#### `R1-C1` [CRITICAL] 生产启动时序与空闲恢复早退会导致「节点重启即崩溃」核心场景丢失诊断唤醒

- **位置**: `design.md` `## 关键决策 #2`、`## 接口与数据流 #1/#3`、`## Milestones`（M1-W1）
- **证据**:
  1. 在生产装配入口 `apps/node/src/main.ts:640`，`await managedEventSources.start()` 在 `relay.start()`（`main.ts:658`）和 `runtime.start()`（`apps/node/src/relay-session.ts:171`）之前运行。当已配置的 `local_plugin` 在节点重启后立刻退出（例如 `spec.md` 原始需求截图中的 `MODULE_NOT_FOUND`），`onSourceFailure` 触发时运行时分区尚未就绪，`wakeEventSourceDiagnostics` 必然无法立即提交，诊断暂留在 `event-sources.sqlite3` 的 `alert_state.pending_json`。
  2. 待 `runtime.start()` 就绪后，`apps/node/src/runtime-recovery.ts:157` 调起 `globalProduct.recoverForAgent(agentId)` → `GlobalAgent.restoreRoot(config)`（`packages/personal-assistant/src/global-agent.ts:1150-1167`）。当前 `restoreRoot` 中：
     - `obligations`（`global-agent.ts:1152-1155`）仅检查 `coldDelegations`、`inbox.*`、`store.pendingControls`、`store.lookupInputIds`，未包含 `this.eventSources?.pendingFailureAlerts(config.agentId).length > 0`；
     - 对于任何已有 `workCut` checkpoint 且重启前处于空闲状态（`check.rootSettled === true`）且无未读聊天消息的 DSH Global Agent，`restoreRoot` 在 `global-agent.ts:1164` 直接提前 `return`，完全跳过 `recoverInterruptedWake()`（`global-agent.ts:1179`），不会排空待送达诊断。
  3. 设计稿未说明 `onSourceFailure` 在运行时未就绪或提交失败时的错误捕获与恢复重投机制（例如保留 `pending_json` 并触发 `scheduleAgentRecovery`），未覆盖 `GlobalAgent.busy`（`global-agent.ts:302`），且主流程时序图仅检查 `accepted: true` 而非既有 `deliverOrdinaryCredentialWakeup`（`global-agent.ts:1461`）要求的 `submitted.accepted && submitted.durable`。
- **未修后果**: 用户报告的真实故障场景（节点重启后本地监听脚本立刻报错退出，且 Agent 当时并无未读聊天）中，故障诊断虽已写入 `alert_state.pending_json`，却因 `restoreRoot` 早退而长期滞留不唤醒 Agent，直接导致核心需求失效。
- **修订要求**: 在 `design.md` 明确：① `GlobalAgent.restoreRoot` 的 `obligations` 必须纳入 `pendingFailureAlerts(agentId).length > 0`（及 `pendingWakeEvents`），并在恢复路径、`session.status === 'idle'` 与 `releaseRecovery` 排空 `wakeEventSourceDiagnostics(config)`；② `wakeEventSourceDiagnostics` 仅在 `submitted.accepted && submitted.durable` 时执行 `ackFailureAlerts`；③ `onSourceFailure` 异步调用失败时不清空 `pending_json`，通过 `reportError` + `scheduleAgentRecovery` / partition recovery 兜底重投，并明确 `GlobalAgent.busy` 对待送达诊断的保护语义。

#### `R1-C2` [CRITICAL] `event-source-diagnostic` 的 fail-closed 安全边界遗漏 DSH 三处真实防线

- **位置**: `design.md` `## 现状分析`、`## 关键决策 #4`、`## 接口与数据流 #4`、`## Milestones`（M1 范围、M1-R4、M1-W2）
- **证据**:
  1. **`packages/dsh-integration/src/policy/approval.ts:93`（`classifyDispatchTurn`）**：`delegate_worker` 位于 `safeTools`（`approval.ts:29`），无需审批即可调用。当前 `classifyDispatchTurn(agent)` 仅将 `source.channel === 'external_event'` 判定为 `externalEvent = true`、`unattended = true`。若不将 `'event-source-diagnostic'` 同步纳入 `classifyDispatchTurn`，则被报错文本诱导在诊断回合中派生的后台 Worker 会获得 `dispatchCtx.externalEvent === false`、`unattended === false`，从而绕过 `bindWorker`（`approval.ts:604-606`）和 `reviewWorkerPluginCall`（`approval.ts:689-691`）的 fail-closed 拦截。
  2. **`packages/dsh-integration/src/global-mode.ts:324-334`（`propose_event_source` 运行时直拦）**：该工具的 `execute()` 在脱离模型侧前独立检查 `String(event.data.source.channel) === 'external_event'` 并抛出 `event_source_mutation_forbidden_in_external_event_turn`（即使开启 `dangerouslySkipPermissions` 或关闭审批策略依然生效）。设计稿只计划修改 `global-mode.ts` 常驻提示词，遗漏此执行拦截点。
  3. **`packages/dsh-integration/src/computer/host.ts:81, 419-422`（`nanoComputer.prepare` 宿主门禁）**：`computer/host.ts` 独立维护 `unattendedChannels` 并检查 `String(source.channel) === 'external_event' || unattendedChannels.has(String(source.channel))` 以标记 `untrustedOrUnattended = true`。设计稿完全未将 `packages/dsh-integration/src/computer/host.ts` 列入范围；遗漏此项会导致本地/只读 `computer_use`（`evidence.access !== 'review'`）在 `approval.ts:281` 直接放行而不进入 `escalate()`，并导致 Worker 电脑权限检查误判。
  4. **`packages/dsh-integration/src/policy/sources.ts:304`（PA 外发披露审计上下文）**：设计稿提出在 `options.disclosure === true` 时过滤掉 `event-source-diagnostic`。与内部机制 `credential-handoff` 不同，事件源故障的 `error_message` 含外部不可信文本，若诱导 PA 调用 `send_message` 向非主人外发，在披露审核中保留 `event-source-diagnostic`（与 `external_event` 一致，归入 `codex-context.ts:609` Partition B1 有界区）能确保外发披露模型明确看到不可信诊断来源。
- **未修后果**: 恶意错误文本在 DSH 模式下可经 `delegate_worker` 绕过 Worker fail-closed、在免审/无策略模式下绕过 `propose_event_source` 直拦、或在 `computer/host.ts` 绕过不可信轮次判定，违背 `spec.md` 安全边界验收标准。
- **修订要求**: 将 `packages/dsh-integration/src/computer/host.ts` 纳入设计范围与 M1；明确更新 `approval.ts` 的 `classifyDispatchTurn` / `isExternalEventTurn` / `route`、`global-mode.ts:324` 的 `propose_event_source` 直拦与 `computer/host.ts:81/420`，统一覆盖 `'event-source-diagnostic'`；并调整或论证 `sources.ts` 在 `options.disclosure === true` 时保留 `event-source-diagnostic` 的行为。

#### `R1-C3` [CRITICAL] Agent Context 缺关键定位参数、遗漏外部 CLI 主引擎提示与工具描述对齐，且 `owner_target` 投影与可见样例未收口

- **位置**: `design.md` `## 接口与数据流 #1/#4`、`## 现状分析`、`## Milestones`（M1 范围）
- **证据**:
  1. **缺少 `local_plugin` 非敏感启动路径参数（`command` / `args` / `cwd`）**：现有 `EventSourceDiagnosticView`（`packages/personal-assistant/src/event-sources.ts:41-50`）与设计稿 `EventSourceFailureDiagnostic`（`design.md:124-136`）均不含 `local_plugin` 的非敏感配置字段（`command`、`args`、`cwd`）与 `gmail` 的 `account_email`。在节点重启后或上下文压缩后收到异常唤醒时（尤其是 `SyntaxError`、`spawn error: ENOENT` 等 `stderr` 不含完整路径的错误），模型即便调用 `events(action="sources")` 也无法确定故障 `source_id` 对应的脚本路径和工作目录，只能盲扫工作区猜测，无法可靠兑现 `spec.md` 场景 1「立刻自行核查该事件源的当前状态与脚本目录」。这些配置字段本身不含密钥（`secret_envelope` 严格不返回），确认卡与设置页均已明文展示。
  2. **外部 CLI 主引擎系统提示与工具描述缺位**：`design.md:174` 声明 Consumer 覆盖「所有 `work_mode === 'global'` 根主 Agent（含 DSH 与外部 CLI 主引擎）」，但只更新 DSH 专属的 `packages/dsh-integration/src/global-mode.ts`，完全未更新外部 CLI 主引擎的提示词构建器 `packages/cli-runtime/src/runtime/prompt-builder.ts` 与 MCP 工具描述 `packages/cli-runtime/src/mcp/host-gateway.ts:265-290`（且 `global-mode.ts:264, 275` 中 `events` / `propose_event_source` 的工具描述同样未补充 `settings_url` / 启动定位返回与诊断轮次禁用说明）。
  3. **`owner_target` 引用投影、外链渠道边界与模型可见样例未收口**：
     - `design.md:180` 提及载荷含 `owner_target`，时序图写 `send_message(user:owner, ...)`，但未明确 `owner_target` 必须经 `store.toolReferences` 投影（普通 Global Agent 经 `user:${store.toolReferences.userRef(agentId, ownerId)}`、PA 经绑定主人私聊 `targetRef` 或同等短引用），直接传原始内部 ID 会破坏 `toolReferences` 契约（`packages/personal-assistant/src/tool-references.ts:118, 634`）；
     - 未明确相对链接 `[事件源设置页](/settings/agents/<id>?view=events)` 仅限 Crewden IM 主人私聊（`owner_target`），严禁写入飞书/微信等外部渠道或非主人会话；
     - 未按 `agent-context-review` 设计模式提供诊断唤醒消息与常驻提示增量的具体模型可见样例，无法在编码前核验语义清晰度、去冗余与动作边界是否无歧义。
- **未修后果**: 真实模型在无路径报错或冷重启后难以定位目标脚本，外部 CLI 主引擎缺少对应指导与工具契约说明，或因 `owner_target` 格式/相对链接跨渠道误用导致发送失败或坏链。
- **修订要求**: ① 在 `EventSourceFailureDiagnostic` 与 `events(action="sources")` 为 `local_plugin` 补充只读非敏感 `command`、`args`、`cwd`（为 `gmail` 补充 `account_email`，严禁包含任何凭据）；② 将 `packages/cli-runtime/src/runtime/prompt-builder.ts` 与 `packages/cli-runtime/src/mcp/host-gateway.ts`（及 `global-mode.ts` 工具描述）纳入设计与 M1 范围；③ 明确 `owner_target` 短引用投影方式与站内链接渠道约束，并在 `design.md` 补充精炼的模型可见诊断唤醒样例。

#### `R1-W1` [WARNING] 手动 `retry()` 与 Gmail 瞬时重试阈值交互存在状态反馈滞后缺陷

- **位置**: `design.md` `## 关键决策 #2`、`## 接口与数据流 #2`
- **证据**: `design.md:156` 规定 `GmailEventSourceDriver.retry()` 将 `consecutiveTransientErrors` 归零，且 `handleTransientError` 仅在 `consecutiveTransientErrors >= transientErrorThreshold`（默认 `3`）时才上报 `onStatus({ state: 'error', ... })`。当 Gmail 处于错误态、用户在设置页点击「重试」时：`ManagedEventSources.retry()` 清空 `alert_state` 并调用 `active.runtime.retry()`；若上游此时仍报错，`retry()` 归零后的首次失败会被静默吞掉，既不更新设置页错误也不唤醒 Agent，必须等待后续连续 2 次定时轮询（默认约 2–3 分钟）都失败才重新回报异常。
- **未修后果**: 用户手动点击重试后若仍持续失败，设置页与 Agent 反馈延迟数分钟，体验与「手动重试仍失败时 Agent 可重新感知」不一致。
- **修订建议**: 明确手动 `retry()` 触发的当次同步若发生瞬时错误应立即上报 `onStatus('error')`（例如在 `retry()` 时置一次性即时上报标记，成功同步后再恢复默认阈值 `3` 消化后台偶发抖动）。

#### `R1-W2` [WARNING] `specs/gateway/event-sources.md` Delta 遗漏两条 canonical 既有保留条款

- **位置**: `docs/changes/feat-1169-event-source-failure-agent-awareness/specs/gateway/event-sources.md:17-22, 57-62`
- **证据**:
  1. 对比 canonical `docs/specs/gateway/event-sources.md:45-49`：原 Scenario 的 `WHEN` 明确包含「自定义本地监听插件异常退出**或输出非法格式数据**」，而 delta 第 19 行改写为「自定义本地监听插件异常退出、无法启动或主动上报协议错误」，遗漏了「输出非法格式数据」的故障隔离契约（实际 `apps/node/src/event-plugin-host.ts:355-363` 仍承担该行为）。
  2. 对比 canonical `docs/specs/gateway/event-sources.md:99-103`：原 Gmail 授权失效 Scenario 包含「**直到用户完成重新授权后自动恢复监听**」，而 delta 第 57–62 行合并持续连接失败场景时删除了该恢复契约。
- **未修后果**: 归并 delta 后会从 canonical spec 中静默丢失两条仍然生效的产品行为契约。
- **修订建议**: 在 `specs/gateway/event-sources.md` 对应两个 `MODIFIED` Scenario 中补回「输出非法格式数据时隔离故障」与「用户完成重新授权后自动恢复监听」条款。

#### `R1-W3` [WARNING] `task-execution.ts` 改动契约缺失与 `Runbook for Reviewer` 硬编码本机路径

- **位置**: `design.md` `## 现状分析`（line 16）、`## Runbook for Reviewer`（line 221）、`## Milestones`（line 244）
- **证据**:
  1. `packages/dsh-integration/src/task-execution.ts` 出现在 `涉及范围` 与 M1 范围列表中，但 `design.md` 正文未说明对该文件的任何具体改动（实际须在 `task-execution.ts:14` 的 `externalWake` 中排除 `'event-source-diagnostic'`，防止诊断唤醒误清除用户 `/stop` 后的 `state.stoppedAt`，并确认 `task-execution.ts:241` `detectRecovery` 不因诊断唤醒触发无关等待任务刷新）。
  2. `design.md:221` 的 Runbook 启动命令硬编码了绝对路径 `PATH="/Users/czj/Repos/nano-multiagent/.venv/bin:$PATH"`，不符合 `AGENTS.md`「不把历史机器路径当作当前事实」规范。
- **未修后果**: 下游实施 worker 需猜测 `task-execution.ts` 改法；在不同机器或目录布局下执行 Runbook 时路径失效。
- **修订建议**: 在 `## 接口与数据流` 明确写出 `task-execution.ts` 的排除规则，并将 Runbook 启动命令中的 `.venv/bin` 改为基于仓库根目录变量或通用路径写法（同时备注移除 `notifyOwnerFailure` 时需同步更新 `apps/im-server/tests/messaging-pipeline-unification.test.ts:284` 等受影响旧单测）。

### Recommendations

- **`R1-R1`**: 在诊断唤醒文本与 `nano-event-source-development` Skill 中简要提示节点对崩溃 `local_plugin` 采用 2s–60s 指数退避重启（`apps/node/src/event-plugin-host.ts:18`），引导 Agent 原地修复脚本后先执行有界 `--dry-run` 校验，再等待短暂间隔通过 `events(action="sources")` 核实是否恢复 `running`，避免因退避窗口尚未到期而误判修复未生效。
- **`R1-R2`**: 实施前核实 `packages/personal-assistant/src/store.ts:865`（`runtimeInput`）是否确实需要纳入 `event-source-diagnostic`：`GlobalAgent` 的 Work 投影由 `packages/personal-assistant/src/work-projection.ts:44` 直接依据 `user/message` 的 `source.channel` 产出 `trigger.kind`，而 `store.ts` `inputs` 表关联 `recovery_delivery_inputs` 触发器（面向 `SingleThread` 投递回执），需确认新增条目不会在 `NodeStore` 中产生未结算的 `unresolved_delivery_inputs` 噪音。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 核对 `apps/node/src/main.ts:640` 与 `packages/personal-assistant/src/global-agent.ts:1150-1167` 属实。已在 `design.md` 关键决策 #2、接口与数据流 #3 与 M1 退出标准补充：① `GlobalAgent.restoreRoot` 的 `obligations` 纳入 `pendingFailureAlerts(agentId).length > 0`（及 `pendingWakeEvents`），并在 `restoreRoot` / `recoverInterruptedWake` / `session.status === 'idle'` / `releaseRecovery` 排空；② `wakeEventSourceDiagnostics` 仅在 `submitted.accepted && submitted.durable` 时 `ackFailureAlerts`；③ `onSourceFailure` 或提交失败时保留 `pending_json` 并触发 `scheduleAgentRecovery`；④ `GlobalAgent.busy` 纳入 `pendingFailureAlerts`。
- **`R1-C2`**: `accepted` — 核对 `approval.ts:93`、`global-mode.ts:324-334`、`computer/host.ts:81,419-422` 与 `sources.ts:304` 属实。已将 `packages/dsh-integration/src/computer/host.ts` 纳入设计范围与 M1，在关键决策 #4 与接口与数据流 #5 明确覆盖 `classifyDispatchTurn`、`global-mode.ts:324` 直拦、`computer/host.ts` `unattendedChannels`，并在 `sources.ts` 的 `options.disclosure === true` 同样保留 `event-source-diagnostic` 供 PA 外发披露审计。
- **`R1-C3`**: `accepted` — 已在 `design.md` 接口与数据流 #1/#5 及 M1 范围补充：① `EventSourceDiagnosticView` 与 `EventSourceFailureDiagnostic` 增加只读非敏感 `command`/`args`/`cwd`（`local_plugin`）及 `account_email`（`gmail`），严禁凭据；② 纳入外部 CLI `packages/cli-runtime/src/runtime/prompt-builder.ts` 与 `packages/cli-runtime/src/mcp/host-gateway.ts` 及 DSH `global-mode.ts` 工具描述对齐；③ 明确 `owner_target` 经 `store.toolReferences.userRef(agentId, ownerId)` 投影、相对站内链接仅限 Crewden IM 主人私聊（严禁外发外部渠道或非主人聊天），并在 §5 补充精炼的模型可见诊断唤醒与常驻提示样例。
- **`R1-W1`**: `accepted` — 已在 `design.md` 关键决策 #3 与接口与数据流 #2 为 `GmailEventSourceDriver.retry()` 增加一次性 `immediateErrorReport` 标记，确保手动重试若当次仍失败立刻回报状态与诊断，成功同步后恢复默认阈值 `3` 消化后台偶发抖动。
- **`R1-W2`**: `accepted` — 已在 `specs/gateway/event-sources.md` 补回「输出非法格式数据时隔离故障」与「直到用户完成重新授权后自动恢复监听」两条既有 canonical 条款。
- **`R1-W3`**: `accepted` — 已在 `design.md` 接口与数据流 #3 补齐 `packages/dsh-integration/src/task-execution.ts:14` `externalWake` 排除规则说明，将 Runbook 启动命令改为基于仓库根目录变量的便携路径，并在现状分析与 M1-W1 注明需同步更新 `apps/im-server/tests/messaging-pipeline-unification.test.ts` 与 `event-sources.test.ts`。
- **`R1-R1`**: `accepted` — 已在 `design.md` 诊断唤醒样例与 Skill 指导规划中补充节点 2s–60s 退避重启节奏提示。
- **`R1-R2`**: `accepted` — 已核实 `work-projection.ts:44` 直接投影 `source.channel` 且 `store.ts:865` 关联 `recovery_delivery_inputs`，已将 `packages/personal-assistant/src/store.ts` 移出设计改动范围。


---

## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` Design Mode)
- **target**: `docs/changes/feat-1169-event-source-failure-agent-awareness/` (`design.md`, `specs/gateway/event-sources.md`, `design-review.md` Author Resolutions)
- **review_mode**: `delta`
- **mode_reason**: Round 1 had 3 CRITICAL and 3 WARNING issues; author revised bounded design sections (`design.md` §1–§5, Runbook, Milestones) and `specs/gateway/event-sources.md` while keeping `spec.md`, `specs/im/agents-nodes.md`, five-platform parity matrix, journey recording plan, and zero-migration boundary unchanged. Delta mode verifies closure of every Round 1 issue plus all newly introduced interfaces, security seams, and model-visible context samples.
- **started_at**: `2026-12-26T02:32:15+0900`
- **completed_at**: `2026-12-26T02:32:54+0900`
- **duration**: `39s`

### Verdict

**Approved** (`0 CRITICAL`, `0 WARNING`, `0 Recommendations`)

### Coverage 与证据

- **本轮变更与波及面核验**：
  - 通读修订后的 `design.md` 全文与 `specs/gateway/event-sources.md` 全文。
  - 核对新增 `owner_target = user:${store.toolReferences.userRef(agentId, ownerId)}` 方案与真实代码 `packages/personal-assistant/src/personal-assistant.ts:934` 及 `packages/personal-assistant/src/global-agent.ts:1914` 确认该短引用格式同时兼容 PA 绑定主人 1:1 私聊与普通 Global Agent 的 `owner_message` 路由。
  - 站在当轮 LLM 视角通读 `design.md` §5 新增的常驻提示文案与诊断唤醒可见样例：信任边界、非敏感定位参数（`command`/`args`/`cwd`、`account_email`）、`owner_target`、`settings_url`、Crewden IM 相对链接外发红线、2s–60s 退避重启提示与 DSH/外部 CLI 双引擎工具描述均清晰、紧凑、无冲突。
  - 核验 `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 均通过（exit 0）。
- **未变更范围（retained）**：
  - `spec.md`、`specs/im/agents-nodes.md`、五端对齐矩阵、审查安排核心能力与真栈证据要求、关键旅程录屏计划与一次性部署迁移判断均未发生实质变化（`retained_from: Round 1`，理由：仅受影响文档与补充细节变动，原验证依据保持有效）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — `restoreRoot` `obligations` 与 `GlobalAgent.busy` 纳入 `pendingFailureAlerts`，`accepted && durable` 后 ack，失败触发 `scheduleAgentRecovery` | `design.md` 关键决策 #2、接口与数据流 #3（lines 176–191）与 M1-W1 已完整落文，覆盖冷启动/空闲早退、`session.status === 'idle'`、`releaseRecovery` 与持久化确认 | `closed` |
| `R1-C2` | `accepted` — 纳入 `computer/host.ts`，明确覆盖 `classifyDispatchTurn`、`global-mode.ts:324` 直拦及 `sources.ts` `options.disclosure === true` 保留 | `design.md` 涉及范围、关键决策 #4（lines 100–109）、§5 审批投影、`specs/gateway/event-sources.md:40-44` 与 M1 范围/M1-W2 已全部对齐五处安全防线 | `closed` |
| `R1-C3` | `accepted` — 增加非敏感启动参数、`prompt-builder.ts` / `host-gateway.ts` 双引擎对齐、`owner_target` 短引用与模型可见样例 | `design.md` §1 类型定义（lines 125–155）、§5 双引擎提示/工具描述与完整诊断唤醒样例、M1 范围均已补齐；`personal-assistant.ts:934` 与 `global-agent.ts:1914` 核实 `user:<userRef>` 路由一致 | `closed` |
| `R1-W1` | `accepted` — `GmailEventSourceDriver.retry()` 增设一次性 `immediateErrorReport` 标记 | `design.md` 关键决策 #3、§2（lines 167–174）与 `specs/gateway/event-sources.md:57-62` 已明确手动重试失败即时上报、成功后恢复后台阈值 `3` | `closed` |
| `R1-W2` | `accepted` — 补回两条 canonical 既有保留条款 | `specs/gateway/event-sources.md:17-22, 57-62` 已准确恢复「输出非法格式数据」故障隔离与「直到用户完成重新授权后自动恢复监听」条款 | `closed` |
| `R1-W3` | `accepted` — 补齐 `task-execution.ts` 契约说明、去硬编码本机路径并注明受影响旧单测 | `design.md` §3（lines 192–193）、Runbook（line 286）、涉及范围与 M1-W1 均已完整更新，无本机硬编码路径 | `closed` |
| `R1-R1` | `accepted` — 补充 2s–60s 退避节奏提示 | `design.md` §5 唤醒样例与 Skill 规划及风险 #2 已纳入 | `closed` |
| `R1-R2` | `accepted` — 将 `store.ts` 移出改动范围 | `design.md` 涉及范围、既有约束与 M1 范围已移除 `store.ts`，与 `work-projection.ts:44` 一致 | `closed` |

### Issues

无。

### Recommendations

无。
