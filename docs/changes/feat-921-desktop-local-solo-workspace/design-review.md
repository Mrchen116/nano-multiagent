# Design Review Report — `feat-921-desktop-local-solo-workspace`

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `a1f3105c-22a9-4d68-959b-dc30d980e814`)
- **target**: `docs/changes/feat-921-desktop-local-solo-workspace/` (`spec.md`, `design.md`, `specs/im/desktop-client.md`, `specs/im/auth-tenancy.md`, `specs/im/spec.md`, `M1/.gitkeep`)
- **baseline_verified**: `origin/develop` (`d2435b33e1ffe7c06b11f33cadad95e8e98e5761`, 本地 `develop` 滞后 80 commits，本轮全部现状与 canonical spec 核实均以 `origin/develop` 为准)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核验现状断言、需求与用户约束、架构红线与职责边界、接口/安全/热更新/前端体验、delta-spec、审查编组、Runbook 与 Milestone 退出标准。
- **started_at**: `2026-12-10T14:33:16+09:00`
- **completed_at**: `2026-12-10T14:41:16+09:00`
- **duration**: `8m0s`

### Verdict

**Issues Found** — **4 CRITICAL / 4 WARNING**（另有 3 条可选 Recommendations，不阻断）

### Coverage 与证据

1. **现状断言与真实产品入口核实（对照 `origin/develop`）**：
   - 核实 `scripts/desktop_archive_graph.py`、`scripts/build-desktop-archives.py`、`packaging/desktop/layout.mjs`、`apps/im-server/package.json`：确认 `build_graph()` 当前仅以 `apps/node` 为根，且 `sharp` 的平台二进制依赖在 `.pnpm` 虚拟存储内作为可选依赖解析，macOS arm64 / Windows x64 `foreign_parts` 不误剪当前平台二进制，`apps/im-server` 构建产物 `lib/schema.sql` 随 `lib/` 一并收集。但发现 `.github/workflows/desktop-candidate.yml` `paths` 遗漏 `apps/im-server/**` 与 `scripts/desktop_archive_graph.py`，且现有冒烟流程将受默认 Solo 行为影响（见 `R1-W3`）。
   - 核实 `apps/desktop/src/`（`config.rs`、`lib.rs`、`host_server.rs`、`local_node.rs`、`updater.rs`、`tray.rs`、`notifications.rs`、`read_history.rs`、`generated_desktop_http.rs`）与 `apps/node/src/`（`cli.ts`、`local-admin-cli.ts`、`local-connection.ts`、`local-admin.ts`）：发现 `desktop-http.ts` 路由前缀、方法与 `updater.rs` 检查端点存在事实错配（`R1-C3`），`solo://local` 逻辑键与 `http://127.0.0.1:<port>` 运行地址未拆清且遗漏 `local-admin --config`（`R1-C1`），前台首启直接进入 `/chat` 无法到达 `/onboarding`、异步解包状态机未对齐、30 天刷新令牌过期会锁死本机用户（`R1-C2`），以及托盘退出与崩溃后残留 `Solo IM` 可能导致 SQLite 双开写损坏（`R1-C4`）。
   - 核实 `apps/im-server/src/`（`main.ts`、`server.ts`、`auth-config.ts`、`identity.ts`、`identity-routes.ts`、`install.ts`、`official-release.ts`、`node-updates.ts`、`db.ts`）：确认 `IM_OFFICIAL_RELEASE_FALLBACK`、`isReservedUsername`（不保留 `"local"`）与 `/install/manifest.desktop-*.json` 的 503 `"not published"` 离线降级真实存在；发现 `preHandler` 豁免、`identity.isSetupRequired()` 互斥、密钥最小长度及宿主代理阻断需补全（`R1-W2`）。
   - 核实 `src/IM/frontend/src/`（`desktop/*`、`features/home/public-home-page.tsx`、`features/onboarding/onboarding-page.tsx`、`app/shell/user-menu.tsx`、`features/settings/account/account-page.tsx`、`features/personal-agent/personal-agent-dialog.tsx`、`features/me/me-page.tsx`、`features/settings/agents/*`）：发现登录态双向切服入口错配与多租户/密码安全面盘点遗漏（`R1-W1`）。
2. **需求覆盖与用户约束**：
   - `spec.md` 5 个场景、4 条验收 Requirement 与 Q1–Q3 澄清（Unit 1/2/3 分期、复用 `/onboarding` 的模型配置 → PA 简便配置页）整体边界清晰，未发现范围膨胀或越期实现。
   - 但当前 `design.md` 无法兑现场景 1（首次打开落到 `/chat` 而非 `/onboarding`）、场景 2/3（登录态不退出账号双向切服及隐藏账户密码/团队空间项）、场景 4（Solo 热更新在 `updater.rs` 无法通过 `begin_node_update` 执行，及 30 天令牌过期锁死）与场景 5（异步解包与 Solo 启动失败诊断页衔接未收口）。
