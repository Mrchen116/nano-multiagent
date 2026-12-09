# feat-867 独立设计审查

## Round 1

| Metadata | 本轮记录 |
|---|---|
| reviewer target | `/root/review_desktop_history_gate2`，独立设计 reviewer |
| review_mode | full |
| mode_reason | 首轮 Gate 2，覆盖正式需求、设计、三个 delta、单 M1 骨架及验收前置 |
| 受审版本 | `8284dd92e`，开发基线 `6f6ec0de3` |
| started_at | 2026-12-04T22:36:33+09:00 |
| completed_at | 2026-12-04T22:39:52+09:00 |
| duration | 3 分 19 秒 |

**Verdict — Issues Found，0 CRITICAL / 4 WARNING。**

### Coverage 与证据

- **实际入口与职责。** 应用路由将主聊天交给 `ChatWorkspacePage`。当前主面板取决于 `conversationDetailQuery` 与 `membershipReady`，话题列则独立查询根和回复、按末条产生阅读回调。设计在两个视口各自采集实际阅读，把持久写入及跨账号预算归宿主，把资格和读者投影归 IM，避免用已有列表摘要、预取或末条回执反推阅读。设置入口位于同一 SPA 的账号页，全局成员订阅已在应用根部挂载。可复用这些入口，资格恢复还有 W1。证据见 `src/IM/frontend/src/app/router.tsx`、`app/App.tsx`、`features/chat/chat-workspace-page.tsx:498–546`、`features/chat/components/thread-column.tsx:48–59,88–123`（后三者均在 `src/IM/frontend/src/`）以及 `apps/im-server/src/messaging.ts:1526–1541`。
- **用户决策、磁盘和界面。** 设计覆盖 macOS、Windows、前台实际阅读、摘要不产生回复缓存、图文只留文字、根去重、无固定到期、离线正常重开、全机数据目录合计 20 个会话 / 每个 50 条 / 32,000,000 字节。文件头可以保留缺根话题的导航信息，设置说明清除所有账号，写入期间采用暂存空间预留、统一分配大小口径和外部峰值核验。单一计量与串行写者比在两个 WebView 各自维护配额更直接。话题补入口与清除操作的归属、内容和恢复路径已表达；现阶段可据此实施，两端真实窄窗的辨认、可读性和清除反馈留给 M1。
- **Delta 与适用范围。** 三个 delta 均镜像现有 IM canonical area。Web 的 MODIFIED 保留列表头像、短加载、原阅读位置、草稿和显式定位，只调整桌面跨启动的先读规则。IM 的 ADDED 约束人类读者、请求 ID 的会话边界及无回执。Desktop ADDED 以可观察的占用、显示和清除结果为准。即使更换本地文件布局或视口观察实现，也能按这三份 delta 判定；W1 需补齐 IM 可以反馈的资格事实。新目录自然建立，无需一次性迁移。
- **Milestone 与性能。** 受审树含一个 `M1-desktop-read-history/.gitkeep`，design 的单组退出标准覆盖两端宿主、共享聊天与 IM。五端矩阵对浏览器、iOS、Node 的豁免与可选真人接口一致。性能方案分别从两个真实点击量到第一条进入视口的正文或回复，按平台和入口保留至少 50 个样本、P95、失败及对照，单列列表与远端同步耗时。Mac 旧版的三次冷启动与 Web 话题参考样本只用于建立背景。Windows 前置见 W4。没有运行候选实现、测速或产品验收。

### 历史问题闭环

首轮审查，无历史 issue 或 Author Resolution。

### Issues

**R1-W1 · 断线期间被移出公开群或群解散后，批量核对仍可能确认所有旧文字可读。** `design.md:39–49`、`specs/im/conversations-messages.md:10–19`。设计只交付逐 ID 可读性和 execution cleanup revision。当前 IM 允许公开群非成员读取，并允许有历史资格的人读取已解散会话。解散会设置 `dissolved_at`，读取权限检查仅在写入时据此拒绝；成员变化实时事件也只带会话 ID。设某群有保留的回复，应用关闭期间发生上述变化，在另一个聊天重开后，后台仅核对该群 ID 会收回原回复，下一次离线仍能从旧入口看到。明确批量核对或已有权威路径如何向**后台的每个缓存会话**提供成员及解散状态，如何区分此前合法的访客阅读与成员被移出，以及何时清除旧入口并允许主动在线重读。把这两个无需打开目标群便可校正的情况加入 M1。证据见 `apps/im-server/src/conversation-access.ts:127–155`、`messaging.ts:252–255,556–561,1042–1049,1427–1445`、`docs/specs/im/conversations-messages.md:501`。

