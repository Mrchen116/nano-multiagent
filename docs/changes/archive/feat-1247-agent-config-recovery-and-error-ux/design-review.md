# Design Review: feat-1247-agent-config-recovery-and-error-ux

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `e9f318fe-bf71-4caf-ae0d-9e09e1580c30`)
- **Target**: `docs/changes/feat-1247-agent-config-recovery-and-error-ux/design.md` (aligned to `spec.md` v1), branch `unit/feat-1247-agent-config-recovery-and-error-ux`, frozen commit `f0e81f935`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，覆盖全部现状断言、架构与状态机设计、安全边界、跨端契约、前端体验与原型边界、审查与录屏安排、delta-spec 与 Milestones。
- **started_at**: `2026-12-29T14:43:31+09:00`
- **completed_at**: `2026-12-29T14:49:18+09:00`
- **duration**: `5m 47s`

### Verdict

**Issues Found** (`5 CRITICAL`, `5 WARNING`, `2 Recommendations`)

设计大方向与五端问题定位准确，但在「未动数据删除失败后的生命周期解锁与协议闭合」「孤儿围栏启动时序/DSH `purged` 持久标记/`orphan_incomplete` 契约」「`gateway_applied` 迁移恢复避免旧快照倒灌」「待确认直删并发隔离与安全回滚」「跨组件旅程审查降级风险」五个核心点存在会直接导致实施死锁、数据漂移或绕过验收门禁的阻断性缺陷，并伴随冷缓存开关队列边界、iOS `NanoIMApp.swift` 遗漏、关键旅程录屏与 delta-spec 规范冲突等需修订项。

### Coverage 与证据

- **现状断言核实**：
  - DSH 删除校验：`packages/dsh-integration/src/agent-deletion.ts:11,126,204,252-298`、`packages/dsh-integration/src/index.ts:2104-2162` 确为原始 `header.cwd !== binding.cwd` 字符串比较，且 `owners` 表仅存 `{ revision, sessionIds }`、未记录 `purged`。
  - Node 节点删除、启动与配置：`apps/node/src/agent-deletion.ts:22-91`、`apps/node/src/agent-lifecycle-host.ts:99-256`、`apps/node/src/agent-lifecycle.ts:56-173`、`apps/node/src/agent-configuration-service.ts:249-258`、`apps/node/src/relay-session.ts:74-224`、`apps/node/src/runtime-hosts.ts:199,269,309,337,443-446`、`apps/node/src/configuration.ts:132-160,655-745`、`apps/node/src/platform-io.ts:51-62`、`apps/node/src/node-command-handlers.ts:352-358`、`packages/personal-assistant/src/configuration.ts:195-248`、`packages/personal-assistant/src/inbox.ts:387-405`。核实 `agent-configuration-service.ts:251` 确抛裸 `Error('Agent deletion requested')`；但同步发现 `relay-session.ts` 启动顺序与 `runtime-hosts.ts` `initialize`、`agent-lifecycle` 停用态及 `NodeAgentDeletions.run()` 作用域校验存在多处未闭合（见 `R1-C1`、`R1-C2`）。
  - IM 中心服务与迁移：`apps/im-server/src/schema.sql:946-953`、`apps/im-server/src/db.ts:34-75`、`apps/im-server/src/agent-deletion.ts:17-348`、`apps/im-server/src/agent-lifecycle.ts:85-232`、`apps/im-server/src/control.ts:340-649,735-975`、`apps/im-server/src/configuration-assembly.ts:15-19`、`apps/im-server/src/control-routes.ts:330-445`、`apps/im-server/src/gateway-registration.ts:45-285`、`apps/im-server/src/gateway.ts:415-440`、`apps/im-server/src/identity.ts:2274,2411`。核实除设计列出的跨模块查询外，另有 6+ 处直接查 `agent_deletions`（见 `R1-C1`），且 `control.ts:922-960` 与 `readLiveConfig` 实际字段存在不匹配（见 `R1-C3`）。
  - 共享契约：`packages/product-contracts/src/agent-deletion.ts`、`im-settings-http.ts:29-46`、`im-gateway-inputs.ts:107-108`、`im-chat-frames.ts:44,139,210`、`runtime-control-rpc.ts:133-135`。
  - Web 与 iOS 前端：`src/IM/frontend/src/features/settings/agents/agent-capability-queue-store.ts`、`agent-behavior-fields.tsx`、`use-agent-settings-state.ts`、`agent-detail-page.tsx:1240-1295,1650-1750,2130-2556`、`agent-config-toast-store.ts`、`agent-config-toast-host.tsx`、`runtime-verification.tsx`、`agent-deletion.tsx`；以及 iOS `src/IM/ios/NanoIM/Features/Agents/AgentCapabilityQueueStore.swift`、`AgentConfigView.swift:1100-1140,1920-2080`、`AgentLifecycleView.swift:660-760`、`RuntimeVerification.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatEventProcessor.swift:98` 与被设计遗漏的 `src/IM/ios/NanoIM/App/NanoIMApp.swift:999-1055,1195-1217`（见 `R1-W2`）。
- **架构与既有能力复用判断**：
  - 架构依赖方向符合 `AGENTS.md` / `SPEC.md` 红线（`apps/node` 经 `@nano/dsh-integration` 公开 RPC 通信，IM/PA/Channels 不 import DSH；不引入第二套删除账本或独立修复向导页）。
  - 随包内置 Skill 核对：`packages/personal-assistant/assets/skills/` 未被工具 schema 或策略修改波及，无需新增 `agent-context-review`（结论成立）。
  - 复用缺口：`packages/cli-runtime/src/knowledge/role-document.ts:37-49` 与 `packages/dsh-integration/src/knowledge/role-document.ts` 已有 `sameCanonicalPath`，宜在其之上抽共用路径等价辅助函数，并显式考虑 Linux IM 对 Windows 节点路径的跨 OS 归一化（见 `R1-C3`、`R1-R1`）；IM 跨模块 `agent_deletions` 阻断判定应抽统一辅助查询而非在 18+ 处手写 SQL 条件（见 `R1-C1`）。
- **前端体验与原型边界判断**（融合 `frontend-experience-review` 设计模式）：
  - 本次改动属于既有设置页、能力卡片、保存底栏、Toast 与删除横幅/弹窗的局部状态与反馈演进，未引入新页面或复杂新布局，按 `prototype-and-runbook.md#原型的判断范围` 不因缺少 `prototype.html` 阻断；但「诊断折叠」「跳转恢复」「非阻断失败横幅与底部删除卡共存」三项关键交互决策在 `design.md` 中描述不足（见 `R1-W5`）。
- **审查安排、Runbook 与录屏核查**：
  - 组 1（`change-code-review`）覆盖合理；但组 2 与 Runbook 允许退化为 Vite 开发服务或孤立 Playwright 页面（见 `R1-C5`），且关键旅程录屏声明不交付 MP4 与动态 Optimistic UI 反拨/报错场景不相称（见 `R1-W3`）。
