# Design Review: refactor-919-messaging-delivery-pipeline-unification

## Round 1

### Metadata
- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `c9c04725-4dc1-4ca8-a0fd-079936990e03`)
- **Target**: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/` (`motivation.md`, `design.md`, and 4 delta-specs under `specs/`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 initial design review (R1 full review per `change-design-reviewer` rules)
- **started_at**: `2026-12-10T13:03:32+09:00`
- **completed_at**: `2026-12-10T13:10:59+09:00`
- **duration**: `7m 27s`

### Verdict
- **Issues Found** (`4 CRITICAL / 5 WARNING`)

### Coverage 与证据
本轮在独立 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification` 逐项核实了需求、现状断言、关键决策、数据流与安全边界、SQLite 迁移/视图/触发器交互、五端对齐矩阵、4 份 delta-spec 与 4 份 canonical spec 以及既有测试契约：
- **现状与组装入口核实**：已直接对照 `apps/im-server/src/`（`messaging.ts`、`message-records.ts`、`message-input.ts`、`chat-streaming.ts`、`gateway.ts`、`relay-delivery.ts`、`personal-actions.ts`、`personal-agent.ts`、`collaboration.ts`、`conversation-access.ts`、`task-context-access.ts`、`work.ts`、`event-sources.ts`、`schema.sql`、`db.ts`、`identity.ts`、`evaluation.ts`）、`packages/personal-assistant/src/`（`global-agent.ts`、`personal-assistant.ts`、`inbox.ts`）、`packages/product-contracts/src/`（`im-gateway-inputs.ts`、`im-gateway-results.ts`、`im-chat-frames.ts`）与 `scripts/`（`contract-inventory/index.ts`、`docs_check.py`、`check_platform_parity.py`）。
- **核心架构判断**：
  - 将 `enqueueRelays` 与 `gateway.ts:relayMessage`/`groupReply` 收口到单一事务内分发门面 `dispatchMessageRelays`，方向正确、复用合理，能消除双套中继写入的根本漂移；不依赖改动 DSH 或跨包绕过边界，符合 `AGENTS.md` 红线。
  - `personal-actions.ts:prepareChecked` 在 `patch` 模式下先合并原卡片再解码图片、统一 `MAX_MESSAGE_ATTACHMENTS` 常量、消除 `RelayDelivery.drain` 队头阻塞、`event-sources.ts:notifyOwnerFailure` 去重广播、`work.ts:read_messages` 保留纯 `task_cards` 消息、`messaging.ts:resolveTarget` 禁自聊/包事务，均已对照真实代码确认准确。
  - **但存在 4 个 CRITICAL 设计缺陷与 5 个 WARNING 缺口**：涉及 SQLite 视图迁移覆盖与飞书/微信主人影子私聊回执破坏、Global Agent 群回执状态机永久 `pending`、PA 纯主人私有域入站附件缺少服务端发送者权威校验、PA `resolve_target` 只读化破坏首次建私聊、五端矩阵触发 `check_platform_parity.py` 失败、`publishAgent` 跨会话附件重写破坏幂等重试、静态守卫遗漏 `evaluation.ts`、全部 4 份 delta-spec 误删既有适用 Scenario 与漏改 `未关注的话题不进入 PA 的十分钟观察批`，以及 `personal_observation_event` 扩成员条件与 `bugfix-918` 断言及提交后唤醒点未闭环。
- **一次性迁移与审查安排核对**：触发器与视图由 `db.ts` 幂等重建，确无破坏性表结构迁移，不需要 `deployment-prompt.md`；本次不涉及视觉/UI 改动，无需原型；Stage 4 单组 `change-code-review` 覆盖充分。
- **确定性工具验证**：
  - `python3 scripts/docs_check.py`：通过（247 maintained Markdown sources）。
  - `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --changed-files <M1 files>`：失败（`[NATIVE_SYNC_MISSING]`，见 `R1-W1`）。

### 历史问题闭环
无（Round 1 首审）。

### Issues

