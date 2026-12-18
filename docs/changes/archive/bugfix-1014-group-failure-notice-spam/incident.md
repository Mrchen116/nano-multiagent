# bugfix-1014: 群聊模型持续不可用时失败系统通知刷屏治理与 @ 候选异常态提示

## Relations

- Related: `feat-926`, `refactor-945-agent-presence`, `bugfix-987-web-composer-mention`

## 原始报告

报告原话：

> 10. [P2] 模型持续不可用时失败通知刷屏（按 relay_task 去重而非失败 episode） 现象：群里某 agent 模型持续不可用，'XX·模型服务暂时不可用'系统通知反复刷出十几条（实测单 agent 11 条），而非收敛成一条。用户反馈'一次还不够？'。

Agent 解读：在多人/多 Agent 群聊中，当某位全局模式（`global`）Agent 的上游模型持续不可用时，IM 服务端会在群消息流里连续刷出十几条（实测单 Agent 达 11 条）`XX · 模型服务暂时不可用` 的 `agent_processing_failed` 系统提示，严重淹没正常对话；同时在群聊输入框唤起 `@` 成员候选时，用户缺少清晰醒目的异常态前置提示，容易在未察觉异常的情况下重复 `@` 已降级 Agent。本 unit 建立为 Full bugfix，系统性治理失败通知刷屏的跨模块根因并补齐跨端 `@` 候选异常态提示。

## 澄清记录

- Q1: 用户先要求确认刷屏原因再决定收敛策略。
  A: 用户原话：「为啥会多条，先分析这个」。经代码核查确认三类叠加放大源：① 群聊中未点名该 Agent 的普通旁听消息（passive group messages）也参与了失败通知落库；② 单轮失败（同一 `turn_id`）会批量结算该轮积压的多个 `relay_tasks`，而 IM 仅按 `relay_task_id` 去重导致一轮刷出多条；③ 其他 Agent 持续发消息触发降级 Agent 失败时，仅 `agent_failure_bounces` 按 `health_epoch` 限流，公开系统通知未按 `health_epoch` 收敛。
- Q2: 对于真人显式 `@` / 回复 / 私聊已降级 Agent 的场景，是否需要额外引入基于时间窗口或近 N 条消息的视口冷却抑噪机制？
  A: 用户原话：「不用做这么复杂」。确认**不做时间窗口或消息条数冷却抑制**：真人每次显式 `@`、引用回复、交互卡片回复、已关注/被提及群话题或私聊触发失败时，仍保留当轮即时反馈（维持清晰的单条重试锚点，避免静默黑洞）；同时通过在群聊 `@` 提及选择器中展示 `degraded`（异常）状态指示，让用户在发送前就能看见异常态，避免反复 `@` 故障 Agent。
- Q3: 是否需要调整失败系统通知卡片本身的 Agent 名称展示格式或文案样式？
  A: 用户原话：「不用，有就行」。确认保持既有失败系统通知的 Agent 名称展示与脱敏文案结构不变。

## 现象与复现

核查基线：当前 `origin/develop`（`unit/bugfix-1014-group-failure-notice-spam` 起始提交）。

### 现象 1：群聊未 `@` 该 Agent 的普通消息也刷出失败系统通知
- **复现步骤**：群聊内包含全局模式 Agent B（协作范围为 `team` 或 `project`）及若干真人/其他 Agent，且 Agent B 的模型持续返回 503 / 不可用。群成员在群内正常讨论，并未 `@Agent B`、未回复 Agent B，也非群话题跟进消息。待 Agent B 因 10 分钟普通群聊合并唤醒或跨聊天高优事件被唤醒并失败。
- **期望**：Agent B 的运行健康态 `agent_health` 更新为 `degraded`，但群聊消息流中**不插入**任何面向群成员的 `agent_processing_failed` 系统通知，且原发言人的消息保持 `completed` 不被标红。
- **实际**：群内每条被动投递给 Agent B 的普通群消息在轮次失败结算时都会在群内插入一条 `XX · 模型服务暂时不可用` 系统通知，造成大量与群讨论无关的失败卡片刷屏。