- **Delta-Spec 与 Milestones 核查**：
  - 核对 `docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md`、`docs/specs/im/ios-client.md`，发现现行删除/配置条款冲突与不存在的 iOS 锚点（见 `R1-W4`）；M1 漏列 `apps/im-server/src/db.ts`，M3 漏列 `src/IM/ios/NanoIM/App/NanoIMApp.swift` 与 Web 自动化页开关。
- **一次性部署迁移**：无，符合自动幂等迁移与运行时对账边界（前提是补齐 `db.ts` 迁移与 `R1-C2`/`R1-C3` 的运行时对账闭环）。

### 历史问题闭环

Round 1 无历史问题。

### Issues

#### `R1-C1` [CRITICAL]：未动数据删除失败（`stop` / `plan`）未恢复 `agent_lifecycle`，且非阻断失败行的客户端解锁、显式关闭与重试协议未闭合

- **具体位置**：`design.md` §关键决策 #2、§接口与数据流、§Milestones `M1`/`M3`。
- **证据**：
  1. `apps/im-server/src/agent-deletion.ts:306-318` 对运行中助手发起一键删除时，在同一事务中调用 `lifecycles.prepareDisableForDeletionInTransaction()` 将 `agent_lifecycle` 改为 `desired='disabled', observed='stopping'`。若随后在 `stop` 阶段失败（`agent-lifecycle.ts:223` → `failStoppingDeletion`），`agent_lifecycle` 停在 `desired='disabled', observed='stop_unconfirmed'`；若停稳后在 `plan` 阶段失败，`agent_lifecycle` 停在 `desired='disabled', observed='disabled'`。`design.md` 仅回滚了 DSH `owners`、节点 `deletionLedger` 并将 `agent_deletions` 标为非阻断 `failed (purged=0)`，完全未处理 `agent_lifecycle`。
  2. `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:1264,1277-1286`、`agent-deletion.tsx:326` 及 iOS `AgentLifecycleView.swift:662,731` 均以 `Boolean(view.operation)` 作为 `deleting` 锁，直接锁死基本资料、角色编辑、能力开关与生命周期入口；设计未规定将其改为仅阻断活跃/半删删除（`state !== 'failed' || purged !== false`）。
  3. 设计声称“一旦用户后续执行配置保存、启停或显式关闭横幅，IM 清理该非阻断失败行”，但 `接口与数据流` 与 `packages/product-contracts/src/im-settings-http.ts` 未声明显式关闭横幅的 HTTP 接口（如 `DELETE /im/v1/agents/:agent_id/deletion`）；同时 `reportAgentDeletion`（`apps/im-server/src/agent-deletion.ts:196`）存在 `if (operation.state === 'failed' && input.state !== 'deleted') return;`，且 `POST /deletion/retry`（L323-348）复用旧 `saved.revision` / `saved.workspace_json`，若用户放弃后继续修改配置或重新启用再点重试，旧意图与新 `profile_version`/`revision` 将直接失配。
  4. IM 侧除 `design.md` 列出的文件外，`apps/im-server/src/identity.ts:2274,2411`、`gateway-registration.ts:106`、`personal-node-management.ts:90`、`identity-routes.ts:1039`、`work-records.ts:1676,1704`、`personal-agent-creation.ts:89` 均直接查 `agent_deletions` 且未排除 `state='failed' AND purged=0`。
- **未修后果**：运行中助手在 `stop` 或 `plan` 失败后仍处于停用/停止未确认状态——聊天继续被拒（甚至 `stop_unconfirmed` 连手动启用都会被 `agent-lifecycle.ts:93` 以 `409 stop_not_confirmed` 拒绝），设置页被 `deleting` 继续锁死，且关闭横幅无接口、重试流程失配，直接违背 `spec.md`「未动数据前删除失败时自动解除围栏不使助手变砖」核心验收标准。
- **修订要求**：
  - 记录该删除是否由一键删除自动触发停用（如 `auto_stopped` 标记），明确未动数据失败（`stop` 或 `plan`）时的 `agent_lifecycle` 恢复策略（原运行中助手自动恢复 `enabled` 并下发节点 `agent.enable`，原已停用助手维持 `disabled` 且允许手动启用/改配置）；
  - 抽取 IM 共享阻断查询辅助函数统一替换全部 18+ 处 `agent_deletions` 阻断检查；
  - 补齐非阻断失败行清除端点（或协议）、客户端 `deleting` 仅对阻断态生效的定义，以及非阻断失败后再次点击「重试删除」重新按最新 `eligibility` 发起或刷新意图的完整状态转移。

#### `R1-C2` [CRITICAL]：孤儿围栏对账启动时序倒置、DSH `owners` 缺少 `purged` 持久标记、且 `orphan_incomplete` 契约漏传 `workspace` 与 `revision` 对齐逻辑

- **具体位置**：`design.md` §关键决策 #2/#3、§接口与数据流（`agent.deletion.rollback`、`known_deletion_agent_ids`、`agent.deletion.orphan_incomplete`）。
- **证据**：
  1. **启动顺序断链**：`apps/node/src/relay-session.ts:183-209` 在收到 `node.register` ACK 后先调用 `runtime.start()`；而 `apps/node/src/runtime-hosts.ts:309,337,443` 在 `initialize` 阶段会依据 `deletionLedger.read(agentId)` 将目标 Agent 过滤出 `activeAgents`、下发 `lifecycle[agentId].disabled = true`，且 `NodeConfiguration.read`（`configuration.ts:150`）跳过为其创建 `workspace_root` 与 `agentSkillsDir`。若孤儿对账在 `runtime.start()` 之后才执行，即便移除 ledger 并调 `agent.deletion.rollback`，运行中的 DSH `ColdLifecycleBarrier` 仍将其锁在 `disabled` 且未触发 `agentLifecycle.ready`，不重启节点依旧不可用。同时，对于仅残留于 DSH `owners` 而无本地 ledger 记录的孤儿，`runtime-control-rpc.ts` 未定义列出或按 `known_deletion_agent_ids` 自检 DSH `owners` 的契约。
  2. **DSH 侧无法独立区分是否已 `purge`**：`packages/dsh-integration/src/agent-deletion.ts:11,252-298` 的 `owners` 表只保存 `{ revision, sessionIds }`，执行 `purge()` 前后并不持久化 `purged` 标记。按现有 schema，`agent.deletion.rollback` 无法在 DSH 侧守住“仅未 purge 时移除 `owners` 表项”的安全不变量，存在误解除半删围栏的风险。
  3. **`orphan_incomplete` 丢弃 `workspace` 且未处理 `revision` 错位**：`apps/node/src/agent-deletion.ts:62-64` 的 `NodeAgentDeletions.run()` 强制校验 `JSON.stringify(saved.intent.workspace) !== JSON.stringify(intent.workspace)`；`design.md` 的 `agent.deletion.orphan_incomplete` payload 仅含 `{ node_id, agent_id, operation_id, revision, error_detail? }`，缺少 `workspace`。当旧半删孤儿包含专用工作区时，IM 补建的 `agent_deletions.workspace_json` 为 `NULL`，用户点「重试完成清理」后节点立即抛出 `Agent deletion scope changed` 永久失败。此外，若孤儿 `revision` 不等于 IM 当前 `agent_lifecycle.revision`，`apps/im-server/src/agent-deletion.ts:333` 会误判为未停稳进入 `stopping`，而 `advanceStoppingDeletion` 按新 `revision` 查询永远匹配不到旧 `saved.revision`，造成永久卡死。
