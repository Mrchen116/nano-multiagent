# bugfix-886: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（Bugfix lite，单里程碑 `M1-fix`）
- 实际 `executed_base` / `validated_at`：`11df1acf89f44e4da7d66259d41e592615350351` / `9d84fae56781373b3bcbbf4e74b762a3f59da554`（Round 1 `pre_fix_head`: `8818432dc91be7444cde9fcd2117386659e033e2`）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` 未推进（仍为 `11df1acf89f44e4da7d66259d41e592615350351`），后续仅新增归档与 `review.md` 文档提交，无代码或测试 delta，沿用 `9d84fae56781373b3bcbbf4e74b762a3f59da554` 独立复审 `Approved` 结论。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. macOS / 触控 WebKit 下 `NewConversationMenu` 与 `DirectConversationMenu` 菜单项点击与触发按钮再次点击/轻点收起 | `change-code-review` · 独立子代理 `3d07b793` · `full`（R1 `8818432dc`）+ `closure`（R2 `9d84fae56`） | `pass` | `use-conversation-menu.ts:16-24` 在菜单打开期间于捕获阶段对 `root` 内主按键 `mousedown` 调用 `event.preventDefault()`，同时覆盖菜单项与触发按钮；独立审查者在 Playwright `webkit`（桌面 + `has_touch=True, is_mobile=True` 触控）复测 `tap('#trigger')`、`tap('#item2')` 与桌面拖离触发按钮均通过。 |
| 2. 键盘导航、`Escape`、`Tab` 移出、窗口失焦、外部点击与右键后关闭不变量 | `change-code-review` · 独立子代理 `3d07b793` · `closure`（R2 `9d84fae56`） | `pass` | Round 2 移除状态标记 `pointerInsideRoot`，`onBlur` 保持纯粹 `!root.current?.contains(event.relatedTarget as Node)`；独立审查者在 Playwright `webkit` 与 `chromium` 复测右键后聚焦外部元素与按下时失焦均正常关闭；DOM/CSS 未改动，不破坏 `bugfix-717` 布局不变量。 |
| 3. 回归测试有效性与全仓同类问题排查 | `change-code-review` · 独立子代理 `3d07b793` · `closure`（R2 `9d84fae56`） | `pass` | `use-conversation-menu.test.tsx`（5 项）通过 `prevActive.blur()` 真实更新 `document.activeElement` 并直接在 `document.activeElement` 上派发 `Escape`，覆盖桌面/触控 WebKit、拖离触发按钮与 `button: 2`；全仓 `onBlur`/`focusout`/`relatedTarget`/`role="menu"` 审计确认无其他遗漏菜单。 |
| 4. 契约变更检查（spec delta） | `change-code-review` · 独立子代理 `3d07b793` · `full`/`closure` | `pass` | `no spec delta`（既有 `docs/specs/im/conversations-messages.md` 与 `web-chat-ux.md` 已定义会话菜单能力，本次恢复 WebKit 下的既有行为）。 |

## Findings 与关闭

### `F1`（`high` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/features/chat/components/use-conversation-menu.ts:17-32, 56-65`（Round 1 `8818432dc`）
- **问题与影响**：触控 WebKit（iOS Safari / 移动 Web）轻点已打开的触发按钮时 `pointerup` 先于兼容性 `mousedown` 清除了 `pointerInsideRoot`，导致 `onBlur` 先关菜单再被触发按钮 `onClick` 重开；桌面 WebKit 按住触发按钮拖离也会把焦点丢到 `document.body`。
- **修复与关闭**：`5b1993118` 移除 `pointerInsideRoot`，改为打开期间在捕获阶段拦截 `root` 内主按键 `mousedown` 默认行为，同时保护菜单项与触发按钮；独立审查者 `3d07b793` 在 Round 2 通过 Playwright 触控与桌面 WebKit 复测确认 `closed`。

### `F2`（`medium` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/features/chat/components/use-conversation-menu.ts:17-32, 62-65`（Round 1 `8818432dc`）
- **问题与影响**：WebKit 右键点击 `root` 内元素（无 `pointerup`/`pointercancel`）或按下时窗口失焦会导致 `pointerInsideRoot` 卡在 `true`，阻断后续 `Tab` 移出与窗口失焦关闭。
- **修复与关闭**：`5b1993118` 彻底移除 `pointerInsideRoot` 标记，且仅拦截 `event.button === 0`；独立审查者 `3d07b793` 在 Round 2 通过 Playwright WebKit 与 Chromium 复测确认 `closed`。

### `F3`（`medium` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/features/chat/components/use-conversation-menu.test.tsx:13-25, 68-98`（Round 1 `8818432dc`）
- **问题与影响**：`fireEvent.blur` 未改变 jsdom `document.activeElement` 且 `Escape` 直接派发在菜单容器上，未能有效约束 `DirectConversationMenu` checkbox 点击保焦行为，且缺少触控时序与右键用例。
- **修复与关闭**：`5b1993118` 改为调用 `act(() => { prevActive.blur(); })`，校验 `menu.contains(document.activeElement)` 并在 `document.activeElement` 派发 `Escape`，同时补全触控轻点、拖离触发器与 `button: 2` 回归用例；独立审查者 `3d07b793` 在 Round 2 复核确认 `closed`。

当前无存活 findings，Round 2 Verdict：**Approved**。

## 流程收口

- 重要目标和关键设计覆盖：已修复 macOS Desktop (`WKWebView`)、Safari 与移动 WebKit 下 `NewConversationMenu`（新建聊天、创建群聊、发现）与 `DirectConversationMenu`（重命名、置顶、静音、Agent 配置）点击无反应及触发按钮再次点击重开问题，并完整保留全部键盘与外点关闭不变量。
- 开放问题 / pending / inconclusive：无。
