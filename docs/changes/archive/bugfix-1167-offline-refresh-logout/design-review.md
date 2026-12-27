# Design Review: bugfix-1167-offline-refresh-logout

## Round 1

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `94de0fdd-6fa3-4c6a-b85a-03d6cf39496d`)
- **Review Target**: `docs/changes/bugfix-1167-offline-refresh-logout/`（`incident.md`、`design.md`、`specs/im/auth-tenancy.md`、`specs/im/desktop-client.md`、`milestones/M1-resilient-refresh/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查，须对照源码与 canonical spec 全量核对现状断言、关键决策、接口/并发边界、五端对齐矩阵、delta-spec、审查安排与 milestone。
- **started_at**: `2026-12-26T01:21:11+09:00`
- **completed_at**: `2026-12-26T01:28:35+09:00`
- **duration**: `444s`

### Verdict

**Issues Found** (`Changes Requested`) — `1 CRITICAL` / `4 WARNING` / `3 Recommendations`

---

### Coverage 与证据

#### 1. 现状断言与产品组装入口核实
- **IM 服务端**（`apps/im-server/src/identity.ts`、`apps/im-server/src/identity-routes.ts`、`apps/im-server/src/db.ts`）：
  - 已核实 `identity.ts:1127-1130` 的 `refresh()` 是全仓唯一向 `issuePair()` 传递 `sid` / `oldJti` 并覆写 `refresh_hash` 的调用点；`auth_sessions` 已具备 `session_id`、`user_id`、`epoch`、`refresh_hash`、`expires_at`、`revoked`、`browser_session`、`last_seen_at` 列（`db.ts:88, 277-280`），无需表结构迁移。
  - 已核实 `identity-routes.ts:756-768` 对程序客户端 `/im/v1/auth/refresh` 与 `:781-785` 对 `/im/v1/auth/me`（`requireActive = false`）均仅用 `401` 表示会话失效/撤销，从不返回 `403`（仅浏览器模式跨源检查 `:310-312` 返回 `403`）。
  - 已核实 `logout()`（`:1135-1144`）、`changePassword()` / `confirmPasswordReset*()`（`revokeAllUserSessions`，`:681-687`）、`transition(..., "suspend")`（`:1214-1231`）与 `revokeSoloDevice()`（`:2594-2618`）均会立即置 `revoked=1`（及必要时 `auth_epoch+1`）并清除 `auth_ws_tickets`，在稳定 `sid + jti` 语义下仍能立刻使新旧续期凭据全部失效。
- **Desktop 宿主与后台通知**（`apps/desktop/src/host_server/sessions.rs`、`auth_routes.rs`、`identity.rs`、`notifications/reads.rs`、`notifications.rs`、`delivery_receipts.rs`、`lan.rs`）：
  - 已核实 `sessions.rs:365` 对 `401 || 403` 清会话（Solo 例外除外）且无脱敏日志；`notifications.rs:248` 先 `retry.token.take()` 且 `reads.rs:44-64` 在 `IM_ME` 传输失败/`5xx` 时盲目回退 `refresh_stored_session_serialized`。
  - **发现遗漏落点**：`apps/desktop/src/host_server/identity.rs:103-107`（`authenticate_at`）仍将上游 `IM_ME` 的 `403` 改写为 `401 Invalid or expired session`（见 `R1-W1`）；`apps/desktop/src/delivery_receipts.rs:172` 直接调用 `stream_credentials(&host, &active, None)`，未纳入方案范围（见 `R1-W2`）；`sessions.rs:301-334` 的 `RefreshFlight` 单飞槽位在同秒稳定 refresh（返回相同 `refresh_token`）及 `503` 后存在已结案 flight 误复用缺口（见 `R1-W4`）。
- **Web 前端**（`src/IM/frontend/src/features/auth/auth-session.ts`、`auth-fetch.ts`、`auth-store.ts`、`require-auth.tsx`、`realtime/user-stream/index.ts`）：
  - 已核实 `auth-session.ts:219` 将 `refreshTokens()` 的 `401 || 403` 均视为 `signed_out` 并调用 `clear()`；改为仅 `401` 清盘后，`auth-fetch.ts:127-137` 会把 `retry` 转为可重试合成 `503`，`require-auth.tsx` 与 `offline_cached` 恢复循环可无缝保留已加载界面与本地缓存。
- **iOS 兼容性**（`src/IM/ios/NanoIM/Client/Session.swift`）：
  - 已核实 `Session.swift:541-551` 仅在 `access == nil` 或 `401` 时触发 `refresh()`，`:651-660` 仅在 `status == 401` 时清理 Keychain 并置 `termination = .credentials`（`403` 保留凭据），`install()`（`:666-696`）对同字符串或新 `exp` 的 3 段 JWT `refresh_token` 均兼容。`lan.rs:437` 与 `Session.swift:102` 的 `403` 处理仅位于显式旧 LAN 地址迁移探活中，不清理本地会话。

#### 2. 关键决策、用户约束与架构判断
- **职责与复用判断**：整体架构合理，未引入新组件或新表列，复用了既有 `auth_sessions`、`RefreshFlight`、`append_host_log` 与 iOS 既有 `Session` 实现；未违反 `AGENTS.md` 包边界，符合用户 Q1 选定的「设备级稳定可撤销 Refresh 凭据」方向。
- **并发与状态机闭合**：
  - 登出 vs 在途刷新并发（`auth_routes.rs:129` + `sessions.rs:63, 218`）：登出会移除 `sessions.by_origin` 并递增 `context_epoch`，重登会签发全新 `sid + jti`，在途刷新返回时无法覆写或误删新会话，逻辑闭合。
  - 但 `RefreshFlight` 在同秒稳定 refresh 下的已完成 flight 清理尚未闭合（见 `R1-W4`），`stream_credentials` 在 `IM_ME` 返回 `2xx` 但断流解析失败时的防回落分支尚未闭合（见 `R1-W2`）。
- **五端对齐矩阵与自动化检查**：已实跑 `python3 scripts/docs_check.py`（通过）与 `python3 scripts/check_platform_parity.py --head-ref unit/bugfix-1167-offline-refresh-logout --changed-files ...`（通过），矩阵五端命名与处置口径合法。
- **审查安排与录屏判断**：
  - 关键旅程录屏填「不录」合理（无新增/变更视觉界面或交互布局）。
  - 但本次修复横跨 `apps/im-server`、`apps/desktop`、`src/IM/frontend` 三组件核心重连与登出恢复链路，审查安排仅选 `change-code-review` 且所有证据均为各组件内部单测与桩夹具（`spawn_fake_im` / mocked `fetch` / `app.inject`），缺少跨组件真实 `im-server` ↔ `desktop` 宿主的端到端 `product-journey-review` 验证（见 `R1-C1`）。

#### 3. Delta-Spec 与 Milestone 核实
- `specs/im/auth-tenancy.md` 锚定 canonical target 正确，但改写 Requirement 摘要与 Scenario 时误删了既有「停用」立即失效承诺（见 `R1-W3`）；其余 13 条既有 Scenario 完整保留且未破坏浏览器 Cookie 升级或跨站边界条款。
- `specs/im/desktop-client.md` 锚定 canonical target 正确，完整保留全部 6 条既有 Scenario，新条款未误判合理替代实现。
- `milestones/M1-resilient-refresh/.gitkeep` 骨架合规（单 M1 合理，无预填 tasks/progress），但 M1 文件范围需补充 `apps/desktop/src/host_server/identity.rs` 与 `apps/desktop/src/delivery_receipts.rs`（若修改 `stream_credentials` 签名），并在退出标准中对齐真实跨组件验证与同秒稳定 token 回归。

---

### 历史问题闭环

无（Round 1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] 审查安排遗漏跨组件真实链路 `product-journey-review`，验证证据全部降级为单测与受控桩
- **具体位置**：`docs/changes/bugfix-1167-offline-refresh-logout/design.md` §本次审查安排、§Runbook for Reviewer、§Milestones（`M1-resilient-refresh` 退出标准）
- **证据**：
  1. 本次故障与修复属于典型跨组件用户恢复旅程（`apps/im-server` 协议语义 + `apps/desktop` 宿主/通知守护进程 + `src/IM/frontend` 会话恢复）。
  2. `design.md` §本次审查安排仅安排了单一 `G1`（`change-code-review`），§Runbook for Reviewer 写「无常驻服务」，全部验证证据被拆散为各仓孤立测试：`apps/im-server` 仅跑 `identity.test.ts`（Fastify `inject`）；`apps/desktop` 仅对假 Rust 夹具 `spawn_fake_im`（`apps/desktop/src/host_server/tests/im_fixture.rs`）跑 `cargo test`；`src/IM/frontend` 仅对 `vi.spyOn(globalThis, "fetch")` 跑 `vitest`。
  3. 全计划中**没有任何一条验证把真实 `apps/im-server` 与真实 `apps/desktop` 宿主串联运行**，无法端到端证实真实 `extendProgramSession` JWT（含同秒返回相同字符串、跨秒滑动 `exp`、登出/改密/停用 401）、真实 Desktop `sessions.json` / `desktop-host.log` / 通知守护进程与前端 `auth-session` 之间无协议或状态机错配。按 `change-design-reviewer` 门禁，跨组件用户旅程漏选 `product-journey-review` 或将证据方法降级为纯单测/受控桩属于阻断项。
- **未修后果**：各组件用各自手写 mock 全部变绿，但真实 `im-server` 与 Desktop 宿主对接时（例如真实 JWT 同秒返回、真实 `Set-Cookie`/头校验、真实错误体格式与脱敏日志、真实通知流重连行为）的集成回归可能漏过验收。
- **修订要求**：
  - 在 `design.md` §本次审查安排中纳入 `product-journey-review`（可独立 `G2` 或与 `G1` 分工明确），并在 §Runbook for Reviewer 与 `M1` `[reviewer]` 退出标准中给出隔离启动真实 `apps/im-server` + 真实 `apps/desktop` 宿主（经隔离本地可控故障注入代理转发，零触碰生产）的端到端验收路径：覆盖 (1) `POST /im/v1/auth/refresh` 服务端已提交但代理丢弃回包后重连仍保持登录，(2) 代理返回 `403` 时保留 `sessions.json` 并写入脱敏 `WARN` 日志，(3) 显式登出/改密/停用后立即 `401` 清理 `sessions.json` 与前端状态并写入脱敏 `WARN` 日志，(4) 断网恢复期间真实后台通知守护进程在 `IM_ME` 故障/`5xx` 下零额外 refresh（仍无需打包 DMG/EXE，亦无需录屏）。

#### `R1-W1` [WARNING] Desktop 宿主 `identity.rs` 仍将上游 `GET /im/v1/auth/me` 的 `403` 强行改写为 `401 Invalid or expired session`
- **具体位置**：`design.md` §现状分析、§接口与数据流、§Milestones；实证源码 `apps/desktop/src/host_server/identity.rs:103-107`、`apps/im-server/src/identity-routes.ts:781-785`
- **证据**：
  - `apps/im-server/src/identity-routes.ts:781-785` 中 `GET /im/v1/auth/me` 调用 `identity.authenticateRequest(request, false)`（`requireActive = false`），IM 服务端在 `/im/v1/auth/me` 上**从不返回 `403`**（无效/撤销凭据仅返回 `401`）。
  - 但 `apps/desktop/src/host_server/identity.rs:103-107` 在 `authenticate_at()` 中把 `IM_ME` 收到的 `reqwest::StatusCode::FORBIDDEN` 与 `UNAUTHORIZED` 一并转换为 `StatusCode::UNAUTHORIZED ("Invalid or expired session")`。该函数服务于 `node_admin.rs`、`node_lifecycle.rs`、`work.rs`、`trajectory.rs`、`solo_clone.rs`、`system_actions.rs`。
- **未修后果**：在用户使用手动代理（如本单现场 `http://127.0.0.1:7895`）或 WAF 网关瞬时对 `/im/v1/auth/me` 返回 `403` 时，Desktop 宿主会向前端伪造 `401`，诱发 `authFetch` 不必要地触发 `/im/v1/auth/refresh`，并在刷新后重放仍被代理 `403` 时向界面/调用方暴露伪造的「会话已失效（401）」而非可重试上游错误（`502`/`503`），与本单统一消除「中介 `403` 误判为认证失效」的目标存在遗漏。
- **修订要求**：将 `apps/desktop/src/host_server/identity.rs` 纳入方案与 `M1` 范围，使 `authenticate_at()` 仅在 `UNAUTHORIZED` 时返回 `401`，`FORBIDDEN` 走既有非成功分支（`BAD_GATEWAY` / `SERVICE_UNAVAILABLE`），并补充回归单测。

