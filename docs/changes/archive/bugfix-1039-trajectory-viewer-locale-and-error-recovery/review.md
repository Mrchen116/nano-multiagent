# bugfix-1039-trajectory-viewer-locale-and-error-recovery: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`）
- Reviewed HEAD：`96d2c89cbba216322d74f93b0018e2ea23553541`
- validated_at：`96d2c89cbba216322d74f93b0018e2ea23553541`
- effective_base / effective_through：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`） / `96d2c89cbba216322d74f93b0018e2ea23553541`（归档仅移动本单文档目录并新增本审查记录，产品与测试代码零改动）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `TRAJ-2` 原生轨迹 `zh`/`en` 语言跟随与宿主/沙箱状态双语化 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `96d2c89cbba216322d74f93b0018e2ea23553541`） | `pass` | `agent-trajectory.tsx` 动态透传 `language: viewerLanguage` 并双语化宿主状态栏、控制按钮与不支持卡片，`boot.jsx` 同步本地化回退文案 |
| iframe 加载错误 / 10s 握手超时恢复与 `boot.jsx` 初始 `openState === 'error'` 守卫 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `96d2c89cbba216322d74f93b0018e2ea23553541`） | `pass` | `TrajectoryFrame` 在 `<iframe error>` 或 `IFRAME_HANDSHAKE_TIMEOUT_MS` 超时后关闭悬挂连接并转入 `'error'` 展示重试按钮（正常握手或连接先行报错时清理定时器）；`boot.jsx:201-206` 在初始 `openState === 'error'` 时发送 `'interrupted'` 而非覆盖为 `'ready'`；`agent-trajectory.test.tsx` 13/13 通过 |
| `window-bridge` 零凭据沙箱边界与多端门禁核对（corrected-delta） | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `96d2c89cbba216322d74f93b0018e2ea23553541`） | `no spec delta` | `window-bridge-inventory.test.ts`、`@nano/dsh-trajectory-viewer build`、`check_platform_parity.py` 与 `check_desktop_acceptance.py` 全部通过 |

## Findings 与关闭

- 无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键修复覆盖：原生轨迹视图中英语言跟随、iframe 资源失败/握手超时错误恢复与重试按钮展示、以及初始会话 `openState === 'error'` 中断状态保护均已闭环修复并通过独立审查。
- 开放问题：无
- 最终 delta 校对：`no spec delta`
- 版本变化后保留的判断与依据：归档提交仅移动 `docs/changes/bugfix-1039-trajectory-viewer-locale-and-error-recovery/` 至 `docs/changes/archive/bugfix-1039-trajectory-viewer-locale-and-error-recovery/` 并落盘 `review.md`，源码与测试与 `96d2c89cbba216322d74f93b0018e2ea23553541` 完全一致。
- 关键旅程录屏：不适用（iframe 语言透传与加载错误状态机修复，已在 `fix.md` 说明并由构建校验与组件状态机测试覆盖）。
- 测试资源回收结果：本单仅运行无状态 Vitest、esbuild 构建与静态门禁检查，未启动常驻服务进程或临时端口；开发 worktree 按规范在 PR 合入前保留。
- 交付范围与剩余事项：分支 `unit/bugfix-1039-trajectory-viewer-locale-and-error-recovery` 归档并提交 PR 至 `develop`，交远端 CI 与人工合入。
