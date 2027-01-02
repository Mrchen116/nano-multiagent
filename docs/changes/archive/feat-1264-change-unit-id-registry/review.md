# feat-1264: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1264-change-unit-id-registry/spec.md`、`docs/changes/archive/feat-1264-change-unit-id-registry/design.md`、`docs/changes/archive/feat-1264-change-unit-id-registry/design-review.md`（Gate 2 Round 2 `Approved`）
- executed_base: `e3c0bf186`（初始基线 `cea46e45e`，已于 `6f0d2e467` 同步 `origin/develop @ e3c0bf186`）
- validated_at: `d1547bf63`
- effective_base: `e3c0bf186`
- effective_through: `d1547bf63`（仅追加本 `review.md` 更新，产品脚本/测试/文档源码零变化，保留 Round 1–6 审查结论）
- 整体结论：**Approved**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 唯一编号登记与 Git `add/add` 冲突拦截（含 `#1046`/`#1052` 双向合并、正常并发零冲突、生命周期迁移稳定） | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 1 `full` + Round 2 `closure/patch`） | `pass` | `88fe62d83` 全量核对 917 个 `docs/changes/ids/*.md`（LF 换行、与目录 1 对 1）；`tests/unit/test_change_unit_ids.py` 真实 `git merge` 仿真双向复现 `bugfix-1252` `CONFLICT (add/add)`、`bugfix-1253`/`bugfix-1254` 无冲突并发及 `git mv` 归档不变；`pytest` 184/184 通过 |
| 现有快速检查拦住漏登记、错内容、孤立文件与手动解错（全 PR 路径 + 秒级开销 + 不扩 CI 范围） | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 1 `full` + Round 2 `closure/patch`） | `pass` | `scripts/check_change_unit_archived.py:936-940` 在 `if not is_unit:` 前对全部 PR 跑 `validate_unit_id_registry`；`scripts/docs_check.py` 复用 6 类错误码并在全部 3 处引用 `NON_UNIT_TOP_DIRS`；`scripts/check_platform_parity.py:_find_unit_dir` 排除 `ids`；实测 `change_unit_ids.py check --tracked-only` 0.208s–0.29s、`docs_check.py` 5.724s（相对基线 5.665s +0.059s）；`ci_change_scope.py` 仅触发 `repo_contracts`，不改 `ci.yml` |
| 本仓一键登记/同步与 `.gitignore` 残留防护（不改外部共享 Skill 与 GitHub 配置） | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 2 `closure/patch`） | `pass` | `88fe62d83` 修复 Round 1 F1 后，`register_unit_id` 仅在 `not discovered` 时检查真空气目录，避免归档残留 `evidence/*.png` 误报重复，并覆盖 `refusing to overwrite` 单测；`docs/changes/README.md` 与 `docs/development/change-workflow.md` 写明仓库外 GitHub 开关与切换注意点；未改外部 Skill 或 GitHub 远端配置 |
| 本仓一步式新建自动登记（`new` 命令）与本仓入口更新（不改外部共享 Skill 与 GitHub 配置） | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 3 `patch` + Round 4 `closure`） | `pass` | `b7c560800` 新增 `scripts/change_unit_ids.py new <type> <slug> [--state-dir] [--json]`，与外部 `next_unit_id.py` 共用 `<git-common-dir>/nano-multiagent/change-unit-ids` 锁/计数器协议（独立双 worktree 实测零碰撞、主仓洁净）；`0d8beef16` 修复 Round 3 R3-F1，使 `.agents/skills/feedback-triage-and-fix/SKILL.md` 与 `docs/changes/README.md` 均在目标 worktree 内执行 `new` 并一并提交登记文件；`pytest` 187/187 通过（`test_change_unit_ids.py` 395 行 <= 400） |
| 独立轻量必过检查 `Change unit ID registry`（防切换期旧绿灯、永不跳过、不扩大构建范围） | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 5 `patch`） | `pass` | `f668f6cae` 新增 `.github/workflows/change-unit-id-registry.yml`（`on: [pull_request, merge_group]`、无 `paths`/`branches`/`if` 跳过、浅克隆 `fetch-depth: 1`、最小权限 `contents: read`、不修改 `ci.yml`）；`scripts/ci_change_scope.py` 将其加入 `DOCS_AND_META_FILES`，验证 `docs/changes/ids/*.md` 与该 workflow 均保持 `tooling only`；契约测试 230/230 通过 |
| 对齐通用全局数字规则 `docs/changes/ids/<num>.md`、冻结 13 组历史归档共享数字与 `dev-workflow-skills#4` 跨仓联动 | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，Round 6 `patch` + 跨仓一致性） | `pass` | `d1547bf63` 切换为全局数字 `docs/changes/ids/<num>.md`（904 文件覆盖全部 918 单元，13 组历史已归档跨 type 共享数字严格冻结于 `LEGACY_SHARED_NUMBER_UNITS`，禁止任何新增同 type/跨 type 复用）；真实 Git 合并仿真验证同 type `#1046`/`#1052` 与跨 type `feat-1265`/`bugfix-1265` 均触发 `CONFLICT (add/add)`；跨仓实测 `dev-workflow-skills#4 @ 3b3f614` 的 `next_unit_id.py` 与本仓 `change_unit_ids.py` 产物字节一致、未接入项目零侵入；Nano 231 passed + 共享仓 16 passed |
| 最终契约层增量校对 | `change-code-review`（独立审查子 Agent `6bf61e86-19af-4269-b319-45dda8c505f0`，`corrected-delta`） | `no spec delta` | `docs/specs/` 零改动；本次仅影响仓库开发脚本、轻量门禁 workflow 与 `docs/changes/` 治理文档，无产品运行时或客户端契约变化 |