#### `R1-W2` [WARNING] `stream_credentials()` 签名调整遗漏生产调用方 `delivery_receipts.rs` 且未闭合 `IM_ME` `2xx` 断流解析失败的防回落分支
- **具体位置**：`design.md` §现状分析、§接口与数据流 #3、§Milestones（`M1-resilient-refresh`）；实证源码 `apps/desktop/src/delivery_receipts.rs:172`、`apps/desktop/src/notifications/reads.rs:44-78`
- **证据**：
  1. `design.md` §接口与数据流 #3 要求 `run_single_session_stream_with_receipts` 向 `stream_credentials` 传入 `&mut retry.token`，但未列出并处理另两处调用点：`apps/desktop/src/delivery_receipts.rs:172`（`stream_credentials(&host, &active, None)`）与 `apps/desktop/src/notifications/reads.rs:78`（`stream_read` 中的 `stream_credentials(host, active, None)`），且 `apps/desktop/src/delivery_receipts.rs` 未列入 `M1` 文件范围。
  2. `design.md` §接口与数据流 #3 未明确 `GET /im/v1/auth/me` 返回 `2xx` 但随后 `response.json().await` 因断流失败、或返回 `user["id"] != active.session.user_id` 时的行为；若按原 `reads.rs:53-59` 写法继续落出 `if` 块，将在弱网断流读体失败时仍回退调用 `refresh_stored_session_serialized()`。