- **未修后果**：孤儿未动数据助手重连后无法免重启恢复；DSH 回滚缺少持久化防误解锁护栏；带专用工作区或 `revision` 错位的旧半删孤儿点击「重试完成清理」必然陷入死循环。
- **修订要求**：
  - 明确孤儿对账在 `relay-session.ts` 收到 `node.register` ACK 后、`runtime.start()` 启动/初始化分区之前执行（清理未动数据 ledger + 补齐目录 + 传递 `knownDeletionAgentIds` 或在 DSH 启动前/中对账 `owners`，若分区已热运行则显式触发 `agent.deletion.rollback` 与 `agent.enable` / `ready`）；同时兼顾 `ordinary` 处于 `dormant` 懒分区态时不无故拉起 DSH 子进程；
  - 在 DSH `owners` schema 中持久化 `purged?: boolean`（在 `purge()` 移动首个制品前先落盘 `purged: true`），并给出旧版无该字段记录的保守判定规则；
  - `agent.deletion.orphan_incomplete` 携带可选 `workspace?: AgentWorkspaceWitness` 并由 IM 校验归属后回填 `workspace_json`；对 `purged === 1` 的重试（节点侧 `runtimePurged === true` 已跳过 `assertStopped`）明确绕过 `stopping` 或对齐 `revision` 后直接下发 `agent.deletion.apply`。

#### `R1-C3` [CRITICAL]：`gateway_applied` 创建恢复的目录迁移收敛方案与真实代码结构不符，存在字段缺失与旧快照覆写新配置的回归风险

- **具体位置**：`design.md` §关键决策 #1、§Milestones `M2`。
- **证据**：
  1. `apps/im-server/src/configuration-assembly.ts:15-19` 中 `readLiveConfig()` 调用 `agent.config.get`，返回节点的 `CanonicalAgentConfiguration`，**不包含 `owner_id` 与 `node_id`**（归属权威在 IM 的 `existing` 与已认证 `connection`）。
  2. 在 `apps/im-server/src/control.ts:922-960` 中，旧版 `create` 操作的 `gateway_result_json`（即 `c`）冻结了**目录迁移前的旧 `workspace_root` 与初始配置**；连接目录迁移后，节点当前 `live.workspace_root` 与 `agent_profiles.workspace_root` 已是迁移后的新物理路径（并非符号链接等价）。若仅放宽 `matches` 校验然后继续走 L956 `UPDATE agent_profiles SET ..., workspace_root=?`，会把**过期创建回执 `c` 中的旧路径与旧模型/技能配置倒灌覆盖**到 `agent_profiles`！
  3. 同时，`apps/node/src/relay-session.ts:88-115` 实际并未上报 `agent_workspace_is_default`，导致 `existing.workspace_is_default` 可为 `null`，在 `control.ts:932` 与 `Number(c.workspace_is_default)`（`0`/`1`）比较时也会触发 `pending()` 死循环；且 IM 服务端运行在 Linux 而节点可能运行在 Windows，若 IM 侧路径归一化依赖 IM 本机 `process.platform`，将无法正确归一 Windows 路径大小写与反斜杠。
- **未修后果**：目录迁移场景（用户反馈 1）要么继续卡在 `pending()` 无法收敛，要么收敛瞬间把旧路径与旧配置写回 `agent_profiles`，破坏当前正常助手。
- **修订要求**：明确 `commit()` 中 `op.operation_kind === 'create' && op.status === 'gateway_applied' && existing` 的安全收敛规则：由 IM 校验 `existing.owner_id === op.owner_id && existing.node_id === op.node_id` 且在线节点 `readLiveConfig()` 确认 `live` 存在并匹配当前 Agent 身份；当 `existing.workspace_root` 与 `c.workspace_root` 因路径等价或目录迁移漂移不一致时，以在线节点权威 `live.workspace_root`（而非旧回执 `c`）为准收敛，清除 `registration_seed=0, pending_create_operation_id=NULL` 并 `markCommitted()`（不倒灌旧创建快照覆盖用户后续生效配置），同时兼容 `existing.workspace_is_default == null` 及跨 OS（Linux IM / Windows Node）路径归一化。

#### `R1-C4` [CRITICAL]：待确认期间直删缺少 `ConfigOperations.serialized` 并发串行、未在 `POST /deletion` 重检安全范围，且未动数据删除失败会造成已生效配置静默丢账

- **具体位置**：`design.md` §关键决策 #4、§Milestones `M2`。
- **证据**：
  1. `design.md` 让 `POST /im/v1/agents/:agent_id/deletion` 在 SQLite 事务内直接将 `agent_config_operations` 改为 `status='rejected'`，但未将其纳入 `configurationOperations(ctx).serialized(profile.agent_id, ...)`。而 `GET /settings` 触发的 `recoverSettings()`（`apps/im-server/src/control-routes.ts:355`）与 `PATCH /config` 正在异步 `await` 节点回执，缺乏串行锁会导致并发竞态覆盖状态。
  2. `apps/im-server/src/agent-deletion.ts:285-290` 仅在用户勾选专用工作区（`input.workspace_witness !== undefined`）时才调用 `agent.deletion.preview`；用户采用默认不勾选时，`POST /deletion` 从未重检安全范围，且 `design.md` 的不安全判定仅检查 `profile.registration_seed === 1`，遗漏了无 seed 标记但 `operation_kind IN ('create','restore')` 的未决操作。
  3. 若未决配置操作已达 `gateway_applied`（节点本机已落盘生效），`POST /deletion` 立即将其标为 `rejected` 后，万一删除在 `stop`/`plan` 阶段未动数据失败并自动回滚恢复使用，IM 便永久丢失该笔未决记录，造成 IM 与节点配置静默分叉。
- **未修后果**：高并发下待确认直删与后台配置恢复互相踩踏；未决创建或未重检预览可能绕过安全范围检查；未动数据删除失败后反而把原本可收敛的配置永久打成 `rejected` 造成双端不一致。
- **修订要求**：
  - 将待确认直删的未决操作判断与状态迁移纳入 `configurationOperations(ctx).serialized(agentId, ...)`；
  - 明确不安全集合覆盖 `profile.registration_seed === 1`、`operation_kind IN ('create','restore')` 尚未确认归属、以及 `POST /deletion` 在存在未决配置时强制执行一次 `agent.deletion.preview` 安全核验（无论是否勾选删除工作区）；
  - 对 `gateway_applied` 未决操作先尝试有界收敛（复用 `R1-C3` 路径收敛），或明确在未动数据删除失败时如何避免破坏已生效配置的一致性。

#### `R1-C5` [CRITICAL]：审查安排与 Runbook 允许将跨组件用户旅程降级为孤立 Vite/Playwright 页面，违背真实产品旅程验证红线

