# feat-859: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md) 及 3 份 delta-spec（`specs/im/{web-chat-ux,auth-tenancy,desktop-client}.md`）
- 实际 `executed_base` / `validated_at`：`5507e878b1aa13a5b18a7950f0cad737e4088e9e` (`origin/develop`) / `e84870283d3015c7ef739d0a4b37bb66e4d6aef8`（Round 1）→ `82ba1c430823b2aadedcb71656d209400f1b05d9`（Round 2 复验关闭）
- 最终 `effective_base` / `effective_through` 与保留依据：`5507e878b1aa13a5b18a7950f0cad737e4088e9e` / `82ba1c430823b2aadedcb71656d209400f1b05d9`（后续仅追加本报告、canonical spec 归并及 unit 归档，无代码行为变化；G1 与 G2 结论有效保留）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1 代码正确性、契约安全、双隔离边界与最终 delta-spec 校对 | `change-code-review`，独立只读子代理（`39939830-4904-4fff-9f66-d48fb2e800f5`），`full` + `corrected-delta`（`e84870283`）→ `closure` + `patch`（`82ba1c430`） | `pass` | Round 1 发现 `G1-C1`、`G1-W1`、`G1-W2` 及 `G1-I1`/`G1-I2`，确认 3 份 delta-spec 全部 `aligned`；主 Agent 修复并补充 3 项回归测试后，Round 2 独立只读复验 `e84870283..82ba1c430` 确认全部关闭（`0 CRITICAL` / `0 WARNING` / `0 INFO`）。共享验证证据：`@nano/product-contracts` 构建/类型/`check:client-contracts`/58 单测 PASS；`GITHUB_BASE_REF=develop pytest -m "not e2e" -q tests/contract/` 55 passed；`cargo test --manifest-path apps/desktop/Cargo.toml` 40 passed（3 项需实时 IM 的 ignored 集成测试按既有策略跳过）；前端 `tsc -b`、`vite build`、全量 Vitest 157 files / 1529 tests PASS（`667fd86fe`）及修复后定向 17 files / 141 tests + `test_test_naming_and_size_contract.py` PASS（`82ba1c430`）。 |
| G2 真实隔离栈 Chromium 交互与桌面/移动视觉体验验证 | `product-journey-review` + `frontend-experience-review`，主 Agent 自检（真实隔离 IM + Gateway E2E 栈 + Playwright Chromium，桌面 `1280×800` 与移动 `390×844` 实图核验） | `pass` | 在独立临时目录运行 `./scripts/e2e-up.sh --wt <tmp>` 启动真实 IM (`127.0.0.1:63704`) 与 Gateway，Chromium 实测全部 5 条旅程通过：零令牌 `im_cached_profile_v1` 且无 `im_auth_v1`；PA 5s 轮询单次 503 静默；WS `<5s` 闪断静默自愈；`>5s` 持续断网顶部轻提示无「重新登录」且 `online` 自动消失；已登录离线刷新呈现缓存会话列表、点击未缓存会话留主壳诚实提示离线、服务端删除后重连无缝移除；Desktop 未登录离线 `/chat` 与 `/login` 均呈现完整样式 `AuthRecoveryScreen` + `DesktopServerBar` 且 `online` 自动恢复。实图检查发现移动端 `.chat-history-status .im-btn` 换行，已于 `e84870283` 补齐 `white-space: nowrap; flex-shrink: 0`。限制：Desktop 原生 Tauri 壳层 `cached_user` 注入通过 Rust 单元测试（`host_server::tests::boot_script_injects_cached_user_on_session_and_degrades_cleanly_on_corrupt_data`）与 Chromium `window.__CREWDEN_DESKTOP__` 注入组合验证，未启动原生 Tauri GUI 进程。 |

## Findings 与关闭

### `G1-C1` [CRITICAL] [CONFIRMED] — `closed`
- **位置**：`src/IM/frontend/src/features/auth/require-auth.tsx:15,61`
- **触发与影响**：`offline_cached` 恢复进入 `setSession(session, true)` 时，本地 `verified` state 在 `useEffect` 执行前仍为 `null`，导致同步渲染命中 `if (verified !== user.id) return null;` 瞬间卸载 `<App />` 一帧（闪白并丢弃页面状态）。
- **Resolution**：`RequireAuth` 订阅 `verifiedAt` 并改为 `if (verified !== user.id && verifiedAt === null) return null;`，并在 `auth-gate.test.tsx` 增加 `mountCount === 1, unmountCount === 0` 回归测试（提交 `82ba1c430`）。
- **独立关闭依据**：独立只读 reviewer `39939830-4904-4fff-9f66-d48fb2e800f5` 于 `82ba1c430` 核实实现与测试并标记 `closed`。

