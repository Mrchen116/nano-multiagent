# perf-905: 无损 CI 权威性前提下的精准分流与缓存提速

## Relations

- Depends on: `perf-879`
- Blocks:
- Related: `feat-896`, `bugfix-904`, PR #682

## 原始诉求

- 用户观察到纯文档 PR #682（仅修改 `evals/README.md`、`evals/RUN_REPORT_TEMPLATE.md`、`docs/development/evidence.md`、`evals/prospective/README.md`、`evals/prospective/runs/*.md`）仍触发了 `TypeScript typecheck and contracts` 与全部 4 个 `TypeScript backend tests` 分片，提出：
  > “为啥纯文档的PR也要跑这么多CI，当前的CI设计帮我审视下”
  > “先合入本PR，然后优化CI。我的要求是不影响任何CI的权威性的情况下，尽量提速”

## 澄清记录

- Q1（关于优化边界与权威性）：用户在审视完 4 项瓶颈（非运行资产 `.md` 漏判、`evals/` 一刀切全量后端分片、`Frontend checks` 无 Playwright 缓存、`backend-tests` 4 分片偏斜与 iOS SwiftPM 重复拉仓）后明确要求：
  A：在不影响任何 CI 权威性的前提下尽量提速。

## 现状痛点

基于 2026-12-08 真实 GitHub Actions 运行剖面（PR #682 `run 48091081852` 与 `develop` 全量 `run 48083330241`）的实测数据：

1. **非运行资产 `.md` 文档变更误触重型 CI（PR #682 实测 6m12s / ~26 runner-minutes）**：
   - `scripts/ci_change_scope.py` 的 `_is_docs_or_meta()` 仅覆盖 `docs/**` 与根目录 `/*.md`，未与 `scripts/check_change_unit_archived.py` 对齐“非运行资产 `.md` = 纯文档”规则。
   - 修改 `evals/**/*.md` 误触 `repo_contracts + backend_tests`（4 个 vitest 分片 + `backend-checks`，6m12s）；修改 `packages/*/README.md` 或 `apps/*/README.md` 甚至误触后端 4 分片 + Desktop (macOS/Windows) + `desktop-candidate.yml` / `windows-candidate.yml` 候选安装包打包（10–15 分钟）。
2. **`evals/` 改动一刀切触发全仓后端 4 分片 vitest（~6–7.5 分钟 / ~25 runner-minutes）**：
   - `evals/prospective/{dataset,scorer,mcp_server,run}.py`、`evals/triggerbench/*.py`、`evals/**/data/*.json` 等纯 Python/数据改动已由常驻 `tooling`（`pytest` + `ruff`）完整覆盖，却被迫陪跑全仓 400+ 个 IM/Node/DSH 后端 vitest；
   - `evals/prospective/service.ts`、`evals/ui/*.ts`、`evals/triggerbench/service.ts` 等非共享 `evals/` TS 改动只需 `backend-checks`（含 `tsc -p evals/tsconfig.json`）+ `vitest run evals/`（~15s），却被迫陪跑全仓 4 分片后端回归并承受无关分片时序抖动。
3. **`Frontend checks` 缺少 Playwright Chromium 浏览器缓存（实测最高 699s = 11.6 分钟）**：
   - `run 48083330241` 中 `Verify team membership through Chromium and IM` 单步耗时 **480s（8 分钟）**，主要消耗在每次重复 `npx playwright install --with-deps chromium` 下载浏览器。
4. **`TypeScript backend tests` 4 分片负载严重偏斜（实测 Shard 4 达 448s = 7.5 分钟）**：
   - `run 48083330241` 中 4 个分片 vitest 净耗时分别为 `154s / 257s / 249s / 355s`（最慢分片是总计 448s，约为最快分片的 2.3 倍），拉长所有后端 PR 墙钟等待。
5. **`iOS test`（595s）与 `iOS archive`（576s）未缓存 SwiftPM 源码包**：
   - 每次运行在 `/tmp/nano-ios-build/SourcePackages` 重新克隆 `GRDB.swift`、`swift-cmark`、`swift-markdown` 三个外部仓库。

## 目标状态

在**零削弱任何真实依赖校验、零放宽主干全量兜底、零删减任何测试用例**的前提下，达成以下目标：

