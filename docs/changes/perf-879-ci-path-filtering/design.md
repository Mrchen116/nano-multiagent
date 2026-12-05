# perf-879: 按变更影响面精准触发 CI、拆出轻量校验并提速后端分片 — 技术方案

> 对齐: motivation.md v2

## Changelog

- 2026-12-06 (M1): 实施期动态源码运行时值导入自检证实 `src/IM/frontend/src/ios-interactive/main.tsx` 经 `attachment-images.tsx` 传递导入 `features/auth/**`、`desktop-context.ts`、`chat-list-cache.ts`、`chat-local-db.ts` 与 `i18n/**`，已将其抽为 `FRONTEND_CORE_SHARED_*` 统一纳入 `backend_tests`、`desktop` 与 `ios_test` 触发面（见 `scripts/ci_change_scope.py` 与 `tests/contract/test_ci_change_scope_contract.py`）。
- 2026-12-06 (M1): 实施期在零 `node_modules` 全新 worktree 实跑 `tooling` pytest 发现 `tests/unit/test_desktop_packaging.py::test_build_graph_closes_multi_version_hoists_and_dsh_web_zod_edge` 读取 `apps/node/node_modules`，已将该单测同步从 `tooling` `--deselect` 并移交 `backend-checks`，并将 `tests/unit/test_desktop_packaging.py` 纳入 `repo_contracts`。

## 现状分析

### 涉及范围
- `.github/workflows/ci.yml`（当前 223 行）：定义 5 组 job（`archive`、`ios` × 2、`backend` × 2、`desktop-contracts` × 2、`frontend`），在 `pull_request` 下全量无条件触发，无 `concurrency`，`pnpm/action-setup@v4` 位于 `actions/setup-node@v4` 之后、无 `pnpm` store 缓存，且 ~45 秒的 Python/文档检查串行绑在 `backend (1/2)` 内。
- `scripts/ci_change_scope.py`（待新增）：在 CI 前置 job `changes` 中读取本次 PR（或主干 push）的精确变更路径集合，按实证源码/测试依赖图计算 6 个执行开关。
- `tests/contract/test_ci_change_scope_contract.py`（待新增）：以单元测试 + 临时真实 Git 仓库 + 动态跨包源码 import 自检 + YAML 静态检查锁定路径分类规则、所有跨包隐式依赖、fail-safe 兜底与 `ci.yml` 接线。
- `docs/development/testing.md`（第 68–70 行）：同步更新 CI 分流、轻量门禁、全仓契约检查与分片说明。

### 既有约束
- `tests/contract/test_change_skill_archive_contract.py:125-141` 严格锁定 `jobs.archive`：`needs` 不存在、`if == "github.event_name == 'pull_request'"`、以及 `check_change_unit_archived.py` 步骤结构。本 unit **不改动 `jobs.archive`**（也避免与尚未合入的 `feat-877` PR #652 冲突）。
- 仓库 ruleset（ID `16284342`）当前仅启用 `deletion` 与 `non_fast_forward`，未配置硬编码 required status check 名称，允许新增 `changes`、`tooling`、`backend-checks` 并调整 `backend-tests` 分片与 `ios-test`/`ios-archive` 拆分。
- `jobs.changes` 在 `ubuntu-latest` 无额外 `pip install` 环境下运行，因此 `scripts/ci_change_scope.py` 必须保持**纯 Python 标准库**实现。
- `actions/setup-node@v4` 仅支持单一 `cache` 参数，且 `cache: pnpm` 要求 `pnpm/action-setup@v4` 先于 `actions/setup-node@v4` 执行。
- `scripts/check_platform_parity.py:218` 与 `tests/contract/test_test_naming_and_size_contract.py:34-65` 强依赖 `fetch-depth: 0` 与 `NANO_TEST_BASE_REF`；`pytest -m "not e2e"` 中有 3 个契约测试（`test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`、`test_client_contract_parity.py`）强依赖 `node` + `pnpm install --frozen-lockfile`。
- `apps/desktop/Cargo.toml` 侧 Windows `desktop-contracts` 需要保留 `pnpm_config_package_import_method: copy`（与 `setup-node` `cache: pnpm` 兼容，前者控制 store → `node_modules` 导入方式，后者缓存 store 本身）。
- `src/IM/ios/NanoIM.xcodeproj/project.pbxproj` 实际声明 `INFOPLIST_FILE = Config/Debug.plist` / `Config/Release.plist`（仓库内不存在 `Info.plist`）。

