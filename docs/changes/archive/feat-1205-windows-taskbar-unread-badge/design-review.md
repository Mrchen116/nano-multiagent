# feat-1205 Gate 2 独立设计审查记录

## Round 1
- **结论**：`Issues Found`（0 CRITICAL / 2 WARNING / 3 Recommendation）
- **核心修订项**：
  - `R1-W1`：针对 Windows `explorer.exe` 异步创建任务栏按钮导致 `SetOverlayIcon` 竞态丢角标问题，在同步点 1/2（托盘恢复 `win.show()` 与新建窗口）保留立即应用的同时，在 `#[cfg(target_os = "windows")]` 下增加 250ms 延迟补刷，重读实时 `*coord.tray_unread.lock().unwrap()` 且仅在 `win.is_visible()` 为真时补刷。
  - `R1-W2`：补齐《桌面原生验收表》（`桌面操作范围：托盘`，双端记录及 `check_desktop_acceptance.py --base-ref origin/develop` 门禁）与精确 `5×7`/`3×5` 字形点阵断言及 `32×32`/`16×16` PNG 预览肉眼核验。
  - `R1-R1`/`R1-R2`/`R1-R3`：统一采用 `[0.0, 32.0]` 像素格中心 `(16.0, 16.0)` 保证四象限严格对称；`9+` 采用 `5×7` `'9'` + `2px` 间距 + `3×5` `'+'` 偶数边界对齐以提升 100% DPI（`16×16`）清晰度；Runbook 改用 `cargo test --lib` 加速验证。

## Round 2

### Verdict
**Approved** — `0 CRITICAL / 0 WARNING`

- **基线提交**：`5240673c82a7b57184793ab3830cc4a107a6cd8c`
- **核验结果**：`R1-W1`、`R1-W2` 及 `R1-R1`–`R1-R3` 全部 `closed`，放行进入 `M1` 实施阶段。
