# refactor-991 设计审查

## Round 1

- reviewer: Codex /root/design（独立 Gate 2）
- target: ca7b42e21，motivation.md、design.md、M1-history/
- review_mode: full
- mode_reason: 首轮，覆盖五项现象、契约、组装与验收路径
- started_at: 2026-12-16T16:13:35+09:00
- completed_at: 2026-12-16T16:16:25+09:00
- duration: 170s
- Verdict: Issues Found（2 CRITICAL / 1 WARNING）

### Coverage 与证据

- 真实入口从 App.tsx:48 的 DesktopHistoryProvider 到 chat-workspace-page.tsx:2284–2310。当前按在线根的 thread 过滤入口，message-pane.tsx:1610–1625 将剩余入口和本地行分别插入时间线，thread-column.tsx:952–996 也分开呈现。统一投影可让有根入口留在原消息下，缺根导航有标题，主聊天和话题各自分组。沿用 web-chat-ux.md:17–26 时间规则与在线样式足以指导实施，无需新原型。自明性、整页协调、草稿和锚点待实测。
- desktop-history-view.tsx 的 resolveCachedAuthor 按名称取首项，useCaptureDesktopText 在请求前记为已读。desktop-history-session.ts:194 单次异常会跳过后续会话。稳定身份与旧记录中性展示、仅重核仍可见的失败批次、会话级隔离覆盖余下四项。清除、撤权、切换身份仍以原授权和代际为界。
- messaging.ts:1922 起先验权限再由 read-history.ts 生成文字，Rust read_history.rs:538 起按根读取，前端负责合并。沿用各层已有职责，避免额外存储、虚构在线权限或改动读回执。M1-history 仅有 .gitkeep，单里程碑覆盖关联组件，无并行冲突。无一次性迁移或模型输入变化。
- 两个契约归属正确，增量见 R1-W1。录屏安排与可见影响相称，实际入口见 R1-C2。此轮只审设计，不声称产品或兼容测试已通过。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 · CRITICAL** — design.md:22、27、55 缺少新 IM 面向旧 UI 与旧宿主组合的兼容决定。旧版 packages/product-contracts/src/im-chat-http.ts:309–314 校验后返回原对象，desktop-history-session.ts:163–181 的 read、reconcile 直接透传条目，desktop-http.ts:317 原样序列化，apps/desktop/src/read_history.rs:24 拒绝未知字段。若新 IM 默认返回扩展，旧端首次保存及带有效消息的核对整批失败，旧记录也可能未及时清除。须确定旧请求仍得原投影的机制，例如通过旧 IM 可忽略的请求头显式选择扩展。覆盖新 IM + 旧 UI + 旧宿主、新 UI + 旧 IM 或旧宿主及全新组合的两种写入。
- **R1-C2 · CRITICAL** — design.md:47、59、65 漏选 product-journey-review。隔离浏览器没有实际 Desktop 启动信息时不会挂载历史会话（desktop-history-view.tsx:17–23），独立宿主测试和浏览器录像无法证明跨启动可读、桥接与恢复校正。请在实施后由该能力与前端审查共享受审版本的隔离 Desktop 实际构建和 IM，走通阅读并保存 → 断网重开 → 主聊天进入话题 → 联网原位校正，交接可复查的产物、身份与录像。可选 macOS 作代表，故障注入和旧版本组合可另用定向测试。
- **R1-W1 · WARNING** — design.md:49–51 只有归并摘要，未提供可审的 specs/im/desktop-client.md 和 specs/im/conversations-messages.md。请按 docs/specs/CONTRIBUTING.md 补完整 MODIFIED 条目，保留 desktop-client.md:213 起的限额、清理和失权场景，以及 conversations-messages.md:893 起授权与拒绝场景。写清身份何时可得或省略、核对隔离、持续阅读恢复和话题归属，避免将特定 React 组件或具体导航布局固定成长期保证。否则无法确认新旧调用方的兼容保证及原场景能否无损归并。

### Recommendations

无。

### Author Resolutions

- R1-C1 accepted。新增 UI 请求头由新版宿主显式转发，IM 按需投影，任何旧组件在链路上均保持旧基础写入，见关键决策及协议增量。
- R1-C2 accepted。将真实隔离宿主构建跨启动与断网恢复纳入 product-journey-review，见审查安排与 Runbook。
- R1-W1 accepted。specs/im 增补两份完整 MODIFIED 条款。

## Round 2

- reviewer: Codex /root/design（独立 Gate 2）
- target: c3b70bc2b，motivation.md、design.md、specs/im/、M1-history/
- review_mode: full
- mode_reason: 新增跨 UI、宿主和 IM 的共享接口协商规则，并补齐两份契约与跨启动验收方案
- started_at: 2026-12-16T16:17:20+09:00
- completed_at: 2026-12-16T16:18:02+09:00
- duration: 42s
- Verdict: Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- 对照 ca7b42e21 至 c3b70bc2b，现状、首文档、产品组装和实施切片未变，复用 Round 1 的入口与职责核查。主聊天和话题共享行、时间分隔和根入口，保留缺根导航、锚点、草稿和只读限制。同名按稳定身份区分，核对隔离与持续可见的补存仍受授权及清除屏障约束，覆盖五项诉求。
- 兼容协商复用既有代理，IM 负责授权与投影，Rust 负责存储，前端负责展示，无新增存储、模型入口或一次性迁移。M1-history 仍仅含 .gitkeep，单一里程碑覆盖兼容写入、受控异常、真实入口与首文档结果。无须新增原型。界面协调、断网恢复、录像与版本组合留给实施后审查，本轮只判断方案。

### 历史问题闭环

- **R1-C1 · closed** — Author Resolution 采用按请求头协商。design.md:22 与 conversations-messages 增量一致。chatRequest 可传 headers，auth-fetch.ts 的 buildHeaders 保留原头，im-http-wire.ts 原样送出。旧 host_server.rs:4231–4249 仅转发白名单，无该头。旧 UI 不发送、旧宿主不转发、旧 IM 不读取，所以任一旧组件都沿用基础投影，严格请求体不变。首次保存和恢复都走 DesktopHistorySession.verify，旧 Rust Entry 不会接到扩展。
- **R1-C2 · closed** — Author Resolution 增补真实隔离宿主与 product-journey-review。design.md:47、59 明确在构建后运行，apps/desktop/src/lib.rs:602 处 headless 路径调用 start_host_server_full，config.rs:34、48 支持隔离目录与无窗模式。通过该宿主引导页面，阅读保存、断开 IM、重启宿主、重开聊天和话题、恢复 IM，并录制原位校正，覆盖本次实际跨进程范围。此证据不外推到原生窗框和安装器。
- **R1-W1 · closed** — Author Resolution 在对应 specs/im 下补齐两份 MODIFIED。逐条比对 current，desktop-client 原 3 场景和 conversations-messages 原 2 场景全文保留，新增相应 2 项和 1 项。覆盖兼容省略、稳定署名、独立话题和恢复保证，无新增框架或存储实现约束。

### Issues

无。

### Recommendations

无。

### Verdict

Approved（复审结论沿用本轮开头 reviewer 原裁决，0 CRITICAL / 0 WARNING）。