### 可复用能力
- 实查源码与测试确认的完整跨目录真实依赖（本方案路径依赖图的唯一事实基础）：
  - **全仓静态契约扫描（`backend-checks`）**：`scripts/contract-inventory/index.ts:26-35`、`scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`、`scripts/generate-ios-interactive.ts` 扫描全仓生产源码（`apps/**`、`packages/**`、`evals/**`、`src/IM/frontend/**`、`src/IM/ios/NanoIM/**`、`src/IM/ios/Runtime/**`、`packaging/windows-host/**`、`packaging/desktop/**`、`scripts/**` 除 `inventory:contracts` 显式跳过项外）；加上 2 个整文件 Node/pnpm 契约测试（`test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`）与 `test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`。
  - **后端 Vitest 回归（`backend-tests`）**：
    - `vitest.config.ts`：`evals/**/*.test.ts`、`packages/**/*.test.ts`、`apps/**/*.test.ts`（含 `apps/desktop/tests/http-contracts.test.ts` 与 `im-proxy-budget.test.ts`）、`src/IM/ios/Runtime/**/*.test.ts`；
    - `apps/im-server/tests/{settings,identity,control}-http-contract.test.ts` 与 `e2e/trajectory.test.ts` 及其完整运行时值导入闭包：`src/IM/frontend/src/features/auth/**`、`src/IM/frontend/src/features/settings/**`、`src/IM/frontend/src/desktop/desktop-context.ts`、`src/IM/frontend/src/features/chat/chat-list-cache.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`，且依赖前端独有的 `zustand`（`npm --prefix src/IM/frontend ci`）；
    - `apps/im-server/tests/windows-host-inventory.test.ts:10` 读取 `packaging/windows-host/**` 与 `packaging/desktop/windows/**`；
    - `apps/node/tests/configuration.test.ts:169` 读取 `config/e2e/gateway.yaml`；
    - `packages/personal-assistant/tests/{inbox,global-work-recovery}.test.ts` 执行 `python3 scripts/migrate_model_delivery_receipts.py`；
    - `packages/dsh-integration/tests/evaluation-worker-wire.test.ts:31` 通过 `python3` 导入 `evals/dolphinbench/run.py:28`（依赖 `pyyaml`）。
  - **Web 前端（`frontend`）**：`src/IM/frontend/**`、`apps/im-server/**`（`team-membership.browser.ts:7`）、`packages/dsh-integration/assets/interactive-ui/**`、`packages/personal-assistant/assets/skills/nano-interactive-ui/**`（`pretest` 的 `check:interactive-assets`）。
  - **Desktop（`desktop`）**：`apps/desktop/**`、`apps/node/**`、`apps/im-server/**`、`packages/**`、`packaging/desktop/**`、`packaging/windows-host/**`、`tests/integration/windows-worker-launch.test.mjs`、`src/IM/frontend/src/desktop/**`、`src/IM/frontend/src/features/auth/**`、`src/IM/frontend/src/features/chat/chat-list-cache.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`、`src/IM/frontend/package*.json`、`src/IM/frontend/tsconfig*.json`（`apps/desktop/tests/local-wire-fixture.mjs:33,61-62,115` 及其完整运行时值导入闭包）。
  - **iOS 测试（`ios_test`）**：`src/IM/ios/**`、`apps/im-server/**`（`contract-server.ts:9`）、`src/IM/frontend/src/ios-interactive/**`、`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/**`、`src/IM/frontend/src/features/chat/interactive/renderer-library.ts`（`ios-interactive/main.tsx:8`）、`src/IM/frontend/vite.ios.config.ts`、`src/IM/frontend/package*.json`、`src/IM/frontend/tsconfig*.json`。
  - **iOS 归档（`ios_archive`，方案 A）**：`src/IM/ios/NanoIM.xcodeproj/**`、`src/IM/ios/scripts/**`、`src/IM/ios/Config/**`、`src/IM/ios/**/*.plist`、`src/IM/ios/**/*.xcconfig`、`src/IM/ios/**/*.entitlements`、`src/IM/ios/Runtime/**`、`src/IM/frontend/vite.ios.config.ts`、`src/IM/frontend/package*.json`（以及公共基础设施与主干 `push` / `merge_group`）。

### 相关历史
- `docs/changes/archive/refactor-840-cross-boundary-contracts/`：引入全仓跨边界契约盘点、Chromium 会员测试、Desktop wire contracts 与 iOS contract-server，显著强化跨端保护。
- `feat-877-workflow-enforcement`（PR #652，待合入）：升级 `jobs.archive` 覆盖所有代码 PR；本 unit 不碰 `jobs.archive`，与其零冲突。

