# bugfix-1000-web-mention-picker-dismiss: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`6da7a9427`）
- validated_at：`48ed7880e`（独立代码审查与独立双引擎真实浏览器修前/修后实测均基于该代码提交完成）
- effective_base / effective_through：`origin/develop`（`6da7a9427`） / `48ed7880e`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、未聚焦 `Escape` 与 `focusin` 外部失焦边界、双输入栏/弹层隔离与回归单测 | `evidence-driven-code-review` / `change-code-review`（独立只读 subagent `cf665322-9fcc-40e0-9fe9-2d9d897e05a0`，`full` @ `48ed7880e`） | `pass` | 裁决 `Approved — 0 CRITICAL / 0 WARNING`；核实 `defaultPrevented`、IME 229、`ownedByOtherInput` 与 `isOutsidePickerAndOwner` 边界，独立执行 `tsc --noEmit`、`git diff --check` 及 7 个测试文件共 153/153 通过（含 4 条新增回归用例） |
| 真实浏览器修前失败 / 修后通过 / 正常对照不坏（Chromium `1440×900` & `390×844` + WebKit `26.4` `1440×900`） | 独立前后对照实测 subagent（`7e193810-be4d-41a7-a90c-29670af45189` @ `6da7a9427` vs `48ed7880e`） | `pass` | 19/19 项通过、0 失败；修前稳定复现侧栏持焦 `Escape` 失效与 `⌘K` 弹窗残留，修后保持 `web-chat-ux.md` L279 恢复弹窗且 `Escape`/`⌘K`/切话题均干净关闭，5 组正常对照（键盘选人、鼠标点选、切回点输入框选人、双输入栏 `Escape` 无死锁、390×844 触控与换行）全部通过；截图与 40.5s 对比录屏留存于 `~/.cache/nano-evidence/tryout-composer-20261217/bugfix-1000/before_after_bugfix1000.mp4` |
| 与在途 PR（`#779` / `#780` / `#784` / `#785` / `bugfix-998`）零冲突及行为兼容性、多端豁免核查 | `evidence-driven-code-review`（独立只读 subagent `cf665322-9fcc-40e0-9fe9-2d9d897e05a0`） | `pass` | 与上述 5 个在途工作区对 `mention-picker.tsx` / `mention-picker.test.tsx` 均零文件重叠；确认与 `bugfix-992`（`#780`）斜杠面板及 `feat-996`（`#784`）任务链接点击行为兼容；Web 与 Desktop 共享该组件，iOS 无同类侧栏持焦路径，`Platform-Parity-Exempt` 成立 |
| Canonical spec 一致性校对（`docs/specs/im/web-chat-ux.md`） | `evidence-driven-code-review`（独立只读 subagent `cf665322-9fcc-40e0-9fe9-2d9d897e05a0`） | `no spec delta` | 保持 `web-chat-ux.md` L279 切回会话恢复开启态 `@mention` 契约不变，仅修复失焦后 `Escape` 无效与焦点切出残留问题，无需修改 canonical spec |

## Findings 与关闭

- **CRITICAL**：无。
- **WARNING**：无。
- **非阻塞建议（记录备查）**：
  1. `mention-picker.tsx:126`：`isOutsidePickerAndOwner` 可接受 `EventTarget | null` 并以 `instanceof Node` 替代类型断言（浏览器 `document` 上 `mousedown`/`focusin` 的 `target` 恒为 `Node`，无实测风险）。
  2. `mention-picker.tsx:20`：`isContentEditable` 在真浏览器有效而 jsdom 未实现，当前聊天无 `contenteditable` 输入框，后续新增时再在单测中兼容。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：修复 Web / Desktop 共享 `MentionPicker` 切回 `@` 草稿未聚焦时按 `Escape` 无法关闭及 `⌘K`/外部焦点切换后残留问题，同时保留既有恢复契约、双输入栏 `Escape` 分层及全部正常交互对照。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：本轮盲测与前后对照所建隔离栈（基线 `56229`、修后 `56367`、`tmux` 会话、临时运行目录 `/tmp/nano-tryout-*` 与专用新建 iOS 模拟器 `4D504227-8676-452B-BDC3-041485C9326B`）将于交付前全部停止并清理核实；原始盲测与前后对照截图/录屏保留于 `~/.cache/nano-evidence/tryout-composer-20261217/` 供审阅。
- 交付范围与剩余事项：分支 `unit/bugfix-1000-web-mention-picker-dismiss` 已按 Bugfix lite 归档至 `docs/changes/archive/bugfix-1000-web-mention-picker-dismiss/`，按授权边界不合并、不部署、不发布、不安装真机，保留开发 worktree 交棒审查。
