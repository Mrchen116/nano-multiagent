# feat-921: Crewden Desktop 默认本机免登录开箱（本机个人工作区） — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **Desktop 打包、归档与 CI**：
  - `scripts/desktop_archive_graph.py`：当前 `build_graph()` 仅以 `apps/node` 为 BFS 根收集工作区包及 pnpm 生产依赖。
  - `scripts/build-desktop-archives.py`、`packaging/desktop/layout.mjs`：组装 `desktop-runtime-*`（官方 Node 24.22.1 + pnpm + 生产依赖）与 `desktop-app-*`（工作区 `lib/` + `ui/frontend` + `ui/trajectory`），当前仅断言 `apps/node/lib/cli.js` 与 Node 运行时解析。
  - `.github/workflows/desktop-candidate.yml`：当前 `pull_request.paths` 未包含 `apps/im-server/**` 与 `scripts/desktop_archive_graph.py`，且双平台无 `--im-origin` 冒烟需兼容全新默认 Solo 行为。
- **Desktop Rust 宿主（`apps/desktop`）**：
  - `apps/desktop/src/config.rs`：`DesktopPaths`、`PersistedHostConfig`、`resolve_default_im_origin()`（当前无预设时默认回退 `https://im.crewden.work`）、`classify_im_origin()`（已放行 `LoopbackHttp`）。
  - `apps/desktop/src/local_node.rs`、`apps/desktop/src/lib.rs`、`apps/desktop/src/tray.rs`：管理种子解包、`apps/node/lib/cli.js` 子进程监管、前台窗口默认路由（`/chat`）、单实例锁与优雅退出；其中 `run_local_admin_sync` 当前仅传 `--origin` 未传 `--config`，`stop_all_managed_local_nodes` 与 `quit_after_history` 均按 `im_origin` 运作且无受管本地 IM 生命周期。
  - `apps/desktop/src/host_server.rs`：同源 Axum 回环网关（`/desktop/v1/*`、`/desktop/internal/*`、`/im/*path` 透明代理）、异步解包启动页 `render_seed_preparation_html`、注入 `window.__CREWDEN_DESKTOP__`、宿主代理认证与 30 天刷新令牌续期（`refresh_stored_session_serialized` / `handle_im_auth_refresh`）、切服路由 `PUT /desktop/v1/server` 及上下文路由 `GET /desktop/v1/context`（受严格 schema 校验）。
  - `apps/desktop/src/updater.rs` & `apps/desktop/src/notifications.rs` & `apps/desktop/src/read_history.rs`：热更新面向 `GET /install/manifest.desktop-darwin-arm64.json` / `manifest.desktop-win32-x64.json`，当前 `managed_online` 走 `begin_node_update`；`CURRENT_DESKTOP_SHELL_PROTOCOL` 为 macOS `2` / Windows `3`；`by_origin`、`desktop-ui-active.json`、`notifications` 与 `read_history` 当前均直接以 `im_origin` 为键。
- **IM 服务端与共享契约**：
  - `apps/im-server/src/main.ts`、`server.ts`（含 `preHandler` 全局 Bearer 鉴权）、`identity.ts`（含 `isSetupRequired()` 与 30 天 `refreshTtl`）、`identity-routes.ts`、`install.ts`（`IM_OFFICIAL_RELEASE_FALLBACK=1` 与 503 `"not published"` 离线降级）。
  - `packages/product-contracts/src/desktop-local-wire.ts`、`desktop-http.ts`（`jsonRoute` 约束 `/desktop/v1/...`）、`im-http-routes.ts`、`im-identity-http.ts` 及生成脚本 `scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`。
- **Web / Desktop 前端（`src/IM/frontend`）**：
  - `src/IM/frontend/src/desktop/`：`desktop-context.ts`（`desktopScopedKey`）、`desktop-api.ts`、`desktop-server-bar.tsx`（仅挂载未登录页且切服强跳 `/login`）、`desktop-server-switch-modal.tsx`（仅用于外部深链确认）。
  - `src/IM/frontend/src/features/home/public-home-page.tsx`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`（三步引导 Step 0/1/2）、`src/IM/frontend/src/app/shell/user-menu.tsx`、`src/IM/frontend/src/features/me/me-page.tsx`、`src/IM/frontend/src/features/settings/account/account-page.tsx`、`src/IM/frontend/src/features/personal-agent/personal-agent-dialog.tsx`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`、`agent-detail-page.tsx`。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md) & `tests/contract/test_runtime_dependency_contract.py`）**：`apps/desktop` 仅可依赖 `@nano/product-contracts` 允许子路径，严禁源码 import `apps/im-server`、`apps/node`、`packages/personal-assistant` 或 DSH；Desktop 宿主以受管子进程经内置 Node 24 执行 `apps/im-server/lib/main.js`，经 HTTP/WS 通信。交付归档时同步更新根目录 `SPEC.md` 的 `apps/desktop` 职责行与部署路径图。
- **零令牌 WebView 与公网安全红线**：refresh token 绝不进入浏览器可读存储；公网 `IM_PUBLIC_MODE=1` 下物理不注册本机自举路由；Desktop `/im/*path` 透明代理严禁转发自举路径；官方与公网域名继续强制 HTTPS。
- **存量零回归**：不得影响已保存 `host-config.json` 的存量远端用户、带 `desktop-defaults.json` 的企业定制包与 `crewden-desktop://` 深链。
- **Agent Context 影响判断**：本 unit 不修改任何模型提示词、工具 schema、随包内置 Skill 或记忆/上下文注入逻辑，无 Agent Context 影响，不涉及随包内置 Skill 同步或离线评测宿主改动。

### 可复用能力

