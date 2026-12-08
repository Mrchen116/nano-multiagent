# perf-905: 无损 CI 权威性前提下的精准分流与缓存提速 — 技术方案

> 对齐: motivation.md

## Changelog

<!-- 设计期留空；实施期如有偏离在此追加记录。 -->

## 现状分析

### 涉及范围
- `scripts/ci_change_scope.py`：CI 变更范围分类器（纯 Python 标准库，运行于 `jobs.changes`）。
- `.github/workflows/ci.yml`：主 CI 工作流（`archive`、`changes`、`tooling`、`backend-checks`、`backend-tests`、`ios-test`、`ios-archive`、`desktop-contracts`、`frontend`）。
- `.github/workflows/desktop-candidate.yml` & `.github/workflows/windows-candidate.yml`：PR 阶段客户端候选安装包构建工作流。
- `tests/contract/test_ci_change_scope_contract.py`：路径分流、动态跨目录依赖自检与 `ci.yml` 接线契约测试。
- `docs/development/testing.md`：CI 分流与分片说明文档（`no spec delta`：不涉及任何产品包行为或协议契约变化）。

### 既有约束
- `jobs.archive` 受 `tests/contract/test_change_skill_archive_contract.py` 锁定，本 unit 不改动 `jobs.archive`。
- `scripts/ci_change_scope.py` 必须保持纯 Python 标准库实现（`jobs.changes` 不执行 `pip install`）。
- 任何缓存必须严格键控到锁定文件哈希，且只缓存**外部下载物/源码包**（不缓存本项目编译产物 `.o` / `lib/`，避免增量脏构建风险）。
- `packages/*/assets/**`、`apps/*/assets/**`（内置 Skills、交互 UI 资产等）虽含 `.md`，但属于运行时资产，绝不可归类为纯文档。

## 架构总览

在 `perf-879` 已建立的 fail-safe 分流架构上，做 5 项零权威性损失的精准优化：

```mermaid
flowchart TD
    PR["PR diff (git diff --name-status -z)"] --> S["scripts/ci_change_scope.py (7 switches)"]
    S -->|"Non-runtime .md / pure Python evals"| T["archive + changes + tooling (~60s)\ndocs-check + parity + pytest + ruff"]
    S -->|"eval_tests=true, backend_tests=false"| BC["backend-checks (~2.5m, 1 runner)\nbuild + typecheck + contracts + vitest run evals/"]
    S -->|"backend_tests=true"| BT["backend-tests (6 shards, ~3.5-4.5m max)\nvitest --shard=1..6/6"]
    S -->|"frontend=true"| FE["frontend (~2.5-3.5m)\ncached ~/.cache/ms-playwright + tsc + vite + Chromium + vitest"]
    S -->|"ios_test/ios_archive=true"| IOS["iOS test / archive\ncached /tmp/nano-ios-build/SourcePackages (SwiftPM)"]
```

## 关键决策

### 1. 非运行资产 `.md` 统一归入 `_is_docs_or_meta`（与 `check_change_unit_archived.py` 对齐）
- **规则**：定义 `_is_non_runtime_markdown(path)`:
  - 仅当 `path.endswith(".md")` 时生效；
  - 显式排除以下运行时/测试资产路径（命中即返回 `False`，继续走正常代码分类）：
    1. `packages/<pkg>/assets/**` 与 `apps/<app>/assets/**`（随包内置 Skill 与运行时资源）；
    2. `tests/**`（测试夹具）；
    3. `evals/spec_design_alignment/base_repo/**`、`evals/spec_design_alignment/cases/**`、`evals/agent_coordination/cases/**`（被 `evals/ui/{catalog,coordination,server}.test.ts` 直接读取并断言正文的评测夹具 `.md`）；
    4. `scripts/contract-inventory/**`、`packages/product-contracts/**`、`src/IM/shared/**`（先由 `FULL_TRIGGER_PREFIXES` 兜底拦截，且 `_is_docs_or_meta` 在 `FULL_TRIGGER_*` 之后执行，天然安全）。
  - 其余任意目录下的 `.md`（如 `evals/README.md`、`evals/RUN_REPORT_TEMPLATE.md`、`evals/prospective/runs/*.md`、`packages/*/README.md`、`apps/*/README.md`、`src/IM/frontend/README.md`、`src/IM/ios/README.md`）均归入 `_is_docs_or_meta`，只跑常驻 `archive` + `changes` + `tooling`。
