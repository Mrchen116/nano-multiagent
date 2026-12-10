# Design Review: feat-926-agent-health-and-failure-feedback

## Round 1

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `dc670820-75a6-4f8e-90c7-3e21a752a6cd`)
- **Review Target**: `docs/changes/feat-926-agent-health-and-failure-feedback/` (`spec.md` v1, `design.md`, and 5 delta-specs under `specs/`), verified against worktree `.worktrees/feat-926-agent-health-and-failure-feedback` at base commit `b0f31c855` (`origin/develop`)
- **review_mode**: `full`
- **mode_reason**: R1 初次 Gate 2 独立设计审查，覆盖全部现状断言、架构与接口决策、用户与隐私约束、5 份 delta-spec、五端对齐矩阵、专项设计审查（`agent-context-review` 与 `frontend-experience-review` 设计模式）及 Milestone。
- **started_at**: `2026-12-10T20:17:24+09:00`
- **completed_at**: `2026-12-10T20:23:30+09:00`
- **duration**: `6m06s`

### Verdict

**Changes Requested** — `3 CRITICAL` / `3 WARNING`

整体方向（保留 `status: 'online' | 'offline'` 叠加 `health`、以持久 `agent_processing_failed` 系统提示替代将发送方原消息倒退标红、按 `health_epoch` 单向防循环退信、不重复建设 `model_fallbacks`）架构合理；但对照工作树实际装配入口核实后，存在 3 处会导致实现死锁、隐私泄露或 PA 协作断口的 **CRITICAL** 设计缺口，以及 3 处门禁/路径/交互对齐 **WARNING**，需先在 `design.md` 中收口再进入实施。

### Coverage 与证据

1. **现状与真实装配入口核实**：
   - 契约层：`packages/product-contracts/src/im-gateway-inputs.ts`、`im-chat-frames.ts:56-187`（`CompleteOperations` 强制输入/结果配对校验）、`im-user-events.ts:11-33, 164-197`、`im-chat-http.ts:14-166`、`im-control-catalog.ts:17-28`、`im-work-http.ts:45-48`、`im-http-routes.ts`、`chat.ts:109, 165-194`、`runtime-rpc-work.ts:31-36`。
   - PA / Node 运行时：`packages/personal-assistant/src/global-agent.ts:630-776, 1850-2116`、`inbox.ts:45-100, 350-506, 540-640, 731-905, 1123-1169`、`personal-assistant.ts:38-123, 713-760`、`work-projection.ts:61-67`、`apps/node/src/main.ts:35, 212`。
   - IM 服务端：`apps/im-server/src/gateway.ts:196-210, 221-425, 813-965`、`collaboration.ts:192-237`、`messaging.ts:290-392, 738-824, 983-1139, 1337-1870`、`message-records.ts:207-234, 335-520`、`personal-actions.ts:428-640`、`personal-agent.ts:170-224`、`contacts.ts:7-181`、`control-routes.ts:311-339`、`work.ts:132-168`、`work-summaries.ts:107-165`、`notification-projector.ts:402-409`。
   - 前端与 iOS：`src/IM/frontend/src/features/chat/components/avatar.tsx:189-262`、`conversation-sidebar.tsx:113-160`、`message-pane.tsx:1160-1330`、`chat-workspace-page.tsx:1574-1642`、`system-notice.ts`、`features/settings/agents/agent-status-ws-consumer.ts:26-78`；`src/IM/ios/NanoIM/UI/AssistantPortrait.swift:101-160`、`Features/Chat/ChatListView.swift:185-266`、`ChatMessageView.swift:38-135`、`ChatStore.swift:1361-1384`、`Client/ContactDirectoryPages.swift:73-108`、`Features/Chat/ConversationView.swift`。
   - 门禁脚本：`scripts/check_platform_parity.py:27-41, 165-177`、`scripts/docs_check.py:100-108`、`scripts/check_change_unit_archived.py:226-259`。
2. **架构与复用判断**：
   - 复用 `messages.system_notice_json` + `message.created`/`message.reconciled` 与 `agent.status_changed` 扩展 `health` 字段，保持依赖方向严格遵守 `AGENTS.md`（IM/前端仅依赖 `@nano/product-contracts`，不引入第二套 Agent Loop 或平行消息表），架构取舍正确。
   - 需补齐的并非额外抽象层，而是现有持久表状态机（`InboxStore`）、服务端逐人投影入口（`gateway.ts` / `messaging.ts` / `message-records.ts`）与 PA 既有双通路（`personal-actions.ts` / `personal-assistant.ts`）之间的真实接线闭合。