### 现象 2：单次失败轮次批量结算多条中继，刷出多条重复失败通知
- **复现步骤**：用户或成员在短时间内向同一群聊（同一主时间线或同一话题）连续发送多条寻址到 Agent B 的消息（或消息积压在同一唤醒批次 `inbox_dispatches` / 同一 `turn_id` 中被模型一起处理）。该轮调用模型失败并统一结算这批中继任务。
- **期望**：同一个失败轮次在同一个 `(conversation_id, thread_root_id, failed_agent_id)` 内至多产生 **1 条** `agent_processing_failed` 系统通知，且重试锚点指向该轮最新一条被寻址消息。
- **实际**：每个失败的 `relay_task_id` 都各自落盘一条系统通知，一次失败轮次即可瞬间刷出多条内容完全相同的系统提示。

### 现象 3：Agent 之间协作在持续降级期内反复刷出公开失败通知
- **复现步骤**：Agent B 处于持续 `degraded` 健康周期（同一 `health_epoch`），群内或私聊中的其他 Agent（如 Agent A、Agent C）先后发出多条寻址到 Agent B 的消息并相继在各自轮次失败。
- **期望**：在同一 `(conversation_id, failed_agent_id, health_epoch)` 内，由其他 Agent 消息触发的公开 `agent_processing_failed` 系统通知至多出现 **1 条**（与既有 `agent_failure_bounces` 的每周期防风暴口径对齐）；原消息保持 `completed` 不被标红；直至 Agent B 恢复为 `healthy` 并进入下一次新的降级周期后才允许再发新通知。
- **实际**：`agent_failure_bounces` 虽将回流给发信 Agent 的防环提醒限制为每 `health_epoch` 1 次，但公开聊天流里的 `agent_processing_failed` 通知仍按 `relay_task_id` 无上限追加。

### 现象 4：`@` 提及选择器中异常态（`degraded`）辨识度不足或跨端缺失
- **复现步骤**：群内 Agent B 已进入 `degraded` 态，用户在群聊主输入框或话题输入框键入 `@` 唤起成员选择器。
- **期望**：Web / Desktop 与 iOS 原生客户端均在 `@` 提及选择器中清晰呈现 Agent B 的异常态（琥珀色状态点 + 暖色 `异常` / `Degraded` 标签，与既有 `agent-presence` / iOS `SettingsPresentation` 口径一致），帮助用户在发送前避开持续故障的 Agent。
- **实际**：iOS 原生端（`ConversationView.swift`、`ThreadView.swift`）仅在 `.disabled` 时渲染状态胶囊，`.degraded` 完全不显示 `异常` 标签；Web 端（`mention-picker.tsx`）虽有文字标签，但复用中性灰色 `.im-agent-lifecycle-badge` 未区分琥珀警示态，且该样式仅定义在设置页 CSS 中存在冷启动未加载风险。

## 影响范围

- **受影响用户与场景**：所有使用多成员/多 Agent 群聊（含主时间线与群话题）及跨 Agent 协作会话的 Web、Desktop（macOS / Windows）与 iOS 用户。
- **严重度**：P2（高干扰体验缺陷）。单个故障 Agent 即可在群内刷出十几条冗余系统卡片，严重破坏群聊信噪比；但无业务数据损坏，历史消息内容与权限边界未受破坏。

## 根因分析（RCA）

1. **服务端去重粒度过细且缺少寻址过滤（直接根因）**：
   - [gateway.ts](../../../../apps/im-server/src/gateway.ts) 在处理 `node.delivery_receipt`（`targetAgent.work_mode === 'global'` 且 `delivery_status === 'failed'`）时，仅以 `agent_failure_notices.relay_task_id` 做单任务幂等检查（第 1166 行），既未判断该中继是否真正寻址到目标 Agent（`metadata.addressed_to_agent` / `delivery === 'observer'` / `context_only`），也未按 `(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id)` 合并同一失败轮次的多条中继，亦未对 Agent 发出的消息施加每 `(conversation_id, failed_agent_id, health_epoch)` 公开通知上限。
2. **Global Inbox 批处理与失败结算放大效应（放大机制）**：
   - [messaging.ts](../../../../apps/im-server/src/messaging.ts) 为支持全局 Agent 旁听群聊上下文，会对未 `@` 该 Agent 的普通群消息照常下发 `relay_tasks`（标记 `addressed_to_agent: false`）。
   - [global-agent.ts](../../../../packages/personal-assistant/src/global-agent.ts)（第 2316–2324 行）与 [inbox.ts](../../../../packages/personal-assistant/src/inbox.ts)（`settleWake` 第 551–564 行）在单轮 `turn/end` 失败时，会将本轮已读取（`completedInputs`）与同批未消费唤醒（`inbox_dispatches`）的全部中继逐条回报 `node.delivery_receipt(failed)`。缺少服务端按寻址与同轮归并后，一次批处理失败直接 1:N 放大为十几条群通知。
   - 同时若极端情况下运行时 `turn/end` 缺少数字 `turn`，`failure` 元数据未注入兜底轮次标识，且 `unconsumedInputsForWake` 未显式按 `seq` 排序。
