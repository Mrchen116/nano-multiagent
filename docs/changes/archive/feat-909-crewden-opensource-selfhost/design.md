# feat-909: Crewden 开源就绪与 Docker 一键自托管 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **根目录开源门面与容器构建**：
  - `README.md`（现有为偏内部开发/运维视角的中文文档，重写为面向外部开源用户的 Crewden 英文主门面）
  - `README.zh-CN.md`（新增，与英文 `README.md` 内容对等的中文门面）
  - `CONTRIBUTING.md`（新增，面向外部贡献者的社区指南）
  - `LICENSE`（现有已为 `MIT License`，保持不变）
  - `Dockerfile`、`.dockerignore`、`docker-compose.yml`（新增，官方单容器 IM 镜像与 Compose 部署模板）
  - `.github/workflows/docker-im.yml`（新增，多架构 `linux/amd64,linux/arm64` 构建并发布单容器 IM 镜像至 GHCR）
- **共享契约、Desktop 宿主与客户端代码生成**：
  - `packages/product-contracts/src/im-http-routes.ts`（登记 `POST /im/v1/auth/setup`）
  - `packages/product-contracts/src/im-identity-http.ts`（`authConfigResponse` 增加 `setup_required: z.boolean().default(false)`，新增 `identityHttp.setup`）
  - `packages/product-contracts/src/desktop-http.ts`（新增 `authSetup` 拦截路由）
  - `scripts/generate-desktop-http.ts`（将 `authSetup` 绑定至 `handle_im_auth_setup`）
  - `apps/desktop/src/host_server.rs`（新增 `handle_im_auth_setup` 复用 `forward_im_auth_establish`，并在 `apps/desktop` 补充宿主单测）
  - 经 `scripts/generate-client-contracts.ts` 与 `scripts/generate-desktop-http.ts` 重新生成的 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`apps/desktop/src/generated_contracts.rs`、`apps/desktop/src/generated_desktop_http.rs`
  - `scripts/contract-inventory/http-boundary.ts`（登记 `apps/im-server/src/official-release.ts` 到 `transportModules`）与 `scripts/contract-inventory/external.ts`（登记 `official-release.ts` 的 GitHub Releases API/资产拉取与 `scripts/publish-node-release.mjs` 的 `gh release upload`）
- **IM 服务端 (`apps/im-server`)**：
  - `apps/im-server/src/main.ts`（`init-admin` / `create-reset-link` / `enroll-device` 传入解析后的 `dbPath` 给 `resolveSecret(dbPath)`；`serve` 模式支持 `IM_HOST`，未显式传入 `IM_PUBLIC_URL` 时默认使用 `http://localhost:<port>`，显式无效值仍报错退出）
  - `apps/im-server/src/server.ts`（`resolveSecret(dbPath)` 持久化与损坏/空文件保护、共享 `allowedBrowserOrigins(publicUrl)` helper 统一回环双别名 Origin/CSP 对齐、公开路由白名单与 SPA `/setup` 回退、启动非阻塞官方发布清单预热 + 首访有界短等待与 `onClose` 中止清理）
  - `apps/im-server/src/identity.ts`、`apps/im-server/src/identity-routes.ts`、`apps/im-server/src/gateway.ts` 与 `apps/im-server/src/trajectory.ts`（`isSetupRequired` 判定、原子化 `setupInitialAdmin` 事务、`GET /im/v1/auth/config` 返回 `setup_required`、`POST /im/v1/auth/setup` 纳入 `browserOriginProtected` 与来源限流桶；`identity-routes.ts`、`/im/ws/user` 与 `/im/ws/agent-trajectory` 均统一复用 `allowedBrowserOrigins`）
  - `apps/im-server/src/official-release.ts`（新增非阻塞官方 GitHub Release 清单回退解析器，本地 `IM_NODE_RELEASE_DIR` 始终优先）、`apps/im-server/src/install.ts`、`apps/im-server/src/node-updates.ts`、`apps/im-server/src/onboarding.ts`、`apps/im-server/src/context.ts`
- **发布脚本**：
  - `scripts/publish-node-release.mjs`（在匿名下载并校验全部程序包通过、生成正式 `manifest*.json` 之后，通过 `gh release upload` 追加上传已验证的 `manifest*.json` 资产）
- **Web 前端 (`src/IM/frontend`)**：
  - `src/IM/frontend/src/app/router.tsx`（新增 `/setup` 路由）
  - `src/IM/frontend/src/features/auth/initial-setup-page.tsx`（新增，复用 `AuthPageFrame`、`intent="register"`、`<DesktopServerBar />` 与既有认证表单组件）
  - `src/IM/frontend/src/features/auth/auth-api.ts`、`auth-session.ts`、`use-auth-config.ts`（新增 `markAuthSetupCompleted()`）、`auth-form-feedback.ts`（区分 `setup_already_completed` 409 与 `usernameTaken`）、`login-page.tsx`、`register-page.tsx`
  - `src/IM/frontend/src/features/home/public-home-page.tsx`（`restoreSession` 入口在 `setup_required === true` 时重定向至 `/setup`）
  - `src/IM/frontend/src/i18n/locales/en.json`、`zh-CN.json`
