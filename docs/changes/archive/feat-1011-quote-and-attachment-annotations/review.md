# feat-1011 Review Report

## 范围与版本

- **Change Unit**: `feat-1011-quote-and-attachment-annotations`
- **Branch**: `unit/feat-1011-quote-and-attachment-annotations` (base: `origin/develop`, merged with `08ae64f49` including PR #797, #795, #796, #801)
- **Reviewed HEAD**: Final Code Review (`ba9d1f637..ef7afae28`) + closure patch on `HEAD`
- **Overall Verdict**: `pass`

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-design-reviewer` | Round 2 | `pass` | Gate 2 独立文档审查通过（`0 CRITICAL / 0 WARNING`），确认五类封闭锚点协议、HTML 父页覆盖层方案、方案 A 路由与五端对齐矩阵。 |
| `change-code-review` | Round 2 + Final | `pass` | Round 2（`ba9d1f637`）与最终全增量审查（`ba9d1f637..ef7afae28`）全部 6 项发现（`1 CRITICAL / 5 WARNING`：跨话题/跨会话引用守卫与非破坏保留及幂等版本刷新、待发批注按账号与桌面服务隔离清理、iOS 批量批注渲染与 `threadRelayMetadata` 摘要、Diff/HTML 源码常驻行标与就地卡片、离线历史影子发送者分组防护、以及 3 份 canonical specs 同步）均已闭环并通过回归测试。 |
| `agent-context-review` | Round 2 | `pass` | 实读隔离 E2E 栈上真实模型（Single-Thread 与 Global Inbox）完整会话轨迹，确认模型可见局部引用 `Quoted excerpt` 与附件批注 `[Attachment annotation on ... (attachment_id=...)]` 语义清晰、无重复冗余、短 ID 严格压缩且可自主调用 `download_attachment` + `read` 并精确回写宿主话题，Prompt Cache 前缀稳定命中。 |
| `frontend-experience-review` | Round 2 | `pass` | 在隔离活栈实测桌面 `1360×860` 与移动 `390×844` 全界面交互；Round 1 发现的缓存切标签计数失步、Markdown 回跳高亮闪失、悬停工具栏碰撞与移动端聚焦态样式均已闭环，零水平溢出。 |
| `product-journey-review` | Round 2 + Follow-up | `pass` | 完整走通主聊天/话题划词局部引用（方案 A、非破坏性保留草稿、点击回跳）、移动端原位原生划词 + 输入框顶部操作条、5 类附件（Code/MD/CSV/HTML/Audio）批注与仅本附件过滤列表、以及话题 `re: 文件名 · 锚点` 双向定位回跳，全部活栈校验通过且零页面异常。 |

## 关键场景保留复核（平台一致性门禁）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本变更仅在 `packages/product-contracts/src/im-chat-http.ts` 为聊天消息与附件批注新增向后兼容字段及只读批注查询端点，不涉及联系人目录与个人主页接口或交互。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 已通过 `generate-client-contracts.ts` 自动同步 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；新增字段均可选且向后兼容，不改变 iOS People/通讯录契约与既有行为。 |

## 审查发现与闭环记录

| ID | 来源 | 级别 | 问题摘要 | 状态 | 修复与复验 |
|---|---|---|---|---|---|
| G1-C1 | `change-code-review` | CRITICAL | 前端划词摘录上限 `2000` 高于后端 Zod `1200` 导致长选区发送返回 400/422 | closed | `ba9d1f637`：对齐 `MAX_SELECTION_QUOTE_LENGTH = 1200`。 |
| G1-C2 | `change-code-review` | CRITICAL | 前端批注锚点摘录上限 `500` 高于后端 Zod `400` 导致长批注摘录提交失败 | closed | `ba9d1f637`：对齐 `MAX_ANCHOR_QUOTE_LENGTH = 400`。 |
| G1-W1 | `change-code-review` | WARNING | 话题回复内附件在批注列表加载完成前提交可能误用回复 ID 作为 `threadRootMessageId` | closed | `ba9d1f637`：沿 `ArtifactSource` 全链路透传并回填 `threadRootMessageId`，加载/失败态门控提交并提供重试。 |
| G1-W2 | `agent-context-review` | WARNING | `inbox.ts` 头部摘要缺失 `attachment_id` 且与结构化 `attachment_annotation` 重复输出 `quote` | closed | `ba9d1f637`：为 `formatAttachmentAnnotationForAgent` 增加 `includeQuote: false` 并注入 `attachmentId`，计入 `totalChars` 预算；实测 Global Inbox 轨迹闭环。 |
| G1-W3 | `agent-context-review` | WARNING | 委派线程 Worker 校验 `download_attachment_id` 未检查 `read_messages` 的 `content` 与 `attachment_annotation` | closed | `ba9d1f637`：`global-agent.ts` 同时校验 `msg.attachments`、`msg.content[].url` 与 `msg.attachment_annotation.attachment_url`。 |
| G1-W4 | `change-code-review` | WARNING | `lines`/`csv-rows` 无范围上限且前端按行循环 `querySelector` 存在卡死风险 | closed | `ba9d1f637`：服务端限制行号 `<= 1_000_000` 且跨度 `<= 10_000`（422），前端改为单次 `querySelectorAll` 数值过滤。 |
| G1-W5/I1 | `change-code-review` | INFO | `>= 768px` 粗指针触控平板既无桌面浮窗也无划词抽屉入口 | closed | `ba9d1f637`：放宽 `onSelectTextQuote` 门控为 `isMobile \|\| !isDesktopSelectionPillEligible()`。 |
| G1-W6 | `change-code-review` | WARNING | 宿主作者自动寻址、退订重唤醒、`owner_only` 边界、`forkConversation` 与 `read_messages` 缺少自动化单测 | closed | `ba9d1f637`：新增 `attachment-annotations-routing.test.ts` 并补齐 `quote-and-attachment-annotations.test.ts`（IM 与 PA），所有新测试文件均 `<= 400` 行。 |
| G1-I2 | `change-code-review` | INFO | `interaction_reply` 混用孤立 `reply_quoted_text` 未拦截 422 | closed | `ba9d1f637`：在 `messaging.ts` 互斥校验中同时拦截 `reply_quoted_text`。 |
| G2-C1 | `frontend-experience-review` | CRITICAL | 缓存切换标签或话题 `re:` 回跳后工具栏 `Annotations (0)` 与抽屉计数矛盾 | closed | `ba9d1f637`：移除父组件挂载 reset 覆盖并按附件键挂载面板，实测全部 5 类附件计数完全同步。 |
| G2-W2 | `product-journey-review` | WARNING | Markdown 话题 `re:` 跳转后父状态更新重建标题组件导致 `.artifact-anchor--flash` 消失 | closed | `ba9d1f637`：`MarkdownArtifactView` 使用 `React.memo` 与稳定标题 ID 映射，实测回跳稳定闪亮 `h2.artifact-anchor--flash`。 |
| G2-W3 | `frontend-experience-review` | WARNING | 桌面悬停消息工具栏与划词浮窗及紧凑引用块中心点击碰撞 | closed | `ba9d1f637`：浮窗显示期隐藏悬停工具栏，带引用气泡工具栏抬升至 `top: -28px`，实测中心点击直达原消息。 |
| G2-W4 | `frontend-experience-review` | WARNING | 移动端划词框默认橙色聚焦框且缺少 `selectionchange` 同步 | closed | `ba9d1f637`：统一 Crewden 紫色聚焦环、绑定 `selectionchange` 并基于最终提交重录全量视觉证据。 |
| G2-I5 | `frontend-experience-review` | INFO | HTML 框选提示条遮挡页面顶部标题 | closed | `ba9d1f637`：将提示条移至覆盖层底部居中。 |
| U-UX1 | 用户体验验收反馈 | WARNING | 移动端 Web 不应强行做半屏抽屉或底部大栏；划词引用应在原生 iOS 上通过系统编辑菜单实现 | closed | Web 移动端彻底静默（移除底部抽屉与底部操作条，仅桌面精细指针保留浮窗）；原生 iOS（`src/IM/ios`）接入 `UITextViewDelegate.textView(_:editMenuForTextIn:suggestedActions:)` 将 `[ 引用 | 拷贝 | 话题 | > ]` 注入 Apple 系统编辑菜单，全链路打通 `reply_quoted_text` 与本地缓存，iOS 26.4 模拟器单测 84/84 通过。 |
| U-UX2 | 用户体验验收反馈 | WARNING | 附件批注输入框固定钉在右侧面板底部抽屉内、顶栏文字按钮堆砌折行、缺少攒批提交与行内标记 | closed | 对照 `raft-source` 重构为跟随选中位置的就地悬浮输入卡（支持「加入待发」攒批与「立即发送」、有待发时顶栏出现「待发 (N)」批量提交）；顶栏收紧为单行极简图标（音视频时间点移至播放器下方、HTML 徽章改为「框选区域」、代码/CSV 行号增加已批注/待发圆点、修复 Thread 悬停栏压住 `re:` 徽章），隔离 E2E 实测 23/23 通过且零报错。 |
| U-UX3 | 用户体验对比反馈 | WARNING | 对标 Raft 进一步补齐 HTML 框选自动摘词、原文常驻高亮/图钉与就地评论卡片、图片/PDF 批注、草稿持久化与原地编辑 | closed | 1) 双端 HTML 沙箱桥接新增 `describe-region` 安全文本摘取，框选后自动在浮窗与 Thread `re:` 徽章填充框内文本摘要；2) 扩展共享契约与 IM 服务端至 7 类封闭锚点（新增归一化 `image-region` 与 `pdf-page`）并同步 `NativeHTTPValidation.js`，图片支持打点/框选、PDF 支持选词与按页批注；3) 全格式补齐原文常驻标记（行号圆点与行淡底、Markdown/PDF `<mark>` 高亮、HTML/图片编号图钉、PDF 页角计数标、音视频时间戳胶囊），点击任意标记直接就地弹出评论查看卡片（支持查看已发、原地编辑/单条直发/删除待发、追加批注与跳转话题回复）；4) 待发队列持久化至 `localStorage` 防刷新丢失并支持原地编辑与单条发送。 |
| U-UX4 | 用户体验验收反馈 | WARNING | 攒批提交发送多条消息导致重复头像刷屏且话题 `re:` 卡片偏重；同时需补齐同发送者连续消息折叠通用机制 | closed | 1) 全链路新增原子多批注载荷 `attachment_annotations[]`（契约 + IM 服务端复用 `attachment_annotation_json` 零迁移 + PA 格式化与 `ToolReferences`/`Inbox.read` 压缩 + 前端「全部发送 (N)」单请求提交），整批评论仅生成 1 条话题消息、1 次 Agent 唤醒，同时 Artifact 面板自动按锚点展开所有标记与计数；2) 通用消息分组 `shouldGroupWithPreviousMessage` 接入主聊天流与话题流（同一发送者/身份在 5 分钟同日内无分隔线连续发言折叠重复头像与署名、收紧间距，且不误合并外部影子发送者）；3) 话题内 `re:` 徽章重构为 Raft 风格紧凑行内胶囊 + 细左边框引文，批量消息在单气泡内以细分隔线紧凑排列。 |
| U-UX5 | 用户体验验收反馈 | WARNING | 工具栏纯图标缺少即时悬停说明；文件引用直接拼裸文本进输入框且无用的「复制文件内容」按钮占栏位 | closed | 新增委托式即时悬浮提示 `ArtifactHoverTooltip`（110ms 首显、0ms 相邻瞬切、自动贴边防裁切）覆盖所有工具栏与顶栏图标；移除「复制文件内容」按钮；文件引用重构为与消息引用一致的输入框顶部结构化引用条，保留草稿/回复不破坏，安全守卫跨话题与跨会话目标。 |
| F-C1 | Final `change-code-review` | CRITICAL | `artifactQuote` 无条件映射 `reply_to_message_id` 会在跨话题/跨会话转发附件时触发 422/404，且覆盖已有 `replyTo`、未刷新 `revision`、纯附件发送丢弃引用 | closed | 仅在无已有 `replyTo` 且宿主消息属同会话（且话题内位于当前话题）时映射为原生 `reply_to_message_id`，否则回退附加文本引用（含纯附件发送）；保留已有 `replyTo` 并在 `editComposerDraft` 纳入 `artifactQuote` 变更刷新 `revision`。 |
| F-W1 | Final `change-code-review` | WARNING | `crewden:annotation-drafts:v1` 未按账号与桌面服务隔离，退出登录或会话失效后残留草稿 | closed | 升级为 `desktopScopedKey('crewden:annotation-drafts:v2::' + userId)` 隔离存储，并接入 `auth-store` 退出清理与 `registerComposerCleanupHooks` 会话失效/切号清理。 |
| F-W2 | Final `change-code-review` | WARNING | 批量批注消息（空 `content`）在 iOS 渲染为空气泡，且 `threadRelayMetadata` 的 `earlier_replies` 摘录为空 | closed | iOS `ChatMessage` 解码 `attachment_annotations` 并在 `ChatMessageView` 紧凑渲染批量批注条目；`apps/im-server/src/threads.ts` 为 `threadRelayMetadata` 补齐空 `content` 批量评论摘要回退并补充单测。 |
| F-W3 | Final `change-code-review` | WARNING | `DiffLinesTable` 与 HTML 源码 `CodeLinesTable` 缺少常驻行号圆点及点击查看就地评论卡片 | closed | 统一接入 `annotatedLines` / `draftLines` 行标与 `openInspectSpot` 就地查看逻辑。 |
| F-W4 | Final `change-code-review` | WARNING | `shouldGroupWithPreviousMessage` 离线历史分支未排除 `system` 且未比对 `author`，可能误合并不同外部影子发送者 | closed | 补齐 `sender_type === 'system'` 防护与 `author` 比对并新增单测覆盖。 |
| F-W5 | Final `change-code-review` | WARNING | `conversations-messages.md`、`spec.md`、`routing-delivery.md` 与 `review.md` 未同步 7 类锚点与批量批注契约 | closed | 同步更新三份 canonical specs 与本归档评审报告。 |

## 自动化与实测验证清单

- `npm run typecheck`: PASS
- `pnpm --filter @nano/im-server build && pnpm --filter @nano/personal-assistant build`: PASS
- `pnpm run check:client-contracts`: PASS
- `pnpm run inventory:contracts`: PASS（`missingFromServer: []`, `missingFromContract: []`, `httpQueryErrors: []`）
- `python3 scripts/docs_check.py`: PASS
- `python3 scripts/check_platform_parity.py --base-ref origin/unit/feat-1010-artifact-viewer`: PASS
- `GITHUB_HEAD_REF=unit/feat-1011-quote-and-attachment-annotations python3 scripts/check_change_unit_archived.py --base-ref origin/unit/feat-1010-artifact-viewer`: PASS
- `GITHUB_BASE_REF=unit/feat-1010-artifact-viewer python3 -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`: PASS（18/18；全部新测试文件均 `<= 400` 行）
- `npx vitest run apps/im-server/tests/quote-and-attachment-annotations.test.ts apps/im-server/tests/attachment-annotations-routing.test.ts apps/im-server/tests/attachment-annotations-batch.test.ts packages/personal-assistant/tests/quote-and-attachment-annotations.test.ts`: PASS（8/8）
- `cd src/IM/frontend && npm run build && npx vitest run`: PASS（Artifact/批注/分组/悬浮提示/聊天/话题回归测试全部通过）
- 隔离 E2E 真实 Chromium（`1360×860` 桌面与 `390×844` 移动）全场景验证与原速 H.264 MP4 录屏：37/37 PASS，0 页面错误；真实模型（Single-Thread + Global Inbox）端到端上下文验证 PASS。

## 桌面原生验收记录

> 说明：本 PR 在合入 `origin/develop`（含 PR #797 右侧 Artifact 工作台、PR #795 桌面下载与本地优先预览、PR #796 默认表情体系与 PR #801 群失败通知去重）后完成了全链路兼容验证。以下如实记录涉及的桌面系统操作在 macOS WKWebView 与 Windows WebView2 真机窗口的验收状态。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 剪贴板 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 划词浮窗「复制」动作与保留系统 `Cmd/Ctrl+C` 已通过 Chromium E2E 与 Vitest 校验，未在 macOS WKWebView 打包实测。 |
| 剪贴板 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 快捷键 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 批注浮窗 `Cmd/Ctrl+Enter` 提交与 `Esc` 关闭、划词不拦截系统快捷键已通过 Vitest 与 Chromium E2E 校验，未在 macOS WKWebView 打包实测。 |
| 快捷键 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 文件保存 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | `DesktopFileCard` 与 Artifact 工具栏完整保留 PR #795 `useDesktopDownload`/`readDownloadedPreview` 并传递宿主 `messageId` 支持批注，已通过 `desktop-download.test.tsx`（25/25）与 `artifact-desktop-download.test.tsx`（5/5）单测，未在 macOS WKWebView 打包实测。 |
| 文件保存 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 视频播放 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 音视频时间戳批注按钮与 `MessageVideo` 透传 `messageId` 已通过 `message-video.test.tsx`（7/7）与 Chromium E2E 校验，未在 macOS WKWebView 打包实测。 |
| 视频播放 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |

## 流程收口

- **归档状态**: 已归档至 `docs/changes/archive/feat-1011-quote-and-attachment-annotations/`
- **开放问题**: 无
- **E2E 临时资源**: 已通过 `./scripts/e2e-down.sh` 停止隔离服务并清理临时运行文件
