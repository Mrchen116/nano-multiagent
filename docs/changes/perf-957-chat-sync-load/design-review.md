# perf-957 设计审查

## Round 1

- reviewer 为独立 Codex 子代理 `/root/design`，target 为 `codex/perf-957-chat-sync-load@aea8027cd` 的 design.md 与 motivation.md，基线 `de5964070`。
- review_mode 为 full。mode_reason 为首次审查，覆盖完整需求与生产入口。
- started_at 为 2026-12-13T19:56:08+09:00，completed_at 为 2026-12-13T19:57:54+09:00，duration 为 106 秒。

### Verdict

Issues Found，1 CRITICAL / 2 WARNING。

### Coverage 与证据

- 现状与目标。核对原始 IM-Load-Audit 与本轮 before.log。5/30 个私聊、100/300 个群同步分别为 113/613/1813/5413 次 SQL，50/60 条普通消息为 477/567 次。M1 同机对照、SQL 减半、资源与真实时延同时检查有依据。没有崩溃或线上容量结论。
- 服务端与权限。`apps/im-server/src/server.ts:343–344,513` 装配 Messaging、Gateway 与路由。`messaging.ts:331–446,1973` 确有重复授权、逐会话投影和逐条边界读取。`conversation-access.ts:107–157` 区分历史读者、只读 owner、归档禁写、私有/项目和管理权限。批量取本请求事实再交原函数裁决可保留这些区别。`message-records.ts:208–258,274–315` 将查看者回执与摘要折叠分别留在已有投影，另须保留 `messaging.ts:203` 到 `node-updates.ts:172` 的真实更新等待判断。未改 Agent 工具、执行、Prompt 或模型可见信息的选择规则。
- 回执。`messaging.ts:1813–1829,1845` 的回执与定向已读分开发送。`gateway.ts:276–289,383–395,464–492` 可在授权后按用户生成实时和重放提示。`packages/product-contracts/src/im-chat-frames.ts:234–240,272` 允许既有可选字段。`apps/desktop/src/host_server.rs:747` 启动守护进程，`notifications.rs:256–290,1489–1522` 可复用计数、静音、观察和游标保护。只改回执更新并保留无提示回退及恢复全量校准，职责合理，未侵入令牌和任务图范围。
- 客户端。`app/router.tsx:102–103` 挂载聊天页，全局事件入口另见 R1-W1。`NanoIM/App/NanoIMApp.swift:283` 创建 ChatStore，`ChatStore.swift:730–749,1561–1597,1633–1647` 的逐帧读取与已读投影需要设计中的尾批及失效保护。保留 `ThreadView.swift:271` 订阅的打开话题刷新合理，测量应区分打开话题本身与附加补读。
- 契约与交付。核对 `docs/specs/im/` 的 auth-tenancy、conversations-messages（逐人回执与 830–832 的话题未读）、desktop-client（116–124）、web-chat-ux、ios-client（179–185、371）。不变性由现有契约覆盖，换用同等权威的定向同步也可满足，no spec delta 适当。无迁移、无新视觉操作决策，按无可感知差异的性能优化不做原型或录屏合理。须证明原旅程仍成立，见 R1-C1。

### 历史问题闭环

首次审查，无历史问题。

### Issues

#### R1-C1 · CRITICAL · 跨组件结果遗漏产品旅程审查

`design.md:36–48,64,70` 仅选 change-code-review。桌面由全量同步改为消费服务端新投影，真实链路经过 IM 广播、Rust 流、角标桥接（`apps/desktop/src/tray.rs:541`），另有多端话题已读与断线恢复。浏览器单端、cargo test 与 ChatStateTests 各自通过仍可能漏掉真实接线、跨端校准或额外提醒。按 Gate 2 应在同组加入 product-journey-review，明确隔离 IM 与受审客户端构建、代表性真实入口、跨端阅读及恢复的观测和原始证据交接。桌面用实际客户端观察回执期间的角标和同步请求，iOS 原生话题结果用模拟器 App 观察，可复用同一旅程与已有证据。无需把每个规模重复跑遍所有平台。

#### R1-W1 · WARNING · 页面之外还存在逐事件列表刷新

