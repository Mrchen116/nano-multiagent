# M1 原生验证与现场约束

通用启动、真 App 入口与版本见 [设计的 Runbook](../design.md#runbook-for-reviewer)，结论见 [审查](../review.md)。下述补充本次新增用例的输入及如何独立验证成功条件。只在专属模拟器、隔离数据库和本机高端口回环 IM 执行，不接受用户资料或正式服务。

## 约定

- 真实 UI 使用测试副本中的环境变量。操作者先在隔离 IM 通过注册、审批、登录流程准备合成成员和独立测试群。每个发送用例准备一个未输入草稿的新会话，正文、标题和后续消息都可唯一识别。只在副本内注入凭据，原始输出受限保存。房间名、样本正文和发送键不能跨实验混用。
- 新增 `ChatConversationJourneyUITests` 使用当前已登录成员。各次执行一个完整标识，通用输入是 `NANO_UI_ORIGIN`、`NANO_UI_CHAT_TITLE`、`NANO_UI_MESSAGE`。消息由另一成员预先发送，只有当前群有这个正文。下表的其他变量统一加 `NANO_UI_` 前缀。
- 主机需要同步时，读取对应的 `1115_OBSERVATION` 标记。每次只响应当前用例一次。中断使用独占的回环监听器，关停时只关闭这个监听器接收的套接字，保留 IM 和数据库。确认端口已释放，按要求恢复同一地址，记录真实时间。不能通过模拟全机断网或改动公共服务制造故障。
- 发送后检查隔离服务的 messages 表。按会话、发送者、正文或贴纸与 caller_idempotency_key 对应实际触发操作，确认每键只有一条完成记录。同时检查 thread_root_id、reply_to_json、sticker_json、attachments_json。只看到乐观气泡、键盘消失或出现进度图标均不足以证明送达。

## 操作与检查点

| 方法 | 输入与主机操作 | 需同时观察 |
|---|---|---|
| testQuoteAndFollowUpKeepComposerAvailable | REPLY_TEXT、FOLLOW_UP。长按原文触发 iOS 选区菜单 Quote | 引用后继续发送。首条带引用，第二条不继承。 |
| testThreadSearchReturnsToRepliesAfterDetailsAndForeground | REPLY_TEXT、FOLLOW_UP。将后者设置成唯一可检索词。通过详情返回和主屏幕切回，再从 Thread 进入 | 两条回复同属一根，输入框分开，搜索命中后回到完整话题。 |
| testSendStickerWithAnIndependentDraft | DRAFT_CONTENT。选中 Crewden Buddies 的 Got it! | 贴纸单独发出，原文仍在输入区，数据库贴纸字段非空。 |
| testPhotoSelectionKeepsTheCurrentDraft | REPLY_TEXT。专用相册使用 simctl addmedia 放入合成材料作为最新一张。本次为 AppIcon.png | 系统选图确认前后保留输入，图文同泡，服务端含一张附件。 |
| testMarkReadThenRecoverPreferenceWrite | 提前产生未读且未置顶。看到 preference-ready 断开监听，看到 preference-failed 恢复 | 标读后菜单项消失。置顶失败时显示 Retry，恢复并点按后可见 Unpin。 |
| testDiscardRemovesOnlyTheAffectedMessage | DISCARD_CONTENT。先追加一条待丢弃的独立样本。看到 discard-ready 后按下述方式提交删除 | 只有目标消失，邻近正文及输入区保留，重启后读不到被丢弃内容。 |
| testForegroundReminderKeepsBodyPrivateAndOpensItsConversation | REMINDER_TITLE、REMINDER_CONTENT。看到 reminder-ready 后，另一成员向目标会话真实 POST 该正文 | 提醒包含会话和新消息状态，不泄露正文，点按打开目标后才看到正文。 |
| testSecondAccountKeepsOnlyItsOwnOfflineConversation | PREVIOUS_CHAT_TITLE、PREVIOUS_MESSAGE、PREVIOUS_DRAFT_CONTENT。先由 A 在旧会话执行 testPrepareSeparateAccountDraft，使用 testPrimeFromRealServer 校验 A 身份并在设置退出，换 B 登录、在线打开仅 B 可读的群，断开监听 | B 离线首屏及内容不含 A 的群、正文、旧草稿或失败重试。 |

本次局部删除为受控输入。专用进程使用 IM 的 createServer 装配，在隔离库仅选取当前合成群和预先写入的特定样本。按 chat-streaming 的 message_discarded 事务顺序，使用 records.discard、records.chatEvent 创建并提交事件后 publishCommitted。真实客户端走正常用户流及重启读取。本操作不覆盖节点流式写入鉴权、真实模型或其他发送者，不为此新增测试路由。

## 旧页、反馈与访问比较

- 两树共用同一测试驱动、服务和模拟器。依次核对安装后的 NanoIMBuildRevision。基线用独立的 app，保留容器。断连前先取得健康快照和 WebSocket 握手，监听器原样转发流量。由主机记录 close、listening、HTTP 101 和消息请求开始时刻。101 和发出 GET 都不等于客户端完成同步。
- 3 秒故障从 owned-outage-short-ready 开始计时，允许主机在原有 0.6 秒列表采样期间触发。以实际开始与恢复时刻为准。换算每个观测区间的墙钟时间，只有起止都在故障内才计数。列表和会话都必须覆盖，缺一不可。12 秒故障核对阅读锚点、输入框和导航位置、恢复、重新进入后的真实尾部。
- 使用 120 条独立会话，仅对含 before_message_id 的旧页请求延迟返回。将请求、Latest 点按和响应放行时间对齐，确认点按时旧页仍未返回。分别复核晚到前后的三次采样。
- 私有群执行原撤权断言。公开群另用两个等价账号，各只加入待移出群和保留群。将原私密撤权用例作为差异探针，对照两版可见内容与离线列表，保留失败。不能把私密群的期望改成公开群行为，也不能仅凭长列表首屏断言全表缺席。

## 复核索引

第二轮使用 iPhone 17 Pro、iOS 26.4.1、竖屏 402 × 874 pt。UDID 为 18D02B52-8278-4A97-A354-4E480A6FEAD9。专属 IM 的 58453 与回环监听器的 59308 均属于这次实验。以下标识对应 nano-1115-round2 目录内的日志、同名结果包或视频附件。成功与失败都保留。

| 样本 | 时间或视觉证据 | 限制 |
|---|---|---|
| basehistory、nexthistory | 两版均从真实 300 末条向前滚动至 278，并停留后点 Latest。进入与回底均取得三帧 y=691，输入框上方可见。 | 两版均用原 3 秒与几何断言。 |
| baselong、nextlong | 主机实际关停 12.001 / 12.002 秒，阅读锚点和输入框位置保持。恢复后重新进入各三帧 y=690.33。 | 记录传输层时间，未推断客户端完成同步的时刻。 |
| baseshort、nextshort | 3.003 / 3.005 秒。故障期间列表和会话完整采样数分别 5 和 2、5 和 0。 | 两次 XCTest 返回成功，第二次会话覆盖不足，不能作完整结论。 |
| baseshort2、nextshort2、relay.log | 同一触发策略，在原 0.6 秒列表采样中给主机约 0.25 秒。实际关停 3.001 / 3.002 秒。故障内两版各 3 次列表、1 次会话完整样本，全部 34 / 33 次观测中未出现反馈或旧状态行。行 y=487.5 和尾部 y=690.33 不动，断开后 4.622 / 4.507 秒记录到 WebSocket 升级。 | 不推断首次 short13 的原因。 |
| race、relay.log | 旧页在 1797997113.004 开始等待，1797997114.188 点 Latest，1797997116.809 释放。实际从 61 处加载历史回到 116–120，返回和延迟释放后各有三帧 y=691。 | 只延迟真实旧页，未伪造服务端结果。 |
| threadB | 12 张原生截图。冷打开、内存、磁盘、离线、恢复通过，输入框 y=790，尾部 y=620。卡片展开后下方附件从 y=307 到 431.67，首段文字读点未动。 | 真 App 和 SQLite，DEBUG 合成传输。 |
| quote1b、replies1b、sticker1、photo3、sent-rows | 真实群中分别完成引用后继续发送、话题连续回复、贴纸、图文共六条。按键各一条 completed，主聊天第二条不带引用，两个话题回复均有根，图文含一个附件。 | 截图中部分气泡仍在发送，服务记录单独确认完成。 |
| preference1、discard、reminder1 | 标读与受控断线后置顶失败重试。提交事件 795 后局部删除和重开。真实前台新消息不展示私人正文，点开后进入目标并见原文。 | 删除按上文受控注入，提醒由正常 HTTP 发送。 |
| basevisitorB、nextvisitorB、basevisitorOffline、nextvisitorOffline | 两树在线移出后同见 Join group，输入框消失。两组单独账号的离线首屏都只有保留会话和被移出的公开群，后者仍有历史预览。 | 使用私有撤权预期作差异探针，保留四次失败。basepublicOffline、nextpublicOffline 的长列表虽返回成功，未据此声称全表缺席。 |

## 高卡片原始失败

真实 IM 读取本次专属数据库的渲染样本。卡片由主机在隔离夹具中用 validateInteractiveSource 校验后准备，无模型、真实节点、卡片提交或用户数据。两版使用相同内容、视口和 App 入口，保留三秒和三帧原判据。

- frozen.json 的只读样本使用带下划线的标记，tall 截图显示两行实际文字 fixture763300，AX 未给出正文叶子。校对标记后的 basetall2、tall2 都只显示加载指示，不能将其解释为仅由标记不一致导致。
- active-frozen.json 是独立的两组 300 条样本，摘要 49819d29640ae9a90b0fd131ef80f44aabe6853747d94d113a6dd80741e99ded。末条含 27 行合成卡片，Title 和 Text 都写 EndMarker763300，以最后一个 Text 为准。baseactive、nextactive 在时限内分别有 0/2、1/4 个可见样本。复开 baseactivewarm、nextactivewarm 分别 0/1、1/3。四个原断言都失败。
- 首组两份 AX 的最终 Text 均为 y=683、h=19，上方同名标题在 y=651。独立检查录像与失败截图，最终确实到达末行，未见新增位置偏移。另按原视频帧时间戳核对末尾文字像素带，四段可辨认字形均为 y=687–697。该观察不代替三秒内的稳定性断言。不能从这四次失败推断高卡片的详情返回和前台重入通过。普通聊天的详情和前后台由 replies1b 独立覆盖。
