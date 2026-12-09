# Design Review: `feat-909-crewden-opensource-selfhost`

## Round 1

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `59ccfb3b-fc26-4c14-80c4-4fcca0bfb163`, independent of parent/author `942bf70a-5425-4676-b231-30a94d0a29d5`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核对需求覆盖、现状断言、架构与依赖边界、接口与数据流闭合、前端体验与原型边界、五端对齐矩阵、delta-spec、本次审查安排与 Milestone。
- **started_at**: `2026-12-09T16:32:23+09:00`
- **completed_at**: `2026-12-09T16:39:11+09:00`
- **duration**: `6m48s`

### Verdict

**Issues Found** — `2 CRITICAL / 4 WARNING`（另附 `3 Recommendations`）

整体方向与核心架构判断成立（保留 MIT `LICENSE` 与既有 `Mrchen116/nano-multiagent` Release 信任源、非公网严格模式自动持久化 JWT 密钥至 `<dbDir>/.im_jwt_secret`、复用 `/im/v1/auth/config` + `AuthPageFrame` 构建 `/setup`、未配本地发布目录时回退经 `parseReleaseManifest` 严格校验的官方 GitHub Release、以及单容器仅部署 IM + 预构建静态前端与轨迹查看器）。但对照真实产品装配入口核实后，存在 2 个阻塞级设计缺口（Desktop 宿主未拦截 `POST /im/v1/auth/setup` 会导致 Desktop 初始化后 Zod 报错且丢失会话；自托管 `IM_PUBLIC_URL` / Origin / CSP / `IM_ALLOW_PRIVATE_HTTP` 边界与 `/im/v1/auth/setup` 的 `browserOriginProtected` + 限流遗漏）以及 4 个需在实施前收口的 WARNING（422/409 错误载荷与 `authConfigResponse` 旧服/iOS 兼容及 `/setup` 缓存/状态机、官方清单冷启动 HTML bootstrap 盲区与 `inventory:contracts` 外部边界登记、Docker 多阶段构建对 `@deepseek-ai/*` 轨迹查看器构建依赖与运行资产路径及 `main.ts` 密钥传参、以及 `specs/im/agents-nodes.md` 与「不随 latest 变化」既有条款冲突）。

### Coverage 与证据

1. **现状断言与真实产品组装入口核实（发现关键缺口 → R1-C1, R1-C2, R1-W1, R1-W2, R1-W3）**
   - `LICENSE` 确为 `MIT License`（`Copyright (c) 2026 Chen Zijian`），`src/IM/frontend/public/og-image.png` 存在（175,748 字节），可复用。
   - `apps/im-server/src/server.ts:66-71, 95-101, 144-235, 416-525` 与 `apps/im-server/src/identity-routes.ts:188-235`：`IM_PUBLIC_MODE=1` 强校验、浏览器 Origin 精确白名单（`browserOriginProtected`）、CSP `connect-src`、SPA 回退白名单及 HTML bootstrap 注入（`publicInstall`）已核实；核实中暴露了 `IM_PUBLIC_URL` 默认值与 Origin/CSP/私网下载的冲突，以及 `/im/v1/auth/setup` 遗漏 `browserOriginProtected` 与限流（→ **R1-C2**）。
   - `apps/desktop/src/host_server.rs:2084-2146, 2330-2410` 与 `packages/product-contracts/src/desktop-http.ts:103-108`：Desktop 仅对 `authLogin`/`authRegister`/`authRefresh`/`authLogout` 走 `forward_im_auth_establish`，其余 `/im/*` 走剥离 `X-IM-Session` 且不落盘会话的 `handle_im_http_proxy`，导致方案声称的 Desktop `/login -> /setup` 实际不可用（→ **R1-C1**）。
   - `apps/im-server/src/identity.ts:213-215, 344, 368-373, 536-543, 852-878` 与 `src/IM/frontend/src/features/auth/{auth-form-feedback.ts,use-auth-config.ts}`：`humanUserSql` 定义与 `company_initialization` 单例表一致；但 422 错误实为纯字符串而非结构化错误码，`registrationFeedbackForApiError` 把全部 `409` 映射为 `usernameTaken`，且 `useAuthConfig` 模块级缓存未在 `409` 时失效（→ **R1-W1**）。
   - `apps/im-server/src/install.ts:37-44, 99-193`、`apps/im-server/src/node-updates.ts:52-68`、`packages/product-contracts/src/node-update.ts:189-255`、`src/IM/frontend/src/features/home/public-download-section.tsx:41-56`、`scripts/publish-node-release.mjs:115-135`、`scripts/contract-inventory/{http-boundary.ts,external.ts,im-domains.ts}`：核实了 `parseReleaseManifest` 严格字段、HTML bootstrap 首访不回拉、以及 `pnpm inventory:contracts` 对 `fetch` 与发布脚本的强制白名单检查（→ **R1-W2**）。
   - `packages/dsh-trajectory-viewer/{package.json,build.mjs}`、`packages/trajectory-ui/package.json`、`apps/im-server/{package.json,src/main.ts,src/db.ts,src/install.ts}`、`docs/operations/local-stack.md:17`：核实了轨迹查看器构建阶段依赖 `@deepseek-ai/*` 与 `materialize-fork.mjs`、运行时依赖 `sharp` / `lib/schema.sql` / `assets/install.sh` / 静态产物路径、`main.ts:30` 未传 `dbPath` 给 `resolveSecret()`、以及重写英文 `README.md` 会破坏 `local-stack.md:17` 的中文锚点（→ **R1-W3**）。

2. **架构判断、职责归属与既有能力复用（主线合法；边界需对齐 → R1-C1, R1-W2, R1-W3）**
   - 依赖方向符合 `AGENTS.md`、`SPEC.md` 与 `tests/contract/test_runtime_dependency_contract.py`：`apps/im-server` 仅依赖 `@nano/product-contracts`，运行时镜像不含 `@deepseek-ai/*`、Node、PA 或 Channels。
   - 复用既有能力的取舍合理：密钥文件放 `<dbDir>/.im_jwt_secret` 避免混入业务 SQLite 备份；`setupInitialAdmin` 与 `initializeCompany` 共享内部同步事务助手避免 SQLite 嵌套 `BEGIN IMMEDIATE`；官方清单回退复用 `parseReleaseManifest` 保持单一信任校验锚点。
   - 职责修正：Desktop 端建立认证会话属于 `apps/desktop` 宿主的既有职责（`forward_im_auth_establish`），不能作为纯 WebView `shared` 透传；官方清单网络访问应作为受控外部适配模块登记于 `scripts/contract-inventory/{http-boundary.ts,external.ts}`。

