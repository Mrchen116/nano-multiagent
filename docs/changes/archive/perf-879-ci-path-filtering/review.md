# perf-879: Review

## 范围与版本

- **本次问题与需求/设计位置**：
  - 诉求与基准基线：[motivation.md](motivation.md)
  - 技术方案（Gate 2 Round 3 Approved）：[design.md](design.md)、[design-review.md](design-review.md)
  - 审查编组（编组 1，单独立审查者合并承接 `change-code-review` + `performance-review`）：
    1. `scripts/ci_change_scope.py`、`.github/workflows/ci.yml`、`tests/contract/test_ci_change_scope_contract.py`、`docs/development/testing.md` 的零弱化正确性、6 开关解耦、跨目录依赖覆盖、pytest 互补性与缓存接线；
    2. 性能机制、零弱化不变量及本地验证 vs 远端 GitHub Actions 冷/热缓存实测边界。
- **实际 `executed_base` / `validated_at`**：
  - `executed_base`: `3497d9a1041db72f593e9b0f92e73a31b15c0a31` (`origin/develop`)
  - Round 1 `validated_at`: `113f35f9baa75cc935d6143ea8b533c77941d3af`（发现 `CR-1`）
  - Closure `validated_at`: `cfc37ace564b5099c34fd91781dc41c5fa117964`（`CR-1` 关闭并全绿通过）
- **最终 `effective_base` / `effective_through` 与保留依据**：
  - `effective_base`: `3497d9a1041db72f593e9b0f92e73a31b15c0a31`（归档前 `origin/develop` 未前进）
  - `effective_through`: 本 unit 归档提交（相对 `cfc37ace5` 仅新增本 `review.md` 并将 unit 目录移入 `docs/changes/archive/`，代码、CI 配置、测试与文档零变更，独立审查结论全部 retained）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 6 开关路径分流、`scripts/` 6 类白名单、跨包运行时闭包、fail-safe 未知路径兜底、`ci.yml` 接线（`concurrency`、`jobs.archive` 零改动、`tooling`↔`backend-checks` 互补性、4 分片 `backend-tests`、统一 `pnpm` + `${{ runner.temp }}/npm-cache` 缓存、`ios-test`/`ios-archive` 方案 A） | `change-code-review`；独立审查者（subagent `576da078-fad9-4a68-bca3-e23dd4c5c2dc`，未参与实现）；Round 1 `full` → Closure 复验 | `pass` | 核对 `3497d9a1..cfc37ace` 完整 diff；实测 `pytest --co` 集合比对证实 `tooling` (232) + `backend-checks` (20) = 全集 (252)，差集与交集均为空；零 `node_modules` 环境实跑 `tooling` 全部 pytest 232/232 通过（58.80s）；遍历全仓 734 个 `inventory:contracts` 扫描文件 100% 触发 `repo_contracts`；动态源码递归非 `import type` 闭包测试 + 82 项契约测试通过（`test_ci_change_scope_contract.py` 388 行 ≤ 400 行）；`docs-check`、`check_platform_parity.py`、`ruff check/format`、`git diff --check` 全绿；`CR-1` 经 15 组边界路径实测关闭。 |
| 性能提效机制与零弱化不变量 | `performance-review`；同一独立审查者（subagent `576da078-fad9-4a68-bca3-e23dd4c5c2dc`）；静态机制与不变量审查 | `pass`（静态机制与不变量）；远端实测 `unverified`（待 PR Actions 运行） | 本地证实 `concurrency`、纯 Python `tooling` 剥离、`backend-checks` 并行解耦、4 分片 `backend-tests`、统一三平台缓存及 `iOS archive` 方案 A 均守住零弱化不变量。限制：远端 GitHub Actions 冷缓存首跑与热缓存二跑的实际墙钟耗时、分片偏斜及三平台缓存命中率须在 PR 推送后采集；本 PR 因改 `ci.yml`/`ci_change_scope.py` 按兜底规则触发全量跑，单端跳过实测墙钟由契约测试锁死并由后续业务 PR 兑现。 |
| 长期契约层增量核对 | `change-code-review`（独立审查者 `576da078-fad9-4a68-bca3-e23dd4c5c2dc`）；`corrected-delta` | `pass` (`no spec delta` aligned) | 本次仅变更 CI 工作流、路径分流脚本、契约测试与开发测试文档，不涉及 `docs/specs/im/` 或 `docs/specs/gateway/` 产品运行契约，`no spec delta` 准确无误。 |

## Findings 与关闭

| ID | 位置与问题 | 严重度 / 证据状态 | Resolution | 独立关闭依据与版本 |
|---|---|---|---|---|
| `CR-1` | `scripts/ci_change_scope.py:192` `_is_pure_local_script()` 切片前缺少 `path.startswith("scripts/")` 校验，导致 `e2e.sh` / `unknown/e2e.py` / `apps/im/e2e.py` 等非 `scripts/` 路径误判为纯本地脚本并绕过 fail-safe 兜底 | `blocking` / `CONFIRMED` | 补齐 `if not path.startswith("scripts/"): return False`，将匹配收窄至 `e2e-`/`e2e_` 及 `verify_pa_proactivity_24h.py`/`verify_global_agent_proactivity_24h.py`（与 `native.ts:308` 同构），`tests/unit/` 与 `tests/contract/` 补齐 `.py` 后缀限制，新增 4 组回归用例与 `tooling`↔`backend-checks` 4 项 pytest 镜像断言 | `closed` `@ cfc37ace5`：独立审查者实跑 15 组边界路径断言 + 82 项契约测试 + `ruff`/`docs-check`/`git diff --check` 全绿通过 |

存活 findings：`0`。

## 流程收口

- **重要目标和关键设计覆盖**：`motivation.md` 全部不变性 Scenario、`design.md` 全部 3 项关键决策、Gate 2 全部闭环项与实施期 2 项加固均已兑现并经独立复验通过。
- **开放问题 / pending / inconclusive**：无阻塞未决项；远端 Actions 冷/热缓存实际墙钟数据待 PR 推送后观察确认。
- **最终 delta 校对**：`no spec delta`（`aligned`），无需修改 `docs/specs/`。
- **版本变化后保留 / 补验的判断与依据**：`cfc37ace5` 之后仅新增本 `review.md` 并将 unit 移入 `docs/changes/archive/perf-879-ci-path-filtering/`，未改动代码、CI 配置、测试或说明文档；审查结论完全保留，并在归档后复跑 `scripts/check_change_unit_archived.py` 与本地检查。
- **测试资源回收结果**：无常驻服务或临时运行时资源；开发 worktree `.worktrees/unit-perf-879-ci-path-filtering` 按规则在 PR 合入前保留。
- **交付范围与剩余事项**：提交归档并推送 `unit/perf-879-ci-path-filtering`，按中文 PR 模板向 `develop` 创建 PR 交由远端 CI 实测与人工合入。
