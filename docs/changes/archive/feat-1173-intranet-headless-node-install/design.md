# feat-1173: 自部署内网 IM 统一准入与 Headless Node 离线闭环 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约与路由登记**（`packages/product-contracts/src/`）：
  - `node-update.ts`：定义 `classifyOriginSecurity`、`normalizeReleaseBaseUrl`、`ReleaseManifest`、`parseReleaseManifest`、`NodeRelease`、`NodeUpdateView`。当前仅支持 `nano-node.tgz`（`platform: undefined`）、`win32-x64`、`desktop-darwin-arm64`、`desktop-win32-x64`，不含自包含 Unix Headless 平台类型；且 `parseReleaseManifest` 在 `release_base_url === undefined` 时默认回退到官方 GitHub Release 前缀，缺少强制要求受信私有源的开关。
  - `im-bootstrap.ts`：定义 `publicInstall.schema`（`PublicInstallMaterials`），供 `/im/v1/public/install`、`/im/v1/onboarding` 与 HTML 首屏 bootstrap 复用。当前仅有 `available`、`origin`、`command`、`script_url` 及四端对象，无法表达「未开私网 HTTP」「公网明文 HTTP 被拒」「私有源仅托管部分平台」等结构化原因。
  - `im-service-http.ts`、`im-http-routes.ts`、`im-node-update-http.ts`：登记 `/install/*` 路由、候选清单预览路由与节点更新请求/响应 schema。
- **IM 服务端安装与更新控制面**（`apps/im-server/src/` 与 `apps/im-server/assets/`）：
  - `install.ts`：`isUnixScriptInstallSupported` 仅放行 `https`、`loopback_http` 与 `allowSoloUnixPrivateHttp && private_http`，且拒绝任何带 `release_base_url` 的清单；`allowSoloUnixPrivateHttp` 仅在 `ctx.soloMode` 下置为 `true`，造成非 Solo 内网 HTTP 即使开启 `IM_ALLOW_PRIVATE_HTTP=1` 也返回 `available: false` 和 `/install.sh` `503`；`hasLocalReleaseManifest` 也未覆盖新增的 `headless-*` 清单。
  - `onboarding.ts` 与 `server.ts`：`/im/v1/onboarding` 与 SSR 首屏 bootstrap 各自拼装 `installMaterials` 参数，未复用 `install.ts` 的统一上下文解析与冷启动等待逻辑。
  - `desktop-downloads.ts`：静态下载托管白名单 `desktopFiles` 仅包含 8 个 Desktop 文件名，不包含 Headless Node 归档与描述符。
  - `node-updates.ts`：`NodeUpdates.view` 根据 `current?.platform` 查询目标清单；`install_command` 仅对 `platform === undefined` 盲目拼接 `ctx.publicUrl`（未校验可用性、未复用 `resolveInstallOriginAndOpts` 且不覆盖 `headless-*` 平台）。
  - `assets/install.sh`：先依赖公网 `nodejs.org` 安装 Node 24 与 `npm install pnpm@11.7.0`，再校验 `download_url` 必须等于官方 GitHub Release 地址并在线执行 `pnpm install --prod --frozen-lockfile`，且 `fetch()` 带 `--location` 重定向；macOS 路径强依赖 GitHub 下载 CuaDriver。
- **节点运行与热更新**（`apps/node/src/`、`packaging/desktop/layout.mjs`）：
  - `release.ts`：`loadTrustedReleaseOptions` 已能从 `.nano-release.json` 读取 `trusted_release_base_url` 与 `allow_private_http_release_base`；但 `installedPackageManager` 仅对 `win32-x64` / `desktop-darwin-arm64` / `desktop-win32-x64` 取 `resolve(root, 'runtime')`，未纳入 `headless-*` 平台。
  - `update-worker.ts`：`prepareDesktopUpdate` 已完整实现 `runtime` + `app` 拆分归档的离线下载（含私有 HTTP `--max-redirs 0` 守卫）、SHA-256 校验、runtime 复用与 `layout.mjs` 装配验证，但硬编码了 `CREWDEN_DESKTOP_HOME` 与 `versions/` 目录；`runUpdate` 尚未校验 `headless-*` 的宿主机 OS/Arch 一致性，也未在私有源节点上强制拒绝省略 `release_base_url` 的官方清单。
  - `cli.ts`：当旧在线节点（`platform: undefined`）重跑离线 `install.sh`（`platform: 'headless-*'`）时，现有逻辑走 `request_install` 会因平台不匹配被 IM 返回 409。
  - `packaging/desktop/layout.mjs`：`verify` 当前通过 `apps/im-server/lib/main.js` 解析 `fastify` 与 `sharp`，Headless 归档剥离 `apps/im-server` 后需改由 `@nano/channels` 解析 `sharp` 并仅在 `apps/im-server` 存在时校验 IM 入口。
- **离线构建与私有发布脚本**（`scripts/`）：
  - `desktop_archive_graph.py` 与 `build-desktop-archives.py`：已实现锁定 Node 24.22.1 官方下载与 SHA-256 校验、锁定 `pnpm@11.7.0` 打包、pnpm 依赖图遍历、跨平台异构文件裁剪、确定性 tar.gz 打包与元数据编码；但 `build_graph` 固定同时追踪 `apps/node` 与 `apps/im-server`，`tracked_release_assets` 固定包含 `apps/im-server/assets`。
  - `publish-desktop-release.py`：硬编码 `PLATFORM = "desktop-win32-x64"`，且使用整目录 `stage.rename(destination)`，无法在同一版本 tag 目录下按需追加发布其他平台或单独下线某一平台。
  - `contract-inventory/external.ts`：自动盘点 `apps/im-server/assets/install.sh` 与 `scripts/(build|publish)*` 中的外部请求及 IM 路由调用，新增脚本与请求必须同步登记。
- **多端前端与文档**（`src/IM/frontend/src/`、`src/IM/ios/NanoIM/`、`docs/`、`packages/personal-assistant/assets/skills/nanoassistant-docs/`）：
  - Web：`public-download-section.tsx`、`desktop-install-picker.tsx`、`onboarding-page.tsx`、`node-connect-guide.tsx`、`windows-install.tsx` 及中英文 i18n 文案。当前 `DesktopDualInstallPicker` 的 `renderUnixHeadless` 不按选中 OS 过滤平台，`NodeConnectGuide` 恢复模式在 `install_command` 为空时不拉取结构化原因。
  - iOS：`GeneratedContracts.swift`、`NativeHTTPValidation.js`（由脚本生成），以及 `PersonalAssistantSetup.swift`、`ComputerUpdate.swift` 中消费 `/im/v1/onboarding` 安装材料的视图。
  - 运维与随包手册：`docs/operations/local-stack.md`、`docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`。

### 既有约束