- **长期文档同步**：
  - `docs/operations/local-stack.md`（补充 Docker 一键自托管、自动密钥持久化、首次管理员向导与私网 `IM_ALLOW_PRIVATE_HTTP=1` 说明，并修复 L17 原指向中文锚点 `../../README.md#自行部署-im` 的链接避免 `docs-check` 断链）

### 既有约束

- **架构红线 (`SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`)**：`apps/im-server` 只依赖 `@nano/product-contracts`，严禁导入 `apps/node`、`packages/personal-assistant`、`packages/channels` 或 `@deepseek-ai/*`；轨迹查看器仅在 Docker **构建阶段**使用 `@deepseek-ai/*` UI 包生成静态资产 `packages/dsh-trajectory-viewer/dist`，**运行时镜像**不含任何 `@deepseek-ai/*` 依赖。
- **公网模式与 Origin 安全底线 (`apps/im-server/src/server.ts` / `identity-routes.ts`)**：`IM_PUBLIC_MODE=1`（`public-server` 命令）继续强制要求显式配置 `IM_JWT_SECRET`（>= 32 字符）与 `https://` `IM_PUBLIC_URL`；所有浏览器 Cookie 认证入口（含 `POST /im/v1/auth/setup`）必须受 `browserOriginProtected` 与来源限流保护；`classifyOriginSecurity` 对公网明文 HTTP 的拦截红线保持不变。
- **Desktop 认证会话拦截边界 (`apps/desktop/src/host_server.rs`)**：Desktop 宿主通过 `forward_im_auth_establish` 拦截认证建连请求、剥离 `X-IM-Session: browser` 获取 JSON 令牌对并持久化 `refresh_token`，再向 WebView 返回不含 `refresh_token` 的 `{ access_token, user }`；凡新建建连端点必须接入同一宿主拦截机制，否则 WebView 会触发 Zod 失败且丢失会话。
- **客户端契约与外部边界盘点 (`pnpm check:client-contracts` / `pnpm inventory:contracts`)**：新增 IM/Desktop HTTP 路由须同步重新生成 Swift / Rust 产物与 `NativeHTTPValidation.js`；新增运行时 `fetch` 模块与发版 CLI 调用须登记至 `scripts/contract-inventory/{http-boundary.ts,external.ts}`。
- **发布源信任边界 (`packages/product-contracts/src/node-update.ts`)**：所有官方回退清单必须通过 `parseReleaseManifest` 严格校验，固定锚定 `https://github.com/Mrchen116/nano-multiagent/releases/download/v<X.Y.Z>/`，绝不接受未校验或任意域名的下载地址。
- **随包内置 Skill、Context 与离线评测底座**：本 unit 不修改 Agent 工具、工作模式、权限矩阵、模型可见 Context、PA 运行时装配或离线评测宿主，不触发随包内置 Skill 同步、Context 评审或离线评测底座同步。

### 可复用能力

- **`identity.ts` 内部同步注册与公司初始化逻辑**：提取共享同步事务写入逻辑，使 `setupInitialAdmin` 在 worker 线程完成 bcrypt 密码哈希后，于单次同步 SQLite 事务内复核 `isSetupRequired()` 并原子创建用户 + 写入 `company_initialization`（避免与既有 `initializeCompany` 嵌套 `BEGIN IMMEDIATE`）。
- **`forward_im_auth_establish` (`apps/desktop/src/host_server.rs`)**：Desktop 宿主直接复用该函数实现 `handle_im_auth_setup`，与 `handle_im_auth_login` / `handle_im_auth_register` 保持完全一致的会话持久化与通知守护启动逻辑。
- **`AuthPageFrame`、`AuthTextField`、`AuthPasswordField`、`AuthAlert`、`DesktopServerBar`、`validateRegistration` (`src/IM/frontend/src/features/auth/`)**：直接复用 Crewden 既有认证视觉壳、字段校验与中英文错误反馈体系构建 `InitialSetupPage`，复用 `intent="register"` 避免与已登录 `/onboarding` 占用的 `ProductHeader page="setup"` 冲突，无需独立 HTML 原型。
- **`useAuthConfig` (`src/IM/frontend/src/features/auth/use-auth-config.ts`)**：已有 `/im/v1/auth/config` 拉取、缓存与旧服务 404 回退，直接扩展 `setup_required: z.boolean().default(false)` 并补充 `markAuthSetupCompleted()`，零破坏旧服兼容、iOS `NativeHTTPValidation.js` 及现有单测。
- **`parseReleaseManifest` (`packages/product-contracts/src/node-update.ts`)**：作为本地与远端官方清单的唯一严格校验器。
- **`src/IM/frontend/public/og-image.png`**：作为 `README.md` / `README.zh-CN.md` 顶部品牌视觉图直接复用。

### 相关历史

- `feat-854` / `feat-891`（Auth 配置能力与多认证方式）：建立了 `/im/v1/auth/config` 驱动认证页面呈现、浏览器 Origin 校验与 iOS `AuthPhase1Tests.swift` 契约，本次直接沿用并保持 `setup_required` 向后兼容。
- `feat-867`（Crewden Desktop 与多端下载入口）：建立了 Desktop 宿主认证拦截、`installMaterials` HTML bootstrap 注入与 `manifest.desktop-*.json` 读取逻辑，本次在其上补齐 `authSetup` 宿主拦截与官方 GitHub Release 回退源。