3. **Delta-spec 核对**：
   - 5 份 delta 均正确锚定已存在的 canonical target（`docs/specs/gateway/routing-delivery.md`、`docs/specs/gateway/global-agent.md`、`docs/specs/im/gateway-relay.md`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md`）。
   - `specs/gateway/routing-delivery.md` 的 `MODIFIED` 完整保留原有 2 个 `single_thread` Scenario（`run 失败即时翻为失败态`、`节点失联时看门狗仍兜底`），仅更新 global 模式衔接说明，未破坏既有条款。
   - `specs/im/ios-client.md` 与 canonical `docs/specs/im/ios-client.md:34`（双头像 `Agent ↔ Agent` `不叠加在线绿点`）的边界需在 `design.md` 中显式对齐（见 `R1-W3`）。
4. **专项设计审查（并入本轮）**：
   - **`agent-context-review`（设计模式）**：核对 `send_message` 非正常态按需附带 `recipient_status`（正常态零膨胀，方案良好）；发现 2 处模型可见上下文缺口——群聊目标下 `recipient_status` 语义未定（见 `R1-W2`），以及 `InboxStore.read()` 当前不输出 `system_notice` 且需要短 `source_message_id`（`m_xxxxxx`）与防循环指引（见 `R1-C3`）。
   - **`frontend-experience-review`（设计模式）**：核对原型边界、入口一致性、Owner vs 非 Owner 层级与 iOS 原生对齐；发现 `PairAvatar` 规则冲突、iOS `ChatListView` 状态数据源缺失、横幅与现有只读/禁写提示的排布层级及 iOS 原生跳转目标未收口（见 `R1-W3`），以及设置页 `agent-status-ws-consumer.ts` 在健康态变更时误重置实时配置状态的风险（见 `R1-W1`）。
5. **一次性部署迁移与 Runbook**：
   - 新增 SQLite 表均为 `CREATE TABLE IF NOT EXISTS` 增广结构，无需 `deployment-prompt.md` 一次性迁移。Runbook 使用隔离 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`，无生产测试写入或额外重启演练。

### 历史问题闭环

R1 首轮审查，无历史遗留问题。

### Issues

#### `R1-C1` [CRITICAL] `InboxStore.admitRetry`、重试回执结算、首调用失败与 `/stop` 中断排除存在结构性缺口

- **位置**：`design.md` 关键决策 #2（L86-L90）、#5（L102-L105）、数据库持久表（L161-L168）、时序图（L184-L200）
- **证据**：
  1. **重试在 `InboxStore` 至少涉及 6 张本地表，仅改 `consumed=0` 会直接报错或永久卡死在 `retrying`**：
     - `packages/personal-assistant/src/inbox.ts:352-371`：`admit()` 校验 `identity(prevInput) !== identity(input)`，若重试中继带入新 `metadata.retry_notice_message_id` 且未在 `admitRetry` 旁路处理，会直接抛 `Relay input identity conflict`；且保留旧 `inbox.payload` 中的旧 `relay_task_id`。
     - `inbox.ts:49, 824-830, 1155`：`inbox.read()` 按 `NOT EXISTS(SELECT 1 FROM fragments WHERE seq=? AND part=?)` 过滤未读分片；前次失败前若已调用过 `inbox(read)`（即生产故障现场），不删除 `fragments`（及关联缓存 `reads`/`query_reads`/`snapshots`）会导致重唤后读不到任何内容。
     - `inbox.ts:74-75, 1123-1126` & `global-agent.ts:2077-2081`：`completedInputs(session, turn)` 查询 `JOIN ingestions g ON g.seq=i.seq LEFT JOIN receipts r ON r.seq=i.seq WHERE g.session_id=? AND g.turn=? AND r.seq IS NULL`。首轮失败后 `ingestions(seq)` 仍绑旧 `turn`、`receipts(seq)` 已有 `'failed'`，不清理这两张表并更新活跃 `relay_task_id`，重试轮结束永远不会发出 `node.delivery_receipt(completed, retry_relay_id)`。
     - `inbox.ts:56, 592-598, 780-786`：`admitWake()` 已将该行 `inbox_schedule.notified` 置为 `1`；`background()` 仅扫描 `s.notified=0 AND i.consumed=0`。不重新写入/重置 `inbox_schedule(ord > wakes.watermark, notified=0, due_at=0)`，Agent 不会被唤醒。
     - `inbox.ts:384-387`：`INSERT OR IGNORE INTO relay_receipts` 默认通过 `coalesce((SELECT status FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1),'accepted')` 继承旧状态，会把前一次失败行的 `'failed'` 直接复制到新的 `retry_relay_id` 上。
  2. **IM 侧重试回执分支与 `reconcileMessageDeliveryStatus` 未收口**：
     - `apps/im-server/src/gateway.ts:847-891`：未明确 `node.delivery_receipt(completed | failed)` 如何识别 `relay_task_id` 对应的是 `agent_failure_notices.active_retry_relay_id`（或 `metadata.retry_notice_message_id`）——若再次失败时未走“原地更新原通知 + 清空 `active_retry_relay_id` + 广播 `message.reconciled`”，会误建第二条 `agent_processing_failed` 通知。
     - `apps/im-server/src/collaboration.ts:210-227`：`reconcileMessageDeliveryStatus` 会扫描 `relay_tasks WHERE message_id=? AND status!='cancelled'`，若任一行为 `failed` 就将原消息置为 `failed`。需要明确如何排除“已转交 `agent_processing_failed` 的全局 Agent 中继及其重试中继”，同时不破坏同一群消息中 `single_thread` Agent 或传输失败的聚合语义。
  3. **首调用即失败（`inbox(read)` 之前崩）的关联机制未定义**：
     - `global-agent.ts:2077` 当前只读取已写入 `ingestions` 的 `completedInputs`；首包 503 时 `ingestions` 为空。需要明确从本轮 `turn/start` 关联的 `user/message`（`source.channel === 'inbox'`, `source.messageId === inputId`）反查 `inbox_notifications.seqs` 中尚未消费且未报过本次失败的 `inbox` 行，补发失败回执并避免后续无关轮次重复报错，同时保留 `consumed=0` 供恢复/重试消费。
  4. **`/stop` / `interrupted` 误报为运行故障**：
     - `global-agent.ts:2078` 现行代码将所有 `reason.kind !== 'completed'` 都判为 `'failed'`，而 `work-projection.ts:64` 明确区分了 `['cancelled', 'aborted', 'interrupted']`。若未显式排除用户 `/stop` 与节点重启中断，执行 `/stop` 会将 Agent 误标为橙黄 `degraded` 并在聊天中写入失败提示。
