# bugfix-1155: 修复事件源异常提醒与站内链接全端跳转并建立防回归护栏

## Relations

- Related: `feat-828`（引入事件源主动异常提醒与确认卡）、`bugfix-911`（统一站内 IM 链接路由与友好文案）

Platform-Parity-Exempt: Desktop (macOS / Windows) 通过主窗口 WebView 共享 `src/IM/frontend/src/`，无须修改 `apps/desktop/` 原生宿主；Web 与 iOS 原生代码均在本单同步修复并补充自动化护栏。

## 原始报告

- 用户原话 1（附 Crewden Desktop 聊天窗口截图，蓝色箭头指向系统提示末尾的 `/settings/agents/nano-manager?view=events`）：
  > 这个不应该是跳转的链接吗，现在压根没法按，体验很差
- 截图内容（与「禅」私聊时间线底部系统提醒）：
  > 外部事件源「Nano 仓库新增 GitHub Issue」运行异常（gh exited with code 1: Post "https://api.github.com/graphql": EOF）。请前往事件源设置页检查或重试：/settings/agents/nano-manager?view=events
  其中报错内的 `https://api.github.com/graphql` 渲染为可点击蓝链，真正需要跳转的 `/settings/agents/nano-manager?view=events` 却是不可点击的纯文本。

## 澄清

- 用户答复 1（引用「历史已存提醒兼容（含截图里这条）」）：
  > 不用管，还没上线。其他亮点没问题。然后，举一反三，还有类似的问题吗
- 用户答复 2（确认全仓排查发现的 4 类同类问题后）：
  > `/potato-engineering` 一次修干净。另外，是不是可以通过测试或者架构，保证啊。以后新增还会不会漏。觉得要根本的解决

## 现象 / 复现

1. **事件源异常提醒链接不可点击**：当节点上报外部事件源进入 `auth_expired` 或运行异常时，IM 服务端向所有者私聊发送 `event_source_alert` 系统提醒，正文末尾直接拼接裸相对路径 `/settings/agents/<agent_id>?view=events`。Web / Desktop 的 `MarkdownContent` 仅自动识别 `http(s)://`，不把裸相对路径转成链接；iOS 的通用系统消息渲染分支则直接用纯 `Text(...)`，完全不解析任何链接。
2. **侧栏 / 话题摘要会漏出站内相对 Markdown 链接源码**：Web `plainPreviewText` 与 iOS `ChatText.plainPreview` 的正则均写死只解包 `/tasks/` 和 `https?://`。任何含 `[事件源设置页](/settings/agents/...)` 或 `[查看原消息](/chat/...)` 的消息/系统通知在会话列表预览中会露出原始 `[label](/settings/...)` 语法。
3. **新增主应用页面漏出站内路由白名单**：`router.tsx` 后续新增的 `/people/:userId`、`/settings/usage`、`/settings/remote-access` 未同步登记到 `in-app-im-link.ts` 的 `matchMainAppPath`，导致 Desktop 点击时误判为外链甩给系统浏览器，Web 端新开标签页且无法生成友好链接标签。
4. **iOS 通用系统消息缺默认链接解析，且事件源确认卡漏跳转入口**：`ChatMessageView.swift` 仅对 `task_graph` 解析 Markdown 链接，其余 `isSystemMessage` 一律按纯文本渲染；`ChatEventSourceProposalCard` 在 `confirmed` 状态未像 Web 端那样提供直达该 Agent「事件源」页签的跳转入口。
5. **工具错误提示与随包 Skill 直接输出裸站内路径**：`packages/cli-runtime/src/computer/browser.ts`、`browser-connection.ts` 与 `nano-computer-use` / `nanoassistant-docs` 中多处写的是裸 `(/settings/nodes?pair_browser=1)`、`/settings/remote-access`、`/settings/agents/<agent_id>`，Agent 直接复述给用户时同样不可点击。

## 根因

- **功能原始意图与不变量**：
  - `feat-828`（`docs/specs/im/agents-nodes.md`）明确要求事件源授权失效或持续异常时，IM 服务端向所有者 1:1 私聊发送去重系统提醒并**附直达该 Agent「事件源」页签入口**，不得泄露凭据或重复刷屏。
  - `bugfix-911`（`docs/changes/archive/bugfix-911-in-app-im-links/`）确立了站内链接统一路由与友好标签策略：同 IM 主应用路由在 Web/Desktop 走 SPA 跳转、在 iOS 按原生页面承接（无原生页的公开/网页路由安全降级到系统浏览器），且跨源/带凭据/非法 scheme 必须拒绝。
