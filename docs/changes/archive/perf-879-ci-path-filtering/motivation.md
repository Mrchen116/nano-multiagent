# perf-879: 按变更影响面精准触发 CI、拆出轻量校验并提速后端分片

## Relations

- Related: feat-877

## 原始诉求

> ok，独立仓也要推。然后为啥这个改动也要跑这么多CI，我们的CI逻辑是否也应该优化
> 你认真分析下CI优化咋做。要开unit做的
> 注意不能弱化了CI的作用。只是做浪费的时间节省

用户补充决策：
- 关于 `iOS archive` 在 PR 阶段的触发策略：`方案A吧`（主干 `push` 必跑；PR 仅在改动 Xcode 工程、打包脚本、iOS plist/构建配置、`vite.ios.config.ts` 或公共基础设施时跑，普通 Swift 代码 PR 跑 `iOS test`）。

## 澄清记录

- Q1: CI 优化的核心原则是什么？
  A: 绝不弱化 CI 的质量保护作用，不能通过跳过真实受影响的跨端/契约/浏览器/原生测试来制造加速；只消除无关端陪跑、重复排队、轻量检查被重型构建绑死和缺少依赖缓存带来的纯时间与算力浪费。
- Q2: `iOS archive`（Release IPA 编包，平均 8.4 分钟 `macos-26`）在 PR 阶段应如何触发？
  A: 采用方案 A（与 `docs/development/testing.md` 既有约定一致）：主干 `push`（`develop` / `main`）和 `merge_group` 必跑；PR 仅在改动 Xcode 工程、打包脚本、iOS plist/构建配置（`src/IM/ios/Config/**`）、`vite.ios.config.ts` 或公共构建/契约基础设施时运行，普通 Swift PR 仍运行完整 `iOS test`（含真实 `im-server` contract-server）。

## 现状痛点

基于 GitHub Actions `.github/workflows/ci.yml` 最近 6 次已完成运行（含 `#47547087858`、`#47547017792`、`#47545459547`、`#47544336733`、`#47541862135`、`#47541682155`）的实测基线数据：

- **单次 CI 全量成本**：每次 PR 无条件触发全部 8 个 job，端到端墙钟时间平均 **12.8 分钟**（最长 **16.1 分钟**），单次总计消耗 **53.5 分钟**机器时长（其中 `macos-26` + `macos-15` 占 **24.8 分钟/次**）：
  - `iOS test`（`macos-26`）：平均 **766s (12.8m)**，最长 **963s (16.1m)**
  - `iOS archive`（`macos-26`）：平均 **505s (8.4m)**，最长 **553s (9.2m)**
  - `TypeScript backend and tooling (1/2)`（`ubuntu-24.04`）：平均 **580s (9.7m)**，最长 **726s (12.1m)**（其中 `vitest --shard=1/2` 占 389s，`Typecheck` 50s，`pytest` 30s，`Build` 30s，`inventory:contracts` 26s）
  - `TypeScript backend and tooling (2/2)`（`ubuntu-24.04`）：平均 **598s (10.0m)**，最长 **735s (12.3m)**（其中 `vitest --shard=2/2` 占 434s）
  - `Desktop wire contracts (windows-2025)`：平均 **289s (4.8m)**，最长 **310s (5.2m)**（`Build matching IM and Node` 占 100s）
  - `Frontend checks`（`ubuntu-24.04`）：平均 **253s (4.2m)**，最长 **308s (5.1m)**（`vitest` 187s + Chromium 30s）
  - `Desktop wire contracts (macos-15)`：平均 **215s (3.6m)**，最长 **243s (4.1m)**（`Build matching IM and Node` 占 97s）
  - `Change unit is archived`（`ubuntu-24.04`）：平均 **7s**
- **四大纯浪费根源**：
  1. `ci.yml` 在 `pull_request` 上没有任何路径变更感知，纯文档、Python 工具、单端 UI 或单端后端改动均陪跑全部 8 个重型 job。
  2. 仅需 ~45 秒的纯 Python / 文档门禁（`docs-check`、`check_platform_parity.py`、`pytest`、`ruff`）被绑在 10 分钟的 `backend (1/2)` 中，导致纯文档/脚本 PR 必须装完整 pnpm/npm 并跑完 400 秒 vitest，同时造成 shard 1 额外串行背负 2 分钟静态检查。
  3. 缺少 `concurrency` 自动取消配置，同一 PR 连续推送多次提交时会并存多套完整 8-job 运行，成倍浪费 runner 队列与机时（如近期 `unit/bugfix-875-invalidated-permission` 连续 3 次 push 跑了 3 整套 CI）。
  4. `backend`、`desktop-contracts`、`ios` 均未启用 `pnpm` store 缓存；且 `vitest` 仅拆 2 个分片，即使在必须全量运行后端测试的场景下也要等 ~10 分钟。