- **同步 `desktop-candidate.yml` & `windows-candidate.yml`**：在两者的 `on.pull_request.paths` 末尾追加明确排除规则（先排除 `!**/*.md`，再显式加回 `packages/dsh-integration/assets/**/*.md` 与 `packages/personal-assistant/assets/**/*.md`），使改包内 `README.md` 不再触发 macOS/Windows 安装包打包，而改随包内置 `SKILL.md` 依然完整触发打包验证。

### 2. `evals/` 细粒度分流 + 新增第 7 开关 `eval_tests`（零额外 runner 复用 `backend-checks`）
- **实证跨包直接与传递依赖表（必须保持 `repo_contracts=true` + `backend_tests=true`）**：
  - `evals/memory/nano-product.ts`、`evals/owner-chat-product.ts`、`evals/memory/dataset.ts`（`packages/dsh-integration/tests/{fixtures/evaluation.ts,dolphinbench-evaluation.test.ts}` 运行时导入 `nano-product.ts`，后者传递运行时导入 `owner-chat-product.ts` 与 `memory/dataset.ts`）；
  - `evals/eval_common.py`、`evals/pa-eval-rig.ts`、`evals/halo/**`（非 `.md`）、`evals/dolphinbench/**`（非 `.md`）（被 `packages/dsh-integration/tests/evaluation-worker-wire.test.ts` 与 `packages/dsh-integration/tests/halo-runtime-e2e.test.ts` 通过 `python3` / `join(..., 'evals', 'halo', 'mcp_server.py')` 导入并拉起真实 stdio TS worker / MCP 服务）。
- **其余 `evals/` 文件采用严格 Fail-Safe 白名单分流**：
  - **纯 `tooling`-only 白名单**（经实证仅被 Python `pytest` / `ruff` 消费、不被 `vitest run evals/` 或 `inventory:contracts` 读取）：
    - `evals/prospective/{dataset,mcp_server,run,scorer}.py`、`evals/prospective/data/**`
    - `evals/triggerbench/{dataset,judge,run}.py`
    - `evals/agent_coordination/*.py`
    - `evals/pa_disclosure_review/*.py`
    - `evals/spec_design_alignment/{validate_dataset.py,source-roots.json}` 与 `evals/spec_design_alignment/{schema,templates,receipts,diagnostics}/**`
    上述白名单路径不触发 `repo_contracts` / `backend_tests` / `eval_tests`，由常驻 `tooling`（`pytest -m "not e2e"` + `ruff`）完整验收（~60s）。
  - **其余全部 `evals/` 文件默认 Fail-Safe 触发 `repo_contracts=true` + `eval_tests=true`**（不触发 `backend_tests`）：涵盖所有 `evals/**/*.ts` / `*.js` / `*.mjs`、`evals/**/tsconfig.json`、`evals/memory/{judge-prompts.json,examples/**}`、`evals/intelligent-ui/**`（非纯文档 `.md`）、`evals/agent_coordination/{primitives.json,cases/**}`、`evals/spec_design_alignment/{dataset.json,cases/**}`、以及未来任意未在白名单中的新增 `evals/` 文件。
