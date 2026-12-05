# perf-879 Design Review

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `performance-review` design mode)
- **target**: `docs/changes/perf-879-ci-path-filtering/design.md`（对齐 `motivation.md` v1，含 `M1-ci-path-filtering/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，须完整核验现状断言、跨目录真实源码/测试依赖图、CI 运行时环境、性能收益口径与不变量、`no spec delta`、五端对齐矩阵、审查安排与 Milestone 退出标准。
- **started_at**: `2026-12-06T03:10:42+09:00`
- **completed_at**: `2026-12-06T03:17:35+09:00`
- **duration**: `6m 53s`

### Verdict

- **Verdict**: **Issues Found**
- **CRITICAL**: 5
- **WARNING**: 2
- **Recommendations**: 2

---

### Coverage 与证据

#### 1. 现状断言与既有约束核验
- `.github/workflows/ci.yml`（223 行）：核实 5 组 job（`archive`、`ios`×2、`backend`×2、`desktop-contracts`×2、`frontend`）、无 `concurrency`、`pnpm/action-setup@v4` 位于 `actions/setup-node@v4` 之后、无 `pnpm` store 缓存、`backend` 包含 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`、以及 `desktop-contracts` 的 Windows `pnpm_config_package_import_method: copy`——与 `design.md` 现状基本一致。
- `tests/contract/test_change_skill_archive_contract.py:125-141`：核实严格锁定 `jobs.archive`（无 `needs`、`if == "github.event_name == 'pull_request'"`、`check_change_unit_archived.py` 步骤与 env）；方案不改动 `jobs.archive` 符合既有契约。
- `docs/changes/perf-879-ci-path-filtering/M1-ci-path-filtering/.gitkeep`：核实存在。
- `./scripts/docs-check`：在当前 worktree 实跑通过（244 篇文档、75 条必达路由）。
- **发现的重大现状漏判**：
  1. `pytest -m "not e2e"` 并非纯 Python 套件，其中 3 个契约测试强依赖 `node` + `pnpm install --frozen-lockfile`，且 `check_platform_parity.py` 与 `test_test_naming_and_size_contract.py` 强依赖 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`（见 `R1-C1`）。
  2. `pnpm inventory:contracts`、`pnpm check:client-contracts`、`pnpm check:ios-runtime` 属于**全仓跨端静态契约门禁**，扫描范围覆盖 `src/IM/frontend/src/**`、`apps/desktop/src/**`、`src/IM/ios/NanoIM/**`、`packaging/**`、`scripts/**`（含 `.py`/`.sh`/`.ps1`），而非仅限 TS 后端目录（见 `R1-C2`）。
  3. 实地遍历源码与测试发现 5 类跨目录真实测试依赖未纳入 `design.md` 路径分类表（见 `R1-C3`），且 iOS 实际 `INFOPLIST_FILE` 为 `Config/Debug.plist` 与 `Config/Release.plist` 而非 `Info.plist`（见 `R1-C4`）。
  4. `backend-tests` 依赖 `npm --prefix src/IM/frontend ci`（`zustand` 仅安装于 `src/IM/frontend/node_modules`）与 `pyyaml`（`evaluation-worker-wire.test.ts` 导入 `evals/dolphinbench/run.py`），在拆分 `backend-tests` 时被遗漏（见 `R1-C5`）。

#### 2. 架构与职责边界判断
- **核心架构判断**：将独立纯标准库分流脚本 `scripts/ci_change_scope.py` 作为单一事实源、配合 fail-safe 未知路径兜底和主干 `push`/`merge_group` 全量跑、拆分 `ios-test`/`ios-archive`、增加 PR 级 `concurrency`、调整 `pnpm/action-setup` 与 `setup-node` 顺序，整体方向合理且职责边界清晰。
- **需要修正的架构耦合**：
  1. **静态全仓契约门禁（`backend-checks`）与重型 `backend-tests`（4 分片 vitest）不应共用同一个 `backend` 触发开关**。前者耗时仅 ~1.5–2 分钟、扫描全仓生产源码（含 Web/Desktop/iOS/Packaging/Scripts），后者耗时更重且仅运行 `vitest.config.ts` 声明的测试集。将两者解耦为独立开关（例如 `repo_contracts` / `backend_checks` 与 `backend_tests`），才能同时满足“全仓零弱化”与“单端 PR 极速反馈”（Web/Desktop/iOS PR 并行跑 ~1.5m `backend-checks` 不增加端到端墙钟，且不陪跑 4 分片 `backend-tests`）。
  2. **`tooling` 与 `backend-checks` 对 3 个 Node/pnpm 依赖型 Python 契约测试的职责切分必须明确**：避免在 `tooling` 中陷入“既号称仅装 Python 又运行依赖 `node_modules`/`pnpm` 的测试”的自相矛盾。

#### 3. 用户约束与不变量核验
- 用户硬约束“**绝不弱化 CI 作用，只消除纯浪费**”：当前方案因 `R1-C2`、`R1-C3`、`R1-C4` 存在明确的门禁静默跳过，**尚未达标**，需修齐后方可进入实施。
- 用户决策“iOS archive 方案 A”：主干 `push`/`merge_group` 必跑、PR 仅在工程/打包配置/公共基础设施变更时跑，意图正确；但 `src/IM/ios/**/Info.plist` 路径写错导致真实 `Config/Release.plist` 漏触发（见 `R1-C4`）。
- Windows `pnpm_config_package_import_method: copy`：与 `actions/setup-node@v4` `cache: pnpm` 兼容（`cache: pnpm` 缓存 pnpm store，而 `package_import_method` 控制 store → `node_modules` 的导入方式，不破坏缓存语义），`desktop-contracts` 保留该环境变量无冲突。

#### 4. Performance Review（设计模式）
- **基线与指标口径**：`motivation.md:25-35` 基于最近 6 次真实 CI run 给出基线，正确区分了**端到端墙钟时间**（平均 12.8m / 最长 16.1m，由关键路径 `iOS test` 决定）与**聚合机时**（53.5m，其中 macOS 24.8m），**没有**把并行 job 时长错误相加冒充墙钟时间。
- **不变量核查**：`R1-C2`、`R1-C3`、`R1-C4` 表明当前设计在部分场景下通过错误跳过真实受影响检查（全仓契约、跨端 wire test、Release plist archive）制造了伪加速，违反 performance-review “不能通过减少必要工作来制造加速”的不变量。
- **候选估算与测量边界缺口**（见 `R1-W1`、`R1-W2`）：
  1. `design.md` 中 `backend-tests` 的单分片预期（L49/L87 `~3–3.5m` vs L88 `~4–5m`）前后不一致，且漏算了 `changes` 8s 串行等待、必需的 `npm --prefix src/IM/frontend ci`（~25s）与 runner setup/build 固定开销；机时增耗估算（L89 `~50s`）仅计入 2 次 `pnpm build`，低估了新增 2 个 shard 的总固定开销。
  2. `design.md:140, 166` 诚实指出了本 PR 自身触发全量跑、单端跳过收益需由契约测试 + 后续业务 PR 验证，但未明确远端实测时需区分**冷缓存首跑 vs 热缓存二跑**，且 `npm` 缓存策略留有未收口分支（`R1-W2`）。

#### 5. Delta-Spec、五端对齐矩阵、审查安排与 Milestone
- **Delta-Spec (`no spec delta`)**：核实合理。本变更仅调整 GitHub Actions CI 工作流与路径分流脚本，不改变 IM / Gateway / Desktop / iOS 产品运行契约。
- **五端对齐矩阵**：经 `scripts/docs_check.py::parse_platform_parity_matrix` 实跑校验返回 0 问题；5 个平台均为 `platform-exempt`，理由成立（但其中声称“覆盖全部真实依赖”的前提需随 `R1-C2`/`R1-C3`/`R1-C4` 修复一并兑现）。
- **审查安排与 Milestone (`M1-ci-path-filtering`)**：单 milestone 结构、无并行冲突、覆盖 `change-code-review` + `performance-review` 编组方向正确；待修复上述 CRITICAL/WARNING 后，M1 退出标准需同步补充解耦后的开关校验（含 `backend-checks` 覆盖全仓生产源码、`tooling` `fetch-depth: 0` + `NANO_TEST_BASE_REF`、`Config/Release.plist`、`backend-tests` 依赖完整性与冷/热缓存观测口径）。

---

### 历史问题闭环

Round 1 首次审查，无历史问题（N/A）。

---

### Issues

#### `R1-C1` [CRITICAL] `tooling` job 仅装 Python 且遗漏 `fetch-depth: 0` / `NANO_TEST_BASE_REF`，实施后将在每次运行必然失败
- **位置**: `design.md` 「架构总览」（L45）、「关键决策 2.1」（L85）
- **证据**:
  1. `design.md:85` 规定 `tooling` “仅安装 Python 3.12 + `pip` cache，依次执行 `./scripts/docs-check`、`check_platform_parity.py`（仅 PR）、`pytest -m "not e2e" -q`、`ruff check .`、`ruff format --check .`”。
  2. 实查 `pytest -m "not e2e" -q` 中有 3 个契约测试硬依赖 `node` + `pnpm install --frozen-lockfile`：
     - `tests/contract/test_runtime_dependency_contract.py:29, 241-243, 261` 执行 `node materialize-fork.mjs` 并断言 `packages/*/node_modules/<provider>/package.json` 存在（缺失直接失败：`"Run pnpm install before architecture checks"`）；
     - `tests/contract/test_trajectory_fork_materialization.py:19, 35-36` 执行 `node materialize-fork.mjs` 并 symlink `packages/trajectory-ui/node_modules`；
     - `tests/contract/test_client_contract_parity.py:116` 执行 `pnpm exec tsx scripts/generate-client-contracts.ts --check`。
  3. 实查 `scripts/check_platform_parity.py:218`（`git diff --name-only <base>...HEAD`）与 `tests/contract/test_test_naming_and_size_contract.py:34-65`（`git diff --name-only --diff-filter=A <NANO_TEST_BASE_REF>...HEAD`）均强依赖完整 Git 历史与基线 ref；原 `ci.yml:65-68, 121` 在 `backend` 中配置了 `fetch-depth: 0` 和 `NANO_TEST_BASE_REF`，而 `design.md:85` 拆出 `tooling` 时均未写明（`design.md:62` 仅给 `changes` 写了 `fetch-depth: 0`）。
- **未修后果**: 按设计落地后，`tooling` 在所有 PR（包括纯文档 PR）与主干 `push` 上都会 100% 失败，直接阻塞交付或迫使 worker 偏离设计自行改架构。
- **修订方向**: 为 `tooling` 显式补齐 `fetch-depth: 0` 与原 `ci.yml:121` 的 `NANO_TEST_BASE_REF` 表达式；同时明确上述 3 个依赖 Node/pnpm 的契约测试的运行归属（推荐：纯 Python `tooling` 通过显式 deselect 或 marker 排除这 3 个 Node/pnpm 契约测试，改由已执行 `pnpm install` 的 `backend-checks` 运行，保证纯文档 PR 真正保持 ~45s 极速且零漏测；或在 `tooling` 中明确引入带 `cache: pnpm` 的 `pnpm install --frozen-lockfile` 并更新对应耗时目标）。

#### `R1-C2` [CRITICAL] 全仓静态契约检查（`inventory:contracts` / `check:client-contracts` / `check:ios-runtime`）被绑在 `backend` 开关下，单端 PR 会静默跳过全仓契约保护
- **位置**: `design.md` 「架构总览」（L48）、「关键决策 1.4」（L72-78）、「关键决策 2.2」（L86）
- **证据**:
  1. `scripts/contract-inventory/index.ts:26-35` 扫描全仓非测试生产源码（`.ts/.tsx/.js/.mjs/.cjs/.swift/.rs/.cs/.iss/.py/.sh/.bash/.ps1`），实际保护对象覆盖：
     - `src/IM/frontend/src/**`（`http-boundary.ts` 裸 fetch 检测、`transport-owners.ts` WebSocket/host-bridge 归属、`desktop-local.ts`、`window-bridge.ts`、`http-query.ts`、`external.ts`）；
     - `apps/desktop/src/**`（`desktop-http.ts` Axum 路由对账、`native.ts` Rust query/IPC/bridge、`transport-owners.ts`）；
     - `src/IM/ios/NanoIM/**/*.swift`（`native.ts` Swift HTTP/query/WKBridge/WebSocket、`transport-owners.ts`）；
     - `packaging/windows-host/GatewayHost.cs`、`packaging/desktop/windows/DesktopGatewayHost.cs`、`packaging/desktop/windows/CrewdenDesktop.iss`（`windows-host.ts`）；
     - `scripts/publish-desktop-release.py`、`scripts/build-desktop-archives.py`、`scripts/prod_tunnel.py`、`scripts/proactivity_evidence.py`、`scripts/build-desktop-windows.ps1` 与非 e2e `scripts/*.sh`（`external.ts:15-18, 238`、`transport-owners.ts:17`、`native.ts:247-316`）。
  2. `scripts/generate-client-contracts.ts:83-86, 294-300`（`pnpm check:client-contracts`）读取全部 `src/IM/ios/NanoIM/**/*.swift`，并校验 `GeneratedContracts.swift`、`NativeHTTPValidation.js`、`apps/desktop/src/generated_contracts.rs`、`packaging/desktop/windows/WindowsHostArgs.generated.iss`、`packaging/windows-host/WindowsHostContract.generated.cs`；`scripts/generate-desktop-http.ts:225-226` 校验 `generated_desktop_http.rs`、`generated_desktop_local.rs`、`GeneratedWKBridge.swift`。
  3. `scripts/generate-ios-interactive.ts:7, 20`（`pnpm check:ios-runtime`）校验 `src/IM/ios/NanoIM/Resources/InteractiveRuntime.js` 与 `InteractiveRuntime-LICENSE.txt`。
  4. 当前 `design.md` 将 `backend-checks` 与 `backend-tests` 绑定到同一个 `backend` 开关，而修改 `src/IM/frontend/src/**`、`apps/desktop/**`、`src/IM/ios/NanoIM/**`、`packaging/desktop/**`、`packaging/windows-host/**`、`scripts/**/*.py`、`scripts/*.sh` 均不触发 `backend`。
- **未修后果**: 单端 Web / Desktop / iOS / Packaging / Release 脚本 PR 绕过 HTTP/WS 封装、漏重新生成 Swift/Rust/C# 契约文件或手改生成产物时，PR CI 将静默跳过校验并误报全绿，直接违背用户“绝不能弱化 CI 作用”的红线。
- **修订方向**: 将 `backend-checks`（全仓静态构建/类型/契约检查）的触发开关与 4 分片 `backend-tests` 解耦（例如新增独立输出 `backend_checks` 或 `repo_contracts`），使上述所有被 `inventory:contracts`、`check:client-contracts`、`check:ios-runtime` 扫描的生产源码路径变更都触发 `backend-checks`（~1.5–2m，与 Web/Desktop/iOS 并行执行不增加端到端墙钟），同时无需触发 4 分片 `backend-tests`。

#### `R1-C3` [CRITICAL] 路径依赖图遗漏 5 处已实证的跨目录真实测试消费关系，会静默跳过受影响的回归测试
- **位置**: `design.md` 「现状分析 — 可复用能力」（L23-30）、「关键决策 1.4」（L72-77）
- **证据**:
  1. **`backend-tests` 遗漏 `src/IM/frontend/src/features/**` 客户端联调模块**：
     - `apps/im-server/tests/settings-http-contract.test.ts:10-12` 导入 `src/IM/frontend/src/features/auth/{auth-store,auth-fetch}.js` 与 `src/IM/frontend/src/features/settings/im-settings-api.js`；
     - `apps/im-server/tests/identity-http-contract.test.ts:9` 导入 `src/IM/frontend/src/features/auth/auth-api.js`；
     - `apps/im-server/tests/control-http-contract.test.ts:9-10` 导入 `src/IM/frontend/src/features/auth/auth-store.js` 与 `src/IM/frontend/src/features/settings/agents/im-agent-config-api.js`；
     - `apps/im-server/tests/e2e/trajectory.test.ts:4` 导入 `src/IM/frontend/src/features/settings/agents/trajectory-frame-port.js`（及上述模块的传递依赖，如 `auth-session.ts`、`http-error.ts`、`page-bootstrap.ts`、`background-read.ts`、`cached-profile.ts`、`features/chat/chat-list-cache.ts`）。
  2. **`backend-tests` 遗漏 `apps/desktop/**`**：
     - `vitest.config.ts:4` 的 `include` 包含 `"apps/**/*.test.ts"`，覆盖 `apps/desktop/tests/http-contracts.test.ts`（读 `apps/desktop/src/generated_desktop_http.rs` 与 `host_server.rs`）和 `apps/desktop/tests/im-proxy-budget.test.ts`（读 `apps/desktop/src/host_server.rs:WINDOWS_INSPECTION_RPC_SECS`）；这些测试只在 `backend-tests` 运行，`cargo test` 不跑。
  3. **`backend-tests` 遗漏 `packaging/`、`config/e2e/gateway.yaml` 与 `scripts/migrate_model_delivery_receipts.py`**：
     - `apps/im-server/tests/windows-host-inventory.test.ts:10` 直接读取 `packaging/windows-host/GatewayHost.cs`、`packaging/desktop/windows/DesktopGatewayHost.cs`、`packaging/desktop/windows/CrewdenDesktop.iss`；
     - `apps/node/tests/configuration.test.ts:169` 直接读取并验证 `config/e2e/gateway.yaml`，但 `design.md:72` 将 `config/**` 归入了“纯文档/元数据（不触发 5 个重型端）”；
     - `packages/personal-assistant/tests/inbox.test.ts:371` 与 `packages/personal-assistant/tests/global-work-recovery.test.ts:293` 直接执行 `python3 scripts/migrate_model_delivery_receipts.py`，但 `design.md:73` 将 `scripts/**/*.py` 归入了“不触发重型端”。
  4. **`desktop` 遗漏 `src/IM/frontend/src/features/auth/**` 及其传递依赖**：
     - `apps/desktop/tests/local-wire-fixture.mjs:61-62, 115` 在 Vite 中实际加载执行 `src/IM/frontend/src/desktop/desktop-api.ts`、`src/IM/frontend/src/features/auth/auth-store.ts`、`src/IM/frontend/src/features/auth/auth-fetch.ts`（传递依赖 `features/auth/**`、`features/chat/chat-list-cache.ts` 与 `src/IM/frontend/tsconfig*.json`），但 `design.md:76` 仅列了 `src/IM/frontend/src/desktop/**`。
  5. **`ios_test` 遗漏 `src/IM/frontend/src/features/chat/interactive/renderer-library.ts`**：
     - `src/IM/frontend/src/ios-interactive/main.tsx:8` 直接 `import { interactiveLibrary } from '../features/chat/interactive/renderer-library'`，该模块由 `vite.ios.config.ts` 打入 iOS WKWebView 产物；`design.md:77` 仅列了 `src/IM/frontend/src/ios-interactive/**` 与 `open-intelligent-ui/**`。
