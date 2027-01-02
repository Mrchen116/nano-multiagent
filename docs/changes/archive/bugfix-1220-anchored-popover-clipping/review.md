# Code Review: `bugfix-1220-anchored-popover-clipping`

- **Change Unit**: `bugfix-1220-anchored-popover-clipping` (Bugfix lite)
- **Base Ref**: `origin/develop` (`d5cb2300c4d7f9131626c3e57ac22fb9bbc208b7`)
- **Pre-Fix Reviewed HEAD**: `5ecf04659af6f14d6707c48596433e0a5453ed1e`
- **Reviewed HEAD**: `e55bb8611e7ea205d92739880c1bd6478719be47`
- **Validated At**: `e55bb8611e7ea205d92739880c1bd6478719be47`
- **Reviewer**: Independent Code Reviewer (`17950517-76ce-4241-89bc-18ef476719be`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| 共享定位引擎与 `<AnchoredPortal>`（`bind-anchored-popover.ts`、`anchored-portal.tsx`） | Independent Code Reviewer | pass | `bindAnchoredPosition` 支持 `"above-start"` / `"above-end"` / `"below"` / `"below-start"` / `"side"` 与对称短视口翻转、视口边距约束、分栏容器与 `offsetParent` 的 `ResizeObserver` 监听，以及可见到隐藏锚点自动收起；复审确认 `onAnchorHidden` 经 ref 稳定化后不再因父组件重渲染重置 `wasVisible`，支持可选 `container` 挂载目标。 |
| 表情与贴纸选择器（`emoji-picker.tsx`、`global.css`） | Independent Code Reviewer | pass | 桌面端通过 `createPortal(..., document.body)` 与 `position: fixed; z-index: 85; pointer-events: auto` 彻底逃出 `.chat-pane { overflow: hidden }`（同步覆盖主聊与 Thread 两处入口，并自动兼容 Desktop `overlay-occlusion`）；`onClose` 经 ref 稳定化；移动端保留内联吸底样式，极窄窗口下 `@media (max-width: 440px)` 自适应网格列数。 |
| 会话新建与操作菜单（`use-conversation-menu.ts`、`new-conversation-menu.tsx`、`direct-conversation-menu.tsx`） | Independent Code Reviewer | pass | 菜单 Portal 到 `document.body` 并保留 `.chat-conversation-menu-items--create` 样式与 WebKit `mousedown`/失焦/键盘导航/IME Escape 语义，窄侧栏（216px）与窄聊天列不再被裁切。 |
| 任务浮层、Radix 抽屉与样式（`task-focus-desk.tsx`、`task-detail-drawer.tsx`、`task-editor.tsx`、`task-graphs.css`） | Independent Code Reviewer | pass | `TaskFocusDesk` 4 处下拉菜单改为 Portal 并严格按当前激活触发按钮判定外部点击关闭、Escape 阻止冒泡，层级回归 `z-index: 85`（低于模态框 `100+`）；模态 `TaskDetailDrawer` 的 `.tasks-more-dropdown`（`z-index: 110`）通过 `container={drawerContentEl}` 保持在 Radix `FocusScope` 内并经 `position: fixed` 逃出 `overflow: hidden`；`TaskEditor` 提示气泡 Portal 到 `document.body`（`z-index: 115`）。 |
| `@` / `/` 输入框候选列表（`global.css`） | Independent Code Reviewer | pass | 保持 `.chat-pane-composer-row` 直接子节点 DOM 契约不变，去掉冗余 `right: 48px` 改为 `right: 0`，窄列下撑满输入框宽度。 |
| 既有 `bindAnchoredPopover` 调用方兼容性 | Independent Code Reviewer | pass | `agent-health-ui.tsx`、`identity-card-popover.tsx`、`agent-behavior-fields.tsx`、`agent-lifecycle.tsx` 签名与行为完全向后兼容，并补齐 IME 组合态 Escape 防护。 |
| 自动化回归测试（`anchored-popover-clipping.test.tsx`） | Independent Code Reviewer | pass | 新增 8 组定向单测覆盖几何翻转、视口小于浮层、内联回调重渲染保持 `wasVisible`、`TaskFocusDesk` 外部点击与 Escape、模态 `TaskDetailDrawer` 焦点与删除确认、以及 `TaskEditor` 提示气泡；`task-wait.test.tsx` 无需改动即可全部通过。 |
| 契约 Delta 与平台对等 | Independent Code Reviewer | no spec delta | 仅修改 `src/IM/frontend/src/` Web/Desktop 共享 WebView 浮层定位与 CSS；无契约变更，已在 `fix.md` 声明 `Platform-Parity-Exempt`。 |

## Findings

1. **[HIGH][F1][已修复 `e55bb8611`] `anchored-portal.tsx` & `emoji-picker.tsx` — 内联 `onAnchorHidden` / `onClose` 导致 `useLayoutEffect` 重建并重置 `wasVisible`**：
   - 首轮实现将 `onAnchorHidden` / `onClose` 放入 effect 依赖数组，父组件重渲染会重建 `bindAnchoredPosition` 并把 `wasVisible` 重置为 `false`，导致面板隐藏时无法触发自动关闭。
   - 已在 `e55bb8611` 改为 ref 稳定回调引用并移出依赖数组，补齐回调抖动回归用例，复审确认 **closed**。
2. **[HIGH][F2][已修复 `e55bb8611`] `task-focus-desk.tsx` & `task-graphs.css` — 外部点击判定覆盖整个工作区且 `z-index: 110` 导致菜单盖在模态框之上**：
   - 首轮实现仍用 `menuWrapRef` 判定外部点击且把所有 `.tasks-popover-menu` 提到 `z-index: 110`，点开卡片抽屉或编辑弹窗时旧下拉菜单不会关闭并浮在模态框上方。
   - 已在 `e55bb8611` 改为仅判定当前激活触发按钮、Escape 增加 `stopPropagation()`，并将 `.tasks-popover-menu` 降回 `z-index: 85`、仅 `.tasks-more-dropdown` 使用 `z-index: 110`，复审确认 **closed**。
3. **[HIGH][F3][已修复 `e55bb8611`] `task-detail-drawer.tsx` & `anchored-portal.tsx` — 模态 `TaskDetailDrawer` 中将菜单 Portal 到 `document.body` 触发 Radix `FocusScope` 焦点陷阱**：
   - 首轮将模态抽屉内的 `.tasks-more-dropdown` 挂载到 `Dialog.Content` 外部，导致键盘 Tab/焦点被 `FocusScope` 拉回抽屉。
   - 已在 `e55bb8611` 给 `AnchoredPortal` 增加可选 `container` 并在模态 `TaskDetailDrawer` 传入 `Dialog.Content` 元素（无 `transform`，`position: fixed` 仍逃出 `overflow: hidden` 且保持在 `FocusScope` 内），复审确认 **closed**。
4. **[MEDIUM][F4][已修复 `e55bb8611`] `bind-anchored-popover.ts` — `LAYOUT_CONTAINER_SELECTOR` 漏掉 `.chat-sidebar`、`.chat-thread-column`、`.tasks-edit-dialog`、`.group-settings-drawer`**：
   - 已在 `e55bb8611` 补全上述分栏/弹窗选择器，并额外监听非 body 的 `anchor.offsetParent`，复审确认 **closed**。
5. **[MEDIUM][F5][已修复 `e55bb8611`] `anchored-popover-clipping.test.tsx` — 回归测试缺口**：
   - 已在 `e55bb8611` 补齐 `TaskFocusDesk`、回调抖动、模态 `TaskDetailDrawer` 焦点/Escape/删除确认、`viewport < panel` / `"above-end"` 及独立 `TaskEditor` 用例，复审确认 **closed**。
6. **[LOW][F6][已修复 `e55bb8611`] `bind-anchored-popover.ts` — 短视口上下均无法完整容纳时的翻转回退**：
   - 已在 `e55bb8611` 改为比较 `spaceAbove` 与 `spaceBelow` 选择可用空间更大的一侧，复审确认 **closed**。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1220-anchored-popover-clipping/`
- **总评**: `Approved`
- **开放问题**: 无
