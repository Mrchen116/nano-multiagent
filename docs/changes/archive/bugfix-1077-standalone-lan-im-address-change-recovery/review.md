# bugfix-1077-standalone-lan-im-address-change-recovery: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`af4beb5c3bbe5bf53e86dc0d13c3928a2eccc0b3`）
- Reviewed HEAD：`97348cba8c9a164cdef06669b790660d2463884c`（Round 1 初审 `f01485faaa4c962a1739e3b866765f0782500944`，全部 5 项 Finding 与 1 项加固建议修复后于 `97348cba8c9a164cdef06669b790660d2463884c` 经同一独立审查者完成 Round 2 闭环复审）
- effective_base / effective_through：`origin/develop`（`af4beb5c3bbe5bf53e86dc0d13c3928a2eccc0b3`） / `97348cba8c9a164cdef06669b790660d2463884c`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 五端实现正确性、安全隔离（公网/HTTPS/多跳代理/非 RFC1918 拒暴露）、存量连接无数据丢失（`storage_key` / `legacyScope` / 受管节点目录稳定）与单次令牌轮换防丢 | `change-code-review`（独立只读 `research` subagent `368dfa5b-e763-4521-bcc3-a3d2134a1402`，Round 1 `f01485faa` → Round 2 closure `97348cba8`） | `pass` | Round 1 检出 2 CRITICAL + 3 WARNING + 1 SUGGESTION，全部于 `97348cba8` 修复并补齐回归单测，同一独立审查者 Round 2 复核确认 0 surviving findings，裁决 `Approved`；五端测试全绿（IM Server + Node 17/17、Frontend `tsc -b` + 36/36、Desktop Rust `lan` 13/13 + `config` 6/6 + `verified_lan` 1/1、iOS Simulator `NanoIMTests/SessionTests` 22 executed / 0 failed / 1 skipped external fixture） |
| 权威规范一致性校对（`docs/specs/im/auth-tenancy.md`、`docs/specs/im/desktop-client.md`） | `change-code-review`（独立只读 subagent `368dfa5b-e763-4521-bcc3-a3d2134a1402` @ `97348cba8`） | `aligned` | 两份权威 spec 与五端实现（独立非公网 HTTP LAN IM 暴露 `lan_im_id`、多跳 HTTPS 代理拦截、存量 `http://<RFC1918>:<port>` 刷新回填与未回填安全校验恢复）完全一致 |

### 旅程测试沿用表

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 本单修改 `apps/im-server/src/identity-routes.ts` 仅在局域网 RFC1918 HTTP 请求上向认证回包补充可选字段 `lan_im_id` 并开放独立 IM 的 `/im/v1/lan/identity`，未改动账号资料、密码、邮箱或安全设置接口语义与 Web 账号页行为；已于 `97348cba8` 实跑 `account-page.test.tsx` 11/11 全绿 |

### 桌面原生操作验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 不涉及 | `97348cba8` | 不涉及 | 不涉及 | `apps/desktop/src/notifications.rs` 仅随 `lan::check(host, ...)` 与 `host_state.lan_id_for_key(...)` 签名更新 4 处调用点，未修改 macOS 原生通知权限、弹窗、点击回跳或展示逻辑 |
| 通知 | Windows WebView2 | 不涉及 | `97348cba8` | 不涉及 | 不涉及 | `apps/desktop/src/notifications.rs` 仅随 `lan::check(host, ...)` 与 `host_state.lan_id_for_key(...)` 签名更新 4 处调用点，未修改 Windows 原生通知 Toast XML、点击回跳或展示逻辑 |

## Findings 与关闭

- **F1**（`CRITICAL` | `closed`）：iOS 存量未回填 `updateLANAddress` 在发送单次轮换 `/im/v1/auth/refresh` 之后才检查 `refreshFlight == nil` / 取消 / `bindingFile`，且先写 `bindingFile` 后写 Keychain，后台死 IP 挂起 `refreshFlight` 时会丢弃轮换后的 `rt-new` 导致永久恢复失败。修复于 `97348cba8`：在发送刷新前完成预检查并取消挂起的旧地址 `refreshFlight`，收到目标端确认后立即持久化 `credentials.save(rotated)` 再写 `bindingFile`，并补齐 `SessionTests.swift` 挂起后台刷新回归单测，Round 2 复核关闭。
- **F2**（`CRITICAL` | `closed`）：Desktop `lan.rs::relocate` 在 `verify_legacy_session` 轮换单次 `refresh_token` 后、`run(&old, Some("stop"))` 及 `apply()` 复检 20s `t.expires` 之前未持久化 `rt-new`，且 `Ticket::matches` 未校验 `lan_id_for_key` 一致性。修复于 `97348cba8`：`verify_legacy_session` 成功后立即持久化 `rt-new` 至 `sessions.json`，`Ticket::matches` 增加 `check_expiry` 参数（`apply()` 不再因 20s 窗口过期回滚已进入提交的换址）并校验 `lan_consistent`，Round 2 复核关闭。
- **F3**（`WARNING` | `closed`）：`host_server.rs::persist_auth_session_from_im` 在校验 `refreshing_token` 前已回填并落盘 `host_config.json`，并发登出/移除工作区时可能复活已移除项。修复于 `97348cba8`：将 `refreshing_token` 一致性校验前移至回填之前，并补齐 `stale_refresh_token_cannot_backfill_or_resurrect_removed_workspace` 单测，Round 2 复核关闭。
- **F4**（`WARNING` | `closed`）：纯 Web 浏览器在 `http://<RFC1918>:<port>` 登出时因 `desktopPrefix === null` 误触发跨空间保留而跳过清理 `localStorage` 草稿。修复于 `97348cba8`：在 `auth-store.ts` 与 `composer-draft-store.ts` 仅当 `desktopPrefix` / `desktopKey` 存在时执行跨工作区保留，并补齐 `desktop-lan.test.tsx` 纯 Web 登出清草稿单测，Round 2 复核关闭。
- **F5**（`WARNING` | `closed`）：IM Server HTTPS 代理判断未覆盖多跳 `x-forwarded-proto: https, http` 与 RFC 7239 `Forwarded: ...;proto=https`。修复于 `97348cba8`：解析逗号分隔 `x-forwarded-proto` 并正则匹配 `Forwarded` 中 `proto=https`，于 `standalone-lan-identity.test.ts` 补齐 4 组代理头测试，Round 2 复核关闭。
- **F6**（`SUGGESTION` | `closed`）：`apps/node/src/bootstrap.ts` 存量 `projectLanBinding` 回填补充 `isPrivateLanHttpOrigin` 防御校验，`config.rs` / `local_node.rs` 统一以 `is_lan_uuid` 校验 `lan_im_id`，Round 2 复核关闭。
- 当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：已从 IM Server、Desktop Rust、Node、Web/Frontend 与 iOS 五端根因打通独立部署局域网 IM 的固定编号持久化、新连接 `lan://` 绑定、存量 `http://<RFC1918>:<port>` 刷新回填与未回填安全换址恢复。
- 开放问题：无
- 最终 delta 校对：`aligned`（已同步更新 `docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md` 并通过 `docs_check.py`）。
- 测试资源回收结果：iOS 模拟器临时构建目录 `/tmp/nano-ios-dd-1077` 已清理，无残留后台服务或未跟踪产物；`src/IM/frontend/dist/` 未提交；开发 worktree 保留至 PR 合入后清理。
- 交付范围与剩余事项：分支 `unit/bugfix-1077-standalone-lan-im-address-change-recovery` 推送远端并创建目标为 `develop` 的 PR，不自行合并 PR、不删除 worktree。
