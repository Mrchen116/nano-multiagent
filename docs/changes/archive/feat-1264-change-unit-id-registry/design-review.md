# feat-1264: Change Unit 编号唯一登记与 Git 冲突防重 — Design Review

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer`（独立审查子 Agent，`ea3a0d12-dbcb-4436-a80a-dbd70af26bf7`）
- **target**: `docs/changes/feat-1264-change-unit-id-registry/spec.md`、`docs/changes/feat-1264-change-unit-id-registry/design.md`（worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1264-change-unit-id-registry`，branch `unit/feat-1264-change-unit-id-registry`，HEAD `cd9e16cf6`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，按规范执行全量审查。
- **started_at**: `2026-12-31T03:27:27Z`
- **completed_at**: `2026-12-31T03:31:59Z`
- **duration**: `4m32s`

### Verdict

**Issues Found** — 0 CRITICAL / 3 WARNING

整体方案方向扎实、职责边界清晰、零额外 CI 触发面且准确避开了锁定的 workflow SHA；但在三类调用方的文件发现口径（含 `.gitignore` 本地残留与未追踪新建 unit）、`scripts/docs_check.py` 两处存量契约落点以及切换过渡指引上存在 3 项需收口的设计缺口，修订后即可进入实施。

### Coverage & Evidence

