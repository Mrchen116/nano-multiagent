# Design Review: feat-1248-event-extensions-reliability

## Round 1

### Metadata
- **Reviewer**: independent `change-design-reviewer` subagent (`33de32b1-47b3-4a81-abdf-363791870715`, read-only Gate 2 review; merged `agent-context-review` design-mode & `frontend-experience-review` design-mode judgments)
- **Target**: `docs/changes/feat-1248-event-extensions-reliability/` (`spec.md`, `design.md`, `prototype.html`, `deployment-prompt.md`, `milestones/M1-event-extensions-reliability/`) on worktree `061cb7f36` (`origin/develop`)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review for a Full change unit spanning contracts, Gateway/Node, DSH/CLI runtimes, IM server, Web/Desktop/iOS UI, builtin Skills, offline evals, and a one-time deployment prompt.
- **started_at**: `2026-12-29T06:24:56Z`
- **completed_at**: `2026-12-29T06:31:00Z`
- **duration**: `6m04s`

### Verdict
`Changes Requested` — **5 CRITICAL / 3 WARNING**

方案整体产品方向、宿主挡抖动 + 单槽空闲限 1 次 Agent 知情唤醒 + 同源修复确认卡 + 默认托管单次 `poll` + Agent Home 不可变包的总体架构成立，单 `M1` 规划及审查安排（含 `product-journey-review`、`frontend-experience-review`、`agent-context-review` 与 3 段关键旅程录屏）齐全合规。但对照 `061cb7f36` 真实生产代码核验后，发现 **5 项阻断级设计/契约/安全/CI 门禁缺口**（必须修订闭环后才可放行实施）及 **3 项警告级原型与文档不一致**。

### Coverage 与证据

- **现状断言与产品组装入口核实**：逐文件核对了 `packages/product-contracts/src/{event-sources,im-event-source-http,im-chat-frames,im-user-events,im-gateway-inputs,runtime-rpc,chat,client-parity}.ts`、`packages/personal-assistant/src/{event-sources,event-inbox,gmail-event-source,global-agent,runtime-assembly}.ts`、`apps/node/src/{event-plugin-host,channel-host,main}.ts`、`packages/dsh-integration/src/{index,global-mode,interrupted-work,policy/approval,policy/sources}.ts`、`packages/cli-runtime/src/{runtime/cli-main-runtime,mcp/host-gateway,mcp/security-gate,scheduler/host-scheduler}.ts`、`apps/im-server/src/{event-sources,event-source-proposals,event-delivery,gateway,gateway-registration,message-records,messaging}.ts`、`src/IM/frontend/src/features/{settings/agents/agent-event-sources-panel,chat/components/event-source-proposal-card}.tsx`、`src/IM/ios/NanoIM/Features/Agents/AgentEventSourcesView.swift`、`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md` 及 `evals/pa-eval-rig.ts`。
- **架构与依赖边界判断**：复用现有 `local_plugin` 扩展可选 `poll_interval_seconds`、复用 `/im/ws/gateway` 密文清单与 `assemblePersonalAssistantRuntime`、通过 DSH 公开 `agent.inbox.remove()` 过滤历史 `event-source-diagnostic` 队列均符合 `SPEC.md` 依赖红线；识别出旧节点能力协商方向倒置（`R1-C2`）、`poll_cursors` 分库事务冲突（`R1-C4`）及五端矩阵 `Desktop: native-sync` 触发 CI 阻断（`R1-C5`）。
- **Agent Context / 前端原型 / 部署提示词 / Delta-Spec 核对**：识别出 `R1-C1`、`R1-C3`、`R1-W1`、`R1-W2`、`R1-W3` 与 `R1-R1`–`R1-R3`。

### 历史问题闭环

Round 1 初审，无历史问题。

### Issues

