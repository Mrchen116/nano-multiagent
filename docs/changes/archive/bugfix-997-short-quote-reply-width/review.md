# bugfix-997-short-quote-reply-width: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`502acbe22`）
- validated_at：`db437530f`（初审 `d2a5b00fb`，修复 R1 发现项后于 `db437530f` 由同一独立审查者完成 Round 2 复审）
- effective_base / effective_through：`origin/develop`（`502acbe22`） / `db437530f`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、CSS `:has()` 作用域与负路径（持久化/乐观发送带引用右侧气泡 vs 普通短回复/长回复/话题栏）与回归测试 | `evidence-driven-code-review` / `change-code-review`（独立只读 subagent `afa92e49-f6e6-4f12-9f2f-4ecd79fbf3d2`，R1 `full` @ `d2a5b00fb` → R2 `closure` @ `db437530f`） | `pass` | R1 检出 `WARNING #1`（阻塞：乐观发送包装层 `.chat-optimistic-bubble-row` 未被直系选择器覆盖）与 `SUGGESTION #1`（单测改用 `import.meta.url`）；提交 `db437530f` 补齐规则与单测并经同一独立审查者 R2 复验关闭，裁决 `Approved — 0 CRITICAL / 0 WARNING`；`tsc -b && vite build` 及 3 个前端单测文件 23/23 通过 |
| Web/Desktop 真实浏览器多视口布局与视觉实测（WebKit & Chromium 桌面 `1280×860`、WebKit 窄视口 `375×812` / `280×640`） | 隔离本地 `im-server` + Playwright 实测与独立审查者肉眼核对截图/像素数据（`db437530f`） | `pass` | 桌面 WebKit/Chromium 下普通单字 `"好"` / 乐观 `"哦"` 保持 `40px`，持久化带引用 `"好"` 与乐观失败态带引用 `"嗯"` 均为 `240px`（引用条 `218px`、作者名 `48px`、正文 `145.5px`），与左侧对方单字引用完全对称，长引用维持 `544px`；窄视口 `375×812` 为 `240px`、`280×640` 持久化 `210px` / 乐观态 `182px`（预留 `28px` 状态槽），全程 `overflowX = 0` |
| 多端一致性与 `Platform-Parity-Exempt` 核查（Web/Desktop 共享、原生 iPhone 独立复验无同类问题） | `evidence-driven-code-review`（独立审查者核对 `ChatReplyLabel` 源码与 iPhone 17 Pro 实测截图） | `pass` | 原生 SwiftUI `ChatReplyLabel`（`ChatMessageSearch.swift:130-143`、`ChatMessageView.swift:266-304`）不使用 CSS `width: 0` 技巧；独立 iPhone 17 Pro（iOS 26.4）模拟器实测 `origin/develop`（`502acbe22`）截图确认右侧单字引用正常展开 2 行预览并截断，iOS 无需修改 |
| Canonical spec 一致性校对（`docs/specs/im/web-chat-ux.md`） | `evidence-driven-code-review`（独立审查者 `afa92e49-f6e6-4f12-9f2f-4ecd79fbf3d2`） | `no spec delta` | 本单修复既有 `15rem` 引用最小宽度保底在右侧用户气泡的 CSS 失效问题，不改变产品契约或交互语义，无需修改 canonical spec |

## Findings 与关闭

- **`WARNING #1`**（`src/IM/frontend/src/styles/global.css:6581-6589`、`optimistic-send-bubble.tsx:404-419`，R1 检出，已关闭）：`OptimisticMessageRow` 在 `.chat-bubble-column` 与 `.chat-bubble-card` 之间插入了 `.chat-optimistic-bubble-row` 包装层，导致 0ms 发送态与发送失败重试态的短引用气泡未命中直系 `:has()` 规则而塌陷。
  - **Resolution**：在 `db437530f` 同步覆盖 `.chat-bubble--user:has(> .chat-bubble-column > .chat-optimistic-bubble-row > .chat-bubble-card > .chat-message-quote)`，将带引用的 `.chat-optimistic-bubble-row` 设为 `width: 100%`，并为其卡片设置 `min-width: min(calc(100% - 28px), 15rem)` 预留状态槽；补充 `message-replies.test.tsx` 乐观态单测及 Playwright 乐观失败态双引擎实测。
  - **独立关闭依据**：独立审查者（`afa92e49-f6e6-4f12-9f2f-4ecd79fbf3d2`）在 `db437530f` 复核 diff、更新后的 WebKit/Chromium 截图与 `quote-fix-verify.json` 像素报表，确认 `closed`。
- **`SUGGESTION #1`**（`message-replies.test.tsx:163`，R1 检出，已关闭）：读取 `global.css` 依赖 `process.cwd()`。
  - **Resolution**：在 `db437530f` 改为 `resolve(dirname(fileURLToPath(import.meta.url)), '../../../styles/global.css')`，独立审查者 R2 确认 `closed`。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：主聊天区右侧带引用短回复（含持久化与乐观发送态）恢复与左侧一致的 `15rem`（`240px`）保底宽度且窄屏不溢出，普通短回复保持原样紧凑宽度。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 用户确认与门禁边界说明：用户查看电脑端修复对照截图与原生 iPhone 无同类问题对照截图后明确认可并授权走正式合入流程（「看你电脑端的截图，我觉得OK，那你就走合入流程吧」）；截图认可视觉效果不等同于用户亲自交互试用，故未走 `change-fast-close`，改按正式 Bugfix lite 完成独立代码与视觉审查后归档。
- 测试资源回收结果：本轮独立桌面预览进程（`Crewden Preview.app`、`im-server`）、一次性 iPhone 17 Pro 模拟器（`26C0B92F-4463-4A89-84B1-8222D2689D8E`）及 Playwright 隔离运行目录均已停止并清理核实，无残留端口或临时目录；未做发版、真机安装或生产部署。
- 交付范围与剩余事项：分支 `unit/bugfix-997-short-quote-reply-width` 归档至 `docs/changes/archive/bugfix-997-short-quote-reply-width/`，提交 PR 至 `develop` 经远端 CI 与 `change-merge` 检查后按本次授权合入，并在确认远端合入后按本仓规则清理开发 worktree。