- **具体位置**：`design.md` §本次审查安排（组 2）、§Runbook for Reviewer。
- **证据**：
  - `design.md` §本次审查安排组 2 写“起真实前端/IM 栈**或** Playwright 浏览器端到端跑通核心旅程”，§Runbook 服务表写“**无常驻服务**（测试与浏览器验证在隔离单测/Vitest/Playwright 进程内完成，如需完整隔离栈使用 `./scripts/e2e-down.sh` / `./scripts/e2e-up.sh`）”，驱动方式第 2 条写“启动前端 Vite 开发服务**或** Playwright 隔离页面走查”。
  - 本次改动横跨 Web/Desktop/iOS、IM Server、Node 与 DSH 四层真实协作链路，按 `change-design-reviewer/SKILL.md` 强制门禁，涉及跨组件用户旅程的 `product-journey-review` 不得降级为受控桩、单测或孤立前端页。
- **未修后果**：实施收口阶段审查者可仅靠 Vite + mock route 放行 `product-journey-review`，真实 IM + Node + DSH 联动链路（如真删等价路径工作区、真实 `waiting_idle` 开关反拨、真实节点围栏回滚免重启聊天）将失去端到端验收保障。
- **修订要求**：在 §本次审查安排组 2 与 §Runbook for Reviewer 中，明确将隔离真实栈（`./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`，真实 IM + Node + DSH + Web 浏览器入口）列为 `product-journey-review` 与 `frontend-experience-review` 的**必选验证环境**；仅对本机难以自然触发的特定故障分支（如 Windows `EPERM` 句柄占用或精确网络竞态窗口）补充标注为额外自动化单测/受控注入测试，不能替代真实栈旅程验收。

#### `R1-W1` [WARNING]：Feature 开关冷缓存解锁与同步中反拨的多项队列边界未闭合

- **具体位置**：`design.md` §关键决策 #5、§Milestones `M3`。
- **证据**：
  1. `spec.md` 要求“解除冷缓存/待确认整片预锁”，但 `apps/im-server/src/control-routes.ts:380-388` 在存在 `pendingOperation` 且 IM 内存 `catalogs` 未命中时直接返回 `live_capabilities: null`；而 `agent-capability-queue-store.ts:127,241` 与 iOS `AgentCapabilityQueueStore.swift:244,358` 在 `!capabilities` 时直接跳过投影与提交（因为 `changeCapability` / `sanitizeStaticToolAllowlist` 依赖能力目录的 `features` 依赖、`fixed_tools` 与 `workspace` 工具标记）。设计未说明冷缓存 + `pendingOperation` 时 `capabilities` 从何而来（例如 IM 是否回退一次非阻塞缓存预热或安全使用 `last_known` 有限目录，以及如何与 `docs/specs/im/agents-nodes.md:1272`“首屏数据不授予能力提交资格”协调）。
  2. 同 `targetKey` 并存“旧在途项（`item#1`）+ 新反拨 `queued` 项（`item#2`）”时，设计只描述了旧回执**晚到成功**，未定义旧回执**晚到失败**的处理：按现行 `agent-capability-queue-store.ts:375-395,563-570`，`item#1` 失败会转为 `phase: 'error'` 残留红字报错，即便用户早已反拨回原态且 `item#2` 已使最终期望与服务端一致；同时也未定义同 `targetKey` 两项并存时 UI 状态槽（`itemStates[key]`）的聚合优先级。
  3. 设计仅点名 `agent-behavior-fields.tsx`，遗漏了 Web 自动化页 `cron-enabled-toggle`（`agent-detail-page.tsx:2534`）以及 iOS `AgentConfigView.swift` 中除 `AgentFeatureRows` 外的定时/工具/技能开关禁用条件。
- **未修后果**：冷缓存打开待确认页面时开关要么点击无反应要么提交缺字段 PATCH；快速开→关反拨若首次开失败会在已关闭开关旁残留误导红字；自动化页/工具技能开关体验与能力页不一致。
- **修订要求**：明确冷缓存 + `pendingOperation` 的能力基线来源与安全约束；规定当同 `targetKey` 存在更新 `queued` 项时，旧在途项迟到失败静默丢弃并继续 drain 最新选择，明确 `itemStates` 聚合规则；把 Web 自动化页 `cron-enabled-toggle` 与 iOS 对应开关纳入 M3。

#### `R1-W2` [WARNING]：iOS 后台结果通知实际位于 `NanoIMApp.swift`，被设计、五端矩阵与 M3 遗漏

- **具体位置**：`design.md` §现状分析、§关键决策 #5、§五端对齐矩阵、§Milestones `M3`。
- **证据**：`src/IM/ios/NanoIM/App/NanoIMApp.swift:999-1055,1195-1217` 监听 `.crewdenAgentConfigUpdated` 并渲染 `configSettlementBanner`：其 `formatConfigChangedSummary` 按 `feature > tool > skill` 取主语且不识别 `main_runtime` / `model`；L1039 `let detail = isError ? eventMessage : permDetail` 直接展示服务端原始英文 `eventMessage`，且未读取 `data["error_code"]` 传给 `AgentCapabilityQueueStore.shared.markRejected`。该文件未被列入 `design.md` 任意章节。
- **未修后果**：iOS 用户离开配置页后收到引擎切换或能力开关失败通知时，仍会看到裸英文异常或错位标题，违背 `spec.md` 场景 4「后台延迟结算在离开配置页后以主动作名义通知」及五端一致验收标准。
- **修订要求**：将 `src/IM/ios/NanoIM/App/NanoIMApp.swift` 纳入设计与 M3 范围，同步主动作标题优先级（`main_runtime > model > feature > tool > skill > profile`）与 `error_code` 结构化人话报错映射。

#### `R1-W3` [WARNING]：关键旅程录屏计划与可见动态交互影响不相称

- **具体位置**：`design.md` §本次审查安排「关键旅程录屏」。
- **证据**：`feat-1247` 的核心可见交付包含 Feature 开关 Optimistic UI 即时反馈、同步中反拨防回跳、慢响应不弹回以及切引擎/删除失败反馈与重试——对应 `docs/development/journey-recording.md` 明确要求录屏的「失败反馈与重试」（如历史样例 `feat-926`）与「截图拍不出的闪烁、跳动、空白或点击无反应」两类场景。`design.md` 以截图替代 MP4 录屏，不符合 `change-design-reviewer/SKILL.md`「有可见旅程却写不录均作为 WARNING」的规范。
- **未修后果**：审查与交付时缺少动态过程证据，无法直观核验开关无闪烁、不回跳与无错位 Toast 弹出。
- **修订要求**：在 §本次审查安排「关键旅程录屏」中安排在隔离真实栈使用 Playwright 录制 1–2 段精简核心动态旅程 MP4（覆盖同步中反拨防回跳 + 切引擎报错折叠诊断/无错位 Toast + 删除状态收口），按 `docs/development/journey-recording.md` 保存至 `~/.cache/nano-evidence/journeys/feat-1247/`。

#### `R1-W4` [WARNING]：Delta-Spec 锚点失准且与既有删除/配置规范条款直接冲突