- **架构红线**（`AGENTS.md`）：IM 不 import DSH；`apps/node` 与 DSH 通过 stdio 通信；不得引入新内核 HTTP 服务。
- **安全红线**（`packages/product-contracts/src/node-update.ts`）：官方域名（`crewden.work` / `*.crewden.work`）与公网 IP / 公网域名一律禁止明文 `http://`（`rejected_public_http`），即使开启 `IM_ALLOW_PRIVATE_HTTP=1` 也不得放行；明文私网自托管下载（含 `install.sh` Stage 1/Stage 2 与 `update-worker.ts`）均禁止重定向（`--max-redirs 0`）；配置了私有源的 IM 与携带 `trusted_release_base_url` 的离线 Headless 节点严禁静默回退官方 GitHub。
- **契约生成与盘点门禁**：改动 `packages/product-contracts` 后必须同步生成并通过 `pnpm run check:client-contracts`；改动 `install.sh` 或构建/发布脚本后必须通过 `pnpm run inventory:contracts`；所有文档变动必须通过 `./scripts/docs-check`。
- **发包授权边界**：本单元只构建和验证本地/隔离候选产物与发布工具，不触发正式 GitHub Release 对外发包。

### 可复用能力

- **用**：`packages/product-contracts/src/node-update.ts` 的 `classifyOriginSecurity` 与 `normalizeReleaseBaseUrl`。
- **改并复用**：
  - `packages/product-contracts/src/node-update.ts` 的 `parseReleaseManifest`（新增 `requireTrustedReleaseBase?: boolean` 选项与 4 个 `headless-*` 平台校验）。
  - `scripts/desktop_archive_graph.py` 的 `build_graph`（增加可选 `roots` 参数，默认 `[apps/node, apps/im-server]` 保持 Desktop 不变，Headless 传 `[apps/node]`）与 `tracked_release_assets`（增加 `include_im_assets=True` 参数，Headless 传 `False` 排除 `apps/im-server/assets`）及 `write_split_manifest` / `collect_files` / `encoded`。
  - `scripts/build-desktop-archives.py` 的官方 Node 24.22.1 下载校验（泛化 `ensure_official_node` 支持 4 个 Unix 平台归档）、`ensure_locked_pnpm`（随 `headless-runtime` 打包 `tooling/node_modules/pnpm` 供 `installedPackageManager` 离线使用）、URL 校验与确定性 tar.gz 写出。
  - `packaging/desktop/layout.mjs` 的 `runtime` / `version` / `verify` 装配脚本（保留 `apps/node` + DSH + PA 校验；`apps/im-server` 与 `fastify` 仅在 `apps/im-server/lib/main.js` 存在时校验；`sharp` PNG 编码自检在无 `apps/im-server` 时经 `@nano/channels` 解析）。
  - `apps/node/src/update-worker.ts` 的拆分归档下载、runtime 复用与回滚状态机（提取共享的 `prepareSplitArchiveUpdate` 辅助函数供 Desktop 与 Headless Unix 共用，明确隔离根目录参数不读取 `CREWDEN_DESKTOP_HOME`）。
  - `apps/im-server/src/desktop-downloads.ts` 的 Range 静态托管路由 `/downloads/*`（扩展允许文件名白名单覆盖 4 个 Headless Unix 平台的 descriptor + runtime + app）。
- **不用 / 淘汰**：淘汰 `apps/im-server/src/install.ts` 中的 `allowSoloUnixPrivateHttp` 特例开关；不改造旧 Windows 轻量后台安装器 `packaging/windows/`（按用户范围决定，Windows 内网/私有源聚焦 Crewden Desktop）。

### 相关历史

- `feat-799`：引入 `IM_ALLOW_PRIVATE_HTTP=1` 与 `IM_RELEASE_BASE_URL`，但假设内网 HTTP 等同纯离线而关闭非 Solo 的 `/install.sh` 与 `windows_x64`。
- `feat-835`：新增 IM `/downloads/*` 静态托管与 `scripts/publish-desktop-release.py`（含暂存候选预览 `/install/candidates/:id/manifest.desktop-win32-x64.json` 校验后原子切换）。
- `feat-909`：新增 Docker 单容器自托管与 `OfficialReleaseRegistry` 非阻塞官方清单回退。
- `feat-929` 与 `53022574f`：为 Solo 局域网分享放开了私网 HTTP `/install.sh`，后因保住旧 `onboarding.test.ts` 断言而拆分出 `allowSoloUnixPrivateHttp` 造成割裂。

## 架构总览

改动前，接入协议判定与安装包来源耦合在一起，且 Solo 与独立自部署走了两套逻辑；改动后，两层完全正交，且 Desktop 与四平台 Headless Unix 共享同一套自包含拆分归档、私有源静态托管、候选预校验发布与热更新体系：

```mermaid
flowchart LR
  subgraph OriginGate["1. 统一接入安全门禁 (install.ts)"]
    O1["classifyInstallOrigin(origin, allowPrivateHttp)"]
    O1 -->|"https / loopback / allowPrivateHttp+private_http"| Allowed["allowed"]
    O1 -->|"private_http 且未开启开关"| PrivOff["private_http_disabled"]
    O1 -->|"公网明文 http / 非法"| PubRej["public_http_rejected"]
  end

  subgraph SourceGate["2. 发布源与可选平台解析"]
    Allowed --> Official["官方源 (无 IM_RELEASE_BASE_URL)\nmanifest.json + 官方 Desktop"]
    Allowed --> Private["私有源 (IM_RELEASE_BASE_URL · requireTrustedReleaseBase=true)\n按需子集: desktop-* / headless-os-arch"]
  end

  subgraph Delivery["3. 交付与更新闭环"]
    Official --> OnlineSh["install.sh 在线模式\n拉官方 GitHub nano-node.tgz"]
    Private --> OfflineSh["install.sh 离线模式\n按本机 OS/Arch 拉 /downloads/tag/*\n零 Node/Python 预装 · 零公网 · --max-redirs 0"]
    Private --> Publisher["publish-private-release.py\n按平台独立发布 / 预校验 / --unpublish"]
    OfflineSh --> Updater["update-worker.ts\n共享拆分归档热更新与回滚\n强约束 trusted_release_base_url"]
  end
```

## 关键决策