3. **需求覆盖与用户约束核对（覆盖完整；无一次性部署迁移）**
   - `spec.md` 4 项 Requirement / 12 条 Scenario 及 Q1–Q3 澄清结论均已映射到 `design.md` 关键决策与 M1，但场景 2/4 的 NAS/内网/VPS 一键启动体验受 **R1-C2** 与 **R1-W2** 影响，需先收口。
   - 无表结构或存量数据迁移需求（`design.md:198-200`），不涉及 `deployment-prompt.md`。
   - 不改动 Agent 工具、Feature、随包内置 Skills、模型可见 Context 或离线评测宿主，免除随包内置 Skill 同步、离线评测底座同步与 `agent-context-review` 的判断准确。

4. **前端体验专项审查与原型边界检查（设计模式）（原型跳过合理；状态机细节有缺口 → R1-W1）**
   - 按 `frontend-experience-review/references/prototype-and-runbook.md#原型的判断范围` 判断：`/setup` 直接复用 `AuthPageFrame`、`AuthTextField`、`AuthPasswordField`、`AuthAlert` 等既有认证壳与表单体系，无新布局范式待对齐，跳过 `prototype.html` 合理且不阻断。
   - 体验与状态闭环缺口已并入 **R1-W1**：`ProductHeader` 的 `page="setup"` 已被已登录 `/onboarding` 占用（会渲染指向 `/settings/account` 的账号链接）、`InitialSetupPage` 需补充 `<DesktopServerBar />`、以及 `/setup` 的加载中/配置拉取失败重试/已完成跳转/`409` 后跳转 `/login`（并更新 `useAuthConfig` 缓存）完整路径。

5. **契约层增量（delta-spec）核对（锚点准确；存在 1 处既有条款语义冲突 → R1-W4，1 条建议 → R1-R1）**
   - `specs/im/auth-tenancy.md` 正确锚定 `docs/specs/im/auth-tenancy.md`（当前 22 条 Requirement，新增 1 条后归并 `docs/specs/im/spec.md` 计数 `22 -> 23` 准确）；`MODIFIED` 的 `Web 官网首页提供可直接进入注册的产品介绍` 标题与保留的 4 条 Scenario 名称与 canonical 文档完全一致。
   - `specs/im/agents-nodes.md` 正确锚定 `docs/specs/im/agents-nodes.md:926`（`IM 安装入口指定版本，程序包由独立发布源直接分发`），保留的 6 条 Scenario 名称准确，但新增的官方回退 Scenario 与原样保留的「不随发布源 latest 变化选取其他版本」（`agents-nodes.md:930`）存在适用条件冲突（→ **R1-W4**）。

6. **五端对齐矩阵、本次审查安排与 Milestone 核对（需随 R1-C1 联动调整）**
   - `## 五端对齐矩阵` 5 个平台名与枚举格式通过 `scripts/docs_check.py` / `scripts/check_platform_parity.py` 校验，但 `Desktop (macOS)` 与 `Desktop (Windows)` 标为 `shared` 与真实宿主代理机制冲突（→ **R1-C1**）；`iOS` 标为 `platform-exempt` 合理，但仍需确保 `authConfigResponse` 兼容 `NativeHTTPValidation.js` 与 `AuthPhase1Tests.swift`（→ **R1-W1**）。
   - `## 本次审查安排`（G1 `change-code-review` + G2 `product-journey-review` & `frontend-experience-review`）与单 Milestone `M1` 粒度恰当、无并行范围冲突；修正 **R1-C1** 后须在 G1/M1 补入 `apps/desktop` 的 `cargo test` 验收。

### 历史问题闭环

首轮审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] Desktop 宿主未拦截 `POST /im/v1/auth/setup`，导致 Desktop 初始化后响应解码失败且会话未持久化
- **位置**: `design.md` §现状分析（L22）、§接口与数据流 1（L120–126）、§五端对齐矩阵（L174–175）
- **证据**:
  - `packages/product-contracts/src/desktop-http.ts:103-108` 与 `apps/desktop/src/host_server.rs:2084-2146` 中，Desktop 宿主仅对 `authLogin`、`authRegister`、`authRefresh`、`authLogout` 注册了拦截路由并走 `forward_im_auth_establish`（不转发 `X-IM-Session: browser`、将上游返回的 `{ access_token, refresh_token, user }` 写入 `state.sessions` 与通知守护进程、再向 WebView 返回剥离 `refresh_token` 后的 `{ access_token, user }`）。
  - 其余 `/im/*` 请求落入 `handle_im_http_proxy`（`apps/desktop/src/host_server.rs:2330-2410`）：仅白名单转发 `authorization`/`content-type`/`accept`/`accept-language`/`idempotency-key`/`if-none-match`（L2346–2353），剥离 `X-IM-Session` 且原样透传响应体。
  - 当 Desktop WebView 提交 `POST /im/v1/auth/setup` 时，上游 IM 因缺少 `X-IM-Session: browser` 按程序模式返回含 `refresh_token` 的 JSON；WebView 侧 `identityHttp.setup.session.browser`（`packages/product-contracts/src/im-identity-http.ts:33`，`refresh_token: z.never().optional()`）会直接抛出 Zod 校验错误，且 Desktop 宿主不会保存 `refresh_token` 或启动通知流。
  - `scripts/generate-desktop-http.ts` 从 `desktopHttp`（非 `imHttpRoutes`）生成 `apps/desktop/src/generated_desktop_http.rs`，仅改动 `imHttpRoutes` 不会为 Desktop 增加 `/im/v1/auth/setup` 拦截。
- **未修后果**: 方案声称 macOS/Windows Desktop 连接空白自部署 IM 可直接经 `/login -> /setup` 完成初始化，但实际会在服务端已建好管理员的前提下在前端报错并丢失本地登录态，刷新即无法保持会话。
- **修订方向**: 在 `packages/product-contracts/src/desktop-http.ts` 增加 `authSetup`（并在 `scripts/generate-desktop-http.ts` 绑定 `handle_im_auth_setup`）、在 `apps/desktop/src/host_server.rs` 新增 `handle_im_auth_setup` 复用 `forward_im_auth_establish` 并重生成 `apps/desktop/src/generated_desktop_http.rs`；将 `## 五端对齐矩阵` 中 `Desktop (macOS)` 与 `Desktop (Windows)` 改为 `native-sync`，并在 G1/M1 补入 `apps/desktop` 宿主单测验证。