- **问题为何能反复漏进仓库（4 类结构性缺口）**：
  1. **服务端消息写入门面丢弃了 `system_notice` 类型约束，且缺少链接校验**：`apps/im-server/src/event-sources.ts`（最初由 `df7cf2657` 引入）手拼裸路径 `${settingsPath}` 且附带 `settings_url` / `source_id` / `runtime_state` / `error_code`；但 `message-records.ts` / `message-input.ts` 将 `system_notice` 标成 `unknown`，`packages/product-contracts/src/im-chat-http.ts` 的 `notice` schema 也漏声明这些字段导致 `.parse()` 静默裁掉它们，且 `apps/im-server/tests/event-sources.test.ts` 只断言 `toContain('/settings/agents/pa-a?view=events')`，放过了裸路径。
  2. **前端 `router.tsx` 与 `in-app-im-link.ts` 手工双写、无同步校验**：后来新增 `/people/:userId`、`/settings/usage`、`/settings/remote-access` 时没有任何测试对照 `appRoutes` 校验 `resolveInAppImRoute` 和友好文案覆盖率。
  3. **预览解包正则与路由前缀各自硬编码**：Web `plainPreviewText` 和 iOS `ChatText.plainPreview` 均把路径前缀写死为 `/tasks/`，没有复用站内路由集合，导致除任务外的站内相对 Markdown 链接全部在预览里露源码。
  4. **iOS 系统消息默认分支不支持内联 Markdown 链接**：只有 `task_graph` 走了 `AttributedString(markdown: ..., baseURL:)`，导致任何新系统消息类型只要没在 `ChatMessageView.swift` 单独加 `else if` 分支，就会退化成不可点击纯文本。
- **Potato Engineering 根本治理方案（按倒金字塔）**：
  1. **架构与类型收紧**：
     - 在 `packages/product-contracts/src/im-chat-http.ts` 导出 `chatSystemNoticeSchema` / `ChatSystemNotice`（含 `event_source_alert` 结构字段），将 `apps/im-server` 的 `system_notice` 参数与前端 `SystemNotice` 直接派生自该权威契约，避免新增字段被 Zod 静默裁掉。
     - `apps/im-server/src/event-sources.ts` 改为输出标准站内 Markdown 链接（`请前往[事件源设置页](...)重新授权。` / `检查或重试。`），不再拼裸路径。
     - `in-app-im-link.ts` 补齐 `/people/:userId`、`/settings/usage`、`/settings/remote-access` 及中英文友好标签，并导出统一的站内链接解包能力给 `plainPreviewText` 复用（不再硬编码 `/tasks/`）。
     - iOS `ChatMessageView.swift` 将默认 `isSystemMessage` 分支统一到共享的内联 Markdown + `openURL` 渲染器，并补齐 `ChatEventSourceProposalCard` 确认态的「前往事件源设置页查看 →」跳转按钮；`ChatText.plainPreview` 统一解包所有站内相对 Markdown 链接。
     - 更新 `browser.ts`、`browser-connection.ts` 与相关随包 Skill，示范使用标准 Markdown 站内链接。
  2. **自动化结构护栏（CI 拦住未来新增遗漏）**：
     - **Web 路由同步合同测试**（`in-app-im-link.test.ts`）：直接遍历 `router.tsx` 导出的实时 `appRoutes`，除显式登记的公开/认证非应用路由外，强制要求每个主应用路由都能被 `resolveInAppImRoute` 识别、在 `zh/en` 均有非空友好文案、且 `plainPreviewText` 能完整与截断解包。
     - **服务端提醒与契约行为测试**（`event-sources.test.ts` 等）：验证 `event_source_alert`（`auth_expired` 与 `error`）输出合法 Markdown 链接且无裸 `/settings/` 路径残留，并通过 `chatSystemNoticeSchema` 完整保留结构字段。
     - **iOS 单元测试**（`InAppIMLinkTests.swift`）：验证通用系统消息（含 `event_source_alert`）默认解析 Markdown 链接并路由至 `.agentDetail(..., .events)`、`ChatText.plainPreview` 正确解包各类站内相对链接、以及已确认提案卡生成正确的事件源页签 URL。
  3. **反向挑战验证**：验证完成后通过临时注入旧错（新增未登记路由、回退为裸路径提醒、漏填 `system_notice` 契约字段、回退 iOS 纯文本系统消息），确认对应编译或测试准确失败。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与 Context 合并审查 | 1) 服务端契约/提醒、Web/Desktop 路由与预览、iOS 通用系统消息与确认卡是否全部闭环，且无放宽安全边界（跨源/非法 scheme 仍拒）？2) 新增路由与裸路径防回归测试及反向挑战是否真实有效并接入 CI？3) 随包内置 Skill（`nano-computer-use`、`nanoassistant-docs`）修改是否与当前产品路由一致、不引入误导或冗余？ | `change-code-review`, `agent-context-review` | 独立审查者核查最终 diff、后端/前端/iOS 测试结果、`pnpm inventory:contracts`、反向挑战记录与 `scripts/check_platform_parity.py` 输出 |