- **未修后果**：直接改动 `stream_credentials` 签名会导致 `delivery_receipts.rs` 编译失败（或造成未声明的跨文件改动）；弱网下 `IM_ME` 响应头到达后 body 截断仍会误触发 refresh。
- **修订要求**：
  - 明确 `stream_credentials` 签名及 `delivery_receipts.rs` / `stream_read` 的适配方式（例如新增无 token 刷新入口 `refresh_stream_credentials`，或同步将 `apps/desktop/src/delivery_receipts.rs` 纳入 `M1` 范围）；
  - 在 §接口与数据流 #3 明确：`retry_token` 为 `Some(token)` 时，**仅 `IM_ME` 返回明确 `401`** 才清空 `*retry_token = None` 并触发 refresh；`2xx` 读体/JSON 解析失败保留 `*retry_token` 直接返回 `None`，`user["id"] != active.session.user_id` 直接返回 `None`，均不得回落调用 refresh。

#### `R1-W3` [WARNING] `specs/im/auth-tenancy.md` delta 改写 Requirement 时误删「停用」立即失效契约
- **具体位置**：`docs/changes/bugfix-1167-offline-refresh-logout/specs/im/auth-tenancy.md:7, 21-23`；对照 canonical `docs/specs/im/auth-tenancy.md:13`
- **证据**：
  - Canonical `docs/specs/im/auth-tenancy.md:13` 声明：「退出、**停用**或密码重置后对应会话立即失效。」
  - Delta `specs/im/auth-tenancy.md:7` 将其改写为：「退出、改密、密码重置或设备撤销后对应会话立即失效。」删去了既有的「停用」（`transition(..., "suspend")`），`Scenario: 程序 refresh 滑动续期且可幂等重试;登出与改密立即吊销` 也未保留「停用」。