## 目标状态

在**保持零质量覆盖损失**（任何受影响的代码、跨包隐式依赖、共享契约、主干 push、未知路径均完整触发对应检查）的前提下，达成以下可验证目标：

- **消除重复排队**：同一 PR 推送新 commit 时自动取消尚未完成的旧 CI run；主干 `push`（`develop` / `main`）与 `merge_group` 永不取消。
- **纯文档 / 归档 / Python 工具 PR 极速反馈**：仅运行 `Change unit is archived` 与独立拆出的轻量 `Docs & Python tooling`（跳过全部 TS/Web/Desktop/iOS 重型端），墙钟目标 **≤ 2 分钟**（对比基线 12.8–16.1 分钟，降低 ≥ 85%）。
- **单端 PR 零无关陪跑（同时保留全仓静态契约保护）**：
  - 仅改 Web 聊天业务页（不触及 `desktop/`、`features/auth/`、`features/settings/`、`chat-list-cache.ts`、`chat-local-db.ts`、`i18n/`、`ios-interactive/`、`open-intelligent-ui/`、`renderer-library.ts` 与共享契约）时，只运行轻门禁 + 并行静态契约检查 + `Frontend checks`（跳过 iOS × 2、Desktop × 2、4 分片 `backend-tests`），墙钟目标 **≤ 5 分钟**；
  - 仅改 PA / Node / DSH / Eval（不触及 `im-server` 与共享契约）时，跳过 `iOS test` / `iOS archive` / `Frontend checks`；
  - 仅改普通 Swift 代码时，运行轻门禁 + 并行静态契约检查 + `iOS test` 并按方案 A 跳过 `iOS archive`（主干 `push` 与打包/工程配置改动仍必跑 `iOS archive`）。
- **全量与后端 PR 同步提速**：拆出轻量 Python/文档门禁、将全仓静态类型与契约校验（含 3 个依赖 Node/pnpm 的契约测试）独立成并行 job、将 `vitest` 从 2 分片扩至 4 分片，并为所有 Node/pnpm/npm job 启用统一缓存，使后端回归墙钟从平均 ~10 分钟降至 **≤ 6 分钟**（稳态热缓存下预计 ~4.5–5.5 分钟）。
- **可测试、Fail-Safe 的路径分流**：用纯标准库脚本统一判定受影响面并由契约测试锁定全部跨包隐式依赖；任何未知路径、基础配置文件或主干 `push` 默认回退为全量运行。

## 用户侧验收标准（不变性）

本变更属于工程 CI 提效（不改变 IM / Gateway / Desktop / iOS 产品运行行为），回归基线面向项目维护者与开源贡献者在 GitHub PR 与主干推送上可观察到的门禁保护结果：

### Requirement: 任何受影响的端与跨包隐式依赖保持与优化前同等的 CI 门禁保护
#### Scenario: 修改 IM 服务端时全部真实消费端继续触发
- **WHEN** PR 修改 `apps/im-server/` 下的代码
- **THEN** CI 继续完整运行 `TypeScript backend`、`Frontend checks`（真实 Chromium + `im-server`）、`Desktop wire contracts`（macOS 与 Windows 真实 `im_auth`）以及 `iOS test`（真实 `contract-server`），保护范围与优化前一致

#### Scenario: 修改跨端前端共享模块时对应宿主端继续触发
- **WHEN** PR 修改 `src/IM/frontend/src/desktop/` 下的代码
- **THEN** CI 同时运行 `Frontend checks` 与 `Desktop wire contracts`
- **WHEN** PR 修改 `src/IM/frontend/src/ios-interactive/` 或 `src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/` 下的代码
- **THEN** CI 同时运行 `Frontend checks` 与 `iOS test`

