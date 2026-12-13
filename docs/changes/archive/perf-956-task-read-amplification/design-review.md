# perf-956 独立设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design956，独立 Gate 2
- target: `codex/perf-956-task-read-amplification`，`de5964070..fdc159ea12c9cfb3ec8824cf60d2f91e68ab139a`，motivation.md 与 design.md
- review_mode: full
- mode_reason: 首轮，覆盖首文档四个场景、方案、契约、验收与 M1。
- started_at: 2026-12-13T19:55:29+09:00
- completed_at: 2026-12-13T19:57:23+09:00
- duration: 0:01:54

### Verdict

Issues Found — 2 CRITICAL / 0 WARNING

### Coverage 与证据

- 多卡、重开、切回。Web 的 `src/IM/frontend/src/app/App.tsx:17` 挂了成员缓存，`features/chat/components/message-pane.tsx:2732` 挂卡，`features/tasks/task-graphs-api.ts:147–210` 每个 hook 全局失效，另有 `chat-workspace-page.tsx:1486` 和 `use-membership-cache.ts:158`。在 `user-stream-runtime.ts:299–314` 只调整任务信号的游标时序、保留消息与回执路径，按用户及图派发给共用的查询客户端，符合并行边界。复用 `apps/im-server/src/task-graphs.ts:1940–1969` 的批量协议及缺项语义，继续校验已完成卡，能覆盖无通知重开。真实入口验证见 R1-C1。
- 焦点台。路由 `app/router.tsx:106–107` → `task-graphs-page.tsx:554` → `task-focus-desk.tsx:150`。IM 的 `server.ts:517` → `control-routes.ts:811` → `task-graphs.ts:2050–2064` 复用 Gateway 的任务服务。其 610–653、1791–1938 支持在同一请求内按会话复用访问判定，保留个人来源谓词、直聊归类及过滤后计数。游标筛选与排序比较不同（498–534），按现有语义筛选后取各组前 limit+1、再投影可避免全量身份与阶段查询。多页权限缺口见 R1-C2。
- 手机。入口 `src/IM/ios/NanoIM/App/NanoIMApp.swift:807` → `TasksView.swift:187–251`。详情首次取图后子视图立即重读（`TaskGraphView.swift:57,925–929,995`），另有 `TaskPresentation.swift:194–203` 独立运行观察。IM `task-graphs.ts:714–723` 走完整 get 投影，`gateway.ts:101–110` 对有效连接发执行状态请求。由 IM 在鉴权后读取目标负责人，网关仅合并同连接、同 Agent 的在途状态，职责合适。普通详情的定时检查另走 `executeChecked/waitHealth`（726–731、1465–1480），不能混入执行状态去重。未改变 Agent 可读字段、随包 Skill 或后台推进，无需 Agent Context 专项。
- 契约、体验与交付。核对 `docs/specs/im/task-graphs.md` 的会话范围、增量加载、运行态、聊天活卡片和团队权限，以及 `im/ios-client.md` 和 `gateway/task-graphs.md`。仅优化读取，其他等价批处理或分页算法仍满足原契约，no spec delta 合理。五端共用范围与宿主边界清楚。按前端体验设计模式，无新布局、文案、操作或待裁决的视觉方案，无需原型和展示录屏。无迁移。单 M1 无交叉写入依赖，资源和延迟同场对照、隔离及回退方向合理。下列问题为设计与验收计划缺口，本轮未启动产品或验证实施结果。

### 历史问题闭环

首轮，无历史问题。

### Issues

#### R1-C1 CRITICAL — 真实用户旅程未落实到验收入口

`design.md:44–54,70–80` 选了 product-journey-review，但限定为组件探针和 iOS 构建、任务测试。审计包的 `src/IM/frontend/probe.tsx` 仅在 MemoryRouter 下挂 MessageTaskCards，审计文档第一节明确注入窗口事件，未包含聊天页的刷新。即使探针达到 1/1，实际用户流重复派发或两处页面监听残留仍会通过。构建也无法证明 SwiftUI 的加载、前后台切换和负责人变更实际触发了几次读取。

