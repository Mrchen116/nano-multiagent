# bugfix-1129 按严格语义全面修复 Agent 与真人消息回执

## Relations

基线为 `origin/develop` 的 `48df81c24`。相关现行契约见 [conversations-messages](../../../specs/im/conversations-messages.md)、[gateway-relay](../../../specs/im/gateway-relay.md) 与 [global-agent](../../../specs/gateway/global-agent.md)。

## 原始报告

用户 J 在私聊话题提交群话题截图（附件 `/Users/czj/Repos/nano-multiagent/.nano-downloads/a_a65aad-image.png`）并报告：

> “这个都回复我了，还说待送达，也是bug吧”
> “你说的很多，我懒得看，你告诉我，商业产品这里应该什么用户体验”
> “我意思是期望的「已送达」和「已读」的语义是啥”
> “对于agent来说，这个是什么定义，inbox提醒已放入了context？对于人类又是什么定义”
> “现在是哪个场景有问题？”
> “ok，再检查下，我要彻底按照你前面说的语义。根本的修复”
> “检查是否还有其他场景有问题”
> （引用“普通消息已稳妥进节点队列，但要等模型开跑才变「已送达」”）“其实我更倾向于模型上下文中存在对应的inbox提醒才是已送达。”
> （确认最终口径与本单范围后）“ok”

Agent 解读：原始现场为群聊话题中 `禅` 已通过直接委派由 Antigravity 一级 worker 全程直答，在人类发问“我还不太理解，怎么评分” 32 秒后以 `reply_to` 精准引用该条回复，但回执浮层仍显示「Xi Chen 已读、禅 待送达」。经用户 J 最终确认，本单不仅修复话题直答回执漏报，而是按明确的严格语义全面核查并根修 Agent 与真人（私聊、群聊、话题、离线重连、多设备、各客户端）的所有回执误报、漏报与漏刷新问题。

## 澄清记录

用户 J 最终确认的产品语义与范围边界：

1. **Agent 回执语义**
   - **已送达（`received`）**：模型上下文中实际存在对应的收件提醒（Inbox 提醒或话题直答注入的消息）且得到模型响应确认；仅持久入节点收件队列、节点在线、待审核或传输确认不推进「已送达」。
   - **已读（`read`）**：模型实际拿到这条消息的正文。只知道「有一条新消息」（如仅见 Inbox 提醒摘要或 `inbox(check)`）不算已读；已读不等于已理解、已开始做或已完成。
2. **真人回执语义**
   - **已送达（`received`）**：对方至少一台设备确认已同步到这条消息。
   - **已读（`read`）**：消息在前台聊天窗口的可见区域里出现过。只收到系统推送不算；在会话列表点击「标为已读」仅清除读者自己的未读红点，不向发送方上报「已读」；打开长未读聊天直接落底时，仅对屏幕上实际露过面的消息向发送方上报「已读」（读者自己的未读红点照常清零）。
3. **本单范围与非目标**
   - **范围**：按上述语义彻底修复 IM 服务端、Node / PA / DSH / External CLI、Web、Desktop（macOS / Windows）与 iOS 全端的回执产生、写入、持久化、清理与实时展示。
   - **非目标**：本单不新增「迟迟送不到时」的额外超时延迟或失败提示 UI（维持既有私聊 Agent 等待条与气泡回执样式）；SingleThread 私聊维持现行不生成逐人回执的边界；本单只在隔离环境验证并提交 PR 至 `develop`，不合入、不部署、不操作生产。

## 现象与复现

1. **原始线上反馈与本地隔离复现（话题直接委派直答）**
   - 隔离内存环境将真实 `apps/im-server` 与 `packages/personal-assistant` `GlobalAgent` 串联：群聊话题绑定直接委派 worker 后，发送者 `J` 在话题内发言，`Xi Chen` 标记已读，worker 收到消息并调用 `thread_reply(reply_to_message_id=...)` 精准引用回复。
   - 实测节点仅向 IM 发送 `accepted` 与 `completed` 两条 `node.delivery_receipt`，从未发送 `sent` 或 `read`；最终 `relay_tasks.status='completed'`，但 IM `message_receipts` 中 `Xi Chen` 为 `2 (read)`、`禅` 永久停留在 `0 (sent)`，详情与话题接口均返回「禅 · 待送达」。同一群同一话题解除委派走普通 Inbox 对照路径则正常依次发出 `accepted -> sent -> read`。