- **复用 `apps/im-server` 零外部依赖栈 + `feat-909` 自动能力**：Node 24 内置 `node:sqlite`、自动持久化 `.im_jwt_secret`、`IM_OFFICIAL_RELEASE_FALLBACK=1` 官方清单拉取（`/install/manifest.desktop-*.json` 在离线时返回 503 `"not published"`，天然与 `updater.rs` 离线降级衔接）。
- **复用 Desktop 双归档与 `layout.mjs` 链接图**：将 `apps/im-server` 并入 `desktop_archive_graph.py` 依赖图即可共享内置 Node 24.22.1 与热更新分发管线。
- **复用 `apps/node` 既有的 `--config` 参数与 `local-admin connect`**：`apps/node/src/cli.ts` 已支持显式 `--config`，Rust 宿主在 Solo 模式下显式传入 `--config <connections/solo-local/config.yaml>` 即可彻底解耦物理端口与节点目录，并复用自动绑定链。
- **复用 `/onboarding` 三步向导**：自动绑定就绪后复用 Step 1（模型连接）与 Step 2（PA 简便配置页）。

### 相关历史

- `feat-867`（Desktop 客户端契约）：建立了 Tauri 宿主、双归档解包、热更新、按 origin 隔离会话与 `local-admin` 桥接。
- `feat-909`（Crewden 开源自托管）：引入 `.im_jwt_secret` 自动持久化、`/setup` 首次建管向导与 `IM_OFFICIAL_RELEASE_FALLBACK=1`。
- `bugfix-911`（站内链接导航）：更新了 `docs/specs/im/desktop-client.md` 至 9 条 Requirement。

## 架构总览

改动前，官方通用 Desktop 安装包仅内嵌 `apps/node`，冷启动默认连接远端 `https://im.crewden.work`；改动后，Desktop 归档同时包含 `apps/im-server` 与 `apps/node`，全新官方通用包默认进入 `solo` 模式，由 Rust 宿主以独立模块 `local_im.rs` 监管本机回环 `im-server`、完成免登录自举与本机节点自动绑定，同时全程保留「连接团队 / 自建服务器」直达入口。

```mermaid
flowchart TD
  WV["Crewden Desktop WebView\n(复用 /onboarding & /chat\n按 storageKey 隔离本地缓存)"] -->|同源 /desktop/v1/* & /im/* + CAP Cookie| Host["Rust Desktop Host\n(host_server + local_im + local_node + updater)"]
  Host -->|子进程托管 + 父进程死亡联动\nIM_SOLO_MODE=1 + 内存密钥| SoloIM["受管本机 IM\n127.0.0.1:<active_solo_port>\n(solo-im/im_service.sqlite3)"]
  Host -->|子进程托管 --config connections/solo-local/config.yaml\n--origin http://127.0.0.1:<active_solo_port>| SoloNode["受管本机 Node + DSH\n(connections/solo-local/)"]
  SoloNode -->|Outbound Loopback WS| SoloIM
  SoloIM -.->|在线拉取 /install/manifest.desktop-*.json| GH["GitHub Releases\n(IM_OFFICIAL_RELEASE_FALLBACK=1)"]
  Host -.->|用户切往团队服 / 深链 / 企业预设| RemoteIM["远端 / 自建团队 IM\n(connections/<sha256(origin)>)"]
```

## 关键决策

### D1：将 `apps/im-server` 并入现有 Desktop 双归档，并同步补齐 `layout.mjs`、构建断言与 CI 覆盖
- **理由**：在 `scripts/desktop_archive_graph.py` 将 BFS 入口从 `[root / "apps/node"]` 扩展为 `[root / "apps/node", root / "apps/im-server"]`，直接复用现有 `desktop-runtime-*` / `desktop-app-*` 双归档与异平台 `foreign_parts` 裁剪；同步做三项配套收口：
  1. `scripts/build-desktop-archives.py` 显式断言 `apps/im-server/lib/main.js` 与 `apps/im-server/lib/schema.sql` 均已打入 `app` 归档；
  2. `packaging/desktop/layout.mjs` 的 `verify` 阶段增加 `apps/im-server/lib/main.js` 依赖解析与 `sharp` 最小图像 buffer 冒烟校验；
  3. `.github/workflows/desktop-candidate.yml` 的 `pull_request.paths` 补入 `apps/im-server/**` 与 `scripts/desktop_archive_graph.py`；双平台 CI 冒烟拆分为两条独立验证：① 无 `--im-origin`（搭配 `IM_OFFICIAL_RELEASE_FALLBACK=0` 避免外部网络抖动）验证全新 Solo 首启、`sharp`、自动自举、自动节点绑定与干净 `--stop` 零残留；② 原有 `apps/desktop/tests/node-lifecycle.mjs` 显式传入测试 `--im-origin`，保持远端/接管回归隔离确定性。
- **拒绝备选**：拆第三份 `desktop-im-*` 归档（增加 manifest/下载/回滚复杂度而无收益）。
- **风险**：安装包略增数 MB（`fastify`/`sharp` 等）；由双平台 CI 产物校验与体积监控兜底。