- **未修后果**：delta 归档合入 canonical spec 后会静默回退「管理员停用成员后会话立即失效」的长期契约保证，且与 `incident.md` 期望口径（「未被用户退出、改密、管理员停用或显式撤销」）不一致。
- **修订要求**：在 `specs/im/auth-tenancy.md` 的 Requirement 概述与对应 Scenario 中保留「停用」（如「退出、停用、改密、密码重置或设备撤销后对应会话立即失效」）。

#### `R1-W4` [WARNING] `sessions.rs` 的 `RefreshFlight` 单飞在同秒稳定 refresh（返回相同 token）及 `503` 后可能误复用已结案 flight，且验证计划未覆盖同字符串 refresh 响应
- **具体位置**：`design.md` §接口与数据流 #2、§Milestones；实证源码 `apps/desktop/src/host_server/sessions.rs:301-340`、`apps/desktop/src/host_server/tests/im_fixture.rs`
- **证据**：
  1. `sessions.rs:301-334` 在 spawned task 完成 `sender.send_replace(Some(result))` 时不清空 `state.refresh_flight`，原实现依赖「刷新后 `entry.refresh_token` 必变为新值（`T1 -> T2`）」来阻止新调用方通过 `active.upgrade().filter(|f| ... && f.refresh_token == entry.refresh_token)` 误入已结束 flight。
  2. 改为 `extendProgramSession` 后，同一秒内刷新会返回**逐字节相同**的 `refresh_token`（相同 `sid`、`jti`、`iat`、`exp`），且上游 `403`（转 `503`）也会保持 `entry.refresh_token` 不变；只要前序等待者尚未释放 `Arc<RefreshFlight>`，后续新调用会加入已结案 flight 并直接读到旧结果（如旧 `503` 或旧访问令牌）。
  3. 现有 `im_fixture.rs` 的 `spawn_fake_im` 始终轮换为不同字符串（`ref-2`、`ref-3`），而 `design.md` 未要求覆盖「IM 返回相同 `refresh_token`（同秒幂等续期）」下的 `RefreshFlight` 与 `persist_auth_session_from_im` 回归用例。