#### `R1-C2` [CRITICAL] 自托管 `IM_PUBLIC_URL` / Origin / CSP / 私网 HTTP 下载契约未闭合，且 `POST /im/v1/auth/setup` 遗漏 Origin 防线与限流
- **位置**: `design.md` §关键决策 2（L84–87）、§关键决策 3（L89–92）、§关键决策 5（L99–102）、§接口与数据流 1 & 3（L120–126, L151–161）
- **证据**:
  - `apps/im-server/src/identity-routes.ts:188-195, 224-234` 要求所有浏览器 Cookie 认证端点登记在 `browserOriginProtected` 中，并严格精确比对 `request.headers.origin` 与 `[new URL(ctx.publicUrl).origin, ...IM_BROWSER_ORIGINS]`；`apps/im-server/src/server.ts:211-215` 的 CSP `connect-src` 同样固定为 `'self' ws(s)://${parsed.host}`。
  - `design.md` 将 Dockerfile 默认设为 `IM_PUBLIC_URL=http://localhost:8011`，将 CLI `serve` 默认设为 `http://127.0.0.1:<port>`：
    1. 即使在本机，`localhost:8011` 与 `127.0.0.1:8011` 互访即触发 `403 browser origin not allowed` 且 WebSocket 被 CSP 阻断；
    2. 按 `spec.md` 场景 2/4 在 VPS/NAS/公司内网直接执行 `docker run` 而未覆写 `IM_PUBLIC_URL` 时，访问 `http://<server-ip>:8011` 必然在 `/setup`、`login`、`refresh` 全线 403，且 `connect_url` 错误指向 `localhost`；
    3. 即使内网/NAS 管理员显式设置了 `IM_PUBLIC_URL=http://192.168.x.x:8011`，`apps/im-server/src/install.ts:37-44, 114` 的 `allowsDesktopConnectOrigin` 在未配置 `IM_ALLOW_PRIVATE_HTTP=1` 时会将 `desktop_darwin_arm64` 与 `desktop_win32_x64` 全部置为 `null`（首页显示「暂未发布」）；若 VPS 管理员直接用公网 IP 明文 HTTP，`classifyOriginSecurity` 判为 `rejected_public_http`，下载与连接入口亦为 `null`。
  - 此外，`design.md` 未将 `POST /im/v1/auth/setup` 列入 `identity-routes.ts:188-195` 的 `browserOriginProtected`（违背 `docs/specs/im/auth-tenancy.md:66-68` 既有 Cookie 跨站边界），也未在 `identity-routes.ts:197-222` 为其配置来源限流（攻击者可借 `identity.ts:344` 的 2-worker bcrypt 池上限实施认证面 DoS）。
- **未修后果**: 管理员按 README/Compose 在本机或 NAS/内网/VPS 启动后即遭遇 403 / CSP 阻断 / 下载区空白；新公开认证接口暴露跨站与密码哈希池耗尽风险。
- **修订方向**:
  1. 明确将 `POST /im/v1/auth/setup` 纳入 `browserOriginProtected` 与来源限流桶；
  2. 统一本地默认 `IM_PUBLIC_URL` 并明确回环互访（`localhost` / `127.0.0.1`）或 `IM_BROWSER_ORIGINS` 处置策略；
  3. 在 §接口与数据流 3、`docker-compose.yml`、README 与 `docs/operations/local-stack.md` 显式补齐 `IM_PUBLIC_URL`（必须与浏览器实际访问 Origin 一致）、`IM_ALLOW_PRIVATE_HTTP=1`（RFC1918/LAN 明文 HTTP 启用桌面下载与连接入口）与公网 HTTPS 反代要求，明确守住 `classifyOriginSecurity` 安全红线。

#### `R1-W1` [WARNING] `POST /im/v1/auth/setup` 错误载荷、`authConfigResponse` 旧服/iOS 兼容与 `/setup` 前端状态机未收口
- **位置**: `design.md` §可复用能力（L51–52）、§接口与数据流 1 & 2（L108–149）
- **证据**:
  - `design.md:125` 写 `POST /im/v1/auth/setup` 的 422 返回既有结构化错误码 `invalid_username` / `reserved_username` / `password_too_short` / `password_too_long`，但 `apps/im-server/src/identity.ts:368-373, 536-543` 实际抛出纯字符串（`"username must be non-empty"`、`"username uses a reserved runtime identity"`、`"password must be at least 8 characters"`、`"password must be at most 72 UTF-8 bytes"`），`src/IM/frontend/src/features/auth/auth-form-feedback.ts:106-133` 的 `registrationFeedbackForApiError` 匹配的正是这些英文字符串，且 L117 把任意 `409` 无条件映射为 `usernameTaken`（会误伤 `409 setup_already_completed`）。
  - `packages/product-contracts/src/im-identity-http.ts:74-80` 的 `authConfigResponse` 会经 `scripts/generate-client-contracts.ts:288-297` 打包进 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 并由 `src/IM/ios/NanoIM/Client/Session.swift:156` 运行期校验；现有 `src/IM/ios/Tests/AuthPhase1Tests.swift:49-70` 与旧版 IM 响应不含 `setup_required`。若将其声明为必填 `z.boolean()` 而非 `z.boolean().default(false)`（或 `.optional()`），将直接破坏旧服兼容与 iOS 单测。
  - `src/IM/frontend/src/features/auth/use-auth-config.ts:13-60` 的 `cachedConfig` 为模块级永久缓存：`design.md:148` 仅在 `201` 成功时刷新缓存，遗漏 `409 setup_already_completed` 时同步将缓存置为 `setup_required: false`（否则后提交的浏览器点击“前往登录”后，`/login` 读到旧 `setup_required: true` 立即跳回 `/setup` 陷入死循环）。
  - `src/IM/frontend/src/features/home/product-header.tsx:90-91` 中 `page === 'setup'` 已用于已登录 `/onboarding`（渲染指向 `/settings/account` 的账号链接），未登录的 `InitialSetupPage` 不能直接传 `intent="setup"`；同时 `design.md` 未明确 `/setup` 在 `setup_required === false`、配置加载中、配置拉取失败（须可重试）时的展示与跳转，也未说明是否复用 `<DesktopServerBar />`（`login-page.tsx:119` / `register-page.tsx:5`）。