3. **抑制通知后的消息投递状态聚合陷阱（架构耦合隐患）**：
   - [collaboration.ts](../../../../apps/im-server/src/collaboration.ts) 的 `reconcileMessageDeliveryStatus`（第 205–235 行）目前以 `EXISTS(SELECT 1 FROM agent_failure_notices ...)` 作为「不把原消息 `delivery_status` 倒退为 `failed`」的唯一豁免条件。一旦部分全局 Agent 失败中继被正确抑制或同轮合并而不各自对应一条 `agent_failure_notices` 行，若不调整聚合口径，反而会把群内正常发言人的原消息误标红为 `failed`。
4. **为什么这类问题能进入并留存**：
   - `feat-926` 落地 `agent_processing_failed` 时以单条私聊/定向触发为主要验证路径，且仅针对跨 Agent 防死循环给 `agent_failure_bounces` 建了按 `health_epoch` 的去重表，未把“群聊旁听批量中继”“单轮多中继合并”“Agent 消息每周期公开通知上限”以及“跨端 `@` 候选异常态前置提示”作为回归矩阵纳入验收。

## 修复方向

1. **IM 服务端四条失败通知收口规则 + 不倒退聚合保护**：
   - 旁听/非寻址群消息（及 PA 旁观者中继、`context_only` 中继）失败时仍推进 `agent_health = degraded` 与中继终态，但**不生成**公开 `agent_processing_failed` 通知。
   - 同一失败轮次在 `(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id)` 维度内合并为至多 **1 条**通知，锚点收敛到该轮最新一条被寻址消息（优先保留/更新至最新有效锚点）。
   - 其他 Agent 发出的消息触发降级 Agent 失败时，在 `(conversation_id, failed_agent_id, health_epoch)` 维度内至多产出 **1 条**公开失败通知（与 `agent_failure_bounces` 防风暴策略一致，同时不阻碍不同发信 Agent 各自取得本周期 1 次防环回流）。
   - 真人显式寻址消息（私聊、`@mention`、引用回复、交互卡片回复、群话题）保留每轮即时反馈，不加时间/条数冷却抑制；既有失败卡片名称与脱敏文案不变。
   - `reconcileMessageDeliveryStatus` 将全局 Agent 的失败中继统一豁免于「倒退标红原消息」，确保被抑制或合并的失败中继绝不令发信人原气泡变红。
2. **PA 轮次标识兜底**：
   - `global-agent.ts` 在 `turn/end` 失败结算时保证始终附带稳定的 `turn_id`（有 `effectiveTurn` 用之，缺失时回退为 `seq:<event.seq>`），并在 `inbox.ts` 中保持 `unconsumedInputsForWake` 按 `i.seq ASC` 确定性顺序。
3. **Web / Desktop 与 iOS `@` 提及选择器 `degraded` 异常态提示对齐**：
   - Web（共享给 macOS / Windows Desktop）：确保 `mention-picker.tsx` 对 `degraded` 状态的 Agent 稳定渲染琥珀色头像状态点与暖警示色 `异常` / `Degraded` 标签（样式移入/同步全局样式确保冷启动可见，且候选数据源在 contacts 未命中时回退己方 Agent 列表并实时响应 `agent.status_changed`）。
   - iOS 原生（`ConversationView.swift` 与 `ThreadView.swift`）：补齐 `@` 提及选择器对 `.degraded`（暖色 `异常` / `Degraded` 胶囊 + 橙色头像点）及其他非 `.online` 状态的胶囊展示，与 Web 及 `ChatContactCard` 保持一致。

## 验收标准

### Requirement: 群聊非寻址普通消息失败不产生公开失败系统通知

