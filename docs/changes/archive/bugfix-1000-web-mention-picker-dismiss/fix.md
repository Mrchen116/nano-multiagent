# bugfix-1000 Web 输入栏 `@提及` 选择器失焦后 Escape 无法关闭与外部聚焦残留修复

## Relations

- Related: bugfix-987-web-composer-mention

## 原始报告

- 来源：2026-12-16 隔离真实产品全输入区盲测（Phase 1 冻结报告 `BLIND-WEB-06` / Explorer A `F-04` + Explorer B `B-05`，独立盲审确认 `CONFIRMED_BLIND`），随后与在途 PR（`#779`、`#780`、`#784`、`#785`、`bugfix-998`）去重并经协调确认单独以零冲突低风险 Bugfix lite 交付。
- 协调边界：保留 `docs/specs/im/web-chat-ux.md` 的会话草稿与开启态 `@mention` 恢复约定，不改动 `chat-composer.tsx` 等与在途 PR 重叠的文件，仅在无重叠的 `mention-picker.tsx` 中修复未聚焦 `Escape` 无法关闭与外部聚焦残留问题。

## 现象 / 复现

在 `origin/develop`（`6da7a9427`）隔离栈（`--profile daily`，Playwright Chromium `148.0.7778.96` 与 WebKit `26.4`，`1440×900`）中稳定复现：

1. **切回草稿以 `@` 结尾的群聊后按 `Escape` 关不掉**：在群聊输入 `"切回按Esc验证 @"`，切到另一会话再点侧栏切回原群聊。按既有恢复契约，`.chat-mention-picker` 恢复打开且当前焦点停留在侧栏按钮（`BUTTON.chat-sidebar-row`）；此时按 `Escape`，选择器无响应并持续悬停在界面上（Chromium 实测 100% 复现；WebKit 在侧栏按钮持焦时同样复现）。
2. **展开 `@mention` 面板时按 `⌘K` 打开快速搜索或将焦点切入话题输入区，面板仍残留**：在群聊输入 `"搜索焦点验证 @"` 打开选择器后，按 `⌘K` 打开快速搜索并将焦点移入 `input.chat-sidebar-search`（或把焦点切到另一输入框），原 `.chat-mention-picker` 未自动关闭，持续滞留画面（Chromium 与 WebKit 均复现）。

## 根因

1. `src/IM/frontend/src/features/chat/components/mention-picker.tsx` 的全局 `keydown` 处理器先执行 `if (!ownedBySelf && !(targetIsGlobal && activeIsGlobal)) return;` 才判断 `e.key === "Escape"`。当焦点停留在侧栏 `<button>` 等非全局节点时，`Escape` 被提前丢弃，导致可见但未聚焦的 `@mention` 面板无法用键盘关闭。
2. 同组件只监听 `document` 的 `mousedown` 处理外部点击关闭，未监听 `focusin`。因此经键盘快捷键（如 `⌘K` 快速搜索）或程序化焦点迁移将焦点移至选择器与所属输入框之外时，面板不会关闭。

## 多端说明

Platform-Parity-Exempt: 本次修复仅修改 Web 与 Desktop（macOS WKWebView / Windows WebView2）共享的 `src/IM/frontend/src/features/chat/components/mention-picker.tsx`；原生 iOS SwiftUI 客户端（`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`、`ThreadView.swift`）无 Web 侧栏按钮持焦恢复弹窗 `Escape` 路径（iOS 独立的点击 `X` 后下字重弹问题另记为 `BLIND-IOS-02`，待在途 iOS PR 合入后单独核验归属）；Node 与 IM Server 无变更。

## 本次审查安排