1. **接入协议安全边界与安装包来源彻底正交，移除 `allowSoloUnixPrivateHttp` 特例，并封堵私有源对官方 GitHub 的静默回退**
   - **理由**：Solo 局域网分享与独立自部署内网 IM（`IM_ALLOW_PRIVATE_HTTP=1`）面对相同的网络模型与 `install.sh` 链路，统一使用 `classifyInstallOrigin(originUrl, allowPrivateHttp)` 返回 `'allowed' | 'private_http_disabled' | 'public_http_rejected'`。同时在 `ParseReleaseManifestOptions` 中新增 `requireTrustedReleaseBase?: boolean`：当 IM 配置了 `IM_RELEASE_BASE_URL` 读取清单/候选预览，或携带 `trusted_release_base_url` 的 `headless-*` 节点在 `update-worker.ts` 校验更新目标时，必须传入 `requireTrustedReleaseBase: true`，强制拒绝任何省略 `release_base_url`（默认指向 GitHub）的清单，彻底消除私有源静默回退公网的漏洞。
   - **拒绝备选**：继续保留 Solo 特例开关，或仅依赖 `IM_OFFICIAL_RELEASE_FALLBACK=0` 而不收紧 `parseReleaseManifest`（无法拦截本地目录残留的无 `release_base_url` 清单或恶意下发的 GitHub 更新目标）。
   - **风险与缓解**：旧单测 `apps/im-server/tests/onboarding.test.ts` 中断言私网 HTTP 启用时 `available: false` 的历史用例需随新契约更新，同时保留「未开启 `IM_ALLOW_PRIVATE_HTTP` 时 `available: false`」「公网明文 HTTP 永远拒绝」及新增「私有源拒绝省略 `release_base_url` 清单」的回归断言。

2. **为四平台离线 Unix Headless Node 引入一等分平台独立清单（`headless-linux-x64` / `headless-linux-arm64` / `headless-darwin-arm64` / `headless-darwin-x64`）**
   - **理由**：与 `manifest.desktop-darwin-arm64.json`、`manifest.desktop-win32-x64.json` 同构。每个平台独立落盘为 `manifest.headless-<os>-<arch>.json` 与 `/install/manifest.headless-<os>-<arch>.json`，天然支持按需只构建/发布/下线子集（如仅 Linux x64 + Windows Desktop，不含 macOS）、`NodeUpdates.view` 按 `current.platform` 精确寻址、不同架构构建机分别产出后追加发布到同一台 IM。
   - **拒绝备选**：单一大 `manifest.json` 混装多架构，会破坏单平台原子发布/下线与 `NodeUpdates.view` 的 `platform` 映射。
   - **风险与缓解**：同步更新 `packages/product-contracts`、`im-http-routes.ts`、`im-node-update-http.ts`、`hasLocalReleaseManifest` 与 iOS 生成契约，由 `check:client-contracts` 自动门禁校验。

3. **复用 Desktop 拆分归档基础设施（`runtime` + `app` + `layout.mjs`），仅追踪 `apps/node` 依赖图并补齐四平台原生依赖与离线 `pnpm` 打包**
   - **理由**：参数化 `desktop_archive_graph.py:build_graph(..., roots=[ROOT / "apps/node"])` 与 `tracked_release_assets(ROOT, include_im_assets=False)`，剥离 `apps/im-server`、IM 资产与前端静态产物；同时将锁定 `pnpm@11.7.0` 随 `headless-runtime` 置于 `tooling/node_modules/pnpm`，并更新 `apps/node/src/release.ts:installedPackageManager` 将 `isHeadlessUnixPlatform(release.platform)` 纳入 `resolve(root, 'runtime')` 分支，确保离线节点执行插件管理或包操作时全程不依赖 `$NANO_ROOT/tooling`。`packaging/desktop/layout.mjs` 在无 `apps/im-server` 时改为经 `@nano/channels` 解析并执行 `sharp` 1×1 PNG 编码自检。
   - **原生包完整性守卫**：`scripts/build-headless-archives.py` 打包前显式核验目标平台全部原生依赖已实际解析进入 `runtime` 图且无异构平台二进制泄漏——覆盖 `@deepseek-ai/node-addon-system-<os>-<arch>`、`@img/sharp-<os>-<arch>`、`@img/sharp-libvips-<os>-<arch>`、`@vscode/ripgrep`、`@koromix/koffi`、`node-addon-require-builtin`（含 Linux `-gnu` 后缀）及 `node-pty` 预编译二进制，缺失即硬失败。
   - **拒绝备选**：打包单个巨型 tarball（无法复用 runtime 缓存，热更新带宽大且另建解包链路）。

4. **`install.sh` 离线模式采用两阶段零预装依赖安装（POSIX 子块解析 + 严格 `curl` 守卫 + 缓存复用），私有源模式下绝不回退公网**
   - **理由**：纯内网裸机无预装 `node`/`jq`/`python3`，同时 `headless-<os>-<arch>.json`（descriptor）按字母序包含嵌套对象 `"app": {...}` 与 `"runtime": {...}`（两者皆有 `download_url` 与 `sha256`）。设计如下严格两阶段流程：
     - **架构检测与准入**：先检测本机 `OS` 与 `ARCH`（`linux/darwin` × `x64/arm64`），计算 `NANO_PLATFORM="headless-${NANO_OS}-${NANO_ARCH}"`。若 `NANO_RELEASE_MODE='private'` 且 `NANO_PLATFORM` 不在 `NANO_OFFLINE_PLATFORMS` 中，立即输出缺失架构与已发布平台列表并退出 1，绝不触碰任何公网地址。
     - **严格下载函数守卫**：拆分为严格协议下载函数 `fetch_strict(url, dest, allow_private_http)`：
       - `https://` URL 固定 `--proto "=https" --proto-redir "=https" --location`；
       - `http://` URL 仅当 `allow_private_http='1'` 时放行，强制 `--proto "=http,https" --max-redirs 0`（严禁 `--location` 跨源重定向），否则立即中止报错；
       - Stage 1 拉取 `$NANO_ORIGIN/install/manifest.${NANO_PLATFORM}.json` 同样受此守卫约束（`NANO_ORIGIN` 为 `http://` 时强制 `--max-redirs 0`）。
     - **Stage 1（无 Node/Python 阶段）**：
       1. 用纯 POSIX `awk`（仅用 `index()`/`substr()`，不使用 GNU 捕获组，兼容紧凑单行与多行 JSON）从顶层无嵌套的 `manifest.headless-*.json` 提取 `download_url`（即 descriptor URL）与 `sha256`；校验 `sha256` 为 64 位小写 hex 且 `download_url` 合法；
       2. 计算 `MANIFEST_BASE`（`download_url` 最后一个 `/` 及之前前缀）；检查 `$NANO_ROOT/releases/$MANIFEST_SHA/.ready` 若已存在且完整，可跳过重下直接复用并进入启动/绑定；
       3. 用 `fetch_strict` 下载 descriptor，**先校验 `sha256(descriptor) == MANIFEST_SHA`**，校验不通过立即中止；
       4. 在纯 POSIX `awk` 中先定位 `"runtime"` 键并按花括号嵌套深度截取 `"runtime":{...}` 子块，再仅在该子块内提取 `download_url` 与 `sha256`（绝不会误中排在前面的 `"app"` 块）；校验 `RUNTIME_URL` 必须以 `MANIFEST_BASE` 为前缀且 `RUNTIME_SHA` 为 64 位 hex；
       5. 若 `$NANO_ROOT/runtimes/$RUNTIME_SHA/.ready` 不存在，则用 `fetch_strict` 下载 `runtime.tar.gz`（缓存至 `$NANO_ROOT/cache/`）并校验 SHA-256，解压至临时目录，执行 `layout.mjs runtime`（调用解压出的 `runtime/bin/node`）后原子发布至 `$NANO_ROOT/runtimes/$RUNTIME_SHA` 并写 `.ready`。
     - **Stage 2（已有随包 Node 24 阶段）**：
       1. 立即调用随包 `"$BUNDLED_NODE"` 执行完整严格 `JSON.parse` 与跨文件校验：核对 `manifest` 与 `descriptor` 的 `version`、`source_commit`、`platform === NANO_PLATFORM`、`updater_protocol === 1`、`data_epoch === 1`、`release_base_url`、`runtime`/`app` 的 `download_url === MANIFEST_BASE + name` 与 `size`/`sha256`；
       2. 用 `fetch_strict` 下载 `app.tar.gz` 并校验 SHA-256，解压至临时目录，校验 `.nano-release.json`（含 `source_commit`、`updater_protocol`、`data_epoch` 及在私有源模式下的 `trusted_release_base_url` 与 `MANIFEST_BASE` 匹配）；
       3. 运行 `"$BUNDLED_NODE" "$RUNTIME_ROOT/layout.mjs" version ...`、写入 `.release-manifest.json`、运行 `layout.mjs verify`、原子发布至 `$NANO_ROOT/releases/$MANIFEST_SHA` 并写 `.ready` 与 `.installed`；
       4. macOS 在离线/私有源模式下输出明确提示并跳过公网 CuaDriver 下载；随后由随包 `"$BUNDLED_NODE"` 启动 `apps/node/lib/cli.js setup|pair --im-service-url "$NANO_ORIGIN"`。
     - **跨形态重跑平滑接管（`cli.ts`）**：当本机已有运行中的旧在线 Unix 节点（`platform: undefined`）重跑离线 `install.sh`（`platform: 'headless-*'`）时，`cli.ts` 检测到同属 Unix 后台节点但 `platform` 变化，有序停止旧进程并以新自包含版本启动，保留配置与绑定身份，避免误走 `request_install` 触发 IM 409。
     - **官方在线模式**：仅在 `NANO_RELEASE_MODE='official'` 且未命中已发布离线平台时沿用既有 `nano-node.tgz` 在线流程（支持内网私网 HTTP IM）。