- **具体位置**：`design.md` §契约层增量 (delta-spec)。
- **证据**：
  1. `docs/specs/im/agents-nodes.md:1311-1340` 已有 `### Requirement: 所有者可以永久删除本人拥有的普通、Global 或个人助手 Agent`，其 Scenario `停止中、等待、失败和统一重试`（L1332）要求“在停止/清理任一阶段失败… **目标保持停止且不接收新工作**”。`design.md` 仅新增 `ADDED Agent 永久删除采用两阶段安全围栏与安全范围免修直删` 而不 `MODIFIED` 原 Requirement，会产生规范自相矛盾；同时需核对 L1272 `已保存配置的首次展示不等待节点能力检查` 与 L1664 `创建和变更主引擎前由所属电脑验证真实回复` 的适用条件变化。
  2. `docs/specs/gateway/service-lifecycle.md:431-462` 已有 `### Requirement: Agent 永久删除只清理目标独占数据，并以持久结果确认`，其 Scenario `中断后的重试`（L452）规定“节点保留禁止目标运行的状态”。同样应 `MODIFIED` 该现行 Requirement 而非另起冲突的 `ADDED`。
  3. `docs/specs/im/ios-client.md` 不存在名为「原生 Agent 设置与删除体验条款」的 Requirement（实际锚点如 `原生日常页面优先呈现任务内容与下一步`、`原生客户端提供 Agent 停用与重新启用控制`、`iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试`）。
- **未修后果**：实施归并 delta-spec 时出现重复或相互矛盾的规范条款，且 `docs-check` / 人工核对无法准确锚定 `ios-client.md`。
- **修订要求**：改为精确锚定上述既有 canonical Requirement 标题，用 `MODIFIED` 收窄/更新原冲突 Scenario 并保留仍适用的 Scenario。

#### `R1-W5` [WARNING]：前端诊断折叠/跳转/非阻断横幅共存交互未定稿，且 M1 漏列 `apps/im-server/src/db.ts` 与 `failure_stage` 持久化方案

- **具体位置**：`design.md` §关键决策 #2/#5、§接口与数据流、§Milestones `M1`/`M3`。
- **证据**：
  1. `design.md` 未写清三个直接影响双端实现一致性的前端交互决策：①「查看诊断信息」在 Web 底栏报错区、能力卡片失败槽及 iOS 中的折叠触发器与展开内容边界；② 报错命中删除阻断时“直达删除横幅/重试清理”的导航/滚动行为；③ 非阻断删除失败横幅（`state='failed', purged=false`）与底部 `AgentDeletionCard` 共存时的按钮布局与关闭/重试关系。
  2. `apps/im-server/src/schema.sql` 仅初始化新库，存量库升级的 `ALTER TABLE agent_deletions ADD COLUMN purged` 与历史行回填必须修改 `apps/im-server/src/db.ts`（M1 范围漏列）。此外，`agent_deletions` 现行表无 `failure_stage` 列（`agent-deletion.ts:255` 靠 `isConfirmedStopped` 推算 `'stop' | 'cleanup'`）；若 `stop` 失败后自动恢复 `enabled`（见 `R1-C1`），仅凭 `isConfirmedStopped` 已无法区分 `'stop'` 与 `'plan'`，必须在设计中明确新增 `failure_stage` 列持久化。
- **未修后果**：Web 与 iOS 的诊断展开与失败横幅交互各自发挥导致体验分裂；M1 遗漏 `db.ts` 迁移会导致存量数据库启动报错，且 `failure_stage` 无法准确还原 `'stop' | 'plan' | 'cleanup'`。
- **修订要求**：在 `design.md` 补充上述三项前端交互决策要点；在 §接口与数据流与 M1 范围中补入 `apps/im-server/src/db.ts` 幂等列迁移及 `agent_deletions.failure_stage` 列持久化定义。

### Recommendations

- **`R1-R1`**：复用既有 `sameCanonicalPath`（`packages/cli-runtime/src/knowledge/role-document.ts:37` 与 `packages/dsh-integration/src/knowledge/role-document.ts`），在其之上抽取共享的 `canonicalizePathForMatch` / `sameWorkspacePath` 工具（含断链祖先 `realpath` 回溯与跨平台盘符/大小写/分隔符归一），避免 `dsh-integration`、`apps/node`、`apps/im-server` 三处重复实现且规则漂移。
- **`R1-R2`**：Windows 文件占用优化除调高 `apps/node/src/platform-io.ts:57` 的 `renameWithRetry` 次数外，建议一并检视 `packages/dsh-integration/src/fs-retry.ts`（当前 6 次 × 30ms 线性退避，总计约 630ms）以及 `finalize()` 清理前对外部 CLI 子进程退出和 `HostEventLedger` SQLite 句柄关闭的显式等待，降低 Windows 杀毒/索引器干扰下的 `purge` 与 `rm(homeStash)` 偶发失败率。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 在 `design.md` §关键决策 #2、§接口与数据流及 M1/M3 中补齐 `agent_deletions.auto_stopped` / `failure_stage` / `purged` 字段与未动数据失败后自动恢复 `agent_lifecycle`（含解除 `stop_unconfirmed`），新增共享阻断查询 `hasBlockingAgentDeletion` 统一覆盖 IM 全仓 18+ 处查询，新增 `DELETE /im/v1/agents/:agent_id/deletion`（`settingsHttp.dismissDeletion`），收窄 Web/iOS `deleting` 锁仅作用于阻断态，并闭环非阻断失败行清理与 `POST /deletion/retry` 重验协议。
- **`R1-C2`**: `accepted` — 在 `design.md` §关键决策 #2/#3 及 §接口与数据流中将孤儿对账前移至 `relay-session.ts` 调用 `runtime.start()` 之前（热分区走 `agent.deletion.rollback` + `agent.enable`，`dormant` 分区走文件级 `reconcileDormantDeletionOwners` 不误唤 DSH，并补齐目录）；为 DSH `SessionDeletion.owners` 持久化 `purged` 标记防误回滚；在 `agent.deletion.orphan_incomplete` 补全可选 `workspace` 并规定 `purged === 1` 重试直接跳过 `stopping` 按原意图下发清理。
- **`R1-C3`**: `accepted` — 在 `design.md` §关键决策 #1 明确 `readLiveConfig()` 归属校验权威在 IM `existing` 与认证连接，目录迁移收敛直接 `markCommitted()` 并清 `registration_seed`/`pending_create_operation_id` 而不倒灌旧创建回执 `c`，同时兼容 `existing.workspace_is_default == null` 与脱离宿主 OS 的跨平台路径归一化。
- **`R1-C4`**: `accepted` — 在 `design.md` §关键决策 #4 明确待确认直删纳入 `ConfigOperations.serialized(agentId)` 串行，覆盖 `registration_seed === 1` 与未决 `create`/`restore` 全部不安全条件，无论是否勾选工作区均在 `POST /deletion` 强制调用 `agent.deletion.preview` 校验，并在未动数据删除失败后经实时配置收敛防双端分叉。
- **`R1-C5`**: `accepted` — 在 `design.md` §本次审查安排（组 2）与 §Runbook for Reviewer 明确 `./scripts/e2e-up.sh` 隔离真实栈（IM + Node + DSH + Web 浏览器）为 `product-journey-review` 与 `frontend-experience-review` 必选环境，移除退化为孤立 Vite/mock 页面的表述。
- **`R1-W1`**: `accepted` — 在 `design.md` §关键决策 #5 补齐冷缓存 + `pending_operation` 的持久化能力基线回退与异步探测、同 `targetKey` 更新 `queued` 项存在时静默丢弃旧在途项晚到失败并明确 `itemStates` 聚合优先级，同时将 Web 自动化页 `cron-enabled-toggle` 与 iOS 对应开关纳入 M3。
- **`R1-W2`**: `accepted` — 将 `src/IM/ios/NanoIM/App/NanoIMApp.swift` 纳入 §现状分析、§关键决策 #5、§五端对齐矩阵与 M3，同步主动作标题优先与结构化 `error_code` 人话错误映射。
- **`R1-W3`**: `accepted` — 在 `design.md` §本次审查安排「关键旅程录屏」补充隔离真实栈 Playwright 录制 1–2 段精简 MP4（保存至 `~/.cache/nano-evidence/journeys/feat-1247/`）。
- **`R1-W4`**: `accepted` — 在 `design.md` §契约层增量改为精确锚定 `docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md` 与 `docs/specs/im/ios-client.md` 的既有 canonical Requirement 标题并以 `MODIFIED` 更新冲突条款。
- **`R1-W5`**: `accepted` — 在 `design.md` §关键决策 #5 补齐诊断折叠、删除阻断跳转与非阻断失败横幅/底部删除卡共存交互；在 §接口与数据流与 M1 补齐 `apps/im-server/src/db.ts` 存量库迁移与 `failure_stage` 列持久化。
- **`R1-R1`**: `accepted` — 采纳抽取跨 OS 共享路径归一化与祖先 `realpath` 回溯辅助，避免三处重复漂移。
- **`R1-R2`**: `accepted` — 采纳同步扩展 `packages/dsh-integration/src/fs-retry.ts` 重试窗口及在 `finalize()` 前幂等关闭 Agent 目录句柄。