- 独立只读代码审查（`evidence-driven-code-review` / `change-code-review`）：核对 `origin/develop...48ed7880e` 完整 diff、双输入栏/上层弹层 `Escape` 分层、`focusin` 与点选候选项无竞态、`docs/specs/im/web-chat-ux.md` 恢复契约一致性、与在途 PR `#779/#780/#784/#785/bugfix-998` 零文件重叠及行为兼容性。
- 独立真实浏览器修前/修后对照验证：在隔离合成栈对照修前（`6da7a9427`）与修后（`48ed7880e`），覆盖 Chromium（`1440×900`、`390×844`）与 WebKit `26.4`（`1440×900`），验证修前失败、修后通过与全部正常对照无回归，并保留截图与前后对照录屏。

## 修复

- 在 `src/IM/frontend/src/features/chat/components/mention-picker.tsx`：
  - 将 `Escape` 关闭判断提前至通用所有权拦截之前，保留 `!e.defaultPrevented`、IME 保护（`e.isComposing || e.keyCode === 229`）与无修饰键检查（`!e.metaKey && !e.ctrlKey && !e.altKey`），并仅在 `target` 或 `activeElement` 属于**其他可编辑文本控件**（`TEXTAREA` / `INPUT` / `isContentEditable` 且非 `ownerInputRef`）时放行不劫持；方向键与 `Enter`/`Tab` 仍严格限定在所属输入框内。
  - 新增 `document` 的 `focusin` 监听，与 `mousedown` 复用同一 `isOutsidePickerAndOwner` 边界：焦点移出选择器与所属输入框外时自动调用 `onClose()`；由于切回会话时侧栏按钮先得焦、恢复态选择器后挂载，切回会话仍完整保留 `web-chat-ux.md` 规定的开启态恢复行为。
- 在 `src/IM/frontend/src/features/chat/components/mention-picker.test.tsx` 新增 4 条回归用例，覆盖侧栏按钮持焦时 `Escape` 关闭（且不劫持 `Enter`/`Tab`）、`⌘K` 外部聚焦自动关闭（聚焦输入区或候选项保持开启）、不劫持已被上层 `preventDefault()` 或指向其他文本输入框的 `Escape`，以及空候选态同等关闭行为。

## 验证

- 回归单测（修前 4/4 新用例红灯、修后全绿）：
  - `npx vitest run src/features/chat/components/mention-picker.test.tsx src/features/chat/components/composer-mentions.test.tsx src/features/chat/components/thread-chat-parity.test.tsx src/features/chat/components/composer-slash-dnd.test.tsx src/features/chat/components/message-pane.test.tsx src/features/chat/components/thread-column.test.tsx`：6 文件 175/175 通过。
  - 独立审查者另跑 `mention-picker` / `composer-mentions` / `thread-chat-parity` / `message-pane-composer-draft` / `quick-mention-interaction`（5 文件 56/56）与 `chat-workspace.integration` / `sidebar-nav-and-scroll`（2 文件 97/97）全通过。
- 前端类型检查与生产构建：`npx tsc --noEmit` 与 `npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过。
- 独立真实浏览器修前/修后对照（Playwright Chromium `148.0.7778.96` 与 WebKit `26.4`，19/19 项通过，证据位于 `~/.cache/nano-evidence/tryout-composer-20261217/bugfix-1000/`）：
  - Case 1（切回 `@` 草稿未聚焦按 `Escape`）：修前 Chromium 与 WebKit 持焦侧栏按钮均卡住不关；修后均保留恢复弹窗且 `Escape` 正常关闭、草稿保留。
  - Case 2（`⌘K` 快速搜索焦点移出）：修前 Chromium 与 WebKit 面板均残留；修后两者均即时关闭且再按 `Escape` 正常关搜索框。
  - Case 3（正常对照 A–E）：`ArrowDown+Enter`、鼠标点选候选、切回后点输入框继续回车选人、主/话题双输入栏切换与 `Escape` 关话题无死锁、以及 `390×844` 移动触控点选与普通回车换行均无回归。
- 仓治理与合约检查：`scripts/docs_check.py`、`scripts/check_change_unit_archived.py`、`scripts/check_platform_parity.py`、`tests/contract/test_runtime_dependency_contract.py`、`git diff --check` 全通过。
- 本单未合并、未部署、未发布、未真机安装。
