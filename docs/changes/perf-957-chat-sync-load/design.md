# perf-957 聊天同步、回执与话题刷新

对齐 [motivation](motivation.md) 76469f49a。

## Changelog

2026-12-13（M1-sync）完整 App 发现只合并在途读取仍在快速环回下导致 20 次送达确认，增加写盘。Web 由两个订阅者共享列表首读并保留一次尾读，连续帧的相同查询按 50 ms 聚合，前台送达确认最迟 100 ms 合批（首轮 50 ms 在分散到达时仍增加写盘）。首条立即发出，普通主线消息仍可抢先刷新，根详情和未读沿用 120 ms 窗口，切换账号仍清除旧队列。实施范围增加 Web delivery-receipts.ts 和相应测试。详见 [实测](M1-sync/measurements.md)。

## 现状分析

### 涉及范围
IM messaging.ts 的列表先做 conversationAccess 再经 readableConversation 重判，随后逐会话读成员、预览和未读。historyItems 逐条查边界和 message-records.ts 中各附属表。桌面 notifications.rs 收到新回执会阻塞流直到全量同步完成。chat-workspace-page.tsx 在 120 ms 的逐根定时器和 250 ms 的列表定时器中分别失效列表，还逐帧刷新当前页。App 同时挂载 use-global-message-toast.ts，带提示的话题和完成帧也会直接刷新列表。完整 Chromium 基线 20 条回复触发 22 次列表、25 次主线 GET。ChatStore.swift 的事件 Task 绕过了已有列表合并。

### 既有约束
首屏、实时事件与恢复继续按当前身份取权威数据，权限判断由 conversation-access.ts 持有。无跨请求授权缓存，不改 Gateway、PA、节点运行策略、令牌、重连或任务图监听。无随包 Skill、模型上下文及离线评测底座变化。

### 可复用能力
沿用 SQLite json_each 批量传入当前页 ID、已有索引、senderView 和 summary 的 SQL 折叠。沿用 notification-projector.ts 在广播和重放时按查看者生成可选 hint 的机制。conversation.read 定向下发且不持久，不能仅依靠它弥合基线到订阅之间的窗口。

### 相关历史
feat-760 逐人回执、bugfix-809 观察通知边界、feat-849 与 perf-872 话题未读和原生分页、bugfix-943 提及名称均需保留。

## 架构总览

合并单位分别是一次授权列表、一次授权历史页、一个接收者的一次回执和当前会话一批话题变化。无新常驻任务或持久状态。只合并重复读取，事件本身按原游标和顺序处理。

## 关键决策与接口数据流

1. 列表保留 joined/public 候选 SQL 和排序。按用户与会话批量取成员（维持 rowid 顺序）、偏好、历史读者与归档事实、Agent 身份及协作范围，复用同一授权函数裁决。特殊观察、PA、项目关系与 Agent 本人继续用原细查。仅投影已通过的会话，批读最后一条主线（相同时间取末行）、运行态、清理修订与话题拆分；保留查看者相对名称、失败提示过滤和提及权限。单会话保持 404 和 readerId 语义。
2. 历史和定位仍先授权，按本页和会话限定批量读取边界、消息、作者及附属事实。按输入顺序重组，不把摘要模式改成读取完整过程。普通消息跳过无记录的附表读取，有内容的复杂类型复用原投影；逐人详情只面向发送者。测普通页并检查真实 update_wait 接线，避免把查询转成逐条全表扫描。
3. 回执广播和重放使用已有可选 notification_hint，eligible 固定 false，静音和未读仅取该查看者参与行，缺席者为零。宿主按当前会话保护和游标去重，就地更新权威数值，不新增提醒；缺少权威字段时保留原全量回退。首连、重连、成员变化、删除、丢弃和 resync_required 仍走原逻辑。消息气泡继续消费回执，不从送达推断已读。
4. Web 保留事件投递和打开话题的即时刷新，对重叠的消息/话题读取合并并补最后一次变化。当前会话用已有 120 ms 窗口按根去重，共享一次未读、列表刷新，避免再排 250 ms 的重复列表读，覆盖其他聊天的待刷新。全局 use-global-message-toast 与页面共享话题列表刷新或由全局接管，包括完成和卡片事件；页面未挂载也更新，不改变通知资格与投递。切换、卸载和撤权使旧读取失效。较新 conversation.read 立即生效，在途的未读列表、根详情、主线页及列表不得回写更旧计数，通过取消后重读或按请求期间的已读覆盖保留其他根变化。验证双根在途、单根跨端已读和末态。iOS 保持实时 threadRevision 与主线调度，首批立即发起，合并同会话未读与各已载入根的重复请求，在途新事件保留尾批；切换、停止、撤权、清理和较新的已读不能被旧响应覆盖。两端均不等待突发结束才呈现消息。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 真实聊天页事件、切换与恢复，话题、回执和列表读取计数 |
| Desktop (macOS) | native-sync | 共享页面及 Rust 流，静音、观察、重放与已读 |
| Desktop (Windows) | native-sync | 同一 Rust 状态与共享页面，平台托盘绘制无变化，以共享测试核对 |
| iOS | native-sync | 模拟器 ChatStore 突发、状态隔离和恢复 |
| Node (macOS / Windows / Linux) | platform-exempt | 无节点执行或协议变更，IM 侧验证 Gateway 读取及回执 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| B | 同一数据的性能是否改善，投影、访问、回执、话题与恢复是否保持 | change-code-review + product-journey-review，实施后同组 | 冻结 diff、真实回环 IM 通过 HTTP 和 WS 联通 Chromium 完整 App、编译的 Desktop 宿主与模拟器 App，核对跨端已读、重连、末态、请求与提示资格、同机原始计数及定向回归，位置见交接与 review.md |