## 架构总览

```mermaid
flowchart TD
  User["管理员 / 团队成员浏览器"] -->|HTTP / WS| Container["Single Container: Crewden IM (Node 24 + node:sqlite)"]
  Desktop["Crewden Desktop (macOS / Windows)"] -->|"authSetup -> forward_im_auth_establish"| Container
  Container --> Static["预构建静态资产: Web Frontend + Trajectory Viewer"]
  Container --> DataVol["持久卷 /data: im_service.sqlite3 + uploads/ + .im_jwt_secret"]
  Container --> Setup["首次访问检测 setup_required -> /setup -> POST /im/v1/auth/setup"]
  Container --> ManifestResolver["ReleaseManifestResolver (启动非阻塞预热 + 首访有界短等待)"]
  ManifestResolver -->|"1. 优先"| LocalDir["本地 IM_NODE_RELEASE_DIR（如已配置）"]
  ManifestResolver -->|"2. 回退（校验缓存 + parseReleaseManifest）"| GitHub["GitHub Releases API (Mrchen116/nano-multiagent)"]
```

改造前，自部署者需要手动安装 Node 24/pnpm 11、前后端分别构建、手写 `IM_JWT_SECRET`、终端执行 `pnpm im init-admin`、再手动下载 GitHub Actions artifact 放到 `IM_NODE_RELEASE_DIR`；改造后，单容器 `crewden-im` 镜像内置编译好的 IM 服务端、Web 前端与轨迹查看器，挂载 `/data` 启动后自动持久化密钥、首次访问浏览器（或 Desktop）即完成管理员初始化，并自动回退读取官方 GitHub Release 客户端下载清单。

## 关键决策

### 1. 保留现有 MIT License，统一对外品牌为 Crewden，英文 `README.md` + `README.zh-CN.md` 双语并行
- **理由**：根目录 `LICENSE` 已为 MIT（与主运行时依赖 `@deepseek-ai/dsh` 协议一致）；英文主 README + 顶栏直达中文版兼顾 GitHub 全球开发者与国内社区传播，且保留 `Mrchen116/nano-multiagent` 仓库 URL 不破坏既有安装包信任源；同步更新 `docs/operations/local-stack.md:17` 的 README 链接保持 `./scripts/docs-check` 完整。
- **拒绝备选**：在仓库尚未在 GitHub 重命名时强行替换 Release URL（会破坏全部下载校验）。
- **风险**：若后续用户在 GitHub 手动改名仓库，再另立维护变更同步官方源白名单即可。

### 2. 非 `IM_PUBLIC_MODE` 下自动持久化 `IM_JWT_SECRET` 至 `<dbDir>/.im_jwt_secret`（`0600`），并闭合回环与私网/公网 `IM_PUBLIC_URL` 契约
- **理由**：
  - `resolveSecret(dbPath)` 统一供 `createServer` 与 `main.ts` 的 `init-admin` / `create-reset-link` / `enroll-device` 调用：显式 `IM_JWT_SECRET` 优先；`IM_PUBLIC_MODE=1` 仍强制要求显式 `>= 32` 字符；`dbPath === ":memory:"` 或未传路径时仅生成内存临时密钥（不污染仓库根目录）；普通文件路径下若 `<dbDir>/.im_jwt_secret` 不存在则以 `wx` + `0o600` 原子创建 32 字节 `base64url` 密钥（竞争 `EEXIST` 时读回），若文件已存在但为空、长度不足 32 字符或不可读则启动期明确报错退出。
  - CLI `serve` 与 `Dockerfile` 统一默认 `IM_PUBLIC_URL=http://localhost:<port>`（端口默认 `8011`）。抽取共享 helper `allowedBrowserOrigins(publicUrl, extraOrigins)`：当 `classifyOriginSecurity(parsed.origin).kind === 'loopback_http'` 时，自动将同端口回环双别名（`localhost:<port>` 与 `127.0.0.1:<port>`）同时纳入许可列表，并由 `server.ts`（CORS + CSP `connect-src`）、`identity-routes.ts`（`browserOriginProtected`）、`gateway.ts`（`/im/ws/user`）与 `trajectory.ts`（`/im/ws/agent-trajectory`）四处统一复用，彻底消除本机互访 `localhost` / `127.0.0.1` 触发 HTTP 403、CSP 阻断或 WebSocket `1008` 断开的问题；非回环与跨端口 Origin 仍严格匹配 `IM_PUBLIC_URL` 与 `IM_BROWSER_ORIGINS`。
  - VPS / NAS / 内网部署在 `docker-compose.yml`、README 与 `docs/operations/local-stack.md` 明确写清：`IM_PUBLIC_URL` 须设为浏览器实际访问 Origin；RFC1918/LAN 明文 HTTP 需同时设置 `IM_ALLOW_PRIVATE_HTTP=1` 才会启用 Desktop 下载与连接入口；公网暴露须经 HTTPS 反向代理，坚守 `classifyOriginSecurity` 对 `rejected_public_http` 的安全红线。