3. **架构职责、依赖红线与复用判断**：
   - 核实 `SPEC.md` 与 `tests/contract/test_runtime_dependency_contract.py`：`apps/desktop` 不源码 import `apps/im-server`、`apps/node`、`packages/personal-assistant` 或 `@deepseek-ai/*`，而是与 `apps/node` 同样通过内置 Node 24 子进程托管 `apps/im-server/lib/main.js` 并经 HTTP/WS + `@nano/product-contracts` 通信，**不触碰架构依赖红线**。
   - **复用评估**：将 `apps/im-server` 并入既有双归档（D1）、复用 `apps/im-server` + `node:sqlite` + `IM_OFFICIAL_RELEASE_FALLBACK=1`（D3/D6）、复用 `local-admin connect` 与既有 `/onboarding`（D3/D5）方向合理，避免了引入第三套归档、第二套认证体系或重写独立向导的维护成本。
   - **职责缺口**：Rust 宿主承担 Solo IM 生命周期监管后，必须把“逻辑存储键 vs 运行时回环地址”的边界收口在 `apps/desktop`（并复用 `apps/node` 已有的 `--config` 覆盖能力），以及在 `updater.rs` 内为 Solo 模式提供独立于 `begin_node_update` 的本机协调切换路径。
4. **前端体验与原型边界判断（含 `frontend-experience-review` 设计视角）**：
   - 依据 `prototype-and-runbook.md`：本项目在前期讨论已基于 `crewden-solo-team-prototype.html` 对齐整体心智，核心工作流复用现有 `/onboarding`、`UserMenu`、`DesktopServerBar` 与宿主启动页，因此**不因无新 `prototype.html` 阻断**。
   - 但登录态工作区切换入口（Solo 的「连接团队 / 自建服务器」与 Remote 的「切换到本机工作区」）、Solo 启动失败诊断页的宿主归属与交互动作，以及 `AccountPage`/`PersonalAgentDialog`/`MePage` 的精简范围直接影响用户能否完成目标，属于实质体验设计缺口，已归入 `R1-C2` 与 `R1-W1`。
5. **Agent Context 影响判断**：
   - 确认本 unit 不涉及提示词、工具 schema、内置 Skill 或记忆/上下文注入逻辑，无 Agent Context 影响，作者判断准确。
6. **Delta-spec 锚点与五端对齐矩阵**：
   - `specs/im/desktop-client.md` 锚定 `docs/specs/im/desktop-client.md`（`origin/develop` 现有 9 条 Requirement，新增 1 条 → 10）；`specs/im/auth-tenancy.md` 锚定 `docs/specs/im/auth-tenancy.md`（现有 23 条 Requirement，新增 1 条 → 24）；`specs/im/spec.md` 计数更新（`23 → 24`、`9 → 10`）与 `origin/develop` 完全一致。
   - 检验可替代实现兼容性：两条 ADDED Requirement 均围绕用户可观察结果与安全不变量编写，未把非必要实现细节锁死在契约层；仅需在 `design.md` 补清 `POST /im/v1/auth/setup` 与 `IM_SOLO_MODE=1` 的互斥实现细节（`R1-W2`）。
   - 五端对齐矩阵（Web `shared`、Desktop macOS/Windows `native-sync`、iOS `platform-exempt` 同步 `GeneratedContracts.swift` / `NativeHTTPValidation.js`、Node `shared`）分类准确，与架构边界一致。
7. **审查编组、Runbook 与 Milestone 退出标准**：
   - 审查编组 G1（`change-code-review`）与 G2（`product-journey-review` + `frontend-experience-review` 共享隔离现场）划分合理，符合 `skill-composition.md`。
   - Runbook 存在健康检查 URL 错误（`/_crewden/desktop/internal/status` 应为 `/desktop/internal/status`，归入 `R1-C3`）；M1 范围需补入 `.github/workflows/desktop-candidate.yml`（`R1-W3`）。
   - 一次性部署迁移：确无生产数据库或配置迁移需求，判断正确。

### 历史问题闭环

N/A（Round 1 首次审查）。

---

### Issues

#### CRITICAL

- **`R1-C1`：逻辑存储键 `solo://local` / `solo-local` 与运行时回环地址 `http://127.0.0.1:<port>` 未分离收口，且遗漏 `local-admin --config` 接线**
  - **位置**：`design.md` D2（第 68–73 行）、接口与数据流 §2（第 133–136 行）
  - **证据（`origin/develop`）**：
    1. `apps/desktop/src/local_node.rs::run_local_admin_sync`（第 1178–1196 行）仅向 `apps/node/lib/cli.js local-admin` 传递 `--origin <im_origin>` 而未传 `--config`。在 `apps/node/src/local-connection.ts::connectionConfigPathForOrigin`（第 20–29 行）中，只要未传 `explicitConfigPath`，Node 就会按 `sha256(url.origin)[..16]` 读写 `connections/<hash>/config.yaml`（尽管 `apps/node/src/cli.ts:36-41` 已支持 `--config` 参数）。仅在 Rust `DesktopPaths` 新增 `connection_dir_for_context` 不会改变 `local-admin` 实际读写的目录。
    2. `apps/desktop/src/local_node.rs::stop_all_managed_local_nodes`（第 588–603 行）遍历 `sessions.by_origin` 并直接将 key 传给 `paths.desktop_active_path(&im_origin)`（内部调用仅接受 `http://`/`https://` 的 `normalize_im_origin`）与 `run_local_admin_sync`；若 `sessions.by_origin` 使用键 `solo://local`，该函数会直接报错跳过。
    3. `apps/desktop/src/updater.rs`（`by_origin`、`desktop_ui_active.json`、`advertised_manifest_path`、`startup_backups`）、`apps/desktop/src/notifications.rs`（`ActiveDaemonSession.im_origin` 同时用于 HTTP/WS 请求和 `notification_scope` 哈希）以及前端 `src/IM/frontend/src/desktop/desktop-context.ts::desktopScopedKey`（第 175–177 行，按 `getDesktopImOrigin()` 隔离草稿、引导状态、离线列表缓存与乐观发送）均把 `im_origin` 同时用作网络目标与持久化键。
  - **未修后果**：Solo 节点实际写入 `connections/<sha256(127.0.0.1:18011)>/config.yaml` 而非 `connections/solo-local/config.yaml`；一旦端口冲突避让至 `18012`，节点绑定、热更新指针、前端草稿与引导进度全部孤立丢失，且退出时 `stop_all_managed_local_nodes` 无法停掉 Solo Node。
  - **要求修订**：明确双键模型——**逻辑存储键**（Solo 固定 `solo://local` / 目录 `connections/solo-local`，Remote 为规范化 `im_origin` / `connections/<hash>`）与**运行时 HTTP 根地址**（Solo 为 `http://127.0.0.1:<active_solo_port>`，Remote 同存储键），明确要求 Rust 侧全部 `local-admin` 调用在 Solo 模式下显式传入 `--config <solo-local/config.yaml>`（保留 `--origin http://127.0.0.1:<port>`），并逐一界定 `sessions.by_origin`、`desktop-ui-active.json`、`updater`、`notifications`、`read_history`、`stop_all_managed_local_nodes` 及前端 `desktopScopedKey` 各自使用的键。