---

## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `e9f318fe-bf71-4caf-ae0d-9e09e1580c30`)
- **Target**: `docs/changes/feat-1247-agent-config-recovery-and-error-ux/design.md` (aligned to `spec.md` v1), branch `unit/feat-1247-agent-config-recovery-and-error-ux`, frozen commit `f59a1540a`
- **review_mode**: `delta`
- **mode_reason**: 本轮基于 Round 1 全部 10 项问题与 2 项建议的修订（`f0e81f935..f59a1540a`）逐项核实历史问题关闭情况，并重点审查修订新增的共享契约、依赖边界（`@nano/dsh-integration/client`）、生命周期状态枚举与冷缓存能力基线波及范围；未受影响的现状与需求对齐项沿用 Round 1 证据。
- **started_at**: `2026-12-29T14:53:41+09:00`
- **completed_at**: `2026-12-29T14:54:46+09:00`
- **duration**: `1m 5s`

### Verdict

**Issues Found** (`2 CRITICAL`, `1 WARNING`, `1 Recommendation`)

Round 1 的绝大部分核心缺陷（`R1-C3`、`R1-C4`、`R1-C5`、`R1-W2`、`R1-W3`、`R1-W4`、`R1-W5` 及 `R1-C1`/`R1-C2` 主体架构）均已高质量收口；但本轮修订在落地细节上新引入两处会直接撞红线/契约失败的阻断项与一处枚举字面量错误：
1. `reconcileDormantDeletionOwners` 放在 `@nano/dsh-integration`（`src/index.ts`）供 `apps/node` 调用，直接违反 `AGENTS.md` 与 `test_runtime_dependency_contract.py`；
2. 冷缓存 + `pendingOperation` 回退 `agent_settings_snapshots` 作 `live_capabilities` 与该表真实数据形态及 `docs/specs/im/agents-nodes.md` 契约矛盾；
3. `auto_stopped` 恢复 `agent_lifecycle` 写入的 `observed = 'starting'` 不在 `AGENT_LIFECYCLE_OBSERVED_STATES` 合法枚举中（应为 `'enabling'`）。

修订这三处局部精确点后即可闭环。

### Coverage 与证据

- **本轮增量与波及范围核查**：
  - 依赖边界核查：`tests/contract/test_runtime_dependency_contract.py:181-211`、`packages/dsh-integration/package.json:6-20`、`packages/dsh-integration/src/client.ts:1-60`（确认 `apps/node` 仅允许 import `@nano/dsh-integration/client`，禁止 import `@nano/dsh-integration` 根入口；`packages/product-contracts` 根入口在 `apps/node`、`apps/im-server`、`packages/dsh-integration` 均已放行，适合承载 `normalizeWorkspacePathForMatch`）。
  - 生命周期状态枚举核查：`packages/product-contracts/src/agent-lifecycle.ts:5-11` 与 `apps/im-server/src/agent-lifecycle.ts:100`（`AGENT_LIFECYCLE_OBSERVED_STATES = ['enabling','enabled','stopping','disabled','stop_unconfirmed']`，无 `'starting'`）。
  - 冷缓存能力快照核查：`apps/im-server/src/agent-settings.ts:57-146`、`apps/im-server/src/catalog-reads.ts:1-140`、`docs/specs/im/agents-nodes.md:402`（确认 `agent_settings_snapshots` 仅存 `configurationDisplay` 展示摘要而非 `AgentCapabilities`，且规范明确“IM 不在本地持久化该能力目录，有限展示信息不作为当前候选目录、保存校验或能力操作许可”）。