- **未修后果**：管理者点击「重试处理」后出现身份冲突崩溃、永不唤醒或永久停在 `正在重试`；再次失败产生重复系统提示；首包 503 仍静默或重复退信；用户 `/stop` 误触发橙黄故障态。
- **修改方向**：在 `design.md` 中完整给出（a）`InboxStore.admitRetry` 的事务级重置清单（更新活跃 `payload.relay_task_id`、清 `fragments`/`ingestions`/`receipts` 及关联 `reads`/`query_reads`/`snapshots`、以新 `ord` 重置 `inbox_schedule(notified=0, due_at=0)`、独立插入 `relay_receipts(id=retry_relay_id, status='accepted')` 而不继承旧 `'failed'`），（b）IM `node.delivery_receipt` 处理重试中继 `completed`/`failed` 的原地状态机及 `reconcileMessageDeliveryStatus` 排除规则，（c）首调用失败绑定 `inbox_notifications` 的确定性反查与防重机制，（d）明确排除 `cancelled`/`aborted`/`interrupted` 不触发 `degraded` 与失败提示。

#### `R1-C2` [CRITICAL] IM 服务端 Owner/非 Owner 隐私裁剪落点不完整，且 `agent.status_changed` 广播与重放未覆盖非 Owner 成员

- **位置**：`design.md` 现状分析（L13）、关键决策 #3（L92-L96）、时序图（L186, L189, L198, L200）
- **证据**：
  1. **`agent.status_changed` 当前仅广播给 Owner，非 Owner 无法实时感知异常与恢复**：
     - `apps/im-server/src/gateway.ts:205`（`publishNodeStatus`）只调用 `this.broadcast([connection.owner_id], ...)`；`gateway.ts:422-425`（`replay`）只向 `WHERE a.owner_id=?` 发送且未携带 `health`。
     - 这与 `spec.md` 场景 A、验收标准 Requirement 1/2（非管理者有效团队成员在侧栏与会话顶栏实时看到橙黄异常态与恢复绿点）矛盾。
  2. **多处 HTTP / WS / Replay / Bounce 读路径直接透出未裁剪的 `system_notice_json` 或 `health`**：
     - `apps/im-server/src/gateway.ts:338, 344-355, 409`：`scopeFrameForRecipient` 在实时 `broadcast()` 与断线 `replay()` 中仅裁剪 `client_idempotency_key`。未覆盖 `message.created`、`message.reconciled` 中的 `system_notice` 以及 `agent.status_changed` 中的 `health`。
     - `apps/im-server/src/messaging.ts:361`：`conversation()`（被 `GET /im/v1/conversations`、`:id` 及 `GET /im/v1/sync` 调用）直接返回 `last_message_system_notice: JSON.parse(lastMessage?.system_notice_json ?? "null")`，未做查看者隐私裁剪。
     - `apps/im-server/src/message-records.ts:207-234`：`senderView(message, viewerId)`（被 `listMessages`、`getMessageDetail`、`messageContext`、`thread` 调用）当前未按查看者归属裁剪 `system_notice`。
     - `apps/im-server/src/contacts.ts:30`：明确存在 `users.owner_id !== users.id` 的安装形态，Owner 判定必须统一比较 `viewer.owner_id === agent.owner_id`（而非 `viewer.id === agent.owner_id`）。
     - `apps/im-server/src/message-records.ts:507` & `messaging.ts:307, 1361`：`messages.content` 会进入 FTS 全文搜索索引并出现在 `searchMessages` 与 `last_message_preview`；若 `messages.content` 包含模型名或上游原始错误，会绕过 `system_notice` 裁剪直接泄露给非 Owner。
     - `apps/im-server/src/messaging.ts:1040`：`dispatchMessageRelays` 直接把原始 `message: m` 序列化进 `relay_tasks.payload_json`；对 `agent_processing_failed` 回流必须写入已剥离 `failed_model`/`turn_id`/`detail` 的跨 Agent 脱敏投影。
     - `apps/im-server/src/work.ts:160`：`GET /im/v1/agents/:agent_id/work/activity` 对 `team` 级 Agent 允许非 Owner 同事访问（`canViewAgentWork`），若暴露 `health` 同样需服务端按 Owner 归属裁剪。