- **拒绝备选**：把 JWT secret 写入 SQLite 表（不利于密钥与业务数据分离）或对公网明文 IP 放宽 Origin / Desktop 安全限制（降低安全基线）。
- **风险**：数据目录只读或权限不足时写入 `.im_jwt_secret` 失败——按验收要求在启动期立即报错退出，不静默运行。

### 3. `GET /im/v1/auth/config` (`setup_required`) + `POST /im/v1/auth/setup`（含 Origin 保护、限流与 Desktop 宿主拦截）+ 前端 `/setup`
- **理由**：
  - `authConfigResponse` 增加 `setup_required: z.boolean().default(false)`，兼容旧版 IM 与 iOS `NativeHTTPValidation.js` / `AuthPhase1Tests.swift`。
  - `POST /im/v1/auth/setup` 登记为公开认证路由，同时纳入 `identity-routes.ts` 的 `browserOriginProtected` 与独立来源限流桶（`setup:<source>`），复用 `identity.ts` 既有的 422 英文错误字符串（匹配 `registrationFeedbackForApiError`），并在并发/已初始化冲突时返回 `409 { code: "setup_already_completed", message: "initial setup already completed" }`。
  - 在 `packages/product-contracts/src/desktop-http.ts` 新增 `authSetup` 并在 `apps/desktop/src/host_server.rs` 新增 `handle_im_auth_setup` 复用 `forward_im_auth_establish`，使 macOS/Windows Desktop 连接空白自部署 IM 时可正确持久化 `refresh_token` 并启动通知流。
  - 前端 `InitialSetupPage` 复用 `AuthPageFrame`（传 `intent="register"` 避免复用已被已登录 `/onboarding` 占用的 `ProductHeader page="setup"`）、包含 `<DesktopServerBar />`，覆盖配置加载中、配置拉取失败可重试、`setup_required === false` 自动跳转 `/login`（已登录跳 `/chat`）、`201` 成功与 `409 setup_already_completed` 均调用 `markAuthSetupCompleted()` 更新 `useAuthConfig` 缓存（彻底杜绝 `/login <-> /setup` 死循环）。
- **拒绝备选**：让 Desktop 将 `/im/v1/auth/setup` 走通用 `handle_im_http_proxy`（会导致 `X-IM-Session` 被剥离、`refresh_token` 泄漏进 WebView 触发 Zod 失败且不保存会话）。
- **风险**：`/setup` 在首次部署到管理员提交前的短暂窗口开放——文档明确提醒首次部署后立即完成初始化，或在敏感环境先用 `pnpm im init-admin` 预初始化。

### 4. 非阻塞官方 GitHub Release 清单回退解析器（含首访有界短等待、严格校验合成与发版后置上传）
- **理由**：
  - 仅在未显式配置 `IM_NODE_RELEASE_DIR` 与 `IM_RELEASE_BASE_URL`、且未设 `IM_OFFICIAL_RELEASE_FALLBACK=0`（测试环境 `VITEST` 下默认关闭，单测可显式注入启用）时激活 `OfficialReleaseRegistry`。
  - `createServer()` 启动即异步发起一次非阻塞预热（绝不阻塞 `app.listen()`），并在 `app.addHook('onClose', ...)` 立即 `abort()` 全部在途请求与定时器。
  - 为避免新容器首访 HTML bootstrap 拿到全 `null` 后页面停留「暂未发布」，在 `server.ts` 异步 HTML 渲染与 `/im/v1/public/install` 处理器中：仅当本地目录无清单且**首次预热正在进行**时，调用 `officialReleases.waitInitial(1500)`（有界上限 1.5 秒；完成后或首轮失败退避期内 0ms 立即返回）再计算 `installMaterials(...)`。
  - 解析规则：请求 `https://api.github.com/repos/Mrchen116/nano-multiagent/releases/latest`（单请求 `5000ms` 超时；响应体上限 API `512 KiB`、单 JSON 资产 `64 KiB`；校验 `draft !== true && prerelease !== true` 且 `tag_name` 严格匹配 `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`）。对每个平台（`unix`、`win32-x64`、`desktop-darwin-arm64`、`desktop-win32-x64`）：① 若 Release 已附带对应 `manifest*.json` 资产，直接拉取并经 `parseReleaseManifest` 校验；② 否则兼容存量 Release（如 `v2.6.1`），拉取对应描述符 JSON（`desktop-*.json` / `windows-x64.json`）并结合 Release API 资产的 `size` 与 `sha256:` `digest`（`unix` 的 `source_commit` 取自已验证描述符的 `source_commit` 或 40 位 `target_commitish` / Release 正文 commit 链接，`updater_protocol: 1`、`data_epoch: 1`；`macos_distribution` 依据 Release 正文公证披露默认为 `unnotarized`、明确标明已通过 Apple 公证时为 `developer-id-notarized`）合成清单对象，**仅当通过 `parseReleaseManifest` 校验后才写入缓存**（任一必需字段或 `digest` 缺失时该平台降级为 `null`）。
  - 缓存策略：成功缓存 TTL 15 分钟，失败退避 60 秒起（封顶 15 分钟）且保留上次成功快照；离线或限流时静默降级不报错。
  - 更新 `scripts/publish-node-release.mjs`：保持现有先创建 Release 并匿名下载校验全部程序包的顺序不变，**仅在全部包校验通过且本地生成 `manifest*.json` 后**，调用 `gh release upload <tag> ... --repo <repo>`（不加 `--clobber`）追加上传 `manifest*.json`；同步在 `scripts/contract-inventory/{http-boundary.ts,external.ts}` 登记 `apps/im-server/src/official-release.ts` 与该 `gh release upload` 调用。