**R1-W2 · 同一服务直接由 A 登录为 B 时，现有 context epoch 不变。** `design.md:37–38,48–52`。设计要求读写绑定身份代际，并写明由现有 context epoch 区分登录上下文。实际 `persist_auth_session_from_im` 识别 `principal_changed` 后替换 session、更新通知身份；只有显式清登录或切服务才递增现有 context epoch。仓内已有 A 直接登录为 B 的宿主用例。若旧窗口的读写沿用同值 epoch，而桥在提交时取当前身份 B，旧 A 的可见行可能写入 B 的命名空间。请明确在同服务身份替换处同步作废 A 标识、绑定 B 的新身份代际并清理 A 的数据，以捕获代际校验迟到结果；将“无中间 logout 的 A → B + A 的迟到写入/读取”列为验收例。证据见 `apps/desktop/src/host_server.rs:961–978,1873–1889,1897–1910,2903–2922`。

**R1-W3 · 稳定话题回复“撤回”的验收触发源未落定。** `spec.md:35,77–80`、`design.md:40–49,111`。场景举例为群成员撤回一条已读回复。当前真人消息接口提供创建、详情、话题和阅读，没有群成员撤回单条已完成正文的操作。现有 `message.discarded` 的已定稿场景是移除尚在生成的 Agent 占位，本设计从一开始就排除这类记录。用现有静默占位做演示会出现“缓存里本来就没有”的空通过。请明确稳定正文失效的权威信号和验收来源，例如在隔离测试中先经真实界面读入稳定回复，再用受控 IM 夹具制造可核对的删除事实及对应事件，从界面和重启后磁盘读取验证失效，并写明夹具边界。若承诺由真人实际执行撤回，则需说明对应产品入口的归属。证据见 `packages/product-contracts/src/im-chat-http.ts`、`apps/im-server/src/chat-streaming.ts:85–96`、`docs/specs/im/gateway-relay.md:157–162`。

**R1-W4 · 尚无可交接的 Windows 前台验收资源。** `design.md:93–105,111` 只指定将来检查 runner，或在“有前台会话的 Windows 验收机”运行。所引工作流的 Windows job 提供构建、静默安装和宿主就绪验证，现有 smoke 以 `--headless-host` 启动。它没有证明能驱动前台点击、聚焦 WebView2 和观察绘制帧，备用机也没有已确认的来源。按 `docs/development/frontend-experience.md:21–27`，该资源是本次双端目标的 Gate 2 前置。补一个可用 runner 或验收机的交接定位以及能看见窗口、切为前台并接收输入的依据即可；完整 50 次性能采样留给实现阶段。证据见 `.github/workflows/desktop-candidate.yml:121–125,178–195`、`packaging/desktop/windows/smoke.ps1:57`。

### Recommendations

**R1-R1 · 更正 macOS 启动示例的可执行文件名。** `design.md:100` 提醒按 `CFBundleExecutable` 确认，当前候选应用的可复制路径为 `Crewden.app/Contents/MacOS/crewden-desktop`。见 `.github/workflows/desktop-candidate.yml:84–91`。

### Author Resolutions

- R1-W1 · accepted。当前公开群阅读及解散群历史允许资格变化后仍读到单条消息。design「打开时并行，更新时有先后」和 IM、Desktop delta 已明确返回成员/访客/观察者及解散状态，后台校正每个缓存会话；M1 加入其他聊天停留期间移出、解散及既有访客对照。
- R1-W2 · accepted。宿主现有同服务直接换号仅替换 session。design「失效和并发」指定在发布新账号前提升身份代际并清除原账号，M1 明列无中间退出与在途读写。
- R1-W3 · accepted。移除稳定回复用隔离 IM 的事务与现有事件发布链路触发，先验证真实离线命中，再覆盖在线收到事件和离线遗漏事件两条路径。spec 的用户场景及 design「可重复的失效验收」已对应，产品入口沿用既有权限。
- R1-W4 · accepted。已通过实际 `windows-2022` 前台测试。安装的真实应用在 session 2 得到前台焦点，WebView2 返回可见文字并收到原生鼠标输入。资源、候选、驱动、记录及两条不同网络链路的取样安排见 design「Runbook for Reviewer」。[可复核的 Windows 日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/47346156570/job/145086272964)
- R1-R1 · accepted。macOS 启动命令已按候选包改为 `Crewden.app/Contents/MacOS/crewden-desktop`。

## Round 2