### D2：严格分离「逻辑存储键 `storage_key`」与「运行时网络地址 `runtime_im_origin`」，并向 `local-admin` 显式传 `--config`
- **理由**：彻底解耦本机回环端口波动与持久化状态隔离，任何情况下都不因端口避让丢失会话、节点绑定、热更新指针或前端草稿：
  - **双键定义**：
    - `Solo` 模式：`storage_key = "solo://local"`（固定连接目录 `<nano_install_root>/connections/solo-local/`、固定配置 `connections/solo-local/config.yaml`、固定 IM 数据目录 `<nano_install_root>/solo-im/`）；`runtime_im_origin = "http://127.0.0.1:<active_solo_port>"`（持久化首选端口 `solo_im_port`，默认 `18011`，被外部非 Solo 进程占用时顺延探测 `18012..18099` 或系统临时端口）。
    - `Remote` 模式：`storage_key == runtime_im_origin`（规范化后的远端 origin，目录沿用 `connections/<sha256(origin)[..16]>/`）。
  - **全链路键值归属表（禁止混用）**：

    | 子系统 / 状态 | 使用的键 | 说明 |
    |---|---|---|
    | `sessions.by_origin`、`desktop-ui-active.json`、`updater.by_origin`、`advertised_manifest_path`、`startup_backups`、`read_history`、`notifications.notification_scope`、前端 `desktopScopedKey` | `storage_key` | 端口避让时零漂移；前端 `desktopScopedKey` 优先使用 `window.__CREWDEN_DESKTOP__.storageKey ?? imOrigin` |
    | `host_server` HTTP/WS 代理上游、`notifications` WS/HTTP 上游、`updater` 清单拉取目标、Node `im_service.url` | `runtime_im_origin` | 始终指向当前存活的 `http://127.0.0.1:<active_solo_port>` 或远端 origin |
    | `apps/desktop/src/local_node.rs::run_local_admin_sync` | 两者均传 | Solo 模式显式传 `--config <connections/solo-local/config.yaml>` 与 `--origin <runtime_im_origin>`，复用 `apps/node/src/cli.ts` 既有 `--config` 覆盖，防止 Node 按端口哈希新建目录 |
    | `apps/desktop/src/local_node.rs::stop_all_managed_local_nodes` | `storage_key` | 显式识别 `solo://local` 映射到 `connections/solo-local/.desktop-active.json` 与 `--config`，绝不将 `solo://local` 传入 `normalize_im_origin` |

  - **端口变化同步回写**：若 `active_solo_port` 与 `connections/solo-local/config.yaml` 中已有 `im_service.url` 不一致且原值为 `http://127.0.0.1:*`，宿主在启动 Solo Node 前以结构化 YAML 解析更新 `im_service.url`，经同目录临时文件原子替换并保留 `0600` 权限与全部无关字段。
- **拒绝备选**：仍把 `im_origin` 同时当作网络地址和存储键（端口变化即孤立丢失全部数据）。

### D3：受管本机 IM 进程单实例排他、父进程死亡联动与全路径退出清理
- **理由**：保证同一 `<nano_install_root>/solo-im/im_service.sqlite3` 任意时刻至多存在一个 `im-server` 实例，严防端口顺延导致 SQLite 双开写损坏：
  1. **启动前残留回收**：`local_im.rs` 维护 `<nano_install_root>/solo-im/.solo-im.pid`（记录 `pid`、`process_start`、`port`、`entry_path`）。启动前先校验 PID 与进程启动时间/命令行确属本机 `solo-im` 实例，若仍存活则先发送优雅退出并等待最多 5 秒（超时强杀），确认退出后再进入端口探测与启动；绝不在旧 `Solo IM` 存活时顺延端口起第二个实例；
  2. **OS 级父进程死亡联动**：macOS/Unix 宿主启动 `Solo IM` 时保持一条匿名管道写端不关闭（通过 `stdin` 传给子进程），`apps/im-server` 在 `IM_SOLO_MODE=1` 且环境变量 `IM_SOLO_WATCH_STDIN_EOF=1` 时监听 `process.stdin` `end`/`close` 自动执行 `app.close()` 优雅退出；Windows 宿主创建带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job Object 并将 `Solo IM` 子进程绑定其中，宿主崩溃时内核自动清理；
  3. **全路径显式停机**：在 `tray.rs::quit_after_history`、`lib.rs` `headless_host` 关闭、`--stop`、从 Solo 切往 Remote、热更新停机 5 条路径中，统一执行「先优雅停 Solo Node → 再优雅停 Solo IM（清理 `.solo-im.pid`）」。
- **拒绝备选**：只靠退出回调停进程而不做残留回收和父进程联动（宿主强杀后下次启动必然双开写 SQLite）。

### D4：免登录安全自举（`solo-bootstrap`）+ 30 天刷新令牌自动静默续期 + 全链安全闭环
- **理由**：做到用户零注册/零密码、长期不锁死，同时严守有鉴权与公网隔离红线：
  1. **严格启动前置校验（fail-closed）**：`apps/im-server` 收到 `IM_SOLO_MODE=1` 时，必须同时满足：① `IM_PUBLIC_MODE !== "1"`；② 监听地址为 loopback（`127.0.0.1` 或 `::1`）；③ `IM_SOLO_BOOTSTRAP_SECRET` 至少 64 位 hex（32 字节高熵随机值）；任一不满足直接启动失败退出且不注册自举路由。非 Solo 模式或公网模式下 `POST /im/v1/auth/solo-bootstrap` 物理不注册（404）。
  2. **鉴权豁免与 `/setup` 互斥**：`apps/im-server/src/server.ts` 为 `/im/v1/auth/solo-bootstrap` 标记 `selfManagedAuth: true`（跳过全局 Bearer 校验，由路由内部强制校验 `request.socket.remoteAddress` 为 loopback + 恒定时间比对 `X-Crewden-Solo-Bootstrap`，失败返回 `403`）；`identity.isSetupRequired()` 在 `IM_SOLO_MODE === "1"` 时恒返回 `false`，使 `/` 不重定向 `/setup`、`GET /im/v1/auth/config` 返回 `setup_required: false, solo_mode: true`、`POST /im/v1/auth/setup` 直接返回 `409` 阻断抢占；`IM_REGISTRATION_MODE` 强制为 `closed`。
  3. **宿主透明代理封堵**：`apps/desktop/src/host_server.rs` 的 `/im/*path` 透明代理显式拦截 `/im/v1/auth/solo-bootstrap` 返回 `403`，且绝不透传或向代理请求注入 `X-Crewden-Solo-Bootstrap`，确保 WebView 侧永远无法触达自举接口。
  4. **30 天刷新令牌过期自愈**：由于 Solo 本地 Owner 使用随机不可猜密码哈希，一旦 `refresh_stored_session_serialized` / `handle_im_auth_refresh` 或冷启动会话恢复在 Solo 模式下遇到无会话或 `401`（例如 30 天未开软件或 `sessions.json` 丢失），Desktop Rust 宿主**不清空跳转 `/login`**，而是立即用当前内存中的 `IM_SOLO_BOOTSTRAP_SECRET` 重调 `POST /im/v1/auth/solo-bootstrap` 静默换取新会话并持久化回 `sessions.json`，彻底避免锁死本机用户。