## 架构总览

将单一 8-job 全量扇出重构为**“并发取消 + 永不跳过的纯 Python/文档快速层 + 纯标准库 6 开关分流层 + 解耦的全仓静态契约层与带缓存的重型验证层”**：

```mermaid
flowchart TD
    E["Event: pull_request / push(main,develop) / merge_group"] --> C["concurrency\nPR 自动取消旧 run / 主干永不取消"]
    C --> A["archive (仅 PR, 无 needs, ~10s)"]
    C --> T["tooling (必跑, fetch-depth: 0, ~45s)\ndocs-check + platform-parity + 纯 Python pytest + ruff"]
    C --> S["changes (极速分流, fetch-depth: 0, ~8s)\nscripts/ci_change_scope.py -> 6 布尔开关"]

    S -->|"repo_contracts=true"| BC["backend-checks (~1.5-2m)\nbuild + typecheck + client-contracts + inventory:contracts\n+ ios-runtime + 3 个 Node/pnpm 契约 pytest"]
    S -->|"backend_tests=true"| BT["backend-tests (4 shards, 稳态 ~4.5-5.5m/shard)\npnpm/npm/pyyaml + build + vitest --shard=1..4/4"]
    S -->|"frontend=true"| FE["frontend (~4m)\ntsc + vite build + Chromium + vitest"]
    S -->|"desktop=true"| DT["desktop-contracts (macos-15 & windows-2025, ~3-4m)"]
    S -->|"ios_test=true"| IT["ios-test (macos-26, ~12m)"]
    S -->|"ios_archive=true"| IA["ios-archive (macos-26, ~8m)\n主干 push 必跑 / PR 仅工程或构建配置变更"]
```

- **Before**：所有改动无条件启动 8 个 job；轻量 Python/文档检查与 3 个 Node/pnpm 契约测试一锅炖在 10 分钟的 `backend (1/2)` 中；无 `concurrency`；无 `pnpm` 缓存。
- **After**：`archive` 与纯 Python `tooling`（~45s）保持常驻必跑；全仓静态契约门禁 `backend-checks` 与 4 分片 `backend-tests` 解耦为独立开关（`repo_contracts` vs `backend_tests`），使单端 Web/Desktop/iOS PR 并行受检全仓契约（~1.5–2m，不增加端到端墙钟）而不必陪跑 4 分片 `backend-tests`；未知路径与主干 `push` 一律 fail-safe 全量运行。

## 关键决策