- **未修后果**：非 Owner 在聊天与侧栏看不到实时的橙黄异常态与恢复变化；或者通过 WS `message.created`/`reconciled`/`replay`、会话列表 `last_message_system_notice`、历史接口、搜索结果或跨 Agent 退信泄露管理者的 `failed_model`、`turn_id` 与上游 `detail`，直接违反隐私边界。
- **修改方向**：在 `design.md` 中明确单一服务端投影函数（`projectAgentHealthForViewer`、`projectFailureNoticeForViewer`、`projectFailureNoticeForPeerAgent`）及其全部接入点：
  - `agent.status_changed` 广播受众扩展为「当前已连接且对该 Agent 有可见/协作资格的人类用户（与 `contacts.ts` 规则一致）」，并在 `scopeFrameForRecipient` 与 `replay()` 中按 `viewer.owner_id === agent.owner_id` 逐连接裁剪 `health` 与 `system_notice`；
  - 覆盖 `messaging.ts:conversation()`（`last_message_system_notice`）、`message-records.ts:senderView()`、`contacts.ts`、`work.ts` 与 `dispatchMessageRelays`；
  - 明确 `messages.content` 仅存严格脱敏文案（不含模型名、provider URL 或原始错误）。

#### `R1-C3` [CRITICAL] Personal Agent（PA）双侧协作链路与群聊退信投递存在断口

- **位置**：`design.md` 现状分析（L11-L13）、关键决策 #4（L98-L100）、Agent Context 影响说明（L203-L209）
- **证据**：
  1. **PA 外发消息不经过 `publishAgent`，导致 PA 拿不到 `recipient_status`**：
     - `apps/im-server/src/messaging.ts:767-768`：`publishAgent` 对 PA 发往非主人私聊的目标直接拒绝（`403 personal_reviewed_delivery_required`）。
     - PA 向协作 Agent（如 `Personal Agent → 家庭健康助手`）发消息实际走 `apps/im-server/src/personal-actions.ts:501-536`（纯主人私有会话的 `pa.action.prepare` 快速提交）和 `594-628`（审核后 `pa.action.commit`），以及 `packages/personal-assistant/src/personal-assistant.ts:713-760` 与 `packages/product-contracts/src/im-gateway-results.ts`。
     - `design.md` 只扩展了 `publishAgent` / `ChatPublicationReceipt`，遗漏 PA 发送通路。
  2. **PA 收到 `agent_processing_failed` 退信会被送进 PA LLM 安全审核**：
     - `packages/personal-assistant/src/personal-assistant.ts:39-44`：`isTrustedPersonalInput` 仅豁免主人消息、`personal_trusted_task_notice`、非 participant 观察和 `owner_only` 同主人 Agent；宿主生成的 `sender_type='system'` 失败退信不满足任一条件，且 `apps/im-server/src/personal-agent.ts:118, 170-212`（`messageAllowed` / `sourceFacts`）未对其做宿主可信标记，导致退信被额外送入 LLM `pa.review` 甚至被审核不可用拦截。
  3. **群聊与群话题中的退信会被现有中继过滤丢弃或延迟 10 分钟**：
     - `apps/im-server/src/messaging.ts:1028`：`dispatchMessageRelays` 在非 `task_graph` 下依赖 `threadAddressesAgent(db, m.id, a.agent_id)`；`messaging.ts:1104`（`deliveryFacts`）在群聊下依赖 `@mention` 或 `reply_to` 才设 `addressed_to_agent = true`。`agent_processing_failed` 系统提示正文不含 `@发送方Agent`，在群聊中会被当作普通背景延迟 10 分钟，在群话题中甚至可能被过滤掉。
  4. **`InboxStore.read()` 当前不输出 `system_notice`，发送方 Agent 拿不到结构化字段与短 `source_message_id`**：
     - `packages/personal-assistant/src/inbox.ts:887-900`：`inbox.read()` 返回的消息体只包含 `content`、`sender`、`time`、`reply_to`，完全未透出 `input.message.system_notice`。
     - 按 `agent-context-review` 设计标准，发送方 Agent 需要看到可直接关联的短 `source_message_id`（经 `toolReferences.messageRef` 投影，而非裸 32 位 UUID）、脱敏 `failure_category`、`agent_display_name` 及简洁的防循环指引，才能准确理解并向主人汇报。
- **未修后果**：PA 发给离线/异常对端 Agent 时依然盲等（场景 C.1 失效）；PA 收到对端失败退信被误审；群聊 Agent 协作失败退信丢失或延迟 10 分钟；发送方 Agent 读收件箱时缺少结构化 `source_message_id` 引用。
- **修改方向**：在 `design.md` 中补齐：（a）`personal-actions.ts`（`preparePureOwnerPrivate` 与 `commit`）、`im-gateway-results.ts` 与 `personal-assistant.ts` 同步返回/透出 `recipient_status` 与 `recipient_health_category`；（b）`personal-agent.ts` 与 `isTrustedPersonalInput` 显式放行并信任仅面向 `notify_agent_id === b.agent_id` 的宿主 `agent_processing_failed` 退信；（c）`dispatchMessageRelays` 与 `deliveryFacts` 对 `agent_processing_failed` 仅投递 `notify_agent_id` 且强制 `addressed_to_agent: true`（绕过群/话题 `@mention` 门控）；（d）明确 `InboxStore.read()` 对 `agent_processing_failed` 的模型可见 JSON/文本投影样例（含短 `source_message_id` 与防循环提示）。

#### `R1-W1` [WARNING] 五端对齐矩阵声明 `Node` 为 `native-sync` 会触发 CI 门禁失败，且多处目标文件与设置页 WS 消费存在偏差

