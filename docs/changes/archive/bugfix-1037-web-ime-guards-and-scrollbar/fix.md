# bugfix-1037-web-ime-guards-and-scrollbar: Web/Desktop CJK 输入法组合态按键保护与横向细滚动条修复

## Relations

- Related: feat-340, feat-1009, feat-1030, bugfix-1029

## 原始报告

客户端体验与跨平台专项审计发现两项 Web IM / Windows Desktop WebView2 输入与视觉缺陷（`WEB-1`、`WEB-3`）：

1. **`WEB-1`（中文/日文输入法组合态下 `Enter` / `Escape` 误触发提交或关闭弹窗）**：在 Windows WebView2（微软拼音、日文输入法）及浏览器 CJK 输入法下，多个输入框、浮层与模态框的 `onKeyDown` 或全局/捕获阶段 `keydown` 监听未检查 `isComposing || keyCode === 229`，导致用户在组合态按 `Enter` 上屏英文 URL/Token 时提前触发提交，或按 `Escape` 取消候选词浮窗时直接关闭批注框/转发框/新建群聊/表情选择器/设置弹窗并丢失未保存草稿。
2. **`WEB-3`（Windows WebView2 / Chromium 横向滚动条粗达 ~17px）**：`src/IM/frontend/src/styles/global.css` 的 `::-webkit-scrollbar` 仅声明了 `width: 6px` 而未声明 `height: 6px`，导致代码块、Markdown 表格、Diff 与 CSV/JSON 视图在 Windows WebView2 及 Chromium 浏览器下出现粗横向滚动条。

## 现象 / 复现

1. **输入法组合态误提交**：在中文输入法模式下向 `DesktopServerBar`（IM 服务地址）、`DesktopWorkspaceSwitchDialog`（团队地址或邀请链接）或 `BrowserPairingSection`（Chrome 扩展连接密钥）输入 ASCII 字符时，输入法在缓冲区暂存字符，按 `Enter` 本意是将字符原样上屏，但组件在 `isComposing === true`（或 `keyCode === 229`）时直接执行了 `save()` / `handleConnectRemote()` / `submitPair()`。
2. **输入法组合态按 `Escape` 误关闭并丢草稿**：在 `AttachmentAnnotationsPanel`（含捕获阶段 `document.addEventListener("keydown", ..., true)` 与行内草稿编辑框）、`ForwardMessageModal`、`NewGroupModal`、`NewChatModal`、`EmojiPicker`、`CustomAcpWorkerModal`、`ModelDiscoveryModal`（`model-service-editor.tsx`）或 `SoloDockerExportDialog` 中输入中文/日文检索词或备注时，按 `Escape` 取消当前输入法候选框会立刻触发弹窗关闭，清空正在编辑的内容与勾选项。
3. **横向滚动条高度未同步细化**：在 Windows WebView2 / Chrome / Edge 打开包含宽代码块或宽表格的消息时，纵向滚动条为 `6px` 细条，而横向滚动条回退为约 `15–17px` 的默认粗高度。

## 根因

1. **部分输入与模态监听遗漏 IME 组合态守卫**：主聊天输入框 `chat-composer.tsx`、会话侧栏搜索 `conversation-sidebar.tsx`、Artifact 面板 `artifact-panel.tsx` 与任务面板 `conversation-tasks-panel.tsx` 已检查 `!isComposing && keyCode !== 229`，但后续功能单元（`feat-1009` 表情选择器、`feat-1030` 桌面服务切换栏、批注浮层及各设置弹窗）各自手写 `keydown` 监听，缺少统一的 DOM / React 键盘组合态判断工具，特别是 `attachment-annotations-panel.tsx`、`forward-message-modal.tsx`、`emoji-picker.tsx` 使用了捕获阶段（`useCapture = true`）监听，在输入控件处理 IME 取消前就拦截了 `Escape`。
   - **原始设计意图与不变量**：上述 `Enter` / `Escape` 快捷键原本用于非组合态下的表单快捷提交与键盘无障碍关闭模态框；修复必须保证非组合态下的 `Enter`、`⌘/Ctrl+Enter` 与 `Escape` 行为完全保持不变，仅在 IME 组合进行中（`isComposing === true` 或 `keyCode === 229`）放行给输入法处理。