- **拒绝备选**：Docker 构建时写死静态 manifest（无法随官方新客户端更新）或随 `gh release create` 提前上传未验证 manifest（违背先匿名校验再发布的既有发布安全契约）。
- **风险**：离线环境首次访问在启动后 1.5 秒内有至多 1.5 秒的首屏等待，之后进入失败冷却期不再等待；完全离线部署亦可显式设 `IM_OFFICIAL_RELEASE_FALLBACK=0` 令等待为 0ms。

### 5. 多阶段单容器 `Dockerfile`（Debian-slim + Node 24.22.1 LTS）与多架构 GHCR 工作流
- **理由**：
  - **Builder 阶段 (`node:24.22.1-bookworm-slim`)**：使用锁定版本 pnpm 11.7.0 安装构建 `@nano/product-contracts`、`@nano/im-server`、`@nano/trajectory-ui`（含 `patches/`、`upstream.json`、`materialize-fork.mjs` 及其构建期 `@deepseek-ai/*` 轨迹 UI 依赖）、`@nano/dsh-trajectory-viewer`（产出 `dist/`）与 `src/IM/frontend`（产出 `dist/`）所需依赖并完成编译。
  - **Runtime 阶段 (`node:24.22.1-bookworm-slim`)**：仅安装 `@nano/product-contracts` 与 `@nano/im-server` 的生产依赖（`sharp@0.35.5` 在 Debian-slim glibc 下开箱运行），**彻底不含 `@deepseek-ai/*`、Node Agent、PA 或 Channels**；显式拷贝 `apps/im-server/lib`（含 `lib/schema.sql`）、`apps/im-server/assets/install.sh`、`packages/product-contracts/lib`、`src/IM/frontend/dist` 与 `packages/dsh-trajectory-viewer/dist`，显式设置 `ENV IM_FRONTEND_DIST_DIR=/app/src/IM/frontend/dist` 与 `ENV IM_TRAJECTORY_DIST_DIR=/app/packages/dsh-trajectory-viewer/dist`；以非 root 用户 `node` 运行并预设 `/data` 目录与 `HEALTHCHECK`（`/health`）。
  - **`.github/workflows/docker-im.yml`**：基于 `docker/build-push-action` 支持 `linux/amd64,linux/arm64`（覆盖 x86 VPS 与 ARM64 NAS/Mac）；PR 触及 Docker/IM/前端核心文件时执行 `linux/amd64` 构建校验但不推送；仅在推送 `v*` 正式标签或手动 `workflow_dispatch` 时推送至 `ghcr.io/<owner>/crewden-im`（`v*` 打版本标签与 `latest`，`workflow_dispatch` 可控是否更新 `latest`，避免未发版覆盖 `latest`）。
- **拒绝备选**：Alpine musl 镜像（易触发 `sharp` / 原生依赖兼容性风险）或把 `apps/node` + DSH 打入同一容器（违背 Local-First Execution 边界）。
- **风险**：宿主机 bind-mount 权限与容器内 `node` UID（1000）不一致时写入 `/data` 报错——`docker-compose.yml` 默认使用命名卷 `crewden-data:/data`，并在文档说明 bind-mount 属主设置。

## 接口与数据流

### 1. 认证能力与首次初始化 HTTP 契约

- `GET /im/v1/auth/config`（修改响应，向后兼容）：
  ```json
  {
    "registration_mode": "open",
    "email_enabled": false,
    "email_verification_required": false,
    "password_reset_mode": "admin",
    "oauth_providers": [],
    "setup_required": true
  }
  ```
  `authConfigResponse` 声明 `setup_required: z.boolean().default(false)`，兼容旧版 IM、前端测试与 iOS `NativeHTTPValidation.js` / `AuthPhase1Tests.swift`。
- `POST /im/v1/auth/setup`（新增公开认证路由，登记于 `imHttpRoutes`、`identityHttp.setup`、`desktopHttp.authSetup`、`publicIdentity` 与 `browserOriginProtected`，并受来源 IP 限流桶保护）：
  - 请求体：`{ username: string (1..64), password: string (1..256), display_name?: string (0..128), locale?: string (0..8) }`
  - 校验规则：与 `register` 共享用户名与密码规则（拒绝空用户名、保留身份 `system`/`agent:*`/`shadow:*`，密码 8 字符至 72 UTF-8 字节）；不受 `IM_REGISTRATION_MODE` 或 `email_verification_required` 阻塞。
  - 响应：
    - 成功：`201`，浏览器模式（`X-IM-Session: browser` + 通过 `browserOriginProtected`）返回 Set-Cookie HttpOnly + `{ access_token, user }`；程序模式（含 Desktop `forward_im_auth_establish` 转发）返回 `{ access_token, refresh_token, user }`，其中 `user.is_company_admin === true` 且 `user.membership_status === "active"`。
    - 输入非法：`422`，返回与 `identity.ts` 一致的错误信息字符串（`"username must be non-empty"`、`"username uses a reserved runtime identity"`、`"password must be at least 8 characters"`、`"password must be at most 72 UTF-8 bytes"`）。
    - 已完成初始化或并发落败：`409 { code: "setup_already_completed", message: "initial setup already completed" }`。