### 1. 纯标准库脚本 `scripts/ci_change_scope.py` 输出 6 个解耦开关，严格覆盖实证依赖并 Fail-Safe 兜底
- **决策**：`scripts/ci_change_scope.py` 由 `jobs.changes`（`ubuntu-latest`，`fetch-depth: 0`）运行，输出 6 个布尔开关（`repo_contracts`、`backend_tests`、`frontend`、`desktop`、`ios_test`、`ios_archive`）及可读触发原因（写入 `GITHUB_OUTPUT` 与 `GITHUB_STEP_SUMMARY`）。
- **完整分类规则（按“事件兜底 → 基础设施全量 → 精确分端累加 → 未知路径全量兜底”顺序判定）**：
  1. **非 PR 事件兜底**：`event_name != "pull_request"`（主干 `push` 或 `merge_group`）→ 全部 6 个开关输出 `true`。
  2. **Git `-z` 解析与失败兜底**：解析 `--base-ref`（兼容 `origin/<base>` 与含 `/` 分支名），调用 `git diff --name-status -z <base>...<head>`，对重命名（`R*`）与复制（`C*`）同时提取源路径与目标路径参与判定。若 Git 命令失败或找不到基线 ref，fail-safe 返回全部 `true`；若 diff 为空，返回全部 `false`。
  3. **基础设施 / 共享契约全量触发（命中任一即 6 开关全 `true`）**：
     - `.github/workflows/ci.yml`、`scripts/ci_change_scope.py`
     - 根构建与依赖文件：`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig.base.json`
     - 共享契约与测试向量：`packages/product-contracts/**`、`src/IM/shared/**`
     - 跨端契约/构建脚本：`scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`、`scripts/generate-interactive-ui.ts`、`scripts/generate-ios-interactive.ts`、`scripts/render-desktop-local.ts`、`scripts/render-window-bridge.ts`、`scripts/render-windows-host-contract.ts`、`scripts/contract-inventory/**`、`scripts/build-node-release.mjs`
  4. **纯文档 / 纯治理元数据（不触发 6 个重型端，仅由常驻 `archive` + `tooling` 验收）**：
     - `docs/**`、根目录 `*.md`、`LICENSE`、`CONTRIBUTING.md`、`.gitignore`、`.gitattributes`
     - `.github/pull_request_template.md`、`.github/ISSUE_TEMPLATE/**`、`.github/labels.json`、`.github/workflows/{issue-triage,desktop-candidate,node-release,windows-candidate}.yml`
     - `.agents/**`、`.claude/**`、`.codex/**`、`.vscode/**`
     - *注*：`config/**` 不属于纯文档（`config/e2e/gateway.yaml` 由 `apps/node/tests/configuration.test.ts` 消费），已划入 `backend_tests`。
  5. **纯 Python 本地工具与纯 Python 测试（仅由常驻 `tooling` 的 `pytest` + `ruff` + `docs-check` 验收）**：
     - `pyproject.toml`、`tests/unit/**`、`tests/integration/**/*.py`、`tests/conftest.py`、`tests/__init__.py`
     - `tests/contract/**`（其中 `test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`、`test_client_contract_parity.py` 额外触发 `repo_contracts`）
     - 严格限定为 `inventory:contracts`（`index.ts` / `native.ts` / `typescript.ts`）真实跳过且不被 vitest 执行的 6 类纯本地脚本：`scripts/docs-check`、`scripts/e2e*.sh`、`scripts/e2e*.py`、`scripts/fixtures/*.py`、`scripts/fixtures/README.md`、`scripts/verify_*_proactivity_24h.py`（其余所有 `scripts/**` 均触发 `repo_contracts`）。
  6. **6 个解耦开关的精确触发面（每条路径可同时命中多个开关）**：
     - **`repo_contracts`（驱动 `backend-checks`）**：`apps/**`、`packages/**`、`evals/**`、`src/IM/frontend/**`、`src/IM/ios/**`、`packaging/windows-host/**`、`packaging/desktop/**`、`vitest.config.ts`、3 个含 Node/pnpm 用例的契约测试（`test_runtime_dependency_contract.py`、`test_trajectory_fork_materialization.py`、`test_client_contract_parity.py`）、`tests/integration/windows-worker-launch.test.mjs`，以及除第 5 条 6 类白名单外的所有 `scripts/**`。
     - **`backend_tests`（驱动 4 分片 `backend-tests`）**：`apps/im-server/**`、`apps/node/**`、`apps/desktop/**`（含 `apps/desktop/tests/{http-contracts,im-proxy-budget}.test.ts`）、`packages/**`、`evals/**`、`src/IM/ios/Runtime/**`、`vitest.config.ts`、`packaging/windows-host/**`、`packaging/desktop/windows/**`、`config/**`、`scripts/migrate_model_delivery_receipts.py`、`scripts/**/*.ts`、`scripts/**/*.mjs`、`scripts/**/*.js`、`src/IM/frontend/src/features/auth/**`、`src/IM/frontend/src/features/settings/**`、`src/IM/frontend/src/desktop/desktop-context.ts`、`src/IM/frontend/src/features/chat/chat-list-cache.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`、`src/IM/frontend/package.json`、`src/IM/frontend/package-lock.json`。
     - **`frontend`（驱动 `Frontend checks`）**：`src/IM/frontend/**`、`apps/im-server/**`、`packages/dsh-integration/assets/interactive-ui/**`、`packages/personal-assistant/assets/skills/nano-interactive-ui/**`。
     - **`desktop`（驱动 `Desktop wire contracts` macOS + Windows）**：`apps/desktop/**`、`apps/node/**`、`apps/im-server/**`、`packages/**`、`packaging/desktop/**`、`packaging/windows-host/**`、`tests/integration/windows-worker-launch.test.mjs`、`src/IM/frontend/src/desktop/**`、`src/IM/frontend/src/features/auth/**`、`src/IM/frontend/src/features/chat/chat-list-cache.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`、`src/IM/frontend/package.json`、`src/IM/frontend/package-lock.json`、`src/IM/frontend/tsconfig*.json`。
     - **`ios_test`（驱动 `iOS test`）**：`src/IM/ios/**`、`apps/im-server/**`、`src/IM/frontend/src/ios-interactive/**`、`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/**`、`src/IM/frontend/src/features/chat/interactive/renderer-library.ts`、`src/IM/frontend/src/features/auth/**`、`src/IM/frontend/src/desktop/desktop-context.ts`、`src/IM/frontend/src/features/chat/chat-list-cache.ts`、`src/IM/frontend/src/features/chat/chat-local-db.ts`、`src/IM/frontend/src/i18n/**`、`src/IM/frontend/vite.ios.config.ts`、`src/IM/frontend/package.json`、`src/IM/frontend/package-lock.json`、`src/IM/frontend/tsconfig*.json`。
     - **`ios_archive`（驱动 `iOS archive`，方案 A）**：主干 `push`/`merge_group`/基础设施全量必跑；PR 仅在修改 `src/IM/ios/NanoIM.xcodeproj/**`、`src/IM/ios/scripts/**`、`src/IM/ios/Config/**`、`src/IM/ios/**/*.plist`、`src/IM/ios/**/*.xcconfig`、`src/IM/ios/**/*.entitlements`、`src/IM/ios/Runtime/**`、`src/IM/frontend/vite.ios.config.ts`、`src/IM/frontend/package.json`、`src/IM/frontend/package-lock.json` 时触发。
  7. **Fail-Safe 未知路径兜底**：任何未命中第 3–6 条任一规则的路径，自动将全部 6 个开关置为 `true` 并输出 `unclassified path -> full fallback`。