- **未修后果**: 前端字段校验错误映射失效；iOS `AuthPhase1Tests` 或连接旧版 IM 失败；并发 409 后跳转 `/login` 死循环；`/setup` 顶栏出现指向 `/settings/account` 的空链接且 Desktop 无法在 `/setup` 切换目标服务。
- **修订方向**: 统一 `setupInitialAdmin` 与 `auth-form-feedback.ts` 的 422/409 错误载荷（并在 `InitialSetupPage` 优先处理 `409 setup_already_completed` 并刷新/置 `setup_required=false`）；明确 `authConfigResponse` 使用 `setup_required: z.boolean().default(false)`（或 `.optional()`）；明确 `InitialSetupPage` 使用非登录态 `AuthPageFrame` `intent`（如 `'register'`）、包含 `<DesktopServerBar />` 并定义加载中/配置失败重试/已完成自动跳转行为。

#### `R1-W2` [WARNING] 官方 Release 回退存在首访 HTML Bootstrap 冷启动盲区，且合成规则、发版顺序与 `inventory:contracts` 外部边界登记缺失
- **位置**: `design.md` §现状分析（L21, L27, L29）、§关键决策 4（L94–97）、§接口与数据流 4（L163–167）
- **证据**:
  - `apps/im-server/src/server.ts:473` 在 `GET /` / `/about` 时同步注入 `installMaterials(...)` 到 HTML bootstrap；`src/IM/frontend/src/features/home/public-download-section.tsx:41-56` 在 `bootstrapped` 非空时直接 `return` 且生产 Web 不再调用 `/im/v1/public/install`。按 `design.md:166` 的懒触发异步刷新策略，新容器启动后的首次浏览器访问必然拿到全 `null` 的 bootstrap 并在首页看到「暂未发布」直到手动刷新，直接偏离 `spec.md` 场景 4。
  - 对存量未含 `manifest*.json` 的 GitHub Release 合成清单时，`packages/product-contracts/src/node-update.ts:189-255` 要求 `manifest.json`（`nano-node.tgz`）具备 40 位 `source_commit` 与 64 位 `sha256`，且 `apps/im-server/src/node-updates.ts:64` 要求 `updater_protocol === 1`、`data_epoch === 1`；`design.md` 未定义 `source_commit`（如取 `target_commitish` 或已下载描述符 JSON）与 `asset.digest` 缺失时的降级、GitHub API 端点与 prerelease/非 `vX.Y.Z` tag 过滤、响应体字节上限及 `onClose` 中止句柄。
  - `scripts/contract-inventory/http-boundary.ts:4-31`（`transportModules`）与 `scripts/contract-inventory/external.ts:22-74`（`contracts`）对 shipped TS 的 `fetch` 及 `scripts/publish-node-release.mjs` 的 `gh`/`curl` 调用做静态强制核对；`design.md` 误列了只做重导出的 `im-domains.ts`，遗漏了必须更新的 `http-boundary.ts` 与 `external.ts`。
  - `scripts/publish-node-release.mjs:115-134` 规定先匿名下载校验包体再落盘正式 `manifest*.json`（且禁止 `--clobber`）；`design.md` 未约束新上传的 `manifest*.json` 资产须在匿名包校验通过后追加上传（不能随 `gh release create` 在校验前提前发布未验证清单）。
- **未修后果**: 首次打开新部署站点首页看不到下载入口；`pnpm inventory:contracts` 必然失败；存量 Release 合成 `manifest.json` 被 `parseReleaseManifest`/`NodeUpdates` 静默拒绝；或发布流程在校验失败时留下未验证 manifest 资产。
- **修订方向**: 在 `createServer()` 启动即触发非阻塞预热，并明确首访冷态收敛策略（例如 `server.ts` 异步 HTML 渲染或 `/im/v1/public/install` 对首次进行中预热做有界短等待如 `<= 1.5s`，或前端在 bootstrap 全平台为空时单次拉取 `/im/v1/public/install`）；补全合成字段来源、API 过滤、响应体上限与 `onClose` 取消；将 `scripts/contract-inventory/http-boundary.ts` 与 `external.ts` 加入改造范围；明确 `publish-node-release.mjs` 仅在匿名包校验通过后调用 `gh release upload` 上传 `manifest*.json`。

#### `R1-W3` [WARNING] Docker 多阶段构建对 `@deepseek-ai/*` 轨迹查看器依赖描述有误，且运行时资产路径、`main.ts` 密钥传参及 `local-stack.md` 断链未覆盖
- **位置**: `design.md` §现状分析（L24–25, L37）、§关键决策 2（L84–87）、§关键决策 5（L99–102）
- **证据**:
  - `design.md:100` 声称“完全无需在容器内安装 `@deepseek-ai/dsh`”，但 `packages/trajectory-ui/package.json:32-56`（`postinstall` 执行 `materialize-fork.mjs`）与 `packages/dsh-trajectory-viewer/{package.json,build.mjs}` 在**构建阶段**直接依赖 `@deepseek-ai/dsh-client-*`、`@deepseek-ai/dsh-api-*` 等包才能生成 `packages/dsh-trajectory-viewer/dist`（仅**运行时阶段**可彻底剥离 `@deepseek-ai/*`）。
  - 运行时阶段关键资产与环境变量契约未明示：`apps/im-server/src/install.ts:151` 运行期读取 `../assets/install.sh`，`apps/im-server/src/db.ts:25` 读取 `lib/schema.sql`，`apps/im-server/src/server.ts:417, 435` 默认按当前工作目录解析 `src/IM/frontend/dist` 与 `packages/dsh-trajectory-viewer/dist`，且 `sharp@0.35.5`（`apps/im-server/package.json:23`）需基于 Debian-slim（glibc）基础镜像。
  - `apps/im-server/src/main.ts:30` 的 `init-admin` / `create-reset-link` / `enroll-device` 当前调用无参 `resolveSecret()`，`design.md:24` 未将同步传入解析后的 `dbPath` 纳入 `main.ts` 改动范围，也未说明 `dbPath === ":memory:"`（`db.ts:9` 与单测场景）或磁盘上已有空/损坏 `.im_jwt_secret` 文件时的处理。
  - `docs/operations/local-stack.md:17` 存在指向根目录中文标题的链接 `[README 的构建和管理员初始化步骤](../../README.md#自行部署-im)`；重写英文 `README.md` 后不更新该链接会直接导致 `./scripts/docs-check` 报 `BROKEN_LINK`。
