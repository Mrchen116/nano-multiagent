# bugfix-911-in-app-im-links: Review

## 范围与版本

- 本次问题与需求/设计位置：`incident.md`、`design.md`（Gate 2 Round 3 `Approved`）、`specs/im/{web-chat-ux,desktop-client,ios-client}.md`
- 实际 `executed_base` / `validated_at`：`266c2f1e45938c9aa249788d5e20529f2659127a` / `5a89aaed3cf8a8be4826e49cd65b1a5816e15ea2`（`pre_fix_head`: `191a22f0e32995535b8830edd510a2f1752c7230`）
- 最终 `effective_base` / `effective_through` 与保留依据：`266c2f1e45938c9aa249788d5e20529f2659127a` / `5a89aaed3cf8a8be4826e49cd65b1a5816e15ea2`（最终归并 canonical specs 与归档仅涉及文档收尾，代码与运行逻辑相对 `5a89aaed3` 零变化，全部审查结论完整保留）
- 整体结论：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 + M2 全量代码正确性、跨端路由白名单、安全/跨服隔离、受保护媒体 loopback 归一化、只读缓存订阅、人类消息与交互卡片、iOS 弹窗协同与权限回退 | `change-code-review`（独立审查者 `6d05d80a-2d08-4396-b8a0-544115300ea1`，Round 1 `full` -> Round 2 `closure`） | `pass` | `git diff 266c2f1e4..5a89aaed3` 全量核对；`npm run check:interactive-assets` 0 漂移；定向 Vitest 8 文件 200/200 通过（含 `darwin-arm64` / `win32-x64`、人类消息、任务/Work 尾部标点、交互卡片与受保护媒体失效监听）；全量前端套件 176/176 文件 1635/1635 通过；`npm run build` 与 `npm run build:ios-ui` 通过；iOS Simulator `xcodebuild test` 36/36 通过（`InAppIMLinkTests` 6 + `InteractiveRuntimeTests` 21 + `MarkdownContentTests` 9）。 |
| Desktop（macOS / Windows）与 Web 端内链接视觉呈现（Agent 与人类气泡、1440px 与 390px、中英文标签、截断、行内换行与外链辨识度） | `frontend-experience-review`（独立审查者 `7a8cf0a2-d2fd-4665-9b3f-2e05677c11ab`，Round 1 `full` -> Round 2 `closure`） | `pass` | 在活栈 `http://127.0.0.1:51694`（确认加载 `5a89aaed3` 构建的 `index-CnS07Kfo.css`）实测并检视多组 Playwright 截图与计算样式：站内裸链接以带图标轻量蓝色芯片呈现、长名优雅省略、无多余 `↗`；具名站内链接无 `↗`；人类气泡外链与长裸外链呈蓝色下划线且在 390px 窄屏自然行内换行，`docOverflowX: 0`。 |
| Desktop（macOS / Windows）、Web 与 iOS 站内导航、草稿/来源返回、复制保真、外链/跨服/非应用路径隔离完整旅程 | `product-journey-review`（独立审查者 `7a8cf0a2-d2fd-4665-9b3f-2e05677c11ab`，Round 1 `full` -> Round 2 `closure`） | `pass` | Playwright 实测 Desktop（`darwin-arm64` `zh` 与 `win32-x64` `en`）与 Web：点击会话/设置/节点/来源定位链接均走 SPA 无重载且 `externalOpens: []`，保留未发送草稿与「← 返回刚才的聊天」导航条；悬停 `title`、DOM `href` 与整条消息复制按钮均保留真实 `https://im.nanoim.win/...`（零 `127.0.0.1` 泄露）；外链、跨服与 Desktop 相对 `/about` 严格走 `/desktop/v1/open-external`（`/about` 重写为 `https://im.nanoim.win/about`）。iOS 端在 `5a89aaed3` 上复跑 Simulator `xcodebuild test` 36/36 全绿；按 `design.md` Runbook 显式边界声明：本机无头审查环境未执行 iOS Simulator 手工点击/画面走查。 |
| `specs/im/web-chat-ux.md` 契约增量校对 | `change-code-review`（独立审查者 `6d05d80a-2d08-4396-b8a0-544115300ea1`，Round 1 + Round 2） | `aligned` | `MODIFIED Requirement` 精确锚定 `docs/specs/im/web-chat-ux.md` 既有条款，保留全部 5 个既有 Scenario 并新增裸站内链接友好呈现与复制保真保证。 |
| `specs/im/desktop-client.md` 契约增量校对 | `change-code-review`（独立审查者 `6d05d80a-2d08-4396-b8a0-544115300ea1`，Round 1 + Round 2） | `aligned` | `ADDED Requirement` 完整补充 macOS/Windows Desktop 站内导航、友好标签、真实域名保真与受保护资源/外链/相对非应用路径隔离，不覆盖既有 6 个 Scenario。 |
| `specs/im/ios-client.md` 契约增量校对 | `change-code-review`（独立审查者 `6d05d80a-2d08-4396-b8a0-544115300ea1`，Round 1 + Round 2） | `aligned` | `ADDED Requirement` 完整覆盖 iOS 裸 URL（含中文标点与引号）、裸受保护附件、全原生路由与权限回退、跨子视图局部弹窗收起、卡片相对路径及外链安全降级。 |