- **理由**：彻底解耦静态全仓契约与重型后端测试，零弱化覆盖全部实证跨目录运行时值导入闭包、`inventory:contracts` 真实扫描面与 `Config/*.plist`，并通过契约测试中的动态源码运行时值导入递归自检防止未来漂移。

### 2. 精确划分 `tooling`、`backend-checks` 与 4 分片 `backend-tests` 的运行环境与职责
- **决策**：
  1. **`tooling`（`Documentation, parity and Python tooling`，`ubuntu-24.04`，无 `needs`，所有 PR 与 push 必跑）**：
     - 检出：`actions/checkout@v4` with **`fetch-depth: 0`**（满足 `check_platform_parity.py` 与 `test_test_naming_and_size_contract.py`）；
     - 依赖：仅 `actions/setup-python@v5`（3.12，`cache: pip`）+ `pip install -e ".[dev]"`；
     - 命令：`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`（仅 PR）、`NANO_TEST_BASE_REF=${{ ... }} pytest -m "not e2e" --ignore=tests/contract/test_runtime_dependency_contract.py --ignore=tests/contract/test_trajectory_fork_materialization.py --deselect=tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete -q`、`ruff check .`、`ruff format --check .`（保留 `test_client_contract_parity.py` 中 7 个纯 Python 契约测试在每次 `tooling` 运行）；
     - 预计墙钟：~45–60 秒。
  2. **`backend-checks`（`TypeScript typecheck and contracts`，`ubuntu-24.04`，`needs: changes`，`if: needs.changes.outputs.repo_contracts == 'true'`）**：
     - 依赖：`pnpm/action-setup@v4` → `actions/setup-node@v4`（`cache: pnpm`）→ `pnpm install --frozen-lockfile` + `actions/setup-python@v5`（3.12，`cache: pip`）+ `pip install -e ".[dev]"`（无需 `npm --prefix src/IM/frontend ci`，已核实 `inventory:contracts` / `check:client-contracts` / `check:ios-runtime` 及对应契约测试均不依赖前端 `node_modules`）；
     - 命令：`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_trajectory_fork_materialization.py tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete -q`。
     - 预计墙钟：~1.5–2.5 分钟（与 `frontend` / `desktop` / `ios-test` / `backend-tests` 并行执行，不增加关键路径墙钟）。
  3. **`backend-tests`（`TypeScript backend tests (${{ matrix.shard }}/4)`，`ubuntu-24.04`，`shard: [1, 2, 3, 4]`，`needs: changes`，`if: needs.changes.outputs.backend_tests == 'true'`）**：
     - 依赖：`pnpm/action-setup@v4` → `actions/setup-node@v4`（`cache: pnpm`）+ 统一 `${{ runner.temp }}/npm-cache` 缓存（见决策 3）+ `actions/setup-python@v5`（3.12，`cache: pip`）+ `pip install -e .`（仅装运行依赖以确定性提供 `pyyaml` 给 `evaluation-worker-wire.test.ts`，不装 dev lint 工具）+ `pnpm install --frozen-lockfile` + `npm --prefix src/IM/frontend ci`（供给 `zustand` 给 `settings/control-http-contract.test.ts`）；
     - 命令：`pnpm build` + `pnpm test --shard=${{ matrix.shard }}/4`。
     - **性能与成本口径（对齐 Performance Review）**：
       - 基线 2 分片 `vitest` 净耗时合计 `389s + 434s = 823s`，2 分片总 job 墙钟平均 `9.7m–10.0m`（最长 `12.3m`）；
       - 扩至 4 分片后，理想均衡 `vitest` 净耗时约 `823 / 4 ≈ 206s`（~3.4m），叠加 `changes` 串行等待（~8s）+ runner/checkout/install/build 固定开销（热缓存约 ~70–90s）及文件级分片偏斜，**单 shard 端到端墙钟预计 ~4.5–5.5 分钟**（对比基线 ~10–12.3m 减半，达到 `≤ 6 分钟` 目标）；
       - 机时代价：新增 2 个 Ubuntu 1x shard 会多产生约 **~2.5–3.5 分钟** 的 Ubuntu 1x 固定机时开销（checkout + 热缓存 install + build），但换回每个后端/全量 PR 减少 ~5 分钟等待，且远小于跳过无关 macOS/Windows/单端所节省的 20–50 分钟机时。

