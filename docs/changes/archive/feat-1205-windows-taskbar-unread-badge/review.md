# feat-1205 Gate 4 审查结论与验收证据

- **受审版本**：`53ffbb498ad2340a3e0b09d6b704e6ea7d884f4f`
- **总体结论**：`Approved`
- **独立审查员**：`06876ef2-055f-426e-ba19-6c6803e13ca8`
- **delta-spec 校对**：`corrected-delta: aligned`（`docs/specs/im/desktop-client.md`）
- **Findings**：`0 CRITICAL / 0 WARNING / 1 NOTE`（已在下方《桌面原生验收表》与 PR 正文显式记录 `桌面操作范围：托盘` 与 Windows 真机缺口）

## 审查结果汇总

| 审查编组 / 能力 | 判断 | 证据摘要 |
|---|---|---|
| `change-code-review` | `pass` | 完整审阅 `f663052a2..53ffbb498` diff：`apps/desktop/src/taskbar_badge.rs` 纯 Rust `32×32` 四象限对称抗锯齿 RGBA 渲染覆盖 `0`/`1..=9`/`9+`（偶数边界对齐、`16×16` 100% DPI 锐利、安全内圆 `<= 13.5` 无裁切、逐格点阵断言 + `taskbar-badge-preview.png` 高清肉眼核验通过）；Windows 精确对接 Tauri 2.12.7 `Window::set_overlay_icon(Option<Image<'_>>)`，macOS 保持 `set_badge_count` 含 `i64::MAX` 钳制；`tray.rs` 三处主窗口同步点（托盘恢复 `win.show()`、新建主窗口、`update_unread_badge`）均先释放锁再调窗口 API，且 Windows 同步点 1/2 附 250ms 实时重读补刷；`docs/specs/im/desktop-client.md` 顶栏与 delta-spec 完整对齐。 |

## 桌面原生验收表

桌面操作范围：托盘

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 托盘 | macOS WKWebView | 不涉及 | 53ffbb498 | — | macOS 路径保持既有 `win.set_badge_count` 行为（仅补充 `i64::MAX` 钳制与托盘恢复重刷），`cargo test --lib tray::tests`（4/4）与 `cargo check --tests` 全绿 | macOS Dock 角标逻辑无行为变更，仅统一经 `apply_window_unread_badge` 分发 |
| 托盘 | Windows WebView2 | 缺口 | — | — | — | 本地为 macOS 主机，无可用 Windows 10/11 交互桌面会话；已完成 `32×32`/`16×16` 全 10 态 RGBA 像素级单测、预览拼图肉眼核验与 Tauri 2.12.7 / Tao 0.37.3 静态签名核对，待 Windows CI 编译与 Windows 10/11 真机核验任务栏叠加角标显示与托盘恢复 250ms 补刷 |

## 自动化验证记录
- Rust 角标单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge` -> `2 passed, 0 failed`
- Rust 托盘单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests` -> `4 passed, 0 failed`
- Rust 全量编译检查：`cargo check --manifest-path apps/desktop/Cargo.toml --tests` -> `0 warnings, 0 errors`
- 仓级门禁：`python3 scripts/check_source_size.py`（0 阻断）、`python3 scripts/check_platform_parity.py`、`python3 scripts/docs_check.py`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 全部通过
- 本地视觉预览拼图（不提交仓库）：`taskbar-badge-preview.png`（`32×32` 浅/深色任务栏背景 + `16×16` 100% DPI 下采样全 10 态核验清晰）