#### `R1-C1` — `owner_direct_agent_messages` 视图改动会破坏主人在自己绑定的飞书/微信 1:1 影子私聊中的 Web IM 回执与 `owner_only` 投递，且会被 `db.ts` 历史迁移回滚覆盖
- **具体位置**：`design.md` §关键决策 #2（第 86、92 行）；`apps/im-server/src/schema.sql:562-581`；`apps/im-server/src/db.ts:24-25, 124-146`；`apps/im-server/src/message-records.ts:526-531`；`apps/im-server/src/collaboration.ts:175-188`。
- **证据**：
  1. `design.md` 第 92 行要求在 `owner_direct_agent_messages` 的 `m.sender_source_id IS NULL` 分支直接增加 `AND c.external_source IS NULL`。但当主人**直接在 Web IM 中**向自己绑定的飞书/微信 1:1 影子私聊发言时，`m.sender_source_id IS NULL` 且 `c.external_source IN ('feishu','wechat')`：此时第一分支因 `c.external_source IS NULL` 为假，而飞书/微信分支因要求 `m.sender_source_id = owner_open_id / owner_user_id` 也为假，导致三分支全部不命中。
  2. 这直接违背 canonical spec `docs/specs/im/conversations-messages.md:127`（“或直接在内部 IM 该 1:1 影子会话中发送消息 → 内部 IM 影子会话中的主人消息同样提供逐人回执”，`message-records.ts:528` 依赖 `owner_direct_agent_messages` 写入 `message_receipts`），同时导致 `owner_only` Agent 在 `collaboration.ts:chatAllowed` 中拒收主人经 Web IM 发往本人飞书/微信 1:1 影子私聊的消息（`isOwnerInternalConversation` 对 `external_source IS NOT NULL` 返回 `false`，此前完全依赖 `ownerDirect` 放行）。
  3. 更严重的是，`apps/im-server/src/db.ts:124-146` 的 `migrate("owner-direct-wechat-view-v1", ...)` 执行在 `schema.sql`（第 25 行）**之后**，并且内部硬编码了 `DROP VIEW IF EXISTS owner_direct_agent_messages; CREATE VIEW owner_direct_agent_messages AS ...`（旧 SQL，未排除外部同事影子私聊）。在任意新库（含所有内存 SQLite 单元测试与新部署）首次打开时，该迁移会立刻把 `schema.sql` 中修好的新视图覆盖回旧的缺陷定义。
- **未修后果**：新库中该修复被 `db.ts:124-146` 静默回滚；即使绕过旧迁移，直接加 `AND c.external_source IS NULL` 也会破坏主人在自己绑定的飞书/微信 1:1 影子私聊里经 Web IM 发言的逐人回执与 `owner_only` 可达性。
- **建议修订**：在 `m.sender_source_id IS NULL` 分支限定为 `(c.external_source IS NULL OR (c.config_agent_id=a.agent_id AND 绑定主人飞书/微信 1:1 影子条件))`，从而仅排除外部同事影子私聊而保留绑定主人的外部 1:1 影子私聊；同时在 `db.ts` 中同步更新/去重 `owner-direct-wechat-view-v1`（或将触发器/视图的 `DROP ... IF EXISTS` + 重建放在迁移事务之后）。

#### `R1-C2` — `gateway.ts` 多 Agent 群回执汇总规则将 Global Agent 的 `accepted`/`sent` 误归为进行中，会导致 Global Agent 消息永久停留在 `pending`
- **具体位置**：`design.md` §关键决策 #5（第 112 行）；`specs/im/gateway-relay.md`（第 21-24 行）；`apps/im-server/src/gateway.ts:878-896`；`packages/personal-assistant/src/global-agent.ts:660`。
- **证据**：
  - `packages/personal-assistant/src/global-agent.ts:660`（以及第 554、563、633 行）对所有正常入箱的 Global Agent 聊天消息仅回报 `delivery_status = 'accepted'`，后续模型消费与读取分别回报 `'sent'` 和 `'read'`，**从不发送 `'completed'`**（与 canonical `docs/specs/im/gateway-relay.md:61` 一致）。因此 Global Agent 的 `relay_tasks.status` 终态就是 `'accepted'` 或 `'sent'`（`receipt_status IS NOT NULL`）。
  - `design.md` 第 112 行规定：“任一失败仅在全部终态且含失败时落 `failed`，仍有进行中任务时保持 `pending`，全部完成后才落 `completed`”。若将 `status IN ('accepted','sent')` 视为“进行中”而等待全部变成 `'completed'`，所有发往 Global Agent 的单聊与群聊消息都将永久滞留在 `messages.delivery_status = 'pending'`，全面破坏现有投递状态显示与既有测试。
- **未修后果**：所有 Global Agent 聊天消息在入箱后无法推进至 `completed`，长期显示待投递，回归既有单聊与群聊回执契约。
- **建议修订**：明确未取消 `relay_tasks` 的汇总判定语义：尚未收到任何节点回执的任务由 `receipt_status IS NULL` 界定（保持 `pending`）；`receipt_status IN ('accepted','sent','completed')` 视为已送达/结算、`status = 'failed'` 视为失败。仅当该消息全部未取消任务均满足 `receipt_status IS NOT NULL` 时落终态——若任一未取消任务 `status = 'failed'` 则置 `'failed'`，否则置 `'completed'`（且后续其他节点返回 `'completed'` 或 `'sent'` 时不得把已有 `'failed'` 汇总覆写回 `'completed'`）。

