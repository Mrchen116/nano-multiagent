# 设计审查

## Round 1

- reviewer 为独立审查者 review_b，target 为 e5c7f5e80 工作树中的 incident.md、design.md、specs/im/spec.md 及 M1-fix。
- review_mode 为 full，mode_reason 为首次 Gate 2 审查。
- started_at 2026-12-29T23:28:25.4649151+08:00，completed_at 2026-12-29T23:30:13.4649151+08:00，duration 约 108s（开始时间与时长为估计）。
- Verdict 为 Issues Found，1 CRITICAL / 1 WARNING。

### Coverage 与证据

- AppShell 挂载 DesktopRailWorkspacePill。desktop-rail-workspace-pill.tsx:65–68 将节点和本机 IM 当团队连接，认证页 desktop-server-bar.tsx:385、492、574 还有常亮和节点取值。desktop-workspace-switch-dialog.tsx:307–310 将托管节点的负值直接解释成未启动。原始报告的两个反向组合成立。
- 用户指定绿点只表示团队连接。复用 realtime/user-stream/index.ts 的单例和桌面分区可行，user-stream-runtime.ts:619、865、1092–1098 的重连宽限与跟随者转发说明通知状态本身不够。应保留会话隔离、准入和失联语义，不新建连接。
- 本机探测属于 apps/desktop/src/host_server/workspaces.rs:4–40，旧接口见 packages/product-contracts/src/desktop-http.ts:180。可选字段及保守旧版回退可兼容。远端团队下本机托管的节点仍按本机证据判断，只有他机节点无此证据。delta 的新增要求与 docs/specs/im/desktop-client.md:387–396 多团队场景可共存，无迁移。
- 前端体验设计沿用现有团队名旁标记和节点文字，未产生新布局或交互决定，无需单独原型。M1 单组落点和专项覆盖合适，录屏应覆盖节点与团队状态相反时的判断。当前未提供实机画面，视觉协调和真实操作效果尚未验证。
- 无历史问题。

### Issues

- R1-C1 · design.md 的 Runbook for Reviewer 与 M1 将真实桌面列为必验，却未确定可用的候选宿主、账号和两个隔离团队来源，未列出构建、启动、健康检查和停止方式。也未指明如何独立中断节点连接并保持客户端在线，或反向中断。仅停整套 IM 会使两者同时断开，无法证明目标。按 docs/development/frontend-experience.md:26–30，在 Gate 2 补齐选定平台、可用资源和具体运行路径，区分共用验证与平台专项。
- R1-W1 · design.md 的接口与数据流未决定正常停机后如何取得可信停止证据。apps/node/src/lifecycle.ts:629、1099 会删除状态文件，apps/node/src/local-admin.ts:970–977 在执行停机前已写入 user_stopped。只看快照会把正常停止长期显示为未知，只看意图会把停止失败显示为未运行。明确有界只读证据、冲突回退和正常停止、停机失败、快照丢失三种验证结果，避免修改保活策略。

### Recommendations

无。

### Author Resolutions

- R1-C1 accepted。补充 Windows 验收入口、两个隔离团队、独立故障注入和停启检查。
- R1-W1 accepted。列出成功回执、启动失效及未知边界，避免把意图当运行事实。

## Round 2

- reviewer 为独立审查者 review_b，target 为 e5c7f5e80 工作树 design.md「审查补充与资源」及 R1 Author Resolutions。
- review_mode 为 closure，mode_reason 为补充验收资源及停止证据，未改变接口、目标与分工。retained_from: Round 1，沿用产品组装、前端体验设计、delta 与 M1 的覆盖证据。
- started_at 2026-12-29T23:31:09.3569461+08:00，completed_at 2026-12-29T23:31:38.8018187+08:00，duration 29s。
### Verdict

Approved，0 CRITICAL / 0 WARNING。

### 历史问题闭环与证据

- R1-C1 · accepted → closed。补充 Windows WebView2、隔离本机团队和 daily 账号、构建启动与回收步骤，分别控制节点进程与客户端网络。核对 apps/desktop/src/config/paths.rs:67–79、local_node/bundle.rs:158–177 可加载独立数据与本工作树构建，scripts/e2e-up.sh:124、352、408–409 及 e2e-down.sh:9 支持指定目录、健康检查和模板账号。设计前置已闭合，真实断网、重连、录屏与平台覆盖仍由 M1 如实记录。
- R1-W1 · accepted → closed。按 storage_key 限定成功回执，任何启动失效，主动探测优先，失败、状态缺失且无可信证据、矛盾时归未知。可区分正常停机清理快照与仅有停止请求，未增加轮询 CLI 或保活副作用。

### Issues 与 Recommendations

无。