- **未修后果**: 改动上述任一真实被测模块破坏跨端 wire contract、配置解析、迁移逻辑或 iOS 交互卡动作时，对应测试在 PR 阶段被静默跳过，造成回归漏网。
- **修订方向**: 将以上 5 组真实源码/测试消费路径全部补入 `design.md` 关键决策 1 的精确依赖映射（`config/**` 不得归入纯文档/元数据，`scripts/**/*.py` 需拆分受测/受库存扫描脚本与纯本地工具脚本，或直接将非测试 `scripts/` 生产脚本纳入 `backend_checks` 并将 `scripts/migrate_model_delivery_receipts.py` 纳入 `backend_tests`），并在 `test_ci_change_scope_contract.py` 锁死每条断言。

#### `R1-C4` [CRITICAL] `ios_archive` 触发规则写成不存在的 `src/IM/ios/**/Info.plist`，漏掉真实 Release plist
- **位置**: `design.md` 「关键决策 1.4」（L78）
- **证据**:
  - `src/IM/ios/NanoIM.xcodeproj/project.pbxproj` 声明 `"INFOPLIST_FILE" = "Config/Debug.plist"` 与 `"INFOPLIST_FILE" = "Config/Release.plist"`；仓库中 `src/IM/ios/` 下不存在任何名为 `Info.plist` 的文件。
  - `design.md:78` 的规则 `src/IM/ios/**/Info.plist` 匹配为空集。