#### `R1-C3` — PA 纯主人私有域入站附件直通缺少服务端对消息发送者为“同主人 `owner_only` Agent”的权威验证，存在历史退群发送者绕过缺口，且正文与附件准入不一致
- **具体位置**：`design.md` §关键决策 #3（第 96-99 行）与 §接口与数据流（第 121 行）；`apps/im-server/src/collaboration.ts:98-120`；`apps/im-server/src/personal-agent.ts:161-196`；`packages/personal-assistant/src/global-agent.ts:621-647`；`packages/personal-assistant/src/personal-assistant.ts:64-138, 223-251`。
- **证据**：
  1. `design.md` 第 97、121 行仅向 `sourceFacts` / `admitSource` 新增会话级布尔值 `pure_owner_private = isPureOwnerPrivateConversation(db, cid, b.owner_id, b.agent_id)`，却要求节点侧判断“`personal_pure_owner_private === true` 且发送者为同主人 `owner_only` Agent”。但 `isPureOwnerPrivateConversation` 仅检查**当前** `conversation_participants` 列表，不核验 `message.sender_user_id`；而节点侧 `RelayInput.message.sender` 既不包含 `owner_id` 也不包含 `collaboration_scope`（且跨节点 Agent 不在本节点配置中）。
  2. 若一个私密群原本包含 `[主人, PA, team/project 助手 X]`，`X` 发送了带外部不可信附件的消息 `M` 后被移出群（剩余 `[主人, PA]`），此时 `isPureOwnerPrivateConversation` 变为 `true`。若节点仅靠 `personal_pure_owner_private && sender_type === 'agent'` 放行，则 `X` 的历史不可信附件会在重审（含 `inbox(action="review")`）或迟到投递时绕过 fail-closed 直接进入 `admitTrusted`。
  3. 此外，`design.md` 将 `admitTrusted` 描述限定于“放行入站结构化附件”，未明确纯主人私有域内同主人 `owner_only` Agent 的**纯文本消息**是否同样进入 `admitTrusted`（若不统一，会出现“带附件跳过输入审核、纯文本反而要走输入审核”的反常语义），且遗漏了 `personal-assistant.ts:drainConversationReviews`（第 236 行）与 `global-agent.ts:621`、`personal-assistant.ts:117` 的三处口径对齐。
- **未修后果**：节点无法独立核实发送者归属与 `owner_only` 档位，导致实现时要么只能退化为仅看会话级标志（引发已移出非 `owner_only` 发送者的附件绕过），要么产生文本/附件及批量重审三处分支分叉。
- **建议修订**：由 IM 服务端在 `sourceFacts` / `admitSource` 中权威计算并下发消息级事实（例如在 `pure_owner_private` 之外提供 `trusted_owner_only_agent_sender: boolean`，严格要求同时满足 `isPureOwnerPrivateConversation(db, m.conversation_id, b.owner_id, b.agent_id)`、`m.sender_type === 'agent'`、且 `m.sender_user_id` 对应非 stale 的同主人 `collaboration_scope === 'owner_only'` `agent_profiles` 记录，并排除 `representedBy`）；节点侧在 `global-agent.ts:ingestAdmitted`、`personal-assistant.ts:admit`、`personal-assistant.ts:drainConversationReviews` 共用同一谓词，使命中该事实的消息（正文与附件统一）进入 `admitTrusted` 并严格保持 `personal_is_owner = false`。

#### `R1-C4` — `work.ts` PA `resolve_target` 改为只读 `create = false` 后未闭合 PA 首次发起私聊的建会话路径
- **具体位置**：`design.md` §关键决策 #5（第 108 行）；`apps/im-server/src/work.ts:265-315`；`packages/personal-assistant/src/personal-assistant.ts:472, 737-757`；`packages/product-contracts/src/im-gateway-inputs.ts:89`。
- **证据**：
  - `packages/personal-assistant/src/personal-assistant.ts:send()` 第 472 行在发消息前通过 `this.resolve(config, binding, targetBase)` 解析非 `c_*` 目标；`resolve()`（第 741-756 行）仅调用 `conversation.query(action: 'resolve_target', target)`，一旦服务端返回 `{ target: null }` 即直接抛出 `Recipient is not a resolved conversation`。
  - 现网 `work.ts:286` 之所以传入默认 `create = true`（`s.resolveTarget(p.agent_id, 'agent:' + sameOwnerAgent.agent_id)`），正是为了在 PA 首次向同主人助手发消息时自动创建 1:1 私聊。
  - `design.md` 第 108 行一边要求“`work.ts` PA `resolve_target`：读查询一律 `create = false`（只读无副作用）”，一边又要求“支持 `team` PA 在确认写权限时经统一逻辑发起/解析同公司同事私聊”，但未交代 `PersonalAssistant.send()` 首次发送时经由哪个入口触发 `create = true`（`pa.action.prepare` 当前仅接收已有 `conversation_id`，而 `im-gateway-inputs.ts:89` 中 `resolve_target` 仅声明 `{ action, target }`）。
