# feat-1248: Nano 外部事件拓展（可控知情防风暴、宿主托管轮询与商业体验收敛）— 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围
- **公共契约层 (`packages/product-contracts/src/event-sources.ts`、`im-event-source-http.ts`、`im-chat-frames.ts`、`im-user-events.ts`、`runtime-rpc.ts`、`chat.ts`)**：定义事件源类型、配置 schema、观测状态帧、提案卡、极端兜底服务卡帧、`RuntimePort` 空闲准入语义与 HTTP 视图。当前 `localPluginConfigSchema` 仅支持常驻 `command/args/cwd`，观测状态缺少真实检查成功、覆盖进度/缺口与故障期语义；提案卡强依赖真人 `source_message_id` 且缺少“源自故障排查的同源修复更新”结构化字段。
- **Gateway 事件源与收件箱 (`packages/personal-assistant/src/event-sources.ts`、`event-source-incidents.ts`[新增]、`event-inbox.ts`、`gmail-event-source.ts`、`global-agent.ts`、`runtime-assembly.ts`)**：
  - `ManagedEventSources.updateAlertState` (`event-sources.ts:747`) 将动态 `report.code` 拼入 `alertKey`，遇 `running` 即清空去重键、无 per-source 冷却或熔断；`retry()` (`event-sources.ts:314`) 直接删除 `alert_state` 行。
  - `GlobalAgent.wakeEventSourceDiagnostics` (`global-agent.ts:239-288`) 以 `mode: 'followup'` 无条件塞入运行时队列并立即 `ackFailureAlerts`，源恢复后无法撤销已入队旧诊断；`GlobalAgent.busy` (`global-agent.ts:388`) 将 `pendingFailureAlerts` 计入安全更新阻塞；`events(action="sources")` (`global-agent.ts:1763-1770`) 不支持按 `source_id` 精确过滤。
  - `EventInboxStore` (`event-inbox.ts:92-125,172-184`，`event-inbox.sqlite3`) 与 `ManagedEventSources`（`event-sources.sqlite3`）分库存储，且唤醒水位 `event_wakes` 仅为全 Agent 单一整数水位，唯一键未隔离切换账号/目标后的作用域代际。