- **未修后果**: PR 修改 `src/IM/ios/Config/Release.plist`（实际打包进 Release IPA 的 Info.plist）时，按方案 A 本应触发 `iOS archive`，实际却会被跳过。
- **修订方向**: 将规则修正为 `src/IM/ios/Config/**`（或 `src/IM/ios/**/*.plist`），并在契约测试中用真实路径 `src/IM/ios/Config/Release.plist` 与 `src/IM/ios/Config/Debug.plist` 覆盖断言。

#### `R1-C5` [CRITICAL] `backend-tests` 运行环境设计遗漏必需依赖（`npm --prefix src/IM/frontend ci` 与 `pyyaml`），将导致 vitest 失败或隐式依赖系统包
- **位置**: `design.md` 「架构总览」（L49）、「关键决策 2.2 & 2.3」（L86-87）
- **证据**:
  1. 原 `ci.yml:99-100` 显式执行 `Install Web dependencies for client to IM wire tests: npm --prefix src/IM/frontend ci`。实查 `apps/im-server/tests/settings-http-contract.test.ts:10` 与 `control-http-contract.test.ts:9` 导入 `src/IM/frontend/src/features/auth/auth-store.js`，后者 `import { create } from "zustand"`，而 `zustand`（v5）仅声明在 `src/IM/frontend/package.json:40`（不在根 `package.json`）。但 `design.md:86-87` 拆分 `backend-checks` 与 `backend-tests` 时均未列出 `npm --prefix src/IM/frontend ci`（仅在 L74 括号中笼统提及 `backend` 需要它）。
  2. `design.md:87` 声称 `backend-tests` “不再背负静态检查与 Python 安装”，但实查 `packages/dsh-integration/tests/evaluation-worker-wire.test.ts:31` 在 vitest 中执行 `python3` 导入 `evals/dolphinbench/run.py`，后者第 28 行顶层 `import yaml`（`pyyaml` 声明在 `pyproject.toml:9`）。完全移除 Python 依赖安装会使该测试退化为盲赌 `ubuntu-24.04` 系统 Python 预装 `python3-yaml`。