- **未修后果**: 按设计裁剪 builder 依赖会导致轨迹查看器构建失败；运行时遗漏 `assets/install.sh` 或静态目录环境变量会导致 `/install.sh` 500 或页面 404；CLI 命令与 `serve` 实际未共享持久化密钥或单测在仓库根目录污染 `.im_jwt_secret`；`docs-check` 失败。
- **修订方向**: 在 §关键决策 5 明确区分构建阶段（含 `product-contracts`、`im-server`、`trajectory-ui` 含 `patches/` + `upstream.json` + `materialize-fork.mjs`、`dsh-trajectory-viewer` 与 `src/IM/frontend` 所需构建依赖）与 Debian-slim 运行时阶段（不含 `@deepseek-ai/*`，明确打包 `lib/schema.sql`、`assets/install.sh`、`src/IM/frontend/dist`、`packages/dsh-trajectory-viewer/dist` 并显式配置 `IM_FRONTEND_DIST_DIR` / `IM_TRAJECTORY_DIST_DIR`）；补充 `main.ts:30` 传递 `dbPath` 及 `:memory:`/异常密文文件处理；将 `docs/operations/local-stack.md:17` 链接同步纳入更新清单。

#### `R1-W4` [WARNING] `specs/im/agents-nodes.md` delta 与原样保留的「不随发布源 latest 变化」条款存在适用条件冲突
- **位置**: `docs/changes/feat-909-crewden-opensource-selfhost/specs/im/agents-nodes.md:6-19`（对照 `docs/specs/im/agents-nodes.md:926-932`）
- **证据**:
  - 既有 canonical Scenario `安装当前服务选择的版本与受控自托管发布源`（`docs/specs/im/agents-nodes.md:930`）规定“电脑按该 IM 提供的固定版本和校验信息……**不随发布源 latest 变化选取其他版本**”，delta L19 将其原样保留。
  - 但本 unit 新增 Scenario 允许未配置本地发布目录的自部署 IM 定期查询并跟踪官方最新 GitHub Release，同时影响 `/im/v1/public/install`、`/install/*` 与 `NodeUpdates`（`design.md:27`），实质改变了上述条款的适用边界。
- **未修后果**: 归并后同一 Requirement 下两条 Scenario 相互矛盾，导致后续验收或代码审查对“零配置自部署 IM 是否允许跟随官方最新 Release”出现口径冲突。
- **修订方向**: 在 `specs/im/agents-nodes.md` 中一并修订 `安装当前服务选择的版本与受控自托管发布源` Scenario 的适用条件，明确：显式配置本地发布目录时严格固定所选版本、不随上游 latest 变化；未配置本地目录的自托管实例按默认回退 Scenario 跟踪经校验的官方最新 Release，单次安装/更新仍按当次下发的固定版本与 SHA-256 校验执行。

### Recommendations

- **`R1-R1`**: 在 `specs/im/auth-tenancy.md` 同步补充 `docs/specs/im/auth-tenancy.md:394-400`（`GET /im/v1/auth/config` 能力列表加入 `setup_required`）与 `docs/specs/im/auth-tenancy.md:66-68`（浏览器 Cookie 跨站边界列表加入首次管理员初始化），保持单包长青契约完全自洽。
- **`R1-R2`**: 在 `design.md` 中明确 `.github/workflows/docker-im.yml` 的目标架构（建议 `linux/amd64` + `linux/arm64` 以同时支持 x86 VPS 与 ARM64 NAS/Mac）、GHCR 镜像命名与触发策略（如 `v*` tag / `workflow_dispatch`，避免未发版覆盖 `latest`）。
- **`R1-R3`**: 本次核查 `./scripts/docs-check` 时观察到当前主工作区存在 5 条与本 unit 无关的预存断链（源于未跟踪目录 `docs/research/studies/linger-memory-and-evaluation-2026-11-27/`），实施阶段应在基于 `origin/develop` 的干净 worktree 中执行 `./scripts/docs-check` 验收。

### Author Resolutions

