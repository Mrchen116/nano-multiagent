# bugfix-1076: 优化 Windows Solo 冷启动体验（分阶段进度 + 老用户秒开离线缓存）并路由 prompt.preview 至常驻巡检进程、收紧 Windows 巡检超时预算

## Relations

- Related: bugfix-1065-node-dsh-lifecycle-and-bridge-fixes, refactor-1019-resident-capability-catalog

Platform-Parity-Exempt: 本单仅调整内部节点/IM 巡检超时预算（`packages/product-contracts/src/configuration-rpc.ts` 及同步生成的 `NativeHTTPValidation.js`）、Desktop 本地宿主上下文可选诊断字段（`packages/product-contracts/src/desktop-http.ts` / `apps/desktop/src/generated_desktop_http.rs`）、DSH 常驻 `prompt.preview` 复用以及 Desktop Solo 本地启动加载页与老用户离线缓存秒开状态条（仅在 Crewden Desktop Solo 模式激活，Web 与 iOS 客户端无本地 Solo IM 启动流程，不涉及跨端功能改动）。

## 原始报告

基于 Windows 真实冷启动与助手设置实测反馈及产品体验决策（Q4 — UX 优先根因修复），需要一并解决三类 Windows 慢启动与长时间无反馈卡死问题：

1. **Solo / 本机团队冷启动体验（W1）**：Windows 首次启动或杀毒软件扫描期间，本地 IM 服务就绪可能超过 90 秒，旧版 90 秒硬超时容易在服务即将就绪前误杀，且加载页缺少真实启动阶段、已等待时长以及 30 秒后的温和安抚与非阻塞「查看本机日志 / 重试」入口。
2. **Solo 老用户离线缓存秒开（W1-Returning）**：已有本地 Solo 会话与缓存资料的回访用户每次冷启动仍被静态加载页阻塞等待本地 IM 就绪，无法先秒开主聊天界面浏览历史记录与撰写草稿，再在本地 IM 就绪后无刷新平滑切回在线。
3. **Prompt 预览常驻化与 Windows 巡检超时收紧（A3）**：`catalog` 已具备常驻快路径，而 `prompt.preview` 每次请求仍冷启动一个全新 DSH 子进程（Windows 中位耗时 ~55s）；同时 `packages/product-contracts/src/configuration-rpc.ts` 将 Windows `startupMs` 设为 30 分钟、`nodeMs` 约 43 分钟（POSIX 的 ~90 倍），导致两个卡住的巡检 worker 即可占满 `maxWorkers = 2` 并无报错挂死全部助手设置 40+ 分钟。

## 现象 / 复现

- Windows 冷启动 Solo 本机团队时，若 AV 扫描导致本地 IM 就绪超过 90 秒，Desktop 在未给出真实阶段与日志入口的情况下直接超时失败；若超过 30 秒仍停留在泛化提示，用户无法判断是否卡死、无法查看实时日志，也无法在启动中直接触发重试。
- 已初始化过 Solo 本机团队的老用户重新打开 Desktop 时，即使本地已持久化 Solo 会话与缓存聊天记录，仍被迫停留在静态加载页直到本地 IM 启动完毕，无法在 1 秒内进入主界面看历史或写草稿。
- 在 Windows 助手设置页触发 `prompt.preview`（含修改技能/工具后重复预览）时，每次均拉起全新 DSH 进程耗时 ~55 秒；一旦巡检 worker 异常挂起，超时需等待 30–43 分钟才释放槽位，期间并发槽位耗尽。

## 根因