- **拒绝备选**：跳过 Bearer 鉴权（导致本机 CSRF 越权）或放任 30 天过期跳 `/login`（随机密码用户永久无法登录）。

### D5：冷启动优先级、异步准备状态机与「个人开箱 / 立刻进团队」双路径路由
- **理由**：兼顾存量零回归、异步 seed 解包体验、全新直达 `/onboarding` 以及“下载安装后也能立刻进入团队”的明确用户要求：
  1. **冷启动模式判定优先级**：
     1) 显式 CLI `--im-origin <url>` → `remote`；
     2) 外部深链 `crewden-desktop://connect?...` → 沿用既有深链切服确认与团队连接流；
     3) 磁盘已存在 `host-config.json` → 严格沿用既有配置（旧版 `host-config.json` 缺 `workspace_mode` 时默认反序列化为 `remote`，确保存量远端用户升级零干扰）；
     4) 存在 `desktop-defaults.json`（`default_im_origin`）或环境变量 `CREWDEN_DEFAULT_IM_ORIGIN` → `remote`（企业私有定制包不变）；
     5) 以上皆无（全新官方通用包）→ 初始化 `workspace_mode = solo`。
  2. **统一异步启动状态机（对齐既有 `seed_status`）**：
     - 状态流转：`SeedPreparing`（解包 runtime + app）→ `SoloStarting`（拉起 Solo IM 等 `/health` → `solo-bootstrap` → `local-admin connect` 自动绑定本机并确认在线）→ `SoloReady` / `SoloFailed(reason)`。
     - **宿主页面呈现边界**：在 `SeedPreparing` 与 `SoloStarting` 阶段，复用并扩展 `host_server.rs` 的同风格宿主准备页（展示当前阶段进度，并**始终渲染清晰可点击的「连接团队 / 自建服务器」按钮**，支持展开输入团队地址并调用 `PUT /desktop/v1/server` 立即切往团队服，无需等待本机个人模式跑完！）；在 `SoloFailed` 阶段，展示宿主诊断恢复页（自然语言失败原因 +「重试启动」调用 `POST /desktop/v1/solo/retry` +「查看本机日志」+「改为连接团队 / 自建服务器」）。
  3. **首次进入 `/onboarding` 与续接路由（解决默认落 `/chat` 与闪现 Step 0 问题）**：
     - 当 `workspaceMode === 'solo'` 且前端首次进入 `/` 或 `/chat`（来自冷启动默认打开 `/chat`）时，若本机用户尚无已绑定 PA 且尚无本地已缓存聊天历史，路由守卫自动导航至 `/onboarding`（而不是停在 `/chat` 空态页）；用户中途关闭应用再次打开时依然自动续接 `/onboarding`；若已有 PA 绑定或已存在本机历史记录（含完全断网冷启动），直接留在 `/chat`。
     - 宿主在转入 `SoloReady` 前确认 Solo Node 已完成绑定并处于在线状态；`/onboarding` 在 `isDesktopSoloMode()` 下隐藏 Step 0 命令行安装卡与「返回 Step 0」按钮（若节点短暂重连中仅显示轻状态提示而非闪回 Step 0），直接落在 **Step 1（配置模型服务）** → 验证通过后自然进入既有的 **Step 2（PA 简便配置页）** → 创建后进入 `/chat`。
     - `/onboarding` 顶栏/底栏同样提供清晰可点击的 **「连接团队 / 自建服务器」** 按钮，让刚打开的新用户随时可立刻进入团队。

### D6：登录态双向切服组件与本机模式 UI 精简完整清单
- **理由**：修正既有 `DesktopServerSwitchModal`（仅深链确认）与 `UserMenu`（强绑定 `signOut`）的职责错配，并把所有与本机单人模式冲突的多租户/密码入口一次收口干净：
  1. **通用登录态双向切换入口**：
     - 新增通用弹窗组件 `DesktopWorkspaceSwitchDialog`（保留 `DesktopServerSwitchModal` 专职外部深链确认不变）：
       - 在 Solo 模式下：提供输入团队服务器地址（默认回填 `lastRemoteImOrigin` 若存在）的「连接团队 / 自建服务器」动作；
       - 在 Remote 模式下：当 `soloAvailable === true` 时提供一键「切换到本机工作区（免登录）」按钮，以及切换到其他团队服务器表单。
     - 在 `UserMenu`、窄屏 `MePage` 与 Solo `/onboarding` 页挂载触发入口；切服动作调用 `PUT /desktop/v1/server`，**绝不调用 `/im/v1/auth/logout`**，仅执行 `useAuthStore.getState().clear({ preservePersistence: true })` 保留原工作区本地离线缓存；切入 Solo 或切往已有存储会话的 Remote 时统一重载 `/`（由认证恢复流无缝进入 `/chat` 或 `/onboarding`），仅无会话的 Remote 落入 `/login`。
     - 在未登录页的 `DesktopServerBar` 中也提供一键「使用本机工作区（免登录）」入口，并修正切服后对 Solo 跳转 `/` 而非强跳 `/login`。
  2. **本机模式（`isDesktopSoloMode() === true`）完整界面精简清单**：
     - `OnboardingPage`：跳过 Step 0，隐藏「返回 Step 0」与 Step 2 的「协作范围（团队公开 / 私有）」控件（创建 PA 默认传 `owner_only`），增加「连接团队 / 自建服务器」入口；
     - `UserMenu` & 窄屏 `MePage`：隐藏「退出登录」，展示「连接团队 / 自建服务器」；
     - `AccountPage`：隐藏「团队空间 / 申请加入公司 `/membership`」卡片以及「修改密码 / 绑定邮箱 / Google & GitHub OAuth」安全区（本机随机密码账号无修改密码与第三方登录语义），保留显示名、头像与语言设置；
     - `PersonalAgentDialog`、`AgentCreatePage`、`AgentDetailPage`：隐藏「团队公开 / 项目级 / 私有」协作范围选择器（Solo 模式创建/编辑默认保持 `owner_only`）；
     - 侧边栏/设置路由：隐藏「公司成员 / 审批」与 `/membership` 引导入口。