5. **统一私有发布器按文件原子合并进版本目录、核验包内信任根并支持单平台独立下线**
   - **理由**：新增统一发布脚本 `scripts/publish-private-release.py`（保留 `scripts/publish-desktop-release.py` 作为向后兼容的 `desktop-win32-x64` 薄封装）：
     - 支持 `--platform` 显式指定或自动发现 `--source` 中的一个/多个平台候选（覆盖 `desktop-win32-x64`、`desktop-darwin-arm64` 及 4 个 `headless-*`），完全不强求凑齐其他平台；
     - 发布 Headless 产物前，额外从 `headless-app-<os>-<arch>.tar.gz` 流式读取 `.nano-release.json`，核对 `trusted_release_base_url === root` 且 `allow_private_http_release_base === (origin_kind == 'private_http')`（与 Desktop 校验 `desktop-defaults.json` 对等）；
     - 写入 `IM_DOWNLOAD_DIR/<tag>/` 时改为按文件原子落盘（先写同目录临时文件再 `rename`）：若目标文件已存在，流式校验其大小与 SHA-256 与本次候选完全一致，一致则复用、不一致则硬失败，允许同一版本号 `vX.Y.Z` 分批追加发布多个平台且守护版本不可变性；
     - 匿名 HTTP(S) 回读校验全部文件后，通过 `/install/candidates/:id/:manifest` 验证运行中 IM 可接受该候选（带 `requireTrustedReleaseBase: true` 且禁用 `officialReleases`），通过后才用 `replace_with_retry` 原子切换正式清单；
     - 提供 `--unpublish <platform>` 安全移除单个平台的生效清单，其余平台不受影响。

6. **结构化暴露不可用原因与已发布平台集合，闭合 Web 按 OS 过滤、恢复抽屉与 iOS 同步，不新增 `prototype.html`**
   - **理由**：在 `PublicInstallMaterials` 中增量增加向后兼容的可选字段 `origin_status`、`release_source` 与 `headless_unix`，并沉淀前端共享辅助模块 `src/IM/frontend/src/features/onboarding/install-availability.ts`：
     - **按 OS 精确过滤**：`DesktopDualInstallPicker` 将当前选中 OS（`macos` 匹配 `headless-darwin-*`，`linux` 匹配 `headless-linux-*`）传入可用性判断与 `renderUnixHeadless(os)`。当私有源仅发布 `headless-linux-x64`（不含 macOS）时，`linux` 页签展示命令与已支持架构（如 `Linux x64`），而 `macos → 仅装轻量后台节点` **不展示必败 `curl` 命令**，改为明确提示「当前服务未提供 macOS 后台节点安装包（当前已提供：Linux x64）」；首页轻量后台展开区同步展示实际已支持平台列表。
     - **恢复抽屉闭合**：`NodeConnectGuide` 在 `node` 存在但 `node.update?.install_command` 为空时也启用 `getOnboarding` 查询（`needsMaterials = !node || windowsNode || desktopNode || !node.update?.install_command`），渲染真实不可用原因（而非退化为笼统的 `computers.noInstaller`）。
     - **Windows 轻量页签精确判定**：在 `DesktopDualInstallPicker` 的 `windows → 仅装轻量后台节点` 中，当 `windows_x64 === null` 时：
       - 若 `origin_status !== 'allowed'`，显示对应 `origin_status` 原因（未开私网 HTTP / 公网明文 HTTP 被拒）；
       - 若 `origin_status === 'allowed'` 且（`release_source === 'private'` 或 `origin.startsWith('http://')`），明确提示「当前内网/私有源部署请使用 Windows Desktop 客户端」，当 `desktop_win32_x64` 可用时提供一键「切换至 Windows Desktop 下载」按钮（调用 `setEntry('desktop')`）；
       - 其余（公网 HTTPS 官方源暂未发布 `win32-x64`）保留既有不可用提示。
     - **iOS 同步**：`AssistantOnboarding.Install` 增量解码 `origin_status`、`release_source`、`headless_unix`，`ComputerInstallView` 按同一规则展示不可用原因与已支持平台摘要。
   - **原型判断**：本次不引入新页面、新导航或布局重构，全部复用既有下载卡片、双入口选择器与提示容器，仅细化状态文案、已发布平台标注与已有页签切换动作；按原型边界规范不生成 `prototype.html`，直接由真实隔离 Web 界面验收覆盖全状态与窄屏宽度。

