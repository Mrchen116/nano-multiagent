# bugfix-997 电脑端右侧短引用回复预览宽度塌陷修复

## Relations

- Related: feat-730-message-replies

## 原始报告

- 用户原话（2026-12-16）：「另外，我还发现一个小bug要修，就是在电脑端，如果我要引用一条消息，然后我现在这条消息很短的话，那我用那条消息会展示的非常的少。比如说我现在这条消息是一个字的，那我用那条消息呢，就展示成也是说成一个字的宽度就很奇怪，我觉得正常的商业Im不会是这样的。先定位一下是不是有这个问题理解一下我的意思。」
- 定位交付后，用户确认修复方向：「OK，我觉得让右侧的也保持像左侧的这样去改，没问题。开始快修吧」。
- 修复完成并交付 WebKit/Chromium 修复前后对照截图，及原生 iPhone 17 Pro 模拟器无同类问题对照截图后，用户明确认可视觉效果并授权走正式合入流程：「看你电脑端的截图，我觉得OK，那你就走合入流程吧。」
- **流程真实先后与门禁说明**：本次原以快修启动，但在实际操作阶段用户决定不再亲自打开桌面预览试用，而是基于电脑端修复截图认可视觉结果并要求走合入流程。因截图认可视觉效果不等同于用户亲自交互试用，本单不走 `change-fast-close`，改按正式 **Bugfix lite** 路径补齐问题记录、在最新 `origin/develop` 基线上执行独立代码与视觉审查、本地 CI/多端门禁校验后提交 PR 合入 `develop`。

## 现象 / 复现

在隔离本地 `im-server` + 共享前端（`1280×860` 桌面视口，Playwright WebKit 与 Chromium 实测一致，并与本机已安装 `Crewden.app` v2.9.0 `7c9fd1d27` 及 `origin/develop` `502acbe22` 核对 CSS/DOM 完全一致）中，用同一条 55 字原始消息对照：

- **主聊天区 · 自己发单字 `"好"` 引用（右侧 `.chat-bubble--user`，问题现场）**：气泡卡片宽 `51.5px`，内部 `.chat-message-quote` 宽 `29.5px`，被引用作者名 `<strong>` 被 `max-width: 35%` 裁至 `6.8px`（仅余半字），引用正文 `<span>` 宽度 **`0px`**（完全不可见）。
- **主聊天区 · 自己发较长引用回复**：气泡卡片宽 `544px`，引用正文 `449.5px`，正常省略号截断。
- **主聊天区 · 对方/Agent 发单字 `"好"` 引用（左侧 `.chat-bubble--agent`）**：气泡卡片保底 `240px`（`15rem`），引用条 `218px`，作者名完整、引用正文 `145.5px`（约 11 字 + `…`），可清晰辨认原消息。
- **输入框引用预览条（`.chat-composer-reply`）与右侧话题栏（`.chat-thread-message`）**：不受影响（输入区 `892px`，话题栏 `329.3px`）。
- **原生 iPhone 端复验（`origin/develop` `502acbe22`，Xcode 26.4.1 / iPhone 17 Pro iOS 26.4 独立模拟器）**：不复现同类问题。原生 SwiftUI `ChatReplyLabel` 正常参与气泡固有宽度计算，单字引用气泡自然展开显示完整 2 行原消息预览与省略号，普通单字回复仍保持紧凑小气泡。

## 根因

1. `src/IM/frontend/src/styles/global.css` 中 `.chat-message-quote` 设置了 `width: 0; min-width: calc(100% + 4px);`（源自 `c6397b332`），使引用条自身固有宽度贡献为 `0`，避免撑宽正常回复。
2. 同处为此配套了保底规则：`.chat-bubble-card:has(> .chat-message-quote) { min-width: min(100%, 15rem); }`。
3. 左侧 `.chat-bubble--agent` 拥有 `width: 100%` 且 `.chat-bubble--agent > .chat-bubble-column` 拥有 `flex: 1`，父列具备确定宽度（`812px`），因此 `min(100%, 15rem)` 正常求值为 `240px`。
4. 右侧 `.chat-bubble--user` 仅设 `align-self: flex-end`、无 `width: 100%`，其 `.chat-bubble-column` 也无 `flex: 1`，属于 shrink-to-fit 不定宽容器。在不定宽容器内，`min(100%, 15rem)` 的百分比项无法把父列撑开到 `15rem`，父列先被单字 `"好"` 收缩到 `51.5px`，继而将 `.chat-message-quote` 锁死在 `29.5px`。