### D7：Solo 热更新专属状态机与 `shell_protocol` 递增策略
- **理由**：
  1. **递增 `shell_protocol`（macOS `2 → 3`、Windows `3 → 4`）**：同步更新 `apps/desktop/src/updater.rs::CURRENT_DESKTOP_SHELL_PROTOCOL` 与 `scripts/build-desktop-archives.py::PLATFORM_CONFIG[*].shell_protocol`。原因在于 Rust 宿主新增了 `Solo IM` 生命周期监管、父进程联动与新 `/desktop/v1/*` 契约，递增后存量旧壳按既有原生安装包升级引导完成外层宿主升级，保留原远端连接并立刻获得完整本机工作区切换能力；同时前端仍读取 `soloAvailable` 作为兜底防呆。
  2. **Solo 更新发现**：本机模式下 `updater.rs` 继续请求当前 `runtime_im_origin` 的 `GET /install/manifest.desktop-darwin-arm64.json` / `manifest.desktop-win32-x64.json`（由本机 IM 开启 `IM_OFFICIAL_RELEASE_FALLBACK=1` 提供官方 GitHub Release 清单，离线返回 503 `"not published"` 时静默降级）。
  3. **Solo 热更新协调切换（绕开 `begin_node_update` 且无同步锁跨 `.await` 风险）**：
     - `HostSharedState` 新增 `solo_transition_lock: tokio::sync::Mutex<()>`（串行化 Solo 启动、切服与热更新）与 `solo_update_paused: AtomicBool`（通知 `spawn_managed_node_supervisor` 暂停监管，避免与热更新竞态），绝不跨 `.await` 持有同步 `std::sync::Mutex`（`node_lifecycle`）；
     - 切换流程：① 轮询本机 Node `active_tasks`，若 `> 0` 进入既有 `waiting_for_tasks` 并支持 `cancel_desktop_update` 取消；② 取得 `solo_transition_lock` 并置 `solo_update_paused = true`；③ 短时加 `node_lifecycle` 锁停 Solo Node → 异步优雅停 Solo IM；④ 在 `startup_backups["solo://local"]` 备份旧双指针，原子写入新 `desktop-ui-active.json["solo://local"]` 与 `connections/solo-local/.desktop-active.json`；⑤ 用新版归档拉起 Solo IM 并异步轮询 `/health`（15 秒超时）→ 刷新自举会话 → 拉起 Solo Node 并校验就绪；⑥ 若第 ⑤ 步任一环节失败，立即自动恢复旧双指针并重新拉起旧版 Solo IM + Solo Node，记录回滚阻断标记防止死循环；成功则清除备份、释放 `solo_update_paused` 并递增 `reload_generation` 触发主窗口保草稿刷新。

## 接口与数据流

### 1. 共享契约增量（`packages/product-contracts` + 生成产物同步）

- `packages/product-contracts/src/desktop-local-wire.ts`（`desktopBootPayload` 新增可选字段）：
  - `workspaceMode?: 'solo' | 'remote'`
  - `storageKey?: string`（Solo 为 `'solo://local'`，Remote 为规范化 `imOrigin`）
  - `soloAvailable?: boolean`
  - `soloStartupState?: 'ready' | 'starting' | 'failed'`
  - `soloStartupError?: string | null`
  - `lastRemoteImOrigin?: string | null`
- `packages/product-contracts/src/desktop-http.ts`（同步生成 `apps/desktop/src/generated_desktop_http.rs`）：
  - `GET /desktop/v1/context`：响应 schema 同步扩展上述 `workspace_mode`、`storage_key`、`solo_available`、`solo_startup_state`、`solo_startup_error`、`last_remote_im_origin` 字段（通过 `checked_json_response` 强校验）；
  - `PUT /desktop/v1/server`：请求 schema 扩展为支持 `{ mode: 'solo' } | { mode?: 'remote', im_origin: string }`，响应返回 `{ workspace_mode, storage_key, im_origin, context_epoch }`；
  - `POST /desktop/v1/solo/retry`：触发重新拉起本机工作区并返回当前 `{ solo_startup_state, solo_startup_error }`。
- `packages/product-contracts/src/im-http-routes.ts` & `im-identity-http.ts`（同步生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` & `NativeHTTPValidation.js`）：
  - 新增 `POST /im/v1/auth/solo-bootstrap`（请求 `{ display_name?: string, locale?: string }`，响应 `{ access_token, refresh_token, user }`）；
  - `GET /im/v1/auth/config` 响应新增可选字段 `solo_mode?: boolean`（旧版客户端与 iOS 缺省回退为 `false`）。

### 2. Desktop 持久化配置增量（`apps/desktop/src/config.rs`）

- `PersistedHostConfig`（所有新增字段带 `#[serde(default)]`，保证存量旧配置无缝反序列化）：
  - `workspace_mode: WorkspaceMode`（缺省为 `Remote`；仅在全新无 `host-config.json`、无 `desktop-defaults.json`、无 `--im-origin`、无深链时首次写入 `Solo`）
  - `solo_im_port: u16`（默认 `18011`）
  - `last_remote_im_origin: Option<String>`
- `DesktopPaths` 新增：
  - `solo_im_data_dir()` → `<nano_install_root>/solo-im`
  - `solo_im_pid_path()` → `<nano_install_root>/solo-im/.solo-im.pid`
  - `solo_im_log_path()` → `<nano_install_root>/solo-im/im-server.log`
  - `connection_dir_for_key(storage_key)`：`solo://local` → `<nano_install_root>/connections/solo-local`；其他 → `connections/<sha256(storage_key)[..16]>`。

### 3. 全新首次启动与「直入个人 / 立刻进团队」主流程时序

