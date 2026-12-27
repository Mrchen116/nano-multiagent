# bugfix-1155: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（`bugfix-1155-in-app-notice-links`，Bugfix lite）
- 实际 `executed_base` / `validated_at`：`42850c91e5794c2fa65b6668e4566eb63d4249be` / `a84548258d8398b29ea3f0ee526ff863d3019197`（首轮审查 `a9958e6c1f24797ac79525f7379f4044f447a455`，修复 `F-01` 后于 `a84548258d8398b29ea3f0ee526ff863d3019197` 复核关闭）
- 最终 `effective_base` / `effective_through` 与保留依据：`42850c91e5794c2fa65b6668e4566eb63d4249be` / `a84548258d8398b29ea3f0ee526ff863d3019197`（归档提交仅移动 unit 文档与落盘本评审报告，未改动代码与测试）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1) 服务端契约/提醒、Web/Desktop 路由与预览、iOS 通用系统消息与确认卡正确性、安全边界及 Potato Engineering 护栏与 CI 接线 | `change-code-review` · 独立审查者（subagent `b2c477de`）· 独立审查 + `F-01` 复核关闭 | pass | 复核 `42850c91e..a84548258` 全量 diff；`tsc`、`check:client-contracts`、`inventory:contracts`、`docs-check`、`check_source_size.py` 均通过；后端 7/7、Web 44/44、iOS HTTP 投影与 `InAppIMLinkTests` 9/9 通过；3 项反向挑战验证通过；`F-01` 已修复并独立探针验证闭合。 |
| 2) 受影响关键旅程保持校验（`people`、`settings`） | `change-code-review` · 独立审查者（subagent `b2c477de`）· 独立核验 | retained | `im-chat-http.ts` 仅增 4 个可选 `event_source_alert` 字段、`web-im-and-agents.md` 仅改单行链接格式，未改动 `people` 与 `settings` 页面逻辑或接口；实跑 `people-directory-page.test.tsx` 7/7、`agent-edit.test.tsx` 与 iOS `AgentContractsTests` 27/27 通过。 |
| 3) 随包内置 Skill（`nano-computer-use`、`nanoassistant-docs`）与 CLI 提示文案准确性 | `agent-context-review` · 独立审查者（subagent `b2c477de`）· 静态渲染文本审查（纯链接格式改动，不涉及工具语义或决策逻辑变更） | pass | 通读 4 份 Skill 文件与 `browser.ts`/`browser-connection.ts` 变更；`/settings/nodes?pair_browser=1`、`/settings/remote-access`、`/settings/agents/<agent_id>?view=channels` 与当前产品路由和 `in-app-im-link.ts` / `InAppIMLink.swift` 一致，无冗余或语义漂移。 |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | `im-chat-http.ts` 仅导出 `chatSystemNoticeSchema` 并为系统提醒新增 4 个可选 `event_source_alert` 字段，未改动通讯录契约与 `PeopleDirectoryPage`；仅在 `in-app-im-link.ts` 补齐 `/people/:userId` 站内路由白名单，已复跑 `people-directory-page.test.tsx` 7/7 通过。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | `im-chat-http.ts` 仅新增可选 `event_source_alert` 字段，未改动 `PeopleView.swift`、`PeopleAPI.swift`、`PersonProfileView.swift` 或 `AgentsView.swift`；`NativeHTTPValidation.js` 已重生成并通过 `native-http-projections.ts` 与 `check-http-transports.py`。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 触发来源仅为 `web-im-and-agents.md` 第 13 行的单行站内链接格式调整，未修改任何 Agent/PA 设置契约、API 或 `agent-detail-page.tsx` / `personal-agent-settings.tsx` 逻辑，已复核 `agent-edit.test.tsx` 通过。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 触发来源仅为 `web-im-and-agents.md` 的纯链接格式调整，未修改 `AgentConfigView.swift` / `AgentModels.swift` 或设置类 HTTP 契约，iOS 模拟器 `AgentContractsTests` 27/27 通过。 |

## Findings 与关闭

- **`F-01`（Medium · CONFIRMED · 已关闭）**：
  - **位置**：`src/IM/frontend/src/features/navigation/in-app-im-link.ts:577`、`src/IM/ios/NanoIM/App/InAppIMLink.swift:323`
  - **问题**：`unwrapPreviewMarkdownLinks` 的截断尾链正则原为 `\[([^\]]+)\]\(([^\n]*)$`（未排除 `)`），导致闭合但未命中路由或含空格的链接（如 `参考 [坏路径](/settings/invalid/deep/path) 说明`、`链接 [含空格](https://example.com/a b) 后面还有正文`）会跨过 `)` 吞掉同行后续文字。
  - **Resolution**：在提交 `a84548258d8398b29ea3f0ee526ff863d3019197` 中将双端截断尾链正则收紧为 `[^)\n]*$`，并在 `in-app-im-link.test.ts` 与 `InAppIMLinkTests.swift` 补充回归断言。
  - **独立关闭依据**：独立审查者在 `a84548258` 上复跑 `tsc --noEmit`、前端 44/44 单测及 8 组边界探针全部通过，确认无存活 findings。

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：事件源异常提醒站内链接、契约类型收紧、Web/Desktop 路由白名单与同步合同测试、双端预览统一解包、iOS 默认可点击系统消息与确认卡跳转、Skill/工具链接格式均已覆盖。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：无 canonical spec 变更（`docs/specs/im/agents-nodes.md` 已规定事件源异常提醒附直达事件源页签入口）。
- 版本变化后保留 / 补验的判断与依据：`a9958e6c1..a84548258` 仅修改 `in-app-im-link.ts`、`InAppIMLink.swift` 及对应单测关闭 `F-01`，其余后端、契约与 Skill 审查判断保留有效；归档提交仅移动 unit 文档与写入本报告，不改变受审代码。
- 关键旅程录屏（适用时）：不适用；已在本地隔离 IM + 真实浏览器实测并截图留证（聊天时间线「事件源设置页」渲染为应用内 `<a href="/settings/agents/nano-manager?view=events">`、点击原地 SPA 跳至 Automation → Event sources 页签展示异常事件源，侧栏摘要无源码泄露）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：临时 iOS 构建目录 `/tmp/nano-ios-bugfix-1155` 与 `/tmp/nano-ios-bugfix-1155-r2`、本地视觉验证隔离 IM 进程及临时数据目录均已停止并删除；开发 worktree `/Users/czj/Repos/nano-multiagent-worktrees/bugfix-1155-in-app-notice-links` 按流程保留供审查与 CI 跟进，PR 合入后清理。
- 交付范围与剩余事项：已完成实施、全端测试、反向挑战、独立审查、真实浏览器截图实测与 unit 归档，推送分支 `unit/bugfix-1155-in-app-notice-links` 并向 `develop` 提交 PR 等待远端 CI 与人工审阅合并。
