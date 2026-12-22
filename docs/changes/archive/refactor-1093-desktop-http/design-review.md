# refactor-1093 设计审查

## Round 1

### Metadata

- reviewer: Codex 独立设计审查者 /root/design
- target: unit/refactor-1093-desktop-http @ a5de8629a，基线 2e9325081
- review_mode: full
- mode_reason: 首轮核对完整方案、首文档、交接 Step 1A 第 1 项与 M1-http 骨架。
- started_at: 2026-12-23T00:20:18+09:00
- completed_at: 2026-12-23T00:21:26+09:00
- duration: 68s

### Verdict

Issues Found — 1 CRITICAL / 1 WARNING

### Coverage 与证据

- 现状及用户约束。host_server.rs:3613–3626 的固定创建未覆盖客户端 150 秒，超时会进入清理。5793–5834 的动态代理创建按检查及三次配置回执外加余量计 410 秒，纯检查 230 秒。control-routes.ts:286、agent-creation.ts:277 和 control-routes.ts:545–570 区分创建探测和配置恢复。host_server.rs:69–72、3757–3760 已将可选同步限在 15 秒，保留该上限及未同步标志符合 #874 后现场。未要求改 RPC 或 workflow。
- 接口、架构及守护。desktop-http.ts:495–521 与生成器 generate-desktop-http.ts:68–87、191–215 包含固定、认证及带类型更新通道。由同一契约赋档并在请求层注入，能保留使用方更细超时。复用 network_proxy/mod.rs:533–553 和 lan.rs:362–380 分别负责 broker 与直连，长短客户端成组替换，保留 system_actions.rs:333 的传输路径和按查询分流的透明代理。复用 native.ts:161–172、302 起的掩码扫描并在既有 inventory 拒绝直接无界构造，职责清楚，无新包依赖。原正反例与 CI 检查应保留。
- 契约与边界。desktop-client.md:150–151、172–184、375–379 已规定代理、传输和跨团队克隆结果。其他能完成同一导入的等待实现也满足现行契约，no spec delta 合理。五端矩阵与 Rust 变更范围一致，无持久化迁移、模型上下文、随包 Skill 或新界面设计决定，无需原型。
- M1-http 单组与骨架一致，无并行写入冲突。反例、构造及慢回环可验证请求层，用户侧结果的取证安排见下列问题。本轮只检查设计，不验收未实现的产品。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 · CRITICAL** — design.md:54–56、70–78。motivation 将实际导入能否继续列为目标。solo-to-team-bridge-dialog.tsx:249–283 会等待 desktop-api.ts:243–246 的请求，在完成后刷新并显示成功，失败则显示错误。auth-fetch.ts:79–86 直接发往宿主，再经宿主、IM 和目标节点完成创建。当前仅安排代码审查和回环，无法判断最终产物是否仍在途中提前报错或目标助手不可用。按 product-journey-review 增补同组独立观察、隔离环境与受审 Desktop 产物的版本定位，从「从其他团队导入」进入，核对目标团队结果。用慢回执反例与实际旅程共同验证，区分各自证据范围，必验现场缺失保留未决。此处要求安排，设计阶段无需提前实测。
- **R1-W1 · WARNING** — design.md:56。目标回执落在旧 150 秒上限与合法创建预算之间时，用户将从导入错误变为继续等待并看到完成反馈。请按关键旅程录屏规则写明平台、视口、是否对照及拟保留的等待与结果画面，可与同一审查现场复用。遇客观限制时说明原因及替代证据。

### Recommendations

无。

### Author Resolutions

- R1-C1 accepted。核对前端 handleCloneAgent 的 busy、提示与刷新，已在本次审查安排、Runbook 和 M1 补充真实受审产物和独立结果检查。
- R1-W1 accepted。补充 macOS 桌面 Web 面 1440×900 慢回执前后对照录屏。

## Round 2

### Metadata

- reviewer: Codex 独立设计审查者 /root/design
- target: unit/refactor-1093-desktop-http @ df77e013b，基线 2e9325081
- review_mode: closure
- mode_reason: a5de8629a 至 df77e013b 仅补两项审查安排、运行说明和 M1 对应验收文字，单组范围、需求、接口及预算均未变化。
- retained_from: Round 1
- started_at: 2026-12-23T00:22:03+09:00
- completed_at: 2026-12-23T00:22:30+09:00
- duration: 27s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- **R1-C1 · closed**。Author Resolution 已采纳真实宿主和目标团队检查。design.md:54、72–74、80 将 product-journey-review 纳入 M1，规定从受审二进制进入页面，使用真实 IM 与节点，按隔离条件延迟创建回执超过旧阈值，独立核对页面和节点记录。apps/desktop/src/config.rs:48–70 支持相关参数，lib.rs:759–781 使用 start_host_server_full 与受管节点，host_server.rs:864–884、1233–1242 提供当前进程及 bootstrap 入口。明确交接版本、现场和原始证据，必需观察缺失保留 inconclusive。此处仅确认方案可执行，实际产品结果待实施后审查。
- **R1-W1 · closed**。Author Resolution 已采纳前后对照。design.md:56 通过 macOS 桌面宿主 Web 面 Chromium 1440×900，在相同慢回执条件下记录选择、等待与目标团队结果。符合 docs/development/journey-recording.md 的 Desktop Web 面取证方式，不能外推至原生窗口或 Windows 实机。

### Issues

无。

### Recommendations

无。