```mermaid
sequenceDiagram
  participant User as 用户
  participant Host as Desktop Rust Host
  participant SoloIM as 内置本机 IM (127.0.0.1:<port>)
  participant Node as 内置本机 Node (--config solo-local)
  participant WV as Desktop WebView

  User->>Host: 双击打开全新官方通用安装包
  Host-->>WV: 立即展示宿主准备页（始终露出「连接团队 / 自建服务器」按钮）
  alt 用户点击「连接团队 / 自建服务器」
    User->>WV: 输入团队 IM 地址并确认
    WV->>Host: PUT /desktop/v1/server { mode: "remote", im_origin }
    Host->>Host: 取消/优雅停 Solo 启动 → 切至目标团队 IM
    Host-->>WV: 加载团队登录/注册页
  else 继续默认本机个人开箱
    Host->>Host: SeedPreparing 解包校验完成 → 进入 SoloStarting
    Host->>Host: 核查 .solo-im.pid 回收残留 → 探测端口(默认18011) → 同步 solo-local/config.yaml
    Host->>SoloIM: spawn node apps/im-server/lib/main.js serve<br/>(IM_SOLO_MODE=1, IM_SOLO_BOOTSTRAP_SECRET=mem, 父进程死亡联动)
    Host->>SoloIM: 轮询 GET /health 直至 200
    Host->>SoloIM: POST /im/v1/auth/solo-bootstrap (loopback + 内存密钥头)
    SoloIM-->>Host: 200 { access_token, refresh_token, user }
    Host->>Host: 持久化会话至 sessions.by_origin["solo://local"]
    Host->>Node: local-admin inspect/connect --config solo-local/config.yaml --origin http://127.0.0.1:<port>
    Node->>SoloIM: Outbound WS node.register + 启动 DSH
    Node-->>Host: ready=true, connected=true → 状态切换 SoloReady
    Host-->>WV: 加载 SPA（注入 workspaceMode='solo', storageKey='solo://local'）
    WV->>SoloIM: 核对尚无 PA 且无本地历史 → 自动导向 /onboarding (Step 1)
    User->>WV: 配置模型 API Key 并验证成功 → 进入既有 Step 2 (PA 简便配置页，隐藏团队范围)
    User->>WV: 确认创建个人助手 → 进入 /chat 与本机 PA 真实对话
  end
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 在 `isDesktopSoloMode()` 为 `true` 时自动把无 PA/无历史本机用户导向两步 `/onboarding`（跳过 Step 0，支持 ChatGPT 一键直登、标准品牌服务商名与「怎么称呼你」）、在 `UserMenu` / `MePage` / `AccountPage` / `ConversationSidebar`（隐藏「同事」分类并在 `+` 菜单提供「加入团队」） / `NodesPage`（隐藏无效「连接节点」） / `PersonalAgentDialog` / `AgentCreatePage` / `AgentDetailPage` 精简不适用多租户与密码入口、提供自然语言「加入团队 / 回到个人空间」双向切服入口，并将宿主实体统一称为「节点」；普通浏览器访问远端/自建 IM 时 `isDesktopSoloMode()` 恒为 `false`。 |
| `Desktop (macOS)` | `native-sync` | Apple Silicon DMG 归档纳入 `apps/im-server`（含 arm64 `sharp`）、递增 `shell_protocol` 至 `3`；Rust 宿主实现 `local_im.rs` 单实例排他与管道 EOF 父进程死亡联动、系统用户称呼自动探测（`id -F` / 环境变量回退）、双键模型与 `local-admin --config`、内存密钥自举与 30 天过期自愈、宿主准备/诊断页即时「加入团队」入口、托盘菜单「节点与运行设置…」同步、全路径停机与异步安全热更新回滚。 |
| `Desktop (Windows)` | `native-sync` | Windows x64 Setup 归档纳入 `apps/im-server`（含 win32-x64 `sharp`）、递增 `shell_protocol` 至 `4`；Rust 宿主同 macOS 并使用 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）绑定父进程死亡清理及命名管道 IPC 隔离，并在安装器首启与覆盖升级 CI 冒烟验证。 |
| `iOS` | `native-sync` | 原生 iOS 客户端同步生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js` 兼容 `GET /im/v1/auth/config` 新增的可选 `solo_mode` 字段，并同步将全端宿主实体文案由「电脑」统一为「节点」（如「我的节点」「选择节点」「节点离线」等，保留 `computer_use`「电脑操作」与手机发链接到电脑指代）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 复用 `apps/node` 的 `local-admin --config` 与 `connect/inspect/lifecycle` 契约，并在 `apps/node/src/model-setup.ts`（配合 `packages/dsh-integration/src/model-setup.ts`）使 ChatGPT 订阅（`openai-codex`）登录一次挂载目录全部可用模型、以旗舰模型为默认并只探测主模型连通性。 |

### 真机体验快修补充（As-built，事后形成）

