# bugfix-875: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（快修事后补齐 unit；`no spec delta`，无独立 `design.md`）
- 实际 `executed_base` / `validated_at`：`64bb06a24`（`origin/develop`） / `17a9809b8` + 本轮前端视觉与文档补修
- 最终 `effective_base` / `effective_through` 与保留依据：`64bb06a24`..本分支最新提交；核心后端/契约/iOS 代码未在 `17a9809b8` 后变动，保留既有独立代码审查、后端 123 项测试与 iOS 模拟器 `XCTest` 证据，并对本轮仅涉及 Web 失效态卡片样式与 `question` 回退的增量改动完成重新构建、Web 单测及真实浏览器复拍核验。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 跨包契约、触发器边界、Web/iOS 状态合并与生成物正确性 | 代码与契约审查 · 独立子代理（`635e56a8`）· 独立审查 + 复审 | pass | 核对 `fullPermission`、`schema.sql` 触发器、`chat-stream-reducer.ts`、`NativeHTTPValidation.js` 与 `ChatStateTests.swift`；初审 5 项（1 P0 / 2 P1 / 2 P2）全部闭环复审 `findings: []`。 |
| 停用带未决审批 Agent 不唤醒 PA 且历史 `invalidated` / `reason: null` 消息不触发 Node `1011` 循环 | 真实跨进程产品旅程（`product-journey-review` 维度）· 主会话 · 隔离栈实测 | pass | 使用 `scripts/e2e-up.sh --profile daily` 起真实 IM + Node + PA 隔离栈：真实 `PUT /im/v1/agents/daily-engineering/lifecycle` 停用后 `pa_source_events` 保持 0 条；再向 `pa_source_events` 注入指向 `invalidated`（与同会话 `reason: null` 并存）消息的遗留记录，真实 Node/PA 经 WebSocket 完成 `pa.observations.read` 并标记 `state='processed'`、写入 `pa_source_reads`，节点保持 `online`、`last_error: null`，`.im.log` 与 `gateway.log` 均零 `1011` / `invalid IM receipt` / `GatewayReplyError` / `ZodError`。 |
| Web 失效态卡片自明性、视觉层次、WebSocket 实时切换与响应式排版 | Web 前端体验自检（`frontend-experience-review` 维度）· 主会话 · 真实 Chromium 实测与截图 | pass（待用户目视终审） | 以 `nano`/`nano1234` 登录真实隔离栈 `http://127.0.0.1:58386/chat/c_znun3y`，实测 1280×900 与 390×844 宽度：停用前 3 个操作按钮可交互，真实停用后无需刷新经 WebSocket `message.completed` 即时切换为只读失效态（0 按钮），刷新后保持一致。首轮截图抓出 3 处视觉/信息缺口并当场修复复拍通过；无独立前端体验子代理复审，截图已交用户亲自确认。 |
| iOS 契约校验与模型解码 | 原生契约与模拟器单测 · 主会话 · 自动化验证 | pass（UI 排版未实测） | `src/IM/ios/scripts/tests/native-http-projections.ts` 及 iOS 模拟器 `ChatStateTests/testInvalidatedPermissionRequestDecodesReasonAndPassesNativeHTTPValidation`（实测 `IMNativeValidator.shared.accepts` 校验 `invalidated` 与 `submitted + reason: null`）通过。限制：未启动 iOS 模拟器 App 页面目视 `ChatPermissionCard` 排版，不宣称 iOS 界面体验 pass。 |

## Findings 与关闭