- **零额外 runner 执行 `eval_tests`**：
  - 在 `ci.yml` 的 `jobs.changes.outputs` 暴露 `eval_tests: ${{ steps.scope.outputs.eval_tests }}`；
  - 在 `ci.yml` 的 `backend-checks`（已执行 `pnpm install` + `pnpm build` + `pnpm typecheck` + `pnpm inventory:contracts`）末尾新增条件步骤：
    ```yaml
    - name: Evaluation TypeScript unit tests
      if: needs.changes.outputs.eval_tests == 'true' && needs.changes.outputs.backend_tests != 'true'
      run: pnpm exec vitest run evals/
    ```
  - 当 `backend_tests == 'true'`（或主干 `push`）时，全量 `backend-tests` 已包含 `evals/**/*.test.ts`，因此该步跳过不重复跑。
- **防漂移动态自检**：在 `tests/contract/test_ci_change_scope_contract.py` 新增自动扫描：
  1. 从 `packages/*/tests/**` 与 `apps/*/tests/**` 递归追踪 `_collect_runtime_closure()` 传递 TS 运行时导入闭包落入 `evals/` 的全部文件；
  2. 同时扫描 `packages/*/tests/**` 与 `apps/*/tests/**` 中对 `evals/` 的字面量（`'evals/<suite>'`）与路径拼接（`join(..., 'evals', '<suite>', ...)`）引用；
  断言上述每一个被 `packages/` 或 `apps/` 测试直接/传递依赖的 `evals/` 文件均必须触发 `backend_tests=true`。

### 3. `Frontend checks` 缓存 Playwright Chromium（`~/.cache/ms-playwright`）
- 在 `ci.yml` 的 `frontend` job 中（放在现有 `npm-cache` 缓存步骤之后）增加：
  ```yaml
  - name: Cache Playwright Chromium
    id: playwright-cache
    uses: actions/cache@v4
    with:
      path: ~/.cache/ms-playwright
      key: playwright-chromium-${{ runner.os }}-${{ hashFiles('src/IM/frontend/package-lock.json') }}
  ```
- 在 `Verify team membership through Chromium and IM` 步骤中：
  - 缓存命中（`steps.playwright-cache.outputs.cache-hit == 'true'`）时执行 `npx playwright install-deps chromium`（仅装系统库，跳过数百 MB 浏览器下载）；
  - 缓存未命中时执行原 `npx playwright install --with-deps chromium`；
  - 随后无条件执行原 `npx tsx tests/team-membership.browser.ts`。
- 键绑定 `src/IM/frontend/package-lock.json` 哈希，Playwright 版本升级时自动失效重装，零陈旧风险。

### 4. `TypeScript backend tests` 从 4 分片扩至 6 分片
- 将 `ci.yml` `backend-tests` 的显示名更新为 `TypeScript backend tests (${{ matrix.shard }}/6)`、`matrix.shard` 从 `[1, 2, 3, 4]` 改为 `[1, 2, 3, 4, 5, 6]`，命令改为 `pnpm test --shard=${{ matrix.shard }}/6`（仓库 ruleset 无硬编码 `/4` required check）。
- 依据实测总 vitest 净耗时 ~1,015s（当前 4 分片中 Shard 4 高达 355s / 总 448s），扩至 6 分片后单分片最长 vitest 降至 ~180–220s，端到端墙钟从 ~7.5 分钟压缩至 ~4–4.5 分钟；`vitest` 分片覆盖 100% 等价。

### 5. `iOS test` 与 `iOS archive` 缓存 SwiftPM `SourcePackages`
- 在 `ios-test` 与 `ios-archive` 中，位于现有 `npm-cache` 步骤之后、`Run iOS test` / `Run iOS archive` 之前增加 `actions/cache@v4`：
  ```yaml
  - name: Cache SwiftPM source packages
    uses: actions/cache@v4
    with:
      path: /tmp/nano-ios-build/SourcePackages
      key: ios-spm-${{ runner.os }}-xcode-26.4.1-${{ hashFiles('src/IM/ios/NanoIM.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved') }}
  ```
- 键同时绑定 `runner.os`、Xcode 版本（`xcode-26.4.1`）与 `Package.resolved` 哈希，仅缓存 SwiftPM 源码检出目录（`GRDB.swift`、`swift-cmark`、`swift-markdown`），不缓存 `Build/` 编译产物，避免增量编译脏缓存与 Xcode 升级不兼容风险。