- **R1-C1 [CRITICAL]** 同源修复确认卡（`origin: "fault_repair"`）缺少认证溯源、防扩权不变量与 `events(action="stage")` 完整契约（含 `source_message_id` 可选化、`dsh-integration/src/global-mode.ts:324-340` 第二处拦截、受信任轮次绑定防伪造、`events(read)` 染污后撤销同源修复放行、`local_plugin` 机检不变量与 `events(action="stage")` schema/隔离/TTL 契约）。
- **R1-C2 [CRITICAL]** 新旧节点能力协商方向倒置：存量旧节点无法返回 `unsupported_poll_artifact`，必须由新版节点在 `node.register.capabilities` 上报 `event_source_poll_v1: true`，由 IM 服务端侧门禁拦截旧节点。
- **R1-C3 [CRITICAL]** 极端兜底服务卡（`event_source.service_card.upsert`）端到端协议、IM 持久化/推送形态与 LLM 不可用判据未定义，且五端矩阵写了桌面原生弹窗通知与「静音未读」自相矛盾。
- **R1-C4 [CRITICAL]** 跨引擎空闲准入（含 60s 临近 `schedule` 让行、CLI `queuedInputs` / `degraded_paused` 与退回重排）缺少 `RuntimePort` 契约，且 `poll_cursors` 在 `deployment-prompt.md` 归属 `event-sources.sqlite3` 与 `EventInboxStore`（`event-inbox.sqlite3`）单库事务冲突。
- **R1-C5 [CRITICAL]** `## 五端对齐矩阵` 将 `Desktop (macOS)` / `Desktop (Windows)` 标为 `native-sync` 却未改 `apps/desktop/`，必然触发 `scripts/check_platform_parity.py` `[NATIVE_SYNC_MISSING]` 阻断。
- **R1-W1 [WARNING]** `prototype.html` 存在 3 处偏差：① `网络重连中` 行保留内联 `立即重测` 按钮；② 同源修复卡「哪里写错了」+「本次改了什么」+ diff 未与 `design.md` 字段对齐且 390px 下 `<dt>` 单字折行；③ 兜底服务卡暴露内部词「大模型」。
- **R1-W2 [WARNING]** `delta-spec` 需显式修订 `docs/specs/im/agents-nodes.md:1484, 1590` 两条既有 Scenario 例外边界，并同步 `docs/specs/gateway/tool-approval.md` 的 `events.read` 污点规则。
- **R1-W3 [WARNING]** `deployment-prompt.md` 误写 IM 表名 `event_sources`（实为 `agent_event_sources`/`agent_event_source_status`）、沿用 `R1-C2`/`R1-C4` 错误前提且缺少重入跳过判据。

### Recommendations

- **R1-R1**：规划独立子模块拆分以遵守 `check_source_size.py` 800 行硬红线。
- **R1-R2**：留意 `perf-1026-tool-schema-budget.test.ts` 工具 Schema 字符预算。
- **R1-R3**：在 Runbook 显式补充隔离现场保活约束。

### Author Resolutions