- **`R1-C1`**: `accepted` — 已在 `design.md` §现状分析、§关键决策 3、§接口与数据流 1/2、§五端对齐矩阵（`Desktop (macOS)` 与 `Desktop (Windows)` 改为 `native-sync`）与 M1/G1 补齐 `packages/product-contracts/src/desktop-http.ts`（`authSetup`）、`scripts/generate-desktop-http.ts`、`apps/desktop/src/host_server.rs`（`handle_im_auth_setup` 复用 `forward_im_auth_establish`）、重生成 `generated_desktop_http.rs` 及 `apps/desktop` `cargo test` 验收。
- **`R1-C2`**: `accepted` — 已在 `design.md` §关键决策 2/3、§接口与数据流 1/3 与 M1 明确将 `POST /im/v1/auth/setup` 纳入 `browserOriginProtected` 与独立来源限流桶；统一 CLI `serve` 与 `Dockerfile` 默认 `IM_PUBLIC_URL=http://localhost:<port>` 并在 `loopback_http` 下自动兼容同端口 `localhost`/`127.0.0.1` 双别名 Origin 与 CSP `connect-src`；补齐 VPS/NAS/内网 `IM_PUBLIC_URL`、`IM_ALLOW_PRIVATE_HTTP=1` 与公网 HTTPS 反代配置契约，坚守 `classifyOriginSecurity` 红线。
- **`R1-W1`**: `accepted` — 已在 `design.md` §现状分析、§可复用能力、§关键决策 3、§接口与数据流 1/2 与 M1 统一 `setupInitialAdmin` 422 英文错误信息与 `registrationFeedbackForApiError` 映射，明确区分 `409 setup_already_completed` 与 `usernameTaken` 并在 `201`/`409` 时经 `markAuthSetupCompleted()` 更新 `useAuthConfig` 缓存防死循环；`authConfigResponse.setup_required` 明确使用 `z.boolean().default(false)` 兼容旧服与 iOS `NativeHTTPValidation.js`/`AuthPhase1Tests.swift`；`InitialSetupPage` 明确使用 `intent="register"`、包含 `<DesktopServerBar />` 并定义加载中/配置失败重试/已完成跳转三态。
- **`R1-W2`**: `accepted` — 已在 `design.md` §现状分析、§关键决策 4、§接口与数据流 4 与 M1 补充启动非阻塞预热 + 异步 HTML 渲染/`/im/v1/public/install` 首次预热有界短等待（`<= 1.5s`）、存量 Release 合成字段来源（含 `unix` `source_commit`/`updater_protocol`/`data_epoch` 与 `digest` 缺失降级）、API 过滤与字节上限（`512 KiB`/`64 KiB`）、`onClose` 中止取消、`scripts/contract-inventory/{http-boundary.ts,external.ts}` 登记及 `publish-node-release.mjs` 匿名校验通过后再 `gh release upload` 顺序。
- **`R1-W3`**: `accepted` — 已在 `design.md` §现状分析、§既有约束、§关键决策 2/5 与 §接口与数据流 3 准确区分 Docker 构建阶段（含 `@nano/trajectory-ui` 所需 `@deepseek-ai/*` UI 依赖与 `materialize-fork.mjs`）与 Debian-slim 运行时阶段（零 `@deepseek-ai/*`，明示 `lib/schema.sql`、`assets/install.sh`、`sharp` 及 `IM_FRONTEND_DIST_DIR`/`IM_TRAJECTORY_DIST_DIR`）；补充 `main.ts:30` 向 `resolveSecret(dbPath)` 传参及 `:memory:`/空或损坏 `.im_jwt_secret` 报错边界；纳入 `docs/operations/local-stack.md:17` 链接修复。
- **`R1-W4`**: `accepted` — 已在 `specs/im/agents-nodes.md` 同步修订 `安装当前服务选择的版本与受控自托管发布源` Scenario 的适用边界，明确本地发布目录严格固定版本与零配置自部署默认官方回退的区分，消除条款冲突。
- **`R1-R1`**: `accepted` — 已在 `specs/im/auth-tenancy.md` 同步补充浏览器 Cookie 跨站边界 Scenario（纳入首次管理员初始化）与 `GET /im/v1/auth/config` 能力协商 Scenario（纳入 `setup_required` 及旧服默认 `false`）。
- **`R1-R2`**: `accepted` — 已在 `design.md` §关键决策 5 明确 `.github/workflows/docker-im.yml` 的 `linux/amd64,linux/arm64` 多架构构建、GHCR 镜像名与 `v*` tag / `workflow_dispatch` 推送策略（PR 仅构建校验不推 `latest`）。
- **`R1-R3`**: `accepted` — 已在 `design.md` §Runbook for Reviewer 与 M1 明确在基于 `origin/develop` 的干净 worktree 中执行 `./scripts/docs-check` 验收。


## Round 2

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `59ccfb3b-fc26-4c14-80c4-4fcca0bfb163`, same independent reviewer as Round 1)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订属于围绕 R1 全部 6 项问题及 3 项建议的有界设计演进，新增了 Desktop `authSetup` 宿主拦截接口、回环双别名 Origin/CSP 策略、首访 1.5s 有界预热等待及两处 `MODIFIED Requirements` 增量；因此采用 `delta` 模式核实全部 R1 闭环并审查新增改动及其波及面，未变动领域保留 Round 1 证据。
- **started_at**: `2026-12-09T16:43:18+09:00`
- **completed_at**: `2026-12-09T16:45:06+09:00`
- **duration**: `1m48s`

### Verdict

**Issues Found** — `0 CRITICAL / 2 WARNING`（另附 `0 Recommendations`）

Round 1 全部 6 项阻断问题（`R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`、`R1-W3`、`R1-W4`）均已有效闭环；但在本轮新增修订的波及面中核实出 2 处具体缺口：`specs/im/auth-tenancy.md:58-64` 新增的第三条 `MODIFIED Requirements` 锚定了不存在的 Requirement/Scenario 标题（实际 canonical 标题位于 `docs/specs/im/auth-tenancy.md:394`），以及新增的回环双别名（`localhost` / `127.0.0.1`）Origin 白名单未同步覆盖 `gateway.ts:1217-1227`（`/im/ws/user`）与 `trajectory.ts:313-315`（`/im/ws/agent-trajectory`）两处浏览器 WebSocket Origin 校验。两处均为精准局部修补，收口后即可进入下一轮快速闭环。

### Coverage 与证据

1. **新增 Desktop 宿主 `authSetup` 拦截路径（已闭合）**
   - 核对 `apps/desktop/src/host_server.rs:1995-2055, 2084-2146` 与 `scripts/contract-inventory/desktop-http.ts:13-26`：`handle_im_auth_setup` 复用 `forward_im_auth_establish(state, headers, desktop_http::AUTH_SETUP, body)` 后，可自动满足 `desktopRustCalls` 正则识别（L19）、保留 `201 Created`、经 `ProgramSession` 校验并调用 `persist_auth_session_from_im` 持久化会话与启动通知流，再向 WebView 返回剥离 `refresh_token` 的 `{ access_token, user }`。
   - `## 五端对齐矩阵` 已将 `Desktop (macOS)` 与 `Desktop (Windows)` 调整为 `native-sync`，G1/M1 已纳入 `apps/desktop` `cargo test`。

2. **新增回环双别名 Origin/CSP 策略及其波及面（发现 1 处遗漏 → R2-W2）**
   - `design.md:91` 对 `loopback_http` 放行同端口 `localhost` / `127.0.0.1` 双别名于 CORS、`browserOriginProtected` 与 CSP `connect-src`，但核查全仓 `IM_BROWSER_ORIGINS` 消费点发现 `apps/im-server/src/gateway.ts:1217-1227`（`/im/ws/user`）与 `apps/im-server/src/trajectory.ts:313-315`（`/im/ws/agent-trajectory`）仍各自独立拼装 `[new URL(ctx.publicUrl).origin, ...IM_BROWSER_ORIGINS]` 并在不命中时直接 `socket.close(1008)`（→ **R2-W2**）。