- **`R1-C2`：全新本机首启无法落地 `/onboarding`、与异步解包启动链路脱节，且 30 天刷新令牌过期会永久锁死用户**
  - **位置**：`design.md` D3（第 75–83 行）、D5（第 94–98 行）、接口与数据流 §3 时序图（第 138–166 行）
  - **证据（`origin/develop`）**：
    1. **主窗口默认落入 `/chat`，无任何路径把新 Solo 用户导去 `/onboarding`**：`apps/desktop/src/lib.rs`（第 529 行）冷启动显式打开 `coord_setup.ensure_main_window(&handle, Some("/chat"))`；即使访问 `/`，`src/IM/frontend/src/features/home/public-home-page.tsx`（第 64–71 行）在已认证且 `accountEnabled(user)` 时也直接重定向 `/chat`。既有逻辑仅在注册/初始化/OAuth 完成页（`register-page.tsx:249`、`initial-setup-page.tsx:108`、`oauth-complete-page.tsx:96`）提交后导航到 `/onboarding`，而 Solo 模式跳过了这些页面。
    2. **启动时序与实际异步 seed 解包冲突**：`apps/desktop/src/host_server.rs`（第 430–442、2606–2755 行）在全新安装 `needs_seed_unpack == true` 时立即打开主窗口展示 `render_seed_preparation_html` 并在后台执行 `spawn_seed_unpack_worker`。Solo IM 必须等待解包完成后才能启动，因此 `SeedPreparing → SoloStarting → SoloReady / SoloFailed` 是异步链，而设计未定义该状态机、未说明 `seed_ready == false` 与 `soloStartupState == 'starting' | 'failed'` 的呈现宿主边界（宿主 HTML 启动页 vs SPA 诊断页），也未处理节点刚连上 IM 前 `onboarding-page.tsx:125` 瞬时回退 Step 0 的闪屏问题。
    3. **刷新令牌 30 天过期导致本机用户永久锁死**：`apps/im-server/src/identity.ts`（第 279 行）`refreshTtl` 为 30 天；`apps/desktop/src/host_server.rs::handle_im_auth_refresh`（第 2251–2263 行）在刷新返回 401 时清空会话并使前端跳转 `/login`。由于 D3 本地 Owner 采用随机不可猜密码且无邮箱/OAuth，超过 30 天未打开应用或 `sessions.json` 丢失后用户将无法登录自己的本机工作区。
  - **未修后果**：违背 `spec.md` 场景 1（首次直达配置模型服务与 PA 简便配置页、中途关闭可续接）、场景 4（长期稳定可用）与场景 5（启动失败清晰可诊断）。
  - **要求修订**：(a) 明确 Solo 模式下首次与中途续接路由判定规则（例如基于 `/im/v1/onboarding` 与 PA binding 状态将未完成设置的新本机用户自动导向 `/onboarding`，已完成 PA 或离线已有缓存用户时直接留在 `/chat`）；(b) 将启动状态机与既有异步 `seed_status` 对齐，明确准备中/失败诊断 UI 的宿主归属、重试与切往团队服交互，以及避免 `onboarding-page.tsx` 闪现 Step 0；(c) 明确 Solo 模式下 `refresh_stored_session_serialized` / `handle_im_auth_refresh` 遇到缺会话或 401 时由 Rust 宿主自动以内存密钥重调 `solo-bootstrap` 静默恢复会话，绝不落回 `/login`。

