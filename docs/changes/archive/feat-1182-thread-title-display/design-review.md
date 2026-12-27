# Design Review: feat-1182-thread-title-display

## Round 1

- **reviewer**: Gate 2 Independent Design Reviewer (`change-design-reviewer`)
- **target**: `docs/changes/feat-1182-thread-title-display/` (`spec.md`, `design.md`, `specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client}.md`, `M1-thread-title/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次独立设计审查，覆盖全部现状断言、架构与技术决定、用户约束、delta-spec、五端对齐、审查与录屏计划及 Milestone。
- **started_at**: `2026-12-27T03:28:43+09:00`
- **completed_at**: `2026-12-27T03:34:30+09:00`
- **duration**: `5m 47s`

### Verdict

**Issues Found** — `3 CRITICAL` / `5 WARNING`（`2 Recommendations`）

方案整体方向、分层边界（不引入第二套 Agent Loop、不依赖审核 LLM API、复用并泛化 `configuration.signature` / `cliSignature` 到 `runtime.oneshot_text`、复用 `UserStreamNotificationHint` 单源投影）成立，但在 delta-spec 保留完整性、Web/Desktop 聚焦模式 `Escape` 原生监听阻断、PA 隐私边界与实际回复入口收口、Desktop 未读角标焦点判定、重试驱动、iOS 前台横幅既有契约对账及 Runbook 可执行性上存在会令下游实质走偏的缺口，需修订后复审。

### Coverage 与证据

1. **现状与实际产品组装入口核实**：
   - **运行时与节点**：已核实 `packages/dsh-integration/src/index.ts:815-824, 1069-1082`（`this.configurations` 以 `nano:${agentId}:${revision}` 登记全部启用 Agent 配置，`ctx.llm.stream` 与 `ctx.llm.resolveModelInfo` 均已就绪；参考 `packages/dsh-integration/src/policy/classifier.ts:35,51` 的最低推理档位选择逻辑）、`packages/cli-runtime/src/drivers/signature.ts:159-203`（`cliSignature` 已实现 Claude/Codex/Antigravity/自定义 ACP 无工具只读隔离调用）、`packages/cli-runtime/src/runtime/cli-main-runtime.ts:1211-1217`、`apps/node/src/runtime-partitions.ts:117-125, 480-481`、`apps/node/src/agent-signatures.ts`、`apps/node/src/node-command-handlers.ts:263` 与 `apps/node/src/main.ts:240-245`。泛化 `runtime.oneshot_text` 覆盖 `global` / `personal` / `single_thread` 与 DSH / CLI-ACP 双轨在现有架构中完全可行，且不破坏 `AGENTS.md` 依赖边界。
   - **IM 服务端与契约**：已核实 `apps/im-server/src/server.ts`、`context.ts`、`schema.sql`、`agent-signatures.ts`、`gateway-registration.ts:341`、`threads.ts`、`message-records.ts:474-540`、`messaging.ts:1170-1640, 2115-2150, 2460-2530`、`chat-streaming.ts`、`personal-actions.ts:440-490`、`personal-agent.ts:150-260`、`notification-projector.ts`、`node-rpc-policy.ts`，以及 `packages/product-contracts/src/{im-chat-http,im-user-events,client-parity,im-chat-frames,node-rpc,runtime-control-rpc}.ts` 与 `scripts/generate-client-contracts.ts`。发现 PA 隐私边界缺口、`relayedAgentIds` 与 5 条回复入口未对齐、`ThreadTitleJobs` 无重试驱动、服务端媒体兜底缺 `locale`、`thread.title_updated` 未对标 `conversation-readers` 及漏列 `NativeHTTPValidation.js`（见 `R1-C3`、`R1-W2`、`R1-W4`）。
   - **Web / Desktop / iOS 三端落点**：已核实 `src/IM/frontend/src/features/chat/components/{thread-column.tsx,use-thread-scroll.ts,message-bubble.tsx,message-pane.tsx,in-app-toast.tsx}`、`use-workspace-layout.tsx:619-658`、`hooks/use-global-message-toast.ts`、`features/notifications/{agent-completion-accumulator.ts,agent-completion-notifier.tsx}`、`desktop/use-desktop-unsaved-form.tsx:72`（确认 WebView 向宿主上报含 `?thread=` 的 `current_route`）；`apps/desktop/src/notifications/{classification.rs,unread.rs}` 与 `notifications.rs:596-597`；`src/IM/ios/NanoIM/Features/Chat/{ThreadView.swift,ChatEventProcessor.swift,ChatText.swift}` 与 `App/NanoIMApp.swift:896-945`。发现 `Escape` 无法阻断 `use-workspace-layout.tsx` 原生 `window` 监听器、Desktop `unread.rs`/`notifications.rs` 遗漏以及 iOS 前台横幅既有隐私条款冲突（见 `R1-C2`、`R1-W1`、`R1-W3`）。
2. **架构判断（职责、依赖方向与复用）**：
   - 依赖方向完全合规：IM 仅经 `node-rpc` 发指令、Node 仅经 `RuntimePartitions` 调 `runtime.oneshot_text`、共享兜底与校验逻辑沉淀在 `@nano/product-contracts`（并由 iOS `ChatText` 同源实现），不违反 `AGENTS.md` 红线，也不触及 Agent Context、随包 Skills 或离线评测装配入口。
   - 复用判断合理：泛化既有无工具隔离调用链路而非另建审核 LLM 路由，契合用户「不走审核 LLM API、复用参与方 Agent / 授权 PA 当前 Harness 与 LLM」的明确约束；但在 PA 权限判断上应直接复用 `ctx.personal.sourceAllowed` + `ctx.personal.messageAllowed`，避免手写与主链路分叉的 `excluded_json` SQL（见 `R1-C3`）。
3. **Delta-Spec 与 Canonical Spec 核对**：
   - 已逐份对照 `docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client}.md` 与 `docs/changes/feat-1182-thread-title-display/specs/im/*.md`，并运行 `python3 scripts/docs_check.py`（通过）。
   - `specs/im/conversations-messages.md` 锚点 `会话与话题摘要暴露逐话题未读与定位元数据` 准确，保留了原有 2 条 Scenario 并扩展字段语义。
   - `specs/im/desktop-client.md` 存在严重遗漏：在 `MODIFIED Requirements` 下丢弃了 5 条仍适用的 canonical Scenario（见 `R1-C1`）。
   - `specs/im/ios-client.md` 未就前台横幅展示话题标题与既有 `前台提醒与后台限制明确` 中「默认不暴露消息正文」条款做 `MODIFIED Requirements` 对账（见 `R1-W3`）。
4. **原型边界、审查安排、录屏计划与 Milestone**：
   - **原型边界**：本单 UI 属于在既有 `ThreadColumn` 顶栏、`ThreadEntry` 与通知条内替换标题槽位与增加独立行内编辑，交互形态（单行截断、无下拉原文浮层、点标题回开头、独立铅笔改名）已由用户明确指定，无悬而未决的布局或信息架构分叉，不生成 `prototype.html` 符合 `frontend-experience-review` 原型判断范围（非阻断）。
   - **审查安排与录屏计划**：已选 `change-code-review` + `frontend-experience-review` + `product-journey-review`，无模型 Context / Skill / 工具语义变更因此不要求 `agent-context-review`；Web 关键旅程录屏计划与可见影响相称。但 Runbook 命令虚构（`--mode full` / `.e2e-runtime.json`），且未按 `docs/development/frontend-experience.md` 申报桌面原生验收项（`通知`）及 iOS 导航/弹窗验收深度（见 `R1-W5`）。
   - **Milestone**：单一 `M1` 范围与退出标准结构清晰，待上述设计缺口修正并同步更新 Runbook 与审查范围后即可闭合。

### 历史问题闭环

Round 1 首次审查，无历史未闭环问题。

### Issues

#### `R1-C1` [CRITICAL] `specs/im/desktop-client.md` 的 `MODIFIED Requirements` 丢弃了 5 条仍适用的 canonical Scenario

- **位置**：`docs/changes/feat-1182-thread-title-display/specs/im/desktop-client.md:5-13` 对照 `docs/specs/im/desktop-client.md`（`### Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`）。
- **证据**：canonical `docs/specs/im/desktop-client.md` 在该 Requirement 下共有 6 条 Scenario：
  1. `主窗口完整承载既有 IM 业务并支持原生通知直达`
  2. `只读观察会话不触发 Desktop 原生通知或角标递增`
  3. `macOS 与 Windows Desktop 不叠加应用内消息与审批浮层`
  4. `官方与公网严格保持 HTTPS，受控支持私有化预设地址、内网 HTTP 与外部唤起切服确认`
  5. `切换 IM 服务地址或账号时隔离数据，短暂断网不误退登录`
  6. `聊天附件传输中断与大文本预览`
  而 `specs/im/desktop-client.md` 仅列出了第 1 条 Scenario，其余 5 条被整段省略。
- **未修后果**：按 `MODIFIED Requirements` 整段替换语义归并至 canonical spec 时，会静默删除 5 条持续生效的 Desktop 核心契约。
- **修订要求**：在 `specs/im/desktop-client.md` 的该 `MODIFIED Requirements` 下完整保留其余 5 条 Scenario 原文，仅修订第 1 条 Scenario 的话题通知标题与 `?thread=` 聚焦抑制条款。

#### `R1-C2` [CRITICAL] 标题行内编辑态仅调用 React `stopPropagation()` 无法阻断桌面四栏聚焦模式按 `Escape` 误退出

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「关键决策 #4」。
- **证据**：
  - `src/IM/frontend/src/features/chat/components/message-pane.tsx:361` 通过 React `<section onKeyDown>` 监听 `Escape` 并判断 `event.defaultPrevented || isImeComposing(event)`；
  - `src/IM/frontend/src/features/chat/use-workspace-layout.tsx:621-656` 通过**原生** `window.addEventListener("keydown", onKeyDown)` 监听 `Escape` 并仅在 `isImeComposing(event) || event.defaultPrevented`（或命中的 3 个特定 findbar/address class）时跳过 `exitFocusMode()`。
  - 在 React 18+ 中，React 合成事件调用 `e.stopPropagation()` 只停止 React 组件树冒泡，**不会阻止原生 DOM 事件到达 `window` 监听器，也不会将 `event.defaultPrevented` 置为 `true`**。
- **未修后果**：用户在桌面四栏 `thread-focus` / `thread-side` 模式下编辑话题标题并按 `Escape` 时，虽然不会关闭话题栏，但会触发 `use-workspace-layout.tsx:652` 退出桌面聚焦模式，直接违反 `spec.md` 场景 4 与验收标准；若同时缺失 IME 组合态守卫，中文输入法选词期间按 `Escape` / `Enter` 也会误取消或误提交。
- **修订要求**：明确行内输入框 `onKeyDown` 对 `Escape` 与 `Enter` 均先用 `isImeComposing(e)` 放行组合输入；非组合态按 `Escape` 时同时调用 `e.preventDefault()` 与 `e.stopPropagation()`（确保 `window` 原生监听器看到 `event.defaultPrevented === true` 而不退出聚焦模式）。

#### `R1-C3` [CRITICAL] PA 隐私边界遗漏 `pa_contact_blocks` / 活跃态复用，`relayedAgentIds` 来源与 5 条回复入口边界未收口

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「关键决策 #2」「架构总览」「本次审查安排（编组 A）」及 `specs/im/conversations-messages.md`。
- **证据**：
  1. 核实 `apps/im-server/src/personal-agent.ts:169-191, 240-253` 与 `schema.sql:571-677`，PA 对私聊/群聊消息的合法观察边界除 `pa_policies.excluded_json` 外，还包含 `personal_agent_bindings.status='active'`、`node_binding_state.node_epoch`、`pa_runtime_status.available`、`agent_lifecycle.desired='enabled'`、`personal.sourceAllowed(binding, cid)` 以及 **`pa_contact_blocks`（`personal.messageAllowed(binding, msg)`）**。`design.md` 仅要求校验 `excluded_json`，会漏过单聊联系人屏蔽规则与失效绑定/运行态。
  2. 核实 `apps/im-server/src/messaging.ts:1319-1327`，`this.relayAgents(id)` 返回群内全部可写 Agent，而真正按 `threadAddressesAgent` 过滤后被唤醒的 Agent 仅存在于 `enqueueRelays(...)` 返回的 `relays` 中。若未明确 `relayedAgentIds` 必须取自实际入队的 `relays`，混合群中的纯真人话题会被误判为「已有 Agent 路由」而永远跳过 PA 提炼。
  3. 核实 IM 服务端全部话题回复提交入口，实际共有 **5 处**（而非架构图隐含的 3 处或编组 A 所称的「4 条回复入口」）：`messaging.ts:send()`、`messaging.ts:sendInteraction()`、`messaging.ts:publishAgent()`、`chat-streaming.ts:message_completed`、`personal-actions.ts:deliver()`；其中 `personal-actions.ts:483` 当 `representation === 'owner'` 时写出 `sender_type='user'` 且调用 `queueRepresentedRelays`。
- **未修后果**：被 `pa_contact_blocks` 屏蔽的私聊越权流向 PA；混合群纯真人话题无法触发 PA 摘要；漏接 `sendInteraction` 或误判 PA 代发消息类型。
- **修订要求**：① 明确 PA 候选筛选直接复用 `ctx.personal.sourceAllowed(binding, cid)` 与 `ctx.personal.messageAllowed(binding, msg)` 并校验活跃绑定/在线节点/启用生命周期（不手写只查 `excluded_json` 的旁路 SQL）；② 明确 `relayedAgentIds` 取自 `enqueueRelays` / `dispatchMessageRelays` 实际入队的 `relays`；③ 明确列出上述 5 条回复入口并说明 `representation === 'owner'` 的处理规则。

#### `R1-W1` [WARNING] Desktop Rust 遗漏 `apps/desktop/src/notifications/unread.rs` 与 `apps/desktop/src/notifications.rs` 的精细焦点判定

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「涉及范围」「关键决策 #5」。
- **证据**：`design.md` 仅将 Desktop 聚焦抑制改动限定于 `apps/desktop/src/notifications/classification.rs`。但核实源码，`apps/desktop/src/notifications/unread.rs:54-56`（`apply_hint_conversation_unread`）和 `apps/desktop/src/notifications.rs:596-597` 同样调用 `is_viewing_conversation_route(&attention.current_route, cid)`；同时 `classification.rs` 的 legacy 分支（lines 379, 463, 528）也依赖同一判定。
- **未修后果**：桌面主窗口聚焦在 `/chat/c1` 或 `/chat/c1?thread=t1` 时，若 `/chat/c1?thread=t2` 收到新回复，原生通知会弹出，但 `unread.rs` 仍误判 `focused_here == true` 而跳过更新 Dock/托盘未读数，导致通知与未读角标割裂。
- **修订要求**：将 `is_viewing_notification_target(current_route, cid, thread_root_id)`（使用 `url::form_urlencoded::parse` 正确解析 `?thread=` 及附加 query 参数）统一接入 `classification.rs`（hint 与 legacy 全路径）、`unread.rs` 与 `notifications.rs`，并补充对应 Rust 单测。

#### `R1-W2` [WARNING] `ThreadTitleJobs` 缺少重试调度驱动与进程重启后滞留 `pending` 回收机制

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「可复用能力」「关键决策 #2」「接口与数据流」。
- **证据**：`design.md` 复用 `SignatureJobs` 的 `attempts + retry_at` 退避并在重试时回退对端在线 Agent / 其他关注 Agent。核实 `apps/im-server/src/gateway-registration.ts:341`，`SignatureJobs` 由节点心跳周期持续驱动重试；而 `ThreadTitleJobs` 仅由 `onThreadReply` 触发，未设计任何定时/watchdog 驱动、stale `pending` 超时回收或 `server.ts` `onClose` 清理。
- **未修后果**：单轮问答遇 CLI 冷启超时或瞬时错误后，即便写入 `retry_at` 也永远不会再触发重试与对端回退；服务在 `status='pending'` 期间重启后，该话题将永久卡在 `pending` 无法恢复。
- **修订要求**：明确重试驱动机制（例如复用 `apps/im-server/src/server.ts` 既有 `watchdog` 定期扫描到期 `failed` 与超时 `pending` 行，或使用在 `onClose` 清理的有界定时器）及 `pending` 超时阈值（如 > 90s 可重领）。

#### `R1-W3` [WARNING] iOS 前台横幅展示话题标题（含根消息首句兜底）未与 canonical `前台提醒与后台限制明确` 对账

- **位置**：`docs/changes/feat-1182-thread-title-display/specs/im/ios-client.md` 对照 `docs/specs/im/ios-client.md`（`### Requirement: 前台提醒与后台限制明确`）与 `src/IM/ios/NanoIM/Features/Chat/ChatText.swift:31-39`。
- **证据**：canonical `docs/specs/im/ios-client.md` 的 `Scenario: 实时消息、待决权限与历史重放` 明确约定「开启的轻提示默认不暴露消息正文」，`ChatText.swift` 中 `ChatBanner.summaryLabel` 注释也明确保留此隐私保证。本单新增在 `ChatBanner` 展示 `thread_title`，当话题无手动/自动短标题时 `thread_title` 即为根消息首句正文（0ms 兜底），实质改变了该条款的适用条件，但 `specs/im/ios-client.md` 未作 `MODIFIED Requirements` 修订。
- **未修后果**：实施与归并时出现两条相互冲突的 iOS 前台横幅契约。
- **修订要求**：在 `design.md` 明确 iOS 前台横幅对「继续隐藏新回复正文、但展示话题标题（含或不含根消息首句兜底）」的隐私边界，并在 `specs/im/ios-client.md` 以 `MODIFIED Requirements` 同步修订 `前台提醒与后台限制明确`（保留其原有全部 Scenario）。

#### `R1-W4` [WARNING] 服务端兜底标题缺 `viewer.locale` 策略，`thread.title_updated` 广播范围漏掉只读观察者，代码生成清单漏列 `NativeHTTPValidation.js`

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「涉及范围」「关键决策 #1」「接口与数据流」。
- **证据**：
  1. `design.md` 要求媒体根消息兜底展示本地化标签（`[图片]`/`[Image]` 等），同时要求服务端在 `ChatMessage.thread.title`、`GET .../threads/:root_id`、`unread_threads` 与 `notification_hint` 一致返回有效标题。但 `apps/im-server/src/message-records.ts:474,540` 的 `threadSummary` 在 `projectMessage` 阶段无 `viewerId`/`locale`（查看者相关字段在 `senderView` 投影）。
  2. `apps/im-server/src/messaging.ts:2127` 与 `conversation-name.ts:159` 广播 `conversation.updated` 均采用 `gateway.broadcast('conversation-readers', ...)` 以同步直聊观察者；`design.md` 仅写广播给「会话成员」。
  3. 核实 `scripts/generate-client-contracts.ts:302`，修改 `im-http-routes.ts` / `im-chat-http.ts` / `im-user-events.ts` 后代码生成会同步更新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`，但 `design.md` 仅列了 `generated_contracts.rs` 与 `GeneratedContracts.swift`。
- **未修后果**：英文用户看到中文媒体兜底标签（或反之）；直聊观察者无法实时收到话题改名/自动标题事件；iOS 校验产物漂移导致契约门禁失败。
- **修订要求**：① 明确 `deriveRootFallbackTitle` 接受 `locale`（服务端在 `senderView` / `GET /threads/:root_id` / `listUnreadThreads` / `notification-projector` 按查看者 `users.locale` 投影，或约定持有 `root` 的端侧按当前 UI 语言渲染 `fallback` 仅由服务端为无 `root` 投影按 `users.locale` 生成）；② `thread.title_updated` 使用 `gateway.broadcast('conversation-readers', ...)`；③ 代码生成范围补全 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。

#### `R1-W5` [WARNING] Runbook 启动命令与状态文件与 `scripts/e2e-up.sh` 不符，且缺少桌面原生通知验收声明与 iOS 界面验收深度说明

- **位置**：`docs/changes/feat-1182-thread-title-display/design.md`「Runbook for Reviewer」「本次审查安排」「五端对齐矩阵」。
- **证据**：
  1. 核实 `scripts/e2e-up.sh:12-29, 121-155`：`--mode full` 为非法参数（直接 `exit 2: unknown arg: --mode`），且不生成 `.e2e-runtime.json`；实际入口为 `./scripts/e2e-up.sh` 或 `./scripts/e2e-up.sh --profile daily`，运行状态文件为 `.e2e-ports.env`（及 `.e2e-daily.json`）、`.im.pid`、`.gateway.pid`。
  2. 核实 `docs/development/frontend-experience.md#桌面原生验收表` 与 `scripts/check_desktop_acceptance.py:44-49`：改动 `apps/desktop/src/notifications.rs` 及通知行为会命中桌面原生验收项 `通知`，需在设计与 `review.md` 明确声明 `macOS WKWebView` 与 `Windows WebView2` 的原生通知验收安排（或如实记录缺口，不得以纯 `cargo test` 代替）。
  3. 按 `docs/development/frontend-experience.md#验证平台与深度`，iOS 本单涉及 `ThreadView` 导航栏可点击标题、独立改名弹窗、`TopicEntryButton` 与 `ChatBanner` 布局/导航改动，当前仅列出 Swift 单测与编译，未说明是否执行模拟器实测或明确的未实测边界。
- **未修后果**：实施/审查按 Runbook 无法拉起隔离栈；PR 阶段可能被 `check_desktop_acceptance.py` 或人工验收打回；iOS 导航栏与弹窗真实排版/手势无验收结论依据。
- **修订要求**：修正 Runbook 命令为 `./scripts/e2e-up.sh --profile daily`（或默认 `./scripts/e2e-up.sh`）及 `.e2e-ports.env` / `.e2e-daily.json`；在 `本次审查安排` 与 `Runbook` 中补齐桌面原生验收范围（`通知`：macOS WKWebView / Windows WebView2 实测或缺口边界）以及 iOS 导航/弹窗/横幅的模拟器验收或明确缺口说明。

### Recommendations

- **`R1-R1`**：修正 `design.md`「涉及范围」中前端文件路径缩略歧义（`use-thread-scroll.ts` 在 `features/chat/components/`，`chat-types.ts`、`use-chat-stream.ts`、`hooks/use-global-message-toast.ts` 在 `features/chat/`），并在泛化 `packages/cli-runtime/src/drivers/signature.ts`（当前硬编码 `50_000`）时显式透传 `timeoutMs`（默认 `45_000`）以对齐节点超时预算。
- **`R1-R2`**：由于 `apps/node/src/runtime-partitions.ts:480-481` 的 `readOnly` 白名单跳过 `this.execution(...)`，`apps/node/src/thread-titles.ts` 应参照 `apps/node/src/main.ts:242` 的 `AgentSignatures` 接线方式，在发起 `runtime.oneshot_text` 前显式校验 `agentLifecycle.allowed(agentId) && runtime.availableFor(agentId)`（不对 `dormant` 分区强行冷启 DSH），保证离线/停用/休眠态快速返回 `{ error: 'unavailable' }`。


### Author Resolutions (Round 1)

- `R1-C1` (Fixed): 已在 `specs/im/desktop-client.md` 的 `MODIFIED Requirements` 下完整保留 `Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` 全部 6 条 canonical Scenario，仅修订第 1 条的话题通知标题与 `?thread=` 精细聚焦抑制/未读一致判定条款。
- `R1-C2` (Fixed): 已在 `design.md` 关键决策 #4 与五端对齐矩阵明确行内改名输入框 `onKeyDown` 先做 `isImeComposing` 守卫，非组合态按 `Escape` 同时调用 `e.preventDefault()` 与 `e.stopPropagation()`，阻断 `use-workspace-layout.tsx` 的原生 `window` 监听。
- `R1-C3` (Fixed): 已在 `design.md` 关键决策 #2 与 `specs/im/conversations-messages.md` 明确：① PA 隐私与活跃态校验直接复用 `ctx.personal.sourceAllowed` 与 `ctx.personal.messageAllowed`；② `relayedAgentIds` 取自 `enqueueRelays` 实际入队的 `relays`；③ 明确全部 5 条回复入口（`send`、`sendInteraction`、`publishAgent`、`chat-streaming:message_completed`、`personal-actions:deliver` 含 `representation==='owner'`）。
- `R1-W1` (Fixed): 已在 `design.md` 涉及范围、关键决策 #5 与五端对齐矩阵将 `is_viewing_notification_target` 统一接入 `classification.rs`（hint 与 legacy 全路径）、`unread.rs` 与 `notifications.rs`。
- `R1-W2` (Fixed): 已在 `design.md` 关键决策 #2 补充 `ThreadTitleJobs.sweepDueRetries()` 挂载至 `apps/im-server/src/server.ts` 既有 `watchdog`（`onClose` 清理），覆盖到期重试与 > 90s 滞留 `pending` 回收。
- `R1-W3` (Fixed): 已在 `design.md` 关键决策 #5 与 `specs/im/ios-client.md` 以 `MODIFIED Requirements` 同步修订 `前台提醒与后台限制明确`（保留全部 2 条 canonical Scenario），明确继续隐藏新回复正文但展示话题标题。
- `R1-W4` (Fixed): 已在 `design.md` 明确：① 服务端带查看者路径按 `users.locale` 投影 `fallback`，持有 `root` 的端侧按当前 UI 语言本地渲染；② `thread.title_updated` 广播受众使用 `'conversation-readers'`；③ 代码生成范围补齐 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- `R1-W5` (Fixed): 已修正 `Runbook for Reviewer` 为 `./scripts/e2e-up.sh --profile daily` 与 `.e2e-ports.env` / `.e2e-daily.json`，并补齐桌面原生验收项 `通知`（macOS/Windows 覆盖与缺口）及 iOS 界面验收深度说明。
- `R1-R1` / `R1-R2` (Adopted): 已修正前端路径表述、透传 `cliOneshotText` 的 `timeoutMs`（默认 `45_000`），并在 `apps/node/src/thread-titles.ts` 明确先校验 `allowed(agentId) && availableFor(agentId)` 以避免冷启休眠分区。


## Round 2

- **reviewer**: Gate 2 Independent Design Reviewer (`change-design-reviewer`)
- **target**: `docs/changes/feat-1182-thread-title-display/` (`design.md`, `specs/im/{conversations-messages,desktop-client,ios-client}.md`, `design-review.md`)
- **review_mode**: `closure`
- **mode_reason**: 本轮所有改动均针对 Round 1 全部 3 CRITICAL / 5 WARNING / 2 Recommendations 的有界闭环修订，未改变核心需求范围、分层边界或 Milestone 结构；未受影响项沿用 Round 1 (`full`) 审查证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-27T03:37:52+09:00`
- **completed_at**: `2026-12-27T03:39:10+09:00`
- **duration**: `1m 18s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

Round 1 全部 8 项阻断/告警问题（`R1-C1`–`R1-C3`、`R1-W1`–`R1-W5`）及 2 项可选建议均已闭环落实，delta-spec 锚点与 canonical Scenario 保留完整，`python3 scripts/docs_check.py` 通过，无新引入的设计冲突。准予进入 Gate 3 实施阶段。

### Coverage 与证据

- **闭环核验范围**：全文重读修订后的 `design.md`、`specs/im/desktop-client.md`、`specs/im/ios-client.md`、`specs/im/conversations-messages.md`、`specs/im/web-chat-ux.md` 及 `Author Resolutions (Round 1)`，并与 canonical `docs/specs/im/{desktop-client,ios-client,conversations-messages}.md` 及 `scripts/e2e-up.sh` 逐条复核；执行 `python3 scripts/docs_check.py` 通过（`258 maintained Markdown sources, 77 required routes`）。
- **未受影响项**：`spec.md`、`specs/im/web-chat-ux.md`、数据模型 `thread_titles` schema、`runtime.oneshot_text` 双轨可行性、原型边界与 Web 关键旅程录屏计划均未发生实质变化，`retained_from: Round 1`。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | Fixed — 完整保留 `desktop-client.md` 6 条 canonical Scenario | 核实 `specs/im/desktop-client.md:7-42`，原 canonical 全部 6 条 Scenario 完整保留，仅在第 1 条精准增补话题通知标题与 `?thread=` 聚焦抑制及未读一致判定。 | `closed` |
| `R1-C2` | Fixed — 行内输入加 IME 守卫并同时 `preventDefault()` + `stopPropagation()` | 核实 `design.md` 既有约束（L37）、关键决策 #4（L113）与五端对齐矩阵（L198），明确 `isImeComposing` 守卫及 `Escape` 同时调用 `preventDefault()` 与 `stopPropagation()` 以阻断 `use-workspace-layout.tsx` 原生 `window` 监听。 | `closed` |
| `R1-C3` | Fixed — 复用 `ctx.personal` 权限、取实际入队 `relays` 并明确 5 条回复入口 | 核实 `design.md` 关键决策 #2（L92-104）与 `specs/im/conversations-messages.md`（L19-28）：PA 校验复用 `ctx.personal.sourceAllowed` / `messageAllowed`（覆盖排除会话与联系人屏蔽），`relayedAgentIds` 取自实际入队 `relays`，明确全部 5 条入口含 `sendInteraction` 与 `personal-actions:deliver`（`representation==='owner'`）。 | `closed` |
| `R1-W1` | Fixed — `is_viewing_notification_target` 统一接入 Desktop 3 处 | 核实 `design.md` 涉及范围（L25）、关键决策 #5（L118）与五端对齐矩阵（L199-200），已统一覆盖 `classification.rs`（hint/legacy）、`unread.rs` 与 `notifications.rs`，并使用 `url::form_urlencoded::parse` 解析 `?thread=`。 | `closed` |
| `R1-W2` | Fixed — `ThreadTitleJobs.sweepDueRetries()` 接入 `server.ts` `watchdog` | 核实 `design.md` 可复用能力（L43）与关键决策 #2（L104），明确在 `watchdog` 中扫描到期 `failed`（`attempts < 3`）及滞留 > 90s 的 `pending` 行并在 `onClose` 清理。 | `closed` |
| `R1-W3` | Fixed — `ios-client.md` 修订 `前台提醒与后台限制明确` 对账横幅隐私边界 | 核实 `specs/im/ios-client.md:21-34` 与 `design.md`（L120），以 `MODIFIED Requirements` 完整保留原有 2 条 canonical Scenario，明确继续隐藏新到达回复正文、仅展示话题标题以区分并行话题。 | `closed` |
| `R1-W4` | Fixed — 补齐 `viewer.locale`、`conversation-readers` 与 `NativeHTTPValidation.js` | 核实 `design.md` 涉及范围（L14, L27）、关键决策 #1（L86）、接口与数据流（L146, L152, L155）与 M1 退出标准（L255），三项均已收口。 | `closed` |
| `R1-W5` | Fixed — 修正 Runbook 命令并申报桌面 `通知` 与 iOS 验收深度 | 核实 `design.md` Runbook（L244-248）、审查安排（L214）、五端对齐矩阵（L199-201）与 M1 退出标准（L255），启动命令与状态文件与 `scripts/e2e-up.sh` 一致，桌面原生 `通知` 项与 iOS 界面验收/缺口声明完整。 | `closed` |
| `R1-R1` / `R1-R2` | Adopted | 核实 `design.md` 涉及范围（L20-23）、关键决策 #3（L109），文件路径已修正、`cliOneshotText` 显式透传 `timeoutMs`（默认 `45_000`），且调用前先验 `allowed(agentId) && availableFor(agentId)` 不冷启休眠分区。 | `closed` |

### Issues

无。

### Recommendations

无。