- **未受影响项**：`retained_from: Round 1` — 需求完整性与 `spec.md` v1 场景对齐、随包内置 Skills 不受影响判定（免 `agent-context-review`）、原型边界（无需额外 `prototype.html`）、`feat-1216`/`feat-1135`/`bugfix-1217` 历史基线均未变化。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §关键决策 #2 与 §接口与数据流已补齐 `auto_stopped`/`failure_stage`/`purged`、`hasBlockingAgentDeletion` 覆盖全仓 18+ 处、`DELETE /deletion`（`settingsHttp.dismissDeletion`）、收窄 Web/iOS `deleting` 锁及 `POST /deletion/retry` 两分支协议（但新引入的 `observed = 'starting'` 枚举错误另记为 `R2-W1`） | `closed` |
| `R1-C2` | `accepted` | `design.md` §关键决策 #2/#3 已将孤儿对账前移至 `runtime.start()` 前、补齐目录、为 DSH `owners` 持久化 `purged`、`orphan_incomplete` 补全 `workspace?` 且 `purged=1` 重试跳过 `stopping`（但新引入的 `reconcileDormantDeletionOwners` 导出位置违背依赖红线，另记为 `R2-C1`） | `closed` |
| `R1-C3` | `accepted` | `design.md` §关键决策 #1 明确 IM `existing` + 认证连接拥有归属权威、跨 OS 路径语法归一、`workspace_is_default == null` 兼容以及仅 `markCommitted()` + 清 `registration_seed`/`pending_create_operation_id` 防倒灌旧快照 | `closed` |
| `R1-C4` | `accepted` | `design.md` §关键决策 #4 已将待确认直删纳入 `ConfigOperations.serialized`、覆盖 `registration_seed === 1` 与 `create`/`restore`、强制 `agent.deletion.preview` 并在未动数据删除失败后经实时配置收敛防分叉 | `closed` |
| `R1-C5` | `accepted` | `design.md` §本次审查安排（组 2）与 §Runbook for Reviewer 已明确 `./scripts/e2e-up.sh` 隔离真实栈为 `product-journey-review` 与 `frontend-experience-review` 必选环境，无孤立 Vite/mock 退化口子 | `closed` |
| `R1-W1` | `accepted` | 同 `targetKey` 晚到失败静默丢弃、UI 状态槽聚合与 Web `cron-enabled-toggle`/iOS 对应开关已闭环；但冷缓存 + `pendingOperation` 回退 `agent_settings_snapshots` 方案与真实数据结构及规范冲突，升级并入 `R2-C2` | `still-open`（转 `R2-C2`） |
| `R1-W2` | `accepted` | `src/IM/ios/NanoIM/App/NanoIMApp.swift` 已纳入 §现状分析、§关键决策 #5、§五端对齐矩阵、§契约层增量与 M3 | `closed` |
| `R1-W3` | `accepted` | §本次审查安排「关键旅程录屏」已安排在隔离真实栈 Playwright 录制 1–2 段精简 MP4（保存至 `~/.cache/nano-evidence/journeys/feat-1247/`） | `closed` |
| `R1-W4` | `accepted` | §契约层增量已精确锚定 `docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md` 与 `docs/specs/im/ios-client.md` 的既有 canonical Requirement 标题并用 `MODIFIED` 收口冲突条款（随 `R2-C2` 修订冷缓存条款措辞即可） | `closed` |
| `R1-W5` | `accepted` | §关键决策 #5 已定稿 Web/iOS 诊断折叠、删除阻断跳转与两阶段横幅/底部删除卡共存交互；§接口与数据流与 M1 已补齐 `apps/im-server/src/db.ts` 存量库迁移与 `failure_stage` 列持久化 | `closed` |
| `R1-R1` | `accepted` | 已在 `packages/product-contracts` 规划跨 OS `normalizeWorkspacePathForMatch` 与祖先 `realpath` 回溯共享辅助 | `closed` |
| `R1-R2` | `accepted` | 已将 `packages/dsh-integration/src/fs-retry.ts` 与 `finalize()` 句柄释放纳入设计与 M1 | `closed` |

### Issues

#### `R2-C1` [CRITICAL]：`apps/node` 直接调用 `@nano/dsh-integration`（`src/index.ts`）导出的 `reconcileDormantDeletionOwners` 违反架构红线与 CI 依赖契约

- **具体位置**：`design.md` §现状分析（DSH 删除集成）、§关键决策 #3、§Milestones `M1`。
- **证据**：
  - `AGENTS.md` 架构红线明确规定：“`apps/node` 仅通过 `@nano/dsh-integration/client` 管理执行子进程”。
  - `tests/contract/test_runtime_dependency_contract.py:210` 的 `ALLOWED["apps/node"]` 仅包含 `"@nano/dsh-integration/client"`，不包含 `"@nano/dsh-integration"`；且 `packages/dsh-integration/src/index.ts` 顶层 import 大量 `@deepseek-ai/*` Cordis/DSH 运行时模块，绝不能被 Node 父进程直接加载。
  - `design.md` 将 `reconcileDormantDeletionOwners` 放在 `packages/dsh-integration/src/index.ts` 并让 `apps/node/src/relay-session.ts` 从 `@nano/dsh-integration` 调用。
- **未修后果**：M1 实施立即在 `test_runtime_dependency_contract.py` 失败，并把 DSH 运行时依赖链错误引入 Node 宿主进程。
- **修订要求**：将 `reconcileDormantDeletionOwners` 实现为不依赖 `@deepseek-ai/*` 运行时的纯文件模块（直接操作 `${dshHome}/storages/nano_agent_deletion/owners` 的 `per-record` 记录），并经 **`@nano/dsh-integration/client`**（`packages/dsh-integration/src/client.ts`）导出供 `apps/node` 调用（同步更新 §现状分析、§关键决策 #3 与 M1 范围）。

#### `R2-C2` [CRITICAL]：冷缓存 + `pendingOperation` 回退 `agent_settings_snapshots` 充当能力基线与真实表结构及现行规范直接冲突

- **具体位置**：`design.md` §关键决策 #5（Feature 开关冷缓存）、§契约层增量（`MODIFIED 已保存配置的首次展示不等待节点能力检查`）、§Milestones `M2`。
- **证据**：
  1. `apps/im-server/src/agent-settings.ts:57-146` 表明 `agent_settings_snapshots`（`section='configuration'`）仅持久化 `configurationDisplay(profile, live)` 展示摘要（仅含已选模型/工具/技能名称），**不包含完整 `AgentCapabilities` / `live_capabilities`**（缺失全量 `tools` 目录、`fixed_tools`、`source_group: 'workspace'`、`features[].requires`/`available`/`missing_tools`、`desktop_permissions`、`worker_runtimes`、`main_runtimes`），既无法通过 `GET /settings` 的 `live_capabilities` 契约校验，也无法支撑前端 `changeCapability` / `sanitizeStaticToolAllowlist` 计算有效 `PATCH /config` 载荷。
  2. `docs/specs/im/agents-nodes.md:402` 明确规定：“IM 不在本地持久化该能力目录……Agent 设置页可保留已成功取得的有限展示信息，供离线只读；这些信息带真实取得时间，不作为当前候选目录、保存校验或能力操作许可”。
- **未修后果**：按 `design.md` 将 `agent_settings_snapshots` 作为 `pendingOperation` 期间的能力基线会在运行时触发 schema 校验失败或生成缺依赖/丢工具的损坏 PATCH，同时破坏既有安全契约。
- **修订要求**：改为严格遵循「能力目录仅内存缓存、不落 IM 库」契约的冷缓存策略：
  1. 在 `apps/im-server/src/catalog-reads.ts` 与 `control-routes.ts` 中，节点在线且存在 `pendingOperation` 时：若 `catalogs.peek(exactScope)` 未命中，优先复用**同一认证连接**下的内存能力缓存（允许忽略 `pendingOperation` 期间的 `profile_version` 漂移，或回退该连接 `node.register` 已预热的同连接节点级内存目录 `agent_id: null`）；
  2. 若同连接内存完全冷启动（例如 IM 重启后首次打开且 `pendingOperation` 存在），直接触发一次只读 `readAgentCatalog(profile)`（只读检视不等待 `waiting_idle` 写入队列，且带既有超时上限）以实时拉回 `live_capabilities`（前端在首屏探测尚未返回前仅对尚无 `live_capabilities` 的能力块展示轻提示，探测返回即立即可拨，不借 `agent_settings_snapshots` 伪造能力目录）；
  3. 同步修正 `§契约层增量` 中 `已保存配置的首次展示不等待节点能力检查` 的 delta 描述。

