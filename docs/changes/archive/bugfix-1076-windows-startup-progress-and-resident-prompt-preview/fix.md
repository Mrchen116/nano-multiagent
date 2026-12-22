# bugfix-1076: 优化 Windows Solo 冷启动分阶段进度体验并路由 prompt.preview 至常驻巡检进程、收紧 Windows 巡检超时预算

## Relations

- Related: bugfix-1065-node-dsh-lifecycle-and-bridge-fixes, refactor-1019-resident-capability-catalog

Platform-Parity-Exempt: 本单仅调整内部节点/IM 巡检超时预算（`packages/product-contracts/src/configuration-rpc.ts`）、DSH 常驻 prompt preview 复用以及 Desktop Solo 本地启动加载页阶段展示，未改动 Web/iOS 客户端业务协议或交互面。

## 原始报告

基于 Windows 真实冷启动与助手设置实测反馈及产品体验决策（Q4 — UX 优先根因修复），需要一并解决两类 Windows 慢启动与长时间无反馈卡死问题：

1. **Solo / 本机团队冷启动体验（W1）**：Windows 首次启动或杀毒软件扫描期间，本地 IM 服务就绪可能超过 90 秒，旧版 90 秒硬超时容易在服务即将就绪前误杀，且加载页缺少真实启动阶段、已等待时长以及 30 秒后的温和安抚与非阻塞「查看本机日志 / 重试」入口。
2. **Prompt 预览常驻化与 Windows 巡检超时收紧（A3）**：`catalog` 已具备常驻快路径，而 `prompt.preview` 每次请求仍冷启动一个全新 DSH 子进程（Windows 中位耗时 ~55s）；同时 `packages/product-contracts/src/configuration-rpc.ts` 将 Windows `startupMs` 设为 30 分钟、`nodeMs` 约 43 分钟（POSIX 的 ~90 倍），导致两个卡住的巡检 worker 即可占满 `maxWorkers = 2` 并无报错挂死全部助手设置 40+ 分钟。

## 现象 / 复现

- Windows 冷启动 Solo 本机团队时，若 AV 扫描导致本地 IM 就绪超过 90 秒，Desktop 在未给出真实阶段与日志入口的情况下直接超时失败；若超过 30 秒仍停留在泛化提示，用户无法判断是否卡死、无法查看实时日志，也无法在启动中直接触发重试。
- 在 Windows 助手设置页触发 `prompt.preview`（含修改技能/工具后重复预览）时，每次均拉起全新 DSH 进程耗时 ~55 秒；一旦巡检 worker 异常挂起，超时需等待 30–43 分钟才释放槽位，期间并发槽位耗尽。

## 根因

