# Design Review: feat-1173-intranet-headless-node-install

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (Antigravity subagent `417b6bb4-2a1a-4443-a6ee-7638aead4d6c`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，覆盖全部受审文档（`spec.md`、`design.md`、两份 `specs/` delta、`M1/.gitkeep`）及对应真实源码装配入口。
- **started_at**: `2026-12-26T15:12:29+09:00`
- **completed_at**: `2026-12-26T15:19:00+09:00`
- **duration**: `6m31s`

### Verdict

**Issues Found (Changes Requested)** — `3 CRITICAL` / `4 WARNING` / `3 Recommendations`

---

### Coverage 与证据

- **现状断言核验**：已逐一对照 worktree 内真实源码核实 `packages/product-contracts/src/{node-update,im-bootstrap,im-http-routes,im-node-update-http,im-service-http,im-onboarding-http}.ts`、`apps/im-server/src/{install,onboarding,server,desktop-downloads,node-updates,official-release,identity}.ts`、`apps/im-server/assets/install.sh`、`apps/node/src/{release,update-worker,cli,bootstrap,local-connection}.ts`、`packaging/desktop/layout.mjs`、`scripts/{desktop_archive_graph,build-desktop-archives,publish-desktop-release,build-windows-archives,docs_check,check_platform_parity,ci_change_scope}.py`、`scripts/contract-inventory/{external,im-domains,index}.ts`、`src/IM/frontend/src/{features/home/public-download-section,desktop/desktop-install-picker,features/onboarding/onboarding-page,features/onboarding/windows-install,features/settings/nodes/node-connect-guide,features/settings/nodes/node-update-panel,features/settings/nodes/nodes-page}.tsx`、`src/IM/ios/NanoIM/Features/{Agents/PersonalAssistantSetup,Me/ComputerUpdate}.swift`、`docs/operations/local-stack.md` 与 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`。
  - 四平台原生依赖核验：已核对 `pnpm-lock.yaml` 并实跑 `scripts/desktop_archive_graph.py:build_graph`，确认 `apps/node` 依赖树中全部平台原生包（`@deepseek-ai/node-addon-system-*`、`@img/sharp-*` + `@img/sharp-libvips-*`、`@koromix/koffi-*`、`@vscode/ripgrep-*`、`node-addon-require-builtin-*`、`node-pty`）均覆盖 `linux-x64` / `linux-arm64` / `darwin-arm64` / `darwin-x64` 四平台；`spec.md` Q2 断言属实。
  - 发现现状遗漏：`apps/node/src/release.ts:94-99` 的 `installedPackageManager` 硬编码仅对 `win32-x64` / `desktop-darwin-arm64` / `desktop-win32-x64` 取 `resolve(root, 'runtime')`（见 `R1-W1`）；`packages/product-contracts/src/node-update.ts:206-220` 在 `release_base_url === undefined` 时默认放行官方 GitHub（见 `R1-C2`）；`packaging/desktop/layout.mjs:51-53` 经 `apps/im-server/lib/main.js` 解析 `sharp`（见 `R1-W2`）。
- **关键决策与接口数据流核验**：
  - 方向正确：移除 `allowSoloUnixPrivateHttp` 特例、将接入协议与发布源正交解耦、引入 4 个与 Desktop 同构的独立 `manifest.headless-<os>-<arch>.json` 实现按平台可选发布/下线、泛化候选预览路由 `/install/candidates/:id/:manifest` 并按文件原子合并进版本目录，架构职责清晰、复用既有基础设施充分（复用了 `desktop_archive_graph.py`、`layout.mjs`、`update-worker.ts` 拆分归档流水线及 `/downloads/*` 静态 Range 路由），无新增违规跨包依赖或第二套 Agent Loop。
  - 存在阻断缺口：私有源未封堵 `parseReleaseManifest` 的官方 GitHub 静默回退（`R1-C2`）；`install.sh` Stage 1 零 Node/Python 解析把嵌套 `descriptor` 误述为扁平字段且缺少 Stage 1 `curl` 防跨源重定向/协议约束（`R1-C3`）；多处真实装配边界与 Web 部分平台过滤未闭合（`R1-W1`、`R1-W2`、`R1-W3`）。
- **用户约束与安全红线核验**：
  - 「按平台独立可选（如不含 macOS）」「公网明文 HTTP 永远拒绝」「Windows 内网/私有源聚焦 Desktop」「不触发正式 GitHub Release 发包」「`check:client-contracts` / `inventory:contracts` / `docs-check` 门禁」均已纳入设计；但私有源严禁回退公网与私网明文下载 `--max-redirs 0` 在两处关键路径上未收口（`R1-C2`、`R1-C3`），且前端 macOS 页签在部分发布下缺少按 OS 过滤设计（`R1-W3`）。
- **Delta-spec 核验**：两份 delta 锚定了正确的 canonical target（`docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/service-lifecycle.md`），但全部 5 个 `MODIFIED Requirements` 均遗漏了既有长青契约中仍然适用的 16 个 Scenario 及 Requirement 顶层约束（`R1-C1`）。
- **五端对齐矩阵、原型边界、审查安排、录屏与 Runbook 核验**：
  - `## 五端对齐矩阵` 通过 `scripts/docs_check.py:parse_platform_parity_matrix` 校验（5 行齐全无报错），与 `scripts/check_platform_parity.py` 及 `scripts/ci_change_scope.py` `creation` 旅程一致（Web + iOS 均 `native-sync`）。
  - 原型边界判断合理：无新增页面、导航或布局重构，跳过 `prototype.html` 符合原型边界规范。
  - 审查安排充分：覆盖 `change-code-review`、`agent-context-review`（随包 `nanoassistant-docs/references/getting-started.md`）、`product-journey-review`（真实归档构建/发布/裸机 PATH `install.sh` 离线安装/绑定/热更新/回滚）、`frontend-experience-review`（Playwright `1440×900` 与 `390×844` 实测），关键旅程录屏计划与可见面相称。
  - Runbook 存在 macOS 隔离缺口：缺少 `NANO_INSTALL_AUTOSTART=0` 与绑定驱动说明（`R1-W4`）。
- **架构判断（职责、依赖方向与复用）**：
  - 职责划分合理：`packages/product-contracts` 持有 `headless-*` 平台类型、清单解析与路由契约；`apps/im-server` 统一持有接入安全判定、私有源清单/静态文件托管与结构化 `PublicInstallMaterials` 投影；`apps/node` 持有离线拆分归档热更新与信任根持久化；`scripts/` 持有按平台构建与原子发布/下线工具；Web/iOS 仅消费结构化字段呈现状态与平台范围。
  - 复用优于新建：复用 Desktop 拆分归档（`runtime` + `app` + `layout.mjs`）和 `/downloads/*` Range 服务避免了维护第二套解包/托管机制；保留 `publish-desktop-release.py` 为薄封装兼顾向后兼容。无过度抽象。

---

### 历史问题闭环

无（Round 1 首次审查）。

---

### Issues

#### `R1-C1` [CRITICAL] Delta-spec 的 `MODIFIED Requirements` 遗漏了长青契约中 16 个仍适用的既有 Scenario 与顶层约束

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/specs/im/agents-nodes.md`（全部 3 个 `MODIFIED Requirements`）
  - `docs/changes/feat-1173-intranet-headless-node-install/specs/gateway/service-lifecycle.md`（全部 2 个 `MODIFIED Requirements`）
- **证据**：对照 `docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/service-lifecycle.md`：
  1. `托管 IM 提供连续首次设置` 遗漏顶层约束段及 4 个仍适用 Scenario：`短窗口完整完成设置`、`安装并恢复`、`有指导的助手创建与冷启动检查恢复`、`Windows 用户从 IM 下载并连接工作电脑`；
  2. `IM 安装入口指定版本，程序包由独立发布源直接分发` 遗漏 5 个仍适用 Scenario：`未配置本地发布目录的自部署实例默认复用官方发布清单并支持离线降级`、`下载失败保留原安装`、`普通部署保持安装版本`、`明确发布命名版本`、`同一 IM 为不同电脑提供各自的受管版本`；
  3. `电脑端更新由 owner 主动发起并显示真实结果` 遗漏顶层约束段及 3 个仍适用 Scenario：`查看并发起`、`等待与取消`、`结果与恢复`；
  4. `电脑端可在模型与助手为空时上线设置` 遗漏顶层约束段及 2 个仍适用 Scenario：`空节点`、`重复与失败`；
  5. `受管电脑按一次明确授权安全切换固定版本` 遗漏 2 个仍适用 Scenario：`失败与数据保留`、`新旧安装与重复运行`。
- **未修后果**：按 delta-spec `MODIFIED Requirements` 整块替换归并规则，实施收尾归并时将误删上述 16 个仍在生效的既有产品保证与顶层契约，导致长青 spec 发生严重契约回退。
- **修订要求**：在两份 delta-spec 的每个 `MODIFIED Requirement` 下完整保留其顶层约束段与所有仍适用的既有 Scenario，仅在受本次需求影响的 Scenario 上做增量/修改。

#### `R1-C2` [CRITICAL] 私有源模式与离线 Headless 热更新未封堵 `parseReleaseManifest` 对官方 GitHub 的静默回退

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §关键决策 #1/#2、§接口与数据流 §1/#2/#4
  - 源码实证：`packages/product-contracts/src/node-update.ts:206-220`、`apps/im-server/src/install.ts:34-41, 71-81, 239`、`apps/node/src/update-worker.ts:478`
- **证据**：`packages/product-contracts/src/node-update.ts:206-220` 在 `v.release_base_url === undefined` 时会跳过 `trustedReleaseBaseUrls` 校验，直接以官方 `https://github.com/Mrchen116/nano-multiagent/releases/download/<tag>/` 通过解析。由此产生三处静默回退公网漏洞：
  1. 当 IM 配置了 `IM_RELEASE_BASE_URL` 时，若 `IM_NODE_RELEASE_DIR` 中残留或误放了一份省略 `release_base_url` 的 `manifest.headless-*.json`，`releaseManifest()` 仍会放行并返回指向 GitHub 的下载清单；
  2. 在 `apps/node/src/update-worker.ts:478`，已通过私有源安装、`.nano-release.json` 持久化了 `trusted_release_base_url` 的纯离线 Headless 节点，若收到一份省略 `release_base_url`（指向 GitHub）的 `target` 更新清单，`parseReleaseManifest(report.operation.target, trustedOptions)` 会判定合法并放行尝试访问公网，而非作为不信任来源拒绝；
  3. 候选预校验路由 `/install/candidates/:id/:manifest`（`apps/im-server/src/install.ts:239`）须显式传本地只读选项（禁用 `officialReleases`）并要求命中 `release_base_url`。
- **未修后果**：直接违背 `spec.md`「配置私有源时绝不静默回退公网」与「私有源热更新遇到不信任来源时拒绝」的安全红线与验收场景。
- **修订要求**：在 `design.md` 中明确为 `ParseReleaseManifestOptions` 增加显式收紧开关（例如 `requireTrustedReleaseBase?: boolean`）或在私有源 IM（`releaseBaseUrl` 非空）读取清单/候选预览以及携带 `trusted_release_base_url` 的 `headless-*` 节点更新校验中强制要求 `manifest.release_base_url !== undefined` 且命中受信基址前缀（不影响既有 Desktop 兼容官方源的测试）。

#### `R1-C3` [CRITICAL] `install.sh` Stage 1 裸机解析设计与嵌套 `descriptor` JSON 矛盾，且缺失 Stage 1 `curl` 防跨源重定向与协议收口契约

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §关键决策 #4、§风险与回退
  - 源码实证：`scripts/build-desktop-archives.py:675-682`、`scripts/desktop_archive_graph.py:55-58`、`apps/im-server/assets/install.sh:14-15`
- **证据**：
  1. **嵌套 JSON 结构矛盾**：`design.md` §风险与回退称 Stage 1「仅使用 POSIX ERE 子集提取扁平字段」，但 `headless-<os>-<arch>.json`（descriptor）沿用 `build-desktop-archives.py:675-682` 与 `encoded(..., sort_keys=True)` 生成，其顶层同时包含嵌套对象 `"app": {"download_url": ..., "sha256": ...}` 与 `"runtime": {"download_url": ..., "sha256": ...}`，且 `"app"` 按字母序排在 `"runtime"` 之前。按「扁平字段」匹配 `"download_url"`/`"sha256"` 会误提取 `app` 的地址与哈希而非 `runtime`，导致裸机离线安装无法取得随包 `runtime/bin/node`。
  2. **Stage 1 `curl` 协议与防重定向缺失**：现有 `apps/im-server/assets/install.sh:14-15` 中 `fetch()` 带 `--location --proto "=https,http" --proto-redir "=https,http"`。`design.md` 虽注入 `__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__`，但未明确 Stage 1 下载 `manifest`、`descriptor`、`runtime.tar.gz`（以及 Stage 2 下载 `app.tar.gz`）的精确 `curl` 守卫规则：明文 `http://` 下载必须仅在 `__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__='1'` 时允许且强制 `--max-redirs 0`（严禁 `--location` 跨源重定向），`https://` 下载强制 `--proto "=https" --proto-redir "=https"`，且 Stage 1 必须先校验 `descriptor` 的 SHA-256 再读取 `runtime.download_url`，并校验 `runtime.download_url` 与 `manifest.download_url` 同源/同目录基址前缀后再发起下载。
- **未修后果**：下游按「扁平字段」实现 Stage 1 `awk` 会在真实 `descriptor` 上必然失败；若沿用 `fetch()` 的 `--location`，会直接违反明文私网下载禁止重定向（`--max-redirs 0`）的安全红线。
- **修订要求**：在 `design.md` 明确 Stage 1 解析方案（例如在 POSIX `awk` 中先定位并截取 `"runtime":{...}` 子块再提取 `download_url`/`sha256`，兼容单行与多行 JSON 且不使用 GNU `awk` 捕获组；或在 `manifest.headless-*.json` 契约中直接提供顶层扁平字段），并补齐 `install.sh` 对 `https://` 与明文 `http://`（`--max-redirs 0` + 同基址前缀检查 + `descriptor` 先校验哈希后解析）以及已缓存 `runtimes/<sha>/.ready` / `releases/<sha>/.ready` 复用的完整设计契约。

#### `R1-W1` [WARNING] `apps/node/src/release.ts` 的 `installedPackageManager` 漏覆盖 `headless-*` 平台

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §现状分析、§接口与数据流 §4、§Milestones M1
  - 源码实证：`apps/node/src/release.ts:94-99`、`apps/node/src/runtime-hosts.ts:377`、`apps/node/src/worker-catalog-service.ts:293`
- **证据**：`installedPackageManager` 当前写死 `['win32-x64', 'desktop-darwin-arm64', 'desktop-win32-x64'].includes(release.platform ?? '') ? resolve(root, 'runtime') : resolve(root, '../..')`。纯离线自包含 Headless 节点不会在 `$NANO_ROOT/tooling/` 安装 `pnpm`，而是随 `runtime` 归档置于 `<release>/runtime/tooling/node_modules/pnpm/bin/pnpm.cjs`；`design.md` 未覆盖此改造点。
- **未修后果**：离线 Headless 节点在插件管理与运行时包操作路径上会引用不存在的 `$NANO_ROOT/tooling/node_modules/pnpm/bin/pnpm.cjs` 并失败。
- **修订要求**：在 `design.md` 明确更新 `apps/node/src/release.ts:installedPackageManager`，将 `isHeadlessUnixPlatform(release.platform)` 纳入 `resolve(root, 'runtime')` 分支并补充单测。

#### `R1-W2` [WARNING] `layout.mjs`、`update-worker.ts`、`build-headless-archives.py` 与 `hasLocalReleaseManifest` 存在四处未收口的真实装配细节

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §可复用能力、§关键决策 #3、§接口与数据流 §2/#4
  - 源码实证：`packaging/desktop/layout.mjs:42-63`、`apps/node/src/update-worker.ts:238-242, 480-488`、`scripts/desktop_archive_graph.py:65-78`、`apps/im-server/src/install.ts:84-95`
- **证据**：
  1. `packaging/desktop/layout.mjs:51-53` 目前通过 `imAt = createRequire(join(stage, 'apps/im-server/lib/main.js'))` 解析 `sharp`；剥离 `apps/im-server` 后须改为在无 `apps/im-server` 时通过 `@nano/channels`（`packages/channels/package.json:25`）解析并执行 `sharp` PNG 编码自检。
  2. `apps/node/src/update-worker.ts:239` 的 `prepareDesktopUpdate` 读取 `process.env.CREWDEN_DESKTOP_HOME` 并落盘至 `versions/`；抽取共享 split-archive 准备函数时须明确 Headless 路径绝不读 `CREWDEN_DESKTOP_HOME`，固定基于 `resolve(oldVersionRoot, '../..')` 并在 `releases/` 下落盘，且 `runUpdate`（`480-488` 行）须校验 `headless-<os>-<arch>` 与当前宿主机 `process.platform` + `process.arch` 一致。
  3. 实测 `build_graph` 依赖图包含的跨平台原生包除 `@img/sharp-*` 与 `@deepseek-ai/node-addon-system-*` 外，还包括 `@img/sharp-libvips-*`、`@vscode/ripgrep-*`、`@koromix/koffi-*`、`node-addon-require-builtin-*`（Linux 带 `-gnu` 后缀）与 `node-pty` 预编译二进制；且 `tracked_release_assets` 包含 `apps/im-server/assets`（Headless 无需携带 IM 资产）。
  4. `apps/im-server/src/install.ts:84-95` 的 `hasLocalReleaseManifest` 须纳入 4 个 `headless-*` 清单，否则仅放置本地 `manifest.headless-*.json` 时会误触发 `officialReleases.waitInitial(1_500)`。
- **未修后果**：下游实现抽取共享函数和打包脚本时容易误用 `imAt` 导致 `layout.mjs verify` 必败、误读 `CREWDEN_DESKTOP_HOME` 污染目录或漏检原生二进制。
- **修订要求**：在 `design.md` 对应章节补充上述 4 处精确装配边界。

#### `R1-W3` [WARNING] Web 多入口在「部分平台发布」下的按 OS 过滤、恢复抽屉原因展示与 Windows 轻量判断边界未闭合

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §关键决策 #6、§五端对齐矩阵
  - 源码实证：`src/IM/frontend/src/desktop/desktop-install-picker.tsx:24-226`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx:614-631`、`src/IM/frontend/src/features/settings/nodes/node-connect-guide.tsx:24, 38-55`
- **证据**：
  1. `DesktopDualInstallPicker` 的 `renderUnixHeadless()` 当前不区分选中的 OS（`macos` vs `linux`）且仅检查 `install.available`。当私有源仅发布 `desktop-win32-x64` + `headless-linux-x64`（不含 macOS）时，`install.available` 为 `true`，用户切到 `macOS → 仅装轻量后台节点` 仍会看到必然失败的 `curl` 命令，违背 `spec.md` 场景四。
  2. `NodeConnectGuide`（`node-connect-guide.tsx:24`）在恢复 Unix / `headless-*` 节点时 `needsMaterials` 为 `false`，不会请求 `/im/v1/onboarding`，当 `node.update.install_command` 为空时只能回退到笼统的 `computers.noInstaller`，无法呈现真实不可用原因。
  3. `origin_status` 对已开启私网 HTTP 与 HTTPS 同为 `'allowed'`，且私网 HTTP + 官方源时 `release_source === 'official'`、`windows_x64 === null`；设计需写明前端识别「内网/私有源引导改用 Windows Desktop（提供一键切回按钮）」与「公网 HTTPS 官方源暂未发布 `win32-x64`」的精确判据（如 `release_source === 'private' || origin.startsWith('http://')` 且 `desktop_win32_x64` 可用）。
- **未修后果**：部分平台发布场景下 macOS 页签暴露必败命令、恢复抽屉退化为笼统报错，无法通过 `spec.md` 场景四与前端体验验收。
- **修订要求**：在 `design.md` 明确 `DesktopDualInstallPicker` 按当前选中 OS（`macos` 匹配 `headless-darwin-*`、`linux` 匹配 `headless-linux-*`）过滤 `headless_unix.platforms` 并透传给 `renderUnixHeadless`、为 `NodeConnectGuide` 缺失 `install_command` 时补齐结构化原因展示，并写明 Windows 轻量页签切换 Desktop 引导的精确判定条件。

#### `R1-W4` [WARNING] `Runbook for Reviewer` 在 macOS 实跑离线 `install.sh` 缺少 `NANO_INSTALL_AUTOSTART=0` 与绑定驱动说明

- **位置**：
  - `docs/changes/feat-1173-intranet-headless-node-install/design.md` §Runbook for Reviewer（第 239-256 行）
  - 源码实证：`apps/node/src/bootstrap.ts:28`、`apps/node/src/cli.ts:154-175`
- **证据**：`apps/node/src/bootstrap.ts:28` 在 macOS 上默认开启 `autostart`（仅当 `NANO_INSTALL_AUTOSTART=0` 时写入 `autostart: false`）。Runbook 步骤 3 仅传 `NANO_INSTALL_ROOT="$RUN_DIR/node-home"`，未设置 `NANO_INSTALL_AUTOSTART=0`，在 macOS 审查机实跑 `install.sh` 会向真实用户的 `~/Library/LaunchAgents/` 写入常驻 plist，清理 `$RUN_DIR` 后产生僵尸 launchd 任务；同时未说明 `cli.js setup` 绑定在隔离验收时的确认方式（浏览器登录确认或 `NANO_MULTIAGENT_AUTO_BIND=1` 及隔离测试凭据）。
- **未修后果**：审查者按 Runbook 在 macOS 验收时污染本机 LaunchAgents 或在设备绑定步骤阻塞。
- **修订要求**：在 Runbook 表格与步骤 3 补充 `NANO_INSTALL_AUTOSTART=0`（隔离测试禁止写入本机 LaunchAgent）、明确绑定确认方式，并在清理步骤注明确认无残留进程与 LaunchAgent。

---

### Recommendations

- **`R1-R1`**：在 `scripts/publish-private-release.py` 发布 Headless 产物前，增加流式读取 `headless-app-<os>-<arch>.tar.gz` 中 `.nano-release.json` 的校验，核对 `trusted_release_base_url` 与 `allow_private_http_release_base` 与目标 `--base-url` 一致（对标 Desktop 发布器对 `desktop-defaults.json` 的核验），防止误发带错信任根的包导致后续离线热更新失败。
- **`R1-R2`**：检查 `apps/node/src/cli.ts:107-130` 对已运行旧在线节点（`platform: undefined`, `updater_protocol: 1`）重跑离线 `install.sh`（`platform: 'headless-*'`）的跨形态迁移路径：当前会走 `request_install` 触发 IM 409；若检测到 `current.state.release.platform !== target.platform` 且均为 Unix 后台节点，可有序停止旧进程后以新自包含版本重启，保留配置与绑定身份。
- **`R1-R3`**：`apps/im-server/src/node-updates.ts:75` 生成 `install_command` 时可复用 `resolveInstallOriginAndOpts`，避免 Solo 局域网分享场景下挂接的次节点在恢复抽屉中拿到 `http://127.0.0.1:<port>`。

### Author Resolutions

- **`R1-C1`**: `accepted` — 已在 `specs/im/agents-nodes.md` 与 `specs/gateway/service-lifecycle.md` 的全部 5 个 `MODIFIED Requirements` 中完整恢复顶层约束段与 16 个仍适用的既有 Scenario，确保归并无契约回退。
- **`R1-C2`**: `accepted` — 已在 `design.md` §关键决策 #1、§接口与数据流 §1/§2/§4 中新增 `ParseReleaseManifestOptions.requireTrustedReleaseBase?: boolean`：私有源 IM（`releaseBaseUrl` 非空）读取清单与 `/install/candidates/:id/:manifest`（禁用 `officialReleases`）以及携带 `trusted_release_base_url` 的 `headless-*` 节点在 `update-worker.ts` 校验目标时均强制开启，彻底封堵省略 `release_base_url` 回退官方 GitHub 的漏洞。
- **`R1-C3`**: `accepted` — 已在 `design.md` §关键决策 #4 与 §风险与回退重写 `install.sh` Stage 1 裸机解析与下载守卫：明确 `fetch_strict` 对 `https://` 固定 `--proto "=https" --proto-redir "=https"`、对明文 `http://` 仅在允许私网下载时放行且强制 `--max-redirs 0`；先校验 `descriptor` SHA-256，再由纯 POSIX `awk` 按花括号深度截取 `"runtime":{...}` 子块提取 `runtime.download_url`/`sha256` 并校验同基址前缀，同时支持 `runtimes/<sha>/.ready` 与 `releases/<sha>/.ready` 缓存复用。
- **`R1-W1`**: `accepted` — 已在 `design.md` §现状分析、§可复用能力、§关键决策 #3、§接口与数据流 §4 与 M1 退出标准中补齐 `apps/node/src/release.ts:installedPackageManager` 对 `isHeadlessUnixPlatform(release.platform)` 的 `resolve(root, 'runtime')` 分支及随 `headless-runtime` 打包锁定 `pnpm@11.7.0`。
- **`R1-W2`**: `accepted` — 已在 `design.md` §现状分析、§可复用能力、§关键决策 #3、§接口与数据流 §2/§4 补齐四处装配细节：`layout.mjs` 无 `apps/im-server` 时经 `@nano/channels` 解析 `sharp`；`update-worker.ts` 抽取共享 `prepareSplitArchiveUpdate` 使 Headless 不读取 `CREWDEN_DESKTOP_HOME` 并校验 `headless-<os>-<arch>` 与宿主机 OS/Arch 一致；`build-headless-archives.py` 核验全部跨平台原生包（含 `sharp-libvips`/`ripgrep`/`koffi`/`node-addon-require-builtin`/`node-pty`）并排除 `apps/im-server/assets`；`hasLocalReleaseManifest` 纳入 4 个 `headless-*` 清单。
- **`R1-W3`**: `accepted` — 已在 `design.md` §关键决策 #6 与 M1 退出标准补齐：`DesktopDualInstallPicker` 按当前选中 OS（`macos` 匹配 `headless-darwin-*`、`linux` 匹配 `headless-linux-*`）过滤并透传给 `renderUnixHeadless`；`NodeConnectGuide` 在 `install_command` 为空时启用 `getOnboarding` 呈现结构化原因；明确 Windows 轻量页签切换 Desktop 引导的精确判定条件（`origin_status === 'allowed' && (release_source === 'private' || origin.startsWith('http://'))`）。
- **`R1-W4`**: `accepted` — 已在 `design.md` §Runbook for Reviewer 与 M1 退出标准补充 `NANO_INSTALL_AUTOSTART=0`（防止在 macOS 审查机写入 `~/Library/LaunchAgents/`）、明确隔离绑定确认方式及清理后 LaunchAgent 核验步骤。
- **`R1-R1`**: `accepted` — 已采纳并在 `design.md` §关键决策 #5、§接口与数据流 §3 与 M1 纳入 `publish-private-release.py` 对 `headless-app` 内 `.nano-release.json` 信任根与 `--base-url` 一致性核验。
- **`R1-R2`**: `accepted` — 已采纳并在 `design.md` §现状分析、§关键决策 #4 与 M1 纳入 `apps/node/src/cli.ts` 对旧在线 Unix 节点重跑离线 `install.sh` 的平滑跨形态切换。
- **`R1-R3`**: `accepted` — 已采纳并在 `design.md` §接口与数据流 §2 纳入 `node-updates.ts` 复用 `resolveInstallOriginAndOpts` 生成 `install_command`。


## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (Antigravity subagent `417b6bb4-2a1a-4443-a6ee-7638aead4d6c`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订针对 Round 1 全部 3 CRITICAL / 4 WARNING / 3 Recommendations 进行有界设计收口（含新增 `ParseReleaseManifestOptions.requireTrustedReleaseBase`、`install.sh` Stage 1 子块解析与 `fetch_strict`、`apps/node/src/{release,update-worker,cli}.ts`、`packaging/desktop/layout.mjs`、Web 按 OS 过滤、Runbook 隔离及两份 delta-spec 补全），无需求变更或核心架构重构；采用 `delta` 模式逐项核验全部历史问题闭环及新增修订的波及面，未受影响部分沿用 Round 1 核验结论。
- **started_at**: `2026-12-26T15:22:34+09:00`
- **completed_at**: `2026-12-26T15:23:28+09:00`
- **duration**: `54s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

---

### Coverage 与证据

- **本轮变化与波及面核验**：
  - **私有源不可回退公网契约**：已核实 `design.md` §关键决策 #1、§接口与数据流 §1/§2/§4 中 `ParseReleaseManifestOptions.requireTrustedReleaseBase?: boolean` 的接入边界——IM 配置 `IM_RELEASE_BASE_URL` 时自动开启，`/install/candidates/:id/:manifest` 禁用 `officialReleases` 并强制开启，`update-worker.ts` 对携带 `trusted_release_base_url` 的 `headless-*` 节点强制开启；对照 `apps/im-server/tests/onboarding.test.ts:310-335` 核实不影响现有 Desktop 私有源/官方源测试语义。
  - **`install.sh` 两阶段零 Node/Python 解析与协议守卫**：已核实 `design.md` §关键决策 #4 与 §风险与回退——`fetch_strict` 精确分离 `https://`（`--proto "=https" --proto-redir "=https" --location`）与明文 `http://`（仅允许私网下载时放行且强制 `--max-redirs 0`），Stage 1 先校验 `descriptor` SHA-256，再用纯 POSIX `awk` 按花括号嵌套深度定位并截取 `"runtime":{...}` 子块、校验 `RUNTIME_URL` 同 `MANIFEST_BASE` 前缀，并覆盖 `releases/<sha>/.ready` 与 `runtimes/<sha>/.ready` 缓存复用；Stage 2 由随包 Node 24 执行完整严格复验。
  - **节点装配、热更新、打包与跨形态接管**：已核实 `apps/node/src/release.ts:installedPackageManager`、`apps/node/src/update-worker.ts:prepareSplitArchiveUpdate`（Headless 固定 `resolve(oldVersionRoot, '../..')` + `releases/`、绝不读 `CREWDEN_DESKTOP_HOME`、校验宿主机 OS/Arch）、`apps/node/src/cli.ts` 跨形态重跑平滑切换（保留源码 checkout 拒绝与同平台走 `request_install` 的既有契约）、`packaging/desktop/layout.mjs` 经 `@nano/channels` 解析 `sharp`、`scripts/build-headless-archives.py` 覆盖全原生依赖并传 `include_im_assets=False`、`scripts/publish-private-release.py` 校验 `headless-app` 内 `.nano-release.json` 信任根及 `hasLocalReleaseManifest` 覆盖 4 个 `headless-*` 平台。
  - **Web / iOS 多端呈现**：已核实 `DesktopDualInstallPicker` 按选中 OS（`macos` -> `headless-darwin-*`、`linux` -> `headless-linux-*`）过滤并透传 `renderUnixHeadless(os)`、`NodeConnectGuide` 缺失 `install_command` 时启用 `getOnboarding`、`Windows` 轻量页签切回 Desktop 按钮判定条件，以及 `NodeUpdates.view` 复用 `resolveInstallOriginAndOpts`。
  - **Delta-spec 完整性程序化复核**：脚本比对 canonical spec 与两份 delta-spec：
    - `specs/im/agents-nodes.md`：`托管 IM 提供连续首次设置`（5/5 Scenario + 顶层段完整保留）、`IM 安装入口指定版本，程序包由独立发布源直接分发`（7/7 Scenario，保留 6 个既有 Scenario 并将 `私有 Desktop 完整发布` 合理泛化为覆盖 Desktop + 四平台 Headless 的 `私有源按平台独立发布、校验与下线`）、`电脑端更新由 owner 主动发起并显示真实结果`（4/4 Scenario + 顶层段完整保留）。
    - `specs/gateway/service-lifecycle.md`：`电脑端可在模型与助手为空时上线设置`（3/3 既有 Scenario + 顶层段完整保留 + 新增 1 个离线自包含首次安装 Scenario）、`受管电脑按一次明确授权安全切换固定版本`（3/3 Scenario 完整保留）。
  - **五端对齐矩阵与 Runbook 复核**：重跑 `scripts/docs_check.py:parse_platform_parity_matrix` 返回 `[]`（0 报错）；Runbook 已补充 `NANO_INSTALL_AUTOSTART=0`、最小 `bare-bin` PATH + 代理阻断外网方案、绑定确认方式及清理后 LaunchAgent 核验。
- **未受影响部分**：`retained_from: Round 1` — 整体架构分层、依赖红线、`pnpm-lock.yaml` 四平台原生依赖覆盖核实、原型边界判断、审查编组与关键旅程录屏计划在 Round 1 已验证通过且本轮未发生破坏性变动。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 两份 delta-spec 恢复全部顶层约束与既有 Scenario | 程序化对照 `docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/service-lifecycle.md`：5 个 `MODIFIED Requirements` 均完整保留顶层约束及全部 16 个仍适用既有 Scenario，无误删回退。 | `closed` |
| `R1-C2` | `accepted` — 新增 `requireTrustedReleaseBase` 封堵私有源回退 GitHub | 核实 `design.md` §关键决策 #1、§接口与数据流 §1/§2/§4：私有源 IM 读取、`/install/candidates/:id/:manifest`（禁用 `officialReleases`）及携带 `trusted_release_base_url` 的 `headless-*` 节点更新校验均强制开启 `requireTrustedReleaseBase: true`，并纳入 M1 单测。 | `closed` |
| `R1-C3` | `accepted` — 重写 `install.sh` Stage 1 子块解析与 `fetch_strict` 守卫 | 核实 `design.md` §关键决策 #4 与 §风险与回退：已明确 `fetch_strict` 对 `http://` 强制 `--max-redirs 0`、`descriptor` 先验 SHA-256 后用 POSIX `awk` 花括号深度截取 `"runtime":{...}` 子块、同 `MANIFEST_BASE` 前缀校验及 `.ready` 缓存复用。 | `closed` |
| `R1-W1` | `accepted` — 补齐 `release.ts:installedPackageManager` 与锁定 `pnpm` 打包 | 核实 `design.md` §现状分析、§可复用能力、§关键决策 #3、§接口与数据流 §4 与 M1：随 `headless-runtime` 打入 `pnpm@11.7.0`，并将 `isHeadlessUnixPlatform` 纳入 `resolve(root, 'runtime')` 分支及单测。 | `closed` |
| `R1-W2` | `accepted` — 补齐四处真实装配细节 | 核实 `design.md` §现状分析、§可复用能力、§关键决策 #3、§接口与数据流 §2/§4：`layout.mjs` 经 `@nano/channels` 解析 `sharp`；`prepareSplitArchiveUpdate` 隔离 `CREWDEN_DESKTOP_HOME` 并校验宿主机 OS/Arch；`build-headless-archives.py` 校验全部跨平台原生包并排除 IM 资产；`hasLocalReleaseManifest` 覆盖 4 个 `headless-*` 平台。 | `closed` |
| `R1-W3` | `accepted` — 补齐 Web 按 OS 过滤、恢复抽屉与 Windows 切换判据 | 核实 `design.md` §关键决策 #6 与 M1：`DesktopDualInstallPicker` 按选中 OS 过滤并透传 `renderUnixHeadless(os)`；`NodeConnectGuide` 缺 `install_command` 时拉取结构化原因；明确 Windows 轻量页签一键切回 Desktop 的精确判定条件。 | `closed` |
| `R1-W4` | `accepted` — Runbook 补充 `NANO_INSTALL_AUTOSTART=0` 与绑定/清理说明 | 核实 `design.md` §Runbook for Reviewer 与 M1：已补充 `NANO_INSTALL_AUTOSTART=0`、最小 `bare-bin` PATH 与断外网代理方案、绑定确认方式及清理后 LaunchAgent 核验。 | `closed` |
| `R1-R1` | `accepted` — `publish-private-release.py` 核验 `headless-app` 内 `.nano-release.json` | 核实 `design.md` §关键决策 #5、§接口与数据流 §3 与 M1 已纳入流式读取校验。 | `closed` |
| `R1-R2` | `accepted` — `cli.ts` 处理旧在线 Unix 节点重跑离线 `install.sh` 跨形态切换 | 核实 `design.md` §现状分析、§关键决策 #4 与 M1 已纳入且不影响源码 checkout 拒绝与同平台更新语义。 | `closed` |
| `R1-R3` | `accepted` — `node-updates.ts` 复用 `resolveInstallOriginAndOpts` | 核实 `design.md` §接口与数据流 §2 已纳入，消除 Solo 次节点恢复命令拿到 `127.0.0.1` 的隐患。 | `closed` |

---

### Issues

无。

---

### Recommendations

无。
