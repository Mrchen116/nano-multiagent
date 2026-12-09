# iPhone 话题阅读设计审查

## Round 1

- Reviewer target：独立 reviewer design872，设计 289364697，产品基线 7ffb749f9
- review_mode：full。首次审查四项目标、增量契约和 M1。
- started_at：2026-12-05T23:17:52+09:00
- completed_at：2026-12-05T23:19:20+09:00
- duration：88 秒
- Verdict：Issues Found。0 CRITICAL / 2 WARNING。

### Coverage

`ConversationView` 打开 `ThreadView`，后者使用无 query 的 `ChatAPI.threadMessages`。IM 在 `apps/im-server/src/messaging.ts` 的 thread handler 已支持 limit、根限定的 before/from_cursor，返回按时间排列的回复、root、following 和 next_before。分页与合并可归 iOS 客户端负责。

`MediaViews.swift` 的附件和 Markdown 受保护预览均会读取图片；当前点图展示已经下载的 UIImage。服务端 `apps/im-server/src/media.ts` 支持鉴权后的栅格图缩略图。复用 IMClient 凭据生命周期、让自动媒体为文字让出连接、由原生点图入口取原图的职责合理。文字投影适合放进现有 ChatRepository 账户库，其 revoke、discarded_messages、execution cleanup 与分区关闭都是新表的接入点。无需生产迁移。

delta 的归属是现行 iOS 客户端契约，四项用户目标都进入需求或方案。M1 同一设备与网络测 300 条回复、同 PNG、慢图并发，另走原生打开、翻页、点图、离线冷开，测量边界能分别检查传输量、等待和实际可见文字。没有新增布局决策需要原型。以下两个分页行为需要补进设计与 M1，其他检查均为设计阶段判断。

### Issues

- **R1-W1** — 分页后话题总数会被误读。基线 `ThreadView.swift:76` 将当前 items 中非通知行的数量标为整个话题的「N 条回复」。改用 15 条窗口后，300 条话题打开会显示 15，向上翻页还会不断增加。请明确使用服务端根消息已有的 `thread.reply_count` 或同等权威总数，增加总数与窗口条数独立的验收。
- **R1-W2** — 点击指向更早页的引用会失去定位。基线 `ChatMessageView.swift:94` 调用话题的定位回调，`ThreadView.swift:133` 只对已加载 ID 调用 scrollTo。旧的全量响应包含原文，15 条首屏会使有效的旧引用静默失效，违反现行 `docs/specs/im/ios-client.md`「从搜索或引用回到原文」。请约定如何在原话题按需找到目标和相邻上下文，以及目标不可访问时的反馈。在 300 条 fixture 中让最近页回复引用一条更早页回复，从真实入口点击核对。无需依赖待合入的 #648。

历史问题闭环：首次审查。无可选建议。

作者修订：在设计和 delta 补充标题总数、显式跨页引用查找、取消与失败反馈及 M1 验收样本。

## Round 2

- Reviewer target：独立 reviewer design872，修订 1c5fa847f。
- review_mode：closure。修订仅涉及上一轮的两条分页问题与相应验收样本；其余设计范围、接口与测量边界沿用 Round 1。
- started_at：2026-12-05T23:20:21+09:00
- completed_at：2026-12-05T23:20:27+09:00
- duration：6 秒
- Verdict：Approved。0 CRITICAL / 0 WARNING。

### 历史问题闭环

- **R1-W1 — closed**。作者指定在线总数来自 root.thread.reply_count，离线有独立的缓存条数口径。设计的同一验收样本同时要求首次载入 15 条、标题显示 300，能发现将列表长度误当总数的实现。
- **R1-W2 — closed**。作者指定从原话题当前游标逐页补至目标或末页，命中后定位；换目标或离开时取消，临时失败、原文不可访问各有反馈。验收覆盖从最近页点到第 1 条及原文无法取得，delta 记录了跨页原文和失效反馈。现有 IM 分页响应支持这条路径。
