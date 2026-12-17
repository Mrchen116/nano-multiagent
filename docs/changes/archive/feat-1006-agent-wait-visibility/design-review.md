# feat-1006 设计评审

## Round 1

- reviewer: Codex 独立 reviewer `/root/design_review`
- target: `11d4b866e`，基线 `origin/develop e8c929fe7`，本单 spec、design、5 份 delta、prototype 与 M1
- review_mode: full
- mode_reason: Gate 2 首轮，覆盖用户已认可的聚合版和指定执行停止。
- started_at: 2026-12-17T21:08:37+09:00
- completed_at: 2026-12-17T21:11:53+09:00
- duration: 0:03:16

### Verdict

**Issues Found · 1 CRITICAL / 2 WARNING**。历史问题闭环不适用。聚合与分权方向成立，以下问题须先修订。

### Issues

- **R1-C1 · 停止确认低估了会被暂缓的任务范围。** `prototype.html:84` 和 `design.md:43,57–59`。我在 360 宽度展开重试详情、点停止，看到“本轮可能同时处理多个聊天……关联任务也可能暂缓”。`packages/personal-assistant/src/task-execution.ts:30–32,126` 对 Global 不传聊天限制，`apps/im-server/src/task-graphs.ts:917–924,1260–1280` 按该 Agent 在所有可写聊天中负责的进行中和等待中任务筛选，排除冻结项，没有本轮关联条件。即使本轮只读出货表，另一个聊天里此前等待反馈的任务也会被暂缓。用户无法据此判断停止代价，违背 spec 的确认前知情要求。保留已定执行范围，在 Web 和原生确认明确说明也会暂缓该助手在各聊天中负责的进行中和等待中任务，含本轮未处理的任务。仍说明已完成操作不撤销。M1 放一项其他聊天中本轮未触及的等待任务，核对取消和确认的差异。
- **R1-W1 · 普通进展无法可靠校准已打开的私聊。** `design.md:40,49–50` 设定连续 60 秒无进展，私聊临时通知只写到进入或退出重试。假设第 0 秒关联消息，第 55 秒工具完成，第 60 秒时客户端仍拿着旧起点。没有 Work 权限的发送者收不到 `apps/im-server/src/work.ts:139–154` 的更新，工具完成也不会命中 `work-records.ts:390–421` 的 changedChats。Web `chat-workspace-page.tsx:577–584,1618–1621` 普通成员消息页不定时重读，iOS `ChatStore.swift:2201–2204` 不靠 Work 事件刷新消息。会过早报久等，已经久等时也可能在恢复进展后继续计时。补明确的消息级校准和撤下路径，例如由 IM 依据最新起点仅在进入/退出久等或失效时临时通知关联发送者重读，不逐次落库。M1 用只能聊天的账号，前台不切页验证阈值之前和之后出现普通进展。
- **R1-W2 · 重试结束与本轮结束不能共用结果。** `design.md:41,51,56–57` 明确模型恢复后可继续工作，控制目标包含重试段。弹窗打开后模型已恢复而原生 turn 仍在执行，确认会被正确拒绝，但统一显示“本轮已结束”会误导用户重发。仅确认本轮结束时如此提示。原段失效或更换时刷新当前状态，明确“重试状态已变化，未停止”，与回执丢失的待确认区分。M1 覆盖同轮恢复后再确认，验证没有取消或暂停副作用。

### Coverage 与证据