### 2. 首次访问初始化时序（含 Web 与 Desktop）

```mermaid
sequenceDiagram
  participant C as Browser / Desktop WebView
  participant DH as Desktop Host (仅 Desktop)
  participant IM as Crewden IM (apps/im-server)
  participant DB as SQLite (/data/im_service.sqlite3)

  C->>IM: GET / (或 /login, /register)
  IM-->>C: SPA index.html
  C->>IM: GET /im/v1/auth/config
  IM->>DB: 检查 company_initialization 与 human users
  DB-->>IM: 均为空 -> setup_required: true
  IM-->>C: { ..., setup_required: true }
  C->>C: 重定向至 /setup 渲染 InitialSetupPage
  alt 普通浏览器
    C->>IM: POST /im/v1/auth/setup (Origin + X-IM-Session: browser)
    IM->>IM: Origin 校验 + 限流 + worker 线程 bcrypt
    IM->>DB: 同步事务内复核 isSetupRequired -> 创建管理员 + initializeCompany
    IM-->>C: 201 + Set-Cookie + { access_token, user(admin) }
  else Crewden Desktop
    C->>DH: POST /im/v1/auth/setup (local capability token)
    DH->>IM: forward_im_auth_establish (程序模式 JSON)
    IM->>DB: 同步事务内复核 isSetupRequired -> 创建管理员 + initializeCompany
    IM-->>DH: 201 + { access_token, refresh_token, user(admin) }
    DH->>DH: 持久化 refresh_token 并启动通知守护
    DH-->>C: 201 + { access_token, user(admin) }
  end
  C->>C: markAuthSetupCompleted() 更新缓存并跳转 /onboarding（409 同样更新缓存并引导 /login）
```

### 3. 环境变量与部署网络边界约定

| 环境变量 | 默认值（CLI `serve`） | 默认值（Docker 镜像） | 语义与安全边界 |
|---|---|---|---|
| `IM_HOST` | `127.0.0.1` | `0.0.0.0` | 监听网卡（`--host` 命令行参数优先） |
| `IM_PORT` | `8011` | `8011` | 监听端口（`--port` 命令行参数优先） |
| `IM_DB_PATH` | `data/im_service.sqlite3` | `/data/im_service.sqlite3` | SQLite 路径 |
| `IM_UPLOAD_DIR` | `<dbDir>/uploads` | `/data/uploads` | 附件上传目录 |
| `IM_FRONTEND_DIST_DIR` | `src/IM/frontend/dist` | `/app/src/IM/frontend/dist` | 预构建 Web 前端目录 |
| `IM_TRAJECTORY_DIST_DIR` | `packages/dsh-trajectory-viewer/dist` | `/app/packages/dsh-trajectory-viewer/dist` | 预构建轨迹查看器目录 |
| `IM_PUBLIC_URL` | `http://localhost:<port>`（未设置时） | `http://localhost:8011` | 对外访问 Origin；回环 HTTP 自动兼容同端口 `localhost`/`127.0.0.1` 双别名；VPS/NAS/内网部署须设为浏览器实际访问 Origin；显式传入非法 URL 立即报错 |
| `IM_ALLOW_PRIVATE_HTTP` | `0` | `0` | 局域网 RFC1918 / `.local` 明文 HTTP 部署需设为 `1` 以开放 Desktop 下载与连接入口；公网明文 HTTP 始终拒绝 |
| `IM_JWT_SECRET` | 持久化至 `<dbDir>/.im_jwt_secret`（`:memory:` 为内存随机） | 持久化至 `/data/.im_jwt_secret` | 显式设置优先；`IM_PUBLIC_MODE=1` 仍强制显式 `>= 32` 字符；已有空/损坏文件启动即报错 |
| `IM_OFFICIAL_RELEASE_FALLBACK` | 未设本地 `IM_NODE_RELEASE_DIR`/`IM_RELEASE_BASE_URL` 且非 `VITEST` 时默认 `1` | `1` | 设为 `0` 可显式关闭官方 GitHub Release 自动回退 |

### 4. 发布清单解析优先级

1. 优先按既有 `releaseManifest(directory, platform, opts)` 读取本地 `directory`（`IM_NODE_RELEASE_DIR` 或默认目录）。命中有效清单立即返回。
2. 若本地未命中且启用了 `OfficialReleaseRegistry`：
   - 异步 HTML 渲染与 `/im/v1/public/install` 若检测到首次预热正在进行，先调用 `waitInitial(1500)`（有界上限 1.5 秒），随后读取已校验缓存；
   - 同步调用路径（如 `NodeUpdates.view`、`onboarding`、`install.sh`）直接读取已校验缓存并在超期时触发后台非阻塞刷新。