- **未修后果**: 缺 `npm --prefix src/IM/frontend ci` 会使 `backend-tests` 必定在 `settings-http-contract.test.ts` / `control-http-contract.test.ts` 失败；缺声明式 `pyyaml` 供给会让 `evaluation-worker-wire.test.ts` 依赖未声明的 runner 镜像巧合；同时未明确 `backend-checks` 是否需要 `npm --prefix src/IM/frontend ci`。
- **修订方向**: 在 `design.md` 关键决策 2 中明确给出 `backend-checks` 与 `backend-tests` 各自的依赖清单：`backend-tests` 必含 `npm --prefix src/IM/frontend ci` 以及 `pyyaml` 的确定性供给（例如轻量 `setup-python` + `pip` cache 仅安装 `pyyaml` 或 `pip install -e .`，不装 `dev` 工具）；核实并写明 `backend-checks`（`inventory:contracts` 扫描 `src/IM/frontend/src/**`）是否需要 `npm --prefix src/IM/frontend ci`。

#### `R1-W1` [WARNING] `backend-tests` 预期耗时、机时成本估算存在内部矛盾且未明确冷/热缓存验收口径（Performance Review）
- **位置**: `design.md` 「架构总览」（L49）、「关键决策 2.3」（L87-89）、「本次审查安排」（L140）、「Runbook for Reviewer」（L166）
- **证据**:
  - `motivation.md:30-31` 基线显示 2 分片 `vitest` 净耗时合计 `389s + 434s = 823s`，其中 `backend (2/2)` 另有 `598 - 434 = 164s` 为 checkout / 安装 / `pnpm build`。
  - 4 分片理想均衡时仅 `vitest` 净耗时约 `823 / 4 = 206s`（3.4m），叠加 `changes` 串行等待（~8s）+ runner 启动 + checkout + `pnpm install`（热缓存 ~15s）+ `npm --prefix src/IM/frontend ci`（~25s）+ `pnpm build`（~25-30s），单 shard 端到端墙钟约为 **~4.5–5.0 分钟**（未计文件级分片偏斜）。`design.md:49, 87` 标注 `~3–3.5 分钟/shard` 与 `design.md:88` 标注 `~4–5 分钟` 互相矛盾。
  - `design.md:89` 称新增 2 个 shard “总多耗 ~50s Ubuntu 1x 廉价机时”仅算了 2×`pnpm build`，遗漏了新增 2 个 shard 重复执行的 checkout / `pnpm install` / `npm ci` / vitest 启动等固定开销（合计约多耗 ~2.5–3.5 分钟 Ubuntu 1x 机时，仍显著低于节省的 macOS/无关端机时，但口径应准确）。
  - `design.md:140, 166` 未明确远端 Actions 实测需区分**首次冷缓存 run**与**第二次热缓存 run**的对比口径。
- **未修后果**: 实施后用 `~3–3.5m/shard` 核对真实 Actions 数据会造成预期落差，且直接拿冷缓存首跑数据对比会误判真实稳态加速收益。
- **修订方向**: 统一 `design.md` 架构图、关键决策 2 与风险段中的墙钟及机时估算（区分 vitest 净耗时与整 job 墙钟，计入 `changes` + `npm ci` + `pnpm build` + 分片偏斜），并在审查安排 / Runbook 中写明冷/热缓存观测口径。

#### `R1-W2` [WARNING] 关键决策 3 中 `setup-node` 单缓存槽与 `npm` 缓存策略未收口
- **位置**: `design.md` 「关键决策 3.2」（L99）
- **证据**:
  - `design.md:99` 写明“在除 `frontend`（已有 `cache: npm`）外的 job 上为 `setup-node` 开启 `cache: pnpm`（以及在 `ios` 上通过 `actions/cache` 或保持 npm 缓存一致，避免缓存键冲突）”。
  - `actions/setup-node@v4` 仅支持单一 `cache` 参数，而 `frontend`、`backend-tests`、`desktop-contracts`、`ios-test`、`ios-archive` 均同时执行 `pnpm install --frozen-lockfile` 与 `npm --prefix src/IM/frontend ci`；“通过 `actions/cache` 或保持 npm 缓存一致”属于尚未收口的设计分支，且遗漏了 `frontend` 的 `pnpm` store 缓存决策。
- **未修后果**: 下游 worker 需临场决定缓存方案，容易造成各 job 缓存配置不统一、键冲突或 `frontend`/`ios` 仍每次冷拉依赖。
- **修订方向**: 明确每个 Node job 的确定缓存策略（例如：同时跑 pnpm 和 npm 的 job 统一由 `setup-node` 承担 `cache: pnpm`，并对 `~/.npm` 或 `src/IM/frontend` 配一条统一 key 的 `actions/cache@v4`，或明确写定哪些 job 只缓哪一层），消除“或”字句。