1. **纯文档 / 评测运行报告 / 包 `README.md` PR**：仅运行 `archive` + `changes` + `tooling`（含 `docs-check`、`check_platform_parity`、`test_eval_suite_readme_contract`、`ruff`），端到端墙钟由 **~6–12 分钟降至 ~60 秒**；同时 `packages/*/assets/**`、`apps/*/assets/**`（随包内置 Skill）与 `tests/**` 下的 `.md` 100% 保持原完整触发面。
2. **非跨包共享 `evals/` PR**：
   - 经实证仅由 `tooling`（`pytest` + `ruff`）覆盖的纯 Python / 数据白名单评测文件（如 `evals/prospective/{dataset,mcp_server,run,scorer}.py`、`evals/prospective/data/**`、`evals/triggerbench/{dataset,judge,run}.py` 等）仅跑 `tooling`（~60 秒）；
   - 其余非跨包共享的 `evals/` 文件（含 `evals/**/*.ts` / `*.js`、`evals/**/tsconfig.json`、`evals/memory/{judge-prompts.json,examples/**}`、`evals/intelligent-ui/**`、`evals/agent_coordination/{primitives.json,cases/**}`、`evals/spec_design_alignment/{dataset.json,cases/**}` 及任何未分类 `evals/` 文件）fail-safe 跑 `tooling` + `backend-checks`（内联执行 `pnpm exec vitest run evals/`，总耗时 **~2.5 分钟 / 单 runner**，不再触发多片全量后端回归）；
   - 被 `packages/` / `apps/` 直接或传递依赖的 `evals/` 文件（`evals/memory/nano-product.ts`、`evals/owner-chat-product.ts`、`evals/memory/dataset.ts`、`evals/eval_common.py`、`evals/pa-eval-rig.ts`、`evals/halo/**`、`evals/dolphinbench/**` 非文档代码）100% 继续触发完整 `backend_tests`，并由传递依赖动态扫描契约测试防漂移。
3. **`Frontend checks`**：热缓存下 `Verify team membership through Chromium and IM` 由 **3–8 分钟降至 ~20–30 秒**，整 job 墙钟稳定在 **~2.5–3.5 分钟**。
4. **`TypeScript backend tests`**：由 4 分片扩至 **6 分片**，消除 Shard 4 长尾（448s → 预计 **~3.5–4.5 分钟**）。
5. **`iOS test` / `iOS archive`**：新增 SwiftPM `SourcePackages` 只读源码缓存，消除每次重复 clone 外部依赖仓库耗时；`desktop-candidate.yml` / `windows-candidate.yml` 排除非资产 `*.md`，不再因修改 `README.md` 触发安装包打包。

## 用户侧验收标准（不变性）

本变更面向内部 CI 流水线与路径分流脚本，对终端产品用户无直接可见变化；面向仓库维护者与贡献者（PR 作者/审阅者）保持以下核心不变性：

### Requirement: CI 权威性与兜底保障不变

#### Scenario: 主干集成与公共基础设施改动仍无条件全量运行
- **WHEN** 触发 `push`（`main` / `develop`）、`merge_group`，或 PR 改动 `packages/product-contracts/**`、`src/IM/shared/**`、`.github/workflows/ci.yml`、`scripts/ci_change_scope.py`、根依赖或未分类路径
- **THEN** 全部 CI 范围开关均为 `true`，执行完整全量门禁，与变更前一致。

#### Scenario: 随包运行资产 `.md` 与跨包被依赖的 `evals/` 代码仍触发完整验证
- **WHEN** PR 修改 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`、`packages/personal-assistant/assets/skills/nano-interactive-ui/SKILL.md`、`evals/memory/nano-product.ts`、`evals/owner-chat-product.ts`、`evals/memory/dataset.ts`、`evals/halo/run.py` 或 `evals/dolphinbench/run.py`
- **THEN** 依然触发与变更前等价的完整 `repo_contracts`、`backend_tests`（以及适用时的 `frontend` / `desktop`）门禁，零漏测。

#### Scenario: 全部既有测试用例与静态契约检查一个不少
- **WHEN** 任意端（`tooling`、`backend-checks`、`backend-tests`、`frontend`、`desktop-contracts`、`ios-test`、`ios-archive`）被触发
- **THEN** 执行的测试集合、契约检查命令与合并阻断语义与变更前完全一致。

## 影响范围

- `scripts/ci_change_scope.py`
- `.github/workflows/ci.yml`
- `.github/workflows/desktop-candidate.yml`
- `.github/workflows/windows-candidate.yml`
- `tests/contract/test_ci_change_scope_contract.py`
- `docs/development/testing.md`

## 迁移与回滚策略

- **无需数据或环境迁移**：新增缓存（`ms-playwright`、`SourcePackages`）均为标准 `actions/cache@v4` 只读加速层，缓存未命中或失效时自动回退到原全量下载逻辑。
- **回滚条件与方式**：若出现任何路径漏测或缓存导致异常，直接回滚本 PR 提交即可立即恢复原 6 开关 / 4 分片 / 无缓存行为；且 `push`（`develop`/`main`）始终全量运行，提供独立兜底防线。