### 3. 统一缓存策略（消除 `setup-node` 单缓存槽冲突）、PR 级 `concurrency` 与 `ios-test`/`ios-archive` 拆分
- **决策**：
  1. **顶层 `concurrency`**：
     ```yaml
     concurrency:
       group: ci-${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
       cancel-in-progress: ${{ github.event_name == 'pull_request' }}
     ```
  2. **确定、统一的缓存策略（零未决分支）**：
     - 所有使用 `pnpm` 的 job（`backend-checks`、`backend-tests`、`frontend`、`desktop-contracts`、`ios-test`、`ios-archive`）一律将 `pnpm/action-setup@v4` 置于 `actions/setup-node@v4` **之前**，并在 `actions/setup-node@v4` 统一开启 `cache: pnpm`；
     - 所有同时运行 `npm --prefix src/IM/frontend ci` 的 job（`frontend`、`backend-tests`、`desktop-contracts`、`ios-test`、`ios-archive`）统一配置环境变量 `npm_config_cache: ${{ runner.temp }}/npm-cache` 并使用 `actions/cache@v4` 缓存 `path: ${{ runner.temp }}/npm-cache`（跨 Linux/macOS/Windows 均由 GitHub Actions 展开为绝对路径；key：`npm-frontend-${{ runner.os }}-${{ hashFiles('src/IM/frontend/package-lock.json') }}`）；
     - `tooling`、`backend-checks`、`backend-tests` 的 `actions/setup-python@v5` 保持 `cache: pip`；`desktop-contracts` 保持 `Swatinem/rust-cache@v2` 与 Windows `pnpm_config_package_import_method: copy`。
  3. **拆分 `ios-test` 与 `ios-archive`**：将原 `ios` matrix 拆为独立 job `ios-test`（`name: iOS test`，受 `ios_test` 控制）与 `ios-archive`（`name: iOS archive`，受 `ios_archive` 控制），保持显示名一致且各自挂载精确触发条件。

## 接口与数据流

### `scripts/ci_change_scope.py` CLI 接口

```bash
python3 scripts/ci_change_scope.py \
  --event-name "$GITHUB_EVENT_NAME" \
  --base-ref "$GITHUB_BASE_REF" \
  --head-sha HEAD \
  --github-output "$GITHUB_OUTPUT"
```

| 参数 / 环境变量 | 含义 | 默认值 |
|---|---|---|
| `--repo-root` | Git 仓库根目录 | `Path.cwd()` |
| `--event-name` / `GITHUB_EVENT_NAME` | GitHub 事件名（`pull_request` / `push` / `merge_group`） | `"pull_request"` |
| `--base-ref` / `GITHUB_BASE_REF` | PR 基线分支或 Git ref（优先探测 `origin/<base>`，兼容含 `/` 分支名） | `origin/develop` |
| `--head-sha` | 比较目标提交 | `HEAD` |
| `--changed-files` | 可选显式路径列表（用于本地模拟与部分单测） | `None`（默认走 `git diff --name-status -z`） |
| `--github-output` | GitHub Actions `$GITHUB_OUTPUT` 路径，写入 6 个 `key=true|false` 行 | `""`（仅打印 JSON/摘要） |