3. 均未命中返回 `null`，路由按既有契约降级（首页展示暂未发布，`/install.sh` 返回 `503`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 新增 `/setup` 首次管理员初始化页（复用 `AuthPageFrame`、`intent="register"`、`<DesktopServerBar />` 与中英文 i18n），并在 `/`（`restoreSession`）、`/login`、`/register` 根据 `setup_required` 自动跳转；覆盖加载中/失败重试/已完成跳转/`409` 缓存同步；通过 Vitest 前端测试与真实浏览器端到端旅程验证 |
| `Desktop (macOS)` | `native-sync` | Desktop 宿主新增 `desktopHttp.authSetup` 与 `handle_im_auth_setup`（复用 `forward_im_auth_establish` 拦截 `POST /im/v1/auth/setup` 持久化 `refresh_token` 并返回去敏会话），重生成 `generated_desktop_http.rs` 与 `generated_contracts.rs`；WebView 共享 `/setup` 页面与 `<DesktopServerBar />`；通过 `pnpm check:client-contracts` 与 `apps/desktop` `cargo test` 验证 |
| `Desktop (Windows)` | `native-sync` | 同 `Desktop (macOS)`，共享 Rust 宿主 `handle_im_auth_setup`、契约生成产物与 WebView `/setup` 页面；通过 `pnpm check:client-contracts` 与 `apps/desktop` `cargo test` 验证 |
| `iOS` | `platform-exempt` | iOS 原生客户端面向已初始化 IM 实例的日常协作使用，首次服务器管理员初始化属于自部署运维启动步骤（在浏览器/Desktop 或 CLI 完成）；仍通过 `scripts/generate-client-contracts.ts` 同步刷新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`（`setup_required` 默认 `false` 兼容旧服与 `AuthPhase1Tests.swift`）保持协议契约一致 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node 节点在用户拥有账号后通过设备绑定接入，不涉及空白服务器首次管理员初始化或 Docker IM 打包流程；不受此次改动影响 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1: 代码与契约审查 | 改动是否符合架构红线、密钥持久化/损坏保护/Origin 边界/并发初始化安全性、Desktop 宿主拦截完整性、官方清单解析与 `inventory:contracts` 登记、五端契约生成与 delta-spec 一致性 | `change-code-review`（实施后） | 审阅完整 diff；核对 `pnpm typecheck`、`pnpm build`、`pnpm test`、`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`、`cargo test`（`apps/desktop`）、`pnpm check:client-contracts`、`pnpm inventory:contracts`、Python 契约测试及基于干净 worktree 的 `./scripts/docs-check`；校对归并后的 delta-spec |
| G2: 自托管旅程与首访体验审查 | Docker 镜像能否独立构建运行并在重启后保态；空白实例浏览器首次访问 `/setup` 的中英文视觉/交互、错误反馈、完成关闭、回环/私网 Origin 边界与联网/离线下载区回退是否达到 spec 验收标准 | `product-journey-review` + `frontend-experience-review`（实施后，共享同一隔离运行现场） | 真实构建/启动隔离 IM + Web（及宿主机具备 Docker daemon 时的单容器实测；若无 Docker daemon 则明示运行边界并逐层核对 `Dockerfile`/`docker-compose.yml`/GHCR workflow），在真实浏览器中验证空白库首访 `/setup`、中英文切换、无效输入反馈、提交建管理员与重启保态、二次访问 `/setup` 永久关闭及首页下载区首访官方回退与离线降级 |

## 契约层增量 (delta-spec)

- `im` (`docs/specs/im/auth-tenancy.md`): 新增 `specs/im/auth-tenancy.md` delta（新增 `空白自部署实例通过浏览器完成一次性管理员初始化` Requirement；修订 `程序客户端轮换 refresh，浏览器通过稳定 Cookie 续期，两类会话均可撤销`、`Web 官网首页提供可直接进入注册的产品介绍` 与 `实例能力发现驱动多端认证与找回入口` 对应条款；归并时同步 `docs/specs/im/spec.md` 中 `Auth and Tenancy` 计数 `22 -> 23`）。
- `im` (`docs/specs/im/agents-nodes.md`): 新增 `specs/im/agents-nodes.md` delta（同步明确 `安装当前服务选择的版本与受控自托管发布源` 仅在显式配置本地发布目录时严格固定版本，并补充未配置本地目录的自部署实例默认回退经校验官方最新 Release 与离线降级场景）。
- `gateway` / `personal-assistant`: `no spec delta`（未修改 Gateway/Node 运行时、PA 路由或随包内置 Skill 行为）。

## 风险与回退

- **GitHub API 匿名限流**：单实例每 15 分钟最多拉取一次（每小时至多 4 次），失败指数退避（60s 起至 15m）并保留上次成功快照，支持挂载 `IM_NODE_RELEASE_DIR` 或设 `IM_OFFICIAL_RELEASE_FALLBACK=0` 完全绕过。
- **空白实例初始化窗口**：容器刚启动尚未完成首次初始化前，任何可访问该端口的人都可访问 `/setup`——在 README 与 `docs/operations/local-stack.md` 提醒公网部署后立即完成初始化，或先用命令行 `init-admin` 预初始化；初始化完成后 `/setup` 永久关闭。
- **回退方案**：所有改动向后兼容既有环境变量、SQLite schema（无表结构变更）与本地 `IM_NODE_RELEASE_DIR`；异常时可通过 `IM_OFFICIAL_RELEASE_FALLBACK=0` 与显式 `IM_JWT_SECRET` / `pnpm im init-admin` 完整退回既有运维路径，或直接回滚本 unit commit。

## 一次性部署迁移

无。存量数据库与已有运行实例无表结构或配置迁移需求，已有管理员或存量用户自动跳过 `/setup`。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Crewden IM（本地进程验收） | 终止启动的隔离 `node apps/im-server/lib/main.js` 进程（`kill <pid>`） | `IM_DB_PATH=/tmp/crewden-review/im.sqlite3 IM_UPLOAD_DIR=/tmp/crewden-review/uploads IM_PUBLIC_URL=http://localhost:<port> node apps/im-server/lib/main.js serve --host 127.0.0.1 --port <port>` | `curl -fsS http://127.0.0.1:<port>/health` 返回 200 |
| Docker 单容器（宿主机具备可用 Docker daemon 时） | `docker rm -f crewden-im-review` | `docker build -t crewden-im:review . && docker run -d --name crewden-im-review -p <port>:8011 -v crewden-review-data:/data -e IM_PUBLIC_URL=http://localhost:<port> crewden-im:review` | `curl -fsS http://127.0.0.1:<port>/health` 返回 200 |