1. **`F1`（P0 · 独立代码审查 · CLOSED）**：`packages/product-contracts/src/im-chat-http.ts` 原 `reason: string.optional()` 会拒绝常规审批落盘的 `reason: null`。已改为 `reason: text`（`string.nullish()`），同步更新 `chat.ts` 与 `NativeHTTPValidation.js`，并在 `agent-lifecycle.test.ts` 与 `ChatStateTests.swift` 补齐 `reason: null` 实测；独立复审关闭。
2. **`F2`（P1 · 独立代码审查 · CLOSED）**：`global.css` 中 `.chat-permission-hint--invalidated` 原位于 `.chat-permission-hint` 之前被级联覆盖。已后移并提升选择器优先级；独立复审关闭。
3. **`F3`（P1 · 独立代码审查 · CLOSED）**：`ChatStateTests.swift` 初版未直接调用 `IMNativeValidator.shared.accepts`。已补齐断言并在 iOS 模拟器跑通；独立复审关闭。
4. **`F4`（P2 · 独立代码审查 · CLOSED）**：`chat-stream-reducer.ts` 中 `permission.submitted` 原可能覆盖 `invalidated`。已增加 `prior.status === "invalidated"` 保护与回归单测；独立复审关闭。
5. **`F5`（P2 · 独立代码审查 · CLOSED）**：`agent-lifecycle.test.ts` 补齐 `collaboration_scope_restricted` 触发器排除与真实审批 `reason: null` 回归；独立复审关闭。
6. **`F6`（P1 · 真实浏览器视觉自检 · CLOSED）**：`.chat-permission-card--invalidated` 原沿用半透明深灰底 + `opacity: 0.85`，在浅色聊天气泡上浑浊且失效文案对比度不足。已改为符合 Crewden 浅色表面的白底虚线中性卡（`var(--im-surface)` + `1px dashed var(--im-border-strong)` + `var(--im-text-muted)`）并支持表头 `flex-wrap`，复拍桌面与 390px 移动宽度清晰可读。
7. **`F7`（P1 · 真实浏览器视觉自检 · CLOSED）**：`permission-card.tsx` 失效态原仅读 `tool_input.description`，缺少 `description` 字段时不显示原审批问题。已增加 `?? request.question` 回退并补齐 `permission-card.test.tsx` 单测，复拍确认问题文案正常显示。
8. **`F8`（P1 · 真实浏览器视觉自检 · CLOSED）**：`global.css` 下方 `.chat-permission-desc` 自带深黑底色与琥珀色左边框，将白底失效卡内的说明压成黑条。已将 `.chat-permission-card--invalidated` 规则整体移至 `.chat-permission-desc` 之后并清空背景与左边框，复拍确认恢复整洁白底文本。
9. **`F9`（用户目视截图反馈 · CLOSED）**：聊天底部停用提示条原文案“不处理新消息 / 消息会保留，但该 Agent 不会处理。”重复说明后果却未明示已停用原因。已同步在 Web `agent-lifecycle.tsx`（含 `agent-lifecycle.test.tsx`）与 iOS `AgentLifecycleView.swift` 更新为「`{name} · 已停用` / `新消息会保留，但该 Agent 不会处理。`」（英文 `Disabled` / `New messages are kept, but this Agent will not process them.`），并完成 Web 单测与 iOS 编译验证。

## 自动化验证证据

| 检查项 | 命令 | 结果 |
|---|---|---|
| 契约生成与校验 | `pnpm --filter @nano/product-contracts build && pnpm exec tsx scripts/generate-client-contracts.ts && pnpm run check:client-contracts` | 通过 |
| 全仓构建与类型检查 | `pnpm build && pnpm typecheck && pnpm inventory:contracts && pnpm check:ios-runtime` | 通过 |
| 服务端与共享契约测试 | `pnpm exec vitest run packages/product-contracts/tests/ apps/im-server/tests/agent-lifecycle.test.ts apps/im-server/tests/collaboration-scope.test.ts apps/im-server/tests/personal-agent*.test.ts apps/im-server/tests/threads.test.ts apps/im-server/tests/messaging.test.ts apps/im-server/tests/gateway-request-inventory.test.ts` | 21 files / 123 tests 通过 |
| Web 前端测试与类型检查 | `cd src/IM/frontend && npx vitest run src/features/chat/components/permission-card.test.tsx src/features/chat/chat-stream-reducer.test.ts src/features/chat/chat-workspace.integration.test.tsx && npx tsc --noEmit` | 3 files / 141 tests 通过 |
| iOS 契约投影与模拟器单测 | `pnpm exec tsx src/IM/ios/scripts/tests/native-http-projections.ts` + `xcodebuild ... -only-testing:NanoIMTests/ChatStateTests/testInvalidatedPermissionRequestDecodesReasonAndPassesNativeHTTPValidation test` | 通过 |
| 依赖边界、文档与 PR 门禁 | `pytest tests/contract/test_runtime_dependency_contract.py -q`、`./scripts/docs-check`、`scripts/check_change_unit_archived.py`、`scripts/check_platform_parity.py`、`git diff --check` | 全部通过 |

## 流程收口

- 重要目标和关键设计覆盖：已覆盖 `1011` 契约修复、PA 清理事件过滤、Web 实时/历史只读失效态与 iOS 原生契约及只读卡片实现。
- 开放问题 / pending / inconclusive：iOS 模拟器 App 真实界面排版未目视（仅自动化契约与解码通过）；真实 Web 截图已交付用户做最终视觉确认。
- 最终 delta 校对：`no spec delta`（见 [fix.md](fix.md)）。
- 版本变化后保留 / 补验的判断与依据：本轮追加改动仅触及 `permission-card.tsx`、`global.css`、`permission-card.test.tsx` 与归档文档，已重跑 Web 全部相关单测、`tsc --noEmit`、真实浏览器复拍与文档/一致性门禁；后端与 iOS 验证证据继续有效。
- 测试资源回收结果：已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-bugfix875.6EvGAp`，核实 `.im.pid` / `.gateway.pid` 清除、端口 `58386` 无监听、临时目录 `/tmp/nano-e2e-bugfix875.6EvGAp` 及 worktree 内本地构建目录 `src/IM/frontend/dist` 均已删除；无残留进程或临时环境。
- 交付范围与剩余事项：已推送至 PR #651（目标分支 `develop`），未执行合并或生产部署；开发 worktree `.worktrees/bugfix-875-invalidated-permission` 按仓库规范保留至 PR 合入后清理。