#### Scenario: 群内未提及、未回复且非话题寻址的普通消息在降级 Agent 上失败
- **GIVEN** 全局模式 Agent B 位于群聊 G 且其上游模型不可用
- **WHEN** 群内真人或另一 Agent 发送一条未 `@B`、未引用回复 B、非针对 B 的交互回复、且非群话题寻址的普通主时间线消息，随后 B 所在节点上报该中继 `delivery_status = "failed"`
- **THEN** IM 将 B 的 `agent_health` 更新为 `degraded`（并按权限推送 `agent.status_changed`）
- **AND** 群聊 G 不插入任何 `agent_processing_failed` 系统通知消息
- **AND** 原发言人的群聊消息保持 `delivery_status = "completed"`，不被倒退标为 `failed`

#### Scenario: PA 旁观未参与会话、context_only 或失败防环回流自身失败不污染目标会话
- **GIVEN** PA 以旁观者身份（`delivery = "observer"`）、任意全局 Agent 以 `context_only = true` 接收某会话消息，或另一全局 Agent 在处理 `failure_bounce` 失败防环回流消息（`system_notice.kind = "agent_processing_failed"`）时遭遇同源模型故障
- **WHEN** 该中继在节点侧以 `failed` 结算
- **THEN** IM 更新对应 Agent 的 `agent_health` 为 `degraded`，但绝不在目标会话中插入新的 `agent_processing_failed` 系统通知或反向回流，原消息保持 `completed`

### Requirement: 同一失败轮次内的多条寻址中继在同会话同话题收敛为至多一条通知

#### Scenario: 同一失败轮次结算同一群聊主时间线或同一话题的多条寻址消息
- **GIVEN** 全局模式 Agent B 在群聊 G 主时间线（或同一话题 T）内连续收到两条寻址消息 M1（较早）与 M2（较晚），并由同一个失败轮次 `turn_id` 结算
- **WHEN** 节点先后上报 M1 与 M2 对应中继的 `node.delivery_receipt(failed, turn_id)`（无论到达顺序先 M1 后 M2 或先 M2 后 M1）
- **THEN** 群聊 G（或话题 T）中最终只存在 **1 条** `agent_processing_failed` 系统通知
- **AND** 该唯一通知的 `source_message_id` 与重试目标锚定在较晚的寻址消息 M2，且 M1 与 M2 均保持 `delivery_status = "completed"`
- **AND** 管理员点击该通知的「重试」后，按既有一致性原地推进 `retrying` → `recovered` / `failed`

#### Scenario: 同一失败轮次跨不同话题或跨不同会话独立反馈
- **GIVEN** 全局模式 Agent B 的同一次失败轮次同时结算了群聊 G 主时间线的寻址消息与群聊 G 内话题 T 的寻址消息（或跨两个不同会话的寻址消息）
- **WHEN** 节点上报这批失败回执
- **THEN** 主时间线与话题 T（或各独立会话）各自至多收到 **1 条** 归属自身作用域的 `agent_processing_failed` 通知，互不吞没

### Requirement: Agent 发起的消息在同一降级健康周期内每会话至多触发一条公开失败通知

#### Scenario: 同一健康周期内其他 Agent 连续向降级 Agent 发消息失败
- **GIVEN** 全局模式 Agent B 已进入 `degraded` 态（当前 `health_epoch = E`）
- **WHEN** Agent A 向群聊 G（或私聊）中寻址到 B 连续发出消息 M1 与 M2，并分别在两个不同失败轮次失败
- **THEN** 仅 M1 首次失败时在会话中产生 **1 条** `agent_processing_failed` 系统通知并向 Agent A 回流 1 次脱敏防环提示
- **AND** M2 失败时不插入第二条公开系统通知、不再向 Agent A 重复回流，且 M1 与 M2 均保持 `delivery_status = "completed"`

#### Scenario: 同一健康周期内另一名不同 Agent 发消息失败不新增公开卡片但可获防环回流
- **GIVEN** 群聊 G 在 Agent B 的当前 `health_epoch = E` 内已存在 1 条 `agent_processing_failed` 系统通知
- **WHEN** 尚未在周期 E 收到过回流的另一 Agent C（位于群聊主时间线或不同话题）发出寻址到 B 的消息并在新轮次失败
- **THEN** 群聊 G 不新增第二条公开 `agent_processing_failed` 系统通知
- **AND** Agent C 仍在本周期获得至多 1 次脱敏防环回流（路由与 `source_message_id` 对应 Agent C 本次失败消息所在主时间线或话题，不混入原通知所在其他话题历史），避免 Agent C 无感知重复重试