- **位置**：`design.md` 现状分析（L13-L15）、五端对齐矩阵（L211-L220）
- **证据**：
  1. `scripts/check_platform_parity.py:40, 166-176`：`PLATFORM_SURFACE_PREFIXES["Node (macOS / Windows / Linux)"] = ("apps/node/",)`。`design.md:219` 将 `Node` 声明为 `native-sync`，但声明的修改范围全部位于 `packages/personal-assistant` 和 `packages/product-contracts`（未改 `apps/node/`；`apps/node/src/main.ts:35` 直接复用 `@nano/personal-assistant`）。按此实施，`check_platform_parity.py` 会确定性报错 `[NATIVE_SYNC_MISSING]`。
  2. 多处文件路径与仓库现状不符：
     - `apps/im-server/src/agents.ts` 不存在（`GET /im/v1/agents` 实际位于 `apps/im-server/src/control-routes.ts:311`，schema 位于 `packages/product-contracts/src/im-control-catalog.ts:17-28`）。
     - `src/IM/ios/NanoIM/AvatarView.swift` 与 `ChatDetailView.swift` 不存在（实际为 `UI/AssistantPortrait.swift`、`Features/Chat/ConversationView.swift`，且需纳入 `Client/ContactDirectoryPages.swift:73-80` 与 `Features/Chat/ChatAPI.swift`）。
     - `design.md:13` 的 `schema.sql` 摘要遗漏了 L161 定义的 `agent_failure_notices` 表；`conversation-preview.ts` 实际位于 `features/chat/components/conversation-preview.ts`。
  3. `src/IM/frontend/src/features/settings/agents/agent-status-ws-consumer.ts:64-77`：收到任何 `agent.status_changed` 都会无条件执行 `cancelQueries` + 将 `detail-state` 置为 `ready: false, liveCapabilities: false` + `invalidateQueries`。若健康态变化复用 `agent.status_changed`（此时 `node_status` 仍为 `online` 未变），会在管理者正在设置页切换模型时重置/闪烁配置表单；同时 `agent-row.tsx:82`、`agent-profile-page.tsx:117`、`agent-detail-page.tsx:1569` 也渲染 Agent 状态点，需纳入统一三态函数。
- **未修后果**：PR 在 `check_platform_parity.py` 门禁失败；实施 worker 定位错误文件；管理者在设置页切模型时因健康态事件触发配置页反复重载。
- **修改方向**：若 `apps/node/` 确无原生宿主变更，将 `Node` 处置方式改为 `shared`（写明跨平台 Node 宿主共享 `@nano/personal-assistant`）或明确 `apps/node/` 真实改动；修正上述文件路径；明确 `agent-status-ws-consumer.ts` 仅在 `node_status` 真正变化时才重置 `ready/liveCapabilities`，健康态变化仅原地 patch `health`（并同步覆盖设置页三处头像状态点）。

#### `R1-W2` [WARNING] `agent.health.report` 协议/重连持久化与群聊 `send_message` 的 `recipient_status` 语义未收口

- **位置**：`design.md` 现状分析（L11-L12）、接口与数据流（L108-L169, L203-L209）
- **证据**：
  1. `packages/product-contracts/src/im-chat-frames.ts:71, 123-141`：`gatewayOperationNames` 通过编译期类型 `CompleteOperations` 强制 `gatewayInputs` 与 `gatewayResults` 一一配对。`design.md` 未给出 `agent.health.report` 的请求 schema、ACK schema、节点鉴权规则，也未说明当 `turn/end` 发生瞬间 IM 暂不可达（断线重连中）时如何保证最新健康态不丢失（例如在本地持久化最近一次健康态或通过重连/注册同步补报，而非 fire-and-forget 丢失）。
  2. `design.md:207` 定义 `send_message` 工具结果新增标量字段 `recipient_status: 'offline_queued' | 'degraded'` 与 `recipient_health_category`。在 1:1 Agent 私聊语义清晰，但当 `send_message` 目标是**群聊**（含多个 Agent，部分在线、部分离线、部分异常）时，未明确是仅在 1:1 Agent 私聊返回，还是对群内被明确 `@`/定向目标返回数组/汇总状态。
- **未修后果**：短暂网络抖动导致 IM 健康态与节点实际状态永久漂移（节点已恢复或已异常但 IM 不知情）；群聊发送时 `recipient_status` 行为模糊或误报无关群成员状态。
- **修改方向**：在 `design.md` 补全 `agent.health.report` 的请求/ACK 契约与节点本地持久化/重连补报策略；明确 `recipient_status` 在 1:1 Agent 私聊与群聊（例如仅直聊目标或仅明确被 `@`/回复的群内 Agent，或明确群聊返回 `unavailable_recipients` / 仅限直聊）的精确口径。

#### `R1-W3` [WARNING] Web 与 iOS 关键交互契约未与现状对齐（`PairAvatar` 规则、横幅排布与 iOS 列表状态/跳转入口）