- **未修后果**：同秒连续刷新或 `503` 后快速重试时，后续调用可能拿到已结案旧 flight 的结果而跳过真实重验/重试；且只靠旧旋转式夹具无法测出稳定 token 下的单飞边界。
- **修订要求**：在 `design.md` §接口与数据流 #2 明确在 `RefreshFlight` 复用条件中排除已结案 flight（如检查 `f.result.borrow().is_none()` 或在任务 `send_replace` 前清理 `state.refresh_flight` 槽位），并在 `M1` 回归测试中补充「同字符串/同秒稳定 refresh 响应后下一次读取重新校验」的用例。

---

### Recommendations

- **`R1-R1`（日志脱敏与非活跃 origin 清理日志细节）**：`exchange_refresh_token()` 清洗上游 `401`/`403` 响应摘要时，建议优先解析 JSON `detail` 字段，对非 JSON 响应限定读取上限并按 UTF-8 字符边界（`chars().take(...)`）截断，同时显式剥离请求 `token` 原文及 `eyJ...` / `Bearer ...` 片段，避免异常代理回显请求体或中文多字节截断引发风险；此外 `clear_auth_session_for_origin` 在非活跃 origin 清理掉 `sessions.json` 后也会返回 `false`，建议只要确实删除了对应 origin 的存储会话就记录脱敏 `WARN` 日志，避免切服后的后台 `401` 清理漏记。
- **`R1-R2`（同步过时注释与受影响旧单测预期）**：`src/IM/frontend/src/features/auth/auth-session.ts:368` 的 JSDoc 注释仍写 `signed-out (401/403)` 应同步改为仅 `401`；实现时需留意更新两处依赖旧行为的既有测试：`apps/im-server/tests/identity.test.ts:254`（原本借 `identity.refresh()` 模拟“已消费旧 JWT”测浏览器 Cookie 升级，稳定续期后应改为直接写入不同 `refresh_hash` 模拟历史已轮换会话）与 `apps/desktop/src/notifications/reads.rs:199-203`（原本断言 `IM_ME` `503` 触发 refresh，应翻转为断言零 refresh 且保留 `retry.token`）。
- **`R1-R3`（清理 `identity.ts` 中 `issuePair` 废弃的旋转分支）**：经核查 `apps/im-server/src/identity.ts` 全文件，仅 `refresh()`（`:1129`）向 `issuePair` 传递 `sid`/`oldJti`；抽离 `extendProgramSession(user, sid, jti)` 后可一并移除 `issuePair` 中不再被调用的旋转更新分支，降低后续误用风险。


### Author Resolutions