## 接口与数据流

### 1. 共享契约扩展（`packages/product-contracts`）

- **`node-update.ts`**：
  - 新增 `headlessUnixPlatforms = ['headless-linux-x64', 'headless-linux-arm64', 'headless-darwin-arm64', 'headless-darwin-x64'] as const`、`HeadlessUnixPlatform` 与 `isHeadlessUnixPlatform(value)`。
  - `ParseReleaseManifestOptions` 新增 `requireTrustedReleaseBase?: boolean`：为 `true` 时，省略 `release_base_url` 的清单直接返回 `null`。
  - `ReleaseManifest` 新增 4 个拆分归档成员（无 `installer` 与 `shell_protocol`）：
    ```ts
    | {
        package: 'headless-linux-x64.json' | 'headless-linux-arm64.json' | 'headless-darwin-arm64.json' | 'headless-darwin-x64.json';
        platform: HeadlessUnixPlatform;
        size: number;
        updater_protocol: 1;
        data_epoch: 1;
        shell_protocol?: undefined;
        installer?: undefined;
      }
    ```
  - `parseReleaseManifest` 按 `PLATFORM_PACKAGES` 统一校验上述 4 个平台（校验 `source_commit`、`size`、`sha256`、`updater_protocol === 1`、`data_epoch === 1`、`shell_protocol === undefined`、`installer === undefined`、`download_url === base + v.package` 及 `release_base_url` 受信基址匹配）。
- **`im-node-update-http.ts`**：在 Zod `manifest` 联合类型中同步增加上述 4 个 `headless-*.json` 分支。
- **`im-http-routes.ts` & `im-service-http.ts`**：
  - 新增 4 条清单路由：
    - `GET /install/manifest.headless-linux-x64.json`
    - `GET /install/manifest.headless-linux-arm64.json`
    - `GET /install/manifest.headless-darwin-arm64.json`
    - `GET /install/manifest.headless-darwin-x64.json`
  - 泛化候选预校验路由为 `GET /install/candidates/:id/:manifest`（`requires: 'release'`），路由处理函数以显式白名单限制 `:manifest` 仅接受 6 个可私有发布的清单名（`manifest.desktop-win32-x64.json`、`manifest.desktop-darwin-arm64.json` 及 4 个 `manifest.headless-*.json`），且强制传入 `{ allowPrivateHttp, releaseBaseUrl, requireTrustedReleaseBase: true }`（不传 `officialReleases`），完全兼容既有 `publish-desktop-release.py` 请求。
- **`im-bootstrap.ts`**：`publicInstall.schema` 增量新增可选字段（旧客户端忽略不受影响）：
  ```ts
  origin_status: z.enum(['allowed', 'private_http_disabled', 'public_http_rejected']).optional(),
  release_source: z.enum(['official', 'private']).optional(),
  headless_unix: z.object({
    mode: z.enum(['online', 'offline']),
    platforms: z.array(z.enum(headlessUnixPlatforms)),
  }).nullish(),
  ```

### 2. IM 服务端准入、下载托管与更新视图（`apps/im-server`）

- **`install.ts`**：
  - 导出统一解析器 `resolveInstallOriginAndOpts(ctx, baseOpts)`，供 `/im/v1/public/install`、`/install.sh`、`/install/manifest*.json`、`/im/v1/onboarding`、`server.ts` SSR bootstrap 与 `node-updates.ts` 共享，消除重复拼装、冷启动差异及 Solo 次节点恢复命令拿到 `127.0.0.1` 的问题。
  - `manifestParseOptions(options)` 在 `options.releaseBaseUrl` 非空时自动设置 `requireTrustedReleaseBase: true`。
  - `hasLocalReleaseManifest` 覆盖 `unix`、`win32-x64`、`desktop-darwin-arm64`、`desktop-win32-x64` 以及全部 4 个 `headlessUnixPlatforms`。
  - `classifyInstallOrigin(originUrl, allowPrivateHttp)`：
    - `https` / `loopback_http` -> `'allowed'`；
    - `private_http` -> `allowPrivateHttp ? 'allowed' : 'private_http_disabled'`；
    - 其余 -> `'public_http_rejected'`。
  - 离线平台解析：扫描 4 个 `headlessUnixPlatforms` 对应的本地清单；当配置了 `IM_RELEASE_BASE_URL`（私有源模式）时**仅**读取这 4 个离线平台清单（且要求命中受信私有源），绝不回退官方 `manifest.json`；当未配置 `IM_RELEASE_BASE_URL` 时，若有官方 `manifest.json` 则 `mode: 'online'`、`platforms: 全四平台`；若无官方清单但部署了本地离线清单则 `mode: 'offline'`、`platforms: 实际子集`。
  - `GET /install.sh`：当 `origin_status === 'allowed'` 且 `headless_unix !== null` 时渲染模板，注入：
    - `__NANO_ORIGIN__`（配置 origin）
    - `__NANO_RELEASE_MODE__`（`'private'` 或 `'official'`）
    - `__NANO_OFFLINE_PLATFORMS__`（空格分隔的已发布离线平台列表，如 `'headless-linux-x64'`）
    - `__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__`（仅当 `allowPrivateHttp` 或 `loopback_http` 时为 `'1'`，否则 `'0'`）
- **`desktop-downloads.ts`**：`desktopFiles` 扩展加入 12 个 Headless Unix 产物文件名（4 平台 × `headless-<os>-<arch>.json` / `headless-runtime-<os>-<arch>.tar.gz` / `headless-app-<os>-<arch>.tar.gz`），继续拒绝任意路径穿越、非规范 tag 或非白名单文件名。
- **`node-updates.ts`**：`NodeUpdates.view` 通过 `resolveInstallOriginAndOpts` 解析当前有效 origin 与安装材料；`install_command` 仅当 `current?.platform === undefined` 且服务支持在线脚本，或 `isHeadlessUnixPlatform(current?.platform)` 且该平台在 `headless_unix.platforms` 中时返回 `unixInstallCommand(resolvedOrigin)`，否则返回 `''`。

### 3. 纯离线首次安装与热更新主流程