保留同口径探针对照，另在 runbook、矩阵和 M1 落实隔离产品入口与证据交接。至少通过真实 Web 聊天、任务页和用户流观察一次变更至显示、切回或断线恢复、相邻消息状态与权限收敛，分别记录客户端发起和 IM 实收。通过模拟器 App 操作任务列表、详情和前后台，核对首次全图读取、负责人变化及运行态失效，区分全图、runtime HTTP 与节点 RPC。可共用运行产物，明确测试身份、启动及回收方式，保留可独立复核的证据。无需生产服务或双桌面重复验收。

#### R1-C2 CRITICAL — 权限变化后的追加页可能一直保留已失权摘要

`design.md:31–38,80` 要保留已加载页及游标，提到补偿与 403/404 清除，未明确追加页的撤权处理。IM `task-graphs.ts:1824–1847` 会过滤不可见图，焦点台可正常返回 200。Web `task-focus-desk.tsx:74–86,165–197` 的追加页独立于查询缓存，旧值还可覆盖新首屏。iOS `TasksView.swift:1071–1115,1219–1243` 轮询保留首屏未出现的尾项，完结列表单独持有。用户已翻到第二页，离线期间被移出该页某条任务的私有群，回来只校验首屏无法清除它。

请区分普通首屏刷新和权限变化、断线恢复时的追加页处理，明确何时重新验证或丢弃失效范围内的旧摘要与游标、如何阻止旧分页响应回填。补充上述 200 场景及普通轮询保持已加载位置的回归。避免每次轮询重拉所有页。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。探针未挂全应用，无法覆盖其它监听。补充真实登录、用户流、任务页与 XCUITest/模拟器应用旅程，见矩阵、Runbook、M1。
- R1-C2 accepted。旧追加页不归查询缓存管理，200 也能发生撤权。增加权限和恢复时的分页失效、在途防回填及普通刷新保留尾页，见接口与数据流及 M1。

## Round 2

### Metadata

- reviewer: Codex /root/design956，独立 Gate 2 复审
- target: `codex/perf-956-task-read-amplification`，`b258753fdd13202cc12943abc9670b446c7f8681`
- review_mode: delta
- mode_reason: 增加了分页失效决定和产品实测安排，影响限于已有场景的恢复、授权与验证方法，需求、共享接口和 M1 职责不变。
- retained_from: Round 1
- started_at: 2026-12-13T19:58:41+09:00
- completed_at: 2026-12-13T19:59:05+09:00
- duration: 0:00:24

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

核对 `fdc159ea1..b258753fd` 全部差异，只有本报告和设计修订。复审追加页与请求时序、五端矩阵、产品旅程、隔离交接及 M1 退出标准。R1 的卡片合批、IM 候选与投影、运行观察职责、契约、原型及迁移判断保留，相关实现基线与设计决定未变。本轮只判断设计可实施性，实测属于 M1。

### 历史问题闭环

- R1-C1 — Author Resolution accepted，**closed**。`design.md:46–56,74–84` 将探针对照与实际入口分开。临时私有群经 `apps/im-server/src/server.ts:218,517` 的正式服务装配，浏览器登录和真实用户流可覆盖 R1 所列组件外监听，并对照发起、实收、显示、断线、相邻消息及撤权。独立模拟器 App 操作覆盖详情、前后台、负责人变化，分列全图与 runtime HTTP 及 Gateway 并发 RPC，明确证据交接、资源回收和独立复核。可验证四个场景的关键结果。
- R1-C2 — Author Resolution accepted，**closed**。`design.md:40,84` 明确恢复与权限变更会使追加页及游标失效，旧筛选和失效前分页回包不得回填。Web 的 `user-stream-runtime.ts:201–221,295–297` 有恢复与会话失效入口，iOS 的 `ChatStore.swift:881–928,1515` 有连接和成员变化路径可衔接任务视图。该决定覆盖 R1 的 200 过滤反例，普通刷新保留追加位置、首屏优先，且安排慢回包和正常轮询对照，无须逐轮重读所有页。

### Issues

无。

### Recommendations

无。

### Author Resolutions

R2 无需变更。按已审方案进入 M1。