- **`R1-C1`**: `accepted` — 在 `design.md` §本次审查安排中将 `G1` 扩展为 `change-code-review` + `product-journey-review`，并在 §Runbook for Reviewer 与 `M1` 退出标准中明确基于隔离临时 SQLite 的真实 `apps/im-server` 进程 ↔ loopback 故障注入代理 ↔ 真实 `apps/desktop` 宿主与后台通知守护进程跨进程端到端验证（覆盖 refresh 响应丢失重放、中介 `403` 保会话与脱敏日志、`IM_ME` 故障零 refresh 及显式登出/停用/改密即刻 `401` 清盘）。
- **`R1-W1`**: `accepted` — 将 `apps/desktop/src/host_server/identity.rs` 纳入 `design.md` §现状分析、§接口与数据流 #2、§五端对齐矩阵与 `M1` 范围，明确 `authenticate_at()` 仅在 `UNAUTHORIZED` 返回 `401`，`FORBIDDEN` 走可重试上游故障响应（`503`）且补充回归单测。
- **`R1-W2`**: `accepted` — 在 `design.md` §现状分析、§接口与数据流 #3 与 `M1` 范围补充 `apps/desktop/src/delivery_receipts.rs`，拆出 `refresh_stream_credentials` 供 `delivery_receipts.rs` 与 `stream_read` 调用、`stream_credentials(&mut Option<String>)` 供 `run_single_session_stream_with_receipts` 调用，并显式闭合 `IM_ME` `2xx` 读体/JSON 失败与 `user["id"]` 不匹配均不得回落 refresh 的分支。
- **`R1-W3`**: `accepted` — 在 `specs/im/auth-tenancy.md` 的 Requirement 摘要与两条程序 refresh Scenario 中完整恢复「停用」立即失效契约。
- **`R1-W4`**: `accepted` — 在 `design.md` §接口与数据流 #2 与 `M1` 退出标准中明确 `RefreshFlight` 复用增加 `f.result.borrow().is_none()` 且任务在 `send_replace` 前清理当前 `state.refresh_flight` 槽位，并补充同秒相同 `refresh_token` 及 `503` 后重试的回归用例。
- **`R1-R1`**: `accepted` — 在 `design.md` §接口与数据流 #2 细化日志脱敏规则（优先取 JSON `detail`、UTF-8 字符安全截断、剥离 `token` / `Bearer ...` / `eyJ...` 片段，并对含非活跃 origin 在内的所有实际会话删除均记录脱敏 `WARN` 日志）。
- **`R1-R2`**: `accepted` — 在 `design.md` §接口与数据流 #4 与 `M1` 同步纳入 `auth-session.ts` JSDoc 更新及 `identity.test.ts` / `reads.rs` 受影响既有单测更新。
- **`R1-R3`**: `accepted` — 在 `design.md` §关键决策 #1 与 §接口与数据流 #1 纳入移除 `issuePair()` 中不再使用的旧旋转分支。


---