- **R1-C1**: `accepted` — 已在 `design.md`「决策 2」「接口与数据流」「Model Context 影响分析」完整闭环：① `EventSourceProposalCreateFrame.source_message_id` 改为可选（仅 `origin === 'fault_repair'` 时免除，普通提案仍强制验主人消息）；② 由宿主在 `session.submit` 受信任 `source.faultContext` 绑定 `{ source_id -> active incident_id }`，覆盖 `dsh-integration/src/global-mode.ts`、`policy/approval.ts`、CLI `security-gate.ts`/`host-gateway.ts`、`GlobalAgent` 与 IM 服务端四层校验，且派发前先 flush 含 `incident_id` 状态帧消除竞态；③ 若故障轮调用 `events(list|read)` 读入外部正文立即撤销同源修复放行；④ 写死 `local_plugin` 机检不变量（`source_type` 不可变、`secret_mode='keep'`、禁改 `cwd`/`scope_generation`/非受管命令、仅允许替换 `events(stage)` 受管摘要包、必填 `diagnosis_summary`+`change_summary`）；⑤ 补齐 `events(action="stage")` 入参/返回/零生产凭据隔离/24h TTL 完整契约。
- **R1-C2**: `accepted` — 已将能力协商修正为 IM 侧门禁（复用 `pa_deletion_v1` 模式）：新版节点在 `node.register.capabilities` 上报 `event_source_poll_v1: true`，由 IM 服务端在创建/更新/确认及 `reconcile` 下发侧校验并拦截未升级旧节点（`409 unsupported_poll_artifact`），同步修正 `design.md` 与 `deployment-prompt.md` §1、§3。
- **R1-C3**: `accepted` — 已在 `design.md`「决策 1」「接口与数据流」「五端对齐矩阵」补齐 `event_source.service_card.upsert` / `.result` 完整帧契约、IM `event_source_service_cards` 附表 + `ChatMessage.event_source_service_card` 投影、`/im/ws/user` 原位更新推送、不入 Agent Inbox 仅留可读私聊史规则、三引擎统一 5 分钟 `llm_unavailable`/超时触发判据，并统一静音语义（`notification_hint: { eligible: false, is_muted: true }`，桌面与 iOS 均不弹系统通知）。
- **R1-C4**: `accepted` — 已在 `design.md`「决策 1」「决策 4」「接口与数据流」明确 `RuntimePort.submit` 跨引擎统一 `onlyIfIdle` 契约（DSH 与 CLI 同步核验空闲、`queuedInputs===0`、非 `degraded_paused`、60s 内无到期 `schedule`、LLM 可用性，返回 `busy_reason` 并由 `GlobalAgent` 在 `session.status: 'idle'` 与 15s 检查中复核重排），并将 `poll_cursors` 与 `scope_generation` 统一落入 `event-inbox.sqlite3`（`EventInboxStore.commitPollBatch` 单库原子事务），同步修正 `deployment-prompt.md` §1、§3。
- **R1-C5**: `accepted` — 已确认桌面端完全复用共享 `src/IM/frontend` 与既有宿主通知/外链能力、不改 `apps/desktop/` Rust 代码，已将 `design.md`「五端对齐矩阵」中 `Desktop (macOS)` 与 `Desktop (Windows)` 修正为 `shared`（对齐 `check_platform_parity.py`）。
- **R1-W1**: `accepted` — 已同步修订 `docs/changes/feat-1248-event-extensions-reliability/prototype.html`：① 移除 `网络重连中` 行的内联 `立即重测` 按钮；② 在 `design.md` 补齐 `diagnosis_summary` + `change_summary` + 可选 `diff_preview` 契约，并将 `prototype.html` 390px `.proposal-dl-row` 改为单列堆叠消除单字折行；③ 兜底服务卡文案去除内部词「大模型」。
- **R1-W2**: `accepted` — 已在 `design.md`「契约层增量」显式补充 `docs/specs/im/agents-nodes.md` 两条既有 Scenario 的例外修订边界，并纳入 `docs/specs/gateway/tool-approval.md` 同步 `events(list|read)` 污点锁定与 `ApprovalSources` / 派生 Worker 冻结规则。
- **R1-W3**: `accepted` — 已修正 `deployment-prompt.md` 中 IM 真实表名（`agent_event_sources`、`agent_event_source_status`、`event_source_proposals`、`event_source_service_cards`）、IM 侧 `event_source_poll_v1` 能力门禁、`event-inbox.sqlite3` 分库迁列与本地部署记录防重判据。
- **R1-R1~R3**: `accepted` — 已在 `design.md` 明确新增子模块拆分（`event-source-incidents.ts`、`event-plugin-poll.ts`、`event-plugin-artifacts.ts`、`event-source-service-cards.ts`）、工具 Schema 预算约束与 Runbook 隔离现场保活约束。

## Round 2