- **`R1-C3`：Desktop HTTP 路由契约与 Updater 清单端点与真实代码不符，且 Solo 热更新无法复用 `updater.rs` 既有 `managed_online` 路径**
  - **位置**：`design.md` 现状分析（第 18 行）、D6（第 100–106 行）、接口与数据流 §1（第 123–125 行）、Runbook（第 210 行）
  - **证据（`origin/develop`）**：
    1. `packages/product-contracts/src/desktop-http.ts`（第 68–103 行）与 `apps/desktop/src/generated_desktop_http.rs` 中全部回环路由前缀均为 `/desktop/...`（`jsonRoute` 类型硬约束 `P extends '/desktop/v1/${string}'`），而非 `/_crewden/desktop/...`：现有切服路由为 `PUT /desktop/v1/server`（非 `POST /_crewden/desktop/server`），内部状态路由为 `GET /desktop/internal/status`（非 `/_crewden/desktop/internal/status`），且 `GET /desktop/v1/context` 的 JSON 响应受 `checked_json_response` 严格校验，必须同步扩展 Solo 字段。
    2. `apps/desktop/src/updater.rs`（第 1530–1534 行）版本检查请求的是 `MAC_MANIFEST` / `WINDOWS_MANIFEST`，即 `GET /install/manifest.desktop-darwin-arm64.json` 与 `GET /install/manifest.desktop-win32-x64.json`（`packages/product-contracts/src/im-service-http.ts:40-41`、`apps/im-server/src/install.ts:198-215`），并非 `/im/v1/public/install`。
    3. `apps/desktop/src/updater.rs`（第 1872–1910 行）在 `ownership == "managed_online"` 时调用 `begin_node_update`（`POST /im/v1/nodes/{node_id}/update`）交由 IM 指挥 `apps/node` 的 `update-worker.ts` 切换重启；但在 Solo 模式下 IM 自身需要被宿主停机升级，无法走 `begin_node_update`。而 D6 提出的 Rust 侧顺序切换还遗漏两处关键实现约束：`host_server.rs:461` 的 `node_lifecycle` 是同步 `std::sync::Mutex<()>`（无法跨 `.await` 轮询 Solo IM `/health`）；绕过 `begin_node_update` 后，Solo 模式下的 `waiting_for_tasks`（`active_tasks > 0` 轮询与 `cancel_desktop_update` 取消）以及双指针（`desktop-ui-active.json` + `connections/solo-local/.desktop-active.json`）提交/启动回滚闭环均未收口。
  - **未修后果**：按文档编写契约会直接触发 TypeScript/Rust 代码生成错误，Runbook 健康检查命令必然 404；Solo 热更新实施时会在 `updater.rs` 撞上同步锁阻塞/死锁或被 `update-worker.ts` 反向卡死。
  - **要求修订**：将全部接口路径修正为 `/desktop/v1/...`、`/desktop/internal/status` 与 `/install/manifest.desktop-*.json`，同步补充 `desktop-http.ts` 的 `context` schema 变更；在 D6 明确 Solo 热更新独立于 `begin_node_update` 的 Rust 宿主切换状态机（含异步互斥/防 supervisor 竞态策略、`waiting_for_tasks` 与取消语义、双指针切换与失败回滚）。

- **`R1-C4`：Solo IM 子进程退出清理与防双开机制缺失，端口顺延设计存在两个 `im-server` 并发写同一 SQLite 库的数据损坏风险**
  - **位置**：`design.md` D2（第 71 行）、风险 2（第 196–197 行）
  - **证据（`origin/develop`）**：
    - `apps/desktop/src/tray.rs::quit_after_history`（第 109–133 行）与 `apps/desktop/src/lib.rs`（第 409–413、476–482 行）在托盘退出、`--stop` 或无头宿主关闭时均不会终止新增的 `Solo IM` 子进程；若 Desktop 退出或异常崩溃后旧 `Solo IM` 仍占住端口 `18011`，按 D2 逻辑，下次启动会判定 `18011` 被占用并顺延至 `18012` 拉起第二个 `Solo IM`，两个 `im-server` 将同时打开同一个 `<nano_install_root>/solo-im/im_service.sqlite3` 与 `uploads/` 目录。
  - **未修后果**：出现两个 `Solo IM` 进程并发读写同一 SQLite 数据库与定时投递循环，引发 `SQLITE_BUSY`、重复投递、不同 `IM_SOLO_BOOTSTRAP_SECRET` 错乱及数据损坏。
  - **要求修订**：明确 `Solo IM` 的完整生命周期收口——(1) 在全部退出与切服路径（`quit_after_history`、`headless_host` shutdown、`--stop`、切往 Remote、热更新停机）显式优雅停止 `Solo IM`；(2) 使用带 PID 与进程身份校验的 `solo-im/.solo-im.pid`（或目录排他锁）在探测端口前先核实并回收残留旧 `Solo IM`，并在 OS 层绑定父进程生命周期（Windows Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + macOS/Unix 父进程管道 EOF 自退出），保证同一 `solo-im/` 任何时刻至多有一个 `im-server` 实例。

---

#### WARNING