2. **`::-webkit-scrollbar` 缺少横轴高度声明**：`feat-340` 引入自定义滚动条样式时仅在 `::-webkit-scrollbar` 写了 `width: 6px;`。在 Blink / WebView2 中，一旦匹配 `::-webkit-scrollbar` 即接管双轴滚动条绘制，未设置 `height` 时横轴高度保持传统默认像素高度。
   - **不变量**：保持既有轨道透明与滑块配色、圆角不变，仅将横向滚动条高度对齐纵向 `6px`。

## 多端说明

Platform-Parity-Exempt: Browser and Windows WebView2 DOM IME keydown guards and WebKit horizontal scrollbar CSS height; native iOS uses UITextView markedTextRange IME handling and native scroll indicators.

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| UI 代码与回归审查（`pr-reviewer-ui`） | `isImeComposing` 是否同时覆盖原生 DOM `KeyboardEvent` 与 React 合成事件（`isComposing` 及 `keyCode === 229`），11 处组件是否全部受保护且非组合态快捷键无回归，`::-webkit-scrollbar` 是否双轴均为 `6px` 且未越界修改无关文件 | `change-code-review` | `git diff origin/develop...HEAD`、`vitest run src/features/chat/ime-guard.test.tsx`、`tsc -b` 类型检查与多端/桌面门禁脚本 |

**关键旅程录屏**: 不录：本单为输入法底层键盘事件守卫与 `6px` CSS 横向滚动条高度修正，由组件 DOM 组合态事件回归单测与样式规则断言精确覆盖，不改变交互路径。

## 修复

- 新增 `src/IM/frontend/src/features/chat/ime-guard.ts`：导出 `isImeComposing(event)`，统一识别原生 `KeyboardEvent` 与 React `KeyboardEvent`（`event.isComposing`、`event.keyCode === 229`、`event.nativeEvent?.isComposing`、`event.nativeEvent?.keyCode === 229`）。
- 在以下 11 个组件的 `onKeyDown` 与 `window`/`document`（含捕获阶段）`keydown` 处理入口统一接入 `if (isImeComposing(...)) return;`：
  - `src/IM/frontend/src/features/chat/artifacts/attachment-annotations-panel.tsx`（浮层捕获 `Escape`、检视卡捕获 `Escape`、草稿行内编辑框与新建批注框 `onKeyDown`）
  - `src/IM/frontend/src/desktop/desktop-server-bar.tsx`
  - `src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx`
  - `src/IM/frontend/src/features/settings/nodes/browser-pairing-section.tsx`
  - `src/IM/frontend/src/features/chat/components/forward-message-modal.tsx`
  - `src/IM/frontend/src/features/chat/components/new-group-modal.tsx`
  - `src/IM/frontend/src/features/chat/components/new-chat-modal.tsx`
  - `src/IM/frontend/src/features/chat/emoji/emoji-picker.tsx`
  - `src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`
  - `src/IM/frontend/src/features/settings/models/model-service-editor.tsx`
  - `src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx`
- 在 `src/IM/frontend/src/styles/global.css` 的 `::-webkit-scrollbar` 中补充 `height: 6px;`。
- 新增 `src/IM/frontend/src/features/chat/ime-guard.test.tsx` 与 `src/IM/frontend/src/features/chat/ime-guard-modals.test.tsx`（按输入/批注与弹窗关闭行为拆分，单文件均低于 400 行上限），覆盖 `isImeComposing` 及上述全部 11 个组件的组合态抑制与非组合态正常响应，以及 `global.css` 双轴 `6px` 滚动条断言。

## 验证

- `pnpm --dir src/IM/frontend exec vitest run src/features/chat/ime-guard.test.tsx src/features/chat/ime-guard-modals.test.tsx` 通过。
- `pnpm --dir src/IM/frontend typecheck` 通过。
- `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop --head-sha HEAD` 通过（不误触发系统级快捷键变更）。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1037-web-ime-guards-and-scrollbar` 通过。