#### Scenario: Agent 恢复健康后再次进入新的降级周期允许重新产生通知
- **GIVEN** Agent B 在 `health_epoch = E` 产生过失败通知后恢复为 `healthy`（周期推进），随后再次故障进入新的 `degraded` 周期 `E'`
- **WHEN** Agent A 在新周期 `E'` 再次向 B 发出寻址消息并失败
- **THEN** 会话在周期 `E'` 正常产生 **1 条**新的 `agent_processing_failed` 系统通知

### Requirement: 真人显式寻址保持每轮即时失败反馈且无复杂冷却抑制

#### Scenario: 真人在同一降级周期内于不同轮次再次显式 @ 降级 Agent 失败
- **GIVEN** 全局模式 Agent B 处于持续 `degraded` 态，群聊 G 中已有上一轮的失败通知
- **WHEN** 真人用户在新一轮再次显式 `@Agent B`（或引用回复 B、交互回复 B、私聊 B、在 B 跟进的话题内发言）且该新轮次失败
- **THEN** 系统不施加时间窗口或消息条数冷却抑制，立即为该新失败轮次展示 **1 条**指向本轮最新真人寻址消息的 `agent_processing_failed` 通知，保留清晰的即时反馈与单条重试锚点，既有名称展示与脱敏文案保持不变

### Requirement: 群聊 @ 提及选择器在 Web/Desktop 与 iOS 清晰展示 Agent 异常态

#### Scenario: Web 与 Desktop 群聊及话题 @ 提及选择器展示 degraded 异常标识
- **GIVEN** 群聊中包含处于 `degraded` 态的 Agent B（以及在线或离线/停用的其他成员）
- **WHEN** 用户在 Web 或 Desktop 群聊主输入框或话题输入框输入 `@` 唤起成员候选列表，或在列表打开前后收到 `agent.status_changed(degraded / healthy)` 实时事件
- **THEN** Agent B 的候选行头像显示琥珀色异常状态点，名称旁显示醒目的暖色 `异常`（英文 `Degraded`）状态标签，与在线（无异常标签）及离线/停用（中性灰标签）视觉区分清晰
- **AND** 当 B 实时恢复为 `healthy` 后，异常点与 `异常` 标签随之收敛恢复为在线状态

#### Scenario: iOS 原生群聊及话题 @ 提及选择器展示 degraded 异常标识
- **GIVEN** 群聊中包含处于 `degraded` 态的 Agent B
- **WHEN** 用户在 iOS 原生 `ConversationView` 或 `ThreadView` 输入 `@` 唤起成员候选面板
- **THEN** Agent B 的候选行同时展示橙色头像异常状态点与暖色 `异常`（英文 `Degraded`）状态胶囊（复用既有 `SettingsPresentation` / `CrewdenStatusPill` 语义），离线/停用等非在线状态同样清晰可辨，且随 `agent.status_changed` 实时更新

## 范围与非目标

### 本次范围
- IM 服务端 `apps/im-server/`：`gateway.ts` 失败通知四条收口规则、`agent-health.ts` 辅助函数、`schema.sql` + `db.ts` 轻量增量列与索引、`collaboration.ts` 全局失败聚合保护、`messaging.ts` / `personal-agent.ts` 多发送方防环回流兼容，以及对应单元与模型回归测试。
- PA 运行时 `packages/personal-assistant/`：`global-agent.ts` 失败回执 `turn_id` 兜底与 `inbox.ts` 唤醒批量结算顺序确定化及单测。
- Web / Desktop 前端 `src/IM/frontend/`：`mention-picker.tsx`、`chat-workspace-page.tsx`、`global.css` 的 `degraded` 暖色徽标样式、冷启动可用性与数据源兜底及 Vitest 测试。
- iOS 原生客户端 `src/IM/ios/NanoIM/`：`ConversationView.swift` 与 `ThreadView.swift` 的 `@` 提及选择器 `degraded` 及非在线状态胶囊补齐及单元测试。

### 非目标
- **不做**时间窗口、消息条数或视口内是否已有提示的复杂冷却抑噪策略（用户明确拒绝）。
- **不改** `agent_processing_failed` 失败系统通知卡片的 Agent 名称展示格式或脱敏文案（用户明确确认沿用）。
- **不改** `single_thread` 模式 Agent 的失败投递语义与重试机制。
- **不改** 共享线协议（`packages/product-contracts`）字段定义、随包内置 Skills（`packages/personal-assistant/assets/skills/`）或离线评测宿主接线。