---

### Recommendations

- **`R1-R1`**: `tests/integration/test_*.py` 均由常驻 `tooling`（`pytest -m "not e2e"`）执行，而当前 `design.md:73` 未将其纳入纯 Python 分类（触发全量兜底）。若希望只改 Python 集成测试的 PR 同样快速反馈，可将 `tests/integration/**/*.py` 纳入纯 Python 分类，同时将 `tests/integration/windows-worker-launch.test.mjs` 单独保留在 `desktop` 或全量触发中。
- **`R1-R2`**: 建议在 `tests/contract/test_ci_change_scope_contract.py` 中增加一条动态源码自检测试：解析 `apps/im-server/tests/*.test.ts`、`apps/desktop/tests/local-wire-fixture.mjs`、`src/IM/frontend/src/ios-interactive/**` 等真实跨包入口中的相对路径 import，自动断言每个被引用的跨目录文件都能通过 `scripts/ci_change_scope.py` 命中对应 CI 开关，防止未来新增跨包测试时路径表再次漂移。

### Author Resolutions

- **`R1-C1` [Accepted & Fixed]**：已核实 3 个契约测试强依赖 Node/pnpm 且 `check_platform_parity.py` / `test_test_naming_and_size_contract.py` 强依赖 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`。已修订 `design.md` Decision 2.1/2.2 与 `motivation.md`：`tooling` 显式配置 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`，通过 `--ignore` 排除这 3 个 Node/pnpm 契约测试以保持纯 Python ~45–60s 极速；这 3 个契约测试移交已安装 `pnpm` 的 `backend-checks` 运行，且改动这 3 个测试文件会触发 `repo_contracts`。
- **`R1-C2` [Accepted & Fixed]**：已将全仓静态契约检查（`backend-checks`）与 4 分片 `backend-tests` 解耦为两个独立开关（`repo_contracts` vs `backend_tests`），使所有被 `inventory:contracts`、`check:client-contracts`、`check:ios-runtime` 扫描的生产源码路径（含 `src/IM/frontend/src/**`、`apps/desktop/**`、`src/IM/ios/**`、`packaging/**`、非白名单 `scripts/**`）均并行触发 `backend-checks`（~1.5–2.5m，不增加端到端墙钟）而不必陪跑 4 分片 `backend-tests`。
- **`R1-C3` [Accepted & Fixed]**：已将全部 5 处实证跨目录依赖补入 `design.md` 现状分析与 Decision 1.6：`backend_tests` 纳入 `apps/desktop/**`、`packaging/windows-host/**`、`packaging/desktop/windows/**`、`config/**`（不再归为纯文档）、`scripts/migrate_model_delivery_receipts.py`、`src/IM/frontend/src/features/{auth,settings}/**`、`chat-list-cache.ts`、`src/IM/frontend/src/lib/**`；`desktop` 纳入 `features/auth/**`、`chat-list-cache.ts`、`src/IM/frontend/src/lib/**`、`src/IM/frontend/tsconfig*.json`；`ios_test` 纳入 `src/IM/frontend/src/features/chat/interactive/renderer-library.ts`。
- **`R1-C4` [Accepted & Fixed]**：已核实 `project.pbxproj` 使用 `Config/Debug.plist` 与 `Config/Release.plist`，已将 `ios_archive` 规则及 `motivation.md` 修正为 `src/IM/ios/Config/**` 与 `src/IM/ios/**/*.plist`，并在 M1 退出标准要求用真实路径 `Config/Release.plist` / `Config/Debug.plist` 断言。
- **`R1-C5` [Accepted & Fixed]**：已修订 `design.md` Decision 2.2/2.3：明确核实 `backend-checks` 无需 `npm --prefix src/IM/frontend ci`；明确为 `backend-tests` 补齐 `npm --prefix src/IM/frontend ci`（供给 `zustand`）以及 `setup-python` + `pip install -e .`（确定性供给 `pyyaml` 给 `evaluation-worker-wire.test.ts`）。
- **`R1-W1` [Accepted & Fixed]**：已统一 `design.md` 与 `motivation.md` 中的性能估算口径（区分 vitest 净耗时 ~3.4m/shard 与整 job 端到端墙钟 ~4.5–5.5m/shard，诚实计入新增 2 shard 的 ~2.5–3.5m Ubuntu 1x 固定机时增耗），并在审查安排与 Runbook 明确区分首次冷缓存 run 与稳态热缓存二跑观测口径。
- **`R1-W2` [Accepted & Fixed]**：已彻底收口 Decision 3.2 的确定缓存策略：所有 `pnpm` job 统一由 `setup-node` 承担 `cache: pnpm`（`pnpm/action-setup` 在前），所有跑 `npm --prefix src/IM/frontend ci` 的 job 统一通过 `npm_config_cache: ~/.npm` + `actions/cache@v4` 缓存 `~/.npm`，无未决分支。
- **`R1-R1` / `R1-R2` [Accepted]**：已将 `tests/integration/**/*.py` 纳入纯 Python 分类、`windows-worker-launch.test.mjs` 单独映射至 `desktop` + `repo_contracts`；并将动态源码跨目录 import 自检测试纳入 M1 退出标准与风险缓解。


---

## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `performance-review` design mode, same reviewer as Round 1)
- **target**: `docs/changes/perf-879-ci-path-filtering/design.md`（对齐 `motivation.md` v2）
- **review_mode**: `full`
- **mode_reason**: Round 1 修订实质改变了核心共享接口（`scripts/ci_change_scope.py` 由 5 开关扩展为 6 开关）、核心职责边界（`backend-checks` 解耦与 3 个契约测试在 `tooling`/`backend-checks` 间的重新切分）、`scripts/` 白名单策略以及 `M1-ci-path-filtering` 退出标准，按 reviewer 规范执行 `full` 复审（未变化部分引用 Round 1 证据）。
- **started_at**: `2026-12-06T03:22:06+09:00`
- **completed_at**: `2026-12-06T03:24:20+09:00`
- **duration**: `2m 14s`

### Verdict

- **Verdict**: **Issues Found**
- **CRITICAL**: 3
- **WARNING**: 1
- **Recommendations**: 0

---

### Coverage 与证据