#### `R2-W1` [WARNING]：未动数据失败恢复 `agent_lifecycle` 使用了非法枚举值 `observed = 'starting'`

- **具体位置**：`design.md` §关键决策 #2（生命周期恢复段落）。
- **证据**：`packages/product-contracts/src/agent-lifecycle.ts:5-11` 定义 `AGENT_LIFECYCLE_OBSERVED_STATES = ['enabling', 'enabled', 'stopping', 'disabled', 'stop_unconfirmed']`；`apps/im-server/src/agent-lifecycle.ts:100` 启用过渡态明确写入 `observed = 'enabling'`。`design.md` 写成了 `observed = 'starting'`。
- **未修后果**：写入 `'starting'` 会直接触发 `settingsHttp.lifecycle` 与 `nodeNotices['agent.lifecycle.apply']` 的 Zod 枚举校验失败及 iOS `AgentLifecycleObservedContract` 解码失败。
- **修订要求**：将 `observed = 'starting'` 修正为 `observed = 'enabling'`（并保持 `disabled_through_revision` 不回退）。

### Recommendations

- **`R2-R1`**：`design.md` §Runbook for Reviewer 中健康检查注明“端口从 `.e2e-state.json` 读取”，建议核对 `./scripts/e2e-up.sh` 实际产物路径（`docs/development/journey-recording.md` 标注为 `.e2e-ports.env` 中的 `IM_URL`），统一写为实际文件名，避免审查者查找端口走弯路。


### Author Resolutions (Round 2)

- **`R2-C1`**: `accepted` — 将无 `@deepseek-ai/*` 运行时依赖的纯文件级休眠孤儿对账辅助拆至 `packages/dsh-integration/src/dormant-deletion-owners.ts` 并从 `@nano/dsh-integration/client`（`src/client.ts`）导出，同步更新 `design.md` §现状分析、§既有约束、§关键决策 #3、§五端对齐矩阵与 M1，满足 `AGENTS.md` 与 `test_runtime_dependency_contract.py` 边界。
- **`R2-C2`**: `accepted` — 移除以 `agent_settings_snapshots` 充当能力目录的设计；在 `design.md` §关键决策 #5、§契约层增量与 M2 改为：在线存在 `pendingOperation` 时优先复用同连接实时能力目录，真正冷缓存时直接触发只读 `readAgentCatalog(profile)` 获取真实 `live_capabilities`，仅离线或读取失败时保留只读展示摘要，严格遵守 `docs/specs/im/agents-nodes.md` 展示快照不授予写许可的边界。
- **`R2-W1`**: `accepted` — 在 `design.md` §关键决策 #2 与 M1 将 `auto_stopped` 恢复 `agent_lifecycle` 的状态修正为合法枚举值 `observed = 'enabling'`。
- **`R2-R1`**: `accepted` — 在 `design.md` §Runbook for Reviewer 将健康检查命令统一为 `source .e2e-ports.env && curl -sf "$IM_URL/im/v1/health"`。


---

## Round 3

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `e9f318fe-bf71-4caf-ae0d-9e09e1580c30`)
- **Target**: `docs/changes/feat-1247-agent-config-recovery-and-error-ux/design.md` (aligned to `spec.md` v1), branch `unit/feat-1247-agent-config-recovery-and-error-ux`, frozen commit `2d35fcf6b`
- **review_mode**: `closure`
- **mode_reason**: 本轮修订（`f59a1540a..2d35fcf6b`）精准聚焦于关闭 Round 2 的 `R2-C1`、`R2-C2`、`R2-W1` 与 `R2-R1` 四项有界修订，无需求、架构或 Milestone 结构的额外变动；采用 `closure` 模式逐项核实闭环并复查波及点，其余部分沿用 Round 1 与 Round 2 证据。
- **started_at**: `2026-12-29T14:56:28+09:00`
- **completed_at**: `2026-12-29T14:56:43+09:00`
- **duration**: `15s`

### Verdict

**Approved** (`0 CRITICAL`, `0 WARNING`, `0 Recommendations`)

Round 1 与 Round 2 的全部阻断项、警告项与建议项均已准确落实且跨章节一致，无残余架构红线冲突、状态机缺口、契约错位或验收降级风险，方案已满足 Gate 2 退出标准，可进入 M1–M3 实施。

### Coverage 与证据

- **本轮闭环核实**：对照 `git diff f59a1540a..2d35fcf6b -- docs/changes/feat-1247-agent-config-recovery-and-error-ux/design.md` 逐行复核全部 9 处改动，并全文检索确认无残留旧表述（`observed = 'starting'`、持久化能力快照、`.e2e-state.json` 或 `apps/node` 误 import `@nano/dsh-integration` 根入口）。
- **未受影响项**：`retained_from: Round 1, Round 2` — 需求覆盖、两阶段删除状态机与共享阻断查询、防倒灌迁移收敛、`ConfigOperations.serialized` 串行安全直删、五端对齐（含 `NanoIMApp.swift`）、隔离真实栈验收与关键旅程 MP4 录屏安排、delta-spec 规范锚点及 Milestones 退出标准均已由 Round 1 与 Round 2 完整覆盖。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `accepted` | `design.md` §现状分析、§既有约束、§关键决策 #3、§五端对齐矩阵与 M1 均已将 `reconcileDormantDeletionOwners()` 拆入无 `@deepseek-ai/*` 运行时依赖的 `packages/dsh-integration/src/dormant-deletion-owners.ts` 并经 `@nano/dsh-integration/client`（`src/client.ts`）导出，完全符合 `AGENTS.md` 红线与 `tests/contract/test_runtime_dependency_contract.py:210` | `closed` |
| `R2-C2`（含原 `R1-W1` 冷缓存项） | `accepted` | `design.md` §关键决策 #5、§契约层增量（`MODIFIED 已保存配置的首次展示不等待节点能力检查`）与 M2 均已移除 `agent_settings_snapshots` 充当能力目录的方案，明确严守 `docs/specs/im/agents-nodes.md:402` 展示快照不授予能力写许可边界，改为优先复用同连接实时内存能力目录、真正冷缓存时触发只读 `readAgentCatalog(profile)` 拉取真实 `live_capabilities` | `closed` |
| `R2-W1` | `accepted` | `design.md` §关键决策 #2 与 M1 均已将 `auto_stopped` 恢复 `agent_lifecycle` 修正为 `observed = 'enabling'`，与 `packages/product-contracts/src/agent-lifecycle.ts:5-11` 及 `apps/im-server/src/agent-lifecycle.ts:100` 一致 | `closed` |
| `R2-R1` | `accepted` | `design.md` §Runbook for Reviewer 健康检查命令已统一为 `source .e2e-ports.env && curl -sf "$IM_URL/im/v1/health"` | `closed` |

### Issues

无。

### Recommendations

无。
