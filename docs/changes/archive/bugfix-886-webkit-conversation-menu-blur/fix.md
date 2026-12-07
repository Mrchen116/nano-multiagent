# bugfix-886: 修复 macOS Desktop (WebKit) 下会话菜单点击被 onBlur 提前关闭导致无反应

## Relations

- Related: `feat-548-direct-chat-rename`, `bugfix-717-new-chat-menu-overflow`

## 原始报告

- 用户原话（2026-12-07，本地已安装 `/Applications/Crewden.app` `v2.5.3`）：
  - 「我发现，mac desktop上，我按创建群聊没有任何反应」
  - 「帮我定位下问题，就我本地装的版本」
  - 「要修复，还有没有类似的问题」
- Agent 路径解读：问题定位清晰、影响面收敛在前端共享菜单 Hook `useConversationMenu`（影响侧边栏 `+` 创建菜单与会话右上角 `...` 菜单），采用 **Bugfix lite**。Web 与 macOS / Windows Desktop 主窗口 WebView 共享 `src/IM/frontend`；iOS 为原生 SwiftUI 客户端、Node 无前端菜单 UI。
- `Platform-Parity-Exempt: Web and macOS/Windows Desktop WebView share src/IM/frontend; iOS uses native SwiftUI menus and Node has no frontend menu UI.`

## 现象 / 复现

### 本地安装版本核实（2026-12-07，`v2.5.3` / `64c70a1b4`）

1. 本机运行中的 `/Applications/Crewden.app`（`v2.5.3`）激活的 UI bundle 为 `~/Library/Application Support/CrewdenDesktop/versions/86a26d65c66f3ca25bd7f311fae279ea8a4f049813147938014c494a0a52eb86/ui/frontend/`（`source_commit: 64c70a1b4704d134794924ac29c5dba102a37944`），其编译产物 `chat-workspace-page-D7B_7Vxe.js` 与当前 `origin/develop` 的 `src/IM/frontend/src/features/chat/components/use-conversation-menu.ts` 逻辑完全一致。
2. 在 macOS Desktop（Tauri `WKWebView` / WebKit）或 macOS Safari 中：
   - 点击侧边栏右上角 `+` 打开 `NewConversationMenu`，再鼠标点击「创建群聊」（或「发起新聊天」「发现」），下拉菜单直接消失，不会弹出 `NewGroupModal` 或对应弹窗。
   - 点击会话右上角 `...` 打开 `DirectConversationMenu`，再鼠标点击「重命名」「置顶」「静音」「Agent 配置」，同样直接关闭菜单且不执行操作。
   - 菜单打开状态下再次鼠标点击触发按钮（`+` 或 `...`）也会先被 `onBlur` 关闭再被触发按钮 `onClick` 立即重新打开，无法正常点按收起。
3. 使用本机 Playwright `webkit` 与 `chromium` 对比最小复现（点击第 1/2/3 项）：
   - **Chromium**：`pointerdown` → `mousedown` → `focusout (relatedTarget = 被点击按钮)` → `root.contains(relatedTarget) === true` → `click` 正常触发。
   - **WebKit**：`pointerdown` → `mousedown` → `focusout (target = btn1, relatedTarget = null)` → `root.contains(null) === false` → `setOpen(false)` 在 `mouseup`/`click` 之前卸载菜单 DOM，**全程无 `click` 触发**。

### 目标体验与验收边界

- 在 macOS Desktop（WKWebView）、macOS Safari、Chromium 与桌面/移动 Web 上，鼠标/触控点击 `NewConversationMenu`（发起聊天、创建群聊、发现）与 `DirectConversationMenu`（重命名、置顶、静音、Agent 配置）的所有菜单项均正常执行对应操作。
- 菜单打开状态下再次点击触发按钮（`+` / `...`）正常收起菜单，不会关闭后立刻重开。
- 保留全部无障碍与既有交互不变量：打开聚焦首项、方向键/`Home`/`End` 导航、`Escape` 关闭并归还焦点给触发按钮、`Tab` 焦点移出菜单自动关闭、点击菜单外部区域自动关闭；`DirectConversationMenu` 中点击「置顶」「静音」后菜单保持打开且键盘操作仍有效。

## 根因

### 直接原因与引入位置