1. `apps/desktop/src/local_im.rs` 将 `DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS` 硬编码为 90 秒，且未向 `HostSharedState` / `/desktop/v1/context` 上报实时启动阶段与单调经过时长；`apps/desktop/src/host_server.rs` 在 `Starting` 态不返回 30 秒后的实时日志尾部，`handle_solo_retry` 也仅允许在 `Failed` 态重试。
2. `packages/dsh-integration/src/configuration-inspector.ts` 在 `preview` 完成后立即终止并销毁 worker，未复用已预热的标准常驻巡检进程；`packages/product-contracts/src/configuration-rpc.ts` 中 `windowsInspectionStartupMs = 30 * 60_000`、`managedWorkerMs = 12 * 60_000`，且 `apps/node/src/capability-requests.ts` 未为常驻命中设置独立的 30 秒快速失败上限。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Solo 启动阶段上报、180s 默认硬上限、子进程早退即失败、30s 安抚文案与次要「查看本机日志/重试」交互、以及 `ConfigurationInspector` 常驻 `prompt.preview` 复用/超时驱逐/崩溃降级与 Windows 巡检预算端到端对齐（Product Contracts -> DSH -> Node -> IM -> Desktop）是否完整无回归 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml local_im / solo_startup / seed_preparation_splash / only_im_routes_that_wait_for_inspection`、`pnpm exec vitest run`（`product-contracts`、`desktop/im-proxy-budget`、`dsh-integration`、`node`、`im-server`）与全部 5 项仓库门禁 |

**关键旅程录屏**: 不录：后端巡检常驻进程、超时预算收敛及 Desktop 启动加载页内嵌文案/阶段状态增强，由 Rust 单元测试 + Node VM 渲染断言与 Vitest 集成回归测试完整覆盖。

## 修复

1. **Desktop Solo 冷启动分阶段进度与 180s 硬上限（W1）**：
   - `apps/desktop/src/local_im.rs`：将 `DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS` 提升至 `180` 秒（保留 `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS` 环境变量覆盖与 `1..=600` 裁剪）；新增 `SoloStartupPhase`（`preparing_runtime` / `launching_im` / `waiting_im_ready` / `connecting_node`）与 `SoloStartupProgress` 单调计时器；健康探测失败后在休眠前再次检查 `proc.child.try_wait()` 确保子进程早退即刻失败；`spawn_solo_workspace_startup` 替换旧取消通道时主动触发取消，并在锁内重设启动态与取消检查，防止已取消任务覆盖新重试状态或触发双重启。
   - `apps/desktop/src/host_server.rs`：在 `HostSharedState`、`build_context_payload` 和加载页 `INIT` 中透出 `solo_startup_phase`、`solo_startup_elapsed_ms`、`solo_startup_timeout_secs`；当 Solo 启动超过 30 秒时自动附带实时 `host_log_tail` / `solo_log_tail`；`handle_solo_retry` 支持在 `Starting` 态取消当前慢启动并重新拉起；切服与保活切换路径统一调用 `set_solo_ready()` / `begin_solo_startup_progress()` 避免残留旧计时；加载页展示真实阶段与已等待时长，超过 30 秒展示温和安抚文案并透出非阻塞次要按钮（「查看本机日志」「重试」），点击重试递增 `ctxSeq` 防止旧轮询回写。
2. **常驻 Prompt Preview 与收紧 Windows 巡检预算（A3）**：
   - `packages/product-contracts/src/configuration-rpc.ts`：收紧 Windows 巡检预算至 `startupMs = 150_000`、`managedWorkerMs = 30_000`（冷启动兜底合计 **180s / 3 分钟**）、`workerMs = 30_000`、`residentMs = 30_000`（POSIX `15_000`）、`cleanupMs = 10_000`、`nodeMs = 205_000`、`rpcMs = 210_000`；同步更新 `apps/desktop/src/host_server.rs` 的 `WINDOWS_INSPECTION_RPC_SECS = 210` 及 `apps/node/src/main.ts` 的受管 Windows `RuntimeSupervisor` 健康检查 `dispatchTimeoutMs` 为 `inspectionTimeouts(true).startupMs`（150s）。
   - `packages/dsh-integration/src/{configuration-inspector.ts,index.ts,agent-config.ts,workspace-tools.ts,resident-catalog.ts}`：为无自定义 `profilePatch` / 声明式扩展 / 自定义插件目录的标准 `configuration.preview` 引入可复用常驻巡检 worker（以 `slot.home` 作为进程 `cwd` 避免 Windows 锁工作区目录或串漏 `.env`；通过 `directContextOverride` 绕过 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器并保持 `dsh-agent-context` 开关语义；带 5 分钟空闲回收、同配置复用到同一已预热进程、进程异常退出时无缝回退冷启动、命中超时/取消时立即终止并驱逐释放并发槽位、全局 `invalidate()` 与 `close()` 自动清理），并在 `preview()` 结束后清理临时 `sessions/<previewId>` 目录。
   - `apps/node/src/capability-requests.ts`：为 `residentCatalog` 命中同样绑定 `inspectionTimeouts(...).residentMs` 快速失败上限（Windows 30s / POSIX 15s）。

## 验证

- `pnpm --filter @nano/node... build && pnpm --filter @nano/im-server... build`：全部工作区包构建通过。
- `cargo test --manifest-path apps/desktop/Cargo.toml local_im`、`solo_startup`、`seed_preparation_splash`、`only_im_routes_that_wait_for_inspection`：全部通过（含 180s 默认上限、子进程早退即失败、分阶段进度与 30s 安抚 + 次要日志/重试交互、启动中取消重试）。
- `pnpm exec vitest run packages/product-contracts/tests/inspection-timeouts.test.ts apps/desktop/tests/im-proxy-budget.test.ts apps/node/tests/resident-catalog-and-swr.test.ts apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/catalog-reads.test.ts`：5 个测试文件、37 个用例全部通过。
- `pnpm exec vitest run packages/dsh-integration/tests/resident-prompt-preview.test.ts packages/dsh-integration/tests/configuration-inspection-prewarm.test.ts packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts packages/dsh-integration/tests/configuration-inspector.test.ts`：全部通过（验证常驻 `prompt.preview` 复用同一 worker PID、崩溃回退冷启动、超时即杀并释放槽位、原有限时与清理契约无回归）。