- **未修后果**：若按设计直接将 PA `resolve_target` 全量改为 `create = false` 而不补充写路径建会话机制，PA 将无法首次向同主人新建的 `owner_only`/`project`/`team` 助手或同公司同事发起私聊（直接报 `Recipient is not a resolved conversation`）。
- **建议修订**：明确只读查询与发送建会话的职责边界——例如在 `conversation.query(action: 'resolve_target')` 中支持默认 `false` 的显式 `create?: boolean` 参数（仅由 `PersonalAssistant.resolve()` 在 `send()` 写路径传入 `create: true`，读工具调用保持 `create = false`），或让 `pa.action.prepare` / 专用写解析路径在确认写权限后调用 `resolveTarget(..., true)`，并在接口小节说明是否涉及 `im-gateway-inputs.ts`（Zod 非 strict 对象允许附加可选布尔字段，或同步在设计中写明）。

---

#### `R1-W1` — `## 五端对齐矩阵` 将 `Node` 标为 `native-sync` 但 M1 不修改 `apps/node/`，直接触发 `check_platform_parity.py` CI 失败
- **具体位置**：`design.md` §五端对齐矩阵（第 135 行）、§Milestones（第 176 行）；`scripts/check_platform_parity.py:40, 166-176`。
- **证据**：`scripts/check_platform_parity.py:40` 定义 `Node (macOS / Windows / Linux)` 的 `native-sync` 校验前缀仅为 `("apps/node/",)`。实测执行：
  `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --changed-files apps/im-server/src/messaging.ts packages/personal-assistant/src/global-agent.ts packages/personal-assistant/src/personal-assistant.ts scripts/contract-inventory/index.ts docs/changes/refactor-919-messaging-delivery-pipeline-unification/design.md`
  返回退出码 1：`[NATIVE_SYNC_MISSING] design.md declares 'Node (macOS / Windows / Linux)' as 'native-sync', but no files under ('apps/node/',) were modified.`
- **未修后果**：PR 合入前会在五端对齐门禁中直接失败。
- **建议修订**：因节点侧改动全部位于三平台共享包 `packages/personal-assistant/src/` 而非 `apps/node/` 平台专有壳层，将 `Node (macOS / Windows / Linux)` 行的处置方式改为 `shared` 并说明由共享包 `packages/personal-assistant` 覆盖三端。

#### `R1-W2` — `publishAgent` 支持跨会话原生附件 URL 复制重写后，未设计同 `operationId` 幂等重试的比对方案，会误报 `409 Agent publication identity conflict`
- **具体位置**：`design.md` §关键决策 #4（第 102 行）；`apps/im-server/src/messaging.ts:715-736`。
- **证据**：`messaging.ts:719` 的幂等重试校验直接比对原始入参 `p.text.trim()` 和 `(p.attachments ?? []).map(item => item.url)` 与已落库的 `saved.content`、`saved.attachments.map(item => item.url)`。一旦 `publishAgent` 通过 `validateReferences` / `copyReferences` 将跨会话源 URL 重写为目标会话新 `image_id` URL，网络超时后客户端以相同 `operationId` 和原跨会话 URL 重试时，`saved.content !== p.text.trim()` 与 `saved.attachments` URL 必然不匹配，直接触发 `409 Agent publication identity conflict`。
- **未修后果**：Global Agent 或 PA 跨会话转发原生附件时一旦发生 ACK 丢失重试，必然触发假冲突 409，破坏显式发布幂等契约。
- **建议修订**：在 `design.md` §关键决策 #4 中明确重试比对机制（例如落库时通过 `caller_payload_json` 冻结规范化的原始提交指纹供重试比对，或在重试比对前做无副作用的 `fork:${source}:${imageId}` 目标 URL 映射归一）。

