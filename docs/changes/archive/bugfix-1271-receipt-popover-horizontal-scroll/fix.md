# bugfix-1271 消息回执弹层（已读/待送达列表）出现横向滚动条

## 原始报告

> 这个消息已读/待送达回执弹层怎么还带左右滚轮（横向滚动条），不合理吧（附截图：约 240px 宽的卡片里列着 7 个成员，右侧「已读 / 待送达」状态徽标被截断，底部出现横向滚动条）。

## 现象 / 复现

聊天中点击自己发送消息的送达/已读回执图标，弹出成员回执卡片：

1. 群成员里存在较长昵称（截图中的 `许晓旭(´▽｀)ノ・复活版`），且成员数较多（7 人，纵向内容超过 `maxHeight` 出现纵向滚动条）；
2. 弹层宽度固定为 `Math.min(240, window.innerWidth - 16)`（240px），成员行却比卡片内容区更宽：底部出现横向滚动条，右侧「已读 / 待送达」状态徽标被裁切，长昵称也没有按预期省略号截断；
3. 横向可以继续拖动看到被裁切的部分。

## 根因

1. **弹层只声明了纵向滚动**：`message-bubble.tsx` 中 `MessageReceipt` 的 `Dialog.Content` class 为 `overflow-y-auto`，按 CSS Overflow 规范，当 `overflow-y: auto` 而 `overflow-x` 为 `visible` 时，`overflow-x` 的计算值会变成 `auto` —— 内容一旦超宽就会出现横向滚动条。
2. **成员列表的隐式 Grid 列被长昵称撑宽**：列表容器是 `<span className="grid gap-1 px-3 py-2">`，未声明列模板。隐式列轨道是 `auto`，其最大尺寸取各个 grid item 的 max-content 贡献。每个成员行是 flex 行（头像 24px + 昵称 `min-w-0 flex-1 truncate` + `shrink-0 whitespace-nowrap` 状态徽标）；整行作为 grid item 的 max-content 宽度 = 头像 + 间距 + 昵称完整宽度 + 间距 + 徽标宽度。长昵称使该轨道宽于 240px 内容区，于是列表溢出容器 → 横向滚动条出现，行内昵称的 `truncate` 也不会生效（flex 容器被撑到 max-content 宽度），右侧状态徽标被裁切。
3. **本机 Chromium 布局实测对照**：
   - 极简等价 DOM/CSS 复现：现状容器 `clientWidth=238`、`scrollWidth=239`、最长行右边缘 `259.98px`（超出列表内容区）；加 `grid-template-columns: repeat(1, minmax(0, 1fr))` 后 `scrollWidth=238`（== clientWidth）、最长行右边缘 `247px`（== 列表内容区右边界，距卡片内右缘 12px）→ 不再横向溢出。
   - 用真实编译的 Tailwind 规则 + 与 `MessageReceipt` 相同 DOM/class（含 24px 头像、12px 图标、zh/en 文案）在 Chrome 中开启经典 15px 纵向滚动条复测：修复前 `overflow-x` 计算值 `auto`、`clientWidth=223 / scrollWidth=243`、徽标右缘 396.23px 超出卡片内容右缘 391px 被裁；修复后 `overflow-x: hidden`、`clientWidth == scrollWidth == 223`、徽标右缘 364px 完整、长昵称按省略号截断（zh/en、DPR 1.5、窄屏 184px / 144px 场景均无横向溢出与裁切）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1. `grid-cols-1` 是否把隐式列约束为 `minmax(0,1fr)`，从根因上阻止长昵称撑宽轨道、让昵称 `truncate` 生效？ 2. `overflow-x-hidden overflow-y-auto` 组合是否合法且不会裁掉正常内容？ 3. 对 `MessageReceipt` 的其它使用点（消息气泡、线程列）、窄屏 `window.innerWidth - 16`、以及纵向滚动+经典滚动条占宽场景是否有副作用？ 4. 新/改单测是否覆盖根因并在修前失败、修后通过？ | `change-code-review` | 独立审查者核对 diff 与上下文代码、Chromium 布局实测脚本的等价性与结论，复跑 `visible-read-receipts.test.tsx`、`chat-workspace.integration.test.tsx` 与构建/门禁。 |