- **`R1-W1`：登录态双向切服入口与既有组件职责错配，且本机模式需精简的多租户/密码账号界面盘点不完整**
  - **位置**：`design.md` D5（第 94–98 行）、五端对齐矩阵（第 172 行）
  - **证据（`origin/develop`）**：
    1. `DesktopServerBar` 仅挂载于未登录页（`login-page`/`register-page`/`initial-setup-page`/`auth-recovery-screen`）；`DesktopServerSwitchModal`（`src/IM/frontend/src/desktop/desktop-server-switch-modal.tsx`）仅处理外部深链切服确认，并非通用切服弹窗；登录态下 `src/IM/frontend/src/app/shell/user-menu.tsx`（第 120 行）只有带 `signOut: true` 的「退出登录 / 切换服务」按钮。且 `desktop-server-bar.tsx`（第 62 行）切服后无条件跳转 `/login`，若从 Remote 切回 Solo 会误入登录页。
    2. 本机模式下需隐藏或收口的既有界面除 `/onboarding` Step 2 与个人菜单外，还遗漏了：`src/IM/frontend/src/features/settings/account/account-page.tsx`（第 480–540 行「团队空间 / 申请加入公司 `/membership`」以及「修改密码 / 绑定邮箱 / 第三方登录 OAuth」安全区——Solo 本地账号密码随机不可知，展示修改密码是死路）、`src/IM/frontend/src/features/personal-agent/personal-agent-dialog.tsx`（第 22 行 PA 协作范围切换）、`src/IM/frontend/src/features/me/me-page.tsx`（第 260 行窄屏退出登录按钮），以及新建/编辑普通数字员工页（`agent-create-page.tsx:878`、`agent-detail-page.tsx:1775`）中的团队协作范围选择器。
  - **未修后果**：老王等存量远端用户无法在不退出团队账号的前提下切往本机工作区；Solo 用户在设置页或 PA 弹窗中仍会看到「申请加入公司」「修改密码」「团队公开」等断裂或违背心智的入口。
  - **要求修订**：在 D5 明确登录态双向工作区切换的真实入口位置、切服弹窗/直达动作与目标路由（切服不调 `/im/v1/auth/logout`，仅 `clear({ preservePersistence: true })`，切入 Solo 或已有会话的 Remote 直接重载 `/` 而非强跳 `/login`）；补全本机模式下各受影响页面（`UserMenu`、`AccountPage`、`MePage`、`OnboardingPage`、`PersonalAgentDialog` 及普通数字员工表单范围项）的精简清单与故障诊断页交互规范。

- **`R1-W2`：`solo-bootstrap` 的 `preHandler` 豁免、`/setup` 竞态阻断、密钥熵校验与宿主代理隔离未闭环**
  - **位置**：`design.md` D3（第 75–83 行）
  - **证据（`origin/develop`）**：
    1. `apps/im-server/src/server.ts`（第 231–263 行）对所有未列入 `publicIdentity` 且未标记 `selfManagedAuth: true` 的 `/im/v1/*` 路径执行全局 Bearer 鉴权；D3 未声明 `solo-bootstrap` 的路由鉴权豁免方式。
    2. `apps/im-server/src/server.ts`（第 552 行）与 `identity-routes.ts` 依赖 `identity.isSetupRequired()` 门禁 `/` 重定向与 `POST /im/v1/auth/setup`；D3 仅描述 `GET /im/v1/auth/config` 返回 `setup_required: false`，未明确 `identity.isSetupRequired()` 在 `IM_SOLO_MODE=1` 下必须直接返回 `false`（从而阻断空库窗口期被 `POST /im/v1/auth/setup` 抢占）。
    3. 未规定 `IM_SOLO_BOOTSTRAP_SECRET` 最小长度校验（空值或弱密钥应 fail-closed 不注册路由）及 `IM_SOLO_MODE=1` 禁止绑定非回环地址；也未明确 `apps/desktop/src/host_server.rs` 的 `/im/*path` 透明代理必须显式拒绝转发 `/im/v1/auth/solo-bootstrap`（且不透传/注入密钥头）。
  - **未修后果**：可能触发 401 误拦、空库 `/setup` 抢注窗口、配置疏漏下的弱密钥暴露，或允许 WebView 侧直接触达自举接口。
  - **要求修订**：在 D3 补全上述 4 条后端与代理安全不变量，并要求对应单测覆盖。

- **`R1-W3`：Desktop CI 触发路径与现有候选包双平台冒烟测试兼容性未纳入范围**
  - **位置**：`design.md` D1（第 63–66 行）、Runbook（第 213 行）、Milestones M1（第 221 行）
  - **证据（`origin/develop`）**：
    1. `.github/workflows/desktop-candidate.yml`（第 6–24 行）的 `pull_request.paths` 缺少 `apps/im-server/**` 和 `scripts/desktop_archive_graph.py`（现有 `scripts/build-desktop-*` 无法匹配 `desktop_archive_graph.py`）。
    2. `desktop-candidate.yml` macOS/Windows 冒烟直接执行 `crewden-desktop --isolated-root "$ISO_ROOT" --headless-host`（无 `--im-origin`），改动后将自动走入 Solo 模式（触发 `Solo IM` 启动、`IM_OFFICIAL_RELEASE_FALLBACK` 外网查询与自动节点绑定），而设计未评估其对现有冒烟步骤（含随后运行的 `apps/desktop/tests/node-lifecycle.mjs`、退出耗时及 Windows 候选包对外部网络回退的稳定性影响）；同时 `scripts/build-desktop-archives.py`（第 295 行）仅断言 `apps/node/lib/cli.js` 存在，未断言 `apps/im-server/lib/main.js` 与 `lib/schema.sql`。
  - **未修后果**：后续改动 `apps/im-server` 不会触发 Desktop 打包 CI；本 PR 的双平台 CI 冒烟可能因 Solo 自动启动与外网回退而意外失败或超时。
  - **要求修订**：将 `.github/workflows/desktop-candidate.yml` 的 `paths` 更新、双平台 Solo 冒烟（含 `sharp` 校验、可控离线/禁用外网回退及干净 `--stop` 验证）与 `build-desktop-archives.py` 产物完整性断言纳入 D1 与 M1 范围。