| Metadata | 本轮记录 |
|---|---|
| reviewer target | `/root/review_desktop_history_gate2`，R1 独立 reviewer |
| review_mode | full |
| mode_reason | 修订改变共享 IM 核对接口返回的资格事实、宿主切换身份的提交顺序及 M1 退出标准，重新核实需求、三份 delta 和实际入口 |
| 受审版本 | `0204fcdd8`，对比 R1 的 `8284dd92e`，开发基线 `6f6ec0de3` |
| started_at | 2026-12-04T22:43:28+09:00 |
| completed_at | 2026-12-04T22:43:53+09:00 |
| duration | 25 秒 |

**Verdict — Approved，0 CRITICAL / 0 WARNING。**

### Coverage 与证据

- 对照 `spec.md` 的三组验收要求，主会话和所打开话题仍各按真实视口阅读摄取，根消息共用一条额度，缺根回复保留本机入口。跨账号和服务的 20 个会话、每会话 50 条、32,000,000 字节含暂存峰值，清除归零、完全退出后断网跨周可读继续由 M1 验证。受审提交相对开发基线只增加本 unit 文档与单 M1 骨架。
- 实际 SPA 仍通过 `ChatWorkspacePage` 和 `ThreadColumn` 进入各自的历史，全局成员订阅由 `App` 挂载。前端负责视口与只读展示，Rust 宿主负责存储、预算和身份切换，IM 负责权威阅读资格与消息状态。当前 IM 的会话访问结果已有成员、观察者和解散字段，可供这次新增的批量响应使用。两份 ADDED delta 分别承诺服务端的可观察结果和桌面端的恢复行为；Web 的 MODIFIED 保留原有阅读位置、草稿及明确拒绝处理。前端体验、五端矩阵、运行时边界、无迁移判断的依据同 Round 1。
- 单 M1 仍涵盖跨端实测和隔离数据。每端主会话、话题各至少 50 次，以点击到真实文字首次绘制的 P95 独立判定。现已明确 Windows runner 到 Mini 的公网链路与 Air 的 Wi-Fi 链路分别报告。前台资源预检见下表；四组性能数据、原生磁盘峰值和产品行为均待 M1 实测。

### 历史问题闭环

| 原项 | Author Resolution | 本轮独立核对与结果 |
|---|---|---|
| R1-W1 | 批量响应报告成员、访客或观察者身份及解散状态，后台核对全部保留会话。 | **closed**。`design.md` 的阅读记录和批量响应现在分别持有前次资格、同一快照内的当前资格。原成员变为访客时清掉整份旧快照，原有合法访客继续保留；解散群回退至已有在线历史入口。IM、Desktop delta 与 M1 的后台移出、解散和访客对照案例一致。字段依据见 `apps/im-server/src/conversation-access.ts:127–155`。 |
| R1-W2 | 在同服务直接换号的宿主入口，先作废旧身份及清除旧数据，再发布新身份。 | **closed**。对应 `apps/desktop/src/host_server.rs:1873–1889` 的 `principal_changed` 分支；`design.md` 将不可复用的身份标识从请求开始一直带到写入提交，覆盖 A 的迟到读写。M1 的直接 A → B 场景检查 B 的屏幕和重启文件，并重新登录 A 核验清理结果。 |
| R1-W3 | 将示例明确为服务端移除稳定回复，使用隔离 IM 夹具制造权威事实。 | **closed**。先从真实窗口证明目标稳定回复可离线重开，再以服务端事务删除并写入事件。分别验正常推送与遗漏后重连，同会话另一条稳定回复作为对照。事务提交后发布与 `apps/im-server/src/chat-streaming.ts:87–95` 一致，夹具无对外删除入口。 |
| R1-W4 | 提供可交接的 Windows runner 与真实宿主前台预检。 | **closed**。独立读取 Actions job 日志及其完整 head `a56e889a06bb0c9426a0bf59d7e1e2d235f3257a` 的驱动脚本。该 `windows-2022` job 在 session 2 启动已安装的候选，窗口与前台句柄均为 `262596`；WebView2 上报可见且有文字、拥有焦点，系统鼠标输入后，校验 `isTrusted` 的 pointerdown 监听器命中。该证据落实 M1 的前台资源。实测对象为已有候选包，运行目标为 loopback。参见[预检日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/47346156570/job/145086272964)与[工件及探测脚本](https://github.com/Mrchen116/nano-multiagent/commit/a56e889a06bb0c9426a0bf59d7e1e2d235f3257a)。 |
| R1-R1 | 改正 macOS 启动命令。 | **closed**。runbook 现与 `.github/workflows/desktop-candidate.yml:91` 使用相同的应用内可执行文件路径。 |

### Issues

无。

### Recommendations

无新增建议。

### Author Resolutions

同意 R2 结论。R1 各项已有关闭依据，本轮没有新增问题或建议。正式设计按受审版本交付，两端产品验收在 M1 执行。