**关键旅程录屏**: 不录；本次修复聚焦站内链接解析、系统消息 Markdown 渲染、侧栏预览解包与跨端路由同步护栏，无复杂视觉布局或动画变更，由前后端及 iOS 自动化测试直接覆盖真实渲染与跳转断言。

## 修复

1. **权威契约与类型收紧**
   - `packages/product-contracts/src/im-chat-http.ts`：导出 `chatSystemNoticeSchema` 与 `ChatSystemNotice`，补齐 `event_source_alert` 的 `source_id` / `runtime_state` / `error_code` / `settings_url` 字段，并重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
   - `apps/im-server/src/message-records.ts`、`apps/im-server/src/message-input.ts`、`apps/im-server/src/messaging.ts`：将消息写入门面 `MessageMetadata.system_notice`、`MessageInput.system_notice` 与 `persistTaskNotice` 的 `metadata` 从 `unknown` / `Row` 收紧为 `ChatSystemNotice | null`，未在契约声明的字段将在编译期直接报错。
   - `src/IM/frontend/src/features/chat/chat-types.ts`：删除手工复制的 `SystemNotice` 接口，直接派生自 `NonNullable<ChatResult<"createMessage">["system_notice"]>`。
2. **服务端事件源异常提醒与工具/Skill 提示**
   - `apps/im-server/src/event-sources.ts`：`notifyOwnerFailure` 改为内联站内 Markdown 链接 `请前往[事件源设置页](/settings/agents/<id>?view=events)重新授权。` / `检查或重试。`，消除裸相对路径。
   - `packages/cli-runtime/src/computer/browser.ts`、`browser-connection.ts` 与随包 Skill（`nano-computer-use/SKILL.md`、`nanoassistant-docs/references/{getting-started,gateway-and-channels,web-im-and-agents}.md`）：将裸 `/settings/...` 引导路径改为标准 Markdown 链接写法。
3. **Web / Desktop 站内路由同步与预览解包统一**
   - `src/IM/frontend/src/features/navigation/in-app-im-link.ts`：补齐 `/people/:userId`（`people_profile`）、`/settings/usage`（`settings_usage`）、`/settings/remote-access`（`settings_remote_access`）路由解析及中英文友好文案（`src/IM/frontend/src/i18n/{zh,en}.json`），并导出共享 `unwrapPreviewMarkdownLinks`（同时处理完整与截断尾链）。
   - `src/IM/frontend/src/features/chat/components/mention-parser.ts`：`plainPreviewText` 改调 `unwrapPreviewMarkdownLinks`，移除写死的 `/tasks/` 正则。
4. **iOS 默认可点击系统消息、预览解包与确认卡跳转**
   - `src/IM/ios/NanoIM/App/InAppIMLink.swift` & `ChatText.swift`：新增 `InAppIMLinkScanner.unwrapPreviewMarkdownLinks`（替换写死的 `/tasks/` 正则）与 `ChatText.systemNoticeAttributedText`（解析内联 Markdown 链接并过滤非 `http/https/mailto/tel` scheme）。
   - `src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift`：将通用 `isSystemMessage` 与 `task_graph` 统一到共享的 `ChatText.systemNoticeAttributedText` + `.tint(NanoTheme.accent)`；在 `ChatEventSourceProposalCard` 的 `confirmed` 态补齐直达对应 Agent「事件源」页签的「前往事件源设置页查看 →」跳转按钮。