### Metadata
- **Reviewer**: independent `change-design-reviewer` subagent (`33de32b1-47b3-4a81-abdf-363791870715`, same reviewer as Round 1; read-only Gate 2 re-review)
- **Target**: `docs/changes/feat-1248-event-extensions-reliability/` (`design.md`, `prototype.html`, `deployment-prompt.md`, `design-review.md`) on worktree `061cb7f36` (`origin/develop`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订覆盖共享接口增补（`faultContext`、`events(action="stage")`、`event_source_poll_v1`、`event_source.service_card.upsert`、`RuntimePort.submit` `busy_reason`）、五端对齐矩阵变更（Desktop 改为 `shared`）、`delta-spec` 增补、`prototype.html` 局部修正及 `deployment-prompt.md` 同步；主体需求、单 M1 边界与核心架构基线未变，故采用 `delta` 复审全部变更及其波及面，未变动部分沿用 Round 1 核查证据。
- **started_at**: `2026-12-29T06:36:38Z`
- **completed_at**: `2026-12-29T06:38:30Z`
- **duration**: `1m52s`

### Verdict
`Approved` — **0 CRITICAL / 0 WARNING**

Round 1 全部 5 项 CRITICAL 与 3 项 WARNING 均已实质闭环，未引入新的架构冲突、协议断点、安全漏洞或 CI 门禁冲突，具备进入 M1 实施的完整设计条件。

### Coverage 与证据

- **变更与波及范围复核（本轮直接核对）**：
  - 通读修订后的 `docs/changes/feat-1248-event-extensions-reliability/design.md` 全文、`deployment-prompt.md` 全文与 `design-review.md` `Author Resolutions`。
  - 通过 `diff -u` 逐行核对 `docs/changes/feat-1248-event-extensions-reliability/prototype.html` 相对 Round 1 基线的 4 处改动（桌面 `.proposal-dl-row` 扩至 `86px`、390px 窄屏改为单列堆叠、移除 `网络重连中` 行内联 `立即重测` 按钮、移除兜底服务卡主视图内部词「大模型」）。
  - 对照既有生产代码复核新增契约落点与门禁兼容性：`node.register.capabilities.event_source_poll_v1` 完整复用 `pa_deletion_v1` / `work_edge_relay` 模式；`event_source.service_card.upsert` / `.result`、`event_source_service_cards` 附表、`ChatMessage.event_source_service_card` 与 `event_source.service_card.updated` 覆盖 `im-chat-frames.ts`、`im-user-events.ts`、`chat.ts` 全链路且统一静音（`notification_hint: { eligible: false, is_muted: true }`）；`RuntimePort.submit` 扩展 `faultContext` 与 `busy_reason` 并由 `GlobalAgent` 空闲/15s 复核重排；`poll_cursors` 与 `scope_generation` 统一收归 `event-inbox.sqlite3` 单库事务；五端矩阵中 `Desktop (macOS)` 与 `Desktop (Windows)` 改为 `shared`，与 `scripts/check_platform_parity.py` Direction 1/2 完全自洽。
- **未变动部分（`retained_from: Round 1`）**：`spec.md` 验收标准与非目标、`SPEC.md` 跨包依赖红线、`agent.inbox.remove()` 公开接口可行性、单 M1 分期策略、三组审查安排（含 `product-journey-review`、`frontend-experience-review`、`agent-context-review`）与 3 段关键旅程录屏计划，均沿用 Round 1 核查证据（本轮未改变其前提）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md`「决策 2」「接口与数据流」「Model Context 影响分析」已明确：① `source_message_id` 仅 `origin === 'fault_repair'` 时可选；② 宿主通过 `session.submit` 受信任 `source.faultContext` 绑定 `{ source_id -> active incident_id }`，覆盖 `dsh-integration/src/global-mode.ts`、`policy/approval.ts`、CLI `security-gate.ts`/`host-gateway.ts`、`GlobalAgent` 与 IM 服务端四层校验，并在提交前先 flush 含 `incident_id` 的状态帧消除竞态；③ 故障轮内读入 `events(list\|read)` 外部正文立即撤销同源修复窄放行；④ 写死 `local_plugin` 机检不变量（`source_type` 不可变、`secret_mode='keep'`、禁改 `cwd`/`scope_generation`/非受管命令、仅允许替换 `events(stage)` 摘要包、必填 `diagnosis_summary` + `change_summary`）；⑤ 补齐 `events(action="stage")` 入参/返回/零生产凭据隔离/24h TTL 完整契约。 | `closed` |
| `R1-C2` | `accepted` | `design.md`「决策 3」「接口与数据流」「M1-R5」及 `deployment-prompt.md` §1–§3 已全部改为新版节点通过 `node.register.capabilities.event_source_poll_v1 = true` 上报能力位，由 IM 服务端侧在创建/更新/确认及 `reconcile` 下发前校验并拦截旧节点（`409 unsupported_poll_artifact`），彻底消除对存量旧节点返回新错误码的错误前提。 | `closed` |
| `R1-C3` | `accepted` | `design.md`「决策 1」「接口与数据流」「五端对齐矩阵」已补齐 `event_source.service_card.upsert` / `.result` 载荷与回执、`event_source_service_cards` 附表与 `ChatMessage.event_source_service_card` 投影、`event_source.service_card.updated` + `message.completed` 原位更新推送、不入 Agent Inbox 仅留可读私聊史规则、三引擎连续 5 分钟 `llm_unavailable`/超时触发判据，并统一静音不弹窗（`notification_hint: { eligible: false, is_muted: true }`）。 | `closed` |
| `R1-C4` | `accepted` | `design.md`「决策 1」「决策 4」「接口与数据流」已定义 `RuntimePort.submit` 跨 DSH/CLI 统一 `onlyIfIdle` 契约（含 60s 临近 `schedule` 让行、CLI `queuedInputs === 0` 与 `degraded_paused` 拒绝、`busy_reason` 与 `GlobalAgent` 空闲/15s 复核重排）；且 `design.md` 与 `deployment-prompt.md` §1/§3 已一致将 `poll_cursors` 与 `scope_generation` 归入 `event-inbox.sqlite3`（`EventInboxStore.commitPollBatch` 单库原子事务）。 | `closed` |
| `R1-C5` | `accepted` | `design.md`「可复用能力」「五端对齐矩阵」明确不修改 `apps/desktop/` Rust 代码，将 `Desktop (macOS)` 与 `Desktop (Windows)` 修正为 `shared`，与 M1 范围及 `scripts/check_platform_parity.py` 规则完全一致。 | `closed` |
| `R1-W1` | `accepted` | `diff -u` 核实 `prototype.html` 已移除 `网络重连中` 内联 `立即重测` 按钮、桌面/390px `.proposal-dl-row` 修正（86px / 单列堆叠消除单字折行）、兜底服务卡主视图去除内部词「大模型」；且 `design.md` 已同步补齐 `diagnosis_summary` + `change_summary` + 可选 `diff_preview` 契约字段。 | `closed` |
| `R1-W2` | `accepted` | `design.md`「契约层增量」已显式修订 `docs/specs/im/agents-nodes.md` 两条既有 Scenario 的例外边界（`origin=fault_repair` 宿主故障期鉴权例外；LLM 不可用时静音固定模板兜底卡共存边界），并新增 `docs/specs/gateway/tool-approval.md` `MODIFIED` 增量同步 `events(list\|read)` 污点锁定、派生 Worker 冻结与 `ApprovalSources` 披露审核。 | `closed` |
| `R1-W3` | `accepted` | `deployment-prompt.md` 已修正真实 IM 表名（`agent_event_sources`、`agent_event_source_status`、`event_source_proposals`、`event_source_service_cards`）、IM 侧 `event_source_poll_v1` 能力门禁、`event-sources.sqlite3` + `event-inbox.sqlite3` 双库迁列分工及基于本地部署记录与 schema/能力位的防重跳过判据。 | `closed` |
| `R1-R1~R3` | `accepted` | `design.md` 已纳入 4 个独立新增子模块拆分、`perf-1026-tool-schema-budget.test.ts` 预算约束（`M1-W2`）及 Runbook 隔离现场保活约束。 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`（真实前端折叠文案准确度提醒，不阻断）**：`prototype.html:1968` 的折叠演示区仍含静态占位词「隔离无网样本试跑通过」，而按 `design.md` 契约 `events(action="stage")` 提供的是「零生产凭据 + 隔离临时目录」受控试跑而非 OS 级网络沙箱。M1 实施 `EventSourceProposalCard` 真实文案时，请表述为「零凭据隔离样本试跑通过」，避免向用户夸大为 OS 级无网沙箱。