2. **全端代码核查发现的其他语义偏差**
   - **Agent 侧**：外部 CLI 主引擎无 `inboxDelivered` 上报路径导致永远卡「待送达」；外部 CLI 读带光栅图消息（或文本脱敏后）无法通过 `commitRead` 导致永远不变「已读」；SingleThread 群聊在内部群和 CLI 运行时未等模型收到就提前上报「已读」。
   - **真人侧（误报已读）**：Web / Desktop 仅检查 `visibilityState` 不检查窗口聚焦（`document.hasFocus()`），失焦窗口（甚至同时弹出桌面通知时）立刻标已读；Web / Desktop / iOS 打开长未读聊天落底时通过单调水位线 SQL 将屏幕上方从未露过面的旧消息全部标成「已读」；iOS 主聊天未检 `scenePhase == .active`、未排除被话题页/弹窗/输入框遮挡的区域，`ThreadView` 无前台与可见性判断；Web / iOS 会话列表「标为已读」向发送方发出「已读」。
   - **真人侧（漏报送达 / 漏报已读 / 漏刷新）**：Web / Desktop / iOS 冷启动、重连或 `resync_required` 后未点开的非当前聊天漏报「已送达」；Web 与 iOS 话题分页、消息上下文定位、搜索/详情读取漏调 `confirmMessageDelivery`；iOS WS 送达确认受 `shouldNotify` 过滤过窄；Desktop 最小化到托盘后 Rust 后台通知流收到消息未上报「已送达」；Web / Desktop / iOS 向上浏览或跳转定位未读消息因未贴底而漏报「已读」，且 `/read` 失败后本地游标锁死不重试；iOS `ThreadView` 收到 `message.receipts_changed` 不刷新；Web `chat-stream-reducer` 在 `message.reconciled` 时丢失无 `agent_handling` 真人消息的 `receipts`。
   - **IM 服务端范围脏数据**：移除群成员时未清理该成员的未送达（`status=0`）回执行，导致群消息聚合图标永久停在「待送达」；生成回执时未排除 `is_stale=1` 或 PA 明确排除的会话。

## 影响范围

覆盖 Web、Desktop（macOS / Windows）、iOS、IM 服务端及 Node（DSH / External CLI / Global / PA / SingleThread 群聊）的私聊、群聊与话题逐人回执。所有用户发送的带回执普通消息均受影响，包括多设备同步、离线重连和直答话题场景。

## 根因分析（RCA）

1. **Agent 回执链路割裂**：普通 DSH 主会话由 `InboxDelivery` 驱动 `sent`、`commitInboxRead` 驱动 `read`，但该语义未统一延伸到：① 话题直接委派直答路径（`acceptDelegatedRelay -> markDelivered -> settleMessageRelays('completed')` 完全绕开 `sent` 与 `read`）；② 外部 CLI 主引擎（`EventLedger.recordInboxDelivered` 未接线、`host-gateway` 缺失 `inbox.prepare` 且脱敏后 digest 失配）；③ SingleThread 群聊（内部群及 CLI 未携带真实的模型消费证明 `providerDelivered`）。
2. **真人已读与未读水位线强耦合**：IM 服务端仅有单一的 `POST /read(last_read_message_id)`，同时承担“清读者未读数”和“把 `rowid <= last_read_message_id` 全部标 `message_receipts.status=2`”两项职责，导致列表清红点、打开长聊天落底、跳到底部都必然产生假「已读」；各客户端也缺乏完整的前台聚焦 + 遮挡排除 + 可见区域（Intersection / 几何相交）逐条上报机制。
3. **真人送达确认入口分散且缺离线补齐**：仅在 live WS 与主时间线 `listMessages` 调用 `confirmMessageDelivery`，遗漏话题页、上下文/详情、Desktop 后台托盘流，以及冷启动/重连/resync 跳过 WS 回放时的非当前会话未确认消息。
4. **回执生命周期与刷新缺口**：服务端退群未清理未送达行；iOS 话题视图未订阅无 `thread_root_message_id` 的 `message.receipts_changed` 刷新；Web reducer 仅在存在 `agent_handling` 时保留 `receipts`。

## Requirement: Agent 逐人回执严格反映模型上下文送达与正文读取

### Scenario: 话题直接委派直答准确推进已送达与已读

- **GIVEN** 群聊或私聊中的话题已直接委派给一级 worker（DSH 或外部 CLI 运行时）
- **WHEN** 真人在该话题发送追问消息，消息先在节点持久入队，尚未进入 worker 模型上下文
- **THEN** 发送者看到的该 Agent 回执保持「待送达」
- **WHEN** worker 模型实际收到该条消息正文（并产出有效模型输出、工具调用或 `thread_reply`）
- **THEN** 节点上报送达与已读回执，发送者看到的该 Agent 回执推进至「已读」；若 worker 在模型收到前崩溃并回退至主会话 Inbox，则不误报已送达或已读，改由主会话 Inbox 链路按模型实际接收推进

### Scenario: 外部 CLI 主引擎正常推进已送达与含图/脱敏消息已读

- **GIVEN** Global Agent 或 Personal Agent 使用外部 CLI（Codex / Claude / Antigravity / ACP）作为主运行时
- **WHEN** 包含新消息的 Inbox 提醒实际送入主 CLI 模型上下文并得到模型有效响应
- **THEN** 发送者看到的该 Agent 回执从「待送达」推进至「已送达」
- **WHEN** 主 CLI 调用 `inbox(action="read")` 完整读取该消息正文（包括含光栅图片或命中脱敏规则的消息）
- **THEN** 读取事实持久提交，发送者看到的该 Agent 回执推进至「已读」；在忙碌、待审核或仅完成入队/提醒前不提前报「已送达」或「已读」

### Scenario: SingleThread 群聊不在模型收到前误报已读