- **位置**：`design.md` 关键决策 #1（L80-L84）、现状分析（L14-L15）、五端对齐矩阵（L215, L218）、`specs/im/ios-client.md`
- **证据**：
  1. **`AI 协作` 双头像规则冲突**：canonical `docs/specs/im/ios-client.md:34` 明确规定「双人只读观察私聊与 `Agent ↔ Agent` 私聊……以等宽对角叠放组合双头像呈现双方身份（**不叠加在线绿点**）」；Web 端 `src/IM/frontend/src/features/chat/components/avatar.tsx:259-260`（`if (pair) return <PairAvatar ... />`）与 `message-pane.tsx:1175`（`status={kind === "direct-agent" ? nodeStatus : null}`）亦遵循此约定。`design.md` 未明确 `AI 协作` 会话保持双头像无圆点（由各 Agent 自身私聊/联系人行呈现橙黄点 + `AI 协作` 顶部横幅呈现异常方），还是要在双头像上新增异常角标；未说明两个 Agent 同时异常时横幅如何展示，以及普通群聊是否展示顶栏异常横幅（`spec.md` 场景 A 仅约定单聊与 `AI 协作`，需在 `design.md` 中明确定界避免大群横幅噪音）。
  2. **iOS `ChatListView` 状态数据源缺失与原生跳转目标未定**：`src/IM/ios/NanoIM/Features/Chat/ChatListView.swift:193, 242` 当前调用 `AvatarView(id: ..., size: ...)` 根本未传入在线状态，`ChatListView` 也不持有联系人状态；同时 `design.md` 未说明 iOS 顶栏横幅和失败提示卡中 Owner 入口的原生导航目标（如跳转到 `AgentConfigView` / `AgentActivityView`）以及消息流中 `agent_processing_failed` 卡片与 `message-pane.tsx` 顶栏横幅相对 `readOnlyBanner` / `writeBlockedNotice` 的布局顺位与窄宽表现。
- **未修后果**：实施阶段容易误改 `PairAvatar` 破坏 `ios-client.md:34` 既有契约，或导致 iOS 聊天列表与个人助手置顶卡片遗漏橙黄异常圆点，以及横幅与 `AI 协作` 只读提示条叠加挤压。
- **修改方向**：在 `design.md` 增加一节简明的跨端交互与布局约定（无需额外 HTML 原型即可收口）：（a）明确单聊/联系人/新建会话/设置页使用三态圆点，`PairAvatar` 遵循现有契约不叠加状态点，`AI 协作` 与单聊通过顶栏异常横幅呈现具体异常 Agent（双 Agent 均异常时按条合并或逐个列出，群聊不弹顶栏横幅以免噪音）；（b）明确横幅置于 `chat-pane-header` 下方、与 `chat-observer-notice` 紧凑分层不挤压正文；（c）明确 iOS `ChatListView`（含 PA 置顶行）和 `ConversationView` 如何通过共享状态缓存消费 `contacts` + `.crewdenContactStatus`（含 `health`），以及 Owner 快捷动作对应的原生导航目标（设置/工作活动）与重试态交互。

### Recommendations

- **`R1-R1`**：当前 `Milestones` 将 5 个包 + iOS 原生 + 内置 Skills 全部合并在单个 `M1`，变更面较大。建议拆分为 `M1`（`product-contracts` + `personal-assistant` + `im-server` 后端/运行时与跨包测试闭环）和 `M2`（Web/Desktop + iOS 原生 + 内置 Skills + 隔离 Web 真实界面验收），降低单轮返工风险并让契约与后端先行锁定。
- **`R1-R2`**：`design.md` 中 `classifyAgentFailure` 对 `500/502/503/504/529` 和 `401/403`、`429/402` 的关键词匹配建议在实现时采用词边界/HTTP 状态码模式（如 `\b503\b`、避免普通文本含数字如 ID/时间戳误命中 `402`/`500`）并覆盖中英文常见供应商错误变体，且在 `product-contracts` 用单测固定边界样例。


### Author Resolutions (Round 1)