1. **现状与实际入口核实**
   - `.github/workflows/ci.yml:18-67, 178-246`：核实 `changes` job（`name: Change unit is archived`，`ubuntu-latest`，无 `pip install`）在所有 `pull_request` 上执行 `scripts/check_change_unit_archived.py`；`tooling`（PR）与 `develop-tooling`（`push` to `develop`）执行 `./scripts/docs-check`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py`、`pytest`、`ruff` 与 `scripts/check_source_size.py`。
   - **不扩大 CI 触发面**：核实 `docs/changes/ids/<unit_id>.md` 被 `scripts/ci_change_scope.py`（`DOCS_AND_META_PREFIXES` 含 `"docs/"`、`_focused_change` L483 排除 `docs/changes/*.md`、`candidate_packages` L782+ 不触发任何安装包）、`scripts/ci_typecheck.py:25`（排除 `docs/changes/*.md`）、`scripts/ci_release_evidence.py:36`（`:(exclude)docs/changes/**`）、`scripts/check_change_unit_archived.py:190`（`_is_docs_only_path` 放行 `docs/` 与 `.md`）、`scripts/check_source_size.py:48`（仅检查 `.ts/.tsx/.rs/.swift` 且排除 `docs/` 与 `scripts/`）及 `scripts/ci_develop.py:365`（纯文档 push 不触发 smoke）完全兼容。
   - **不动 `ci.yml` 与 job 名**：核实 `scripts/mini_ios/capacity_retry.py:17,100` 锁定 `ci.yml` blob SHA `9c56885ede26946dd369b7eac4b0616e7eccfb01` 并硬编码匹配 `"Change unit is archived"`；`scripts/ci_develop.py:209` 亦匹配 `"Change unit is archived"`；`scripts/ci_change_scope.py:42-43` 将 `.github/workflows/ci.yml` 与 `scripts/ci_change_scope.py` 列为 `FULL_TRIGGER_FILES`。方案不改这些文件是正确决策。
   - **存量单元数据**：在 `cd9e16cf6` 实测 `git ls-files docs/changes` 共 916 个既有 unit（0 重复 `unit_id`、0 前导零、0 无 slug 目录、0 非法目录名、13 组同数字不同前缀含 `feat-1252-node-credential-privacy` 与 `bugfix-1252-crewden-agent-knowledge`，且已含 `#1060` 改号后的 `bugfix-1262-sidebar-browser-bounds`），加上本 unit `feat-1264` 共 917 个。`design.md` 现状数据准确。
   - **跨脚本影响核查**：
     - `scripts/check_platform_parity.py:167`（`_find_unit_dir`）与引用它的 `scripts/check_desktop_acceptance.py:19,215`：目前仅跳过 `{"archive", "retired"}`，`design.md` 已识别并要求同步排除 `"ids"`，否则修改 `docs/changes/ids/*.md` 的非 `unit/` PR 会把 `docs/changes/ids` 误判为 active unit。
     - `scripts/docs_check.py:177,445,1121`：`_is_active_unit_file` 与 `_unit_directories` 已在 `design.md` 中识别，但遗漏了第 3 处 `_requires_platform_parity_matrix`（L1121）及 `check_change_units`（L461-482）的 `UNIT_NAME` 校验（见 `R1-W2`）。
2. **架构与职责判断**
   - 新增纯 Python 标准库共享模块 `scripts/change_unit_ids.py` 作为唯一规则权威，并由 `check_change_unit_archived.py`（全部 PR，不限 `unit/` 分支）、`docs_check.py`（PR + `develop` push）和 `check_platform_parity.py`（共享 `NON_UNIT_TOP_DIRS`）共同复用，职责清晰、依赖方向单向且满足 `Change unit is archived` job 无 `pip install` 约束与双入口导入（`scripts.change_unit_ids` / 同目录 `change_unit_ids`）。
   - 拒绝单一集中式账本（制造正常并发伪冲突）、拒绝空文件或仅 `<unit_id>` 内容（Git 3-way merge 静默合并导致失效）、拒绝非 `.md` 后缀（破坏现有快捷选路）、拒绝迁移组织/Merge Queue/强制 Issue，均有充分工程依据。
   - 仓库内硬检查与仓库外 GitHub 分支保护/Ruleset 边界划分清晰；严格遵守“不改动外部 `dev-workflow-skills`、不自动修改 GitHub 远端配置”的用户约束。
3. **五端对齐矩阵、审查安排、录屏与原型边界**
   - `## 五端对齐矩阵` 完整包含 `scripts/docs_check.py:109` 要求的 5 个精确平台名，处置均为 `platform-exempt` 且理由与实际改动面一致；Windows 路径与编码兼容方向正确（需补齐写入 `newline="\n"`，见 `R1-W1`）。
   - `## 本次审查安排` 仅选 `change-code-review` 并以完整 diff + 真实 `git merge` 仿真 + `./scripts/docs-check` + `check_change_unit_archived.py` + `ruff` + `check_source_size.py` 作为证据方法：本次不涉及工具语义/返回字段、模型可见状态、随包 Skill/Prompt、前端 UI 或真实产品交付载体，不触发 `product-journey-review` / `agent-context-review` / `frontend-experience-review` 必选红线，审查安排与风险相称。
   - **关键旅程录屏**：不录，且无终端用户可见旅程，判定合理。
   - **原型边界**：无视觉/交互设计决定，不需要原型。
   - **一次性部署提示词**：不涉及运行时/服务端数据迁移，GitHub 外部设置明确只输出手工清单而不自动执行，无需 `deployment-prompt.md`。
4. **Delta-spec 与 Milestone 拆解**
   - 核实 `docs/specs/README.md` 仅涵盖 `IM` 与 `gateway (Node/PA)` 产品运行时包契约，不涵盖仓库开发脚本与 `docs/changes/` 存储约定；`no spec delta` 论证成立。
   - `M1-id-registry` 单里程碑文件范围完整，退出标准清晰覆盖 `[worker]` 与 `[reviewer]` 验证项（需吸收下方 3 项 WARNING 后微调接口与切换清单表述）。

### Issues

#### `R1-W1`（WARNING）：三类调用方的文件发现口径未闭合，存在 `.gitignore` 本地残留误报与新建未 `git add` unit 冲突风险
- **位置**：`design.md` §关键决策 #2（L95）、§接口与数据流（L108-115）
- **证据**：
  - `.gitignore:25-26` 忽略 `.DS_Store` / `**/.DS_Store`，`.gitignore:253-260` 忽略 `docs/changes/**/evidence/**/*.{png,jpg,jpeg,webp,gif}` 及 `docs/changes/archive/feat-569-task-graphs-mvp/M1-task-graphs/evidence/browser/`。在 Nano 日常流程中，unit 归档（`git mv docs/changes/<unit> docs/changes/archive/<unit>`）不会移走被 `.gitignore` 忽略的本地截图目录，导致旧路径下残存非空 `evidence/*.png`；macOS 访问 `docs/changes/ids/` 也会生成 `.DS_Store`。
  - 当前 `design.md` 未明确区分三类调用方的数据源口径：
    1. `check_change_unit_archived.py` 在真实 Git 检出（含 `git worktree`——此时 `.git` 为**文件**而非目录，且不能让 `git rev-parse` 误回退到外层父仓）中究竟传 `git ls-files` 的 `tracked_paths` 还是传 `None`；
    2. `scripts/change_unit_ids.py` 的 `sync` / `check` / `register` 在开发者刚创建新 unit 目录、尚未 `git add` 时的扫描口径：若仅扫描 `git ls-files`，新建未追踪 unit 后运行 `register` + `sync`/`check` 会看不到新目录，甚至被 `sync` 误删刚生成的登记文件；若做裸文件系统扫描而不排除 `.gitignore` 与隐藏文件，则会把归档残留的 `evidence/*.png` 判为 `UNIT_ID_DUPLICATE`（直接阻断 `sync`）、把 `ids/.DS_Store` 判为 `UNIT_ID_REGISTRY_INVALID_FILE`；
    3. `register_unit_id` 仅声明拒绝与已有 `docs/changes/ids/<unit_id>.md` 内容冲突的覆盖，未声明同时拒绝该 `unit_id` 在本地已存在多份重复目录（例如未登记但同时存在 `active` 与 `archive` 同号目录），且未约定写入显式使用 `newline="\n"`（Windows 下 Python `Path.write_text(..., encoding="utf-8")` 默认写出 CRLF `\r\n`）。
- **未修后果**：下游实现极易在“本地因 `.DS_Store`/归档截图残留频繁误报”或“新建 unit 尚未 `git add` 时 `register`/`sync`/`check` 行为矛盾”、以及 Windows 写出 CRLF 登记文件等实际使用场景踩坑。
- **建议修法**：在 `design.md` 明确三类调用方口径与写入契约：
  - `docs_check.py`：固定传 `git ls-files`（tracked only），保证漏 `git add` 在 `docs-check` 和 CI 中必报错；
  - `check_change_unit_archived.py`：当 `repo_root` 为 Git 检出根目录（通过 `git rev-parse --show-toplevel` 解析后等于 `repo_root.resolve()` 判定，兼容 worktree）时传入 `git ls-files`（CI 检出无未追踪文件，与 `docs_check.py` 100% 一致）；仅非 Git 合成测试目录回退文件系统扫描（跳过隐藏目录/隐藏文件与空目录）；
  - `change_unit_ids.py` CLI（`sync` / `check`）：在 Git 检出内使用 `git ls-files -z --cached --others --exclude-standard -- docs/changes`（包含未追踪新建 unit，同时自动忽略 `.gitignore` 残留与 `.DS_Store`），非 Git 目录回退文件系统扫描并跳过隐藏文件/目录；`register_unit_id` 同步校验目标 `unit_id` 在各 scope 下仅对应唯一目录且拒绝 `docs/changes/ids/` 等越界路径；所有登记文件写入统一使用 `encoding="utf-8", newline="\n"`。

#### `R1-W2`（WARNING）：`scripts/docs_check.py` 遗漏 `UNIT_NAME` 共享校验与 `_requires_platform_parity_matrix` 的 `"ids"` 排除，且登记文件异常内容契约未闭环
- **位置**：`design.md` §现状分析（L15）、§接口与数据流（L108-111）
- **证据**：
  - `scripts/docs_check.py:461-482` 的 `check_change_units` 当前负责两类校验：`UNIT_NAME`（目录名必须匹配 `UNIT_DIR_RE`）与 `UNIT_ID_DUPLICATE`。`design.md` L110 列出的 `validate_unit_id_registry` 5 类错误码省略了 `UNIT_NAME`。若 `docs_check.py` 直接委托给 `validate_unit_id_registry` 会丢失 `UNIT_NAME` 守护；若仍各自遍历 `docs/changes/` 又会产生两套目录发现逻辑，且 `check_change_unit_archived.py` 在纯文档 PR 上无法拦住非法 unit 目录名。
  - `scripts/docs_check.py:1117-1129` 的 `_requires_platform_parity_matrix` 仍硬编码 `path.parts[2] not in {"archive", "retired"}`，而 `design.md` L15 仅列出 `_is_active_unit_file` 与 `_unit_directories`。若有人误在 `docs/changes/ids/` 下提交 `design.md`，该处会额外将其误判为 active Full unit 并报出误导性的 `PLATFORM_MATRIX_MISSING`。
  - `design.md` 未明确 `validate_unit_id_registry` 在以下异常输入下的确定性行为：① 登记文件非 UTF-8/符号链接/子目录（须返回 `UNIT_ID_REGISTRY_INVALID_FILE` 而非抛 `UnicodeDecodeError`/`OSError`）；② 内容含多行、空内容或前后空白时的精确判定规则（例如读入统一换行后须严格等于 `f"{unit_dir}\n"`，或单行精确匹配）；③ `unit_id` 存在双目录且登记文件同时存在（手动解错场景）时确定产出 `UNIT_ID_DUPLICATE` + `UNIT_ID_REGISTRY_MISMATCH`（无登记文件时产出 `UNIT_ID_DUPLICATE` + `UNIT_ID_REGISTRY_MISSING`）。
- **未修后果**：实施阶段容易导致 `docs_check.py` 回归丢掉 `UNIT_NAME`、留下第三处硬编码白名单，或在遇到损坏/多行登记文件时出现未捕获异常或判定漂移。
- **建议修法**：将 `UNIT_NAME` 纳入 `validate_unit_id_registry`（统一 6 类错误码）供 `docs_check.py` 与 `check_change_unit_archived.py` 复用；在 `docs_check.py` 全部三处（`_is_active_unit_file`、`_unit_directories`、`_requires_platform_parity_matrix`）与 `check_platform_parity.py:_find_unit_dir` 统一引用共享常量 `NON_UNIT_TOP_DIRS`；在 §接口与数据流补全精确内容格式、非 UTF-8/子目录兜底和重复编号联动报错规则。

#### `R1-W3`（WARNING）：切换过渡指引将“对在途 PR 重跑旧 CI”视为有效动作，与 GitHub Actions 合成 merge commit 机制不符
- **位置**：`design.md` §关键决策 #2（L99）
- **证据**：
  - `design.md` L99 称：“对切换期已有旧绿灯的在途 PR，通过在启用分支保护前对在途 PR 重跑或同步即可低成本过渡。”
  - GitHub Actions 对既有 `pull_request` workflow run 执行 Re-run（重跑）时，仍检出原 run 记录的**历史合成 merge commit `github.sha`**（本仓 `scripts/ci_pr_diff.py` 与 `scripts/mini_ios/capacity_retry.py:100-115` 亦依赖该不可变特性），并不会把 `feat-1264` 合入后的最新 `develop` 重新合并进来。因此仅对在途 PR 重跑旧 CI 既不会运行新版 `check_change_unit_archived.py`，也不会发现该 PR 缺少 `docs/changes/ids/<unit_id>.md`。
  - `spec.md` Q1 与 `design.md` M1 退出标准明确要求交付“开关清单与切换注意点”，此处的错误指引会直接进入交付切换文档。
- **未修后果**：按“重跑旧 run”过渡在途 PR 时，切换窗内的旧绿灯 PR 仍会在缺少登记文件的情况下合入 `develop`，随即触发主干 `Develop tooling` 变红。
- **建议修法**：将切换过渡动作明确修正为：`feat-1264` 合入 `develop` 后、开启分支保护前，在途 PR 需同步/合入最新 `develop`（或推送补齐 `docs/changes/ids/<unit_id>.md` 的新提交，使 GitHub 重新生成基于新 `develop` 的 `refs/pull/<N>/merge` 并执行新版 `Change unit is archived` 检查）。

### Recommendations

- **`R1-R1`（补充极低概率残余边界说明）**：`design.md` L83 提到“若连 slug 也完全相同，则目录内 `spec.md`/`fix.md`/`review.md` 也会冲突”。严格来说，若两条并发 PR 碰巧使用完全相同的 `<type>-<num>-<slug>` 且分别落在不同生命周期目录（如一条为纯文档 PR 建在 `docs/changes/<unit>/`，另一条归档在 `docs/changes/archive/<unit>/`），两边写入相同内容的登记文件且目录路径不重叠，Git 3-way merge 会静默合入并由合后 `Develop tooling` 兜底报 `UNIT_ID_DUPLICATE`。可在决策 #1 风险段补注一句，说明这是为了满足“归档零登记改动”刻意接受的极低概率残余边界。
- **`R1-R2`（实施测试契约提醒）**：`tests/contract/test_test_naming_and_size_contract.py` 对新增测试文件执行 400 行硬上限（CI 阻断），实施 `tests/unit/test_change_unit_ids.py` 时注意控制单文件不超过 400 行（必要时将 Git 合并仿真拆为独立文件）；另外 `tests/contract/test_change_skill_archive_contract.py` 的 `_create_unit` 与 `test_unit_branch_fails_when_unit_is_missing_or_duplicated`（原断言 `"multiple locations"`）以及 `tests/unit/test_docs_check.py:181`（原断言 `codes == {"UNIT_ID_DUPLICATE"}`）均会受全局登记校验前置影响，M1 已将其纳入范围，实施时一并更新断言。
- **`R1-R3`（基线同步提醒）**：审查期间 `origin/develop` 已从 `cd9e16cf6` 前进至 `cea46e45e`（3 笔 CI/Mini 改动，未新增 change unit，存量 tracked unit 仍为 916 个）。实施生成全量历史回填前，建议同步最新 `origin/develop` 再执行 `sync` 生成，避免遗漏合入窗口期新增的 unit。


### Author Resolutions

- **`R1-W1`**: `accepted` — 已在 `design.md` §关键决策 #2 与 §接口与数据流 补齐三类调用方文件发现口径（`docs_check.py` 固定 tracked；`check_change_unit_archived.py` 校验 `git rev-parse --show-toplevel == repo_root.resolve()` 后在 Git 检出内用 tracked、非 Git 目录回退跳过隐藏项与空目录的文件系统扫描；CLI `sync`/`check` 默认 `--cached --others --exclude-standard` 兼顾未追踪新建 unit 与 `.gitignore` 残留）、`register_unit_id` 重复目录/越界路径校验，以及显式 `encoding="utf-8", newline="\n"` 写入契约。
- **`R1-W2`**: `accepted` — 已将 `UNIT_NAME` 纳入 `validate_unit_id_registry`（共 6 类错误码），明确 `docs_check.py` 全部三处（含 `_requires_platform_parity_matrix`）与 `check_platform_parity.py:_find_unit_dir` 统一引用 `NON_UNIT_TOP_DIRS`，并补齐非 UTF-8/符号链接/子目录/多行内容及重复编号联动报错契约。
- **`R1-W3`**: `accepted` — 已在 `design.md` §关键决策 #2 修正切换过渡指引，明确 GitHub Actions Re-run 不会更新合成 merge commit，在途 PR 需同步/合并最新 `develop` 或推送补齐登记文件的新提交以触发新版 `Change unit is archived` 检查。
- **`R1-R1`**: `accepted` — 已在 `design.md` §关键决策 #1 风险段补充“同 `<type>-<num>-<slug>` 跨不同生命周期目录”的极低概率残余边界及合后 `Develop tooling` 兜底说明。
- **`R1-R2`**: `accepted` — 实施时将控制新增测试文件不超过 400 行并同步更新既有测试断言。
- **`R1-R3`**: `accepted` — 实施前将先同步最新 `origin/develop` 再生成全量历史回填。


## Round 2

### Metadata

- **reviewer**: `change-design-reviewer`（独立审查子 Agent，`ea3a0d12-dbcb-4436-a80a-dbd70af26bf7`）
- **target**: `docs/changes/feat-1264-change-unit-id-registry/spec.md`、`docs/changes/feat-1264-change-unit-id-registry/design.md`（worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1264-change-unit-id-registry`，branch `unit/feat-1264-change-unit-id-registry`，HEAD `cd9e16cf6`）
- **review_mode**: `closure`
- **mode_reason**: `spec.md`、核心架构、五端对齐矩阵、审查安排、`no spec delta` 与 Milestone 拆解均未变更；本轮改动严格限定于关闭 Round 1 的 3 项 WARNING（`R1-W1`、`R1-W2`、`R1-W3`）与 1 项可选建议（`R1-R1`）的局部契约消歧，按规范执行 `closure` 复审，未受影响项沿用 Round 1 全量核查证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-31T03:33:49Z`
- **completed_at**: `2026-12-31T03:34:07Z`
- **duration**: `18s`

### Verdict

**Approved** — 0 CRITICAL / 0 WARNING

Round 1 全部 3 项 WARNING（`R1-W1`、`R1-W2`、`R1-W3`）已逐项核实闭环，未引入新冲突或范围漂移；设计方案完备，可进入 Stage 3 实施。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | `accepted`（明确三类调用方发现口径、`register_unit_id` 重复/越界防线及 LF 写入契约） | 已核对 `design.md` §关键决策 #2（L95-99）与 §接口与数据流（L114-128）：`docs_check.py` 固定 tracked；`check_change_unit_archived.py` 校验 `git rev-parse --show-toplevel == repo_root.resolve()` 后在 Git 检出内用 tracked（兼容 worktree `.git` 文件且不爬父仓）、仅非 Git 合成目录回退跳过隐藏项与空目录的文件系统扫描；CLI `sync`/`check` 使用 `git ls-files -z --cached --others --exclude-standard -- docs/changes`（支持 `--tracked-only`），兼顾未 `git add` 新建 unit 与 `.gitignore` 本地残留（`evidence/**/*.png`、`.DS_Store`）；`register_unit_id` 拒绝越界路径与同号重复目录；写入显式声明 `encoding="utf-8", newline="\n"`。 | `closed` |
| `R1-W2` | `accepted`（纳入 `UNIT_NAME`、统一三处 `NON_UNIT_TOP_DIRS`、补全异常输入与重复联动契约） | 已核对 `design.md` §现状分析（L15）与 §接口与数据流（L111, L116-122）：`validate_unit_id_registry` 统一覆盖 6 类错误码（含 `UNIT_NAME`）；`docs_check.py` 全部三处（`_is_active_unit_file`、`_unit_directories`、`_requires_platform_parity_matrix` L1121）与 `check_platform_parity.py:_find_unit_dir` 统一引用共享 `NON_UNIT_TOP_DIRS`；明确非 UTF-8/符号链接/子目录/多行或空白内容的 `UNIT_ID_REGISTRY_INVALID_FILE` 兜底及重复 `unit_id` 联动报 `UNIT_ID_DUPLICATE` + `UNIT_ID_REGISTRY_MISMATCH`/`MISSING`。 | `closed` |
| `R1-W3` | `accepted`（修正切换过渡指引，剔除“重跑旧 run”等效表述） | 已核对 `design.md` §关键决策 #2（L102）：明确 GitHub Actions Re-run 复用原合成 merge commit、不会拉入新版检查；要求在途旧绿灯 PR 通过同步/合并最新 `develop` 或推送补齐 `docs/changes/ids/<unit_id>.md` 的新提交来触发新版 `Change unit is archived` 检查。 | `closed` |

### Coverage & Evidence

- **本轮直接核查**：完整复读修订后的 `design.md`（L1-174）、`spec.md`（确认无变更）与 `design-review.md` 的 `### Author Resolutions`，逐条验证 `R1-W1`、`R1-W2`、`R1-W3` 及可选建议 `R1-R1`（`design.md` L88 已补记跨生命周期同 slug 极低概率残余边界及 `Develop tooling` 兜底）的闭环一致性，未发现新增矛盾或契约回归。
- **未受影响项**：`retained_from: Round 1`（现状与 CI 入口实证、不改 `ci.yml`/`ci_change_scope.py` 与 `capacity_retry.py` SHA 约束、五端对齐矩阵、审查安排与录屏判断、`no spec delta`、Milestone 拆解及外部 Skill/GitHub 配置边界均未发生变化）。

### Issues

无（0 CRITICAL / 0 WARNING）。

### Recommendations

无新增建议（Round 1 `R1-R2` 测试 400 行上限与既有测试适配、`R1-R3` 实施前同步 `origin/develop` 已由作者采纳，留待实施与 Stage 4 核对）。