3. **新增与修订的 delta-spec 锚点与条款核对（发现 1 处锚点错误 → R2-W1）**
   - `specs/im/agents-nodes.md:10-24` 已同步修订 `安装当前服务选择的版本与受控自托管发布源` 与新增官方回退 Scenario，明确本地目录固定版本与零配置自部署默认回退的适用边界，无条款冲突。
   - `specs/im/auth-tenancy.md:41-47` 精确锚定 `docs/specs/im/auth-tenancy.md:12, 66`（`浏览器 Cookie 的跨站与原生接口边界`），正确纳入「首次初始化管理员」。
   - `specs/im/auth-tenancy.md:58-64` 误写了不存在的标题 `### Requirement: 认证入口按实例配置呈现支持的登录与注册能力` 与 `#### Scenario: 未登录客户端查询实例认证能力`，与 `docs/specs/im/auth-tenancy.md:394-405` 实际标题不匹配（→ **R2-W1**）。

4. **未受影响域证据保留**
   - 根目录 MIT `LICENSE` / 双语 `README` / `CONTRIBUTING.md`、无一次性部署迁移、无 Agent Context / 随包内置 Skill / 离线评测宿主改动、`prototype.html` 跳过边界、以及 `python3 scripts/docs_check.py` 对 `feat-909` 目录 0 报错：`retained_from: Round 1`（本轮未改变上述前提，且已复跑 `docs_check.py` 确认 `feat-909` 无新增文档校验报错）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 增加 `desktopHttp.authSetup`、`handle_im_auth_setup`（复用 `forward_im_auth_establish`），Desktop 改为 `native-sync` 并补 `cargo test` | 已核对 `design.md:21-24, 46, 54, 100, 140, 169-176, 208-209, 217, 251` 及 `host_server.rs:1995-2055` / `desktop-http.ts:19`，全链路闭合 | `closed` |
| `R1-C2` | `accepted` — `/im/v1/auth/setup` 纳入 `browserOriginProtected` 与限流；统一本地默认 `IM_PUBLIC_URL`、回环双别名与私网 `IM_ALLOW_PRIVATE_HTTP=1`/公网 HTTPS 契约 | 已核对 `design.md:27-29, 45, 91-92, 99, 140, 190-191`；核心 Origin/限流与私网契约已收口（回环双别名对 WS 入口的波及遗漏单独登记为 `R2-W2`） | `closed` |
| `R1-W1` | `accepted` — 对齐 422 英文字符串、`409 setup_already_completed` 区分与 `markAuthSetupCompleted()`、`setup_required: z.boolean().default(false)`、`InitialSetupPage` 完整状态与 `intent="register"` + `<DesktopServerBar />` | 已核对 `design.md:20, 35-36, 55-56, 98-101, 139, 145-146, 177, 207, 251`，全部缺口均已收口 | `closed` |
| `R1-W2` | `accepted` — 启动预热 + `waitInitial(1500)`、合成字段/过滤/上限/`onClose` 中止、`http-boundary.ts`/`external.ts` 登记、匿名校验后 `gh release upload` | 已核对 `design.md:25, 28, 30, 32, 107-114, 195-201, 251`，全部缺口均已收口 | `closed` |
| `R1-W3` | `accepted` — 区分 Docker Builder（含 `@deepseek-ai/*` 轨迹构建依赖与 `materialize-fork.mjs`）与 Debian-slim Runtime（零 `@deepseek-ai/*`，明示运行资产与 `ENV`）、`main.ts` 传 `dbPath` 及 `:memory:`/损坏密文报错、修复 `local-stack.md:17` | 已核对 `design.md:27, 40, 44, 90, 118-120, 188-192, 251`，全部缺口均已收口 | `closed` |
| `R1-W4` | `accepted` — 在 `specs/im/agents-nodes.md` 同步修订 `安装当前服务选择的版本与受控自托管发布源` 区分本地固定与零配置回退边界 | 已核对 `specs/im/agents-nodes.md:10-24`，条款边界清晰无冲突 | `closed` |
| `R1-R1` | `accepted` — 在 `specs/im/auth-tenancy.md` 补充两处 `MODIFIED Requirements` | 浏览器 Cookie 跨站边界条目准确；第二处 `/auth/config` 锚定标题不存在，转为 `R2-W1` | `partially-closed`（转 `R2-W1`） |
| `R1-R2` | `accepted` — 明确 `.github/workflows/docker-im.yml` 多架构与标签触发策略 | 已核对 `design.md:17, 120` | `closed` |
| `R1-R3` | `accepted` — 明确在干净 worktree 运行 `./scripts/docs-check` | 已核对 `design.md:217, 243, 251` | `closed` |

### Issues

#### `R2-W1` [WARNING] `specs/im/auth-tenancy.md` 新增的第三条 `MODIFIED Requirements` 锚定了不存在的 canonical Requirement 与 Scenario 名称
- **位置**: `docs/changes/feat-909-crewden-opensource-selfhost/specs/im/auth-tenancy.md:58-64`、`design.md:222`
- **证据**:
  - `specs/im/auth-tenancy.md:58-64` 声明修改 `### Requirement: 认证入口按实例配置呈现支持的登录与注册能力` / `#### Scenario: 未登录客户端查询实例认证能力`，但 `docs/specs/im/auth-tenancy.md` 中不存在该 Requirement 或 Scenario。
  - canonical 文档的实际锚点位于 `docs/specs/im/auth-tenancy.md:394-405`：`### Requirement: 实例能力发现驱动多端认证与找回入口`，下含两条既有 Scenario：`完整托管实例与零配置自部署实例返回准确能力`（L398）与 `实例能力接口暂时不可用时提供重试而不静默降级为关闭`（L403）。
- **未修后果**: 归并 delta-spec 时无法匹配 canonical Requirement，可能导致错误新增第 24 条重复 Requirement（使 `docs/specs/im/spec.md` `22 -> 23` 计数失真）或丢弃原有 `password_reset_mode: "admin"` 禁止暴露服务器命令行指令等条款。
- **修订方向**: 将 `specs/im/auth-tenancy.md:58-64` 改为精确锚定 `### Requirement: 实例能力发现驱动多端认证与找回入口` 与 `#### Scenario: 完整托管实例与零配置自部署实例返回准确能力`（保留原条款全部语义，仅补充 `setup_required` 及旧服缺省 `false` 兼容，并注释明确保留 `实例能力接口暂时不可用时提供重试而不静默降级为关闭`）；同步将 `design.md:222` 改为引用该精确 Requirement 名称。

