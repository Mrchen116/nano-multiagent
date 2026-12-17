# Gate 4 Review — `feat-996-composer-task-links`

## 范围与版本

- **Change Unit**: `feat-996-composer-task-links`
- **Branch**: `unit/feat-996-composer-task-links`
- **Base Ref**: `origin/develop` (`502acbe2283e4d49815889fcb2822a9099500369`)
- **Reviewed HEAD**: `d972c48454707c153eca315cf85a7016d85b2bbd`
- **validated_at**: `d972c48454707c153eca315cf85a7016d85b2bbd`
- **整体结论**: `Approved`
- **开放问题**: 无

## 审查结果

| 能力 | 结果 | 验证版本 | 关键证据与结论 |
|---|---|---|---|
| `change-code-review` | `pass` | `d972c48454707c153eca315cf85a7016d85b2bbd` | v1 独立两轮（`bf0b08d8b`）与 v2 视觉修订独立两轮均闭环（v2 Round 1 `4243714f3` 发现 2 WARNING `v2-W1`/`v2-W2` 与 4 SUGGESTION `v2-S1`–`v2-S4`；v2 Round 2 `d972c4845` 核验全部关闭，`0 CRITICAL / 0 WARNING / 0 SUGGESTION`，`Approved`）。Web/Desktop 与原生 iOS 输入框及已发送消息行内任务标签、线协议纯净度、普通链接无破坏、草稿持久与退出清理及三份 delta-spec 完全一致，`git diff --check` 零告警。 |
| `frontend-experience-review` | `pass` | `4243714f3`（`d972c4845` 仅补 `user-select: none`、深浅色刷新与标题/表格字号透传，视觉布局一致） | v2 独立评审检查 Web Desktop `1440×900`（`01`–`05`）、Web Mobile `390×844`（`06`）与原生 iOS Simulator iPhone 17 Pro iOS 26.4（`07`–`11`）全部 11 张实拍截图：输入框与发出后气泡统一呈现轻量行内任务标签（Tasks 图标 + 弱化「任务 · 」前缀 + 突出任务标题），不单靠图标或颜色辨认，标题仍为视觉重心；黄色人类气泡与灰色 Agent 气泡对比清晰；无原始 Markdown/URL、无多余引用栏/卡片/`×`/状态按钮；长标题换行自然、邻接文字无色溢、移动端零横向溢出，`0 CRITICAL / 0 WARNING`。 |
| `product-journey-review` | `pass` | `4243714f3`（`d972c4845` 仅修复刷新/复制/样式边界，全量单测回归通过） | v2 独立评审在隔离环境（`http://127.0.0.1:54090`）实测 Desktop `1440×900` 与 Mobile `390×844` 全链路（0 page errors）：任务详情「去聊天讨论」→ 输入框轻量行内任务标签（`0px` 光标偏移）→ 悬停/点击整块回看任务且保留草稿 → 光标紧随按一次退格整体删除且保留邻接文字 → 混排发送后线协议严格为 `[escapedTitle](url)`（不含图标与「任务 · 」装饰）→ 发出后人类与 Agent 气泡均渲染可点击行内任务标签且复制保真、普通链接不被污染、群聊 `@` 标题不误触发提及；原生 iOS 端对端实机模拟器 `ComposerTaskLinksUITests` 同路径实测通过。 |
| Delta-Spec 对齐 | `pass` | `d972c48454707c153eca315cf85a7016d85b2bbd` | `specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`specs/im/task-graphs.md` 已随 v2 同步更新并合入 `docs/specs/im/` 对应规范。 |

## Findings 与问题闭环

| ID | 级别 | 位置 | 摘要 | 状态 | 关闭版本与验证 |
|---|---|---|---|---|---|
| `W1` | WARNING | `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`、`ConversationView.swift` | iOS `ComposerTaskLink.reconcile` 缺少基于 `nextCursor` 的 `prefixCap`，在任务链接最前插入或删除与其首字相同的字符时可能误丢任务链接 | Closed | `bf0b08d8b`：增加 `nextCursor: Int? = nil` 与 `prefixCap`，`ConversationView.swift` 传入 `textView.selectedRange.location`，`ComposerTaskLinkTests` 覆盖 Repro A/B 并全量通过 |
| `S1` | SUGGESTION | `message-pane.tsx`、`ComposerTaskLink.swift` | 同行未闭合 `[` 紧邻有效 Markdown 链接时，标签扫描器应拒绝未转义 `[` | Closed | `bf0b08d8b`：双端扫描器拒绝未转义 `[`（保留 `\[`），双端单测覆盖 `[note [内层任务](...)` |
| `S2` | SUGGESTION | `src/IM/ios/Tests/ComposerTaskLinkTests.swift` | 直接单测 `ComposerTaskLink.removeTrailingAppended`（独立与已有草稿前置两种场景） | Closed | `bf0b08d8b`：已在 `ComposerTaskLinkTests` 补充直接断言并通过 |
| `S3` | SUGGESTION | `src/IM/frontend/src/features/chat/components/composer-mentions.ts` | `matchMentionTrigger` 补全 `label`/`url`/`end - start === label.length` 不变量校验 | Closed | `bf0b08d8b`：补全校验且保持与 `composer-task-links.ts` 无循环依赖 |
| `v2-W1` | WARNING | `src/IM/ios/NanoIM/UI/MarkdownView.swift` | `TaskTagUITextView.apply` 仅按纯文本长度/字符去重，相同标题切换到不同任务 URL 时可能跳过刷新 | Closed | `d972c4845`：改为直接比较 `lastAttributed == attributed && lastBaseFont == baseFont`，`MarkdownContentTests` 新增同标题跨 URL 刷新回归用例并通过 |
| `v2-W2` | WARNING | `src/IM/ios/NanoIM/UI/MarkdownView.swift` | 含任务标签的段落中混排 `InlineCode` 时缺少 `.code` intent，导致 `TaskTagUITextView` 丢失等宽代码字体 | Closed | `d972c4845`：`MarkdownContent.inline` 为 `InlineCode` 显式写入 `inlinePresentationIntent = .code`，`MarkdownContentTests` 校验 `.traitMonoSpace` 通过 |
| `v2-S1` | SUGGESTION | `src/IM/ios/NanoIM/UI/MarkdownView.swift` | 标题与表格表头/单元格内含任务标签时应透传显式 `UIFont` | Closed | `d972c4845`：通过 `renderPieces`/`renderTextPiece` 透传显式 `uiFont` |
| `v2-S2` | SUGGESTION | `src/IM/ios/NanoIM/UI/MarkdownView.swift`、`ConversationView.swift` | 系统深浅色切换时应刷新 `CAShapeLayer` 任务标签胶囊色与图标着色 | Closed | `d972c4845`：为 `TaskTagUITextView` 与 `PasteTextView` 注册 `registerForTraitChanges([UITraitUserInterfaceStyle.self])` |
| `v2-S3` | SUGGESTION | `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift` | `decodeStoredDraft` 应对带首尾空格的持久化标题做 trim 并忽略纯空白标题 | Closed | `d972c4845`：统一 trim 为 `cleanTitle` 并将纯空白保留为普通文本，`ComposerTaskLinkTests` 补测通过 |
| `v2-S4` | SUGGESTION | `src/IM/frontend/src/styles/global.css` | 已发送任务标签的 `.im-task-inline-tag-prefix` 建议补 `user-select: none` 配合 `data-clipboard-exclude` | Closed | `d972c4845`：补充 `-webkit-user-select: none; user-select: none;` |

## 自动化验证与流程收口

- **Web 单元测试与构建**：`composer-task-links.test.tsx`、`message-pane.test.tsx`（`134/134` 通过）及 `composer-mentions.test.tsx`、`thread-column.test.tsx`、`optimistic-send-recovery.test.tsx`、`task-panorama.test.tsx`、`conversation-tasks-panel.test.tsx`、`task-thread-affinity.test.tsx` 均通过；`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过。
- **iOS 全量单元测试与真机模拟器 UI 验收**：`./src/IM/ios/scripts/build.sh unit-test` 在 `d972c4845` 上全量通过（96 项 Swift Testing + XCTest + IM listener program tests）；`ComposerTaskLinksUITests` 在独立模拟器连接隔离服务实测通过（任务引用进入聊天呈行内任务标签、点击回看任务保留草稿、一次退格整体删除、混排发送与发出气泡行内任务标签渲染）。
- **验证资源回收**：v1 隔离环境（`/tmp/nano-e2e-feat-996`）与专用模拟器（`92A3A833-1706-437A-92B4-F8A339205D3A`）及 v2 隔离环境（`/tmp/nano-e2e-feat-996-v2`）与专用模拟器 `NanoIM-feat-996-v2`（`AF80E9F8-AAA8-446D-96AF-BADC0DFF2C94`）和派生目录 `/tmp/nano-ios-build-feat-996-v2` 均已停止、删除并核实清理。
- **归档状态**：三份 delta-spec 已同步合并回 `docs/specs/im/`，本 change unit 保持归档于 `docs/changes/archive/feat-996-composer-task-links/`。