**Review 驱动方式**：在基于 `origin/develop` 的干净实施 worktree 中执行全部自动化测试与 `./scripts/docs-check`（规避主工作区预存未跟踪研究断链）；基于隔离数据目录启动真实 `im-server` + `src/IM/frontend/dist` 驱动 API、真实浏览器首访 `/setup` 与重启保态验证；宿主机具备可用 Docker daemon 时额外验证单容器 `docker build` + `docker run` 重启保态闭环。

**验收前置**：Node.js 24.22.1+、pnpm 11.7.0、Rust/Cargo（`apps/desktop` 宿主单测）；联网验证 GitHub Release 回退需宿主机可访问 `https://api.github.com`（隔离单测另以本地 HTTP fixture 全覆盖正常、合成与离线/限流分支）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Crewden 开源门面、Docker 一键自托管、首次管理员向导与官方清单回退 | 无 | A | `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `.github/workflows/docker-im.yml`, `packages/product-contracts`, `apps/im-server`, `apps/desktop`, `src/IM/frontend`, `scripts/publish-node-release.mjs`, `scripts/generate-desktop-http.ts`, `scripts/contract-inventory/{http-boundary.ts,external.ts}`, 生成的客户端契约文件, `docs/operations/local-stack.md`, delta-spec 归并目标 | `[reviewer]` 1. 根目录英文 `README.md` 与 `README.zh-CN.md` 双向可达、Crewden 品牌统一、含架构图与最短上手路径，MIT `LICENSE` 保留且 `CONTRIBUTING.md` 完整；2. 不设 `IM_JWT_SECRET` 启动与重启后既有登录会话与数据均保持有效，数据目录不可写/密钥文件损坏或非法 `IM_PUBLIC_URL` 时明确报错退出；3. 空白实例首次打开 `/`、`/login` 或 `/register` 自动进入 Crewden 风格中英文 `/setup` 页面，输入错误原位提示，并发仅首次生效且 `409` 后跳转 `/login` 无死循环，完成后永久关闭 `/setup` 并恢复正常首页与注册/登录，存量或 CLI 已初始化实例不触发；4. 未配 `IM_NODE_RELEASE_DIR` 时联网首访即自动展示官方客户端下载与连接入口，离线优雅降级不阻断服务，配置本地目录时本地优先；5. Docker 镜像定义、`docker-compose.yml` 与多架构 GHCR 工作流完整可用。<br>`[worker]` 1. 后端单测覆盖 `resolveSecret` 自动持久化/`:memory:`/空或损坏密钥报错/`IM_PUBLIC_MODE=1` 强校验、共享 `allowedBrowserOrigins`（含跨回环别名的 HTTP CORS/Cookie、CSP `connect-src` 与 `/im/ws/user`、`/im/ws/agent-trajectory` 握手）、`setupRequired` / `POST /im/v1/auth/setup`（正常/无效/跨站 403/限流/并发 `409`/存量拒绝）、`OfficialReleaseRegistry`（manifest 资产直读/存量合成/首访有界等待/离线超时/本地优先/`onClose` 中止）；2. 前端单测覆盖 `/setup` 跳转、加载/失败重试/已完成跳转、提交、中英文切换、字段校验与 `409` 缓存同步；3. Desktop Rust 宿主单测覆盖 `handle_im_auth_setup` 经 `forward_im_auth_establish` 落盘会话与去敏返回；4. 在干净实施 worktree 中 `pnpm build`、`pnpm typecheck`、`pnpm test`、`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`、`cargo test`（`apps/desktop`）、`pnpm check:client-contracts`、`pnpm inventory:contracts`、Python 契约测试与 `./scripts/docs-check` 全部通过；5. 在隔离真实 IM + Web（及可用时的 Docker 容器）现场完成首访 `/setup`、重启保态与官方清单回退实测并保留证据。 |