- **`R1-W4`：`shell_protocol` 递增策略与存量旧壳升级路径未明确裁决**
  - **位置**：`design.md` D1 / D6（第 63–66、100–106 行）
  - **证据（`origin/develop`）**：
    - `apps/desktop/src/updater.rs`（第 29 行）与 `scripts/build-desktop-archives.py`（第 47、63 行）当前 `shell_protocol` 为 macOS `2` / Windows `3`。
    - 本 unit 在 Rust 宿主新增了本机 IM 管理与新 `/desktop/v1/*` 接口。若不递增 `shell_protocol`，存量旧版 Desktop 壳会走 `HotBundle` 热更新，下载了含 `apps/im-server` 的新版归档却仍运行旧 Rust 壳，无法向存量远端用户提供“按需切入本机工作区”的能力；若递增 `shell_protocol`（macOS `2 → 3`、Windows `3 → 4`），存量旧壳会走既有原生安装包升级引导，升级后既保留原远端连接又获得完整 Solo 能力。
  - **未修后果**：实施期对是否修改 `CURRENT_DESKTOP_SHELL_PROTOCOL` 与 `PLATFORM_CONFIG[*].shell_protocol` 存在二义性，影响 `spec.md` 场景 3 与热更新/安装包升级矩阵行为。
  - **要求修订**：在 D6 明确 `shell_protocol` 决策（推荐递增至 macOS `3` / Windows `4`；若选择保持不变，须明确旧壳通过 `soloAvailable=false` 降级且存量用户需通过安装包升级获得本机模式）。

---

### Recommendations（可选改进，不阻断）

- **`R1-R1`**：在归档/交付本 unit 时，同步更新根目录 `SPEC.md` 的 `apps/desktop` 职责说明与部署路径图，准确反映 Desktop 在本机模式下通过子进程托管 `apps/im-server` 的运行形态（仍严守不源码 import 的边界）。
- **`R1-R2`**：D2 同步回写 `connections/solo-local/config.yaml` 的 `im_service.url` 端口时，建议明确采用原子写入并保留文件权限（0600）与无关字段，避免粗粒度字符串替换破坏 YAML 结构。
- **`R1-R3`**：在 Runbook 中补充隔离环境下复现“完全断网打开本机工作区”与“本机 IM 启动失败诊断页”（如只读目录或损坏测试数据目录）的具体操作步骤，便于 Gate 4 reviewer 直接复验。


---

### Author Resolutions (Round 1)

- **`R1-C1`** — `accepted`：已在 `design.md` D2 与接口与数据流 §2 明确双键模型（逻辑存储键 `storage_key = "solo://local"` vs 运行时地址 `runtime_im_origin = "http://127.0.0.1:<active_solo_port>"`），列出全部子系统键值归属表，明确 Rust `run_local_admin_sync` 在 Solo 模式显式传入 `--config <connections/solo-local/config.yaml>` 与 `--origin`，`stop_all_managed_local_nodes` 按 `storage_key` 显式处理 `solo://local`，前端 `desktopScopedKey` 优先使用 `storageKey`。
- **`R1-C2`** — `accepted`：已在 `design.md` D4/D5 与主流程时序图明确：(a) `SeedPreparing → SoloStarting → SoloReady / SoloFailed` 异步状态机与宿主准备/诊断页归属（并结合用户新增明确要求，在准备页与 `/onboarding` 首屏均露出可立即点击的「连接团队 / 自建服务器」入口）；(b) Solo 模式下无 PA 且无本地历史时从 `/` 或 `/chat` 自动导向 `/onboarding`（跳过且不闪现 Step 0），已完成 PA 或断网有历史留在 `/chat`；(c) Solo 刷新 401 或缺会话时由宿主自动以内存密钥重调 `solo-bootstrap` 静默恢复，绝不退回 `/login`。
- **`R1-C3`** — `accepted`：已将 `design.md` 接口与 Runbook 全部修正为真实路径（`PUT /desktop/v1/server`、`GET /desktop/v1/context`、`POST /desktop/v1/solo/retry`、`GET /desktop/internal/status`、`GET /install/manifest.desktop-*.json`）；在 D7 明确独立于 `begin_node_update` 的 Solo 异步安全热更新状态机（`solo_transition_lock` + `solo_update_paused`，不跨 `.await` 持同步 `node_lifecycle` 锁，保留 `waiting_for_tasks`/取消与双指针回滚）。
- **`R1-C4`** — `accepted`：已在 `design.md` D3 补全全路径停机（`quit_after_history`、`headless_host` shutdown、`--stop`、切服、热更新）、`.solo-im.pid` 身份校验残留回收（绝不在旧 Solo IM 存活时顺延端口双开）以及 OS 级父进程死亡联动（Unix 管道 EOF + Windows Job Object）。
- **`R1-W1`** — `accepted`：已在 `design.md` D6 明确新增通用登录态切服弹窗 `DesktopWorkspaceSwitchDialog`（保留 `DesktopServerSwitchModal` 专职深链确认，切服不调 `/im/v1/auth/logout`，切 Solo 或有会话 Remote 重载 `/`），并在 `DesktopServerBar` 补「使用本机工作区」；补全 `UserMenu`、`MePage`、`AccountPage`（含修改密码/邮箱/OAuth）、`OnboardingPage`、`PersonalAgentDialog`、`AgentCreatePage`、`AgentDetailPage` 精简清单。
- **`R1-W2`** — `accepted`：已在 `design.md` D4 与 `specs/im/auth-tenancy.md` 补全 `selfManagedAuth: true` 豁免、`identity.isSetupRequired()` 在 `IM_SOLO_MODE=1` 下恒为 `false`（阻断 `POST /im/v1/auth/setup`）、loopback 与 32 字节高熵密钥 fail-closed 校验以及宿主 `/im/*path` 代理显式拦截 `/im/v1/auth/solo-bootstrap` 返回 `403`。
- **`R1-W3`** — `accepted`：已在 `design.md` D1 与 M1 纳入 `.github/workflows/desktop-candidate.yml` `paths` 补齐、双平台 Solo 冒烟（禁用外网回退 + `sharp` + 干净 `--stop`）与 `node-lifecycle.mjs` 显式 `--im-origin` 隔离，以及 `build-desktop-archives.py` 对 `apps/im-server/lib/main.js` 和 `lib/schema.sql` 的断言。
- **`R1-W4`** — `accepted`：已在 `design.md` D7 与五端对齐矩阵明确递增 `shell_protocol`（macOS `2 → 3`、Windows `3 → 4`），确保存量旧壳经原生安装包升级获得完整 Solo 宿主能力，同时保留前端 `soloAvailable` 兜底。
- **`R1-R1` / `R1-R2` / `R1-R3`** — `accepted`：已一并纳入 `design.md`（交付时同步 `SPEC.md`、结构化 YAML 原子写回 `solo-local/config.yaml` 保留 `0600` 权限、Runbook 补充断网冷启动与只读目录故障复现步骤）。
- **同步新增用户约束**：用户补充“另外，用户下载下来安装后，要注意不是只能进个人的，也能立刻进入团队”，已原话记录至 `spec.md` 并同步体现于 `spec.md`、`specs/im/desktop-client.md` 与 `design.md` D5/时序图/M1。