用户在真机试玩 `Crewden.app` 后选择快修模式打磨体验，实际增量实现如下：
1. **本机身份去工程占位**：`apps/desktop/src/local_im.rs` 新增 `detect_os_user_display_name()` 并在 `POST /im/v1/auth/solo-bootstrap` 传入 `display_name`；`apps/im-server/src/identity.ts` 优先采用系统用户名（缺省回退 `"我"`），且对仍持旧默认占位（`"本机用户"` / `"Local User"` / `"我"` / `"Me"`）的存量行幂等修复，保留用户手改昵称；开箱第二步补充「怎么称呼你」调用 `PATCH /im/v1/me` 更新显示名；个人菜单与账号页在 Solo 模式下以「个人空间」替代 `@local`。
2. **自然语言团队入口与个人空间去死胡同**：跨宿主准备页、诊断页、`DesktopWorkspaceSwitchDialog`、`DesktopServerBar`、`DesktopServerSwitchModal`、`UserMenu`、`MePage`、`AccountPage` 统一去除“自建服务器 / IM 服务地址”表述，简化为「加入团队」与「回到个人空间」；Solo 模式下 `ConversationSidebar` 隐藏永远为空的「同事」筛选项并在 `NewConversationMenu`（`+`）内新增「加入团队」，`NodesPage` 隐藏无效的「连接节点」按钮。
3. **ChatGPT 订阅一键直登与两步开箱视觉对齐**：`ModelServicesPanel` 移除未登录前的模型下拉选择，授权成功后由 `apps/node/src/model-setup.ts` 注册 `openai-codex` 目录全部模型（显示名 `ChatGPT`，默认置顶 `gpt-6.2-sol`）；`OnboardingPage` 与 `ModelServiceEditor` 采用固定高度墨线点阵卡片消除切换跳动与焦点框裁切，首次设置隐藏冗余服务名与废话提示、规范内置服务商标准品牌大小写（`OpenAI` / `Anthropic` / `DeepSeek` 等），并在未手改助手名时随语言切换自动联动 `小助理` ↔ `My assistant`。
4. **全端“节点”术语统一**：Web/Desktop（`zh.json`、`en.json`、`DesktopLocalComputerCard`「本机节点」及设置/引导页）、桌面托盘（`apps/desktop/src/tray.rs`）与原生 iOS（`NanoIM/Features/{Me,Agents,Chat}`、`InAppIMLink.swift`）统一将宿主实体改称「节点 / Node」。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约与安全架构审查 | 1) Desktop 归档、`layout.mjs verify` 与 `desktop-candidate.yml` 是否完整纳入 `apps/im-server` 与 `sharp`；2) `solo-bootstrap` 是否严格满足 `selfManagedAuth`、`isSetupRequired()===false`、高熵密钥+回环限制、`IM_PUBLIC_MODE=1` 不注册与宿主代理 403 拦截；3) 双键模型、`local-admin --config`、单实例防双开与父进程联动、30 天刷新自愈、异步安全热更新回滚及 `shell_protocol` 递增是否闭合；4) 五端契约生成、架构依赖红线、根目录 `SPEC.md` 更新与 delta-spec 是否一致。 | `change-code-review`（Gate 4） | 静态 diff + 后端/Rust/前端单测 + `pnpm check:client-contracts` + `pnpm inventory:contracts` + `pytest tests/contract/` + `docs-check` + 双平台 CI 冒烟日志。 |
| G2：桌面首启旅程与前端体验审查 | 1) 全新本机冷启动是否在准备页与引导首屏都可立刻点「连接团队 / 自建服务器」，且选择个人使用时免登录直达模型配置 → PA 简便配置页 → 聊天、无闪现 Step 0、中途关闭可续接；2) 本机工作台是否隐藏全部多租户/密码噪音（`UserMenu`/`MePage`/`AccountPage`/`OnboardingPage`/`PersonalAgentDialog`/普通助手范围）且完全断网可打开浏览历史；3) 存量远端 `host-config.json`、企业预设与 Solo ↔ Remote 不退登录双向切换是否隔离无串台；4) 启动失败诊断页是否清晰不白屏且桌面视口一屏可读。 | `product-journey-review` + `frontend-experience-review`（Gate 4，合并同组共享隔离现场） | 隔离 `--isolated-root` 启动真实 Desktop 宿主（含内置 Solo IM + Solo Node）与对照远端测试 IM，用真实浏览器/WebView 走通全新个人首启、立刻改连团队、断网冷启动、Solo ↔ Remote 双向切换、存量兼容与启动失败诊断页，并核对代表性截图。 |

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 面向 `docs/specs/im/desktop-client.md` 新增 1 条 Requirement（`Desktop 官方通用包默认免登录进入本机个人工作区并支持与远端团队服务器隔离切换`），覆盖全新本机免登录直达引导、首屏即刻改连团队入口、精简多租户入口、断网可用、存量/企业预设零回归、热更新保态与故障可诊断。
- `im/auth-tenancy`: [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md) — 面向 `docs/specs/im/auth-tenancy.md` 新增 1 条 Requirement（`桌面受管本机模式提供仅限本机回环宿主密钥的免登录初始化与会话恢复`），约束 `solo-bootstrap` 的回环与高熵密钥边界、`IM_PUBLIC_MODE` fail-closed 与 `/setup` 互斥。
- `im/spec`: [specs/im/spec.md](specs/im/spec.md) — 同步 `docs/specs/im/spec.md` 中 `Auth and Tenancy`（23 → 24）与 `Desktop Client`（9 → 10）的摘要与 Requirement 计数。
- `gateway`: `no spec delta` — 复用既有 Node `local-admin --config`、设备绑定与 `im_service.url` 契约，不改变 Gateway 对外行为。

## 风险与回退

- **风险 1：`sharp` 原生二进制在 Windows x64 / macOS arm64 精简打包中漏文件导致本地 IM 启动崩溃**
  - 缓解：`packaging/desktop/layout.mjs verify` 显式执行 `sharp` 最小生成校验，且 `desktop-candidate.yml` 双平台 CI 实跑受管 Solo IM 启动冒烟。
- **风险 2：端口冲突或异常崩溃残留旧 `Solo IM` 导致 SQLite 双开写损坏**
  - 缓解：`.solo-im.pid` 身份校验回收 + Unix 管道 EOF / Windows Job Object 父进程死亡联动 + 全退出路径显式停机；确认无残留后才在被非 Solo 进程占用时顺延端口并原子同步 `solo-local/config.yaml`。
- **风险 3：30 天刷新令牌过期或 Solo 热更新竞态导致锁死或死锁**
  - 缓解：Solo 刷新 401 自动由宿主重调 `solo-bootstrap` 续期；热更新采用独立异步 `solo_transition_lock` + `solo_update_paused` 协调，绝不跨 `.await` 持同步锁，失败自动回滚双指针。
- **回退方案**：热更新失败自动恢复 `startup_backups["solo://local"]` 切回旧版 Solo IM + Solo Node；代码层整 unit 可独立回滚，不涉及生产数据库迁移。