5. **Potato Engineering 防回归护栏**
   - `src/IM/frontend/src/features/navigation/in-app-im-link.test.ts`：新增路由同步合同测试，直接遍历 `router.tsx` 实时 `appRoutes`，强制要求每个非公开/认证主应用路由均被 `resolveInAppImRoute` 识别、Desktop 不回退外链、中英文友好标签齐全且 `plainPreviewText` 完整与截断均不漏源码。
   - `src/IM/frontend/src/features/chat/components/system-notice-message.test.tsx`：验证 `event_source_alert` 渲染可点击 SPA 链接、点击直达 `/settings/agents/nano-manager?view=events` 且侧栏预览干净解包。
   - `apps/im-server/tests/event-sources.test.ts`：同时校验 `auth_expired` 与 `error` 提醒均包含 Markdown 链接、无裸 `/settings/` 路径残留，且 `chatSystemNoticeSchema.parse` 完整保留结构字段。
   - `src/IM/ios/Tests/InAppIMLinkTests.swift`：覆盖通用系统消息链接解析与非法 scheme 剥离、各类站内/截断链接 `plainPreview` 解包及确认态事件源提案卡 URL 路由。

## 验证

- **合约与类型检查**：
  - `pnpm build` 通过；`pnpm check:client-contracts` 通过；`pnpm exec tsc --noEmit -p apps/im-server/tsconfig.json` 通过；`cd src/IM/frontend && npx tsc -b` 通过；`pnpm inventory:contracts` 零错误通过；`./scripts/docs-check` 通过；`python3 scripts/check_source_size.py` 0 阻断。
- **行为与结构护栏测试**：
  - 后端与 Skill：`pnpm exec vitest run apps/im-server/tests/event-sources.test.ts packages/dsh-integration/tests/computer-use-skill-gating.test.ts`（7/7 通过）。
  - Web / Desktop：`cd src/IM/frontend && npx vitest run src/features/navigation/in-app-im-link.test.ts src/features/navigation/in-app-im-link-integration.test.tsx src/features/chat/components/system-notice-message.test.tsx src/features/settings/nodes/web-browser-pairing.test.tsx src/features/people/people-directory-page.test.tsx`（47/47 通过）；`agent-edit.test.tsx` 全量覆盖（首次并发跑模拟器时 55/56 通过、1 例超 5s，隔离重跑该用例 2.4s 通过）。
  - iOS：`pnpm exec tsx src/IM/ios/scripts/tests/native-http-projections.ts` 与 `python3 src/IM/ios/scripts/check-http-transports.py` 通过；iPhone 17 Pro Simulator 运行 `NanoIMTests/InAppIMLinkTests`（9/9 通过）与 `NanoIMTests/AgentContractsTests`（27/27 通过）。
- **Potato Engineering 反向挑战（临时注入旧错 → 预期失败 → 还原复绿）**：
  1. 向 `router.tsx` 临时新增未登记路由 `/settings/billing` → `in-app-im-link.test.ts` 立即失败（`Missing route in in-app-im-link.ts for router.tsx path "/settings/billing"`）。
  2. 将 `event-sources.ts` 临时改回裸路径 `：${settingsPath}` → `apps/im-server/tests/event-sources.test.ts` 立即失败（期望包含 `[事件源设置页](/settings/agents/pa-a?view=events)`）。
  3. 向 `event-sources.ts` 的 `system_notice` 临时加入未声明字段 `undeclared_notice_field` → `tsc --noEmit -p apps/im-server/tsconfig.json` 立即报 `TS2353` 编译失败。
  三项反例还原后，对应测试与类型检查均复绿；临时 iOS 产物目录 `/tmp/nano-ios-bugfix-1155` 已清理。
- **剩余边界（诚实声明）**：
  - iOS 端 `InAppIMRoute` 按既有设计仅承接原生页面（`/people`、`/settings/usage`、`/settings/remote-access` 在 iOS 无原生页，安全降级至系统浏览器），故 iOS 不对 Web `router.tsx` 全量做 1:1 路由同步断言。
  - 若未来在 `apps/im-server` 新增全新的系统消息文案且绕过测试直接拼裸 `/settings/...` 字符串（未覆盖该新消息的测试），类型系统只拦住未声明的 `system_notice` 字段，不静态扫描任意字符串模板。