## Findings 与关闭

1. **`G1-F1`（medium / confirmed）**：`src/IM/ios/NanoIM/App/InAppIMLink.swift:318-326` 的 `candidateRegex` 与 `trailingAlwaysStrip` 未排除中文汉字（`\u4E00-\u9FFF`）与中文弯引号（`“”‘’`），在 iOS 17+ `URL(string:)` 自动编码下会吞入后续汉字或右引号。
   - **Resolution**：在 `5a89aaed3` 扩展 `candidateRegex` 排除 `\u2018\u2019\u201C\u201D\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF` 并补全 `trailingAlwaysStrip`（同步更新前端 `in-app-im-link.ts`），在 `InAppIMLinkTests.swift` 新增 `详情见“https://im.nanoim.win/chat/c_a3lezz”` 与 `点击https://im.nanoim.win/chat/c_a3lezz看看` 回归用例。
   - **独立关闭依据**：G1 Round 2 审查者核实 diff 与 iOS Simulator `xcodebuild test` 36/36 通过，状态 `closed`。
2. **`G1-F2`（medium / confirmed）**：`src/IM/frontend/src/features/tasks/task-detail-drawer.tsx:401,417` 与 `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx:746` 仅传 `remarkPlugins={[remarkGfm]}`，缺少 `remarkStripBareUrlTrailingPunctuation`。
   - **Resolution**：在 `5a89aaed3` 两处接入 `remarkStripBareUrlTrailingPunctuation`，并在 `in-app-im-link-integration.test.tsx` 补齐任务/Work Markdown 尾部中文标点与弯引号回归单测。
   - **独立关闭依据**：G1 Round 2 审查者核实 diff 与 Vitest 200/200 通过，状态 `closed`。
3. **`G2-F1`（blocking / confirmed）**：`src/IM/frontend/src/styles/global.css:2554-2568` 将非芯片链接样式限定在 `.im-md a`，导致人类消息气泡（`.chat-bubble-content`）中的外链/跨服裸 URL 继承正文棕褐色且无下划线，同时 `.im-md-link--external` 的 `display: inline-flex` 导致 390px 窄屏长裸外链提前折行留白。
   - **Resolution**：在 `5a89aaed3` 将 `.im-md a` / `:hover` 扩展为 `.im-md a, a.im-md-link` / `:hover`，并将 `display: inline-flex` 限定在 `.im-md-link--external:has(.im-md-link-indicator)`，重建 `dist/`（`index-CnS07Kfo.css`）。
   - **独立关闭依据**：G2 Round 2 审查者在活栈 `http://127.0.0.1:51694` 复测计算样式与 1440px/390px Desktop/Web 截图全部达标，状态 `closed`。

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：完整覆盖 Web / 移动 Web、Desktop（macOS `darwin-arm64` & Windows `win32-x64`）与 iOS 原生端全部验收场景、18 路由中英文映射表与安全隔离边界。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已将 `specs/im/web-chat-ux.md`、`specs/im/desktop-client.md`、`specs/im/ios-client.md` 归并入 `docs/specs/im/` 并同步更新 `docs/specs/im/spec.md` 索引与 Requirement 计数（Desktop Client 8→9，iOS Client 31→32）。
- 版本变化后保留 / 补验的判断与依据：所有代码改动在 `5a89aaed3` 经 G1 与 G2 Round 2 独立复验 `Approved`；随后归并 canonical specs 与归档为纯文档收尾，代码零改动，结论全部保留。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已执行 `./scripts/e2e-down.sh` 停止隔离栈（IM `51694` + Gateway）并清理临时 sqlite shm/wal 文件，验证无残余进程；开发 worktree `.worktrees/bugfix-911-in-app-im-links` 按 PR 保留规则留待合入后清理。
- 交付范围与剩余事项：归档至 `docs/changes/archive/bugfix-911-in-app-im-links/`，推送分支 `unit/bugfix-911-in-app-im-links` 并创建目标 `develop` 的 PR；待人工评审与 CI 绿灯后合并。