#### `R1-W3` — L2 静态守卫白名单遗漏 `apps/im-server/src/evaluation.ts` 的 2 处 `INSERT INTO relay_tasks`，且误列不含写语句的 `db.ts`
- **具体位置**：`design.md` §关键决策 #6（第 116 行）；`apps/im-server/src/evaluation.ts:268, 392`；`apps/im-server/src/db.ts`。
- **证据**：全仓检索 `apps/im-server/src/` 中所有 `INSERT INTO messages` / `INSERT INTO relay_tasks` 结果包含 `apps/im-server/src/evaluation.ts:268` 与 `evaluation.ts:392`（评测夹具写入 `relay_tasks`），而 `apps/im-server/src/db.ts` 并不包含这两张表的 `INSERT` 语句。`design.md` 第 116 行的白名单未覆盖 `evaluation.ts`，也未计划改造 `evaluation.ts`。
- **未修后果**：实现静态守卫后 `pnpm inventory:contracts` 会立即在 `evaluation.ts` 上报错，迫使实现阶段临时偏离设计。
- **建议修订**：明确将 `evaluation.ts`（评测夹具）纳入白名单（或纳入改造范围改走分发门面），并从白名单移除实际无 `INSERT INTO messages/relay_tasks` 的 `db.ts`；同时核实 `personal-actions.ts:273` 也存在硬编码 `args.attachments.length > 5` 并一并替换。

#### `R1-W4` — 4 份 delta-spec 的 `MODIFIED Requirements` 均遗漏保留既有仍适用的 Scenario，且存在 2 处契约漏项
- **具体位置**：
  - `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/gateway-relay.md`
  - `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/conversations-messages.md`
  - `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/personal-agent.md`
  - `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/gateway/personal-agent.md`
  - `design.md` §契约层增量（第 145-148 行）
- **证据**：
  1. 按项目 delta-spec 规范，`## MODIFIED Requirements` 为整段替换语义，必须完整保留 canonical spec 中仍适用的正文与 Scenario。当前 4 份 delta 均只写了新增条款，丢失了 12 条仍适用的既有 Scenario：
     - `specs/im/gateway-relay.md` 丢弃了 canonical `docs/specs/im/gateway-relay.md:61-83` 的正文说明与 4 条既有 Scenario（`重复 idempotency_key 不产生第二条中继`、`重传同一流式回复增量只显示一次`、`投递回执推进消息投递状态`、`多节点群独立投递`）；
     - `specs/im/conversations-messages.md` 丢弃了 `IM 托管聊天附件按当前会话读取资格授权` 下 4 条既有 Scenario（canonical 第 526-551 行）以及 `Agent 协作私聊可发现、可只读回看` 下 2 条既有 Scenario（canonical 第 611-617 行）；
     - `specs/im/personal-agent.md` 丢弃了 `双向主人消息可用于协助` 正文与 2 条既有 Scenario（canonical 第 52-61 行）；
     - `specs/gateway/personal-agent.md` 丢弃了 `披露审核实际消费待发图片与可审阅文本附件` 下前 2 条既有 Scenario（canonical 第 261-270 行）。
  2. **遗漏受新规则影响的既有条款**：`design.md` §关键决策 #2（第 89 行）将群话题观察放行至“主人已关注的群话题”，直接改变了 canonical `docs/specs/gateway/personal-agent.md:332-343`（`Requirement: 未关注的话题不进入 PA 的十分钟观察批`）的适用条件，但 `specs/gateway/personal-agent.md` 未对该 Requirement 补充 `MODIFIED` 修订。
  3. **索引与正文不一致**：`design.md` 第 146 行声称 `specs/im/conversations-messages.md` 补充了“纯任务卡片消息查询”（对应 `motivation.md:119`），但该 delta-spec 中并无对应 Scenario。
- **未修后果**：归档合并 delta-spec 时会误删 12 条有效 canonical Scenario，使 `gateway/personal-agent.md` 在群话题观察规则上自相矛盾，且遗漏纯任务卡片消息查询契约。
- **建议修订**：在 4 份 delta-spec 的每个 `MODIFIED` Requirement 下完整保留仍适用的 canonical 正文与 Scenario；在 `specs/gateway/personal-agent.md` 补充对 `Requirement: 未关注的话题不进入 PA 的十分钟观察批` 的 `MODIFIED` 修订（明确排除主人已关注/参与的群话题例外）；补齐纯任务卡片消息查询的 Scenario（并确认归属 `im/conversations-messages.md` 或 `im/agent-work.md`）。

