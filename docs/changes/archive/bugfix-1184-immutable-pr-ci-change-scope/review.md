# bugfix-1184: 固定 PR CI 不可变变更范围并统一共享变更清单 — 审查记录

- **Change Unit**: `bugfix-1184-immutable-pr-ci-change-scope` (Bugfix lite)
- **Executed Base**: `09e42910ef34ab31d0703135eff41cc1dbc68d69`
- **Pre-Fix Reviewed HEAD**: `fde04cb77c56084ca65d4a6d64b08415f48cfa27`
- **Reviewed HEAD (`validated_at`)**: `bd3b2ed562a08c059dd29849af52c92c6dba3389`
- **Effective Base**: `bfab6cde4af347e1c28fb4d63246ffe4485aa25b`（合入最新 `origin/develop`，增量 10 文件与本单零重叠）
- **Effective Through**: `8645a3188d0e0422edfd3e82e11ff089941b4917`（合入同步提交 + 本归档文档提交）
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `601feddf-944a-4374-9415-82e75f3f7a42`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| 共享不可变 PR 变更清单 (`scripts/ci_pr_diff.py`) | pass | AST 核实纯 Python 标准库；固定以 `base_sha` / `head_sha` 计算 `merge_base..head_sha` 并记录 `tested_sha`；保留重命名/复制两侧路径及 `nanoassistant-docs/references/*.md` 打包例外；非法 SHA 或损坏清单按门禁职责分别 fail-closed / fail-safe，不静默归零 |
| 6 处 PR 门禁与 `.github/workflows/ci.yml` 接线 | pass | `check_change_unit_archived.py`、`ci_change_scope.py`、`ci_mac.py`、`check_platform_parity.py`、`check_desktop_acceptance.py` 与 `test_test_naming_and_size_contract.py` 全部消费共享不可变清单；保持 `tooling` 无 `needs` 并行、非 PR 事件路径与本地 `--base-ref` 兼容；首轮发现的 `ci_mac.py` 隔离模式 `--proof` 顶层导入回归已修复闭环并实跑 `python3 -I - --proof < scripts/ci_mac.py` 退出 0 |
| Git 历史回归测试与文档同步 | no spec delta | `tests/contract/test_ci_pr_diff_contract.py`（396 行）与 `tests/contract/test_ci_mac.py`（388 行）覆盖 #947 合并后重跑、#953 合成合并提交 `HEAD^1` 领先、重命名与提交豁免、坏清单兜底、`ci.yml` 接线与 `python3 -I - --proof` 隔离模式；`docs/development/testing.md` 同步更新，无产品契约 delta |

## 审查发现处置

- `[HIGH][F1]` `scripts/ci_mac.py:11-14`（调用方 `.github/workflows/ci.yml:94`）：模块顶层无条件导入 `scripts.ci_pr_diff` / `ci_pr_diff`，导致 `git show "$PR_BASE:scripts/ci_mac.py" | python3 -I - --proof` 在隔离模式下因无仓根/`scripts/` 路径而报 `ModuleNotFoundError`。已在 `bd3b2ed56` 改为仅在 `main()` 读取 `CHANGE_MANIFEST` 分支内按需延迟导入，并在 `tests/contract/test_ci_mac.py` 新增离线 `test_proof_runs_via_stdin_in_isolated_mode` 回归测试，独立审查复验通过（**closed**）。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