- **直接原因**：`src/IM/frontend/src/features/chat/components/use-conversation-menu.ts`（L10-39）：
  1. 菜单打开时 `useEffect` 主动聚焦第一个 `<button>`（`menu.current?.querySelector("button")?.focus()`）。
  2. `menuProps.onBlur` 判断 `if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false)`。
  3. macOS WebKit（`WKWebView` / Safari）按平台惯例在鼠标点击 `<button>` 时**不给按钮转移键盘焦点**，而在 `mousedown` 阶段让当前有焦点的首项按钮失焦，并派发 `relatedTarget === null` 的 `focusout`（React 映射为 `onBlur`）。
  4. 该 `onBlur` 同步执行 `setOpen(false)` 并在 `mouseup` / `click` 之前卸载菜单 DOM，导致菜单项 `onClick` 永远无法触发；点击 `root` 内的触发按钮（`+` / `...`）时同样会在 `mousedown` 阶段先把 `open` 置 `false`，紧接着触发按钮 `onClick` 又把 `open` 翻回 `true`。
- **为何既有测试未拦截**：前端单测运行在 jsdom（`@testing-library/user-event` 按 Chromium 行为将焦点移至被点击的 `<button>`），浏览器自动化默认运行 Chromium，缺少对 WebKit「按钮点击导致 `blur(relatedTarget = null)`」与真实 WebKit 引擎的回归验证。
- **引入历史**：
  - `298987e90`（`feat-548-direct-chat-rename`）：首次引入 `DirectConversationMenu` 及 `onBlur` 判 `relatedTarget` 的关闭逻辑。
  - `692e5180e`：引入 `NewConversationMenu`，复用了同一套 `onBlur` 关闭模式。
  - `3c7d2f764`（refactor-841 PR2）：将两处重复逻辑抽离为共享 Hook `use-conversation-menu.ts`。

### 全仓同类问题排查

审计整个 `src/IM/frontend/src`、`packages/`、`apps/desktop/` 中的 `onBlur`、`focusout`、`relatedTarget`、`role="menu"`、`aria-haspopup`、`pointerdown`/`mousedown` 用法：
- **受同根因影响的仅此一处共享 Hook**：`use-conversation-menu.ts`（覆盖 `NewConversationMenu` 与 `DirectConversationMenu` 两处菜单）。
- **其他菜单/浮层均不受此问题影响**：
  - `UserMenu`、`MessageActionMenu`（`message-pane.tsx`）、`OptimisticSendBubble`、`TaskFocusDesk`、`TaskDetailDrawer`、`bindAnchoredPopover`、`extra.tsx` Popover 均通过 `document` `mousedown`/`pointerdown` 外点检测 + `Escape` 关闭，不依赖 `onBlur` 卸载菜单；
  - `MentionPicker` 与 `SlashPicker` 已在选项上使用 `onMouseDown={(e) => { e.preventDefault(); onSelect(...); }}` 避免失焦竞态；
  - `conversation-sidebar.tsx` 右键菜单使用 `onClick` + `stopPropagation()`，无 `onBlur`；
  - `allowlist-selector.tsx` 使用 `onMouseLeave`（`MouseEvent.relatedTarget`），非焦点失焦事件。
- **顺带发现的非阻塞微瑕疵（不扩大本次范围）**：`task-editor.tsx:262` 的 `?` 帮助按钮使用 `onClick` + `onBlur={() => setPinnedAssigneeHelp(false)}`，在 macOS WebKit 下点击不聚焦按钮，提示泡仍可正常点开、再点 `?` 或按 `Escape` 关闭（不影响操作，不涉及点击无反应）。

### 原始设计意图与必须保住的不变量

- **`feat-548-direct-chat-rename` 与 `692e5180e` / `bugfix-717-new-chat-menu-overflow` 设计意图**：通过统一的可访问下拉菜单封装，让窄屏与桌面端都能用一个触发按钮触达新建聊天/创建群聊/发现以及单聊重命名/置顶/静音/Agent 配置，并支持完整键盘无障碍交互。
- **修复必须保住的不变量**：
  1. 菜单打开时焦点仍落在首项按钮，支持 `ArrowDown` / `ArrowUp` / `Home` / `End` 循环导航。
  2. `Escape` 仍关闭菜单并将焦点归还 `trigger`。
  3. 键盘 `Tab` / `Shift+Tab` 将焦点移出 `root` 时仍自动关闭菜单。
  4. 点击 `root` 外部任意区域时仍立即关闭菜单。
  5. 不改动菜单 DOM 结构与样式定位（不破坏 `bugfix-717` 的 `.chat-sidebar-header-row` 溢出/搜索折叠不变量）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与交互正确性审查 | `use-conversation-menu.ts` 修复是否彻底解决 WebKit 下菜单项点击与触发按钮再次点击收起问题，同时保住键盘导航、`Tab` 移出关闭、外部点击关闭和 `DirectConversationMenu` 置顶/静音状态保持？回归测试是否真正覆盖 `blur(relatedTarget: null)` 与真实 WebKit 行为？是否无 spec delta？ | `change-code-review` | 检查完整 diff、Vitest 单元回归测试（含模拟 WebKit `pointerdown`→`blur(relatedTarget: null)`→`click` 与触发器切换），以及本机真实 Playwright WebKit 端到端渲染组件验证证据。 |