#### `R1-W5` — `personal_observation_event` 扩充 `agent:<pa>` 成员条件与 `bugfix-918` 既有断言冲突，且事务提交后唤醒点列表不完整
- **具体位置**：`design.md` §关键决策 #2（第 88、94 行）与 §接口与数据流（第 125 行）；`apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts:251-253`；`apps/im-server/src/collaboration.ts:202, 435`；`apps/im-server/src/messaging.ts:755, 771, 1061, 1316`。
- **证据**：
  1. `refactor-919` 声明 `Depends on: bugfix-918`，而 `bugfix-918` 新增测试 `pa-forwarded-attachments-and-agent-dm-relay.test.ts:251-253` 明确断言：`// non-owner-participated PA DM does not also create pa_source_events` → `expect(COUNT(*)).toEqual({ n: 0 })`。
  2. 一旦决策 #1（`dispatchMessageRelays`）统一打通所有终态消息（含 `publishAgent` 与 `chat-streaming.message_completed`）的 `relay_tasks` 入队，PA 作为参与者的无主人会话已经通过 `relay_tasks` 可靠接收每条消息；此时若在 `personal_observation_event` 中再放行 `agent:'||b.agent_id`，会使每条无主人 PA 参与消息同时走 `relay_tasks` 和 `pa_source_events` 双通道（且 `publishAgent` 同时写 `message.created` 和 `message.completed` 会触发 2 条 `pa_source_events`）。设计未说明为何仍需在触发器侧扩入 `agent:'||b.agent_id`、是否明确修订 `bugfix-918` 的该测试断言，以及如何避免 `publishAgent` 双事件冗余写入。
  3. `design.md` 第 125 行将 `retireTeamBacklog` 列为提交后唤醒点，但 `collaboration.ts:202` 的 `retireTeamBacklog` 运行在 `applyCollaborationScopeTransitionInTx` **事务内部**，绝不能在其中唤醒 PA；实际提交后唤醒应位于 `publishCollaborationScopeTransitionEffects`（以及 `dissolveConversation`、`updateConversation` 可见性变更、`removeParticipant`、`deleteDirectConversation` 等提交后回调处）。
- **未修后果**：触发器扩条件会直接打断 `bugfix-918` 断言或引入双通道冗余唤醒；在 `retireTeamBacklog` 内误调用 `wake` 会重犯“事务未提交前唤醒 PA”的同类缺陷。
- **建议修订**：明确决策无主人 PA 参与会话是由统一 `dispatchMessageRelays` 单独承载（推荐，消除双通道冗余并保留 `bugfix-918` 契约）还是确需写入 `pa_source_events`（若是，须说明具体不可由 `relay_tasks` 覆盖的场景、更新 `bugfix-918` 测试断言并消除 `publishAgent` 的重复 `message.completed` 观察）；并将提交后唤醒清单更正为 `publishMessages`、`removeParticipant`、`deleteDirectConversation`、`dissolveConversation`、`updateConversation`（可见性变更后）及 `publishCollaborationScopeTransitionEffects`。

### Recommendations

- **`R1-R1`**：`conversation-access.ts:observerOwners`（`design.md` 第 107 行）建议避免字面上的无条件 `|| space === 'company:default'`，改用 `canAccessSpace(ownerAccount(db, p.owner_id), space)`（或 `canActorAccess(db, p.user_id, space)`），既避免非活跃公司成员的 Agent 被误判，又可在一方 Agent 后续转私有/stale 时保持双方活跃公司主人的历史只读观察。
- **`R1-R2`**：合并 `enqueueRelays` 与 `gateway.ts:relayMessage` 为 `dispatchMessageRelays` 时，保留 `metadata.reply_to_agent_id`（`packages/personal-assistant/src/attention.ts:9` 消费该字段），并在 `chat-streaming.ts:message_completed` 事务内于 `records.complete(m, p)` 后重新读取最新消息投影 `records.message(m.id)`，同时守卫 `completed.delivery_status === 'completed'` 以跳过失败 run 与 `NO_REPLY`。
- **`R1-R3`**：在 `design.md` §Runbook for Reviewer（第 168 行）的验证命令中补充 `python3 scripts/check_platform_parity.py`，提前在本地捕获五端矩阵漂移。