#### `R2-W2` [WARNING] 回环双别名（`localhost` / `127.0.0.1`）Origin 白名单未同步覆盖两处浏览器 WebSocket 校验（`gateway.ts`、`trajectory.ts`）
- **位置**: `design.md` §现状分析（L28–29）、§关键决策 2（L91）、§接口与数据流 3（L190）、M1（L251）
- **证据**:
  - `design.md:91` 仅将同端口回环双别名（`localhost:<port>` 与 `127.0.0.1:<port>`）纳入 `server.ts`（CORS + CSP `connect-src`）与 `identity-routes.ts`（`browserOriginProtected`）。
  - 实际运行代码中，两处浏览器 WebSocket 端点仍独立做严格 `Origin` 比对：`apps/im-server/src/gateway.ts:1217-1227`（`/im/ws/user`）与 `apps/im-server/src/trajectory.ts:313-315`（`/im/ws/agent-trajectory`）均各自比对 `[new URL(ctx.publicUrl).origin, ...(process.env.IM_BROWSER_ORIGINS ?? '').split(',')]`，未命中时直接 `socket.close(1008)`。
- **未修后果**: 在默认 `IM_PUBLIC_URL=http://localhost:8011` 下经 `http://127.0.0.1:8011` 完成 `/setup` 与登录后，HTTP 认证与 CSP 均通过，但 `/im/ws/user` 与 `/im/ws/agent-trajectory` 会在握手阶段立即以 `1008` 断开，实时消息与轨迹查看不可用。
- **修订方向**: 抽取单一共享 helper（如 `allowedBrowserOrigins(publicUrl)` 或挂于 `ctx.allowedBrowserOrigins`），由 `server.ts`（CORS + CSP `connect-src`）、`identity-routes.ts`（`browserOriginProtected`）、`gateway.ts:1219`（`/im/ws/user`）与 `trajectory.ts:314`（`/im/ws/agent-trajectory`）四处统一复用，并在单测中覆盖跨回环别名的 `/im/ws/user` 握手。

### Recommendations

无。

### Author Resolutions

- **`R2-W1`**: `accepted` — 已将 `specs/im/auth-tenancy.md` 精确锚定至 canonical 的 `### Requirement: 实例能力发现驱动多端认证与找回入口` 与 `#### Scenario: 完整托管实例与零配置自部署实例返回准确能力`（保留原条款全部语义与 `实例能力接口暂时不可用时提供重试而不静默降级为关闭`），并同步更新 `design.md` §契约层增量引用名称。
- **`R2-W2`**: `accepted` — 已在 `design.md` §现状分析、§关键决策 2 与 M1 明确抽取共享 helper `allowedBrowserOrigins(publicUrl, extraOrigins)`，由 `server.ts`（CORS + CSP `connect-src`）、`identity-routes.ts`（`browserOriginProtected`）、`gateway.ts`（`/im/ws/user`）与 `trajectory.ts`（`/im/ws/agent-trajectory`）四处统一复用，并在单测覆盖跨回环别名的 WebSocket 握手。


## Round 3

- **Reviewer target**: Independent Gate 2 Design Reviewer (`subagent:self`, conversation `59ccfb3b-fc26-4c14-80c4-4fcca0bfb163`, same independent reviewer as Rounds 1–2)
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 剩余 2 项局部 WARNING（`R2-W1` canonical delta-spec 锚点修正、`R2-W2` 共享 `allowedBrowserOrigins` helper 覆盖全部 4 处 Origin 校验）进行精准闭环修订，无新增接口、需求或架构边界变更；因此采用 `closure` 模式核实两项问题闭环，其余全量/增量覆盖沿用 Round 1 与 Round 2 证据。
- **started_at**: `2026-12-09T16:46:34+09:00`
- **completed_at**: `2026-12-09T16:47:00+09:00`
- **duration**: `26s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（`0 Recommendations`）

Round 1 全部 6 项阻断问题（`R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`、`R1-W3`、`R1-W4`）及 Round 2 全部 2 项问题（`R2-W1`、`R2-W2`）均已核实闭环；需求覆盖、真实产品组装入口、架构/依赖边界、Desktop 宿主拦截、Origin/CSP/WS 安全基线、官方 Release 回退、多阶段 Docker 契约、前端体验状态机、五端对齐矩阵、delta-spec 与 M1 验收标准均已收口，可通过 Gate 2 进入实施阶段。

### Coverage 与证据

- `R2-W1` 核实：`specs/im/auth-tenancy.md:58-67` 已精确锚定 `docs/specs/im/auth-tenancy.md:394` 的 `### Requirement: 实例能力发现驱动多端认证与找回入口` 与 L398 的 `#### Scenario: 完整托管实例与零配置自部署实例返回准确能力`（保留原条款全部语义与 L403 `实例能力接口暂时不可用时提供重试而不静默降级为关闭`），`design.md:222` 引用名称同步一致。
- `R2-W2` 核实：`design.md:28-29, 91, 251` 已明确抽取共享 `allowedBrowserOrigins(publicUrl, extraOrigins)` helper，统一覆盖 `server.ts`（CORS + CSP `connect-src`）、`identity-routes.ts`（`browserOriginProtected`）、`gateway.ts`（`/im/ws/user`）与 `trajectory.ts`（`/im/ws/agent-trajectory`）四处浏览器 Origin 校验，并纳入 M1 后端单测验收。
- 文档结构校验：复跑 `python3 scripts/docs_check.py` 确认 `feat-909` 目录 0 报错。
- 其余全量与增量覆盖：`retained_from: Round 1` 与 `retained_from: Round 2`（本轮未触及对应设计决定与文档）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R2-W1` | `accepted` — 将 `specs/im/auth-tenancy.md:58-67` 与 `design.md:222` 精确锚定至 canonical `实例能力发现驱动多端认证与找回入口` 与 `完整托管实例与零配置自部署实例返回准确能力` | 已逐行核对 `specs/im/auth-tenancy.md:58-67` 与 `docs/specs/im/auth-tenancy.md:394-405` 及 `design.md:222`，标题、原条款与保留 Scenario 注释完全一致 | `closed` |
| `R2-W2` | `accepted` — 抽取共享 `allowedBrowserOrigins(publicUrl, extraOrigins)` helper 供 `server.ts`、`identity-routes.ts`、`gateway.ts`、`trajectory.ts` 统一复用并在 M1 补单测 | 已核对 `design.md:28-29, 91, 251`，全部 4 处 Origin 校验落点与 M1 单测要求均已明确闭合 | `closed` |

### Issues

无。

### Recommendations

无。
