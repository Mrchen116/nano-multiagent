# perf-1049-desktop-notifications-backoff-and-updater-io: Review

## 范围与版本

- **本次问题与需求/设计位置**：[`motivation.md`](./motivation.md)、[`design.md`](./design.md)、[`design-review.md`](./design-review.md)（覆盖 `DESK-7`、`DESK-13`、`DESK-6c`、`DESK-14a`）
- **实际 `executed_base` / `validated_at`**：`04a90a67da432541866cde2e14cd3817442bce2d`（`origin/develop` merge-base） / `d58817454300bbf1ca257e055602af74f1496baf`
- **最终 `effective_base` / `effective_through` 与保留依据**：`04a90a67da432541866cde2e14cd3817442bce2d` / `d58817454300bbf1ca257e055602af74f1496baf`（仅归档当前变更单元文档并补齐本独立审查记录，桌面宿主 Rust 实现与测试代码较 `validated_at` 零改动，结论完整保留）
- **整体结论**：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `DESK-7`、`DESK-13`、`DESK-6c`、`DESK-14a` 正确性、取消句柄闭合与状态不变量 | `change-code-review`（独立审查者 `win-desktop`，`full`） | `pass` | 受审版本 `d58817454300bbf1ca257e055602af74f1496baf`：`escape_toast_xml` 完整剔除 XML 1.0 非法控制码位；`StreamRetry` 保持会话切换即时重连、限流窗口内 `/im/v1/sync` 未读同步及空库 `200 OK` 非失败语义；`updater.rs` 与 `installer_download.rs` 落实先落盘确认后回调进度、退出前 `join_active_writer` / `writer_task.await` 关闭句柄及两处 `rename_with_retry`；定向单测、`installer_download::tests`（4/4）、全量 `cargo test --locked --lib`（99 passed）与 `x86_64-pc-windows-gnu` `--locked` 类型检查全部通过 |
| 离线指数退避、`429` 限流冷却凭据复用与更新器阻塞磁盘 I/O 卸载收益 | `performance-review`（独立审查者 `win-desktop`，`full`） | `pass` | 离线稳态 `POST /im/v1/auth/refresh` 从 30 次/分钟压降至 ~2 次/分钟（`2s -> 30s` ±15% 抖动）；`WS_TICKET` `429` 冷却窗口内 `/im/v1/auth/me` 重复请求降至 0 次并以 `<= 10s` 间隔同步 `/im/v1/sync`（无 `Retry-After` 头时默认 10s 冷却防 2s 撞墙）；大体积热更新归档与原生安装包的整包 SHA-256 及流式写盘从 Tokio 异步工作线程卸载至受控 `spawn_blocking`（尺寸预检 O(1) 短路） |
| 五端对齐、架构边界与契约层增量核对（corrected-delta） | `change-code-review`（独立审查者 `win-desktop`，`corrected-delta`） | `no spec delta` | `Cargo.toml`/`Cargo.lock` 未改动，符合 `docs/specs/im/desktop-client.md` 既有退避、原生通知、非阻塞后台校验与断点续传条款；`docs_check.py`、`check_platform_parity.py` 与测试契约门禁全部通过 |

## 桌面原生验收表

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 本次仅优化后台通知流退避、`429` 冷却缓存及跨平台 `escape_toast_xml` 纯函数（macOS `NSUserNotification` / `UNUserNotificationCenter` 投递调用未变）；当前自动化批次未启动独立 macOS 原生桌面窗口交互会话 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 当前 macOS 开发宿主无可用 Windows WebView2 与 WinRT Toast 交互桌面会话（已通过 `escape_toast_xml` XML 1.0 控制符单测与 `x86_64-pc-windows-gnu` 编译检查保护） |

## Findings 与关闭

无存活 findings（Gate 2 独立设计评审与 Stage 4 独立代码及性能审查均为 `0 CRITICAL / 0 WARNING`）。

## 流程收口

- **重要目标和关键设计覆盖**：已完整覆盖 `motivation.md` 与 `design.md` M1 全部退出标准（`DESK-7` Toast XML 1.0 非法控制符剥离、`DESK-13` 离线指数退避与 `429` 冷却凭据缓存及空库 `200 OK` 显式区分、`DESK-6c` 两处 `rename_with_retry`、`DESK-14a` 热更新与安装包 `spawn_blocking` 磁盘读写哈希卸载及取消句柄闭合）。
- **开放问题**：无
- **最终 delta 校对**：`no spec delta`（实现严格对齐 `docs/specs/im/desktop-client.md` 既有条款，无需增改长期契约）。
- **版本变化后保留 / 补验的判断与依据**：归档提交仅移动 `docs/changes/perf-1049-desktop-notifications-backoff-and-updater-io/` 至 `docs/changes/archive/perf-1049-desktop-notifications-backoff-and-updater-io/` 并写入 `review.md`，未触及 `apps/desktop/src/` 任何源码，受审版本 `d58817454300bbf1ca257e055602af74f1496baf` 的全部验证结论直接保留。
- **关键旅程录屏**：不适用（桌面宿主后台守护进程退避、Toast XML 控制符过滤与更新器异步磁盘 I/O 优化，无前端视觉或交互路径变更）。
- **测试资源回收结果**：临时构建目录 `/Users/czj/Repos/nano-multiagent/.worktrees/.cargo-target-desk22`、交叉检查临时 shim 与 `apps/desktop/gen/schemas/windows-schema.json` 均已彻底清理；本单无常驻测试服务进程；开发 worktree 按未合入 PR 规范保持干净保留待审。
- **交付范围与剩余事项**：归档变更单元、推送 `unit/perf-1049-desktop-notifications-backoff-and-updater-io` 分支并向 `develop` 创建 PR；桌面通知双端实测缺口已按规范在《桌面原生验收表》与 PR 正文显式记录。