---

## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `a1f3105c-22a9-4d68-959b-dc30d980e814`)
- **target**: `docs/changes/feat-921-desktop-local-solo-workspace/` (`spec.md`, `design.md`, `specs/im/desktop-client.md`, `specs/im/auth-tenancy.md`, `specs/im/spec.md`, `M1/.gitkeep`)
- **baseline_verified**: `origin/develop` (`d2435b33e1ffe7c06b11f33cadad95e8e98e5761`)
- **review_mode**: `full`
- **mode_reason**: 本轮同步新增了用户需求条款（下载安装后从准备阶段与首屏即可直接进入团队）、修订了 2 份 delta-spec、调整了核心架构边界与共享接口（双键模型、异步启动状态机、`desktop-http.ts`、Solo 热更新状态机与 `shell_protocol`）以及 M1 范围，按 `change-design-reviewer` 规则执行 `full` 复审；未变化项（架构依赖红线、Agent Context 无影响、iOS `platform-exempt` 边界与一次性迁移无需求）引用 Round 1 核实证据。
- **started_at**: `2026-12-10T14:45:30+09:00`
- **completed_at**: `2026-12-10T14:46:23+09:00`
- **duration**: `53s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（另有 2 条不阻断实施建议 Recommendations）

### Coverage 与证据

1. **新增用户约束闭环（"下载安装后不是只能进个人的，也能立刻进入团队"）**：
   - `spec.md` 已原话记录（第 24 行）、在 Q4（第 34–35 行）及场景 1 验收条款（第 70–75 行）明确从首次准备阶段到 `/onboarding` 模型配置首屏始终提供可点击「连接团队 / 自建服务器」入口；
   - `specs/im/desktop-client.md`（第 16 行）已同步落契约，未与既有企业预设/深链条款冲突；
   - `design.md` D5.2–D5.3（第 111–117 行）、时序图（第 183–190 行）、审查编组 G2（第 223 行）、Runbook（第 254 行）及 M1 `[reviewer]` 退出标准第 1 条（第 266 行）全链路对齐；对照 `origin/develop` `host_server.rs`（第 2720–2760 行），在 `SeedPreparing` 与 `SoloStarting` 阶段复用宿主准备页并由 CAP Cookie 发起 `PUT /desktop/v1/server { mode: "remote", im_origin }` 在现有网关结构下可行且无额外权限缺口。
2. **现状断言、接口、安全与热更新闭环**：
   - 核实 `design.md` 中全部路由前缀、方法与清单元路径已与 `origin/develop`（`packages/product-contracts/src/desktop-http.ts`、`im-service-http.ts`、`apps/desktop/src/updater.rs`、`apps/desktop/src/host_server.rs`）一致；
   - 核实双键模型（D2）、Solo IM 单实例与父进程死亡联动（D3）、`solo-bootstrap` 全链安全与 30 天刷新自愈（D4）、异步启动与 `/onboarding` 导流（D5）、`DesktopWorkspaceSwitchDialog` 与 UI 精简完整清单（D6）、Solo 异步安全热更新与 `shell_protocol` 递增（D7）以及 CI 触发路径与双平台冒烟拆分（D1）均收口完整，未引入新矛盾。
3. **未受影响项（`retained_from: Round 1`）**：
   - 架构依赖红线（`SPEC.md` & `tests/contract/test_runtime_dependency_contract.py`）、Agent Context 无影响判断、iOS `platform-exempt` 边界、delta-spec 目标锚点与 `docs/specs/im/spec.md` 计数（`23→24`、`9→10`）以及无一次性部署迁移判断均沿用 Round 1 核实证据，本轮确认仍成立。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` D2（第 71–86 行）、接口 §1–§2（第 146–171 行）与时序图（第 198 行）已明确 `storage_key` vs `runtime_im_origin` 全链路归属表、`run_local_admin_sync` 显式传 `--config` + `--origin`、`stop_all_managed_local_nodes` 显式处理 `solo://local`、前端 `desktopScopedKey` 使用 `storageKey ?? imOrigin` 及 YAML 原子回写。 | **closed** |