沿用既有交互、呈现与跨进程路径，仅减少重复读，无新增旅程、版式或视觉决策。性能与数据一致性由请求、状态和耗时复核，无需原型和关键旅程录屏。

## 契约层增量 (delta-spec)

IM no spec delta。docs/specs/im/ 下 auth-tenancy、conversations-messages、desktop-client、web-chat-ux、ios-client 已要求当前权限、回执与跨端未读准确。可选提示沿用已有字段且不授予新通知资格，无调用者必须变更。

## 风险与回退

主风险是共享投影丢失特殊权限、合批遗漏尾事件及迟到读取污染。差分比较列表/单条与历史内容，覆盖多根、在途、重放和权限变化。异常则回退对应代码，旧客户端可继续全量同步。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24.22.1、pnpm 11.7.0，按仓库本机配置；pnpm --filter @nano/product-contracts build 和 pnpm --filter @nano/im-server build 后，从临时目录运行附件衍生脚本 bash "$T/run" <新标签>（T 见交接），随机回环端口、独立文件库，成功响应和响应摘要校验，进程退出自停。独立审查时保留脚本、客户端记录和对应构建。Web 使用前端 Vitest、真实浏览器聊天入口及隔离 IM；宿主 cargo test --lib notifications，iOS 以专用模拟器 xcodebuild test 运行 ChatStateTests。仅用合成用户与临时数据，不接入真实节点或用户服务。

- 审查者复核交接的原始请求日志、状态、页面或模拟器截图。运行 node "$T/apps/im-server/ux.mjs" <构建标识>，登录完整 Web，在被关注话题由第二身份连续发送 20 次回复，查入口计数和最后回复，再发主线、切换会话、离线发消息并恢复。
- node "$T/apps/im-server/desk.mjs" <构建标识> 启动本树 cargo build 产物 --headless-host --isolated-root，真实登录与 WS，核对宿主 unread_total、IM 实收 sync 次数、另一端阅读及断线期间收到新消息后的校准。头部状态由原生通知中心提供，系统托盘绘制不在改动内。
- iOS 专用模拟器 App 登录隔离 IM，对端发送回复，查看话题入口、最新回复与跨端已读，保存 XCUITest 或界面记录和 IM 请求。配合可控在途测试验证迟到结果。以上脚本和测试自有服务按次启停，保留原始产物到审查结束。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-sync | 聊天同步与增量刷新 | 无 | B | apps/im-server 的聊天、访问、历史、通知投影，notifications.rs，Web 聊天事件及全局通知刷新、iOS ChatStore 与对应测试 | [reviewer] 核对首文档全部场景，权限、实时与恢复不退化。[worker] 5/30 私聊、100/300 群和普通 50/60 条及摘要 SQL 至少减半，正常桌面回执零全量，完整 App 20 条同根突发合并并校验末态，跨端已读不被在途旧读取复活，桌面和模拟器实测，记录 HTTP、SQL、CPU、RSS、磁盘、首屏/更新/切回/恢复及未验证边界。 |