### Author Resolutions (Round 1)
- `R1-C1`: Fixed in `design.md` §关键决策 #2 & §现状分析 & `motivation.md` & `specs/im/personal-agent.md` — `owner_direct_agent_messages` 的 `m.sender_source_id IS NULL` 分支精准限定为内部聊天或主人本人绑定的飞书/微信 1:1 影子私聊（仅排除外部同事影子私聊），并在 `db.ts` 历史迁移 `owner-direct-wechat-view-v1` 之后新增独立幂等迁移 `messaging-pipeline-views-triggers-v1` 刷新视图与触发器。
- `R1-C2`: Fixed in `design.md` §关键决策 #5 & `specs/im/gateway-relay.md` — 多 Agent 群回执汇总改为以 `receipt_status IS NULL` 区分未回执与已回执（涵盖 Global Agent 终态 `'accepted'`/`'sent'`），全部未取消任务均已有回执时有 `'failed'` 则落 `'failed'`（且不被后续回执覆写回 `'completed'`），否则落 `'completed'`。
- `R1-C3`: Fixed in `design.md` §关键决策 #3 & §接口与数据流 & `motivation.md` & `specs/gateway/personal-agent.md` — 由服务端在 `sourceFacts` / `admitSource` 逐消息计算并下发权威布尔事实 `trusted_owner_only_agent_sender`（严格要求 `isPureOwnerPrivateConversation` + `sender_type='agent'` + 非 `representedBy` + 发送者为当前非 stale 同主人 `owner_only` 助手），节点侧在 `ingestAdmitted` / `admit` / `drainConversationReviews` 共用同一谓词统一放行正文与附件（保持 `personal_is_owner = false`），其余非主人附件三路径一致 fail-closed。
- `R1-C4`: Fixed in `design.md` §关键决策 #5 & §接口与数据流 — 为 `conversation.query(action: 'resolve_target')` 新增默认 `false` 的可选参数 `create?: boolean`，读查询保持只读，仅 `PersonalAssistant.resolve()` 在 `send()` 写路径传 `create: true` 完成首次私聊创建（含同主人助手与 `team` PA 首次联系同事）。
- `R1-W1`: Fixed in `design.md` §五端对齐矩阵 — `Node (macOS / Windows / Linux)` 改为 `shared`（改动均在共享包 `packages/personal-assistant/src/`）。
- `R1-W2`: Fixed in `design.md` §关键决策 #4 & `specs/im/conversations-messages.md` — 新增无写入副作用的只读查表 `normalizeExistingReferences`（基于 `fork:<source>:<imageId>`），保证 `publishAgent` 跨会话原生附件 URL 同 `operationId` 重试幂等不误报 409。
- `R1-W3`: Fixed in `design.md` §关键决策 #6 — 白名单纳入 `evaluation.ts`、移除 `db.ts`，并同步替换 `personal-actions.ts:273` 的硬编码 `5`。
- `R1-W4`: Fixed across all 5 delta-specs — 完整保留 4 份原 delta-spec 中全部既有适用 Scenario，在 `specs/gateway/personal-agent.md` 补充 `Requirement: 未关注的话题不进入 PA 的十分钟观察批` 的 `MODIFIED` 修订，并新增 `specs/im/task-graphs.md` 承载纯 `task_cards` 消息查询 Scenario。
- `R1-W5`: Fixed in `design.md` §关键决策 #2 & `motivation.md` & `specs/im/personal-agent.md` — 保持无主人 PA 参与会话经统一 `dispatchMessageRelays` 走 `relay_tasks`、不扩入 `personal_observation_event`（完整保留 `bugfix-918` 契约并避免双通道冗余），并将提交后唤醒清单更正为 `publishMessages`、`chat-streaming.ts`、`removeParticipant`、`deleteDirectConversation`、`dissolveConversation`、`updateConversation`、`publishCollaborationScopeTransitionEffects`。
- `R1-R1`, `R1-R2`, `R1-R3`: All adopted in `design.md` (`observerOwners` 使用 `canAccessSpace(ownerAccount(...), space)`、`dispatchMessageRelays` 保留 `reply_to_agent_id` 与 `records.message(m.id)` 重读守卫、`Runbook for Reviewer` 补充 `check_platform_parity.py`)。


## Round 2