- **现状和职责。** `packages/dsh-integration/src/index.ts:568,610–635,1510–1530` 的实际装配接入恢复策略和会话通知，`model-connection-retry.ts:36–52` 先记计划、退避后才记 started，`inbox-delivery.ts:27–53` 已有公开流有效输出判断先例。PA `global-agent.ts:123–149,2179–2211,2298` 通过主会话通知读取分页，映射逻辑轮次并提交检查点。由 integration 判断运行事实、PA 合并并通过 WorkSync 交付终值、IM 按查看者分流可复用现有职责。保持长段定长、首退避 0 次、仅最终事实入历史，不承诺压缩原生记录。当前 `work-projection.ts:111–127` 的 replayFrom 在未结束时指向轮首，实施要按设计使用增量序号归并，不能每次快照重扫；10 与 10 万次对比、重启补传和第二段单计已列入 M1。没有现场证据支持判定 Windows 故障根因。
- **消息与授权。** `apps/im-server/src/message-records.ts:238–266` 与 `work-records.ts:390–421` 可沿用完整读取、本人、未回复及运行状态；查看权限与消息关联独立。Work `work.ts:719–730` 具备 owner 复核。现有 `session.cancel` 在 `index.ts:1584–1600` 有跨 await 副作用，专门条件取消、同步认领与准入屏障必要，不能转发裸命令。聊天原路径、独立话题 Worker 和 Inbox 保留。验证需区分 R1-C1 和 R1-W2。
- **Agent Context 设计审查。** `apps/im-server/src/gateway.ts:833–851` 现有暂停需真人原消息，设计给 Work 独立凭据并用原幂等事务，避免伪造消息。`messaging.ts:1059–1068` → PA `inbox.ts:858–892` → integration `index.ts:1649` 已能传递结构化真人控制。沿用 “Application-attested human Task control” 的范围、旧输入不能恢复及不增加权限说明，带真实 actor、任务引用、作用域、时间及版本，不虚构 original_user_message_id。设计安排从隔离真实模型后续请求验证该来源、停止后行为及展示事实不入上下文，符合需要。
- **界面设计审查。** 独立查看设计列出的 base-chat、base-card、base-work 原图，Chromium 本地操作本版 HTML，1280×800、768×900、390×740、360×740。开关标注、输入草稿、从头像及消息进详情，切 0/2/126/10 万、只读和仅聊天、跨聊、未同步、恢复与回复、失败重试、取消及确认停止、重置。原有气泡和输入区层级保留，主状态与灰底最近调用分开，窄屏大数分行、三项详情保持展开，默认焦点在继续等待，返回草稿未丢。停止后果说明见 R1-C1。复查入口为本单原型，代表画面可对照 design 末尾的 summary-360-large 和 summary-1280-active。已关闭独立浏览器，无常驻服务。
- **Delta 与交付。** 五份 ADDED 分别归入 gateway/agent-capabilities 和 im 的 agent-work、conversations-messages、web-chat-ux、ios-client。与现有消息资格、Native 隐藏子执行及原有恢复策略可并存。不同通知调度和原生展开样式也能满足相同语义。单组 M1 的 A–C 与 must-match 对应，无并行所有权冲突，无一次性迁移。product-journey-review、frontend-experience-review、agent-context-review 均已安排，隔离 daily 栈真实模型工具后断连再恢复、停止及后续请求，双身份双聊天与换轮，Web 录屏、窄屏确认及 iOS 模拟器路径与影响相称。共享桌面无专属宿主变更。本轮只判断设计，未运行实际模型、后端容量、iOS 或 Windows 客户端验收。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。TaskExecution.scope 对 Global 不限聊天，task-graphs.ts 的 execution_pause 筛选所有可写聊天下该助手负责的 doing/waiting 并排除冻结项。已改 prototype 确认框、spec、Web 与 iOS delta、design 关键决策和 M1 验收，明确包括本轮未触及的任务，停止范围维持现有规则。
- R1-W1 accepted。Work 事件不足以覆盖仅聊天账号。design 接口与数据流 4、spec 与 conversations-messages delta 明确 IM 按真实进展重置阈值，只在状态切换临时通知相关发送者重读，不逐次落库。M1 补前台 55 秒及超过阈值的测试。
- R1-W2 accepted。design 接口与数据流 5、spec 与 agent-work delta 将明确结束、同轮恢复或换段、回执未知区分。M1 验证同轮恢复后的旧确认不产生任何停止副作用。

## Round 2

- reviewer: Codex 独立 reviewer `/root/design_review`
- target: `b491d3bf7`，对比 `11d4b866e`
- review_mode: delta
- mode_reason: 复查三项修订及其影响。私聊通知补充了服务端计时决定，需查阅修订后的数据流、场景和客户端消费路径。停止作用范围、授权、跨包分工、用户目标和 M1 边界未变。
- started_at: 2026-12-17T21:13:36+09:00
- completed_at: 2026-12-17T21:14:20+09:00
- duration: 0:00:44

### Verdict

**Approved · 0 CRITICAL / 0 WARNING**。Gate 2 设计通过，可以进入实施。

### Coverage 与历史问题闭环

- **R1-C1 · accepted → closed。** 复核 `spec.md:81`、`design.md:43,135`、Web 和 iOS delta 及 `prototype.html:84`。确认内容现在对应 `apps/im-server/src/task-graphs.ts:917–924,1260` 的跨聊天范围，明确进行中和等待中任务，包括本轮未处理的任务，保留已完成操作不撤销的说明。独立操作新版 Chromium 原型，关闭标注，从私聊经详情到停止，在 360×740、390×740、1280×800 均可一次读完整段及两个按钮。默认焦点在“继续等待”，取消后仍为 126 次重试，重新确认后原位展示停止结果。原型浏览器已关闭。实际对其他聊天等待任务的影响列为 M1 对照验收。
- **R1-W1 · accepted → closed。** `spec.md:50`、`design.md:50,135` 和 conversations-messages delta 明确 IM 根据真实进展替换阈值定时器，发送者仅在状态转换时收到临时刷新并重新鉴权读取。第 55 秒工具完成会把触发时刻推至第 115 秒，进入久等后有进展则通知撤下。无需 Work 资格、无逐次持久事件。对照 `apps/im-server/src/gateway.ts:312–354` 的浏览器及会话权限路径、Web `chat-workspace-page.tsx:1618–1621` 及 iOS `ChatStore.swift:2201–2205`，该路径可独立于 Work。iOS 实施需让临时刷新帧在持久事件 ID 过滤前触发重读，M1 仅聊天账号前台测试覆盖两侧时序。
- **R1-W2 · accepted → closed。** `spec.md:81`、`design.md:51,56–58,135` 及 agent-work delta 已区分原轮明确结束、同轮恢复或换段、回执未知。仅第二类明确提示重试状态变化未停止并重读，节点条件不符不建立屏障、不取消或暂停。M1 保持弹框至同轮恢复后再提交，核验界面和零副作用。
- retained_from: Round 1。比较两个提交，仅以上决定、相关场景与审查记录变化。原有 DSH 公开事件、定长聚合、WorkSync 终值、控制来源及 Agent Context 专项、未改动的原型区域、Gateway delta、单组 M1 和真实产品旅程与录屏计划沿用首轮证据。此次为设计判断，不包含后端、真实模型、原生 iOS 或 Windows 实施验收。

### Issues / Recommendations

无新增问题或建议。

### Author Resolutions

Round 2 无新增问题。复核通过，保留三项修订与实施验收义务。