`design.md:10,30,70` 只覆盖聊天页的两组定时器。`src/IM/frontend/src/app/App.tsx:29` 同时装载 `features/chat/hooks/use-global-message-toast.ts:350–353,405–409`。有提示的完成帧与符合提醒资格的话题回复会直接失效同一会话列表，当前正在看会话也会走后者。只并页面内读取会留下逐条请求，孤立页面测试会漏计。明确这两个入口如何共用或分工刷新，并保留聊天页未挂载时的更新与提醒。以完整 App 收到带真实提示的连续回复核对实际请求和末态。

#### R1-W2 · WARNING · Web 同会话较新已读与旧批次的先后未收口

`design.md:30` 对 Web 只列切换、卸载和撤权。另一端读完话题时，`chat-workspace-page.tsx:1499–1515` 立即更新根和未读列表，同会话先发的未读、根详情或消息页若随后到达，仍可在 1533–1542、1170–1172 写回旧计数。已读帧未必再伴随回执变化（`messaging.ts:1813–1829,1947–1963`），不能依赖下次事件修正。将较新已读优先明确应用于 Web 的合并读取，并验证在途读取期间另一端读完一根，迟到结果不复活该根且另一根仍正常更新。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。审查安排与 Runbook 增列 product-journey-review，实测完整浏览器、编译的桌面宿主通知中心及模拟器 App，核对跨端阅读与恢复。系统绘制未改。
- R1-W1 accepted。完整 App 对照已复现 22 次列表 GET。现状、决策 4 和 M1 增列全局监听，保留非聊天页行为。
- R1-W2 accepted。决策 4 和 M1 明确覆盖在途页与根、列表及另一根，已读后不能复活。

## Round 2

- reviewer 为独立 Codex 子代理 `/root/design`，target 为 `codex/perf-957-chat-sync-load@82b69e19c`，对照 `aea8027cd`。
- review_mode 为 delta。mode_reason 为同一 M1 内扩展全局事件刷新与跨端验证，未改变用户目标、公共接口、授权边界或里程碑依赖。
- started_at 为 2026-12-13T19:58:48+09:00，completed_at 为 2026-12-13T19:59:14+09:00，duration 为 26 秒。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

本轮对照 design.md 的现状、决策 4、审查编组、运行步骤和 M1 退出条件，核实全局监听与宿主接线，并检查 Chromium 基线脚本和三次原始记录。retained_from: Round 1，服务端批读、回执提示语义、权限、当前契约与 no spec delta、无迁移及原型和录屏判据均未变化。本轮仅判断方案与证据计划，实施后的性能、跨端体验和恢复仍待验收。

### 历史问题闭环

- R1-C1 · closed。Author Resolution 已接受，`design.md:46,64–68,74` 明确同组 product-journey-review、完整 Web、编译的隔离桌面宿主和模拟器 App，覆盖真实 HTTP、WS、阅读与恢复并保留原始记录。`apps/desktop/src/lib.rs:602,629` 两种入口均启动同一宿主，`host_server.rs:747,1086–1087` 的实际守护进程与 unread_total 可验证改动的角标状态，不将此推成系统托盘绘制实测。
- R1-W1 · closed。Author Resolution 已接受。复核 ux.mjs 以真实浏览器进入 /chat/one、第二身份经 HTTP 发送 20 条回复并在服务端统计请求。ux1、ux2、ux3 日志均有 20 帧话题事件、5 帧回执、22 次列表 GET、25 次主线 GET，入口最终 21 条。`design.md:10,30,66,74` 将 Round 1 查到的全局与页面监听纳入同一刷新范围，保留页面未挂载时的更新和提示资格，并以完整 App 校验。
- R1-W2 · closed。Author Resolution 已接受。`design.md:30,68,74` 明确 conversation.read 优先于在途未读、根详情、主线和列表的旧计数，取消后重读或覆盖须保留另一根变化。跨端阅读与受控迟到响应共同覆盖原反例。

### Issues

无。

### Recommendations

无。

## Round 3