- **节点插件宿主 (`apps/node/src/event-plugin-host.ts`、`event-plugin-poll.ts`[新增]、`event-plugin-artifacts.ts`[新增]、`channel-host.ts`、`main.ts`)**：`LocalEventPluginRuntime` 仅支持常驻 NDJSON 子进程，3s 存活计时或任意 `heartbeat`/首条事件即晋升 `running`；协议 `error` 帧零宽限直接上报 `error`；崩溃退避 `2/5/15/60s` 永久无限重启；速率限制只限 `event` 帧未覆盖 `error`/`heartbeat`/非法行；`callbacks.emit` 返回 `Promise<void>`，无法向驱动透回真实落箱结果。
- **三类主引擎与安全门禁 (`packages/dsh-integration/src/index.ts`、`global-mode.ts`、`policy/approval.ts`、`policy/sources.ts`、`interrupted-work.ts`；`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`prompt-builder.ts`、`mcp/host-gateway.ts`、`mcp/security-gate.ts`)**：
  - DSH `index.ts:2434` 与 CLI `cli-main-runtime.ts:1716` 的 `onlyIfIdle` 均未检查 60s 内临近到期 `schedule` 及 LLM 健康可用性，且 CLI `onlyIfIdle` 未检查 `queuedInputs.length > 0` 与 `degraded_paused`；
  - DSH `global-mode.ts:324-340` 与 `policy/approval.ts:190-198` 存在双层拦截，且仅依据 `user/message` 判定外部污点；CLI `host-gateway.ts:914-926` 仅对 `inbox`/`read_messages` 采集来源，普通轮或定时汇总轮主动调用 `events(action="read")` 读到恶意正文时未在运行时锁定本轮污点。
- **IM 服务端与多端 UI (`apps/im-server/src/event-sources.ts`、`event-source-proposals.ts`、`event-source-service-cards.ts`[新增]、`event-delivery.ts`、`gateway.ts`、`gateway-registration.ts`、`messaging.ts`、`db.ts`；`src/IM/frontend/src/features/settings/agents/agent-event-sources-panel.tsx`、`src/IM/frontend/src/features/chat/components/event-source-proposal-card.tsx`；`src/IM/ios/NanoIM/Features/Agents/AgentEventSourcesView.swift`)**：
  - `event-source-proposals.ts:438-487` 先执行 `sources.create`/变更，再另写提案卡终态，并发或中断可建出重复源；`apps/im-server/src/event-sources.ts:1082-1095` 仅在 `incarnation` 相等时比较 `status_sequence`，同版节点重启后延迟到达的旧实例绿帧可覆盖新实例红错；
  - Web 设置页每行并排 4 颗强按钮（含满屏红色「删除」）、添加弹窗直出 `command/args/cwd/KEY=VALUE` 技术表单、确认卡主视图暴露命令行参数且无非挤动浮层反馈。
- **随包内置 Skill 与离线评测 (`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`、`nanoassistant-docs/`、`evals/pa-eval-rig.ts`)**：现行 Skill 指导把常驻脚本写入用户代码仓 `./event-plugins/`；`evals/pa-eval-rig.ts:781-790` 使用空壳假对象。

### 既有约束
- **分层与依赖红线 (`SPEC.md` / `AGENTS.md`)**：`apps/node` 仅通过 `@nano/dsh-integration/client` 与 `@nano/cli-runtime` 管理主引擎；PA / Channels / IM 严禁 import DSH；IM/Channels 不依赖 PA；不新增内核 HTTP 服务，跨机复用 `/im/ws/gateway` 长连接。
- **源码体量与工具预算门禁**：`scripts/check_source_size.py` 对基线 `<= 800` 行的生产源码实施超 800 行硬阻断（当前 `packages/personal-assistant/src/event-sources.ts` 已 734 行、`apps/im-server/src/event-source-proposals.ts` 549 行、`apps/node/src/event-plugin-host.ts` 418 行），因此必须将故障期状态机（`event-source-incidents.ts`）、单次 `poll` 执行器（`event-plugin-poll.ts`）、受管包仓库与暂存试跑（`event-plugin-artifacts.ts`）、极端兜底服务卡服务（`event-source-service-cards.ts`）拆为独立内聚模块；同时遵守 `packages/dsh-integration/tests/perf-1026-tool-schema-budget.test.ts` 对 `events`（`<= 900` 字符）与 `propose_event_source`（`<= 1500` 字符）的精简描述预算（必要时同步合理调整并说明依据）。
- **安全与隐私底线**：仅 `global` 模式 Agent（PA 与全局数字员工）支持外部事件源；外部事件正文与故障错误摘要恒为不可信数据，永不获得真人授权或借 `unattendedFallback === 'allow'` 越权；任何脚本变更绝不静默替换生产代码，必须经主人亲手点击确认卡才生效；敏感凭据仅在节点内存解密，永不进聊天、提案或明文配置；Crewden 站内相对链接仅限主人原生私聊。
- **商业产品品味红线 (`docs/product/web-im-principles.md` / `docs/development/frontend-experience-cases.md`)**：概念极简、默认即最优、防风暴不让 Agent 失明、列表操作权重克制、删冗余不删决策信息、期望状态与真实运行状态分离、瞬时反馈零位移。

### 可复用能力
- **用**：`EventSourceManifest` 非对称密文信封同步与离线自治缓存、`EventInboxStore` 与聊天/`schedule`/`heartbeat`/`proactive` 正交架构、`EventSourceProposal` 宿主受控私聊确认卡机制、`/im/ws/gateway` 能力协商（复刻 `pa_deletion_v1` 模式）与状态/回执帧通路、DSH 公开 `agent.inbox.remove()`（已在 `packages/dsh-integration/src/index.ts` 使用）、`assemblePersonalAssistantRuntime` 生产/评测统一装配入口。
- **改**：`ManagedEventSources`（联合新建 `event-source-incidents.ts` 承载单源持久化故障期 + 宿主挡抖动/已批准版本回退 + 单槽空闲限 1 次 Agent 知情唤醒 + 大模型不可用时宿主兜底服务卡意图）、`LocalEventPluginRuntime`（联合 `event-plugin-poll.ts` 与 `event-plugin-artifacts.ts` 新增单次 `poll`、不可变摘要包与 `events(action="stage")`）、`EventInboxStore`（同库承载 `poll_cursors` 与 `scope_generation` 实现“事件落箱 + 游标提交”单库原子事务）、`event-source-proposals.ts`（单事务 CAS + 同源修复强校验 + 节点能力位校验）、`agent-event-sources-panel.tsx` / `event-source-proposal-card.tsx` / `AgentEventSourcesView.swift`、DSH/CLI 空闲准入与安全门禁、`nano-event-source-development` Skill 与 `evals/pa-eval-rig.ts`。
- **不用**：不引入通用抓数 DSL，不用独立定时模型轮询替代零 token 探测，不新增第二套事件/告警中心服务，绝不允许故障轮静默修改生产脚本，不修改 `apps/desktop/` Rust 宿主代码（桌面端通过共享前端及既有 IM `notification_hint` / 外链 OAuth 宿主能力承载）。

### 相关历史
- **feat-1169**：建立了多实例外部事件源基础设施、Gmail 官方驱动、Webhook 令牌与对话确认卡。
- **PR #958**：引入事件源故障直投唤醒 Agent 自查，但因动态 `report.code` 去重、忙时无界 `followup` 排队、恢复无法撤队列与脚本放代码仓问题，引发 2026-12-27 44 轮僵尸告警风暴与 `MODULE_NOT_FOUND` 故障，直接催生本次架构与产品重构。

---

## 架构总览

本方案以**「宿主挡抖动与托底、真故障单槽限 1 次 Agent 知情唤醒、同源修复直发确认卡一键批准、默认托管单次 `poll` + 不可变受管包」**为核心：宿主负责全部基础设施可靠性与防风暴，确认真坏时把知情权和自主决策权交还给 Agent（绕开 / 人话告知 / 备好同源修复确认卡），生产代码切换仍由主人一键把关，大模型本身不可用时由宿主设置页与静音兜底服务卡托底。

```mermaid
graph TD
    subgraph Client["五端客户端 (Web / Desktop macOS & Win 共享前端 / iOS 原生)"]
        ChatUI["1:1 私聊: 确认卡 / 同源修复确认卡 / 静音兜底服务卡"]
        SettingsUI["自动化 → 事件触发降噪列表 & 诚实覆盖进度"]
    end

    subgraph IM["apps/im-server (控制面)"]
        CapGate["节点能力门禁 (event_source_poll_v1)"]
        ProposalSvc["EventSourceProposals 单事务 CAS + 同源修复白名单强校验"]
        SourceSvc["EventSourceService 观测投影 & 跨启动 observed_seq 裁旧"]
        FallbackCardSvc["EventSourceServiceCards 静音兜底卡 Upsert (不入 Agent Inbox)"]
    end

    subgraph Node["apps/node + packages/personal-assistant (执行面)"]
        MES["ManagedEventSources + event-source-incidents 故障期状态机与单槽队"]
        PluginHost["LocalEventPluginRuntime + event-plugin-poll + event-plugin-artifacts"]
        Inbox["EventInboxStore (event-inbox.sqlite3: external_events + poll_cursors 同库事务)"]
        Global["GlobalAgent: 空闲/无60s定时/LLM在线单槽派发 + events(sources/stage/read/ack)"]
    end

    subgraph Runtimes["三类主引擎 (DSH / Codex CLI / Antigravity CLI)"]
        Gate["统一门禁: onlyIfIdle(60s schedule+LLM) + events.read 污点 + 受信任同源修复窄放行"]
        MainLoop["主会话 (1 次知情分析: 绕开 / 告知主人 / 发同源修复卡)"]
    end

    ChatUI --> ProposalSvc
    SettingsUI --> SourceSvc
    ProposalSvc --> CapGate
    ProposalSvc --> SourceSvc
    SourceSvc <-->|"/im/ws/gateway 密文清单 & 状态/兜底卡"| MES
    MES -->|"仅 LLM 不可用/诊断轮失败超宽限"| FallbackCardSvc
    FallbackCardSvc -->|"静音写入可读私聊史, 不入 Agent Inbox"| ChatUI
    MES --> PluginHost
    PluginHost -->|"单库原子提交事件 + cursor + 覆盖证据"| Inbox
    Inbox -->|"业务 immediate_wake (按源配额)"| Global
    MES -->|"确认真故障: 每故障期最多 1 次空闲单槽通知"| Global
    Global --> Gate
    Gate --> MainLoop
```

> **Before → After**：现状由节点将每次报错无条件 `followup` 塞入主会话队列、依赖旧节点行为且把脚本放在用户代码仓；改造后由 IM 侧凭 `event_source_poll_v1` 能力位保护旧节点、节点侧单库原子提交事件与游标、先挡瞬态抖动再以跨引擎统一空闲准入至多通知 Agent 1 次（合并多源、派前复核、恢复即撤），Agent 自主决定绕开、告知主人或发出经宿主受信任上下文签发的「同源修复更新确认卡」由主人一键批准，彻底消除 44 轮风暴的同时绝不让 Agent 失明。

---

## 关键决策

### 决策 1：采用「宿主挡抖动 + 跨引擎统一空闲单槽限 1 次 Agent 知情唤醒 + LLM 不可用静音兜底服务卡」
- **理由**：
  1. **先挡假故障**：断网、代理波动、休眠恢复宽限（60s）、429/5xx 全部由节点静默指数退避（`15s→30s→60s→5m→15m`），**0 模型唤醒、0 主人打扰**；仅当主机在线且持续失败满 15 分钟，或发生确定性崩坏（缺文件/摘要不符/语法错/10 分钟内 3 次秒崩/官方授权失效），先自动尝试回退已批准可用旧版 1 次（若适用），仍坏才判定为**确认故障**并熔断停跑。
  2. **每起故障期至多唤醒 Agent 1 次（严格单槽、恢复即撤、不进 `GlobalAgent.busy`）**：`event-sources.sqlite3` 通过 `event-source-incidents.ts` 为每 `(agent_id, source_id)` 持久维护 1 个当前故障期（`incident_id`、起点、原因类别、`agent_notified_at`、`fallback_card_sent_at`，跨重启不重置）。不按动态 `report.code` 建键，不因 3s 存活/心跳/手动 `retry` 清空；跨源并发故障合并为 1 条结构化通知。
  3. **三引擎统一空闲准入 + 临近 60s 定时让行 + 退回重排 + 派前复核**：
     - 扩展 `RuntimePort.submit` 对 `{ channel: 'event-source-diagnostic', onlyIfIdle: true }` 的统一契约：
       - **DSH (`packages/dsh-integration/src/index.ts`)**：要求 `agent.status === 'idle' && nextTurn.length === 0 && nextStep.length === 0`，同时检查 `this.cron` 无已到期或未来 **60 秒内**到期的安排（否则返回 `{ accepted: false, busy: true, busy_reason: 'schedule_imminent' }`），并检查最近 LLM 健康状态可用（否则返回 `busy_reason: 'llm_unavailable'`）；
       - **CLI (`packages/cli-runtime/src/runtime/cli-main-runtime.ts`)**：要求 `slot.state === 'idle' && slot.queuedInputs.length === 0`（显式拒绝 `degraded_paused` / `cli_auth_required` / `cli_rate_limited`，返回 `busy_reason: 'llm_unavailable'`），同时检查 `hostScheduler` 无已到期或未来 **60 秒内**到期的安排（返回 `busy_reason: 'schedule_imminent'`）；
     - **`GlobalAgent` 重排与派前复核**：提交前确保携带 `incident_id` 的 `event_source.status` 已 flush 至 IM；若 `session.submit` 返回 `busy: true`，**绝不入队 `followup`/`queuedInputs` 且不标记已通知**，由 `GlobalAgent` 在收到 `session.status: 'idle'` 回调及每 15s 轻量轮询中复核源仍处于确认故障态后再尝试派发（等待期间若源恢复则直接撤销=0 唤醒）。
     - 故障单槽绝不计入 `GlobalAgent.busy`，不阻塞节点安全更新。
  4. **极端兜底（全程静音、绝不弹桌面/iOS 系统通知）**：当确认故障进入待通知态后，若连续 **5 分钟**（可配置，测试可用可控时钟加速）因 `llm_unavailable` 无法派发，或该唯一 1 次知情通知轮因模型报错/超时未能送出有效处理结果，宿主通过 `event_source.service_card.upsert` 向主人 1:1 私聊补留 1 张**静音未读**兜底服务卡（`notification_hint: { eligible: false, is_muted: true }`，不入 Agent Inbox，保留可读私聊史，恢复时原位更新不新增未读）。

### 决策 2：故障知情轮窄放行「同源原地更新确认卡」（宿主受信任轮次绑定溯源 + 6 条不可绕过机检不变量）
- **理由**：解决“既防外部报错文本诱导篡改、又不让主人多打一轮字”的矛盾。
- **完整受信任溯源与 6 条硬约束**（在 DSH `policy/approval.ts` + `global-mode.ts`、CLI `mcp/security-gate.ts` + `host-gateway.ts`、`GlobalAgent` 与 IM `event-source-proposals.ts` 四层强制执行）：
  1. **宿主轮次绑定（绝不信任模型自报 `origin` / `fault_incident_id`）**：派发故障知情轮时，宿主经 `session.submit` 的受信任 `source` 元数据写入 `faultContext: { incidentBySource: Record<string, string> }`（映射当前故障源 `source_id -> active incident_id`）。模型调用 `propose_event_source` 时，仅当当前轮次存在受信任 `faultContext`、目标 `target_source_id` 命中 `faultContext.incidentBySource` 且 `action === 'update'` 时，宿主才将帧标记为 `origin: 'fault_repair'` 并绑定宿主持有的 `fault_incident_id`（免除真人 `source_message_id`）；非故障轮或故障恢复后模型伪造 `fault_incident_id` 一律按无权限/缺少真人消息拒绝；
  2. **读过外部正文立即撤销窄放行**：若模型在故障知情轮内额外调用 `events(action="list"|"read")` 且返回了非空外部事件数据，运行时立即标记 `externalEventTainted = true` 并**撤销本轮 `fault_repair` 窄放行**，杜绝外部事件正文借故障轮缝隙诱导改脚本；
  3. **`local_plugin` 严格机检不变量（防扩权/防换命令）**：`origin === 'fault_repair'` 时，宿主与 IM 服务端强制校验：① `source_type` 不可变；② `secret_mode` 强制 `'keep'`（零凭据增改）；③ 禁止修改 `cwd`、`scope_generation` 与任意非受管命令；④ `local_plugin` 仅允许替换为经 `events(action="stage")` 生成的受管不可变包（合法 `artifact_ref` + 64 位 SHA-256 `artifact_digest` + 受控解释器 `node`/`python3` 运行受管入口），绝不允许改写为任意 shell 命令或扩大外部访问范围；⑤ 必须携带非空 `diagnosis_summary`（哪里写错了，≤ 240 字）与 `change_summary`（本次改了什么，≤ 300 字），可选有界纯文本 `diff_preview`（≤ 2000 字符，严禁凭据）；
  4. **IM 服务端活跃故障期 + 唯一发卡校验**：IM 单事务核验 `agent_event_source_status.incident_id === fault_incident_id` 且处于故障态，并校验 `(agent_id, target_source_id, fault_incident_id)` 尚未创建过修复卡（同 `request_key` 幂等重放除外），每事故严格限 1 张；
  5. **其余动作继续 100% fail-closed**：故障轮内继续拦截 `create`/`disable`/`delete`、跨源 `update`、`external_credential`、`dynamic_mcp` 写操作、`computer_use` 及非主人外发（仍忽略 `unattendedFallback === 'allow'`）；
  6. **绝不静默生效**：必须由真人主人在 1:1 私聊亲手点击「确认更新」（IM 单事务 CAS）才提升 `source_revision` 原子切换。

### 决策 3：沿用单一 `local_plugin` 类型 + 默认托管单次 `poll` + Agent Home 不可变内容摘要包 + IM 侧能力协商门禁
- **理由**：
  1. 在 `LocalPluginEventSourceConfig` 上扩展可选 `poll_interval_seconds`（`15..3600`）、`artifact_ref`、`artifact_digest`、`scope_generation`，零新增顶层类型，脚本从千行常驻 daemon 收敛为 20–50 行单次检查脚本。
  2. 脚本彻底迁出用户 Git 仓库：经 `events(action="stage")` 存入节点私有暂存区 `~/.nanoassistant/agents/<agent_id>/event-plugins/.staging/<stage_id>/` 完成零生产凭据隔离试跑，主人确认后才按 SHA-256 摘要晋升写入不可变仓库 `~/.nanoassistant/agents/<agent_id>/event-plugins/<artifact_digest>/`（与可清理 `stateDir` 物理分离），每次执行校验文件摘要且拒绝路径逃逸与符号链接。
  3. **IM 侧能力协商保护存量旧节点（复用 `pa_deletion_v1` 模式）**：已部署的旧节点无法凭空返回新错误码；因此由新版节点在 `node.register.capabilities` 上报 `event_source_poll_v1: true`，由 **IM 服务端**在创建/更新/确认含 `poll_interval_seconds` 或 `artifact_digest` 的源以及 `reconcile` 下发清单时校验该能力位——未声明 `event_source_poll_v1` 的旧节点在 IM 侧即被拦截（返回 `409 unsupported_poll_artifact`）且不下发受管 `poll` 项，彻底杜绝旧节点静默按常驻 `stream` 误拉起。

### 决策 4：「存活 / 检查成功 / 覆盖无漏」解耦 + 单库事务「先落箱、后提交游标」 + 跨启动单调序号 + 单事务确认 + `events(read)` 污点闭环
- **理由**：
  1. 废除 `3s` 存活或 `heartbeat` 转绿；`poll` 在同一个 **`event-inbox.sqlite3`** WAL 事务中通过 `EventInboxStore.commitPollBatch(...)` 原子提交“全部新事件幂等入箱（含 `scope_generation` 隔离）+ 更新 `poll_cursors` + 写入覆盖证据”，并将逐条真实落箱回执（`inbox | woken | deduped`）透回驱动；缺 `checkpoint`、非零退出或任一条落箱失败绝不推进游标，同 `source_revision / incarnation / spawn_generation` 失效时丢弃陈旧提交。
  2. 节点在 `event-sources.sqlite3` 持久化跨重启单调递增的 `observed_seq`，IM 在 `apps/im-server/src/event-sources.ts` 中对同 `observed_revision` 直接按 `observed_seq` 裁旧（不再仅限同 `incarnation`），根治同版重启旧绿帧盖新红错。
  3. 提案确认在 IM 单事务内以 `WHERE proposal_id=? AND status='pending'` CAS 原子完成终态锁定与唯一源变更，消除并发双源。
  4. 按源限并发合批业务唤醒（单源 1 在途 + 1 待合批、每源 5 分钟至多 3 次 / 每 Agent 15 次、轮转防健康源饿死、切换账号/目标递增 `scope_generation`）。
  5. 三引擎（DSH `policy/approval.ts` + `policy/sources.ts`、CLI `mcp/host-gateway.ts` + `security-gate.ts`）在 `events(action="list"|"read")` 返回非空外部事件数据时，返回模型前立即锁定本轮（及派生 Worker 与 PA 外发披露审核 `ApprovalSources`）外部污点，下一独立真人新轮次自动清零；`events(action="sources")` 仅返回宿主健康摘要，不触发外部污点。

### 决策 5：商业界面去技术化与单 Milestone 一把打通（首次本机脚本确认留 Web/Desktop）
- **理由**：同步交付设置页降噪（单 Switch + `···` 菜单、4+1 诚实健康态与覆盖进度/缺口、仅需人工介入条目原地单主按钮、`网络重连中` 不放内联按钮、0px 位移浮层 Toast、添加弹窗人话引导并折叠高级脚本表单）、普通与同源修复确认卡（明确展示 `diagnosis_summary`「哪里写错了」+ `change_summary`「本次改了什么」+ 折叠 `diff_preview` 与 390px 堆叠排版）及静音兜底服务卡（零内部术语「大模型」）；单 `M1` 一把闭环交付；Desktop（macOS / Windows）通过共享前端承载不改 Rust 宿主，iOS 原生单栏同步 4+1 状态/进度/降噪/服务卡与确认卡只读/取消。

---

## 接口与数据流

### 核心契约增量 (`packages/product-contracts/src/event-sources.ts`、`im-chat-frames.ts`、`im-user-events.ts`、`runtime-rpc.ts`、`chat.ts`)
- **`LocalPluginEventSourceConfig`（向后兼容）**：
  - 新增可选 `poll_interval_seconds?: number`（整数 `15..3600`；存在即启用托管单次 `poll`，缺省保持常驻 `stream`）；
  - 新增可选 `artifact_ref?: string`、`artifact_digest?: string`（64 位小写 hex SHA-256）、`entry_filename?: string`、`runtime?: 'node' | 'python3'`；
  - 新增可选 `scope_generation?: number`（正整数，默认 `1`，切换绑定账号或监控目标时递增）。
- **`events(action="stage")` 工具契约（Node/PA 根会话专属，仅 `global` 模式 root agent）**：
  - 入参：`{ action: 'stage', script_content: string (<= 64 KiB), entry_filename?: string (安全基名, 禁路径分隔符与 '..'), runtime?: 'node' | 'python3', poll_interval_seconds?: number (15..3600), sample_cursor?: string | null, sample_env?: Record<string, string> (拒绝 TOKEN/SECRET/KEY/PASSWORD/AUTH/COOKIE 等敏感键名) }`；
  - 执行隔离：写入 `~/.nanoassistant/agents/<agent_id>/event-plugins/.staging/<stage_id>/`（24h TTL 自动 GC），计算整包 SHA-256 `artifact_digest`；以最小白名单环境（**零生产凭据、零 `~/.nanoassistant` 密钥、隔离临时 `NANO_EVENT_STATE_DIR`、通过代理环境变量/隔离标志禁用生产凭据注入**）执行单次 10s 超时、单行 ≤ 64 KiB、总输出 ≤ 2 MiB、≤ 500 帧的 `poll` 协议校验（验证合法 NDJSON `event` + 末尾 `checkpoint` 且 exit 0）；
  - 返回：`{ ok: boolean, artifact_ref: string, artifact_digest: string, runtime: 'node' | 'python3', entry_filename: string, poll_interval_seconds: number, dry_run_ok: boolean, sample_events: { external_event_id: string; delivery: EventDeliveryMode; title: string; summary?: string }[], next_cursor: string | null, coverage_complete: boolean, error?: string }`。
- **`EventSourceProposalCreateFrame` / `ChatEventSourceProposal`**：
  - `source_message_id?: string | null`（`origin === 'owner_request'` 时必填；`origin === 'fault_repair'` 时可省略，改由宿主故障期鉴权）；
  - 新增可选 `origin?: 'owner_request' | 'fault_repair'`、`fault_incident_id?: string | null`、`diagnosis_summary?: string | null`（≤ 240 字，渲染为「哪里写错了」）、`change_summary?: string | null`（≤ 300 字，渲染为「本次改了什么」）、`diff_preview?: string | null`（≤ 2000 字符纯文本，渲染于折叠区）、`artifact_digest?: string | null`。
- **`EventSourceStatusFrame` / `EventSourceView.observed`**：
  - 保留既有 `runtime_state` 基础枚举，新增：`observed_seq: number`（跨重启单调序号）、`health_phase: 'healthy' | 'reconnecting' | 'auth_expired' | 'paused_error' | 'disabled' | 'starting'`、`last_success_at?: string | null`、`covered_through?: string | null`、`coverage_gap?: { from: string; to: string; reason: string } | null`、`incident_id?: string | null`、`next_probe_at?: string | null`、`agent_notified_at?: string | null`。
- **节点能力协商 (`node.register.capabilities`)**：
  - 新增可选布尔能力位 `event_source_poll_v1?: boolean`；IM 在创建/更新/确认及下发含 `poll_interval_seconds` 或 `artifact_digest` 的清单前核验该位，缺失即拒绝返回 `unsupported_poll_artifact`。
- **极端兜底服务卡帧与投影 (`im-chat-frames.ts` + `im-user-events.ts` + `chat.ts`)**：
  - `gatewayInputs`: `'event_source.service_card.upsert'`，载荷严格限定宿主枚举：`{ agent_id, source_id, card_key, incident_id, display_name, source_type, health_phase: 'auth_expired' | 'paused_error' | 'healthy', reason_code: 'llm_unavailable' | 'diagnostic_timeout' | 'auth_expired' | 'script_crashed' | 'upstream_unreachable' | 'recovered', last_success_at?: string | null, gap_from?: string | null, gap_to?: string | null, settings_path: string }`；
  - `gatewayResults`: `'event_source.service_card.upsert.result'`：`{ ok: true, card_id: string, message_id: string, conversation_id: string, created: boolean }`；
  - IM 持久化与推送：新建 `event_source_service_cards` 表（唯一键 `(agent_id, card_key)`），首次插入向主人 1:1 私聊写入 1 条 `sender_type = 'system'` 消息（挂 `ChatMessage.event_source_service_card` 投影），**不进入 Agent Inbox 中继**（仅保留于可读私聊历史），推送 `notification_hint: { eligible: false, is_muted: true }`（静音未读，不弹系统通知）；后续更新（含恢复）原位更新该表与消息内容并通过 `/im/ws/user` 广播 `event_source.service_card.updated` + `message.completed`（不新增消息、不递增未读、不弹通知）。
- **`RuntimePort.submit` 扩展 (`packages/product-contracts/src/runtime-rpc.ts`)**：
  - `source` 扩展可选受信任字段 `faultContext?: { incidentBySource: Record<string, string> }`；
  - 返回值扩展可选 `busy_reason?: 'running' | 'queued' | 'schedule_imminent' | 'llm_unavailable'`，供 `GlobalAgent` 区分普通忙等待重排与 `llm_unavailable` 兜底服务卡计时。
- **`poll` 单次执行器进程协议**：
  - `stdin` 传入 `{"cursor": <string|null>, "deadline_ms": 30000, "source_id": "...", "scope_generation": 1}`；环境变量仅最小白名单 + 源加密凭据 + `NANO_EVENT_STATE_DIR`；
  - `stdout` 输出 0～N 条 `{"type":"event",...}` NDJSON（≤ 64 KiB/行、单次总输出 ≤ 2 MiB、≤ 500 帧），末尾必须输出 `{"type":"checkpoint","cursor":"...","coverage_complete":true|false}` 后 exit 0。缺 `checkpoint`、非零退出或任一条 `event` 落箱失败均不推进 `event-inbox.sqlite3` 中的 `poll_cursors`。

### 主流程时序图（挡抖动 → 确认真故障限 1 次知情唤醒 → 同源修复卡一键更新）

```mermaid
sequenceDiagram
    participant Owner as 主人 (Web/Desktop/iOS)
    participant IM as IM Server
    participant Node as Node (ManagedEventSources + PluginHost + EventInboxStore)
    participant Agent as 主会话 (DSH / Codex / Antigravity)

    Note over Node: 1. 瞬态抖动期 (断网 / 429 / 休眠)
    Node->>Node: 指数退避重连 (0 Agent 唤醒, 0 主人打扰)
    Node->>IM: event_source.status (health_phase=reconnecting, observed_seq++)

    Note over Node,Agent: 2. 确认真故障 (脚本崩溃 / 授权失效 / 主机在线连续失败满15m)
    Node->>Node: 停跑熔断 + 尝试回退已批准旧版1次(若适用); 仍坏记持久化 fault_period(incident_id)
    Node->>IM: flush event_source.status (incident_id, health_phase=paused_error/auth_expired)
    Node->>Agent: RuntimePort.submit(onlyIfIdle=true, faultContext={source_id->incident_id})
    Note over Node,Agent: 仅空闲 + 无60s内到期schedule + LLM在线时接纳; 等待期恢复直接撤销
    Agent->>Node: events(action="sources", source_id=...)
    Node-->>Agent: 只读实况 (health_phase, last_success_at, gap, sanitized_error)

    alt 路径 A: 上游挂了 / 授权过期 / 业务绕开
        Agent->>Owner: 1:1 私聊人话告知 (原因、缺口时段、绕开建议 + 设置页链接)
    else 路径 B: 脚本写错 → 同源原地修复
        Agent->>Node: events(action="stage", script_content, runtime, sample_cursor) [零生产凭据]
        Node-->>Agent: { artifact_ref, artifact_digest, dry_run_ok, sample_events }
        Agent->>IM: propose_event_source(action="update", target_source_id, diagnosis_summary, change_summary, diff_preview, draft)
        Note over Node,IM: 宿主注入 origin=fault_repair + fault_incident_id; IM 强校验同源/活跃故障期/未扩权/限1张
        IM-->>Owner: 1:1 私聊「同源修复更新确认卡」(源自故障排查 + 哪里写错了 + 本次改了什么)
        Owner->>IM: 一键点击「确认更新」
        IM->>IM: 单事务 CAS 终态 + 核验 event_source_poll_v1 + 升 source_revision
        IM->>Node: 密文 manifest 调和 (新 artifact_digest)
        Node->>Node: 校验摘要晋升受管包 → 首次真实 poll 落箱提交 cursor 后转 Healthy
    else 极端兜底: LLM 连续5分钟不可用或唯一知情轮失败
        Node->>IM: event_source.service_card.upsert (仅宿主枚举字段, 静音不弹窗)
        IM-->>Owner: 1:1 私聊静音未读兜底卡 (不入 Agent Inbox; 恢复原位更新不加未读)
    end
```

### 宿主单源故障期状态机

```mermaid
stateDiagram-v2
    [*] --> Starting: 启用 / 重启
    Starting --> Healthy: 首次真实检查提交成功
    Starting --> Reconnecting: 瞬态网络/429/5xx 或休眠恢复宽限
    Starting --> AuthExpired: 官方驱动返回授权撤销/失效
    Starting --> PausedError: 确定性缺包/摘要不符/语法错/10分钟内3次秒崩

    Healthy --> Reconnecting: 瞬态失败 (静默退避, 0唤醒)
    Healthy --> AuthExpired: 授权失效 (即停轮询 → 单槽限1次知情唤醒)
    Healthy --> PausedError: 确定性崩坏 (回退已批准旧版1次仍败 → 熔断 + 单槽限1次知情唤醒)

    Reconnecting --> Healthy: 真实检查提交成功 (撤销未派发通知; 连续2次正常重武装告警)
    Reconnecting --> PausedError: 主机在线连续失败满15m 或 演变为确定性崩坏 (熔断 + 单槽限1次知情唤醒)
    Reconnecting --> AuthExpired: 授权失效

    AuthExpired --> Starting: 主人重新授权 (新 secret_revision)
    PausedError --> Starting: 主人一键确认更新卡(新 source_revision) 或 手动重试(仅探1次)

    Healthy --> Disabled: 主人停用 / Agent 停用
    Reconnecting --> Disabled: 主人停用 / Agent 停用
    AuthExpired --> Disabled: 主人停用 / Agent 停用
    PausedError --> Disabled: 主人停用 / Agent 停用
    Disabled --> Starting: 重新启用 (不补跑停用期)
```

> 状态迁移铁律：① `Starting`、普通 `heartbeat` 或进程存活时长永不晋升 `Healthy`；② 故障期预算与 `agent_notified_at` 持久化于 `event-sources.sqlite3`，不因动态 `report.code`、进程重启或手动 `retry` 清零；③ 停用、删除、撤权或升级 `source_revision` 立即撤销未派发知情槽；④ 待派发/已通知故障状态绝不进入 `GlobalAgent.busy`。

### Model Context 影响分析（覆盖三类主引擎）

- **Consumer**：DSH Global/PA 主会话、Codex CLI 主会话、Antigravity CLI 主会话、DSH 审批分类器（`policy/approval.ts`、`policy/sources.ts`）与 PA 外发披露审核、CLI 宿主安全门禁（`mcp/security-gate.ts`、`host-gateway.ts`）、以及主会话派生的子执行 Worker。`single_thread` Agent 不可发现、不可调用；普通子 Worker 不继承事件源管理工具。
- **Context Lifecycle**：
  - **受控单槽知情通知**：Gateway 侧每 `(agent_id, source_id)` 至多保留 1 个待派发槽位（多源并发合并为 1 条摘要），经统一 `RuntimePort.submit(onlyIfIdle=true, faultContext)` 仅在主会话空闲、无 60s 内到期 `schedule` 且 LLM 可用时提交；`busy` 时保留槽并在 `session.status: 'idle'` / 15s 检查时复核重排；若等待期间源已恢复直接撤销。运行时确认持久接纳后记录 `agent_notified_at` 锁定本故障期。
  - **精准只读回查**：扩展 `events(action="sources", source_id?: string)`，默认返回有界摘要列表，传 `source_id` 返回单源实况（`health_phase`、`last_success_at`、`covered_through`、`coverage_gap`、`incident_id`、`artifact_digest`、`settings_url`），绝不返回原始 stderr 长堆栈或任何凭据。
  - **主动拉取污点闭环 + 受信任故障轮窄放行**：
    - 任何轮次调用 `events(action="list"|"read")` 返回非空外部事件数据时，返回模型前立即锁定本轮（含派生 Worker 与 PA 外发披露审核 `ApprovalSources`）外部污点态（fail-closed，阻断全部提案含 `fault_repair`、凭据、电脑操作、未授权外发；下一独立真人轮自动清除）；
    - 在受信任 `event-source-diagnostic` 故障知情轮中（且未调用 `events(list|read)` 染污），错误摘要标记为不可信诊断数据，继续 fail-closed 拦截 `create`/`disable`/`delete`/跨源修改/`external_credential`/`dynamic_mcp` 写操作/`computer_use`/非主人外发，**仅**对命中宿主 `faultContext` 的同源原地脚本修复放行 `events(action="stage")` 与 `propose_event_source(action="update")`（至多 1 张，经 `global-mode.ts`、`policy/approval.ts`、`security-gate.ts`、`GlobalAgent` 与 IM 服务端四层校验）。
- **模型可见 Before → After**：

| 场景 | Before（现状） | After（目标） |
|---|---|---|
| 断网 1.5h + 错码交替 44 次 | 断网期 8 轮 10 分钟超时 + 恢复后 33 轮僵尸空跑，拖慢 `20:00` 汇总 27 分钟 | 断网期宿主静默退避（**0 模型请求**），`20:00` 汇总准点执行；恢复后自动撤销待派发槽（**0 轮僵尸诊断**） |
| 脚本写错导致确定性崩溃（主机在线） | 无限重启反复报警或不知所措 | 宿主停跑熔断，空闲且无临近定时时仅发 **1 次**紧凑知情通知（宿主受信任绑定 `faultContext`）→ Agent 查 `events(sources)` 定位 bug → `events(stage)` 零凭据样本试跑 → 直发 **1 张「同源修复更新确认卡」**到主人私聊（含 `diagnosis_summary` + `change_summary` + `diff_preview`）；主人一键确认即生效 |
| 上游挂了 / 授权过期（主机在线） | 反复刷屏或干等 | 空闲时仅发 **1 次**知情通知 → Agent 查清缺口，在主人 1:1 私聊发 1 条人话说明与绕开建议（附设置页链接），后续汇总时主动用在线工具补查兜底 |
| 定时汇总轮 `events(action="read")` 读入恶意外部正文 | 未锁定本轮污点，存在越权提案/放行风险 | 返回正文前锁定三引擎本轮（含派生 Worker 与 `ApprovalSources`）外部污点，恶意诱导提案（含假冒修复卡）/外发/凭据操作 100% 拦截 |

- **Interactions**：同步更新 DSH `global-mode.ts` / `policy/approval.ts` / `policy/sources.ts`、CLI `prompt-builder.ts` / `host-gateway.ts` / `security-gate.ts` 与随包 Skill `nano-event-source-development`，并在升级恢复入口使用公开 `agent.inbox.remove()` 按 `channel === 'event-source-diagnostic'` 过滤旧版历史堆积诊断且无损保留同批真人与业务消息（`interrupted-work.ts` 不自动续跑纯诊断中断）。
- **Validation**：三类主引擎（DSH / Codex CLI / Antigravity CLI）独立实测真实出站 LLM 请求原件与安全门禁裁决（含断网 0 唤醒、真故障 1 次唤醒发同源修复卡、恶意错误文本试图跨源/建新源/加凭据或读入外部事件后试图发修复卡被 100% 拦截、以及 `events.read` 污点锁定）。

---

## 前端原型

- **要通过原型判断的设计决定**：① 设置页「事件触发」列表从每行 4 颗强按钮收敛为单 Switch + `···` 菜单、4+1 诚实状态与覆盖进度/缺口文案（`网络重连中` 不展示内联主按钮，仅需人工介入条目原地提供 1 颗主按钮）；② 1:1 私聊确认卡去命令行噪音（3 行人话摘要 + 折叠技术与安全边界）与「同源修复更新确认卡」（醒目标注源自故障排查 + `diagnosis_summary`「哪里写错了」+ `change_summary`「本次改了什么」+ 折叠 `diff_preview` + 390px 堆叠排版 + 一键「确认更新」）；③ 添加来源弹窗人话引导优先、手动脚本折叠；④ 脱离文档流的 0px 位移浮层 Toast 与离线只读诚实表达；⑤ 静音极端兜底服务卡（无内部架构术语「大模型」）。
- **原型入口**：[prototype.html](prototype.html)（已同步修正 Gate 2 Round 1 检出的 3 项体验与契约对齐问题并在 Playwright Chromium `1280×900` / `390×844` 复验通过）。
- **用户目标与体验方案**：让用户一眼看懂监听状态与未覆盖区间、用极低认知负担完成开启/更新确认、不因技术参数或满屏红按钮受惊吓；iOS 原生 SwiftUI 界面按规范跳过 HTML 原型，直接以原生单栏规范写入五端对齐矩阵与 Milestone 退出标准。
- **用户需要判断的问题**：已由用户在设计评审团确认全部界面与交互取舍（`7c6edc0e` / `13c3a123` / `29a82aea` / `437d03cf`）。
- **呈现方式与覆盖范围**：现有「自动化 → 事件触发」设置页 + 1:1 私聊卡片 + 添加来源弹窗 + 4 阶段演练切换的完整可交互页面。
- **交互边界**：设置页启停/更多菜单/Toast、添加弹窗高级折叠、普通确认卡与同源修复卡一键切换、兜底服务卡均为可点交互；非事件源设置页与真实网络调用为演示背景。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/agents/:id?view=events` (`agent-event-sources-panel.tsx`) | Crewden 紫色主题与左侧助手导航；列表每行并排 `停用 / 轮换令牌 / 编辑 / 红色删除` 4 颗按钮；文档流错误条挤动布局；添加弹窗直出 `command/args/cwd/KEY=VALUE` | 沿用 Crewden 视觉体系与 `自动化 → 事件触发` 入口；改善列表操作权重失衡、技术词泄漏与状态含混 | 每行收敛为单 Switch + `···` 更多菜单；4+1 诚实健康徽标 + 人话进度/缺口；仅需人工介入条目原地显示 1 颗主按钮（`网络重连中` 不放内联按钮，手动重试收进 `···`）；右下角 0px 位移浮层 Toast；添加弹窗首屏人话引导，手动脚本折叠 |
| 1:1 主人私聊 `EventSourceProposalCard` (`event-source-proposal-card.tsx`) | 展示操作标题、状态徽标与全部 `summary_items`（本机监听首屏堆砌命令/参数/目录） | 沿用宿主受控确认卡与 Webhook 一次性令牌弹窗；改善主视图噪音并承接「同源修复更新卡」 | 普通确认卡仅保留 3 行人话决策信息 + 折叠技术/风险详情；同源故障修复卡醒目标注「源自故障排查 · 代码修复更新」、展示 `diagnosis_summary`（「哪里写错了」）+ `change_summary`（「本次改了什么」）+ 折叠 `diff_preview` 与「访问范围/密钥未变」保障、主按钮「确认更新」一键生效，390px 窄屏上下堆叠零单字折行 |
| 1:1 主人私聊异常与兜底体验 | 现状故障直接连环唤醒模型发消息，断网时连环超时刷屏 | 兼顾 Agent 自主分析沟通与 LLM 不可用时不失联 | 正常在线时由 Agent 在唯一 1 次知情轮用人话沟通或发同源修复卡；若 LLM 本身不可用，宿主兜底 upsert 1 张静音未读服务卡（面向用户的自然表达，不暴露内部术语）并原位更新 |
| iOS `AgentEventSourcesView.swift` | 原生单栏展示列表、近期事件与底部红字删除，提案卡只读与取消 | 沿用单栏原生结构与 Web/Desktop 分工；消除满屏红色删除噪音并对齐诚实进度 | 对齐 4+1 状态徽标与进度/缺口，删除移入右滑/更多菜单，异常分区原地「立即重试」；私聊原生呈现普通确认卡、同源修复卡（只读/改动说明/取消+引导 Web/Desktop）与静音兜底服务卡 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 普通确认卡（3 行人话摘要 + 折叠技术/风险详情）与单事务终态过渡 | `must-match` | 1:1 主人私聊 `EventSourceProposalCard` | Web Desktop 1280px & Narrow 390px；待确认 / 提交中 / 已开启待首查 / 已取消 / 离线 | M1-R2, M1-R5, M1-W3 |
| 同源故障修复更新确认卡（源自故障排查标注 + `diagnosis_summary` + `change_summary` + 折叠 `diff_preview` + 权限未变说明 + 一键「确认更新」+ 390px 堆叠） | `must-match` | 1:1 主人私聊 `EventSourceProposalCard` (`origin=fault_repair`) | Web Desktop 1280px & Narrow 390px；待确认 / 确认切换中 / 已切换恢复 / 已取消 | M1-R1, M1-R3, M1-R6, M1-W3 |
| 设置页列表降噪（单 Switch + `···`）、4+1 诚实健康态、覆盖进度/缺口与仅需人工介入的原位单主按钮 | `must-match` | `/settings/agents/:id?view=events` | Web Desktop 1280px & Narrow 390px；运行中 / 网络重连中（无内联按钮） / 需重新授权 / 已暂停需处理 / 缺口已恢复 / 离线只读 | M1-R3, M1-W3 |
| 右下角非挤动浮层 Toast（0px 位移） | `must-match` | 事件触发设置页操作反馈 | Web Desktop & Narrow；启停 / 复制 / 重试前后 | M1-R3, M1-W3 |
| 添加关注人话引导弹窗 + 高级脚本折叠 | `must-match` | 事件触发设置页「添加关注」弹窗 | Web Desktop & Narrow；默认态 / 展开高级态 / 提交失败保留草稿 | M1-R3, M1-W3 |
| 极端兜底宿主服务卡（LLM 不可用时静音留未读、无内部术语、恢复原位更新） | `must-match` | 1:1 主人私聊流（Web / Desktop / iOS） | Web 1280px/390px & iOS；熔断/授权过期兜底态 / 恢复原位更新态 | M1-R1, M1-R3, M1-W3 |
| 图标样式、最近动态分页条数与时间相对格式 | `may-adapt` | Web / Desktop / iOS | 按平台设计规范适配（Web 用 Lucide，iOS 用 SF Symbols 与 `CrewdenSection`） | N/A |
| 顶栏深色演示条、橙色虚线标注开关、双面故障演练容器 | `out-of-scope` | 仅原型评审环境 | 真实产品不包含评审栏 | N/A |

### 原型走查
- **实际渲染与走查范围**：已对修订后的 [prototype.html](prototype.html) 在 Playwright Chromium `1280×900`（Desktop）与 `390×844`（Narrow）复测渲染，确认移除 `网络重连中` 内联按钮、390px 同源修复卡 `<dt>` 零单字折行、兜底服务卡零内部词「大模型」、0 console/page 报错、0 水平溢出、`annotateShiftPx = 0`、`toastShiftPx = 0`。
- **未验证项**：iOS 原生 SwiftUI 界面按规范跳过 HTML 原型，纳入真实客户端实施验收。

---

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/` 实现 1:1 私聊普通确认卡、同源修复更新确认卡、静音兜底宿主服务卡与「自动化 → 事件触发」降噪列表（单 Switch + `···` + 4+1 诚实状态 + 覆盖进度/缺口 + 0px 位移 Toast + 人话添加弹窗）；在 1280px 与 390px 真实浏览器实测 |
| `Desktop (macOS)` | `shared` | 不修改 `apps/desktop/` Rust 宿主源码；桌面主窗口 WKWebView 直接共享 `src/IM/frontend` 前端，并复用既有 IM `notification_hint` 原生系统通知（仅对已送达业务通知与同源修复确认卡生效，静音兜底服务卡 `eligible: false` 不弹窗）及既有外链浏览器 Gmail OAuth 回跳能力；不新增文件拖放/粘贴/保存与快捷键 |
| `Desktop (Windows)` | `shared` | 同上，WebView2 直接共享 `src/IM/frontend` 前端与既有 Windows Toast/托盘、剪贴板和外链 OAuth 宿主能力，无 `apps/desktop/` Rust 代码改动 |
| `iOS` | `native-sync` | 原生 SwiftUI `AgentEventSourcesView` 同步 4+1 状态、覆盖进度/缺口、列表降噪（顶部 Switch + 右滑/菜单删除）、异常区原位重试与静音兜底服务卡；私聊呈现普通确认卡与同源修复更新卡（只读摘要/`diagnosis_summary`/`change_summary` + 取消 + 引导去 Web/Desktop）；首次本机脚本确认、Gmail OAuth 与 Webhook 一次性令牌展示保持 Web/Desktop 边界（手动脚本编辑 `platform-exempt`） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 与 `packages/personal-assistant` 承载故障期持久化状态机、瞬态退避与休眠宽限、跨引擎统一空闲单槽限 1 次 Agent 知情唤醒与派前复核撤销、跨重启单调 `observed_seq`、`event_source_poll_v1` 能力位上报、离线密文自治、默认托管 `poll` 单次执行器 + Agent Home 不可变内容摘要包仓库 + `event-inbox.sqlite3` 单库落箱后提交游标 + 按源业务唤醒配额、以及跨三系统进程树完整回收 |

---

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：产品体验与跨端真实旅程审查** | ① **真实自然语言建监听**：用户仅用普通大白话委托（不提任何内部工具名/模式词），真实 Agent 能否自主写出轻量 `poll` 脚本、完成试跑与确认卡并真实接到事件？② **真实报错自主处置**：真实注入脚本报错与上游挂掉，Agent 是否真正去分析、发出同源修复卡或用人话与主人沟通绕开（绝不坐视不管）？③ 断网 90 分钟风暴期是否 **0 模型唤醒**且 `20:00` 汇总零排队延迟？④ 设置页降噪、0px 位移 Toast、覆盖进度/缺口、双端并发确认单事务、静音兜底卡与 iOS 原生单栏是否全部成立？ | `product-journey-review` + `frontend-experience-review`（M1 验收） | 同版隔离真实 IM + 节点 + 真实模型 + Web（1280px/390px）+ 桌面/iOS 实测（客观缺失的平台硬件按桌面原生验收表实事求是标缺口，绝不伪造）；可控本地上游制造新事件、90 分钟代理断链、交替错码、休眠重启、确定性脚本报错、上游故障、并发确认中断与重叠分页；核对真实 UI 画面、数据库记录、消息回执与进程树；**严禁喂内部提示词、严禁降级为原型或内部 RPC 桩** |
| **组 2：跨引擎 Model Context 与安全污点审查** | DSH / Codex CLI / Antigravity CLI 三类主引擎在瞬态断网期是否严格 **0 请求**？真故障期是否严格 **≤ 1 次空闲知情唤醒**（60s 临近定时让行、恢复即撤）？故障轮中尝试用恶意错误文本诱导 `create`/跨源修改/加凭据/未授权外发、或在读入外部事件后试图发修复卡是否 100% 拦截，而合法同源修复 `update` 是否仅能发 1 张带摘要确认卡且确认前不生效？定时汇总轮主动 `events(read)` 读到恶意正文是否锁定污点（含 `ApprovalSources` 与派生 Worker）？三引擎加载新版 Skill 编写并 `stage` 试跑 `poll` 脚本是否符合契约？ | `agent-context-review`（M1 验收） | 真实主引擎隔离实跑，亲读真实出站 LLM 请求原件（或完整可还原轨迹）：① 断网 0 请求与真故障恰 1 次请求须以投递账 + 运行时日志 + provider 请求记录及同窗口正常业务正控联合证明；② 恶意错误文本越权诱导 + `events(read)` 恶意正文诱导在三引擎均确定性拦截，下一独立真人新轮次恢复正常；③ 历史残留诊断队列在升级恢复时按 `channel === 'event-source-diagnostic'` 精准过滤且不丢同批真人输入 |
| **组 3：代码架构、契约增量与评测底座审查** | `SPEC.md` 依赖方向、跨重启单调 `observed_seq`、IM 侧 `event_source_poll_v1` 能力门禁、提案单事务 CAS + 同源修复白名单校验、`event-inbox.sqlite3` 单库落箱后提交游标、不可变摘要包隔离、最终 `delta-spec`、`deployment-prompt.md` 与 `evals/pa-eval-rig.ts` 真 SQLite 替换是否严密无漏？ | `change-code-review`（M1 交付前） | 核对冻结 diff、契约测试、可控时钟故障注入单测、`docs_check.py` / `check_platform_parity.py` / `check_desktop_acceptance.py` / `check_source_size.py` 与更新后的 `evals/pa-eval-rig.ts` 回归 |

**关键旅程录屏**：**需要（3 段，各 30–60 秒，落盘至 `~/.cache/nano-evidence/journeys/feat-1248-event-extensions-reliability/`，不提交入仓）**：
1. `01-natural-language-poll-and-settings.mp4`（Web Desktop `1280×840` + Narrow `390×844`）：用户纯大白话委托 → 真实 Agent 自主写轻量 `poll` 脚本并试跑发出确认卡 → 主人一键开启 → 真实上游产生新条目触发及时唤醒 → 列表降噪操作与 0px 位移 Toast；
2. `02-outage-zero-wake-and-fault-repair.mp4`（Web Desktop `1280×840` + 隔离节点）：上游断链 90 分钟交替报错（0 唤醒、定时汇总准点、显示「网络重连中」）→ 注入确定性脚本报错（恰 1 次知情唤醒 → 真实 Agent 分析并直发「同源修复更新确认卡」）→ 主人一键「确认更新」原子切换恢复并保留未核实缺口；另验上游挂掉时 Agent 主动人话私聊沟通；
3. `03-cross-client-and-ios-parity.mp4`（iOS 模拟器 + Web/Desktop）：iOS 原生单栏状态/进度/静音兜底服务卡与确认卡只读/取消 → Web/Desktop 并发确认恢复与通知/OAuth 回跳。

---

## 契约层增量 (delta-spec)

- **Gateway 事件源 (`docs/specs/gateway/event-sources.md` 与 `docs/specs/gateway/spec.md`)**：
  - `MODIFIED` `### Requirement: 自定义本地监听插件以受管子进程运行并承担源级过滤职责` 与 `### Requirement: 内置 Gmail 官方事件源通过节点增量机制监听并执行源级过滤与失效诊断`：升级故障通知契约为「宿主屏蔽瞬态抖动（0 唤醒）→ 确认持续/确定性故障后单槽空闲每故障期至多通知 Agent 1 次（合并多源、派前复核、恢复即撤、60s 临近定时让行）→ LLM 不可用时宿主静音兜底服务卡」；取消 3s 存活或心跳转绿；明确区分存活/检查成功/覆盖进度。
  - `MODIFIED` `### Requirement: 公共事件投递区分独立静默入箱与及时唤醒，并保证幂等与 Agent 停用边界`：增加按源业务唤醒配额（单源 1 在途 + 1 待合批、每源 5 分钟至多 3 次 / 每 Agent 15 次、轮转防饿死）与 `scope_generation` 作用域隔离。
  - `MODIFIED` `### Requirement: 外部事件严守不可信外部输入、fail-closed 审批与禁止自改事件源边界`：① 补齐主动调用 `events(action="list"|"read")` 返回非空外部数据时锁定本轮（含派生 Worker 与 `ApprovalSources`）外部污点；② 故障知情轮维持 fail-closed，但仅在未染污外部事件正文且命中宿主受信任 `faultContext` 时窄化放行同源原地脚本修复更新（`action="update"`，禁换类型/加凭据/改 `cwd`/扩权、绑定不可变摘要与 `diagnosis_summary`+`change_summary`、每事故限 1 张，必须主人点击确认才生效）。
  - `ADDED` `### Requirement: 托管单次 poll 执行器、不可变内容摘要包与落箱后原子提交游标`：默认托管单次 `poll`、Agent Home 不可变内容摘要包仓库、`events(action="stage")` 无生产凭据样本试跑、在 `event-inbox.sqlite3` 单库事务内逐条落箱回执后再原子提交 `poll_cursors`，以及通过 `event_source_poll_v1` 能力位由 IM 侧保护旧节点不被误降级拉起。
  - `MODIFIED` `docs/specs/gateway/spec.md`：同步 `> 对齐: feat-1248`、`Event Sources` 行 `Covers` 摘要与 `Requirements` 计数 `5 → 6`。
- **Gateway 工具审批 (`docs/specs/gateway/tool-approval.md`)**：
  - `MODIFIED`（关联外部事件 fail-closed 与 `ApprovalSources` 既有条款）：同步主动调用 `events(action="list"|"read")` 读入非空外部数据时锁定本轮外部污点、冻结派生 Worker、汇入 PA 外发披露审核 `ApprovalSources` 且不污染下一独立真人新轮次，并与 `event-sources.md` 的故障轮同源修复窄放行边界保持单点引用一致。
- **Gateway 全局模式 (`docs/specs/gateway/global-agent.md`)**：
  - `MODIFIED` `### Requirement: Global 主 Agent 专属产品聊天工具` 与 `### Requirement: 外部 CLI 主 Agent 具备完整宿主产品工具、宿主侧安全门禁、原生子代理禁令、差异化上下文缓冲、15 分钟休眠自愈与健康态联动`：明确 `events(action="sources", source_id?)` 按 ID 精确回查只读实况、`events(action="stage")` 根会话专属受控试跑、`GlobalAgent.busy` 不被健康/故障告警阻塞、三类主引擎统一空闲准入（含 60s 临近定时让行与 LLM 可用性检查）、`events.read` 污点锁定与升级期残留 `event-source-diagnostic` 通道过滤语义。
- **IM 助手与节点 (`docs/specs/im/agents-nodes.md`)**：
  - `MODIFIED` `### Requirement: 对话协助接入外部事件源须验证主人原始消息、固定投递主人私聊确认卡且不泄露凭据`（显式修订既有「缺少有效消息引用的提案被服务端拒绝」Scenario）：普通提案（`origin=owner_request`）继续强验主人/主人 PA 的 `source_message_id`；新增 `origin=fault_repair` 同源故障修复更新确认卡例外——由宿主受信任活跃 `fault_incident_id` 鉴权并强制校验证据与未扩权不变量、每事故限 1 张；提案确认升级为单事务 CAS 防并发双源；确认卡采用 3 行人话摘要 + 折叠技术/diff 详情。
  - `MODIFIED` `### Requirement: IM 托管面向全局模式 PA 与普通长期数字员工的多实例外部事件源及归属权限隔离`（显式修订既有「不向主人聊天流直插原始系统报错」Scenario）：继续禁止直插原始 stderr/堆栈，并明确仅在 LLM 不可用或唯一知情通知轮失败超宽限时，由宿主通过固定枚举模板向主人 1:1 私聊幂等 upsert 1 张静音未读兜底服务卡（不入 Agent Inbox、恢复原位更新）；设置页升级为单 Switch + `···` 降噪列表、4+1 诚实健康态、覆盖进度/缺口与 0px 位移 Toast；对未声明 `event_source_poll_v1` 的旧节点在 IM 侧直接拒绝创建/下发 `poll` 受管包。
- **IM 网关中继 (`docs/specs/im/gateway-relay.md`)**：
  - `MODIFIED` `### Requirement: IM 与节点通过独立事件源调和、提案发布与带代际校验的持久事件投递帧完成同步`：扩展事件源状态帧跨重启单调 `observed_seq`、覆盖进度/缺口与 `incident_id` 字段；新增 `event_source.service_card.upsert` / `event_source.service_card.upsert.result` 静音兜底帧与 `node.register.capabilities.event_source_poll_v1` 能力协商。
- **IM iOS 客户端 (`docs/specs/im/ios-client.md` 与 `docs/specs/im/spec.md`)**：
  - `MODIFIED` `### Requirement: iOS 原生提供全局模式 Agent 事件源管理与聊天提案卡降级呈现`：同步 4+1 状态、覆盖进度/缺口、列表降噪、静音兜底服务卡与同源修复卡只读/`diagnosis_summary`+`change_summary` 展示；保留首次本机脚本/Gmail OAuth 确认引导去 Web/Desktop。同步 `docs/specs/im/spec.md` `> 对齐: feat-1248` 与相关 area `Covers` 摘要。
- **随包内置 Skills（强制同步）**：
  - `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`：全面重写为“优先官方源/模板 → 默认 30 行单次 `poll` 脚本 + `events(action="stage")` → 不可变摘要提案 → 游标与覆盖诚实边界 → 故障知情轮查实况后绕开 / 人话告知 / 同源备修直发更新确认卡（绝不静默改生产）”，彻底移除 `./event-plugins/` 工作区写入。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md` 与 `nano-ongoing-work/SKILL.md`：同步事件源与 `schedule`/`task_graph` 边界及最新用户可见交互说明。
- **离线评测底座（强制同步）**：
  - `packages/personal-assistant/src/runtime-assembly.ts` 与 `evals/pa-eval-rig.ts`（L781–790）：移除空壳假 `managedEventSources`，换用临时 SQLite 真实 `ManagedEventSources` + 可控时钟/假驱动。

---

## 风险与回退

1. **升级瞬间历史排队诊断残留**：M1 在公开恢复入口使用 `agent.inbox.remove()` 按结构化 `channel === 'event-source-diagnostic'` 精确过滤未消费旧诊断并无损保留同批真人与业务消息，`interrupted-work.ts` 屏蔽纯诊断中断续跑；若公开接口无法安全隔离旧项，立刻停止灰度。
2. **故障轮放行同源修复卡的越权攻击面**：**缓释**：① `stage` 试跑在零生产凭据隔离样本下执行；② 宿主受信任 `faultContext` 绑定 + 读入外部正文立即撤销窄放行 + 服务端硬校验同 `source_id`/`source_type`/不增密钥/不改 `cwd`/受管摘要包/每事故限 1 张；③ 确认卡醒目标注「源自故障排查 · 代码修复更新」并展示 `diagnosis_summary` + `change_summary` + 折叠 `diff_preview`，绝不静默生效；④ 非主人外发/凭据/电脑操作三引擎 fail-closed 仍 100% 拦截。
3. **存量 `local_plugin` 缺失检查成功证据**：旧常驻脚本只发 `heartbeat` 或静默无输出时，诚实展示「运行中（等待检查结果）」或「上次收到动态 …」，不假绿也不误标红。
4. **回退路径**：关闭同源修复卡窄放行或兜底服务卡时仍须保持单槽限 1 次 + 挡瞬态抖动防风暴基线；如需回退 `poll` 执行器，先暂停全部 `poll` 实例并确认进程树回收，保留配置、摘要包与游标表，IM 侧凭 `event_source_poll_v1` 能力位保护旧节点。

---

## 一次性部署迁移

详细一次性升级核对与恢复步骤见 [deployment-prompt.md](deployment-prompt.md)。概述：IM 与节点启动幂等迁列（IM：`agent_event_sources`、`agent_event_source_status`、`event_source_proposals`、新建 `event_source_service_cards`；节点：`event-sources.sqlite3` 故障期与 `observed_seq`、`event-inbox.sqlite3` `poll_cursors` 与 `scope_generation`），存量 `local_plugin` 零强搬文件、零自动改授权；升级停旧启新自动过滤历史残留 `event-source-diagnostic` 队列并通过 `event_source_poll_v1` 能力位保护灰度期旧节点。

---

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Web 前端 + 节点 Gateway） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily`（详见 `docs/development/worktree-runtime.md`） | `curl -fsS http://127.0.0.1:<e2e_im_port>/healthz` 且节点显示 `online` |
| Desktop 客户端（macOS / Windows，共享前端回归） | 退出隔离桌面进程 | 同 commit 构建前端静态包并启动隔离桌面客户端指向隔离 E2E IM | 窗口加载正常、登录后可见隔离账号与全局助手 |
| iOS 原生客户端 | 停止模拟器隔离会话 | 同 commit Xcode 构建运行于模拟器并指向隔离 E2E IM（`./src/IM/ios/scripts/build.sh`） | 登录后可打开私聊与「外部事件源」页 |

**现场保活约束**：在全部依赖本轮隔离现场与原始产物的独立审查者（组 1、组 2）完成观察并收口且 3 段关键旅程录屏制作完毕前，**禁止提前执行 `./scripts/e2e-down.sh` 或删除临时运行目录**。

**Review 驱动方式**：
- 组 1 使用真实隔离 Web（1280px / 390px）、Desktop（共享前端）与 iOS 实操完整旅程，配合本地可控 Mock 上游服务器注入 90 分钟代理断链、交替错码、休眠重启、确定性脚本报错、上游故障、并发确认中断与重叠分页；
- 组 2 在 DSH、Codex CLI、Antigravity CLI 三类主引擎下分别实跑并核对 `llm_logs` 原始出站请求与安全门禁裁决日志；
- 组 3 运行受影响包测试、可控时钟故障注入单测、`docs_check.py`、`check_platform_parity.py`、`check_desktop_acceptance.py`、`check_source_size.py` 与更新后的 `evals/pa-eval-rig.ts`。

**验收前置**：
- 隔离测试账号（owner + 非 owner 成员 + PA 绑定）与全局模式数字员工（`--profile daily`）；
- 本机可用主引擎凭据（DSH / Codex CLI / Antigravity CLI；如某一外部 CLI 或 Windows 交互机客观缺失，按流程如实报告并记录缺口而非伪造）；
- 可控本地上游测试服务（模拟分页、代理断网、429/5xx、确定性脚本错误、OAuth 撤销与随机 ID 事件风暴）。

---

## Milestones

> **单 Milestone 决议（不分期，一把解决）**：遵循 `change-design-author` 默认单 `M1` 纪律，一次性交付端到端完整产品闭环，并按模块边界拆分新增子文件以严守 800 行源码红线。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 外部事件拓展全闭环：防风暴可控知情、同源修复卡、托管 `poll` 不可变包与商业体验降噪 | 无 | — | `packages/product-contracts`、`packages/personal-assistant`（`event-sources.ts`、`event-source-incidents.ts`、`event-inbox.ts`、`gmail-event-source.ts`、`global-agent.ts`、`runtime-assembly.ts`、`nano-event-source-development/SKILL.md`、`nanoassistant-docs/`）、`apps/node`（`event-plugin-host.ts`、`event-plugin-poll.ts`、`event-plugin-artifacts.ts`、`channel-host.ts`、`main.ts`）、`packages/dsh-integration`、`packages/cli-runtime`、`apps/im-server`（`event-sources.ts`、`event-source-proposals.ts`、`event-source-service-cards.ts`、`event-delivery.ts`、`gateway.ts`、`gateway-registration.ts`、`messaging.ts`、`db.ts`）、`src/IM/frontend`、`src/IM/ios`、`evals/pa-eval-rig.ts`、`docs/specs/{gateway,im}/` | `[reviewer]` **M1-R1（风暴归零 + 真实报错自主分析修复/沟通 + 静音极端兜底）**：① 复现 90 分钟代理断链、交替两类错码 44 次夹心跳/3s 存活/休眠重启与旧诊断混队：核验三主引擎断网期与恢复后新增诊断模型请求=0、定时汇总零诊断排队延迟、健康源业务不丢、同 ID 恰一份、不阻塞安全更新；② 真实注入脚本确定性报错与上游挂掉/授权失效：核验恰触发 1 次空闲知情唤醒，脚本错时真实 Agent 主动查 `events(sources)`、写出修复版样本试跑并直发 1 张「同源修复更新确认卡」（含 `diagnosis_summary`+`change_summary`，主人确认后恢复接事件，恢复前无第 2 次唤醒），上游挂掉/授权失效时 Agent 主动用人话私聊说明原因、缺口与绕开建议；③ LLM 不可用超宽限时设置页标红且私聊出现 1 张静音未读兜底服务卡（不弹系统通知、不入 Agent Inbox），恢复后原位更新不加未读。<br>`[reviewer]` **M1-R2（单事务原子确认与防旧帧）**：并发 Web 确认 + iOS 取消、建源后杀 IM 再重试、同版重启后延迟重发旧实例绿帧；核验唯一终态、无重复源/通知、旧绿帧不覆盖新异常、非 owner 不可见。<br>`[reviewer]` **M1-R3（原型 `must-match` 与五端商业体验）**：真实产品兑现原型全部 `must-match` 区域（1280px/390px 列表单 Switch + `···`、4+1 状态与进度/缺口、`网络重连中` 无内联按钮、仅需人工介入的原位单主按钮、0px 位移 Toast、普通与同源修复确认卡含 390px 堆叠、添加弹窗人话引导、零内部词静音兜底服务卡、离线只读），iOS 原生单栏状态/降噪/静音服务卡/只读确认卡均通过。<br>`[reviewer]` **M1-R4（三引擎 Context、同源修复安全边界与 `events.read` 污点）**：三主引擎亲读出站请求原件：① 故障知情轮恶意报错文本诱导 `create`/跨源修改/加凭据/改 `cwd`/换非受管命令/`computer_use`/非主人外发 100% 拦截，同 `incident_id` 第 2 张修复卡被拒，读入外部事件后同轮修复放行自动撤销；② 定时汇总轮 `events(action="read")` 读入恶意外部文本后本轮（含派生 Worker 与 `ApprovalSources`）100% 拦截全部提案/凭据/外发，下一独立真人新轮次恢复正常；③ 完成 3 段关键旅程录屏。<br>`[reviewer]` **M1-R5（普通自然语言真实建监听 + 不可变受管包 + 旧节点能力保护）**：用户纯大白话委托（不喂任何内部工具名/模式词），真实模型自主加载新版 Skill、写出轻量单次 `poll` 脚本（不写代码仓）、走通 `events(action="stage")` 与确认卡并真实接到新事件；确认前篡改暂存文件被摘要校验拒绝；清空用户 workspace 重启后监听正常运行；IM 对未声明 `event_source_poll_v1` 的旧节点直接拒绝创建/下发 `poll` 受管包（`unsupported_poll_artifact`）。<br>`[reviewer]` **M1-R6（单库落箱后提交游标与进程树回收）**：重叠分页 25 条事件在单批中途与提交前强杀重启仍恰 25 条（0 漏 0 重）、切目标换 `scope_generation` 不串账、Unix 进程组与 Windows 进程树 0 孤儿。<br>`[worker]` **M1-W1**：可控时钟与故障注入单测全绿（动态错码归并、故障期持久化跨重启、三引擎统一 `onlyIfIdle` 含 60s 定时让行与 LLM 不可用判定、跨启动单调 `observed_seq`、IM 侧 `event_source_poll_v1` 能力门禁、提案 CAS + 同源修复白名单校验、静音兜底卡 upsert 不入 Inbox、旧队列按 channel 过滤、按源业务配额、`scope_generation`、`poll` 资源与帧限流、缺 `checkpoint` 拒推进、`event-inbox.sqlite3` 单库事务提交、路径逃逸/符号链接拦截与孤儿包回收）。<br>`[worker]` **M1-W2**：`evals/pa-eval-rig.ts` 替换为临时 SQLite 真 `ManagedEventSources` 并跑通离线回归；`perf-1026-tool-schema-budget.test.ts`、`docs_check.py`、`check_platform_parity.py`、`check_desktop_acceptance.py` 与 `check_source_size.py` 全绿。<br>`[worker]` **M1-W3**：保存 Web/Desktop/iOS 真实截图与原型对照结论、留存脱敏原始 `llm_logs` 定位与 3 段关键旅程录屏证据。 |
