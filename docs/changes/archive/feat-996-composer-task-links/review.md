# Gate 4 Review — `feat-996-composer-task-links`

## 范围与版本

- **Change Unit**: `feat-996-composer-task-links`
- **Branch**: `unit/feat-996-composer-task-links`
- **Base Ref**: `origin/develop` (`502acbe2283e4d49815889fcb2822a9099500369`)
- **Reviewed HEAD**: `bf0b08d8b9c5eedf7c58a86d85104ac72037b374`
- **validated_at**: `bf0b08d8b9c5eedf7c58a86d85104ac72037b374`
- **整体结论**: `Approved`
- **开放问题**: 无

## 审查结果

| 能力 | 结果 | 验证版本 | 关键证据与结论 |
|---|---|---|---|
| `change-code-review` | `pass` | `bf0b08d8b9c5eedf7c58a86d85104ac72037b374` | 独立评审两轮闭环（Round 1 `0ce9bdb6d` 发现 1 WARNING `W1` 与 3 SUGGESTION `S1`–`S3`；Round 2 `bf0b08d8b` 核验全部关闭，`0 CRITICAL / 0 WARNING`，`Approved`）。Web/Desktop 与原生 iOS 实现、human 气泡 Markdown 任务链接渲染、UTF-16 区间引擎、单趟线协议序列化、草稿持久与退出清理及三份 delta-spec 完全一致，`git diff --check` 零告警。 |
| `frontend-experience-review` | `pass` | `0ce9bdb6d`（纯视觉/布局在 `bf0b08d8b` 未变更） | 独立评审检查 Web Desktop `1440×900`（`01`–`05`）、Web Mobile `390×844`（`06`）与原生 iOS Simulator iPhone 17 Pro iOS 26.4（`07`–`11`）全部实拍截图：输入框内任务标题与发出后气泡视觉一致、无原始 Markdown/URL、无多余引用栏/卡片/`×`、换行对齐自然、邻接文字无色溢、移动端零横向溢出（`390/390`），`0 CRITICAL / 0 WARNING`。 |
| `product-journey-review` | `pass` | `0ce9bdb6d`（交互旅程在 `bf0b08d8b` 仅增强前置重字符编辑兼容，测试回归通过） | 独立评审在隔离 `--profile daily` 环境（`http://127.0.0.1:63114`）实测 Desktop `1440×900` 与 Mobile `390×844` 共 22/22 断言全部通过（0 console/page errors）：任务详情「去聊天讨论」→ 输入框可点击标题 → 悬停手型/点击跳转任务且保留草稿 → 点击空白聚焦不误跳 → 混排编辑/跨会话摘要/刷新恢复 → 光标紧随按一次退格整体删除且保留邻接文字 → 发送后黄色人类气泡正确渲染可点击链接并支持回跳 → 群聊任务标题含 `@` 不误弹提及且发送后不被误转；原生 iOS 端对端实机模拟器 `ComposerTaskLinksUITests` 同路径实测通过。 |
| Delta-Spec 对齐 | `pass` | `bf0b08d8b9c5eedf7c58a86d85104ac72037b374` | `specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`specs/im/task-graphs.md` 已核对并合入 `docs/specs/im/` 对应规范。 |

## Findings 与问题闭环

| ID | 级别 | 位置 | 摘要 | 状态 | 关闭版本与验证 |
|---|---|---|---|---|---|
| `W1` | WARNING | `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`、`ConversationView.swift` | iOS `ComposerTaskLink.reconcile` 缺少基于 `nextCursor` 的 `prefixCap`，在任务链接最前插入或删除与其首字相同的字符时可能误丢任务链接 | Closed | `bf0b08d8b`：增加 `nextCursor: Int? = nil` 与 `prefixCap`，`ConversationView.swift` 传入 `textView.selectedRange.location`，`ComposerTaskLinkTests` 覆盖 Repro A/B 并全量通过 |
| `S1` | SUGGESTION | `message-pane.tsx`、`ComposerTaskLink.swift` | 同行未闭合 `[` 紧邻有效 Markdown 链接时，标签扫描器应拒绝未转义 `[` | Closed | `bf0b08d8b`：双端扫描器拒绝未转义 `[`（保留 `\[`），双端单测覆盖 `[note [内层任务](...)` |
| `S2` | SUGGESTION | `src/IM/ios/Tests/ComposerTaskLinkTests.swift` | 直接单测 `ComposerTaskLink.removeTrailingAppended`（独立与已有草稿前置两种场景） | Closed | `bf0b08d8b`：已在 `ComposerTaskLinkTests` 补充直接断言并通过 |
| `S3` | SUGGESTION | `src/IM/frontend/src/features/chat/components/composer-mentions.ts` | `matchMentionTrigger` 补全 `label`/`url`/`end - start === label.length` 不变量校验 | Closed | `bf0b08d8b`：补全校验且保持与 `composer-task-links.ts` 无循环依赖 |

## 自动化验证与流程收口

- **Web 单元测试与构建**：`composer-task-links.test.tsx`、`composer-mentions.test.tsx`、`message-pane.test.tsx`、`thread-column.test.tsx`、`optimistic-send-recovery.test.tsx`（5 文件 `162/162` 通过），`task-panorama.test.tsx`、`conversation-tasks-panel.test.tsx`、`task-thread-affinity.test.tsx` 均通过；`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过。
- **iOS 全量单元测试与真机模拟器 UI 验收**：`./src/IM/ios/scripts/build.sh unit-test` 全量通过（96 项 Swift Testing + XCTest + IM listener program tests）；`ComposerTaskLinksUITests` 在独立模拟器连接隔离服务实测通过（任务引用进入聊天、点击回看任务保留草稿、一次退格整体删除、混排发送与发出气泡渲染）。
- **验证资源回收**：隔离 `--profile daily` 环境（`/tmp/nano-e2e-feat-996`）已通过 `./scripts/e2e-down.sh` 停止并清理；专用 iOS 模拟器 `NanoIM-feat-996`（`92A3A833-1706-437A-92B4-F8A339205D3A`）与派生目录 `/tmp/nano-ios-build-feat-996` 已删除并核实清理。
- **归档状态**：三份 delta-spec 已合并回 `docs/specs/im/`，本 change unit 将归档至 `docs/changes/archive/feat-996-composer-task-links/`。