## Round 2

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `94de0fdd-6fa3-4c6a-b85a-03d6cf39496d`)
- **Review Target**: `docs/changes/bugfix-1167-offline-refresh-logout/`（`design.md`、`specs/im/auth-tenancy.md`、`design-review.md`）
- **review_mode**: `delta`
- **mode_reason**: Round 1 后仅针对 `R1-C1`、`R1-W1`..`R1-W4` 及 `R1-R1`..`R1-R3` 做了有界设计、审查安排、delta-spec 与 milestone 修订，未改变用户需求、核心边界或 milestone 拆分；因此按 delta 模式逐项核实全部历史问题闭环及新增落点/波及面，未变动部分沿用 Round 1 证据。
- **started_at**: `2026-12-26T01:31:29+09:00`
- **completed_at**: `2026-12-26T01:32:20+09:00`
- **duration**: `51s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

---

### Coverage 与证据

- **新增落点与波及面核查（delta 范围）**：
  - `apps/desktop/src/host_server/identity.rs`（`authenticate_at`）：`design.md` §接口与数据流 #2 明确仅 `UNAUTHORIZED` 返回 `401`，`FORBIDDEN` 走可重试 `503 Service Unavailable`，不再伪造认证失效；已同步纳入 §现状分析、§架构总览、§五端对齐矩阵、§本次审查安排与 `M1` 范围。
  - `apps/desktop/src/host_server/sessions.rs`（`RefreshFlight` 槽位清理与日志脱敏）：已核对锁顺序——调用方为 `host_config -> sessions -> refresh_flight`（同步释放后再 `.await`），后台任务在持 `refresh_lock` 后单独短暂获取叶锁 `refresh_flight` 清理匹配槽位（`Weak::ptr_eq`）并先于 `send_replace` 释放，不存在锁序反转或死锁风险；复用过滤加入 `f.result.borrow().is_none()` 彻底杜绝同秒稳定 token 或 `503` 后误入已结案 flight；日志脱敏（JSON `detail` 优先、UTF-8 字符边界截断、剥离 `token` / `Bearer ...` / `eyJ...`、覆盖非活跃 origin 实际清理）闭环。
  - `apps/desktop/src/notifications/reads.rs` + `notifications.rs` + `delivery_receipts.rs`：拆清 `refresh_stream_credentials`（供 `delivery_receipts.rs:172` 与 `reads.rs:78` 使用）与 `stream_credentials(&mut Option<String>)`（供 `run_single_session_stream_with_receipts` 使用），并严格闭合 `IM_ME` `2xx` 断流解析失败与 `user["id"]` 不匹配均不回落 refresh 的分支。
  - 跨进程端到端 Runbook 与检查脚本核实：已实测核对 `apps/im-server/package.json`（`start: "node lib/main.js"`、`build` 产物 `lib/main.js`）、`apps/im-server/src/server.ts:789`（`GET /health`）、`scripts/docs-check` 存在且 `python3 scripts/docs_check.py` 通过（258 maintained Markdown sources, 77 required routes），以及 `python3 scripts/check_platform_parity.py --head-ref unit/bugfix-1167-offline-refresh-logout --changed-files ...`（含全部 8 个计划代码/设计文件）通过。
- **未变动项延续证据**（`retained_from: Round 1`）：
  - `incident.md` 需求与澄清决定（用户 Q1 选定设备级稳定可撤销 Refresh）、`apps/im-server/src/identity.ts` `extendProgramSession` SQL 与 `auth_sessions` 既有表结构兼容性、`src/IM/ios/NanoIM/Client/Session.swift` 零改动兼容性、`src/IM/frontend/src/features/auth/auth-session.ts` 与 `auth-fetch.ts` 仅 `401` 清盘交互、`specs/im/desktop-client.md` 全部 6 条 Scenario 完整保留以及「关键旅程录屏：不录」均未发生实质变化，沿用 Round 1 实证。

---

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — `G1` 纳入 `product-journey-review`，补齐隔离真实 `im-server` ↔ 故障注入代理 ↔ 真实 `desktop` 宿主端到端验证与 Runbook | `design.md` §本次审查安排（`G1` 合并 `change-code-review` + `product-journey-review`）、§Runbook for Reviewer（已核实 `apps/im-server/lib/main.js` 与 `GET /health`、`scripts/docs-check`）、§Milestones `M1` `[reviewer]`/`[worker]` 退出标准完整覆盖丢回包重放、代理 `403` 保会话与脱敏日志、`IM_ME` 故障零 refresh 及真实 `im-server` 登出/停用/改密即刻 `401` 清盘 | `closed` |
| `R1-W1` | `accepted` — `identity.rs` `authenticate_at()` 仅 `401` 返回认证失效，`403` 返 `503` 并纳入 `M1` | `design.md` §现状分析、§架构总览、§关键决策 #3、§接口与数据流 #2、§五端对齐矩阵、§本次审查安排与 `M1` 范围/退出标准均已落位并要求回归单测 | `closed` |
| `R1-W2` | `accepted` — 拆分 `refresh_stream_credentials` 与 `stream_credentials(&mut Option<String>)`，纳入 `delivery_receipts.rs` 并闭合 `2xx` 断流/身份不匹配防回落分支 | `design.md` §现状分析、§接口与数据流 #3（明确全部 3 条大分支与 `2xx` 断流/`user_id` 不匹配返回 `None` 不回落 refresh）、§五端对齐矩阵与 `M1` 范围均已补齐 `apps/desktop/src/delivery_receipts.rs` | `closed` |
| `R1-W3` | `accepted` — `specs/im/auth-tenancy.md` 恢复「停用」立即失效契约 | `specs/im/auth-tenancy.md:7`（「退出、停用、改密、密码重置或设备撤销后对应会话立即失效」）、`:21-23`、`:37-39` 均已完整恢复「停用」且与 `design.md` 及 canonical spec 一致 | `closed` |
| `R1-W4` | `accepted` — `RefreshFlight` 复用增加 `f.result.borrow().is_none()` 且任务在 `send_replace` 前清理槽位，补充同秒同 token 及 `503` 后重试回归 | `design.md` §现状分析、§接口与数据流 #2、§本次审查安排与 `M1` 退出标准均已明确，且已核实 `refresh_flight` 叶锁无死锁风险 | `closed` |
| `R1-R1` | `accepted` — 细化日志脱敏规则并覆盖非活跃 origin 实际清理 | `design.md` §接口与数据流 #2 已完整落实 | `closed` |
| `R1-R2` | `accepted` — 同步 `auth-session.ts` JSDoc 与 `identity.test.ts`/`reads.rs` 受影响既有单测 | `design.md` §接口与数据流 #4 与 `M1` 退出标准已完整落实 | `closed` |
| `R1-R3` | `accepted` — 清理 `issuePair()` 不再使用的旋转更新分支 | `design.md` §关键决策 #1 与 §接口与数据流 #1 已完整落实 | `closed` |

---

### Issues

无。

---

### Recommendations

无。