## 多端说明

Platform-Parity-Exempt: 本次修复仅调整 Web 与 Desktop（macOS WKWebView / Windows WebView2）共享的 `src/IM/frontend/src/styles/global.css` 布局规则；原生 iOS SwiftUI 客户端（`src/IM/ios/NanoIM/Features/Chat/ChatMessageSearch.swift` 的 `ChatReplyLabel`）未使用 CSS `width: 0` 技巧，且已在独立 iPhone 17 Pro（iOS 26.4）模拟器对 `origin/develop`（`502acbe22`）实测确认无同类宽度塌陷问题，故 iOS 无需改动；Node / IM Server 无变更。

## 本次审查安排

- 独立 `evidence-driven-code-review` / `change-code-review`（只读独立 subagent）：核对 `origin/develop...HEAD` 完整 diff、CSS `:has()` 选择器作用域、负路径（普通短回复保持紧缩、长回复不变、乐观发送气泡与持久化气泡一致、窄屏不溢出）、回归单测与多端豁免事实。
- Web 真实浏览器布局与视觉实测：隔离本地 `im-server` + Playwright WebKit 与 Chromium 覆盖桌面 `1280×860` 与窄屏 `375×812` / `280×640`，并由独立审查者肉眼核对修复前后截图与像素报表。

## 修复

- 在 `src/IM/frontend/src/styles/global.css` 仅为含直接子级 `.chat-message-quote` 的右侧用户气泡（同时覆盖持久化 `MessageFrame` 与乐观发送 `OptimisticMessageRow` 的 `.chat-optimistic-bubble-row` 包装层）补充确定列宽：
  - `.chat-bubble--user:has(> .chat-bubble-column > .chat-bubble-card > .chat-message-quote)` 与 `.chat-bubble--user:has(> .chat-bubble-column > .chat-optimistic-bubble-row > .chat-bubble-card > .chat-message-quote)` 设为 `width: 100%`，其直系 `.chat-bubble-column` 设为 `flex: 1`；
  - `.chat-optimistic-bubble-row:has(> .chat-bubble-card > .chat-message-quote)` 设为 `width: 100%`，并为乐观带引用气泡卡片设置 `min-width: min(calc(100% - 28px), 15rem)`（预留左侧 20px 状态槽 + 8px 间距，保证 280px 超窄视口零溢出）；
  使既有的 `.chat-bubble-card:has(> .chat-message-quote) { min-width: min(100%, 15rem); }` 在右侧持久化与乐观发送态均与左侧完全对称生效，同时不匹配不带引用的普通用户短回复。
- 在 `src/IM/frontend/src/features/chat/components/message-replies.test.tsx` 增加回归测试，验证右侧带引用与普通短回复（含持久化与乐观失败态）的 DOM 层级及 `global.css` 对应选择器契约（使用 `import.meta.url` 定位样式文件，不依赖 `cwd`）。

## 验证

- 前端类型检查与构建：`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过。
- 前端定向单测：`vitest --run src/features/chat/components/message-replies.test.tsx src/features/chat/components/thread-chat-parity.test.tsx src/features/chat/desktop-read-history.test.tsx` 3 个文件 23/23 通过。
- 隔离浏览器真实排版与视觉实测（Playwright WebKit & Chromium）：
  - `1280×860`：普通单字 `"好"` 与普通乐观单字 `"哦"` 均保持 `40px`；右侧持久化带引用单字 `"好"` 与乐观失败态带引用单字 `"嗯"` 均为 `240px`（引用条 `218px`、作者名 `48px`、正文 `145.5px`），与左侧对方单字引用（`240px` / `218px` / `48px` / `145.5px`）完全像素对称；右侧长引用回复维持 `544px`；`overflowX = 0`。
  - WebKit 窄视口：`375×812` 持久化与乐观带引用单字均保持 `240px` 且 `overflowX = 0`；`280×640` 持久化收窄至 `210px`、乐观态收窄至 `182px`（预留 28px 状态槽）且 `overflowX = 0`。
- 原生 iPhone 复验：独立 iPhone 17 Pro（iOS 26.4）模拟器实测 `origin/develop`（`502acbe22`）确认无同类问题，验证后已删除一次性模拟器并清空临时目录。
- 本单未做生产部署、未安装真机。