- **GIVEN** SingleThread Agent 位于群聊中（含主人内部群及外部 CLI 运行时）
- **WHEN** 群成员发送消息，节点已接单但模型请求尚未成功返回有效模型输出（或本轮调用失败）
- **THEN** 该 Agent 回执最高停留在「已送达」，不得提前误报「已读」；仅当模型实际收到该消息并产生有效输出时推进至「已读」

## Requirement: 真人已送达覆盖所有真实同步入口且不因重连或后台遗漏

### Scenario: 冷启动、离线重连与多设备后台同步准确上报已送达

- **GIVEN** 真人收件人处于离线，其他成员在私聊、群聊或已关注话题发送了带回执的消息
- **WHEN** 收件人重新上线打开 Web、Desktop 或 iOS（停留在会话列表或另一聊天，未点开该会话），或 Desktop 缩在系统托盘后台运行时同步到该消息，或通过话题分页、消息上下文定位、搜索/详情同步到该消息
- **THEN** 客户端向服务端确认已同步的对应消息，发送者看到的该真人回执推进至「已送达」，且不会误报「已读」

### Scenario: 成员移出或失效 Agent 不把群回执永久卡在待送达

- **GIVEN** 群聊中某条带回执消息对某位未送达成员或已失效/被排除的 Agent 生成了跟踪
- **WHEN** 该成员被移出群聊，或创建消息时某 Agent 处于失效（`is_stale=1`）或 PA 明确排除范围
- **THEN** 已移出成员尚未送达（`status=0`）的回执被清理，失效/排除 Agent 不计入分母；其余在群成员全部送达/已读后，消息聚合状态正常推进

## Requirement: 真人已读严格要求消息在前台聊天窗口可见区域出现

### Scenario: 失焦、后台、被遮挡与仅收到推送不误报已读

- **GIVEN** 真人收件人在 Web、Desktop 或 iOS 打开了聊天窗口或话题页
- **WHEN** 浏览器标签页在后台、Desktop 窗口失去焦点（位于其他应用背后或正弹出系统通知）、iOS 应用非 `.active`、或聊天页被话题页/弹窗/底部输入框遮挡时，新消息到达
- **THEN** 该消息最多推进至「已送达」，绝不向发送方上报「已读」；直到窗口重新回到前台且获焦、且该消息实际出现在可见区域后，才上报「已读」

### Scenario: 长未读落底、向上浏览与跳转定位按实际可见消息逐条上报已读

- **GIVEN** 聊天或话题中存在多条未读消息（例如 30 条，首屏落底仅能显示最后 6 条）
- **WHEN** 收件人在前台聊天窗口或话题页直接落底查看最后 6 条，而未向上滚动查看前 24 条
- **THEN** 仅屏幕上实际露过面的 6 条消息向发送方上报「已读」，其余 24 条保持「已送达」；收件人自己的会话/话题未读红点照常清零
- **WHEN** 收件人向上滚动浏览 earlier 未读消息，或从引用/搜索跳转定位到中间某条未读消息并使其出现在前台可见区域
- **THEN** 实际露过面的对应消息立即向发送方上报「已读」，无需滚回底部；若上报因网络瞬断失败，重连或重新获焦时自动补报，不锁死游标

### Scenario: 会话列表手动标为已读不发送已读回执

- **WHEN** 收件人在 Web 侧边栏右键或 iOS 会话列表左滑点击「标为已读」（未打开聊天窗口查看消息正文）
- **THEN** 收件人自己的会话与未读话题红点全部清零并在多设备间同步，但对应消息向发送方展示的回执保持「已送达」，不推进为「已读」

## Requirement: 各端回执展示实时刷新不丢失

### Scenario: iOS 话题视图与 Web 消息更新正确保留并刷新回执

- **WHEN** 群聊或私聊话题中的收件人（真人或 Agent）回执发生变化，服务端广播 `message.receipts_changed`
- **THEN** Web、Desktop 与 iOS 的主聊天页与话题页均实时刷新对应消息的回执标记（含打开中的回执详情浮层）；Web 在收到 `message.reconciled` 时不丢弃真人消息已有回执

## 修复方向

1. **拆分服务端已读语义**：保留 `POST /im/v1/conversations/:id/read` 的未读红点水位线语义，新增可选参数或独立逐条已读回执接口（`receipt_message_ids` / `read_receipts`）使“清未读”与“逐条可见已读回执”彻底解耦；同步扩展同步/收件确认机制覆盖离线重连的非当前会话与清理退群未送达脏行。
2. **补齐 Agent 全路径回执**：接通话题直接委派直答的真实模型消费已送达+已读上报、外部 CLI 主引擎的 `inboxDelivered` 与 `inbox.prepare`/脱敏兼容读取、以及 SingleThread 群聊的真实模型消费门控。
3. **统一 Web / Desktop / iOS 真人可见性与送达上报**：Web/Desktop 与 iOS 统一以“前台 + 获焦/未遮挡 + 可见区域相交”驱动逐条已读上报（带失败重试），补齐话题/上下文/托盘后台/冷启动重连的送达上报，修复 iOS 话题实时刷新与 Web reducer 回执保留。