### Metadata
- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `c9c04725-4dc1-4ca8-a0fd-079936990e03`)
- **Target**: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/` (`motivation.md`, `design.md`, and all 5 delta-specs under `specs/`)
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 全部 9 项发现的有界设计修订与新增 `specs/im/task-graphs.md` 进行增量核验与问题闭环审查（未受影响项沿用 Round 1 证据）
- **started_at**: `2026-12-10T13:16:37+09:00`
- **completed_at**: `2026-12-10T13:17:46+09:00`
- **duration**: `1m 9s`

### Verdict
- **Approved** (`0 CRITICAL / 0 WARNING`)

### Coverage 与证据
- **变更与波及范围核验**：逐行复核修订后的 `motivation.md`、`design.md` 与全部 5 份 delta-spec（`specs/im/gateway-relay.md`、`specs/im/conversations-messages.md`、`specs/im/personal-agent.md`、`specs/im/task-graphs.md`、`specs/gateway/personal-agent.md`），并对照 canonical `docs/specs/im/task-graphs.md:361-373` 与 `packages/product-contracts/src/im-chat-frames.ts:76-82`（确认 `checkNodeChatOperation` 非 strict，支持 `resolve_target` 可选 `create?: boolean` 而不破坏既有 wire 契约）。
- **未受影响部分**：`retained_from: Round 1`（统一投递门面方向、架构红线、无破坏性表结构迁移、无原型需求与 Stage 4 审查编组与 R1 一致且未变更）。
- **确定性工具验证**：
  - `python3 scripts/docs_check.py --repo-root ...`：通过（`247 maintained Markdown sources, 75 required routes`）。
  - `python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --changed-files ...`：通过（`5 changed file(s) verified against origin/develop`）。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `owner_direct_agent_messages` 仅排除外部同事影子私聊、保留本人绑定飞书/微信 1:1 影子私聊；并在 `db.ts` 历史迁移之后新增 `messaging-pipeline-views-triggers-v1` | `design.md` §关键决策 #2（第 98-100 行）、`motivation.md`（第 112-115、130 行）、`specs/im/personal-agent.md`（第 23 行）均已精准收口，且 `schema.sql` 同步更新保证 `db.ts:292` 旧库重建路径同样一致 | `closed` |
| `R1-C2` | 多 Agent 群回执改以 `receipt_status IS NULL` 区分未回执与已回执（覆盖 Global Agent `'accepted'`/`'sent'`），全员有回执时含 `'failed'` 落 `'failed'` 且不被后续回执覆写 | `design.md` §关键决策 #5（第 121-123 行）与 `specs/im/gateway-relay.md`（第 23-25、42-45 行）状态机闭合，不再使 Global Agent 永久停留 `pending` | `closed` |
| `R1-C3` | 服务端在 `sourceFacts` / `admitSource` 逐消息计算权威布尔事实 `trusted_owner_only_agent_sender`，节点三路径共用 `isTrustedPersonalInput` 统一放行正文与附件（保持 `personal_is_owner=false`）且其余附件统一 fail-closed | `design.md` §关键决策 #3（第 103-110 行）、§接口与数据流（第 138 行）、`motivation.md`（第 23、80-88 行）、`specs/gateway/personal-agent.md`（第 23 行）完整闭合，彻底封堵历史退群非 `owner_only` 发送者与手工重审绕过 | `closed` |
| `R1-C4` | `conversation.query(action:'resolve_target')` 支持默认 `false` 的可选 `create?: boolean`，仅 `PersonalAssistant.resolve()` 在 `send()` 写路径传 `create: true` | `design.md` §关键决策 #5（第 125-128 行）、§接口与数据流（第 139 行），且核实 `packages/product-contracts/src/im-chat-frames.ts:76-82` 中 `checkNodeChatOperation` 放行非 strict 可选字段 | `closed` |
| `R1-W1` | `## 五端对齐矩阵` 中 `Node (macOS / Windows / Linux)` 改为 `shared` | `design.md`（第 150 行），且实测 `scripts/check_platform_parity.py` 退出码 0 通过 | `closed` |
| `R1-W2` | 新增无写入副作用的只读查表 `normalizeExistingReferences` 解决 `publishAgent` 跨会话附件同 `operationId` 重试 409 | `design.md` §关键决策 #4（第 116 行）与 `specs/im/conversations-messages.md`（第 36-39 行）已明确定义并闭环 | `closed` |
| `R1-W3` | 静态守卫白名单纳入 `evaluation.ts`、移除 `db.ts`，并覆盖 `personal-actions.ts:273` 硬编码 `5` | `design.md` §关键决策 #4（第 114 行）与 §关键决策 #6（第 133 行）与全仓检索结果完全一致 | `closed` |
| `R1-W4` | 完整保留全部既有适用 Scenario；`specs/gateway/personal-agent.md` 补充 `未关注的话题不进入 PA 的十分钟观察批` 修订；新增 `specs/im/task-graphs.md` | 逐份对照 5 份 canonical spec 核验：原有 12 条 Scenario 与 `im/task-graphs.md` 原 2 条 Scenario 全部保留，锚点标题逐字匹配，`docs_check.py` 通过 | `closed` |
| `R1-W5` | 无主人 PA 参与会话保持仅走 `relay_tasks`、不扩入 `personal_observation_event`；提交后唤醒清单剔除事务内 `retireTeamBacklog` 并补全全部提交后出口 | `design.md` §关键决策 #2（第 92、101 行）、`motivation.md`（第 38、62、74-76 行）、`specs/im/personal-agent.md`（第 20-23 行）与 `bugfix-918` 断言及事务边界完全一致 | `closed` |

### Issues
无。

### Recommendations
无新增建议（Round 1 全部 3 条 Recommendations `R1-R1`..`R1-R3` 均已被采纳）。