输出固定 6 个布尔键（`"true"` / `"false"`）：`repo_contracts`、`backend_tests`、`frontend`、`desktop`、`ios_test`、`ios_archive`。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 本次仅优化 GitHub Actions CI 调度、路径分流与缓存，不改动 `src/IM/frontend/` 业务代码或共享契约 | `Frontend checks` + `backend-checks`（`repo_contracts`）完整覆盖 Web 源码与跨端契约 |
| `Desktop (macOS)` | `platform-exempt` | 不改动 `apps/desktop/` 代码；`Desktop wire contracts (macos-15)`、`backend-checks` 与 `backend-tests` 覆盖全部真实依赖（含 `features/auth/**` 与 `apps/desktop/tests/*.test.ts`） | `test_ci_change_scope_contract.py` |
| `Desktop (Windows)` | `platform-exempt` | 同上，保留 `pnpm_config_package_import_method: copy` 且覆盖 `packaging/windows-host/**`、`packaging/desktop/windows/**`、`tests/integration/windows-worker-launch.test.mjs` | `test_ci_change_scope_contract.py` |
| `iOS` | `platform-exempt` | 不改动 `src/IM/ios/` 业务代码；`iOS test` + `backend-checks` 覆盖全部 iOS 及 `renderer-library.ts` 等跨包依赖，`iOS archive` 按方案 A 覆盖 `src/IM/ios/Config/**` 等工程/打包配置与主干 push | `test_ci_change_scope_contract.py` |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/` 代码；`backend-checks`、`backend-tests`（含 `config/**`、`migrate_model_delivery_receipts.py`）与 `desktop-contracts` 覆盖全部 Node 依赖 | `test_ci_change_scope_contract.py` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（单独立审查者合并承接） | 1) `scripts/ci_change_scope.py` 是否完整覆盖全部实证跨目录依赖（`repo_contracts` 覆盖 `src/IM/frontend/**` 及非 6 类白名单 `scripts/**`、`backend_tests` 覆盖 `apps/desktop/**` + `packaging/` + `config/**` + `migrate_model_delivery_receipts.py` + `features/{auth,settings}/**` + `desktop-context.ts` + `chat-list-cache.ts` + `chat-local-db.ts` + `i18n/**`、`desktop` 覆盖 `features/auth/**` + `chat-list-cache.ts` + `chat-local-db.ts` + `i18n/**`、`ios_test` 覆盖 `renderer-library.ts`、`ios_archive` 覆盖 `src/IM/ios/Config/**`、未知路径/`ci_change_scope.py`/`ci.yml` 全量兜底），并有递归非 `import type` 跨目录值导入自检防止漂移？<br>2) `.github/workflows/ci.yml` 的 `concurrency`、`tooling`（`fetch-depth: 0` + `NANO_TEST_BASE_REF` + 仅排除 2 个整文件与 `test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete` 单测）、`backend-checks`（承接对应 Node/pnpm 契约测试与全仓静态契约）、4 分片 `backend-tests`（含 `npm ci` + `pyyaml`）、统一 `pnpm` + `${{ runner.temp }}/npm-cache` 缓存、以及保留 `jobs.archive` 契约不动是否全部正确？<br>3) 性能分析口径是否诚实区分本地逻辑验证与远端 Actions 实测（含冷缓存首跑 vs 稳态热缓存二跑说明，及新增 2 shard 机时代价）？ | `change-code-review` + `performance-review`（实施后独立审查） | 核对 `origin/develop..HEAD` 完整 diff、`pytest tests/contract/test_ci_change_scope_contract.py tests/contract/test_change_skill_archive_contract.py tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check`、`ruff check/format`、对各场景实跑 `scripts/ci_change_scope.py` 输出；并明确标注远端 Actions 首次冷缓存与热缓存稳态实测需在 PR 推送后收集 |

## 契约层增量 (delta-spec)

- `docs/specs/im/` & `docs/specs/gateway/`: `no spec delta`（本次仅优化 CI 工程流水线调度、路径分流与测试分片，不改变 IM 或 Gateway/Node/PA 的产品运行契约）。

## 风险与回退

- **风险 1：`pnpm/action-setup` 与 `setup-node` 顺序错误或 `npm_config_cache` 路径跨平台失效**
  - 缓解：在 `test_ci_change_scope_contract.py` 中直接解析 `.github/workflows/ci.yml` YAML，断言每个 `cache: pnpm` job 中 `pnpm/action-setup` 严格先于 `actions/setup-node`，且所有跑 `npm --prefix src/IM/frontend ci` 的 job 统一配置 `npm_config_cache: ${{ runner.temp }}/npm-cache` 与同路径的 `actions/cache@v4`。
- **风险 2：未来新增跨目录测试 import 但未同步更新 `ci_change_scope.py`**
  - 缓解：1) 在 `test_ci_change_scope_contract.py` 加入动态源码递归运行时值导入自检测试（忽略 `import type`，递归扫描 `apps/im-server/tests/*.test.ts`、`apps/desktop/tests/local-wire-fixture.mjs`、`src/IM/frontend/src/ios-interactive/**` 等真实入口的相对路径导入，断言每个跨目录被引用文件都能命中对应 CI 开关）；2) 未知路径默认 fail-safe 全量触发；3) `develop` / `main` 主干 `push` 每次无条件全量兜底。
- **风险 3：4 分片存在文件级耗时偏斜或首次冷缓存波动**
  - 缓解：实施后以 PR 远端 Actions 真实 run 验证冷缓存首跑与热缓存二跑各分片实际耗时；若单分片明显偏斜可再按实测调整分片数，不影响正确性。
- **风险 4：与尚未合入的 `feat-877`（PR #652）产生合并冲突**
  - 缓解：保持 `jobs.archive` 原样不改，新增 job 位于其后，两份 PR 合并顺序无论先后均无冲突。
- **回退方案**：单 commit revert `.github/workflows/ci.yml` 与 `scripts/ci_change_scope.py` 即可完整回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**: 本 unit 为 CI 工作流与纯标准库路径分流脚本变更，无本地常驻服务。Reviewer 通过读取完整 diff，运行 `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_ci_change_scope_contract.py tests/contract/test_change_skill_archive_contract.py tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`ruff check .` / `ruff format --check .`，并对代表性路径集执行 `python3 scripts/ci_change_scope.py` 核验输出；实际墙钟收益由 PR 推送至 GitHub Actions 后的真实 run 记录确认（注意：本 PR 因修改 `ci.yml` 与 `ci_change_scope.py` 按兜底规则全量触发，首次 run 为冷 `pnpm`/`npm` 缓存，重跑/后续 PR 为热缓存稳态；单端跳过收益由契约测试锁死并由后续业务 PR 兑现）。

**验收前置**: 无（本地 Python 3.12 + Git + pytest；远端 CI 实测依赖 GitHub Actions）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-ci-path-filtering` | 落地精准路径分流脚本、独立轻门禁、解耦契约检查、4 分片后端与统一缓存 | 无 | G1 | `scripts/ci_change_scope.py`, `.github/workflows/ci.yml`, `tests/contract/test_ci_change_scope_contract.py`, `docs/development/testing.md` | **[reviewer]** 1) `scripts/ci_change_scope.py` 输出 6 个解耦开关，完整覆盖全部实证跨目录运行时值导入闭包（`repo_contracts` 覆盖全仓 `src/IM/frontend/**` 及非白名单 `scripts/**` 与 3 个含 Node 用例的契约测试、`backend_tests` 覆盖 `apps/desktop/**` + `packaging/` + `config/**` + `migrate_model_delivery_receipts.py` + `features/{auth,settings}/**` + `desktop-context.ts` + `chat-list-cache.ts` + `chat-local-db.ts` + `i18n/**`、`desktop` 覆盖 `features/auth/**` + `chat-list-cache.ts` + `chat-local-db.ts` + `i18n/**` + `windows-worker-launch.test.mjs`、`ios_test` 覆盖 `renderer-library.ts`、`ios_archive` 按方案 A 覆盖 `src/IM/ios/Config/**` 与 `*.plist`、未知路径/`ci_change_scope.py`/`ci.yml` 全量兜底），纯文档与纯 Python 6 类白名单精准跳过重型端；2) `.github/workflows/ci.yml` 配置 PR 自动取消 `concurrency`、常驻必跑 `tooling`（含 `fetch-depth: 0`、`NANO_TEST_BASE_REF`、仅排除 2 个整文件与 `test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete` 单测）、解耦的 `backend-checks`（承接上述 Node/pnpm 契约测试与全仓静态契约检查）、4 分片 `backend-tests`（含 `npm ci` 与 `pyyaml` 供给）、统一 `pnpm` + `${{ runner.temp }}/npm-cache` 缓存策略、`ios-test`/`ios-archive` 拆分，且原样保留 `jobs.archive`；3) `docs/development/testing.md` 与新 CI 结构一致。<br>**[worker]** 1) `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_ci_change_scope_contract.py tests/contract/test_change_skill_archive_contract.py tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q` 全部通过（含动态源码递归非 `import type` 跨目录值导入自检、`Config/Release.plist` 与 `Config/Debug.plist` 断言、YAML 接线与缓存顺序断言，且新增测试文件 ≤ 400 行）；2) `./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`ruff check .`、`ruff format --check .`、`git diff --check` 全部通过；3) 归档 `perf-879` 后实跑 `scripts/check_change_unit_archived.py` 通过。 |