| `R1-C2` | `accepted` | `design.md` D4.4（第 100 行）、D5.2–D5.3（第 111–117 行）与时序图（第 183–205 行）已闭合 `SeedPreparing → SoloStarting → SoloReady / SoloFailed` 状态机、无 PA 且无历史时自动从 `/` / `/chat` 导向 `/onboarding`（不闪现 Step 0）以及 30 天刷新 401/缺会话宿主自动重调 `solo-bootstrap` 续期。 | **closed** |
| `R1-C3` | `accepted` | `design.md` 现状分析（第 18–19 行）、D7.2–D7.3（第 137–140 行）、接口 §1（第 153–156 行）与 Runbook（第 250 行）已统一修正为 `/desktop/v1/*`、`/desktop/internal/status`、`/install/manifest.desktop-*.json`，同步扩展 `GET /desktop/v1/context` schema，并明确独立于 `begin_node_update` 的 `solo_transition_lock` + `solo_update_paused` 异步安全热更新与双指针回滚流程。 | **closed** |
| `R1-C4` | `accepted` | `design.md` D3（第 88–93 行）、接口 §2（第 169 行）与 M1（第 266 行）已明确 `.solo-im.pid` 身份校验残留回收、Unix 管道 EOF（`IM_SOLO_WATCH_STDIN_EOF=1`）+ Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）父进程死亡联动及 5 条退出/切换路径统一优雅停机。 | **closed** |
| `R1-W1` | `accepted` | `design.md` D6（第 119–132 行）与五端矩阵（第 212 行）已区分通用登录态 `DesktopWorkspaceSwitchDialog` 与深链 `DesktopServerSwitchModal`，明确切服不调 `/im/v1/auth/logout` 且切 Solo/已有会话 Remote 重载 `/`，并完整列出 `OnboardingPage`、`UserMenu`、`MePage`、`AccountPage`（含密码/邮箱/OAuth）、`PersonalAgentDialog`、`AgentCreatePage`、`AgentDetailPage` 精简清单。 | **closed** |
| `R1-W2` | `accepted` | `design.md` D4.1–D4.3（第 97–99 行）与 `specs/im/auth-tenancy.md`（第 16、21–22 行）已补全 `selfManagedAuth: true`、`identity.isSetupRequired()===false` 阻断 `POST /im/v1/auth/setup`、loopback + 64 位 hex 高熵密钥启动 fail-closed 及宿主 `/im/*path` 代理显式拦截 `/im/v1/auth/solo-bootstrap` 返回 `403`。 | **closed** |
| `R1-W3` | `accepted` | `design.md` D1（第 63–67 行）与 M1（第 266 行）已纳入 `.github/workflows/desktop-candidate.yml` `paths` 补齐、双平台 Solo 冒烟（`IM_OFFICIAL_RELEASE_FALLBACK=0` + `sharp` + 干净 `--stop`）与 `node-lifecycle.mjs` 显式 `--im-origin` 隔离，以及 `build-desktop-archives.py` 对 `apps/im-server/lib/main.js` 和 `lib/schema.sql` 的断言。 | **closed** |
| `R1-W4` | `accepted` | `design.md` D7.1（第 136 行）、五端矩阵（第 213–214 行）与 M1（第 266 行）已明确递增 `shell_protocol`（macOS `2 → 3`、Windows `3 → 4`）并保留前端 `soloAvailable` 兜底。 | **closed** |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations（可选实施建议，不阻断）

- **`R2-R1`**：在实现 `packages/product-contracts/src/desktop-http.ts` 时，建议 `PUT /desktop/v1/server`（现状即返回完整 `context`）与 `POST /desktop/v1/solo/retry`（类比 `seedRetry`）继续统一返回扩展后的完整 `context` schema（`DesktopHostContextResponse` / `build_context_payload(&state)`），不要把 `switchServer` 响应收窄为 4 字段子集，以保持既有 `desktop-api.ts`、`DesktopServerBar` 与 `DesktopServerSwitchModal` 调用零破坏。
- **`R2-R2`**：当用户在 `SoloStarting` 阶段点击准备页「连接团队 / 自建服务器」调用 `PUT /desktop/v1/server` 时，建议先向后台 `SoloStarting` 任务发送取消信号（如 `CancellationToken` / `watch`），中止正在进行的 `/health` 或 `local-admin connect` 等待后再获取 `solo_transition_lock` 完成切服，避免极端超时场景下切服请求被阻塞长达 15 秒。