```mermaid
sequenceDiagram
  actor Admin as 内网运维
  participant Pub as publish-private-release.py
  participant IM as 内网 IM Server
  actor User as 内网用户/目标机
  participant Sh as install.sh (裸机零 Node)
  participant Node as Headless Node & update-worker

  Admin->>Pub: 构建并发布所选平台 (如仅 headless-linux-x64)
  Pub->>Pub: 核验 app 包内 .nano-release.json 信任根与 --base-url 一致
  Pub->>IM: 按文件原子写入 /downloads/vX.Y.Z/* 并匿名回读校验 SHA-256
  Pub->>IM: GET /install/candidates/:id/manifest.headless-linux-x64.json
  IM-->>Pub: 200 校验通过 (requireTrustedReleaseBase=true)
  Pub->>IM: 原子切换 manifest.headless-linux-x64.json

  User->>IM: GET /install.sh (私网 HTTP / 内网 HTTPS)
  IM-->>Sh: 返回注入 mode=private、已发布平台列表与协议标志的脚本
  Sh->>Sh: 检测 OS/Arch；未命中已发布列表则清晰报错退出(不连公网)
  Sh->>IM: GET /install/manifest.headless-linux-x64.json (--max-redirs 0)
  Sh->>IM: 下载 descriptor 并先验 SHA-256 -> POSIX awk 截取 runtime 子块 -> 校验同前缀 -> 下载 runtime.tar.gz
  Sh->>Sh: 解压随包 Node 24 -> 严格 JSON 复验 manifest/descriptor -> 下载 app.tar.gz -> layout.mjs 装配校验
  Sh->>Node: 随包 node 运行 cli.js setup/pair --im-service-url "$NANO_ORIGIN"
  Node->>IM: 绑定并注册 NodeRelease(platform="headless-linux-x64")

  Admin->>Pub: 发布新版本 vX.Y.Z+1
  User->>IM: 在电脑页点击更新
  IM->>Node: node.update.request (target=manifest.headless-linux-x64.json)
  Node->>Node: 校验 target 平台匹配本机 OS/Arch 且命中受信私有源 (requireTrustedReleaseBase=true)
  Node->>IM: 从 .nano-release.json 受信私有源下载 descriptor/runtime(复用)/app
  Node->>Node: layout.mjs 装配验证 -> 停止旧进程 -> 随包 node 启动新版本 -> 验证上线(失败自动回滚)
```

### 4. Headless 节点磁盘布局、信任根持久化与热更新边界

- 安装根目录沿用 `NANO_ROOT="${NANO_INSTALL_ROOT:-$HOME/.nanoassistant}"`：
  - `$NANO_ROOT/cache/`：缓存已校验的 descriptor 与 `runtime`/`app` 压缩包；
  - `$NANO_ROOT/runtimes/<runtime_sha256>/`：解压后的 Node 24.22.1（`bin/node`）+ pnpm 虚拟存储 `p/` + `tooling/node_modules/pnpm/` + `layout.mjs` + `.ready`；
  - `$NANO_ROOT/releases/<manifest_sha256>/`：经 `layout.mjs version` 装配的版本目录，含 `runtime` 符号链接指向 `../../runtimes/<runtime_sha256>`、`apps/node/lib/cli.js`、`.nano-release.json`（含 `trusted_release_base_url` 与 `allow_private_http_release_base`）、`.release-manifest.json`、`.ready` 与 `.installed`。
- **`apps/node/src/release.ts`**：`installedPackageManager` 将 `isHeadlessUnixPlatform(release.platform)` 纳入 `resolve(root, 'runtime')` 分支，直接指向 `<release>/runtime/tooling/node_modules/pnpm/bin/pnpm.cjs`。
- **`apps/node/src/update-worker.ts`**：
  - 提取共享 `prepareSplitArchiveUpdate`：Desktop 路径以 `desktopHome` + `versions/` + `includeUi: true` 调用；Headless 路径以 `resolve(oldVersionRoot, '../..')`（绝不读取 `CREWDEN_DESKTOP_HOME`）+ `releases/` + `includeUi: false` 调用，共用 `cache/`、`runtimes/` 复用与 `layout.mjs` 校验。
  - `runUpdate` 对 `headless-<os>-<arch>` 节点：1) 校验 `target.platform` 与当前宿主机 `process.platform` + `process.arch` 精确匹配；2) 当 `trustedOptions.trustedReleaseBaseUrls` 非空时强制传 `requireTrustedReleaseBase: true` 给 `parseReleaseManifest`，拒绝任何指向公网 GitHub 的更新清单；3) 切换进程时使用 `join(targetRoot, 'runtime/bin/node')`，回滚时切回 `old.node_exec` 与 `old.entry`。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 同步改造 `public-download-section.tsx`、`desktop-install-picker.tsx`、`onboarding-page.tsx`、`node-connect-guide.tsx`、`windows-install.tsx` 及共享可用性判断（含按 OS 过滤与恢复抽屉原因）和中英文文案；在隔离栈真实浏览器核对各部署状态与窄屏布局。 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 Web 前端；Solo 局域网分享继续通过统一 `install.ts` 提供 `/install.sh`，`publish-private-release.py` 兼容 `desktop-darwin-arm64` 私有发布，无原生 Tauri 宿主协议变更。 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView 复用 Web 前端；私有发布保留 `publish-desktop-release.py` 向后兼容封装并支持与 Headless 同版本目录合并发布，无原生 Tauri 宿主协议变更。 |