- reviewer 为独立 Codex 子代理 `/root/design`。target 为 `codex/perf-957-chat-sync-load@1deb19107` 加工作区 `design.md:7` 的 M1-sync 修订。
- review_mode 为 delta。mode_reason 为实测后扩大 Web 合批范围到现有送达确认队列，明确查询与确认的连续帧时间窗口。公共接口、里程碑依赖和用户侧目标不变。
- started_at 为 2026-12-13T20:29:05+09:00，completed_at 为 2026-12-13T20:29:42+09:00，duration 为 37 秒。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- 复核 `ux-inflight-only.log` 三组交替运行。20 条同根回复只合并在途请求时，每次确认 POST 均从基线 4 次增加到 20 次，服务进程写入从 2621440–2637824 增至 3702784 字节。确认次数与写量同向变化，足以支持修订，不能据此把写入差值全部归因于单一端点。
- `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:307`、`index.ts:42` 与 `features/chat/chat-api.ts:56` 已共用送达确认。沿用 `delivery-receipts.ts` 中当前用户的队列，首批立即发送，前台快速成功后只等待该批 50 ms 窗口的剩余部分，不因后续事件反复延长。其他用户和未请求回执的消息仍按原筛选条件处理，账号切换废弃旧队列。未改变每次至多 100 个 ID 的接口、临时失败重试或已读判定。对照 `delivery-receipts.test.ts` 的首条、去重、切换和重试场景，方案可验证。
- `features/chat/chat-event-refresh.ts` 以同一查询为单位保留首读与尾读，`hooks/use-global-message-toast.ts:355,413` 和 `chat-workspace-page.tsx:1523,1623–1626` 共享列表调度。普通主线可抢先读，根详情与未读仍按原 120 ms 窗口处理。修订没有引入轮询或长期缓存。保留原 M1 完整 App 对照，独立验收仍需检查前台确认的请求数、逐人送达末态、消息及时性和资源变化。本轮未作实施验收。
- retained_from: Round 2。此次调整限于 Web 突发调度，未改变权限、桌面与 iOS 方案、契约、跨端审查安排和迁移判断。

### 历史问题闭环

R1-C1、R1-W1、R1-W2 的 Author Resolutions 沿用 Round 2 的 closed 结论。双入口共用刷新已在本轮对照，跨端已读保护和实际产品入口验收要求仍适用。

### Issues

无。

### Recommendations

无。

## Round 4

- reviewer 为独立 Codex 子代理 `/root/design`。target 为 `codex/perf-957-chat-sync-load@b69576de6` 的 design.md Changelog，比较 Round 3 审查的 50 ms 前台确认窗口。
- review_mode 为 delta。mode_reason 为单一窗口调整可能影响连续消息的送达反馈，需核实请求、写入与时间差。无接口或里程碑变化。
- started_at 为 2026-12-13T20:38:35+09:00，completed_at 为 2026-12-13T20:39:41+09:00，duration 为 66 秒。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- `design.md:7` 与 `src/IM/frontend/src/realtime/user-stream/delivery-receipts.ts:15–31` 的 100 ms 仅用于前台、成功且未满批的送达确认，以该批发出时刻为起点，扣除已耗时。首批即发，后到消息进入现有队列。100 ms 表示主动合批窗口，网络、重试及浏览器调度仍会影响实际耗时。读取窗口保持 50 ms，消息呈现、已读、身份清理和失败重试规则均未变。
- `ux-cold-final.log` 的 50 ms 候选三轮确认 9/6/7 次，写入 2949120/2768896/2834432 字节，基线均为 4 次和 2637824 字节。复核 `apps/im-server/ux-cold.mjs` 和 `ux-warm.mjs`，暖组通过同源请求预建发送连接。`ux-cold-100.log` 三轮基线到候选均为 4 → 3 次、2637824 → 2572288 字节，`ux-warm-100.log` 两侧均为 2 次、2506752 字节。两种条件 12 轮均记录接收者已确认计数 20、角标末态 21。各轮到达间隔不同，不能把写量变化全归因于窗口。
- 时间代价。冷组首批确认到达距突发开始中位 21 → 18 ms。末批确认 POST 与最后发送 POST 在服务端到达时间的差值中位，冷组 20 → 90 ms，暖组 105 → 25 ms。分散到达时后续确认可能多等几十毫秒，合批未作为消息呈现的前置条件。此观察只衡量请求到达间隔，不能证明发送端气泡没有延迟。原跨端验收与逐人状态核对仍需执行。
- retained_from: Round 3。职责、访问边界、查询与恢复设计、契约和审查安排未受本次调参影响。此次设计判断不覆盖工作区并行 iOS 改动或实施验收。

### 历史问题闭环

R1-C1、R1-W1、R1-W2 沿用 Round 2 的 closed 结论，Round 3 无遗留问题。

### Issues

无。

### Recommendations

- R4-R1 报告时分别列出冷暖组的后续确认等待与角标、消息可见时间，避免把请求到达时间当作逐人回执的显示时间。