## 一次性部署迁移

无。存量生产 IM 与存量已连接远端 IM 的 Desktop 用户（`host-config.json` 缺 `workspace_mode` 字段时默认保留 `remote`）均可平滑升级，无需一次性迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Desktop 宿主（含内置本机 IM + 本机 Node） | `cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --stop` | `IM_OFFICIAL_RELEASE_FALLBACK=0 cargo run --manifest-path apps/desktop/Cargo.toml -- --isolated-root "$ISO_ROOT" --headless-host --seed-archives-dir "$SEED_DIR"` | `curl -fsS -H "x-crewden-reload-token: $RELOAD_TOKEN" "http://127.0.0.1:${HOST_PORT}/desktop/internal/status"` 及核对 `$ISO_ROOT/desktop/host-state.json`（`ready=true`）与 `GET /desktop/v1/context`（`workspace_mode="solo"`, `solo_startup_state="ready"`） |
| 对照远端测试 IM（验证 Solo ↔ Remote 切换用） | `kill "$REMOTE_IM_PID"` | `IM_DB_PATH="$ISO_ROOT/remote-im.sqlite3" IM_PUBLIC_URL="http://127.0.0.1:18021" node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18021` | `curl -fsS http://127.0.0.1:18021/health` |

**隔离场景复现步骤（供 Gate 4 G2 直接复用）**：
- **全新个人首启 & 立刻切团队**：在空 `$ISO_ROOT` 启动宿主后打开 `http://127.0.0.1:${HOST_PORT}/`，核实准备页与 `/onboarding` 均有可点击「连接团队 / 自建服务器」按钮；分别验证直接接入对照远端 IM 与继续本机模型配置 → PA 简便配置 → `/chat`。
- **完全断网冷启动**：已完成本机对话后，停止宿主并以 `HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 NO_PROXY=127.0.0.1,localhost IM_OFFICIAL_RELEASE_FALLBACK=0` 重启同一 `$ISO_ROOT`，验证主窗口直接打开 `/chat` 并完整呈现既有历史与助手，无断网阻断页。
- **本机 IM 启动失败诊断页**：在独立隔离目录 `$ISO_FAIL` 中将 `$ISO_FAIL/nano/solo-im` 设为只读目录（`chmod 500`）启动宿主，验证数秒内呈现自然语言失败诊断页且提供「重试」「查看本机日志」「连接团队 / 自建服务器」入口，恢复目录写权限点「重试」即可成功恢复。

**Review 驱动方式**：在独立 worktree 中完成 `pnpm build`、前端构建与 `scripts/build-desktop-archives.py` 种子归档构建后，按上表在 `--isolated-root` 启动真实 Desktop 宿主（绝不触碰 `~/Library/Application Support/CrewdenDesktop` 与 `~/.nanoassistant`），通过 Playwright/Chromium 执行连续旅程与体验走查；双平台真实安装包与 `sharp` 冒烟复用 PR CI `desktop-candidate.yml`。

**验收前置**：本机 Node 24.22.1 + pnpm 11.7.0 + Rust toolchain（通过 `python3 scripts/dev_host.py check` 与 `cargo --version` 确认）；模型连通步骤在隔离测试中可使用可控本地/测试模型配置或本机 `e2e_config`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Desktop 本机免登录开箱全链路交付 | - | - | `scripts/desktop_archive_graph.py`、`scripts/build-desktop-archives.py`、`packaging/desktop/layout.mjs`、`.github/workflows/desktop-candidate.yml`、`packages/product-contracts`（含生成契约与 iOS 同步产物）、`apps/im-server`、`apps/desktop`、`src/IM/frontend`、`SPEC.md`、相关测试与双平台 CI 冒烟 | `[reviewer]` 1) 干净隔离环境首次打开官方通用 Desktop 时，准备页与 `/onboarding` 首屏均可立刻点击「连接团队 / 自建服务器」进入团队登录/注册；继续个人使用时自动就绪本机工作区与本机节点，免登录直达「模型连接 → PA 简便配置页 → 聊天」（无闪现 Step 0），中途关闭重开可续接；2) 本机工作台隐藏 `UserMenu`/`MePage`/`AccountPage`/`OnboardingPage`/`PersonalAgentDialog`/普通数字员工表单中的多租户与密码噪音，保留 PA、自建数字员工、轨迹直读与工作区直达，完全断网可打开浏览历史；3) 存量远端 `host-config.json`、企业 `desktop-defaults.json` 与外部深链均保持零回归，登录态 Solo ↔ Remote 双向切换不退出原账号且数据严格隔离；4) 托盘常驻、登录自启、端口避让、热更新协同切换与回退、本机 IM 启动失败诊断页表现清晰且不损坏数据。<br>`[worker]` 1) `build-desktop-archives.py` 断言并打包 `apps/im-server/lib/main.js` + `lib/schema.sql`，`layout.mjs verify` 在 macOS/Windows 均通过 `sharp` 冒烟；2) `apps/im-server` 单测覆盖 `solo-bootstrap` `selfManagedAuth`、幂等、回环与高熵密钥校验、错密钥 403、`IM_PUBLIC_MODE=1` 拒绝及 `isSetupRequired()===false` 阻断 `/setup`；3) `apps/desktop` Cargo 测试覆盖冷启动优先级、双键模型与 `local-admin --config`、`.solo-im.pid` 残留回收与父进程死亡联动、30 天刷新 401 自动续期、宿主代理封堵 `/im/v1/auth/solo-bootstrap`、端口避让原子写回、异步安全 Solo 热更新与回滚、全路径停机与 `shell_protocol` 递增（macOS 3 / Windows 4）；4) 前端单测覆盖 Solo 首启导流 `/onboarding`、UI 精简与 `DesktopWorkspaceSwitchDialog` 双向切服；5) 根目录 `SPEC.md` 同步更新，`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pytest tests/contract/`、`./scripts/docs-check` 与 PR CI 双平台 `desktop-candidate.yml` 冒烟全绿。 |