| `iOS` | `native-sync` | 同步重新生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；更新 `PersonalAssistantSetup.swift`（`AssistantOnboarding.Install`）与 `ComputerUpdate.swift`（`ComputerInstallView`）消费 `origin_status` / `release_source` / `headless_unix`，展示明确不可用原因与已支持平台提示，通过合约校验与 Swift 编译/测试验证。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 改造 `apps/im-server/assets/install.sh`、`apps/node/src/{release,update-worker,cli}.ts`、`packaging/desktop/layout.mjs`、`scripts/{desktop_archive_graph,build-desktop-archives,build-headless-archives,publish-private-release,publish-desktop-release}.py` 实现四平台自包含 Unix Headless 离线安装、按平台可选发布与热更新回滚；Windows 端内网/私有源聚焦 Desktop，公网 HTTPS 既有轻量路径保持兼容。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 A：代码、契约与文档 | 1. 接入协议与发布源是否彻底正交、公网明文 HTTP 是否绝对阻断、私有源 IM 与离线节点热更新是否经 `requireTrustedReleaseBase` 彻底封堵官方 GitHub 静默回退；2. 共享契约、路由白名单、iOS 生成契约/Swift 视图、`inventory:contracts`、`check:client-contracts` 与 delta-spec 是否一致；3. 随包 `nanoassistant-docs/references/getting-started.md` 描述是否与实现一致。 | `change-code-review` + `agent-context-review`（实施收尾审查） | 核对最终 diff、`specs/` delta、全量受影响单测（`packages/product-contracts`、`apps/im-server`、`apps/node`、`src/IM/frontend`、Python 发布与打包测试）、`pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`./scripts/docs-check`、iOS 编译/合约校验及 `getting-started.md` 对照核实。 |
| 编组 B：真实产物离线端到端与前端体验 | 1. 在真实隔离内网 HTTP IM + 私有源下，按需仅构建并发布单平台自包含离线包（验证构建/同 tag 追加发布/单平台下线隔离），并在剥离 `node`/`python3` 的裸机 PATH、设置 `NANO_INSTALL_AUTOSTART=0` 且禁止公网访问下真实运行 `install.sh` 完成安装、设备绑定上线、离线热更新到新版本与坏包自动回滚；2. 验证内网 HTTP + 官方源放行、未开开关拒收、Solo 局域网分享不回归；3. 在真实隔离 Web IM 核对首页下载区、首次设置、电脑管理页（含恢复抽屉与按 OS 过滤）在不同状态与桌面/窄屏视口下的可读性、平台范围显示与 Windows Desktop 引导。 | `product-journey-review` + `frontend-experience-review`（实施收尾审查） | 复用同一隔离 IM 现场（端口/数据/下载目录/清单目录全部隔离），产出真实 `headless-runtime/app` 归档并通过 `publish-private-release.py` 发布后实跑 `bash /tmp/nano-install.sh` 与真实 `node.update` 切换/回滚（留存原始日志、进程/版本证据及无残留 LaunchAgent 核验）；在真实 Playwright 浏览器打开首页、首次引导与电脑管理页查验 `1440×900` 与 `390×844` 渲染状态并截图留证。 |

**关键旅程录屏**: 录制 Web 端可见安装入口旅程（首页下载区展开轻量后台节点 + 首次引导/电脑管理页在「内网未开开关」→「私有源仅发布 Linux x64 + Windows Desktop、不含 macOS（含 macOS 未提供提示且不展示必败命令、Linux 显示已支持架构、Windows 轻量页签一键切回 Desktop）」状态切换），覆盖桌面 `1440×900` 与手机 `390×844` 视口，不需前后对照；保存至 `~/.cache/nano-evidence/journeys/feat-1173-intranet-headless-node-install/` 并在交付回复中提供。

## 契约层增量 (delta-spec)

- **IM 服务端与安装引导**（[specs/im/agents-nodes.md](specs/im/agents-nodes.md)）：修改 `docs/specs/im/agents-nodes.md` 中 `托管 IM 提供连续首次设置`、`IM 安装入口指定版本，程序包由独立发布源直接分发`、`电脑端更新由 owner 主动发起并显示真实结果` 三条 Requirement（完整保留各条顶层约束与全部仍适用的既有 Scenario），解除「私网 HTTP 禁止非 Solo Unix 后台安装」的历史耦合，纳入四平台按需可选的离线自包含 Headless Node 发布/下线与清晰不可用原因契约。
- **Gateway 生命周期与节点更新**（[specs/gateway/service-lifecycle.md](specs/gateway/service-lifecycle.md)）：修改 `docs/specs/gateway/service-lifecycle.md` 中 `电脑端可在模型与助手为空时上线设置` 与 `受管电脑按一次明确授权安全切换固定版本` 两条 Requirement（完整保留各条顶层约束与全部仍适用的既有 Scenario），明确离线自包含 Unix Headless 节点在零公网环境下的安装、macOS 可选组件跳过与私有源热更新回滚保证。

## 风险与回退

- **跨宿主机打包原生模块错配风险**：在 macOS 机器直接为 `headless-linux-x64` 打包时，若本地 pnpm store 没有 Linux 原生包，可能产出无法加载 `sharp` / `@deepseek-ai/node-addon-system` / `node-pty` 等二进制的归档。缓解：`build-headless-archives.py` 强制核验目标平台全部原生包已真实存在且剔除异构文件，缺失即硬失败；文档明确在匹配 OS/架构的构建机或容器内执行对应平台打包。
- **裸机无 Node/Python 解析 JSON 边界风险**：不同 Linux 发行版 `awk` 实现（GNU awk / mawk / BSD awk）正则与捕获扩展存在差异。缓解：Stage 1 仅使用纯 POSIX `awk`（`index()`/`substr()` 与花括号深度扫描，绝不用 GNU 扩展），先验 `descriptor` SHA-256 再截取 `"runtime":{...}` 子块并校验同基址前缀；解压出随包 Node 24 后立即由 Stage 2 执行完整 `JSON.parse` 严格复验，并在测试与真实审查中剥离 `node`/`python3` 实测。
- **同版本多平台并发或重复发布风险**：按文件原子落盘并核验同名已存在文件 SHA-256 一致性，不一致直接拒绝，避免污染已被客户端引用的不可变版本目录；清单切换沿用 `replace_with_retry` 原子替换。
- **回退方案**：所有新增契约字段与 4 条 `manifest.headless-*.json` 均为向后兼容增量；若需紧急回退，只需撤回 `manifest.headless-*.json` 清单或回滚本 PR 提交，既有官方 GitHub Release 与 Desktop 安装/更新链路零数据迁移且完全不受影响。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM 服务（私网 HTTP / 私有源验收实例） | `kill "$(cat "$RUN_DIR/im.pid")" && rm -f "$RUN_DIR/im.pid"` | `IM_PUBLIC_URL="http://${LAN_IP}:${IM_PORT}" IM_ALLOW_PRIVATE_HTTP=1 IM_DOWNLOAD_DIR="$RUN_DIR/downloads" IM_NODE_RELEASE_DIR="$RUN_DIR/manifests" IM_RELEASE_BASE_URL="http://${LAN_IP}:${IM_PORT}/downloads/" IM_DB_PATH="$RUN_DIR/im.sqlite3" IM_UPLOAD_DIR="$RUN_DIR/uploads" IM_FRONTEND_DIST_DIR="$PWD/src/IM/frontend/dist" IM_OFFICIAL_RELEASE_FALLBACK=0 node apps/im-server/lib/main.js serve --host 0.0.0.0 --port "$IM_PORT" >"$RUN_DIR/im.log" 2>&1 & echo $! >"$RUN_DIR/im.pid"` | `curl -fsS "http://${LAN_IP}:${IM_PORT}/health"` 与 `curl -fsS "http://${LAN_IP}:${IM_PORT}/im/v1/public/install"` |
| 隔离离线安装的 Headless Node | `NANO_INSTALL_ROOT="$RUN_DIR/node-home" "$NODE_BIN" "$VERSION_ROOT/apps/node/lib/cli.js" stop --config "$NODE_CFG"` | `NANO_INSTALL_ROOT="$RUN_DIR/node-home" NANO_INSTALL_AUTOSTART=0 bash "$RUN_DIR/install.sh"`（由隔离安装脚本完成首次安装、绑定并启动；`NANO_INSTALL_AUTOSTART=0` 确保 macOS 审查机绝不写入 `~/Library/LaunchAgents/`） | `NANO_INSTALL_ROOT="$RUN_DIR/node-home" "$NODE_BIN" "$VERSION_ROOT/apps/node/lib/cli.js" status --config "$NODE_CFG"` 及 `GET http://${LAN_IP}:${IM_PORT}/im/v1/nodes` 在线态与版本 |

