# bugfix-1167-offline-refresh-logout: Review

## 范围与版本

- 本次问题与需求/设计位置：`incident.md`、`design.md`、`design-review.md`（Gate 2 Round 2 `Approved`）、`specs/im/auth-tenancy.md`、`specs/im/desktop-client.md`
- 实际 `executed_base` / `validated_at`：`f8b010ddc5b1fe5433a5813592f56a14e989592b`（`origin/develop`） / `e28a07f85b6844970396603e3142d35fbc2274c8`
- 最终 `effective_base` / `effective_through` 与保留依据：`f8b010ddc5b1fe5433a5813592f56a14e989592b` / `e28a07f85b6844970396603e3142d35fbc2274c8`（后续提交仅含已审 delta-spec 归并至 canonical spec、本 `review.md` 与目录归档，代码与测试逻辑零变更，沿用独立审查结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM 稳定可撤销 refresh、Desktop 宿主 `401`/`403` 分流与日志脱敏、`RefreshFlight` 槽位清理、`identity.rs` `403->503`、通知流 `IM_ME` 防回落及 Web 前端 `403` 保会话 | `change-code-review`（独立审查者 `9ceb8de6-f016-4ad3-95af-27589926a6e1`，`full`） | `pass` | 核对 `f8b010ddc..e28a07f85` 全部 17 个文件 diff、锁顺序与全部调用方；独立复跑 `apps/im-server/tests/identity.test.ts`（15/15）、`apps/desktop` 定向 Rust 单测（13/13）、`src/IM/frontend` `auth-session` + `offline-resilience`（35/35）、`./scripts/docs-check`（263 源通过）、`scripts/check_platform_parity.py`（17 文件通过）及 `git diff --check` |
| `specs/im/auth-tenancy.md` 最终契约校对 | `change-code-review`（独立审查者 `9ceb8de6-f016-4ad3-95af-27589926a6e1`，`corrected-delta`） | `aligned` | 锚定 canonical target 正确，完整保留 15 条 Scenario（含「停用」立即吊销），与 `apps/im-server/src/identity.ts`、`src/IM/frontend/src/features/auth/auth-session.ts` 及回归测试一致 |
| `specs/im/desktop-client.md` 最终契约校对 | `change-code-review`（独立审查者 `9ceb8de6-f016-4ad3-95af-27589926a6e1`，`corrected-delta`） | `aligned` | 锚定 canonical target 正确，完整保留 6 条 Scenario，与 `sessions.rs`、`identity.rs`、`notifications/reads.rs`、`notifications.rs`、`delivery_receipts.rs` 一致 |
| 真实跨进程 `apps/im-server` ↔ loopback 故障注入代理 ↔ `apps/desktop` 宿主端到端断网/丢回包/`403`/`503`/撤销旅程 | `product-journey-review`（独立审查者 `9ceb8de6-f016-4ad3-95af-27589926a6e1`，`full`） | `pass` | 独立核实 `apps/im-server/lib/main.js` 与 `lib/identity.js` 为受审 HEAD 最新产物并实跑 `real_im_server_fault_proxy_refresh_resilience_journey`（1 passed，1.19s），实测核验磁盘 `sessions.json` 与 `desktop-host.log` 原件覆盖响应提交后丢包重放、同秒连刷、中介 `403` 保会话与脱敏日志、`IM_ME` `503` 零 refresh、真实 `logout` 后 `401` 即刻清盘 |

## Findings 与关闭

无存活 findings（独立 Gate 4 审查 `0` findings）。

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 不涉及 | `e28a07f85` | 无（未改动系统通知 UI 或原生通知投递/撤回） | 无 | 本次仅在 `apps/desktop/src/notifications.rs` 调整后台重连调用 `stream_credentials` 时保留有效 `access_token`，不涉及 macOS 系统通知投递、撤回、点击唤醒或 WKWebView 交互；后台重连逻辑已由 Rust 单测与真实跨进程集成测试验证 |
| 通知 | Windows WebView2 | 不涉及 | `e28a07f85` | 无（未改动系统通知 UI 或原生通知投递/撤回） | 无 | 本次仅在 `apps/desktop/src/notifications.rs` 调整后台重连调用 `stream_credentials` 时保留有效 `access_token`，不涉及 Windows Toast 投递、撤回、点击唤醒或 WebView2 交互；后台重连逻辑已由 Rust 单测与真实跨进程集成测试验证 |

## 流程收口

- 重要目标和关键设计覆盖：全部覆盖 `incident.md` 两条 Requirement / 四条 Scenario 与 `design.md` `M1-resilient-refresh` 全部退出标准（含 Gate 2 `R1-C1`、`R1-W1`–`R1-W4`、`R1-R1`–`R1-R3`）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md` 已按 `aligned` delta 归并并更新 `> 对齐: bugfix-1167`；`ios-client.md` 与 `web-chat-ux.md` 为 `no spec delta`。
- 版本变化后保留 / 补验的判断与依据：归并 canonical specs、`review.md`（含桌面原生验收表）、归档目录迁移及 `apps/desktop/tests/im_auth.rs` 旧轮换断言测试更新未修改任何产品源码，保留 `e28a07f85` 的独立审查全部 `pass` / `aligned` 结论，并补跑 `cargo test --test im_auth -- --ignored`（1 passed）、`docs-check`、`check_desktop_acceptance.py`、`check_change_unit_archived.py` 与 `check_platform_parity.py`。
- 关键旅程录屏（适用时）：不适用 — 本次无新增或变更的视觉界面与交互流程，已通过真实跨进程故障注入测试及三端自动化测试覆盖全部协议与状态机边界。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：全部测试均使用进程内临时目录与 RAII 子进程守卫（`ChildGuard`），已自动回收且零残留进程；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1167-offline-refresh-logout` 按 PR 合入前规则保留，待 PR 合入后由合并或接手 Agent 清理。
- 交付范围与剩余事项：分支 `unit/bugfix-1167-offline-refresh-logout` 已完成开发、独立审查与归档闭环，待推送与 PR 合入 `develop`（后续需将含本修复的 `im-server` 与 Desktop 版本发布/部署后，本机正式安装版 Crewden Desktop 才会生效）。
