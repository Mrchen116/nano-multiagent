# Design Review: feat-1216-agent-deletion-ux-and-pa-deletion

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `13049495-34b2-4bea-9681-38bc9fb61ce9`)
- **Target**: `docs/changes/feat-1216-agent-deletion-ux-and-pa-deletion/` (`spec.md`, `design.md`, `prototype.html`, `specs/im/agents-nodes.md`, `specs/im/personal-agent.md`, `specs/gateway/service-lifecycle.md`, `milestones/M1`, `milestones/M2`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核验现状断言、跨层数据流、并发状态机、原型、delta-spec、五端矩阵、随包 Skill、审查安排与 Milestone 退出标准。
- **started_at**: `2026-12-28T16:13:36+09:00`
- **completed_at**: `2026-12-28T16:19:54+09:00`
- **duration**: `6m18s`

### Verdict

**Issues Found** (`5 CRITICAL` / `3 WARNING`)

### Coverage 与证据

- **现状断言与组装入口核实**：已对照实际运行代码核查共享契约（`packages/product-contracts/src/agent-deletion.ts`）、IM 服务端（`apps/im-server/src/{agent-deletion,agent-lifecycle,gateway,gateway-registration,personal-agent,conversation-access,messaging,message-records,contacts,contact-changes,pa-principal,evaluation}.ts`、`schema.sql`）、Node 节点与 DSH 集成（`apps/node/src/{agent-lifecycle-host,agent-deletion,agent-lifecycle,runtime-partitions,runtime-hosts,runtime-recovery,relay-session,relay-inbound,node-command-handlers,configuration}.ts`、`packages/dsh-integration/src/{index,client}.ts`）、Web/Desktop 前端（`src/IM/frontend/src/features/settings/agents/{agent-deletion,agent-lifecycle,agent-detail-page,agent-profile-page,agent-detail-navigation,personal-agent-entry,agent-directory,agents-rail-desktop,agents-list-page}.tsx`、`features/chat/{use-membership-cache,use-chat-list,chat-list-cache,chat-workspace-page}.*`）、iOS 原生端（`src/IM/ios/NanoIM/Features/Agents/{AgentLifecycleView,AgentConfigView,AgentsView,PersonalAgentManagementView}.swift`、`Features/Chat/{ChatListView,ChatEventProcessor}.swift`）及随包内置 Skills（`packages/personal-assistant/assets/skills/` 与 `assets/personal-skills/`）。发现多处现状断言与实际组装入口不一致（见 `R1-C1`–`R1-C5`）。
- **关键架构与复用判断**：
  - **认可部分**：① 由 IM 服务端在单一 SQLite 事务中编排「停用屏障 → `stopping` → 节点确认 `disabled` → `waiting_node` → `deleting` → `deleted`」的方向正确，既避免前端串联导致刷新/断网半成品态，又完整守住 `bugfix-1214` 的 Windows NTFS“先停稳再删目录”安全红线；② 复用 `AgentLifecycles` 停用事务、`AgentDeletionLedger` 检查点、`configuration.deletionWorkspace / removeAgent` 与 `pa_deletion_v1` 能力位协商，职责边界清晰、依赖方向符合 `AGENTS.md` 红线；③ 确认无需一次性数据库迁移（无破坏性 schema 变更）。
  - **缺陷部分**：Node ↔ DSH 分区边界上，`design.md` 试图直接对 `personal:<bindingId>:<epoch>` 分区复用 `ordinary` 的 `agent.deletion.plan/purge`，忽略了 `packages/dsh-integration` 对 `personal` 分区的显式禁用与 `prepareProfile({ agentDeletion })` 开关，也未处理 `DSH ↔ CLI` 混合历史 PA 的历史分区清理及 `runtime-recovery.ts` per-partition 消费者注销（见 `R1-C1`）。
- **前端原型与视觉走查**：已通过 `read_file` 实际核查 `prototype.html` 源码及 5 张渲染截图（`proto-1-running-config.png` 至 `proto-5-narrow-mobile.png`）。原型确实对应高耦合交互重构，满足“决策明确、环境真实、变化可辨、交互完整、场景可控”五项标准；克制卡片风格、统一「删除助手」文案、离线/旧版就地提示及 410px 窄屏无横向溢出均成立。**但原型 `P4 (must-match)` 展示的“助手列表恢复「尚未创建个人助手 / 创建个人助手」卡片”在现有 Web/iOS 助手列表代码中并不存在**（见 `R1-C2`），且现有 `agent-profile-page.tsx:93` 会在删除进行中直接卸载整个详情页破坏原型 `P3` 连续体验（见 `R1-C4`）。
- **Delta-spec 核对**：已逐条对照 `docs/specs/im/agents-nodes.md`、`docs/specs/im/personal-agent.md`、`docs/specs/gateway/service-lifecycle.md` 及 `docs/specs/gateway/personal-agent.md`。`specs/im/personal-agent.md` 新增条款清晰且 `docs/specs/gateway/personal-agent.md` 判 `no spec delta` 合理；但 `specs/im/agents-nodes.md` 与 `specs/gateway/service-lifecycle.md` 存在 canonical Requirement 标题不匹配及 `MODIFIED` 遗漏既有仍适用 Scenarios 的问题（见 `R1-W1`）。
- **五端对齐矩阵、随包 Skill、审查安排与录屏**：
  - `## 五端对齐矩阵` 5 端命名精确、`native-sync` / `shared` 处置与实际代码落点方向相符（待补齐 `R1-C1`–`R1-C4` 所漏文件）；`scripts/docs_check.py` 当前通过。
  - 审查安排已正确包含 `change-code-review` + `agent-context-review`（编组 1）与 `product-journey-review` + `frontend-experience-review`（编组 2，复用 `--profile daily` 真实 Chromium 现场）并安排了关键旅程录屏，无降级为纯静态/单测的阻断问题；仅需补充录屏保存落点约定与受控失败/旧节点验证分层（见 `R1-W3`）以及 `assets/personal-skills/` 核对（见 `R1-W2`）。

### Issues

#### `R1-C1` [CRITICAL] Node/DSH 侧 PA 删除在 `packages/dsh-integration` 与 `apps/node` 存在多处硬阻断与残留泄漏，设计漏掉核心改动落点

- **位置**：`design.md` §现状分析、§关键决策 #2、§接口与数据流 #2、§Milestones M1
- **证据**：
  1. `apps/node/src/runtime-hosts.ts:528` 调用 `prepareProfile(partitionHome, ..., { agentDeletion: partition.key === 'ordinary' })`，所有 `personal:<bindingId>:<epoch>` 分区启动时 `agentDeletion` 均为 `false`。
  2. `packages/dsh-integration/src/index.ts:212, 838, 2085, 2195` 在三处硬编码禁止 PA 执行删除：`initialize` 返回 `agentDeletion: !!deletion && !config.observationOnly && !personal.length`；`agent.deletion.plan` / `agent.deletion.purge`（`removeAgentExecution`）遇到 `config?.personal` 直接抛 `Error('Unknown ordinary product Agent')`；`agent.disable` 的 `historicalBindings` 分支遇到 `registered?.personal` 也直接抛 `Error('Scoped Agent deletion is unavailable')`。
  3. `apps/node/src/agent-lifecycle-host.ts:116-160` 的 `plan` / `purge` 硬编码调用 `runtime.startOrdinary()` 处理 `agent.deletion.history / disable / plan / purge`，对 DSH PA 或 `DSH ↔ CLI` 混合历史 PA 均未路由至对应 `personal:<bindingId>:<epoch>` 分区；且当 PA 当前已热切为外部 CLI（`mainRuntime !== 'dsh'`）并重启节点后，`RuntimePartitions.key(config)` 返回 `'cli-main'`，`runtime.partitions` 中并不存在该历史 `personal:` 分区实例，需显式按 `agent.personal` 构造历史分区键与目录 `join(home, 'pa', base64url(key))` 处理清理。
  4. `apps/node/src/runtime-recovery.ts:68-97, 108-112` 的 `knowledgeByPartition`、`workflowsByPartition`、`readyRecovery` 以及 `apps/node/src/runtime-hosts.ts:182` 的 `runningSessionsByPartition` 均按 `partition.key` 持有后台消费者与重试定时器，方案仅提及从 `runtime.partitions` / `supervisors` 卸载分区，未停止并清理这些 per-partition 消费者。
  5. `design.md` 的现状分析与 M1 范围完全未包含 `packages/dsh-integration` 与 `apps/node/src/runtime-recovery.ts`。
- **未修后果**：M1 按当前设计落地后，DSH PA 与混合历史 PA 删除必然在 DSH 侧直接报错失败；已删除 PA 的 `knowledgeByPartition` / `workflowsByPartition` 定时恢复会在节点内持续泄漏报错。
- **修订方向**：在 `design.md` 中明确 PA 分区删除方案并补齐 M1 改动落点——要么放开 `packages/dsh-integration` 对 `personal:` 分区的 `agentDeletion`（含 `prepareProfile`、`index.ts:838,2085,2195` 与对应契约测试）并在 `agent-lifecycle-host.ts` 按真实分区路由，要么明确论证利用 `personal:<bindingId>:<epoch>` 分区 1:1 独占性在确认停稳（`agent.disable`）并 `shutdown()` 释放句柄后直接回收整分区目录（同时确保 `cli-main` 账本、`agentHome`、宿主机资源及 `runtime-recovery` / `runningSessionsByPartition` 注销完全闭合，含混合历史 CLI PA 场景）。

#### `R1-C2` [CRITICAL] 「助手列表恢复创建个人助手入口」基于不成立的现状假设，Web/Desktop 与 iOS 助手列表均无 `binding === null` 时的创建入口

- **位置**：`design.md` §可复用能力、§接口与数据流 #4、§原型对齐契约 `P4`、§Milestones M2
- **证据**：
  - `spec.md`（场景 3 与验收标准）、`specs/im/personal-agent.md` 及 `prototype.html` `P4 (must-match)`（`proto-3-pa-post-delete.png` 左侧助手栏）均明确要求：PA 删除完成后，**聊天入口与助手列表（`/settings/agents` 及左侧 Rail）均立即恢复「尚未创建个人助手」状态并提供清晰的「创建个人助手」入口**。
  - `design.md` §可复用能力声称 Web/Desktop 与 iOS 的聊天列表与助手列表“原本就以 `GET /im/v1/personal-agent` 返回 `{ binding: null, policy: null, creation: null }` 作为判据，解绑并刷新缓存即可自然恢复创建入口”。
  - 核查实际源码发现**只有聊天侧栏具备该入口，助手列表两端均未实现**：
    - Web/Desktop：`src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx:67-93`（供 `agent-directory.tsx:45`、`agents-list-page.tsx`、`agents-rail-desktop.tsx` 复用）在 `binding === null && !state?.creation` 时返回空片段 `<>`，不渲染任何创建卡片或按钮；
    - iOS：`src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:62-84` 在 `binding == nil && personal?.creation == nil` 时同样不渲染任何创建 PA 入口（空态「新建助手」按钮仅打开普通助手创建 `AgentCreateView`）。
  - M2 文件范围未包含 `personal-agent-entry.tsx`、`agent-directory.tsx`、`agents-rail-desktop.tsx` 或 `AgentsView.swift`。
- **未修后果**：用户删除 PA 并自动返回 `/settings/agents`（或 iOS 助手列表）后，页面上看不到任何「创建个人助手」入口，直接违背 `spec.md` 验收标准与原型 `P4 (must-match)`。
- **修订方向**：在 `design.md` 与 M2 范围中明确补齐 Web/Desktop 助手目录（`personal-agent-entry.tsx` / `agent-directory.tsx`）与 iOS `AgentsView.swift` 在 `binding === null && !creation` 时的「尚未创建个人助手 / 创建个人助手」入口及目标创建流（如 Web 复用 `PersonalAgentDialog`、iOS 导航至 `PersonalAssistantSetup`），并考虑读取失败时不误显为未创建。

#### `R1-C3` [CRITICAL] iOS 端全部 PA 设置入口均未传递 `onDeleted`，按方案修改后 iOS 仍无法删除 PA 且缺少实时刷新链路

- **位置**：`design.md` §现状分析、§接口与数据流 #4（iOS）、§五端对齐矩阵（iOS）、§Milestones M2
- **证据**：
  1. `design.md` §4 指定：`AgentConfigView.swift` 改为 `deletionName: onDeleted == nil ? nil : (config?.display_name ?? agentID)`。
  2. 核查 iOS 全部 `AgentConfigView` 调用方：
     - `src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:442` 写死 `onDeleted: isPersonal ? nil : { deleted = true }`；
     - `src/IM/ios/NanoIM/Features/Agents/PersonalAgentManagementView.swift:236`（即 `AgentsView` 中 PA 卡片齿轮入口进入的主管理页）调用 `AgentConfigView(client: client, agentID: agentID, personal: true)`，**未传 `onDeleted`**；
     - `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift:245` 与 `src/IM/ios/NanoIM/Features/Chat/ChatWorkNavigation.swift:70` 同样未传 `onDeleted`。
  3. 在 `AgentsView -> PersonalAgentManagementView -> AgentConfigView` 两层栈中，即便补传 `onDeleted`，仅由 `AgentConfigView` 单次 `dismiss()` 会退回已失效的 `PersonalAgentManagementView`，需要父页同步退栈或联动刷新。
  4. `src/IM/ios/NanoIM/Features/Chat/ChatListView.swift:205-225` 的 `readPersonal()` 当前未监听 `.crewdenContactsInvalidated`（也无 PA 删除完成通知），且 `ChatEventProcessor.swift:87-94` 收到 `contacts.changed` 仅更新 `directory`；仅靠 3 秒场景轮询或手动下拉无法确保聊天页即时取消旧 PA 置顶并恢复创建入口。
  5. M2 范围未列出 `AgentsView.swift` 与 `PersonalAgentManagementView.swift`。
- **未修后果**：iOS 原生客户端上所有 PA 入口均依然看不到删除按钮，或删除后滞留失效页与旧 PA 置顶行。
- **修订方向**：在 `design.md` 与 M2 范围中纳入 `AgentsView.swift` 与 `PersonalAgentManagementView.swift`（含补齐 `onDeleted`、两层退栈收敛、是否同时在 `AgentLifecycleBrakeButton` 管理菜单提供删除入口），并明确 `ChatListView` / `AgentsView` 订阅 `.crewdenContactsInvalidated` 或专用删除通知立即调用 `readPersonal()` / `loadPersonal()`。

#### `R1-C4` [CRITICAL] Web 端两处现有代码路径未被方案处理：删除进行中会卸载详情页，且 `contacts.changed` 增量事件会绕过 PA 与会话缓存刷新

- **位置**：`design.md` §接口与数据流 #4（Web/Desktop）、§Milestones M2
- **证据**：
  1. **删除进行中误卸载整个详情页**：`src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx:93-97` 写有：
     `if (returnToList || (!workRequested && deletionState && deletionState !== "deleted")) { return <section ...><AgentDeletionStatus .../></section>; }`
     因为 `AgentProfilePage` 与其子组件 `AgentDetailPage` 共享 `["agent-deletion", self, agentId]` 缓存，一旦用户提交「停止并永久删除」（`state` 变为 `'stopping'` 或 `'waiting_node'`），`AgentProfilePage` 会立即卸载整个 `AgentDetailPage`（左侧 Rail、页头身份、Tab 与设置页全部消失），直接违背 `spec.md`（“页面直接展示连续的进度状态，无需中途切页”）、`design.md` §4 与原型 `P3`。该兜底分支仅应在 `!agent`（联系人条目已不可用）时触发。
  2. **`contacts.changed` 增量分支早退导致 PA/会话缓存不刷新**：`apps/im-server/src/agent-deletion.ts:119` 调用 `captureContactChanges`，而 `apps/im-server/src/contact-changes.ts:66` 广播的是**带 `contact_delta`** 的 `contacts.changed`；但 `src/IM/frontend/src/features/chat/use-membership-cache.ts:108-111` 在 `if (event.eventType === "contacts.changed" && event.contactDelta)` 内执行 `directory.apply(event.contactDelta); return;` 后直接早退，不会刷新 `["personal-agent"]` 与 `["chat", "conversations"]`（原 PA 置顶状态与已删除会话标志在另一窗口或聊天页不会自动收敛）。
  3. `design.md` §4 引用了 `clearPersonalAgentCache`，但 `src/IM/frontend/src/features/chat/chat-list-cache.ts` 当前并无该函数（且未纳入 M2 文件范围）；需明确新增对应 IndexedDB 清理/覆盖方法并在 PA 删除完成与 `contacts.changed`（含 delta 分支）中一并触发。
- **未修后果**：Web/Desktop 点击运行中直删瞬间页面跳白；多窗口/聊天页在 PA 删除后仍滞留旧 PA 置顶行与离线快照。
- **修订方向**：在 `design.md` §4 与 M2 范围补充 `chat-list-cache.ts`，明确修复 `agent-profile-page.tsx:93` 的早退条件（仅 `!agent` 时兜底接管），以及在 `use-membership-cache.ts` 的 `contacts.changed` **delta 与非 delta 两条分支**中处理 `["personal-agent"]`、`["chat", "conversations"]` 与离线 PA 快照的刷新/清理。

#### `R1-C5` [CRITICAL] IM 服务端 PA 删除的 SQL 表结构、未激活 PA 门禁、重试与重连能力校验存在设计缺口

- **位置**：`design.md` §关键决策 #2、§接口与数据流 #3
- **证据**：
  1. **`pa_reply_drafts` 无 `binding_id` 列**：`apps/im-server/src/schema.sql:782` 定义 `pa_reply_drafts(message_id PRIMARY KEY, target_conversation_id, source_message_id, field_name)`，不存在 `binding_id` 或 `agent_id` 列；不能按 `WHERE binding_id=?` 删除，需通过 `messages` 关联旧 PA 发送者或旧 PA 私聊 `conversation_id` 清理。
  2. **未排除 `personal_agent_bindings.status !== 'active'` 的未完成创建 PA**：`apps/im-server/src/gateway.ts:613` (`requireAgent`) 对 PA 调用 `personal.authority()`，而 `apps/im-server/src/personal-agent.ts:171` 仅放行 `b.status = 'active'`。若一个 `status = 'pending'` 的 PA 通过 `eligibility()` 进入 `stopping`，节点回报 `agent.lifecycle.report` 会在 `requireAgent` 被 403 `personal_binding_not_authorized` 拒绝并永久卡死。`eligibility()` 须对 `status !== 'active'` 的 PA 返回 `agent_deletion_unavailable`（仍走既有未完成创建恢复/放弃路径）。
  3. **重试与重连缺少 `pa_deletion_v1` / `agent_lifecycle_v1` 与连接有效性校验，且未明确 `failure_stage` 派生规则**：
     - 现有 `apps/im-server/src/agent-deletion.ts:219` 在 `retryDeletion` 仅检查 `nodes.get(node_id)?.agent_deletion_v1`，未校验 `socket.readyState === 1 && ctx.gateway.valid(conn)`，也未对 PA 校验 `pa_deletion_v1`、对停止阶段重试校验 `agent_lifecycle_v1` 并在事务中将 `agent_lifecycle.observed` 从 `stop_unconfirmed` 重置为 `stopping`；
     - `apps/im-server/src/gateway-registration.ts:259, 294` 的 `resumableAgentDeletions` 下发与心跳补发，若节点降级失去 `pa_deletion_v1`，也不应向该节点重发 PA 删除指令；
     - `design.md` 声称不改数据库表结构，却在契约中新增 `operation.failure_stage`，应明确 `failure_stage` 是由 `agent_deletions.state === 'failed'` 结合 `agent_lifecycle` 是否已确认停稳实时派生（无需加列）。
  4. **原 PA 私聊取消置顶与未引用 `pa_operations` 清理边界**：建议在 `purgeCenterExecution` 中显式将旧 PA 私聊对应的 `conversation_participants.is_pinned` 置 `0`（防止历史手工置顶残留在顶部），并删除未被 `pa_delegated_messages` 引用的旧 `pa_operations` 行（而非仅将其标记 `invalidated` 却永久保留含隐私证据的 `evidence_json` / `payload_json`）。
- **未修后果**：M1 实施时出现 SQL 列不存在报错、`pending` PA 卡死在 `stopping`、旧节点在重连/重试路径收到 PA 删除指令、或停止阶段重试无法重新驱动节点停机。
- **修订方向**：在 `design.md` §关键决策 #2 与 §接口与数据流 #3 补齐上述 4 条精确规则。

---

#### `R1-W1` [WARNING] Delta-spec 锚定失准且 `MODIFIED Requirements` 遗漏既有仍适用的 Scenarios

- **位置**：`specs/im/agents-nodes.md`、`specs/gateway/service-lifecycle.md`
- **证据**：
  1. `specs/im/agents-nodes.md:5` 在 `MODIFIED` `### Requirement: 真人管理者可以独立启用和停用 Agent` 下仅保留并改名了 1 个 Scenario，遗漏了 canonical `docs/specs/im/agents-nodes.md:1117-1139` 中仍适用的 Scenario 1（`从 Agent 顶部入口触发停用与一键启用`——且该 Scenario 中顶部入口也应同步为「管理 ▾ → 停用助手」）与 Scenario 3（`非管理者和 Agent 自身`）。
  2. `specs/im/agents-nodes.md:14` 在 `## MODIFIED Requirements` 下写了新标题 `### Requirement: 所有者可以永久删除本人拥有的普通、Global 或个人助手 Agent`，而 canonical `docs/specs/im/agents-nodes.md:1277` 的原名为 `### Requirement: 所有者可以永久删除已确认停止的普通或 Global Agent`，标题不匹配 canonical anchor。
  3. `specs/gateway/service-lifecycle.md:5` 在 `## MODIFIED Requirements` 下写了新标题 `### Requirement: 节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI、个人助手及混合历史 Agent`，与 canonical `docs/specs/gateway/service-lifecycle.md:487` 原名（无「、个人助手」）不匹配，且遗漏了该 Requirement 下原有的 3 个仍适用 Scenarios；同时 canonical `docs/specs/gateway/service-lifecycle.md:394` 的 `### Requirement: Agent 永久删除只清理目标独占数据，并以持久结果确认` 中“普通或 Global Agent”的措辞尚未同步涵盖 PA。
- **未修后果**：收尾按 `MODIFIED` 归并时会因找不到精确锚点或整段替换而静默丢失现行有效契约条款。
- **修订方向**：严格锚定 canonical Requirement 原标题（如需改名显式使用 `## RENAMED Requirements`），并在每个 `MODIFIED` Requirement 下完整保留仍适用的既有 Scenarios（同步必要的入口措辞与 PA 覆盖）。

#### `R1-W2` [WARNING] 随包内置 Skill 核对遗漏 `assets/personal-skills/` 下的 PA 管理指引核查

- **位置**：`design.md` §现状分析、§接口与数据流 #5、§Milestones M1
- **证据**：本仓随包内置 Skill 分布在 `packages/personal-assistant/assets/skills/` 与 `packages/personal-assistant/assets/personal-skills/` 两处。`design.md` 仅识别了 `assets/skills/nanoassistant-docs/references/web-im-and-agents.md:74`，未核对 `assets/personal-skills/nano-agent-management/SKILL.md:77`（指引主人去设置页删除）与 `assets/personal-skills/nano-agent-creation/SKILL.md:43`（写有“删除或跨机迁移请前往设置页”）。
- **未修后果**：主 PA 被问及“怎么删除我配错的助手 / 个人助手”时，仍可能按旧指引让用户翻找不存在的迁移入口或未说明可在概览页头「管理 ▾」直接停删并支持 PA 删除重建。
- **修订方向**：在 `design.md` §5 明确核对 `nano-agent-management` 与 `nano-agent-creation` 的文案一致性（需要微调则纳入 M1，确认不变则记录依据），确保与 `nanoassistant-docs` 口径统一且维持“PA 不可代删”边界。

#### `R1-W3` [WARNING] 关键旅程录屏保存规范与受控异常/旧节点场景的验证分层不够明确

- **位置**：`design.md` §本次审查安排、§Runbook for Reviewer、§Milestones M2
- **证据**：
  1. `design.md` 未写明录屏遵循 `docs/development/journey-recording.md` 保存至 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/`（含 `README.md` 章节与版本 SHA、不入仓、仓内不写 Markdown 链接）。
  2. 编组 2 将“配置异常态、离线可见原因提示、失败重试”与正常 `--profile daily` 旅程并列写在同一个真实 Chromium 隔离现场中，但未说明如何在该现场可复现地构造“旧版本节点（无 `pa_deletion_v1`）”、“能力目录超时不阻塞删除”与“停止/清理中途失败原地重试”。
- **未修后果**：M2 实施者与编组 2 审查者执行验收时可能因 `--profile daily` 无法直接制造旧版节点或清理失败而在证据方法上产生扯皮或漏验。
- **修订方向**：在 `design.md` §本次审查安排与 Runbook 中明确：① 录屏落点与交付约定；② 真实 `--profile daily` Chromium 重点覆盖运行中一键停删、取消保留草稿、离线可见原因（停掉目标节点观察 UI）、PA 删除转只读历史并重建全新 PA 及 410px 窄屏；③ 旧节点 `pa_deletion_v1` 拒绝、能力目录刷新超时不阻塞删除、停止/清理阶段失败重试则由可复现的 IM/Node 集成测试 + 前端组件/路由测试精确闭环。

### Recommendations

- **`R1-R1`**：`prototype.html` 窄屏截图（`proto-5-narrow-mobile.png`）中，页头副标题 `Windows-Workstation · 设备在线` 的「设备在线」在 410px 宽度下被折成「设备在 / 线」两行；实际前端实现建议为设备状态短语增加 `white-space: nowrap`。
- **`R1-R2`**：当前 `AgentLifecycleChatNotice`（Web `agent-lifecycle.tsx:100` 与 iOS `AgentLifecycleView.swift:320`）在 `deleted = true` 时仅展示 `名称 · Agent 已删除`，未附副文案；`spec.md` 场景 3 与验收标准提到“界面明确提示该助手已删除、不再处理新消息”，建议顺手在两端 `deleted` 提示中补充简短副文案（如「历史消息保留为只读，不再处理新消息。」），让旧 PA 与普通已删除助手私聊体验更完整。


### Author Resolutions

- **`R1-C1` (`accepted`)**：核实 `apps/node/src/runtime-hosts.ts:528`、`packages/dsh-integration/src/index.ts:212,838,2085,2195`、`apps/node/src/agent-lifecycle-host.ts:116-160` 及 `apps/node/src/runtime-recovery.ts:68-112` 均属实。已在 `design.md`（§现状分析、§关键决策 #2、§接口与数据流 #2、§五端对齐矩阵、§Milestones M1）与 `specs/gateway/service-lifecycle.md` 改为采用「1:1 独占 PA 分区整区停机卸载 + 回收目录」方案：不调 `runtime.startOrdinary()` 也不改 `packages/dsh-integration`；在 `purge` 阶段注销 `runtime-recovery.ts` 的 `disposePartition(key)` 与 `runningSessionsByPartition` 后 `await partition.runtime.shutdown()` 释放全部句柄并移除分区；`finalize` 按确定性 `personalPartitionKey` 使用 `renameWithRetry` 回收 `join(home, 'pa', base64url(key))` 目录（覆盖 DSH PA、CLI PA 与混合历史 PA，且零 API 节点不启动多余 DSH 进程）。已补齐 `runtime-recovery.ts` 至 M1 范围。
- **`R1-C2` (`accepted`)**：核实 `personal-agent-entry.tsx:67-93` 与 `AgentsView.swift:62-84` 在 `binding === null && !creation` 时确实均未渲染创建入口。已在 `design.md`（§现状分析、§可复用能力、§关键决策 #3、§接口与数据流 #4、§现有 UX grounding、§Milestones M2）显式补齐 Web/Desktop（`personal-agent-entry.tsx` / `agent-directory.tsx` / `agents-list-page.tsx` / `agents-rail-desktop.tsx`，复用 `PersonalAgentDialog`）与 iOS（`AgentsView.swift`，导航至 `PersonalAssistantSetup`）在 `binding === null && !creation && !failed` 时的「尚未创建个人助手 / 创建个人助手」入口。
- **`R1-C3` (`accepted`)**：核实 `AgentsView.swift:442`、`PersonalAgentManagementView.swift:236`、`AgentActivityView.swift:245`、`ChatWorkNavigation.swift:70` 与 `ChatListView.swift:205-225` 均属实。已在 `design.md`（§现状分析、§关键决策 #3、§接口与数据流 #4、§五端对齐矩阵、§Milestones M2）将上述文件全部纳入 M2，明确全入口补传 `onDeleted`、两层退栈收敛及通过 `.crewdenContactsInvalidated` 驱动 `ChatListView` 与 `AgentsView` 即时刷新 `/im/v1/personal-agent`。
- **`R1-C4` (`accepted`)**：核实 `agent-profile-page.tsx:93-97`、`use-membership-cache.ts:108-111` 与 `chat-list-cache.ts` 均属实。已在 `design.md`（§现状分析、§关键决策 #3、§接口与数据流 #4、§Milestones M2）明确：① `agent-profile-page.tsx:93` 仅在 `!agent` 时兜底接管，保持运行中直删的页内连续进度；② `use-membership-cache.ts` 在 `contacts.changed` 的 delta 与非 delta 两条分支均刷新 `["personal-agent"]` 与 `["chat", "conversations"]`；③ 将 `chat-list-cache.ts` 纳入 M2 并新增 `clearPersonalAgentCache`。
- **`R1-C5` (`accepted`)**：核实 `schema.sql:782`、`gateway.ts:613`、`agent-deletion.ts:219` 及 `gateway-registration.ts:259,294` 均属实。已在 `design.md` §接口与数据流 #3 与 §Milestones M1 逐项补齐：① `pa_reply_drafts` 通过 `messages` 关联清理；② `eligibility()` 排除 `status !== 'active'` 的 `pending` PA；③ `retryDeletion` 校验连接有效性、`pa_deletion_v1` / `agent_lifecycle_v1` 并按停稳态重置 `agent_lifecycle.observed`；④ `resumableAgentDeletions` 重连/心跳补发按 `pa_deletion_v1` 过滤；⑤ 明确 `failure_stage` 由 `agent_lifecycle` 实时派生不改表结构；⑥ 清理旧 PA 私聊 `is_pinned=0` 并删除未被 `pa_delegated_messages` 引用的旧 `pa_operations`。
- **`R1-W1` (`accepted`)**：已修订 `specs/im/agents-nodes.md`（使用 `## RENAMED Requirements` 显式重命名并完整保留 `真人管理者可以独立启用和停用 Agent` 全部 3 个 Scenarios）与 `specs/gateway/service-lifecycle.md`（精确锚定 `Agent 永久删除只清理目标独占数据，并以持久结果确认` 与 `节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI 及混合历史 Agent` 原标题并完整保留所有既有 Scenarios）。
- **`R1-W2` (`accepted`)**：已核实 `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md:77` 与 `nano-agent-creation/SKILL.md:43`，将两者同步纳入 `design.md` §现状分析、§接口与数据流 #5 与 M1 范围，统一删除与 PA 换电脑重建引导口径并保持“PA 不可代删”边界。
- **`R1-W3` (`accepted`)**：已在 `design.md` §本次审查安排、§Runbook for Reviewer 与 M2 退出标准明确录屏遵循 `docs/development/journey-recording.md` 落盘至 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/`（含 `README.md` 与 SHA、不入仓），并清晰划分 `--profile daily` 真实 Chromium 实测与受控自动化测试的验证分层。
- **`R1-R1` (`accepted`)**：已在 `prototype.html` 与 `design.md` §4 / M2 中为设备状态短语增加 `white-space: nowrap`。
- **`R1-R2` (`accepted`)**：已在 `design.md` §4、M2 及 `specs/im/agents-nodes.md` 中同步为 Web 与 iOS `AgentLifecycleChatNotice` 的 `deleted` 态补充「历史消息保留为只读，不再处理新消息。」副文案。


## Round 2

### Metadata

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `13049495-34b2-4bea-9681-38bc9fb61ce9`)
- **Target**: `docs/changes/feat-1216-agent-deletion-ux-and-pa-deletion/` (`design.md`, `specs/im/agents-nodes.md`, `specs/gateway/service-lifecycle.md`, `prototype.html`, `design-review.md`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订均为针对 Round 1 全部 findings（`R1-C1`–`R1-C5`、`R1-W1`–`R1-W3`、`R1-R1`–`R1-R2`）的有界设计变更与契约锚定修正；需求边界（`spec.md`）、`specs/im/personal-agent.md`、IM 单事务停删主干与无一次性迁移结论均未变动，沿用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-28T16:25:37+09:00`
- **completed_at**: `2026-12-28T16:26:45+09:00`
- **duration**: `1m08s`

### Verdict

**Approved** (`0 CRITICAL` / `0 WARNING`)

### Coverage 与证据

- **变更与波及范围复核**：
  - **Node ↔ DSH PA 1:1 独占分区卸载方案（`R1-C1`）**：核实 `apps/node/src/runtime-hosts.ts:399-403, 479-504` 与 `agent-lifecycle-host.ts:168-171`，PA 分区的全部 DSH 执行数据均物理隔离在 `join(home, 'pa', base64url(key))`，宿主机凭据/调度/MCP/交接已由 `hostScheduler / handoffStore / hostCredentialVault / hostDynamicMcp` 清理，`agentHome` 由 `configuration.removeAgent` 回收；`supervisor.shutdown()` 触发的 `onUnavailable` 对非 `ordinary` 分区不影响节点 `lifecycle.ready`。修订后方案绕开 `packages/dsh-integration` 的 `ordinary` 删除硬阻断、不增加 runtime patch、且在零 LLM API 节点删除 CLI PA 时不拉起多余 DSH 进程，架构更简洁安全。
  - **IM 服务端 PA 表清理、未激活 PA 门禁与重试/重连规则（`R1-C5`）**：逐条核对 `design.md` §接口与数据流 #3 与 `schema.sql`、`gateway.ts`、`gateway-registration.ts`、`agent-deletion.ts`，SQL 清理顺序、无 `binding_id` 的 `pa_reply_drafts` 关联删除、`status !== 'active'` 门禁、`retryDeletion` 能力位与停机状态重置、`resumableAgentDeletions` 能力位过滤、`failure_stage` 派生、旧 PA 私聊 `is_pinned=0` 及未引用 `pa_operations` 清理均已闭合。
  - **Web/Desktop 与 iOS 助手列表创建恢复、全入口 `onDeleted`、两层退栈与缓存收敛（`R1-C2`–`R1-C4`）**：核实 `design.md` §现状分析、§接口与数据流 #4、§五端对齐矩阵与 M2 文件范围已完整纳入 Web `personal-agent-entry.tsx` / `agent-directory.tsx` / `agents-list-page.tsx` / `agents-rail-desktop.tsx` / `chat-list-cache.ts` 与 iOS `AgentsView.swift` / `PersonalAgentManagementView.swift` / `AgentActivityView.swift` / `ChatWorkNavigation.swift` / `ChatListView.swift` / `ChatEventProcessor.swift`，并修复 `agent-profile-page.tsx:93` 早退卸载与 `use-membership-cache.ts:108` delta 刷新缺口。
  - **Delta-spec 锚定与 `MODIFIED` 保留（`R1-W1`）**：逐条对照 `docs/specs/im/agents-nodes.md`（lines 1117, 1277）与 `docs/specs/gateway/service-lifecycle.md`（lines 394, 487），`specs/im/agents-nodes.md` 已用 `## RENAMED Requirements` 显式锚定改名并保留全部 3 个既有启停 Scenarios；`specs/gateway/service-lifecycle.md` 已精确锚定两个 canonical 原标题并完整保留原有 4+3 个 Scenarios；`python3 scripts/docs_check.py` 通过（260 sources, 77 routes）。
  - **随包内置 Skills、录屏落点与验证分层（`R1-W2`、`R1-W3`）**：核实 `packages/personal-assistant/assets/personal-skills/{nano-agent-management,nano-agent-creation}/SKILL.md` 已纳入 §5 与 M1；录屏目录 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/` 与编组 1（受控自动化）/ 编组 2（`--profile daily` 真实 Chromium）分层清晰。
  - **视觉刷新复查（`R1-R1`）**：已通过 `read_file` 重新核查刷新后的 `proto-5-narrow-mobile.png`，410px 窄屏下「设备在线」单行完整呈现，无折行无横向溢出。
- **未受影响项**：`spec.md` 需求覆盖、`specs/im/personal-agent.md`、IM 单事务停删主干、原型 `P1`–`P3` 桌面/弹窗/离线视觉呈现与无一次性迁移结论均未变动（`retained_from: Round 1`）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`（改用 1:1 独占 PA 分区整区 `shutdown()` + `disposePartition` + 目录回收，纳入 `runtime-recovery.ts` 至 M1） | `design.md` §现状分析、§关键决策 #2、§接口与数据流 #2、§五端对齐矩阵、§Milestones M1；`specs/gateway/service-lifecycle.md`；已对照 `runtime-hosts.ts` 与 `agent-lifecycle-host.ts` 核实无残留与句柄安全 | `closed` |
| `R1-C2` | `accepted`（补齐 Web/Desktop 助手目录与 iOS `AgentsView` 的「创建个人助手」入口并纳入 M2） | `design.md` §现状分析、§可复用能力、§关键决策 #3、§接口与数据流 #4、§现有 UX grounding、§Milestones M2 | `closed` |
| `R1-C3` | `accepted`（补齐 iOS 全部 `AgentConfigView` 调用方 `onDeleted`、两层退栈与 `.crewdenContactsInvalidated` 实时刷新） | `design.md` §现状分析、§接口与数据流 #4、§五端对齐矩阵、§Milestones M2（已纳入 `AgentsView.swift`、`PersonalAgentManagementView.swift`、`AgentActivityView.swift`、`ChatWorkNavigation.swift`） | `closed` |
| `R1-C4` | `accepted`（修复 `agent-profile-page.tsx:93` 仅 `!agent` 兜底、`use-membership-cache.ts` delta/非 delta 双分支刷新、新增 `clearPersonalAgentCache`） | `design.md` §现状分析、§关键决策 #3、§接口与数据流 #4、§Milestones M2（已纳入 `chat-list-cache.ts`） | `closed` |
| `R1-C5` | `accepted`（补齐 `pa_reply_drafts` 关联删、`pending` PA 门禁、`retryDeletion` 与 `resumableAgentDeletions` 能力校验、`failure_stage` 派生、`is_pinned=0` 与未引用 `pa_operations` 清理） | `design.md` §现状分析、§接口与数据流 #1/#3、§风险与回退、§Milestones M1 | `closed` |
| `R1-W1` | `accepted`（规范 `RENAMED` / `MODIFIED` 锚定并补全所有既有仍适用 Scenarios） | `specs/im/agents-nodes.md`、`specs/gateway/service-lifecycle.md` 对照 canonical spec 核验一致，且 `python3 scripts/docs_check.py` 通过 | `closed` |
| `R1-W2` | `accepted`（纳入 `assets/personal-skills/{nano-agent-management,nano-agent-creation}/SKILL.md` 至 §5 与 M1） | `design.md` §现状分析、§接口与数据流 #5、§本次审查安排、§Milestones M1 | `closed` |
| `R1-W3` | `accepted`（明确录屏落盘目录约定与编组 1/2 验证分层） | `design.md` §本次审查安排、§Runbook for Reviewer、§Milestones M2 | `closed` |
| `R1-R1` | `accepted`（`white-space: nowrap` 避免窄屏设备状态折行） | 复查刷新后截图 `proto-5-narrow-mobile.png`，「设备在线」单行完整显示 | `closed` |
| `R1-R2` | `accepted`（Web/iOS `AgentLifecycleChatNotice` `deleted` 态补充只读副文案） | `design.md` §接口与数据流 #4、§Milestones M2 与 `specs/im/agents-nodes.md` | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：在 M1 实现 Node 端 PA 分区清理时，考虑“节点在 `purge` 标记 `runtimePurged = true` 之后、`finalize` 删除 `join(home, 'pa', base64url(key))` 目录之前意外崩溃并重启”的极端恢复窗口：建议让 `RuntimePartitions.start()` 跳过 `retired` 状态的 `personal:` 分区（或由 `finalize` 在 `renameWithRetry` 回收目录前幂等确保对应分区已 `shutdown()`），避免重启后 `runtime.start()` 抢先拉起已退出的 PA 分区导致 Windows 下的重试遇到文件句柄占用。


### Post-Approval Copy Cleanup (Retained)

- **Diff**: 按用户复查反馈精简 `prototype.html` 中「管理 ▾」下拉菜单（移除「示例静态项」与正常态下多余副标题，统一单行「图标 + 文案」，仅在禁用态保留不可用原因提示），并将 `prototype.html`、`design.md`、`specs/im/agents-nodes.md` 中菜单项文案 `删除助手…` 统一去掉省略号为 `删除助手`。
- **Retained 依据**: 仅涉及菜单文案去冗余与原型演示杂项清理，未改变任何架构、协议、状态机、功能范围或验收契约；`./scripts/docs-check` 与刷新后的桌面/离线/窄屏原型截图均已复验通过，Round 2 `Approved` 裁决继续有效。