**Review 驱动方式**:
1. 在受审 worktree 先构建后端、前端与轨迹产物：`pnpm build && (cd src/IM/frontend && npm run build)`，并用 `IM_DB_PATH="$RUN_DIR/im.sqlite3" node apps/im-server/lib/main.js init-admin --username nano --password '<isolated-pass>' --display-name Nano` 初始化隔离管理员；
2. 用 `scripts/build-headless-archives.py` 为当前测试宿主机平台（如 `headless-darwin-arm64` 或 `headless-linux-x64`）构建 `v9.9.1` 与 `v9.9.2` 两版私有源离线候选包，使用 `scripts/publish-private-release.py` 将 `v9.9.1` 发布至上述隔离 IM，验证仅该单平台生效（未构建其他平台不阻断）；
3. 构造剥离 `node`/`python3` 的最小 `PATH`（例如创建 `$RUN_DIR/bare-bin` 仅软链 `bash`/`sh`/`curl`/`tar`/`awk`/`mktemp`/`mkdir`/`cp`/`mv`/`rm`/`chmod`/`uname`/`shasum` 或 `sha256sum`，并设置 `HTTPS_PROXY=http://127.0.0.1:9` / `NO_PROXY="${LAN_IP},127.0.0.1,localhost"` 阻断一切公网访问），执行 `PATH="$RUN_DIR/bare-bin" curl -fsSL "http://${LAN_IP}:${IM_PORT}/install.sh" -o "$RUN_DIR/install.sh" && PATH="$RUN_DIR/bare-bin" NANO_INSTALL_ROOT="$RUN_DIR/node-home" NANO_INSTALL_AUTOSTART=0 bash "$RUN_DIR/install.sh"`；设备绑定确认在隔离 Playwright 浏览器登录 `nano` 打开脚本输出的绑定确认 URL 点击确认（或以隔离测试账号凭据验证确认流），随后核验节点在 IM 显示 `online` 且上报 `platform="headless-<os>-<arch>"` 与 `version="9.9.1"`；
4. 发布 `v9.9.2` 并在隔离 IM 触发节点热更新（同样保持公网不可达），确认零外网平滑升级并上报 `v9.9.2`；再注入校验失败/启动失败探针验证自动回滚恢复 `v9.9.2`；测试 `--unpublish` 下线单平台后不影响其他已发布平台；
5. 启动不同环境参数的隔离 IM（未开 `IM_ALLOW_PRIVATE_HTTP`、公网明文 HTTP、私网 HTTP + 官方源、私网 HTTP + 仅 Linux x64 离线源 + Windows Desktop），用 Playwright 浏览器在 `1440×900` 与 `390×844` 实测首页下载区、首次引导与电脑管理页（含恢复抽屉与按 OS 过滤）全部提示与交互，并录制关键旅程视频；
6. 全部验收结束后停止隔离 Node 与隔离 IM 进程、清理 `$RUN_DIR`，并核对无残留进程且 `ls ~/Library/LaunchAgents/*nano* ~/Library/LaunchAgents/*crewden*` 无本轮新增项。

**验收前置**: 本机需具备 Node 24、pnpm、Python 3.11+、Playwright（前端依赖已安装）、`ffmpeg`（录屏转码）及至少一个受支持 Unix 宿主机架构（macOS arm64/x64 或 Linux x64/arm64）用于实跑真实离线安装与热更新；其余非本机架构的打包校验与 `install.sh` 架构匹配/拒绝分支通过单元与集成测试覆盖（跨架构真机运行在审阅结论中如实记录宿主范围）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一内网准入、四平台按需离线 Headless 闭环与多端原因提示 | 无 | A | `packages/product-contracts/`、`apps/im-server/`、`apps/node/`、`packaging/desktop/layout.mjs`、`scripts/desktop_archive_graph.py`、`scripts/build-desktop-archives.py`、`scripts/build-headless-archives.py`、`scripts/publish-private-release.py`、`scripts/publish-desktop-release.py`、`scripts/contract-inventory/external.ts`、`src/IM/frontend/src/`、`src/IM/ios/NanoIM/`、`docs/`、`packages/personal-assistant/assets/skills/nanoassistant-docs/` | `[reviewer]` 1) 独立自部署私网 HTTP 开启内网支持且用官方源时，首页/首次引导/电脑页均开放 `/install.sh` 且可完整下载安装绑定，未开开关与公网明文 HTTP 均正确拒绝并给出明确原因，Solo 局域网分享不回归；2) 私有离线源按需仅发布单平台（如仅 Linux x64 或当前宿主机架构、不含 macOS）时，裸机无 Node/Python 且无外网环境下真实运行 `install.sh` 成功完成安装与设备绑定，macOS 离线不因可选组件失败，未发布架构明确拒绝且不访问公网；3) 通过统一私有发布器发布新版本后，离线 Headless 节点在零外网环境下成功热更新并在不信任源/坏包/启动失败场景拒绝或自动回滚，单平台下线不影响其他已发布平台；4) Web 首页/首次设置/电脑管理页（含恢复抽屉与按 OS 过滤）及 iOS 连接指引清晰区分各类不可用原因与实际已发布平台范围，私网/私有源下 Windows 轻量入口提供一键切回 Windows Desktop，公网 HTTPS 原有入口全兼容。<br>`[worker]` 1) 共享契约、IM 路由、iOS 生成契约（`pnpm run check:client-contracts`）与外部边界盘点（`pnpm run inventory:contracts`）全部通过；2) 新增并跑绿单测与集成测试：正交准入与原因矩阵、`requireTrustedReleaseBase` 私有源封堵官方 GitHub 回退、`install.sh` 剥离 `node`/`python3` 离线安装（含嵌套 `descriptor` 子块解析、`--max-redirs 0` 守卫与未发布架构拒绝）、`build-headless-archives.py` 四平台配置与全原生依赖守卫、`publish-private-release.py` 信任根校验/同版本多平台追加发布与单平台 `--unpublish`、`apps/node/src/{release,update-worker,cli}.ts`（`installedPackageManager`、Headless 拆分热更新/跨 OS-Arch 校验/回滚与跨形态重跑接管）、Web 组件测试与 iOS 合约/编译测试；3) 在隔离环境（`NANO_INSTALL_AUTOSTART=0`）产出并留存真实离线构建/发布/安装/绑定/热更新/回滚证据与关键旅程录屏；4) 更新长青规格、`docs/operations/local-stack.md`、`nanoassistant-docs/references/getting-started.md` 并通过 `./scripts/docs-check` 与 `git diff --check`。 |