## 接口与数据流

- `scripts/ci_change_scope.py` 输出新增第 7 个布尔键 `eval_tests`（共 7 键：`repo_contracts`、`backend_tests`、`eval_tests`、`frontend`、`desktop`、`ios_test`、`ios_archive`）。
- CLI 参数与退出码语义保持完全向后兼容。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 不改动 `src/IM/frontend/` 业务代码；仅在 CI 中为 `Frontend checks` 增加 Playwright 浏览器下载缓存并排除非资产 `README.md` | `Frontend checks` 继续运行全部 `tsc`、`vite build`、Chromium 会员测试与 `vitest` |
| `Desktop (macOS)` | `platform-exempt` | 不改动 `apps/desktop/` 代码；`desktop-candidate.yml` 仅排除非资产 `*.md`（保留 `packages/*/assets/**/*.md`），`Desktop wire contracts (macos-15)` 触发面与用例不变 | `test_ci_change_scope_contract.py` + `desktop-candidate.yml` YAML 校验 |
| `Desktop (Windows)` | `platform-exempt` | 同上，`windows-candidate.yml` 仅排除非资产 `*.md`（保留 `packages/*/assets/**/*.md`），`Desktop wire contracts (windows-2025)` 触发面与用例不变 | `test_ci_change_scope_contract.py` + `windows-candidate.yml` YAML 校验 |
| `iOS` | `platform-exempt` | 不改动 `src/IM/ios/` 业务或脚本代码；仅在 CI `ios-test`/`ios-archive` 中缓存 SwiftPM 只读 `SourcePackages`（键控 `Package.resolved`） | `test_ci_change_scope_contract.py` + 远端 `iOS test` / `iOS archive` 实跑 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/` 代码或发布产物；`backend-tests` 扩至 6 分片且 `evals/` 细粒度分流经动态跨包引用扫描守卫 | `test_ci_change_scope_contract.py` + 远端 6 分片 `backend-tests` 全量实跑 |

## Spec Delta

`no spec delta`（仅修改 CI 工作流、路径分流脚本、对应契约测试与开发测试文档，不改变任何产品包运行时契约）。

## Milestone 拆分

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1-ci-precision-and-caching` | — | — | `scripts/ci_change_scope.py`、`.github/workflows/{ci,desktop-candidate,windows-candidate}.yml`、`tests/contract/test_ci_change_scope_contract.py`、`docs/development/testing.md` | `[reviewer]` 核实非运行资产 `.md`、`evals/` 细粒度分流、Playwright/SwiftPM 缓存、6 分片接线与零权威性损失；<br>`[worker]` `test_ci_change_scope_contract.py` 全过（含动态跨包 `evals/` 引用扫描）、`ruff`、`docs-check`、`check_platform_parity` 全过，且因改动 `ci.yml`/`ci_change_scope.py` 本 PR 自身在远端自动触发全量 CI 验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `G1-ci-scope-and-workflow-review` | 1) 非运行资产 `.md` 排除规则与 `evals/` 细粒度分流是否存在任何漏测盲区（特别是随包 `assets/**/*.md`、`tests/**`、`base_repo/**`、`packages/` 对 `evals/` 的真实引用及 `desktop-candidate`/`windows-candidate` YAML 路径优先级）？<br>2) `ci.yml` 6 分片、`eval_tests` 内联步骤、Playwright 缓存条件分支与 SwiftPM 缓存路径/key 是否正确、健壮且零脏缓存风险？<br>3) `test_ci_change_scope_contract.py` 与 `docs/development/testing.md` 是否与实现完全一致？ | `change-code-review` | 检查冻结 diff、运行 `pytest -q tests/contract/test_ci_change_scope_contract.py tests/contract/test_change_skill_archive_contract.py`、`ruff`、`./scripts/docs-check` 及解析验证全部修改后的 YAML 工作流文件 |
