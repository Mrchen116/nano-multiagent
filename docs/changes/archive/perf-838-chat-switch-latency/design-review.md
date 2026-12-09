# 切换聊天时延设计审查

## Round 1

- reviewer target 为独立 reviewer `/root/design_review`，冻结版本 `cddb865d5`，产品基线 `9b2c35f84`。
- review_mode 为 full。首次 Gate 2 审查涵盖需求、设计、契约归并、性能证据与唯一 milestone。
- started_at 为 2026-11-30T22:11:16+09:00，completed_at 为 2026-11-30T22:11:57+09:00，duration 为 41 秒。
- **Issues Found**。0 CRITICAL，2 WARNING。

### Coverage

- **产品入口与落点。** Web 的两条聊天路由使用同一个 ChatWorkspacePage，详情和最新一页历史并发读取，活动聊天等待本次详情完成。账号维度已进入详情键，历史读取依赖聊天及清理版本。当前渲染与恢复落点支持这次调整。桌面窗口由 Tauri 创建并加载宿主 URL，两端共享 Web 工作区。见 [router.tsx](../../../../src/IM/frontend/src/app/router.tsx)、[chat-workspace-page.tsx](../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx)、[tray.rs](../../../../apps/desktop/src/tray.rs)。
- **职责与数据流。** 复用 Query 缓存和当前账户实时流符合现有职责。工作区判断目标、阅读位置和读取成功记录，实时流负责连接及恢复边界；既有 useMembershipCache 即使工作区卸载，也会退休成员变更及执行清理涉及的缓存。运行时当前对断开初始化和打开均可发布 null 状态，实施时需要让资格记录区分已同步的在线连接。设计对这一生命周期的结果已作约束。无需第二份消息正文或服务端协议。见 [user-stream-runtime.ts](../../../../src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts)、[use-membership-cache.ts](../../../../src/IM/frontend/src/features/chat/use-membership-cache.ts)。
- **取舍与交互。** 已读、同账号、连续在线的会话允许在后台复核前回显，服务器拒绝或已知撤权即关闭，用户接受由实施方决定商业 IM 的交互取舍。首次、清理、历史锚点与显式定位有独立顺序。目标标题、行选中与正文一致，保留草稿和原位置的要求可通过现有界面的连续操作检验。没有新增控件、布局或需用户比较的视觉决定，不需要静态原型。候选实际体验留给 M1。
- **性能。** 原始 `.e2e/perf838/wan-{web,desktop}.json` 与 motivation 的中位数一致。固定 465 ms 延迟、各 12 次热切换、以末条目标消息进入视口再跨一帧为终点，可以检验网络往返是否仍阻塞阅读。Chrome Web 门槛为 104 ms，Playwright WebKit 经宿主的门槛为 109.2 ms。该数据描述隔离场景。Desktop 产品验收的入口差异见 R1-W2。
- **契约与排期。** 单一 M1 使同一实现者能改工作区、实时流并验证失权及恢复，文件边界合理。使用按连接记录成功访问的方案、或依附既有查询保存等效的内存资格，均可兑现用户行为，delta 没有限定具体缓存结构。规范目标选对，但整条替换会丢失仍适用的行为，见 R1-W1。无一次性迁移。

### Issues

- **R1-W1 · MODIFIED 归并会删除现行切换反馈。** [delta 第 3 行](specs/im/web-chat-ux.md) 只概括了阅读与草稿，不包含 [现行 Requirement](../../../specs/im/web-chat-ux.md#requirement-web-切换聊天保持会话界面和阅读位置) 的首条约束。按完整替换归并后，选中即展示目标列表头像和名称、短等待保持安静、持续等待/失败反馈、欢迎页和空会话引导条件都失去约束。现有集成测试还明确观察这些状态。请用完整同名 MODIFIED 条目保留原有三条行为，只改已访问且连续在线时的复核顺序。
- **R1-W2 · 现有退出条件允许用独立浏览器关闭 Desktop 的 20% 目标。** [M1 验收](design.md#milestone) 指定复用同一脚本。基线脚本 `.e2e/perf838/measure.cjs` 在 Desktop 模式仍通过 Playwright 启动独立 WebKit，读取宿主端口后在 browser.newPage() 中测量。它覆盖宿主与代理，却未经过 Tauri 创建的实际系统 WebView 窗口；宿主路径相同不能证明该窗口中点击至绘制的时延。请给实际隔离 Desktop 应用窗口安排相同数据和网络条件的前后对照，以其基线计算 20% 门槛。现有宿主+WebKit 数据可保留作机制对照；若无法采集原生窗口，则交付结论应把 Desktop 的目标列为未验证。

### 历史问题与建议

首轮无待核实的历史关闭项，无额外建议。

### Author Resolutions

- W1 accepted。delta 保留原条目全部行为，仅调整已读会话底部回切的复核顺序。
- W2 accepted。design 增补隔离的真实 Tauri 窗口同条件前后测量。

## Round 2

- reviewer target 为独立 reviewer `/root/design_review`，冻结版本 `24bb26dd4`。
- review_mode 为 closure。修订仅补齐原有契约内容及 Desktop 验收入口；职责、交互取舍、目标和实施范围沿用 Round 1。
- started_at 为 2026-11-30T22:13:25+09:00，completed_at 为 2026-11-30T22:13:38+09:00，duration 为 13 秒。
- **Approved**。0 CRITICAL，0 WARNING。

### 历史问题闭环

- **R1-W1 closed。** 作者接受并补全同名 Requirement。逐条对照现行契约后，目标标题、加载和失败反馈、欢迎及空会话条件、草稿、历史位置与定位优先级均完整保留。只有已成功读取且停在底部的聊天，在同账号、连接持续正常时允许先显示已读内容。[修订后的 delta](specs/im/web-chat-ux.md)
- **R1-W2 closed。** 作者接受并将正式 macOS Tauri 窗口列为 M1 的 Desktop 性能验收入口。基线和候选须在同一类原生 WKWebView 中，以固定数据和相同请求延迟使用计时探针取得结果；独立 WebKit 仅提供辅助数据，原生采样失败须标为未验证。实际性能结果由 M1 交付。[修订后的 M1 验收安排](design.md#milestone)
