# bugfix-1271 消息回执弹层横向滚动条修复审查

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`upstream/develop`（`db08dd3110`）；审查后 develop 合入 `feat-1269-worker-observability`（占用全局编号 1269），本单元由 `bugfix-1269` 改号为 `bugfix-1271` 并基于 `aa4b06ae9d` 重放（内容与审查时一致；审查时提交 `eb07aeee7f`，重放后修复提交 `6016458ff7`）
- validated_at：`6016458ff7`（独立审查者 `reviewer1269` 全量审查，结论 `Approved`，无代码 blocking/warning；审查时提交 `eb07aeee7f`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `grid-cols-1`（`repeat(1, minmax(0,1fr))`）是否从根因约束隐式列、让长昵称截断生效并消除横向溢出；`overflow-x-hidden + overflow-y-auto` 组合是否合法且不裁正常内容；各使用点/窄屏/经典滚动条/150% 缩放/其它溢出源；单测修前失败修后通过；fix.md 与仓库规范（ID 登记、Platform-Parity-Exempt、归档） | `change-code-review` / 独立只读 subagent `reviewer1269`（full @ 审查时提交 `eb07aeee7f`；`6016458ff7` 为等价内容改号重放后的提交） | `pass` | 审查者用真实 Tailwind v4 编译规则 + 与 `MessageReceipt` 相同 DOM/class 在 Chrome（15px 经典滚动条）实测：修复前 `overflow-x=auto`、`clientWidth 223 / scrollWidth 243`、徽标右缘 396.23px 超出卡片内容右缘 391px 被裁；修复后 `overflow-x=hidden`、`223/223`、徽标右缘 364px 完整、长昵称截断；en/zh、DPR 1.5、184px/144px 窄屏均无溢出；其它使用点（气泡/时间线/线程列）走同一组件，无遗漏溢出源。隔离回退源码后 2 处断言修前失败，修复后 2 文件 105 passed；`tsc -b`、`vite build`、`docs_check`、`check_source_size`（阻断 0）、`change_unit_ids check`、`check_platform_parity` 均通过。 |

## Findings 与关闭

- **Blocking**：无。
- **Warning 1（已关闭）**：审查时归档目录缺 `review.md` 且 `fix.md` / `docs/changes/ids/<num>.md` 未跟踪。处理：提交本 `review.md` 并把 unit 文档与 `docs/changes/ids/1271.md` 一并纳入 docs 提交。
- **Warning 2（已关闭）**：`Platform-Parity-Exempt` 需同时出现在 PR 正文。处理：PR 正文写入同一豁免声明（fix.md 内已有且 `check_platform_parity.py` 校验通过）。
- **Warning 3（已关闭）**：fix.md 验证结果待补。处理：更新为实跑结果（全量前端 322 文件/2748 用例中 320/2746 通过，2 例并发 5s 超时隔离复跑 47 passed；`tsc -b`、`vite build`、docs_check、source_size、registry、parity、archive 校验通过）。
- **Suggestion 1（已记录，不改代码）**：单测是 class 结构性护栏，真实布局结论由 Chromium 实测支撑；fix.md 已写明两类证据的分工。
- **Suggestion 2（已采纳）**：fix.md 根因第 3 点已把 247px 表述修正为「列表内容区右边界，距卡片内右缘 12px」。
- **Suggestion 3（已采纳）**：fix.md 已补充 15px 经典垂直滚动条下的实测数据（修复前 223/243、修复后 223/223）。
- 当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：回执弹层卡片不再出现横向滚动条；长昵称按 `min-w-0 flex-1 truncate` 省略，状态徽标完整右对齐显示；纵向滚动（`maxHeight 256`）保持不变。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 多端说明：`Platform-Parity-Exempt`（仅修改共享前端消息气泡 `MessageReceipt` 弹层的 CSS class 及单测，不改共享契约、IM 服务端或原生协议；Web 与 Desktop macOS/Windows 共用同一前端代码，iOS 无对应 Web 弹层）。
- 测试资源回收结果：仅用本机前端依赖、独立 venv 与已安装 Chrome 无头测量，无后台进程或临时文件残留；审查者临时 worktree 已移除。
- 交付范围与剩余事项：分支 `unit/bugfix-1271-receipt-popover-horizontal-scroll` 的变更单元归档于 `docs/changes/archive/bugfix-1271-receipt-popover-horizontal-scroll/` 并在 `docs/changes/ids/1271.md` 登记，PR 目标 `develop`，等待远端 CI 与维护者复审（原 `bugfix-1269` / PR #1070 因 develop 合入 `feat-1269-worker-observability` 占用编号 1269 而改号为 `bugfix-1271` 重开 PR，旧 PR 已关闭）。限制：单测无法做真实布局，横向溢出结论依据 Chromium 实测与 class 断言。