## 修复

- Commits `73fd30cab` → `5b1993118`（`src/IM/frontend/src/features/chat/components/use-conversation-menu.ts`、`src/IM/frontend/src/features/chat/components/use-conversation-menu.test.tsx`）：
  1. 在 `useConversationMenu` 打开菜单的 `useEffect` 中，于捕获阶段为 `document` 挂载 `mousedown` 监听：当主按键（`event.button === 0`）落在菜单根容器 `root` 内（同时覆盖触发按钮 `trigger` 与菜单浮层 `menu`）时调用 `event.preventDefault()`；外部点击 `pointerdown` 监听同步改为捕获阶段并在关闭/卸载时成对清理。
  2. 不引入任何易卡死的指针状态标记，`onBlur` 保持纯净的 `!root.current?.contains(event.relatedTarget as Node)` 判定：
     - **桌面与触控 WebKit 菜单项点击/轻点**：阻止 `mousedown` 默认失焦，菜单不会在 `click` 前被卸载，`DirectConversationMenu` 中「置顶」「静音」checkbox 点击后焦点保留在菜单内（`Escape` / 方向键继续生效）。
     - **桌面与触控 WebKit 再次点击/轻点触发按钮（`+` / `...`）及按住拖离触发按钮**：不会因兼容性 `mousedown` 触发 `relatedTarget: null` 失焦而先关后开，也不会把焦点丢到 `document.body`。
     - **右键（`button === 2`）、`Tab` 移出、窗口失焦、外部点击与 `Escape`**：完全保留既有关闭与焦点归还不变量。
  3. 新增 `src/IM/frontend/src/features/chat/components/use-conversation-menu.test.tsx`（5 项回归用例），通过真实调用 `prevActive.blur()` 验证 `document.activeElement` 保留在菜单内，覆盖桌面 WebKit 点击、触控 WebKit（`pointerup` 先于 `mousedown`）、拖离触发按钮、`DirectConversationMenu` checkbox 保持焦点后在 `document.activeElement` 上按 `Escape`、右键不阻塞后续 `Tab` 关闭以及全部关闭不变量。

## 验证

1. **修前红测复现（未打补丁前，commit `4214f40a2`）**：
   - 运行 `npx vitest run src/features/chat/components/use-conversation-menu.test.tsx`：3 项 WebKit 回归用例失败（`NewConversationMenu` 点击 Create group 回调 0 次；点击已打开的触发按钮未能关闭菜单；`DirectConversationMenu` 点击 Pin chat 回调 0 次）。
   - 真实 Playwright `webkit` 最小复现确认 `pointerdown` → `mousedown` → `focusout (relatedTarget=null)` 同步关闭菜单导致全程无 `click`。
2. **修后单元测试与集成回归（commit `5b1993118`）**：
   - `npx vitest run src/features/chat/components/use-conversation-menu.test.tsx src/features/chat/components/direct-conversation-menu.test.tsx src/features/chat/components/conversation-sidebar.test.tsx`：**3 test files / 35 tests 全部通过**（`chat-workspace.integration.test.tsx` 87 项集成测试亦已于 `73fd30cab` 验证通过，后续仅精简 `use-conversation-menu.ts` 内部实现）。
3. **真实 Playwright WebKit（桌面 + 触控）与 Chromium 组件级验证（commit `5b1993118`）**：
   - 打包 worktree 内真实 `NewConversationMenu` 与 `DirectConversationMenu` 为隔离测试页运行：
     - **Playwright `webkit` 桌面模式**：点击 Create group / New chat / Discover、再次点击 `+` 收起、按住 `+` 拖离后保持菜单焦点且 `Escape` 可关闭、右键后 `outside.focus()` 可关闭、外部点击收起、`ArrowDown`+`Enter` 创建群聊、`DirectConversationMenu` 点击 Pin chat 保持打开且焦点在菜单内/`Escape` 可关闭、点击 Agent configuration 与 Rename 打开弹窗 —— **全部通过**。
     - **Playwright `chromium` 桌面模式**：同上全部场景 —— **全部通过**。
     - **Playwright `webkit` 触控模式（`has_touch=True, is_mobile=True`）**：轻点 Create group、再次轻点 `+` 收起、轻点外部收起、轻点 Pin chat 后再轻点 `...` 收起 —— **全部通过**。
4. **前端类型检查与生产构建（commit `5b1993118`）**：
   - `npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过，无报错。