### `G1-W1` [WARNING] [CONFIRMED] — `closed`
- **位置**：`src/IM/frontend/src/desktop/use-desktop-updater.ts:85,116-129`
- **触发与影响**：Desktop `offline_cached` 态下 `localInspectQuery` 与 `nodesQuery` 未门控 `hasAccessToken`，导致命中合成 `503` 并污染共享 `["settings", "nodes"]` 状态。
- **Resolution**：在 `useDesktopUpdater` 中读取 `hasAccessToken` 并门控 `localInspectQuery` 与 `nodesQuery`（含 `refetchInterval`），在 `chat-offline-cache.test.tsx` 增加 Desktop 模式离线零 `/im/v1/` 与 `/desktop/local-node` 请求回归测试（提交 `82ba1c430`）。
- **独立关闭依据**：独立只读 reviewer `39939830-4904-4fff-9f66-d48fb2e800f5` 于 `82ba1c430` 核实并标记 `closed`。

### `G1-W2` [WARNING] [CONFIRMED] — `closed`
- **位置**：`src/IM/frontend/src/features/auth/auth-session.ts:24,232-265,304`
- **触发与影响**：离线刷新在途时并发触发 `online` / `visibilitychange` / 手动重试会导致双协程恢复、重复递增 `attemptIndex` 并覆盖孤儿 `retryTimer`。
- **Resolution**：为 `OfflineRecoveryController` 增加 `inFlight` 门控与调度前防御性 `clearTimeout`，并在 `auth-session.test.ts` 增加并发触发去重回归测试（提交 `82ba1c430`）。
- **独立关闭依据**：独立只读 reviewer `39939830-4904-4fff-9f66-d48fb2e800f5` 于 `82ba1c430` 核实并标记 `closed`。

### `G1-I1` & `G1-I2` [INFO] [CONFIRMED] — `closed`
- **位置**：`src/IM/frontend/src/features/chat/chat-list-cache.ts:23-38`、`src/IM/frontend/src/features/chat/use-membership-cache.ts:43,59`
- **Resolution**：`chat-list-cache.ts` 增加单调 `originGeneration` 并合入 `getChatCacheGeneration(userId)`；`use-membership-cache.ts` 在 `await listConversations()` 之前捕获 `cacheGen`（提交 `82ba1c430`）。
- **独立关闭依据**：独立只读 reviewer `39939830-4904-4fff-9f66-d48fb2e800f5` 于 `82ba1c430` 核实并标记 `closed`。

当前无存活 findings。

## 流程收口

- **重要目标和关键设计覆盖**：`spec.md` 与 `design.md` 全部 M1 目标已完整实现并验证（跨重连 5s 静默宽限与低打扰顶部条、`online`/切回前台重连、PA 5s 轮询单次抖动静默、零令牌资料快照与 Desktop `sessions.json` `cached_user`、IndexedDB v3 200 条会话列表与 PA 缓存、全壳层在线门控与 `authFetch` 合成 503、撤权/退登/停用/后台吊销清理与切服/成员升级保留、`<AuthRecoveryScreen>` 消除裸文本白屏）。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：独立 G1 审查确认 `specs/im/{web-chat-ux,auth-tenancy,desktop-client}.md` 与最终实现及 canonical spec 完全对齐（`pass`），已归并至 `docs/specs/im/{web-chat-ux,auth-tenancy,desktop-client}.md`（`docs/specs/im/spec.md` 无变更）。
- **版本变化后保留 / 补验的判断与依据**：`82ba1c430` 修复 `G1-C1/W1/W2/I1/I2` 后已重跑 `tsc -b`、`vite build`、17 份受影响 Vitest 测试文件（141 tests）、`test_test_naming_and_size_contract.py` 及独立 G1 复验关闭；Rust 与共享契约未改动，保留 `667fd86fe` 验证结论。
- **测试资源回收结果**：隔离 E2E 栈已由 `./scripts/e2e-down.sh` 停止，监听端口 `63704` 经 `lsof` 核实已释放，临时运行目录已删除；本地构建产物 `src/IM/frontend/dist/` 已清理且未提交；开发 worktree 按规则保留至 PR 合入后清理。
- **交付范围与剩余事项**：推送 `unit/feat-859-desktop-offline-resilience` 并创建目标为 `develop` 的 PR；不自动 merge，不改动生产服务。