- **`R1-C1`（已修）**：在 `design.md` 关键决策 #2 与 #5 补齐：（a）`InboxStore.admitRetry` 完整 4 步事务级重置清单（`coreIdentity` 校验、更新活跃 `payload.relay_task_id`、清理 `fragments`/`ingestions`/`receipts` 及关联 `reads`/`query_reads`/`snapshots`、以新 `ord` 重置 `inbox_schedule(notified=0, due_at=0)`、独立插入 `relay_receipts(status='accepted')` 且 `settleRelay` 精确按 `id` 结算）；（b）IM `node.delivery_receipt` 对 `active_retry_relay_id` 走原地更新 `recovered`/`failed` + `message.reconciled` 与 `reconcileMessageDeliveryStatus` 排除规则；（c）首调用失败反查 `inbox_notifications` 且保留 `consumed=0`；（d）显式排除 `cancelled`/`aborted`/`interrupted`（`/stop`）不触发 `degraded` 或失败提示。
- **`R1-C2`（已修）**：在 `design.md` 关键决策 #3 定义 3 个服务端单一投影函数（统一按 `viewer.owner_id === agent.owner_id` 判定），将 `agent.status_changed` 广播与 `replay()` 受众扩展到全部有权协作成员并逐连接裁剪，覆盖 `scopeFrameForRecipient`、`messaging.ts:conversation()`、`message-records.ts:senderView()`、`contacts.ts`、`control-routes.ts`、`work.ts` 与 `dispatchMessageRelays`，并约定 `messages.content` 仅存严格脱敏文案以保护 FTS 与预览。
- **`R1-C3`（已修）**：在 `design.md` 关键决策 #4 补齐：（a）PA 发送路径 `personal-actions.ts`（`preparePureOwnerPrivate` / `commit`）、`im-gateway-results.ts` 与 `personal-assistant.ts` 共用 `resolveRecipientDeliveryStatus` 透出 `recipient_status`；（b）`personal-agent.ts` 与 `isTrustedPersonalInput` 对 `notify_agent_id === binding.agent_id` 的宿主退信放行信任；（c）`dispatchMessageRelays` 与 `deliveryFacts` 对 `agent_processing_failed` 强制定向投递 `notify_agent_id` 且设 `addressed_to_agent: true` 穿透群/话题过滤；（d）明确 `InboxStore.read()` 输出结构化 `system_notice`（短引用 `source_message_id: m_xxxxxx`）与防循环文案。
- **`R1-W1`（已修）**：五端对齐矩阵 `Node (macOS / Windows / Linux)` 改为 `shared`（共享 `@nano/personal-assistant` 与 `@nano/product-contracts`）；修正所有真实文件路径（`control-routes.ts`、`im-control-catalog.ts`、`UI/AssistantPortrait.swift`、`ConversationView.swift`、`ContactDirectoryPages.swift`、`ChatAPI.swift`、`conversation-preview.ts` 并补全 `agent_failure_notices`）；在关键决策 #1 明确 `agent-status-ws-consumer.ts` 仅在 `node_status` 变化时重置设置页表单，并纳入设置页三处头像状态点。
- **`R1-W2`（已修）**：在关键决策 #6 明确 `agent.health.report` 请求/ACK 契约（满足 `CompleteOperations`）与 `InboxStore` 本地 `agent_health_outbox` 断线重连补报机制；在关键决策 #4 明确群聊单定向目标（`recipient_status`）与多定向不可用目标（`unavailable_recipients`）口径。
- **`R1-W3`（已修）**：在关键决策 #6 与 `specs/im/{web-chat-ux,ios-client}.md` 明确 `PairAvatar` 保持无状态圆点、顶栏横幅仅用于单聊与 `AI 协作` 并排在只读/禁写条之前、双异常合并展示，以及 iOS `ChatListView`/`ConversationView` 复用 `.crewdenContactStatus` 健康缓存并原生跳转 `AgentConfigView`。
- **`R1-R1` & `R1-R2`（已采纳）**：将 Milestones 拆分为 `M1`（契约/PA/IM 闭环）与 `M2`（Web/Desktop/iOS/文档与真实体验验收）并补充 `milestones/M2/.gitkeep`；`classifyAgentFailure` 采用词边界/状态码正则避免普通数字误命中。


## Round 2

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `dc670820-75a6-4f8e-90c7-3e21a752a6cd`)
- **Review Target**: `docs/changes/feat-926-agent-health-and-failure-feedback/` (`design.md` 修订版、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`milestones/M1` & `M2`), verified against `.worktrees/feat-926-agent-health-and-failure-feedback` at base commit `b0f31c855`
- **review_mode**: `full`
- **mode_reason**: 本轮修订覆盖多处共享接口契约（`agent.health.report`、`pa.action.prepare`/`commit`、`InboxStore.admitRetry`、`agent.status_changed` 广播与投影）、2 份前端/iOS delta-spec 更新及 Milestones 拆分（`M1` → `M1` + `M2`），按 `change-design-reviewer` 规则采用 `full` 模式复核新增与变更边界；未受影响的 `spec.md` 与其余 3 份 delta-spec 引用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-10T20:27:35+09:00`
- **completed_at**: `2026-12-10T20:28:24+09:00`
- **duration**: `49s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

全部 6 项 Round 1 问题（`R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2`、`R1-W3`）均已在 `design.md` 与对应 delta-specs 中闭合且与工作树真实装配入口一致；`M1` / `M2` 拆分边界清晰、依赖闭合；`docs_check.py` 与模拟 `check_platform_parity.py` 门禁均通过。无残留阻塞项，可进入实施阶段。

### Coverage 与证据

1. **变更范围与新增设计核实**：
   - `design.md`（L1-L298）：逐条核实关键决策 #1-#6、失败分类正则、3 张 IM 持久表、`agent_health_outbox` 本地持久表、时序图、Agent Context 影响说明、五端对齐矩阵及 `M1`/`M2` 拆分。
   - 门禁实测：`python3 scripts/docs_check.py` 通过（253 maintained Markdown sources, 75 required routes）；`parse_platform_parity_matrix` 无告警；以计划变更文件集模拟 `evaluate_platform_parity(..., head_ref='unit/feat-926-agent-health-and-failure-feedback')` 返回 `[]`（0 违规）。
   - iOS 入口实测：`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:21-23` 核实构造签名 `AgentConfigView(client: IMClient, agentID: String, personal: Bool = false)` 与 `design.md:161` 完全一致。
   - Delta-specs：核对修订后的 `specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md`——三态头像圆点适用范围与 `PairAvatar` 无圆点约定（对齐 `docs/specs/im/ios-client.md:34`）、顶栏横幅适用会话及排布顺位、设置页健康态不重置表单、iOS `AgentConfigView` 原生跳转均表述准确且未过度约束实现；未改动的 `spec.md` 与 `specs/gateway/{routing-delivery,global-agent}.md`、`specs/im/gateway-relay.md` 沿用 Round 1 核查结论（`retained_from: Round 1`）。
   - Milestones：`M1`（`product-contracts`、`personal-assistant`、`im-server`、`NativeHTTPValidation.js`）与 `M2`（`src/IM/frontend`、`src/IM/ios/NanoIM`、`nanoassistant-docs`，依赖 `M1`）范围互不重叠，目录 `milestones/M1/.gitkeep` 与 `milestones/M2/.gitkeep` 齐备，`[reviewer]` 与 `[worker]` 退出标准完整覆盖全部需求与门禁。