#### Scenario: 修改共享契约、公共构建基础设施或未知顶层文件时全量兜底
- **WHEN** PR 修改 `packages/product-contracts/`、`src/IM/shared/`、`.github/workflows/ci.yml`、根 `package.json`/`pnpm-lock.yaml`/`pnpm-workspace.yaml`/`tsconfig.base.json`、契约生成脚本，或任何未显式归类的顶层/未知路径
- **THEN** CI 全量运行全部门禁 job，结果与优化前一致

#### Scenario: 主干分支推送与合并队列保持全量兜底
- **WHEN** 代码合入或推送至 `develop` 或 `main`（或进入 `merge_group`）
- **THEN** CI 全量运行包括 `iOS archive` 在内的全部门禁 job，且不会因并发推送取消主干运行

### Requirement: 仓库级轻量治理门禁在每次 PR 与主干推送上永不跳过
#### Scenario: 任意 PR 均执行归档门禁与文档/Python 契约检查
- **WHEN** 任意 PR（包括纯文档、单端或全量改动）提交到仓库
- **THEN** `Change unit is archived` 与独立拆出的 `Docs & Python tooling`（含 `./scripts/docs-check`、`check_platform_parity.py`、纯 Python `pytest`、`ruff check`、`ruff format --check`）必定执行并返回明确结果；涉及生产代码/契约的 PR 同时由并行 `backend-checks` 执行全仓静态契约与依赖 Node/pnpm 的 3 个架构/契约测试

### Requirement: 无关端在 PR 阶段不再陪跑，同 PR 连续推送自动取消旧运行
#### Scenario: 纯文档、Python 工具或单端 PR 精准跳过无关重型端
- **WHEN** PR 仅修改纯文档或仅修改纯本地 Python 工具/契约测试（且未改动 `ci.yml`、受库存扫描脚本或公共基础设施）
- **THEN** CI 跳过 TS backend、Frontend、Desktop、iOS 全部重型 job，并在前置分流日志中明确列出命中与跳过的范围
- **WHEN** PR 仅修改普通 Swift 业务代码（未修改 Xcode 工程/打包脚本/`Config/*.plist`/`vite.ios.config.ts`）
- **THEN** CI 运行 `iOS test`、并行静态契约检查与前置轻门禁，跳过 `iOS archive` 与无关的 Desktop / Frontend / 4 分片 `backend-tests`

#### Scenario: 同一 PR 连续推送新提交自动取消旧 CI 运行
- **WHEN** 同一 PR 分支在前一次 CI 运行未结束前推送新的 commit
- **THEN** 旧的 PR CI run 被自动取消，仅执行最新 commit 的 CI run

## 影响范围

- `.github/workflows/ci.yml`：新增 `concurrency`、极速 `changes` 分流 job、独立轻量 `tooling` job、独立 `backend-checks`（build/typecheck/contracts）+ 4 分片 `backend-tests`、`pnpm` store 缓存，以及各重型 job 的受影响面条件门控。
- `scripts/ci_change_scope.py`（新增，纯 Python 标准库）：集中维护路径 → 受影响 CI job 的精确依赖映射、`-z` Git diff 解析、fail-safe 兜底与 GitHub Actions outputs 输出。
- `tests/contract/test_ci_change_scope_contract.py`（新增）：锁死每条跨包隐式依赖、fail-safe 兜底、`iOS archive` 方案 A 规则、`ci.yml` 接线（含 `concurrency`、`changes` 依赖与条件表达式）。
- `docs/development/testing.md`：更新第 70 行等处关于 CI 触发与分片/归档的简要说明，使其与实际 `ci.yml` 保持一致。

## 迁移与回滚策略

- **行为不变与平滑迁移**：本仓当前 ruleset（ID `16284342`）未绑定任何必需 status check 名称，拆出 `tooling` / `backend-checks` 与调整分片不会阻塞 PR 合并；本 unit 不修改 `jobs.archive` 的名称、触发条件与参数，避免与尚未合入的 `feat-877`（PR #652）产生冲突。
- **降级与回滚**：若未来发现某类路径变更存在未覆盖的跨包依赖，可直接向 `scripts/ci_change_scope.py` 追加对应规则（或在紧急时将分流脚本临时固定输出全量 `true`），也可以单 commit revert `.github/workflows/ci.yml` 与脚本，零数据或状态迁移成本。