- **未变化基线（`retained_from: Round 1`）**：`jobs.archive` 既有契约（`test_change_skill_archive_contract.py:125-141`）、`concurrency` 规则、Windows `pnpm_config_package_import_method: copy` 与 `cache: pnpm` 兼容性、`no spec delta` 判断、五端对齐矩阵结构（均无实质变更，沿用 Round 1 实查证据）。
- **本轮重点核验**：
  1. 核对 `design.md` v2 对 Round 1 全部 7 条 findings（`R1-C1`–`R1-C5`、`R1-W1`–`R1-W2`）及 2 条建议的闭环情况；
  2. 直接以脚本运行 `scripts/contract-inventory/index.ts:26-35`、`native.ts:306-308`、`typescript.ts:70` 的真实文件过滤规则，逐一校验 `design.md:85` 新增的 16 项 `scripts/` 白名单及 `src/IM/frontend/**` 覆盖范围；
  3. 直接以脚本递归追踪 `apps/im-server/tests/{settings,identity,control}-http-contract.test.ts`、`e2e/trajectory.test.ts`、`apps/desktop/tests/local-wire-fixture.mjs`、`src/IM/frontend/src/ios-interactive/main.tsx` 的完整**传递 import 闭包**；
  4. 核对 `tests/contract/test_client_contract_parity.py` 全部 8 个测试函数与 `design.md:101` `--ignore` 策略的交互；
  5. 核对 `design.md` v2 Performance Review 估算与冷/热缓存验收口径。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `tooling` 增加 `fetch-depth: 0`、`NANO_TEST_BASE_REF` 并排除 3 个 Node/pnpm 契约测试移交 `backend-checks` | `design.md:99-105` 已补齐 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`，原必败崩溃已消除；但 `--ignore=tests/contract/test_client_contract_parity.py` 误把该文件内另外 7 个纯 Python 测试一并排除，引入新回归，转由 `R2-C1` 跟踪 | `closed`（引入新问题 `R2-C1`） |
| `R1-C2` | 解耦 `repo_contracts`（`backend-checks`）与 `backend_tests` | 解耦架构成立，核心 Web/Desktop/iOS/Packaging 契约已恢复；但 `design.md:85` 新增的 `scripts/` 白名单中仍有 12 个文件实际被 `inventory:contracts` 扫描，且 `repo_contracts` 漏掉 `src/IM/frontend/scripts/**` 与 `vite*.config.ts`，转由 `R2-C2` 跟踪 | `still-open`（见 `R2-C2`） |
| `R1-C3` | 补齐 5 处跨目录测试依赖并纳入动态源码 import 自检 | `apps/desktop/**`、`packaging/`、`config/**`、`migrate_model_delivery_receipts.py`、`renderer-library.ts`、`features/{auth,settings}/**` 已补齐；但递归追踪前端真实传递 import 闭包发现仍漏掉 `desktop-context.ts`（`backend_tests`）、`chat-local-db.ts`、`i18n/**`（两者），且列了不存在的 `src/IM/frontend/src/lib/**`，转由 `R2-C3` 跟踪 | `still-open`（见 `R2-C3`） |
| `R1-C4` | `ios_archive` 改为 `src/IM/ios/Config/**` 与 `src/IM/ios/**/*.plist` | `design.md:22, 37, 92, 202` 与 `motivation.md:14, 21, 87` 均已同步修正为 `src/IM/ios/Config/**` + `*.plist`，M1 退出标准明确断言 `Config/Release.plist` 与 `Config/Debug.plist` | `closed` |
| `R1-C5` | `backend-tests` 补齐 `npm --prefix src/IM/frontend ci` 与 `pip install -e .`（`pyyaml`）；明确 `backend-checks` 无需 `npm ci` | `design.md:104, 108` 已清晰列出两者各自依赖清单，实查确认 `inventory:contracts` / `check:client-contracts` / `check:ios-runtime` 及 3 个 Node 契约测试均不消费前端 `node_modules` | `closed` |
| `R1-W1` | 统一 `backend-tests` 墙钟与机时增耗口径，并明确冷/热缓存观测边界 | `design.md:55, 110-113, 166, 194` 与 `motivation.md:52` 口径完全一致（vitest 净 ~3.4m/shard、端到端 ~4.5–5.5m/shard、新增 2 shard 约 ~2.5–3.5m Ubuntu 1x 开销、明确区分首次冷缓存与热缓存二跑） | `closed` |
| `R1-W2` | 统一 `setup-node` `cache: pnpm` + `actions/cache@v4` 缓存 `~/.npm` | 架构方向已统一，但 `design.md:125` 括号中仍残留“Windows 为 `~/AppData/Local/npm-cache`，或使用 `npm config get cache` / 统一 `path: ~/.npm`…”的未决“或”字句（与 L175 写法不一致），转由 `R2-W1` 收尾 | `still-open`（见 `R2-W1`） |

---

### Issues

#### `R2-C1` [CRITICAL] `tooling` 整文件 `--ignore=tests/contract/test_client_contract_parity.py` 导致 7 个纯 Python 契约测试在治理脚本 PR 中被跳过
- **位置**: `design.md` 「关键决策 1.5 & 2.1」（L84-85, L101）
- **证据**:
  - 实查 `tests/contract/test_client_contract_parity.py` 共包含 8 个测试函数，其中**仅有 1 个**（`test_generated_client_contracts_are_fresh_and_complete`，L113-133）调用 `pnpm exec tsx`；其余 7 个均为纯 Python 测试，其中包括 `test_platform_parity_gate_and_docs_matrix_validator`（L210-230，仓库中唯一在 pytest 中执行 `scripts/check_platform_parity.py --self-test` 与 `docs_check.parse_platform_parity_matrix` 的测试）。
  - 按 `design.md:85, 101`：修改 `scripts/check_platform_parity.py` 或 `scripts/docs_check.py` 不触发 `repo_contracts`（`backend-checks`），同时 `tooling` 使用 `--ignore=tests/contract/test_client_contract_parity.py` 跳过整个文件。
- **未修后果**: PR 修改 `scripts/check_platform_parity.py` 或 `scripts/docs_check.py` 时，`test_platform_parity_gate_and_docs_matrix_validator` 等 7 个纯 Python 契约测试将全部被跳过，直接弱化治理脚本的回归保护。
- **修订方向**: `tooling` 中仅 `--ignore` 两个完全依赖 Node/pnpm 的文件（`test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`），对 `test_client_contract_parity.py` 改为精准排除单个测试（`--deselect=tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`）；`backend-checks` 中则运行上述 2 个文件 + `tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`。

#### `R2-C2` [CRITICAL] `design.md:85` 声称“不受 `inventory:contracts` 扫描”的 `scripts/` 白名单中实际有 12 个文件会被扫描，且与 `design.md:88` 自相矛盾；`repo_contracts` 也漏掉 `src/IM/frontend/scripts/**` 与 `vite*.config.ts`
- **位置**: `design.md` 「关键决策 1.5 & 1.6」（L85, L87-88）
- **证据**:
  1. 在本 worktree 按 `scripts/contract-inventory/index.ts:26-35`、`native.ts:306-308`、`typescript.ts:70` 的真实源码过滤规则实跑全仓 `scripts/`（共 57 个候选文件）：
     - **`design.md:85` 白名单中被 `discoverNative` 实际扫描的 9 个文件**：`scripts/check_change_unit_archived.py`、`scripts/check_platform_parity.py`、`scripts/count-maintained-code.py`、`scripts/dev_host.py`、`scripts/docs_check.py`、`scripts/free-ports.sh`、`scripts/migrate_dreaming_protocol.py`、`scripts/migrate_role_memory.py`、`scripts/proactivity_im.py`；
     - **`design.md:85` 白名单中被 `discoverTypeScript` 实际扫描的 3 个文件**：`scripts/benchmarks/fallback-input-replay.ts`、`scripts/e2e-wechat-twin.mjs`、`scripts/fixtures/anthropic-test-wire.mjs`（其中 `scripts/fixtures/anthropic-test-wire.mjs` 还被 `evals/agent_coordination/provider.mjs:3` 直接 import）；
     - 真正被 `inventory:contracts` 跳过的文件仅有：`scripts/docs-check`（无扩展名）、`scripts/e2e*.sh`、`scripts/e2e*.py`、`scripts/fixtures/*.py`、`scripts/fixtures/README.md`、`scripts/verify_*_proactivity_24h.py`。
  2. `design.md:85` 将 `scripts/e2e*.mjs`、`scripts/fixtures/**`、`scripts/benchmarks/**` 归入“仅由 `tooling` 验收、不触发重型端”，与 `design.md:88` 将 `scripts/**/*.ts`、`scripts/**/*.mjs` 归入 `backend_tests` 直接自相矛盾。
  3. 同一脚本实跑显示 `src/IM/frontend/scripts/legacy-card-schema.ts`、`src/IM/frontend/vite.config.ts`、`src/IM/frontend/vite.ios.config.ts` 同样在 `inventory:contracts` 的 `discoverTypeScript` 扫描列表内，但 `design.md:87` `repo_contracts` 仅写了 `src/IM/frontend/src/**` + `package*.json` + `tsconfig*.json`，遗漏了这 3 个文件。
- **未修后果**: 在上述 12 个 `scripts/` 文件或 `src/IM/frontend/{scripts,vite*.config.ts}` 中引入违规 HTTP/socket/fetch 调用时，PR 阶段会跳过 `backend-checks`（`inventory:contracts`），合入主干后才炸红；同时 L85 与 L88 的自相矛盾会让实现者无所适从。
- **修订方向**:
  1. 将第 5 条 `scripts/` 白名单严格收窄为 `inventory:contracts` 真实跳过的集合（`scripts/docs-check`、`scripts/e2e*.sh`、`scripts/e2e*.py`、`scripts/fixtures/*.py`、`scripts/fixtures/README.md`、`scripts/verify_*_proactivity_24h.py`），其余 `scripts/**` 一律触发轻量并行的 `repo_contracts`（~1.5–2.5m，不触发 4 分片 `backend-tests`、Frontend、Desktop、iOS），同时消除 L85 与 L88 对 `.ts`/`.mjs` 的规则冲突；
  2. 将 `repo_contracts` 中的前端规则直接简化为 `src/IM/frontend/**`（与 `Frontend checks` ~4m 并行，不增加任何墙钟，同时覆盖 `scripts/` 与 `vite*.config.ts`）。

#### `R2-C3` [CRITICAL] `backend_tests` 与 `desktop` 的前端传递 import 闭包仍遗漏 3 处真实运行时依赖，且引用了不存在的 `src/IM/frontend/src/lib/**`
- **位置**: `design.md` 「现状分析 — 可复用能力」（L29, L35）、「关键决策 1.6」（L88, L90）
- **证据**:
  1. 实查 `ls src/IM/frontend/src`：目录下仅包含 `app`、`desktop`、`features`、`hooks`、`i18n`、`ios-interactive`、`realtime`、`styles`、`test`、`main.tsx`、`random-uuid.ts`，**根本不存在 `src/IM/frontend/src/lib/` 目录**（`design.md:29, 35, 88, 90` 均写了不存在的路径）。
  2. 递归追踪 `apps/im-server/tests/{settings,identity,control}-http-contract.test.ts`、`e2e/trajectory.test.ts` 与 `apps/desktop/tests/local-wire-fixture.mjs` 的真实前端传递 import 闭包，存在以下**真实运行时值导入**未被覆盖：
     - `src/IM/frontend/src/desktop/desktop-context.ts`（被 `features/auth/cached-profile.ts:2`、`auth-session.ts:2`、`chat-local-db.ts:1` 值导入）——**遗漏于 `backend_tests`（L88）**；
     - `src/IM/frontend/src/features/chat/chat-local-db.ts`（被 `features/chat/chat-list-cache.ts:2` 值导入）——**同时遗漏于 `backend_tests`（L88）与 `desktop`（L90）**；
     - `src/IM/frontend/src/i18n/**`（`index.ts`、`en.json`、`zh.json`，被 `features/auth/http-error.ts:2` 值导入）——**同时遗漏于 `backend_tests`（L88）与 `desktop`（L90）**；
     - 另有类型导入 `src/IM/frontend/src/features/chat/chat-types.ts`、`src/IM/frontend/src/features/chat/interactive/types.ts`、`src/IM/frontend/src/features/personal-agent/personal-agent-api.ts`（若动态 import 自检测试按静态 import 语句递归追踪，也需一致纳入或明确区分 `import type`）。
- **未修后果**: 修改 `desktop-context.ts`、`chat-local-db.ts` 或 `i18n/**` 破坏 `auth-fetch`/`auth-store`/`http-error` 运行时行为时，`backend-tests` 或 `desktop-contracts` 会跳过；且实施 M1 承诺的动态源码传递 import 自检测试时将直接与当前设计清单冲突。
- **修订方向**: 删除不存在的 `src/IM/frontend/src/lib/**`，将上述真实传递依赖（`src/IM/frontend/src/desktop/desktop-context.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`，以及按需一并纳入 `chat-types.ts`/`personal-agent-api.ts` 或在自检规则中明确仅跟踪非 `import type` 依赖）补入 `backend_tests` 与 `desktop` 规则（并同步更新 `motivation.md:49` 中 Web 单端示例括号说明）。

#### `R2-W1` [WARNING] 关键决策 3.2 括号内仍残留跨平台 npm 缓存路径的未决“或”字句
- **位置**: `design.md` 「关键决策 3.2」（L125）vs 「风险 1」（L175）
- **证据**:
  - `design.md:125` 写为：“统一添加一条 `actions/cache@v4` 缓存 `~/.npm`（Windows 为 `~/AppData/Local/npm-cache`，或使用 `npm config get cache` / 统一 `path: ~/.npm` 并配 `npm_config_cache: ~/.npm` 跨三平台一致；key：...）”，仍保留 3 种并列写法；而 `design.md:175` 已收口为单一写法（统一 `npm_config_cache` + `actions/cache@v4`）。
  - 另外，使用 `${{ runner.temp }}/npm-cache` 作为 `npm_config_cache` 与 `actions/cache@v4` `path`（或明确固定 `npm_config_cache: ~/.npm` + `path: ~/.npm`）比在括号里并列三个选项更清晰无歧义（`${{ runner.temp }}/npm-cache` 由 GitHub Actions 表达式直接展开为绝对路径，在 Linux/macOS/Windows 三端完全规避波浪号 `~` 展开差异）。
- **未修后果**: 下游 worker 看到 L125 的三选一表述仍需自行决定，可能与 L175 的 YAML 契约测试断言不一致。
- **修订方向**: 删除 L125 括号内的三选一表述，直接与 L175 统一为唯一方案（推荐统一 `npm_config_cache: ${{ runner.temp }}/npm-cache` + `actions/cache@v4` `path: ${{ runner.temp }}/npm-cache`，或统一固定 `~/.npm`）。

---

### Recommendations

无新增建议（Round 1 两条建议均已被采纳并融入设计）。

### Author Resolutions

- **`R2-C1` [Accepted & Fixed]**：已修订 `design.md` Decision 2.1/2.2 与 M1 退出标准：`tooling` 仅 `--ignore` 两个整文件依赖 Node/pnpm 的契约测试（`test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`），对 `test_client_contract_parity.py` 改为精准 `--deselect=tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`，确保其余 7 个纯 Python 契约测试每次 `tooling` 必跑；被 deselect 的单测移交 `backend-checks`。
- **`R2-C2` [Accepted & Fixed]**：已将 `design.md` Decision 1.5 的 `scripts/` 白名单严格收窄为 `inventory:contracts` 真实跳过的 6 类路径（`scripts/docs-check`、`scripts/e2e*.sh`、`scripts/e2e*.py`、`scripts/fixtures/*.py`、`scripts/fixtures/README.md`、`scripts/verify_*_proactivity_24h.py`），彻底消除与 `backend_tests` 的 `.ts`/`.mjs` 冲突，其余所有 `scripts/**` 一律触发 `repo_contracts`；同时将 `repo_contracts` 前端规则简化为 `src/IM/frontend/**` 覆盖 `scripts/legacy-card-schema.ts` 与 `vite*.config.ts`。
- **`R2-C3` [Accepted & Fixed]**：已删除不存在的 `src/IM/frontend/src/lib/**`，将全部真实运行时值导入闭包（`src/IM/frontend/src/desktop/desktop-context.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`）补入 `backend_tests` 与 `desktop`（并同步 `motivation.md` 示例）；明确动态源码自检测试递归跟踪非 `import type` 运行时值导入。
- **`R2-W1` [Accepted & Fixed]**：已删除 Decision 3.2 括号内三选一表述，全文统一收口为唯一跨平台路径：`npm_config_cache: ${{ runner.temp }}/npm-cache` 与 `actions/cache@v4` `path: ${{ runner.temp }}/npm-cache`。


---

## Round 3

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `performance-review` design mode, same reviewer as Round 1 & Round 2)
- **target**: `docs/changes/perf-879-ci-path-filtering/design.md`（对齐 `motivation.md` v2）
- **review_mode**: `closure`
- **mode_reason**: 本轮改动严格限定于关闭 Round 2 的 4 条遗留项（`R2-C1`、`R2-C2`、`R2-C3`、`R2-W1`）及局部路径/表述消歧，未改变 6 开关共享接口、job 职责边界、性能目标或 Milestone 结构，按规范执行 `closure` 复审（其余部分沿用 `retained_from: Round 1` / `Round 2` 证据）。
- **started_at**: `2026-12-06T03:27:24+09:00`
- **completed_at**: `2026-12-06T03:27:39+09:00`
- **duration**: `15s`

### Verdict

- **Verdict**: **Approved**
- **CRITICAL**: 0
- **WARNING**: 0
- **Recommendations**: 0

---

### Coverage 与证据

- **未变化基线（`retained_from: Round 1` & `Round 2`）**：`jobs.archive` 契约保护、`concurrency` 配置、Windows `pnpm_config_package_import_method: copy`、6 开关解耦架构、`ios_archive` 方案 A（含 `Config/*.plist`）、`backend-tests` 依赖（`npm ci` + `pip install -e .`）、Performance Review 基线/候选估算与冷热缓存观测口径、`no spec delta` 与五端对齐矩阵。
- **本轮闭环实证**：
  - 全文检索 `motivation.md` 与 `design.md`：`~/.npm`、`src/IM/frontend/src/lib`、`--ignore=tests/contract/test_client_contract_parity` 均为 **0 残留**；
  - 实跑 `pytest --co -q tests/contract/test_client_contract_parity.py --deselect=tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`：准确收集 `7/8 tests collected (1 deselected)`，保留全部 7 个纯 Python 契约测试（含 `test_platform_parity_gate_and_docs_matrix_validator`）；
  - 逐项核对 `design.md:26, 29, 35, 85, 87-90, 101, 105, 108, 125, 166, 175, 177, 202` 与 `motivation.md:49`，无规则冲突或遗漏。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `tooling` 仅 `--ignore` 2 个整文件 Node 测试，对 `test_client_contract_parity.py` 改为精准 `--deselect` 单测并移交 `backend-checks` | `design.md:26, 101, 105, 166, 202` 全部一致；实跑 `pytest --co -q ... --deselect=...` 确认精确保留其余 7 个纯 Python 测试（`7/8 collected`） | `closed` |
| `R2-C2` | `scripts/` 白名单收窄为 `inventory:contracts` 真实跳过的 6 类路径；`repo_contracts` 前端规则简化为 `src/IM/frontend/**` | `design.md:85, 87, 166, 202` 与 Round 2 实跑 `inventory:contracts` 过滤结果 100% 对齐，L85 与 L88 对 `.ts`/`.mjs` 的冲突已彻底消除，且覆盖 `src/IM/frontend/scripts/legacy-card-schema.ts` 与 `vite*.config.ts` | `closed` |
| `R2-C3` | 删除不存在的 `src/IM/frontend/src/lib/**`，补齐 `desktop-context.ts`、`chat-local-db.ts`、`i18n/**` 完整运行时值导入闭包，明确自检忽略 `import type` | `design.md:29, 35, 88, 90, 94, 166, 177, 202` 与 `motivation.md:49` 已完整同步，grep 确认无 `src/IM/frontend/src/lib` 残留，与 Round 2 递归闭包追踪结果 100% 吻合 | `closed` |
| `R2-W1` | 删除 L125 三选一“或”表述，全文统一收口为 `${{ runner.temp }}/npm-cache` | `design.md:108, 125, 166, 175, 202` 全文统一为 `npm_config_cache: ${{ runner.temp }}/npm-cache` + `actions/cache@v4` `path: ${{ runner.temp }}/npm-cache`，grep 确认无 `~/.npm` 残留且零未决分支 | `closed` |

---

### Issues

无（0 CRITICAL / 0 WARNING）。

---

### Recommendations

无。