**关键旅程录屏**: 不录：静态 CSS 布局缺陷；以真实 Chromium 布局测量对照和单测 class 断言作为证据。

## 修复

- `src/IM/frontend/src/features/chat/components/message-bubble.tsx`（`MessageReceipt` 弹层）
  - 成员列表容器：`className="grid gap-1 px-3 py-2"` → `className="grid grid-cols-1 gap-1 px-3 py-2"`。`grid-cols-1` 生成 `grid-template-columns: repeat(1, minmax(0, 1fr))`，把唯一列约束在卡片内容区内；成员行不再被长昵称撑宽，昵称恢复 `min-w-0 flex-1 truncate` 省略显示，状态徽标完整可见。
  - 弹层容器：`className="fixed z-50 overflow-y-auto …"` → `className="fixed z-50 overflow-x-hidden overflow-y-auto …"`，与 `overflow-y-auto` 组合明确禁用横向滚动（防御性）。
- 测试
  - `src/IM/frontend/src/features/chat/components/visible-read-receipts.test.tsx`：新增用例「MessageReceipt constrains long member names without horizontal overflow」——渲染含超长昵称成员的回执列表并打开弹层，断言弹层有 `overflow-x-hidden`/`overflow-y-auto`、成员列表有 `grid` + `grid-cols-1`、昵称元素保持 `min-w-0 flex-1 truncate`。
  - `src/IM/frontend/src/features/chat/chat-workspace.integration.test.tsx`：原「12 人回执卡片」用例补充断言弹层 `overflow-x-hidden` 与列表 `grid-cols-1`。

## 多端说明

Platform-Parity-Exempt: 仅修改共享前端聊天气泡 `MessageReceipt` 弹层的 CSS class 及其单测；Web 与 Desktop（macOS / Windows）共用同一份 Web 前端代码、同一修复生效；不涉及共享契约、IM 服务端或 iOS 原生实现。

## 验证

- 修前（临时回退 `message-bubble.tsx`）：新增用例失败 —— `expect(element).toHaveClass("overflow-x-hidden overflow-y-auto")`；修后通过。
- `visible-read-receipts.test.tsx` + `chat-workspace.integration.test.tsx`：2 个文件 105 passed。
- Chromium（本机已安装 Chrome，无头）布局实测：见根因第 3 点。
- 全量前端单测（`vitest run`，基线 `db08dd3110` 共 322 文件 / 2748 用例）：320 文件 / 2746 通过；2 个失败均为并发负载下 5000ms 超时（`agent-detail-page.test.tsx`、`web-browser-pairing.test.tsx`，与本改动无关，已知并发 flake），隔离复跑 2 文件 47 passed。
- `src/IM/frontend` 下 `tsc -b`（5.9.3）通过；`vite build` 通过（built in ~20.6s）。
- `scripts/docs_check.py` 通过（259 maintained Markdown sources / 77 required routes）；`scripts/check_source_size.py` 阻断 0（`message-bubble.tsx` 468 行）；`scripts/change_unit_ids.py check` 通过（含 `docs/changes/ids/1271.md` 登记）；`scripts/check_platform_parity.py` 通过；`scripts/check_change_unit_archived.py` 校验 bugfix-lite 归档通过。
- `git diff`：1 个源码文件 + 2 个测试文件 + 本 change unit 文档 + `docs/changes/ids/1271.md`。
- 改号说明：本单元最初按 `bugfix-1269` 提交（PR #1070）；随后 develop 合入 `feat-1269-worker-observability` 并占用了全局编号 1269（`docs/changes/ids/1269.md`），按全局唯一编号规则本单元改号为 `bugfix-1271`，基于最新 develop `aa4b06ae9d` 重放（代码与测试内容不变，PR #1070 已关闭并由改号后的新 PR 替代）。