2. **专项设计审查复核**：
   - **`agent-context-review`（设计模式）**：普通与 PA `send_message` 正常态零膨胀，1:1 与群聊定向不可用状态口径闭合；`InboxStore.read()` 输出结构化 `system_notice`（含短 `source_message_id: m_xxxxxx`）与防循环文案，且豁免 PA LLM 安全审核，模型消费链路完整清晰。
   - **`frontend-experience-review`（设计模式）**：`PairAvatar` 契约冲突已消解，横幅适用范围与 `readOnlyBanner`/`writeBlockedNotice` 顺位明确，设置页 WS 防误重置已保护，iOS 状态数据源与原生导航目标已对齐。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 补齐 `InboxStore.admitRetry` 4 步事务清单、IM 重试回执原地收敛与 `reconcileMessageDeliveryStatus` 排除规则、首调用失败反查 `inbox_notifications`、排除 `/stop` 与中断 | `design.md` L86-L98, L130-L145 逐项落实：`cancelled`/`aborted`/`interrupted` 显式排除；首调用失败绑定 `inbox_notifications` 且保留 `consumed=0`；`admitRetry` 校验 `coreIdentity`、更新活跃 `payload.relay_task_id`、清 `fragments`/`ingestions`/`receipts`/`reads`/`query_reads`/`snapshots`、以新 `ord` 重置 `inbox_schedule`、独立插 `relay_receipts(status='accepted')` 且 `settleRelay` 按 `id` 精确结算；IM 侧对 `active_retry_relay_id` 原地更新 `recovered`/`failed` 并在 `reconcileMessageDeliveryStatus` 排除已转交全局失败中继 | `closed` |
| `R1-C2` | 定义 3 个服务端单一投影纯函数（按 `viewer.owner_id === agent.owner_id`），扩展 `agent.status_changed` 与 `replay()` 受众并覆盖全路径与 `messages.content` 脱敏 | `design.md` L20, L100-L111 完整落位：`projectAgentHealthForViewer` / `projectFailureNoticeForViewer` / `projectFailureNoticeForPeerAgent` 统一按 `viewer.owner_id === agent.owner_id` 裁剪；覆盖 `publishNodeStatus` / `publishAgentHealth` / `scopeFrameForRecipient`（含 `broadcast` 与 `replay`）/ `senderView` / `conversation().last_message_system_notice` / `contacts.ts` / `control-routes.ts` / `work.ts` / `dispatchMessageRelays`；`messages.content` 严格脱敏保护 FTS 与预览 | `closed` |
| `R1-C3` | 补齐 PA 发送路径（`personal-actions.ts`）透出 `recipient_status`、PA 宿主可信放行退信、群/话题退信穿透与 `InboxStore.read()` 结构化投影 | `design.md` L113-L128 完整落位：`publishAgent` 与 `personal-actions.ts`（`preparePureOwnerPrivate` / `commit`）共用 `resolveRecipientDeliveryStatus`；`personal-agent.ts` 标记 `personal_trusted_system_notice` 并由 `isTrustedPersonalInput` 放行；`dispatchMessageRelays` + `deliveryFacts` 仅向 `notify_agent_id` 投递且强制 `addressed_to_agent: true`；`InboxStore.read()` 输出带短 `m_xxxxxx` 引用的 `system_notice` 与防循环提示 | `closed` |
| `R1-W1` | `Node` 改 `shared`、修正真实文件路径、补充 `agent-status-ws-consumer.ts` 防重置保护与设置页三处头像点 | `design.md` L13-L15, L83, L244-L253 全部修正；`evaluate_platform_parity` 模拟校验 0 违规；所有引用路径（`control-routes.ts`、`im-control-catalog.ts`、`UI/AssistantPortrait.swift`、`ConversationView.swift`、`ContactDirectoryPages.swift`、`ChatAPI.swift`、`components/conversation-preview.ts`、`agent_failure_notices`）均与工作树核实一致 | `closed` |
| `R1-W2` | 补全 `agent.health.report` 输入/ACK 契约与 `agent_health_outbox` 断线重连补报，明确群聊 `recipient_status` / `unavailable_recipients` 口径 | `design.md` L117-L118, L148-L152 明确给出 `gatewayInputs`/`gatewayResults` 配对契约、节点鉴权、本地 `agent_health_outbox` 重连补报，以及 1:1 私聊与群聊单/多定向目标的返回语义 | `closed` |
| `R1-W3` | 对齐 `PairAvatar` 无圆点契约、横幅适用范围/多异常合并/排布层级、iOS 状态数据源与 `AgentConfigView` 原生跳转 | `design.md` L153-L161、`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 三方一致，且 `AgentConfigView` 构造签名经源码核实匹配 | `closed` |

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

### Recommendations

- **`R2-R1`**：在 `M1` 实施 `InboxStore` 新增本地表 `agent_health_outbox` 时，记得同步把该表名加入 `packages/personal-assistant/src/inbox.ts:297` 的 Agent 删除清理表列表中，避免已删除 Agent 残留待补报健康记录。
