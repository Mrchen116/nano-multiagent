# bugfix-1037-web-ime-guards-and-scrollbar: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`）
- Reviewed HEAD：`872610d692f896983534bf46518dd173b10c4a74`
- validated_at：`872610d692f896983534bf46518dd173b10c4a74`
- effective_base / effective_through：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`） / `HEAD`（产品代码与 `872610d692f896983534bf46518dd173b10c4a74` 完全一致；后续提交仅归档文档并将 `ime-guard.test.tsx` 按行为拆分为 `ime-guard.test.tsx` 与 `ime-guard-modals.test.tsx` 以满足单测试文件 400 行契约上限）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `WEB-1` DOM / React 键盘事件 IME 组合态守卫与 11 处输入/弹窗无回归 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `872610d692f896983534bf46518dd173b10c4a74`） | `pass` | `ime-guard.ts` 统一覆盖 `isComposing`、`keyCode === 229` 与 `nativeEvent`，全部 11 处组件（含捕获阶段 `Escape` 与 `Enter`/`Cmd+Enter`）均正确拦截组合态且保留非组合态行为；`ime-guard.test.tsx` 与 `ime-guard-modals.test.tsx` 全部通过，`tsc -b` 零错误 |
| `WEB-3` Windows WebView2 / Chromium 横向滚动条 `6px` 高度一致性 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `872610d692f896983534bf46518dd173b10c4a74`） | `pass` | `global.css:5951-5954` 在 `::-webkit-scrollbar` 补齐 `height: 6px;`，与纵向 `width: 6px` 对齐且不改变轨道/滑块配色 |
| 多端对齐、桌面门禁与契约层核对（corrected-delta） | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `872610d692f896983534bf46518dd173b10c4a74`） | `no spec delta` | `check_platform_parity.py`、`check_desktop_acceptance.py`（涉及操作：无）与 `docs-check` 均通过，不改变用户侧契约 |

## Findings 与关闭

- 无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键修复覆盖：11 处输入框、浮层与弹窗在 CJK 输入法组合态下的 `Enter` / `Escape` 误触发及 Windows WebView2 横向粗滚动条均已闭环修复并由独立回归测试验证。
- 开放问题：无
- 最终 delta 校对：`no spec delta`
- 版本变化后保留的判断与依据：归档及测试文件拆分提交未修改任何生产源码，产品实现与受审版本 `872610d692f896983534bf46518dd173b10c4a74` 完全一致。
- 关键旅程录屏：不适用（底层键盘组合态事件守卫与滚动条 CSS 高度修正，已在 `fix.md` 说明并由组件 DOM 事件与样式断言覆盖）。
- 测试资源回收结果：本单仅运行无状态 Vitest 与静态门禁检查，未启动常驻服务进程或临时端口；开发 worktree 按规范在 PR 合入前保留。
- 交付范围与剩余事项：分支 `unit/bugfix-1037-web-ime-guards-and-scrollbar` 归档并提交 PR 至 `develop`，交远端 CI 与人工合入。