1. `apps/desktop/src/local_im.rs` 将 `DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS` 硬编码为 90 秒，且未向 `HostSharedState` / `/desktop/v1/context` 上报实时启动阶段与单调经过时长；`apps/desktop/src/host_server.rs` 在 `Starting` 态不返回 30 秒后的实时日志尾部，`handle_solo_retry` 也仅允许在 `Failed` 态重试。
2. `apps/desktop/src/host_server.rs` 的 `handle_static_or_spa` 对所有 `!is_workspace_ready` 的 Solo 请求一律拦截返回静态加载页，未区分已有有效持久化 Solo 会话的老用户；且 `/im/v1/*` 代理与刷新端点在 Solo 启动期间未快速返回 `503` JSON，`local_im.rs` 在 Solo 就绪后无条件触发 `reload_webview(None)` 会打断已挂载 SPA 中的草稿；前端亦缺少在主界面顶部承载 Solo 启动阶段/30s 安抚/失败重试并在 `ready` 时自动触发 `retryOfflineSessionNow()` 的非阻塞状态条。
3. `packages/dsh-integration/src/configuration-inspector.ts` 在 `preview` 完成后立即终止并销毁 worker，未复用已预热的标准常驻巡检进程；`packages/product-contracts/src/configuration-rpc.ts` 中 `windowsInspectionStartupMs = 30 * 60_000`、`managedWorkerMs = 12 * 60_000`，且 `apps/node/src/capability-requests.ts` 未为常驻命中设置独立的 30 秒快速失败上限。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Solo 启动阶段上报、180s 默认硬上限、子进程早退即失败、30s 安抚文案与次要「查看本机日志/重试」交互、老用户离线缓存秒开（Rust SPA 放行/快速 503/免整页重载 + 前端顶部非阻塞状态条/自动 `offline_cached -> online` 平滑升级/零重复离线提示）、以及 `ConfigurationInspector` 常驻 `prompt.preview` 复用/超时驱逐/崩溃降级与 Windows 巡检预算端到端对齐（Product Contracts -> DSH -> Node -> IM -> Desktop -> Frontend）是否完整无回归 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- local_im solo_startup seed_preparation_splash only_im_routes_that_wait_for_inspection`、前端 `npx tsc -b` 与 `vitest`（`src/desktop/`、`offline-resilience`、`auth-gate`、`connection-notice`、`chat-offline-cache`、`i18n`）、后端 `vitest`（`product-contracts`、`desktop/im-proxy-budget`、`dsh-integration`、`node`）及全部 5 项仓库门禁与 `pnpm run check:client-contracts` |

**关键旅程录屏**: 不录：后端巡检常驻进程、超时预算收敛、Desktop Solo 启动加载页与老用户离线缓存秒开状态条由 Rust 单元测试 + Node VM 渲染断言 + 前端 React Testing Library / Vitest 回归测试完整覆盖。

## 修复

1. **Desktop Solo 冷启动分阶段进度与 180s 硬上限（W1）**：
   - `apps/desktop/src/local_im.rs`：将 `DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS` 提升至 `180` 秒（保留 `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS` 环境变量覆盖与 `1..=600` 裁剪）；新增 `SoloStartupPhase`（`preparing_runtime` / `launching_im` / `waiting_im_ready` / `connecting_node`）与 `SoloStartupProgress` 单调计时器；健康探测失败后在休眠前再次检查 `proc.child.try_wait()` 确保子进程早退即刻失败；`spawn_solo_workspace_startup` 替换旧取消通道时主动触发取消，并在锁内重设启动态与取消检查，防止已取消任务覆盖新重试状态或触发双重启。
   - `apps/desktop/src/host_server.rs`：在 `HostSharedState`、`build_context_payload` 和加载页 `INIT` 中透出 `solo_startup_phase`、`solo_startup_elapsed_ms`、`solo_startup_timeout_secs`、`solo_log_path`；当 Solo 启动超过 30 秒时自动附带实时 `host_log_tail` / `solo_log_tail`；`handle_solo_retry` 支持在 `Starting` 态取消当前慢启动并重新拉起；切服与保活切换路径统一调用 `set_solo_ready()` / `begin_solo_startup_progress()` 避免残留旧计时；加载页展示真实阶段与已等待时长，超过 30 秒展示温和安抚文案并透出非阻塞次要按钮（「查看本机日志」「重试」），点击重试递增 `ctxSeq` 防止旧轮询回写。
2. **Desktop Solo 老用户离线缓存秒开与无刷新平滑上线（W1-Returning）**：
   - `apps/desktop/src/host_server.rs` & `apps/desktop/src/local_im.rs`：新增 `has_returning_solo_session()` 与 `can_boot_solo_offline_cache()`，校验 `solo://local` 存在非空 `refresh_token` 且 `cached_user` 通过 `valid_desktop_boot` 与 `membership_status == "active"` 校验；当 `workspace_mode == "solo"` 且 `seed_ready == true` 时，老用户访问 `/` 直接放行 `handle_static_or_spa` 秒开 React SPA（首次安装或 `seed_ready == false` 或缓存用户损坏时仍走原有分阶段加载页）；Solo 处于 `Starting`/`Failed` 期间，`/im/v1/*`、`/im/v1/auth/*` 与 `/im/ws/*` 通过 `solo_startup_unavailable_detail()` 立即返回 HTTP `503` JSON，避免慢速回环 TCP 超时且不清除已持久化会话；老用户 Solo 启动完成后仅推送 `notify_host_context_updated()` 而跳过 `reload_webview(None)`，避免刷新重载丢草稿（seed 解包完成后若满足老用户秒开则一次性切换进 SPA）。
   - `packages/product-contracts/src/desktop-http.ts` & `apps/desktop/src/generated_desktop_http.rs`：在 `/desktop/v1/context` 响应契约中补充可选字段 `solo_startup_phase`、`solo_startup_elapsed_ms`、`solo_startup_timeout_secs`、`solo_log_path`、`host_log_tail`、`solo_log_tail` 并重新生成 Rust 校验器；同步刷新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 保持 `check:client-contracts` 一致。
   - `src/IM/frontend/src/desktop/desktop-solo-startup.ts`、`src/IM/frontend/src/realtime/user-stream/connection-notice.tsx`、`src/IM/frontend/src/features/chat/chat-workspace-page.tsx`、`src/IM/frontend/src/features/auth/auth-session.ts`、`src/IM/frontend/src/i18n/{zh,en}.json` & `src/IM/frontend/src/styles/global.css`：新增轻量 Solo 启动监控 store/hook，在 Solo `starting` 期间按 1.5s 温和轮询 `/desktop/v1/context`（并监听 `crewden:host-context-updated` 事件），复用顶部 `.im-stream-notice` 槽位展示非阻塞分阶段状态（30s 后附温和安抚及「查看本机日志」「重试」，`failed` 时展示原因与「查看本机日志」「重试启动」调用 `POST /desktop/v1/solo/retry`），替代通用「当前离线 / 网络代理」提示并在聊天空态与历史状态中消除「当前离线」冲突文案；在 `solo_startup_state` 转为 `ready` 瞬间自动调用 `retryOfflineSessionNow()`（并在 `auth-session.ts` 中补齐 `pendingRetry` 避免撞上在途 `503` 刷新时多等 2s 退避），以零刷新、零卸载、零丢草稿完成 `offline_cached -> online` 平滑过渡。