## Findings 与关闭

| ID | 发现轮次与状态 | 位置 | 摘要与关闭依据 |
|---|---|---|---|
| `F1` | Round 1 `WARNING` (`CONFIRMED`) → Round 2 `closed` | `scripts/change_unit_ids.py:436-457` | 原 `register_unit_id` 无条件遍历目录导致 `.gitignore` 残留（如 `evidence/*.png`）被误判为重复 unit；`88fe62d83` 改为仅在 `not discovered` 且目录真为空时回退，并补充归档残留与 `refusing to overwrite` 回归测试，Round 2 独立复验通过。 |
| `R3-F1` | Round 3 `WARNING` (`CONFIRMED`) → Round 4 `closed` | `.agents/skills/feedback-triage-and-fix/SKILL.md:61-62` | 原步骤在主仓运行 `new` 再建 worktree 会把未追踪目录与登记文件留在主仓且新 worktree 缺失两者；`0d8beef16` 改为先基于 `origin/develop` 建独立 worktree，再在各 worktree 内运行 `new` 并一并提交目录与登记文件，`docs/changes/README.md` 同步对齐，Round 4 独立复验通过。 |

无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：全部 `spec.md` Requirement/Scenario 与 Gate 2 批准的 `design.md` 关键决策均已落实并独立核验。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`（经独立审查者确认）。
- 版本变化后保留 / 补验的判断与依据：`d1547bf63` 之后仅更新本 `review.md`，未修改任何脚本、测试、workflow 或设计契约；已重跑 `check_change_unit_archived.py`、`change_unit_ids.py check --tracked-only`、`docs_check.py` 与 `ruff`。
- 关键旅程录屏（适用时）：不适用（纯仓库开发脚本与 CI 治理变更，无终端用户可见产品界面或交互旅程）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本任务未启动隔离运行栈或外部服务；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1264-change-unit-id-registry` 按 PR 未合入保留规则保留，待 PR 合入 `develop` 后清理。
- 交付范围与剩余事项：提交 PR 至 `develop` 等待审查与合入；配套共享仓通用改动已提交 [dev-workflow-skills PR #4](https://github.com/Mrchen116/dev-workflow-skills/pull/4)；外部 GitHub `develop` 分支保护/Ruleset 开关（要求 `Change unit ID registry` 与 `Change unit is archived`）留待确认后另行操作。