3. **常驻 Prompt Preview 与收紧 Windows 巡检预算（A3）**：
   - `packages/product-contracts/src/configuration-rpc.ts`：收紧 Windows 巡检预算至 `startupMs = 150_000`、`managedWorkerMs = 30_000`（冷启动兜底合计 **180s / 3 分钟**）、`workerMs = 30_000`、`residentMs = 30_000`（POSIX `15_000`）、`cleanupMs = 10_000`、`nodeMs = 205_000`、`rpcMs = 210_000`；同步更新 `apps/desktop/src/host_server.rs` 的 `WINDOWS_INSPECTION_RPC_SECS = 210` 及 `apps/node/src/main.ts` 的受管 Windows `RuntimeSupervisor` 健康检查 `dispatchTimeoutMs` 为 `inspectionTimeouts(true).startupMs`（150s）。
   - `packages/dsh-integration/src/{configuration-inspector.ts,index.ts,agent-config.ts,workspace-tools.ts,resident-catalog.ts}`：为无自定义 `profilePatch` / 声明式扩展 / 自定义插件目录的标准 `configuration.preview` 引入可复用常驻巡检 worker（以 `slot.home` 作为进程 `cwd` 避免 Windows 锁工作区目录或串漏 `.env`；通过 `directContextOverride` 绕过 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器并保持 `dsh-agent-context` 开关语义；带 5 分钟空闲回收、同配置复用到同一已预热进程、进程异常退出时无缝回退冷启动、命中超时/取消时立即终止并驱逐释放并发槽位、全局 `invalidate()` 与 `close()` 自动清理），并在 `preview()` 结束后清理临时 `sessions/<previewId>` 目录。
   - `apps/node/src/capability-requests.ts`：为 `residentCatalog` 命中同样绑定 `inspectionTimeouts(...).residentMs` 快速失败上限（Windows 30s / POSIX 15s）。

## 验证

- `pnpm install --prefer-offline && pnpm --filter @nano/node... build && pnpm --filter @nano/im-server... build && pnpm run check:client-contracts`：全部工作区包构建与客户端契约一致性校验通过。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- local_im solo_startup seed_preparation_splash only_im_routes_that_wait_for_inspection`：14/14 用例全部通过（覆盖 180s 默认上限、子进程早退即失败、分阶段进度与 30s 安抚 + 次要日志/重试交互、启动中取消重试、老用户 SPA 秒开、全新安装/未解包/坏缓存回落加载页、`Starting`/`Failed` 期间 `/im/v1/*` 与 `/im/v1/auth/refresh` 快速 503 且保留会话、就绪后恢复代理）。
- `cd src/IM/frontend && npm ci --prefer-offline && npx tsc -b && npx vitest run src/desktop/ src/features/auth/offline-resilience.test.tsx src/features/auth/auth-gate.test.tsx src/realtime/user-stream/connection-notice.test.tsx src/features/chat/chat-offline-cache.test.tsx src/i18n/i18n.test.ts`：全部通过（覆盖老用户 `starting` 秒开主界面与草稿保留、30s 安抚与日志展开、`starting -> ready` 自动调用 `retryOfflineSessionNow()` 平滑上线、在途 `503` 竞态即刻重刷、`failed` 态日志与 `POST /desktop/v1/solo/retry` 恢复及零重复离线提示）。
- `pnpm exec vitest run packages/product-contracts/tests/inspection-timeouts.test.ts packages/dsh-integration/tests/resident-prompt-preview.test.ts packages/dsh-integration/tests/configuration-inspector.test.ts apps/node/tests/resident-catalog-and-swr.test.ts apps/desktop/tests/im-proxy-budget.test.ts`：全部通过。
