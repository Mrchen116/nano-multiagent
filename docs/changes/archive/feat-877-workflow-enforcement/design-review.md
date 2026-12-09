# feat-877: 强制执行开发流程与 PR 变更单元门禁 — Design Review

## Round 1

### Metadata

- **reviewer_target**: 独立 Gate 2 Design Reviewer（subagent `f2ba2b58-2202-4cec-832e-66138e7f66dc`），受审对象为 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/unit-feat-877-workflow-enforcement`（分支 `unit/feat-877-workflow-enforcement`，staged `spec.md`、`design.md`、`M1-workflow-enforcement/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 设计审查（无历史 Round），同步按 `agent-context-review` 设计模式审查 `AGENTS.md` / `change-workflow.md` / `.github/pull_request_template.md` 涉及的模型可见规则与上下文交互。
- **started_at**: `2026-12-06T01:54:13+09:00`
- **completed_at**: `2026-12-06T02:01:15+09:00`
- **duration**: `7m02s`

### Verdict

**Issues Found** — `1 CRITICAL` / `3 WARNING`（另有 `2` 条非阻塞 Recommendation）

### Coverage 与证据

- **现状断言核实（已对照真实源码与文件统计）**：
  - `AGENTS.md` 实测 `70` 行 / `7,694` 字节，`CLAUDE.md` 适配与 `120` 行 / `12 KiB` 预算已在 `scripts/docs_check.py:21-22,893-940` 核实；当前 `./scripts/docs-check` 在受审 worktree 通过（`244 maintained Markdown sources, 75 required routes`）。
  - `docs/development/change-workflow.md` 实测 `59` 行；`.github/` 下确无 `pull_request_template.md`（仅 `ISSUE_TEMPLATE/`、`labels.json`、`workflows/`）。
  - `scripts/check_change_unit_archived.py` 实测 `101` 行，仅校验 `unit/` 与 `codex/<type>-*` 分支的目录位置；`.github/workflows/ci.yml:13-23` 的 `jobs.archive` 确无 `needs`、无 `pip install`、默认浅克隆 `actions/checkout@v4` 且仅传 `GITHUB_HEAD_REF`。
  - `tests/contract/test_change_skill_archive_contract.py` 实测 `141` 行；`docs/changes/feat-877-workflow-enforcement/M1-workflow-enforcement/.gitkeep` 存在且为 `0` 字节骨架。
  - 独立仓 `/Users/czj/Repos/dev-workflow-skills/skills/dev-workflow/SKILL.md:3` 已核实更新为“项目规则要求或用户要求按开发体系推进……”，正文未加啰嗦教程。
- **架构职责与复用判断**：
  - `scripts/check_change_unit_archived.py` 保持纯 Python 标准库实现、不直接 `import check_platform_parity` / `docs_check`（后者依赖 `yaml`、`markdown_it`，见 `scripts/docs_check.py:18-19`）的边界判断合理，确保 `jobs.archive` 维持无依赖、无 `needs`、快速失败的职责定位；只需避免跨脚本复制时遗漏 `core.quotepath`、重命名与 `base_ref` 斜杠分支边界（见 `R1-W2`）。
  - 历史归档不回改、仅在 PR 门禁校验当前 unit 的职责边界合理，避免破坏既有历史目录命名差异。
- **用户约束与需求覆盖**：
  - 用户明确否决项均已遵守：`AGENTS.md` 不写“按阶段先 `read_file` 对应 `SKILL.md`”教条，也不内联 Agent 自选小修白名单；独立仓仅调 `dev-workflow` description。
  - 用户第 3 轮新增的中文 PR 模板需求已纳入 Decision 3 与 M1，但模板与现有 `check_platform_parity.py` 及新 `No-Unit-Reason:` 解析器之间的交互存在静默绕过风险（见 `R1-C1`），且常驻入口缺少 PR 模板指针（见 `R1-W3`）。
  - 开源贡献者友好性方面，保持单一权威源不复制通用流程正文方向正确，但需明确改写既有 `## 什么时候不建 unit`（见 `R1-W3`）并在文档与报错中公开 Fast-close 识别标记与 `design-review.md` 结论约定（见 `R1-W1`）。
- **Agent Context 设计模式审查（并入本轮）**：
  - **受审范围**：静态常驻规则 `AGENTS.md` → 按需加载 `dev-workflow/SKILL.md` → `docs/development/change-workflow.md` → 交付模板 `.github/pull_request_template.md` 组成的首轮与交付期上下文链路。
  - **已确认设计缺陷（CONFIRMED）**：详见 `R1-W3`（1. `docs/development/change-workflow.md:5-7` 既有 `## 什么时候不建 unit` 与 `dev-workflow/SKILL.md:8,11` 仍保留“无需对齐的小修直接改 / 见通用流程判据”，若未在 `AGENTS.md` 与 `change-workflow.md` 显式清除并声明本仓覆盖关系，当轮 Agent 会读到直接矛盾的小修授权；2. `AGENTS.md` 未在既有 PR 基线行给出 `.github/pull_request_template.md` 短指针，CLI 创建 PR 时常驻上下文不可达）。
  - **实现后观察交接**：因尚无实现代码，本轮仅做静态方案判断；实施后由 `## 本次审查安排` 的 `agent-context-review` 在最终冻结 diff 上通读完整的 `AGENTS.md`、`dev-workflow/SKILL.md`、`docs/development/change-workflow.md` 与 `.github/pull_request_template.md` 组合正文，核实无冲突小修豁免出口、无冗余说教、预算在 `120 行 / 12 KiB` 内且 PR 模板规则在常驻入口可达。
- **契约增量、五端对齐矩阵、原型边界与 Milestone**：
  - `no spec delta` 已对照 `docs/specs/README.md` 核实：本 unit 仅改动仓库治理文档、PR 模板与 CI 工程门禁，不涉及 `im` 或 `gateway` 运行时产品行为，结论成立。
  - `## 五端对齐矩阵` 5 行平台名与 `platform-exempt` 处置均通过 `scripts/docs_check.py` 校验，理由充分。
  - 本 unit 无用户界面/交互设计决定，不生成 `prototype.html` 符合原型边界。
  - 一次性部署迁移为“无”，适用。
  - `M1-workflow-enforcement` 范围与退出标准基本闭合，待随以下 4 个问题同步补充对应条款与契约测试。

### 历史问题闭环

无（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] `.github/pull_request_template.md` 与 `check_platform_parity.py` / `No-Unit-Reason:` 解析存在静默绕过门禁漏洞

- **位置**：`design.md` 关键决策 3（L66, L68）与关键决策 4（L78）
- **证据**：
  - 核查现行 `scripts/check_platform_parity.py:23-25,106-110`：`EXEMPT_LINE_RE = re.compile(r"Platform-Parity-Exempt:\s*(?P<reason>\S.*)$", re.MULTILINE)`，**无行首锚点，也不剥离 HTML 注释 `<!-- ... -->`**。
  - `design.md` L68 计划在 `.github/pull_request_template.md` 第 3 区块提示“关联五端对齐矩阵 / `Platform-Parity-Exempt`”。只要模板中出现任何包含 `Platform-Parity-Exempt:` 后跟非空字符的占位或注释说明（例如 `<!-- Platform-Parity-Exempt: 若适用请填写 -->` 或 `` `Platform-Parity-Exempt: <理由>` ``），所有通过 GitHub 网页模板创建且未删掉该提示的 PR 都会命中 `_has_explicit_exemption == True`，**静默瘫痪全仓五端对齐门禁**。
  - 同理，`design.md` L66 在模板第 1 区块要求“或按门禁要求填写 `No-Unit-Reason: <理由>`”，而 L78 仅约定 `^No-Unit-Reason:\s*\S+`：若模板含未注释占位行（如 `No-Unit-Reason: <填写理由>`），非 unit 代码 PR 不改该行即可凭占位符绕过豁免理由校验；若模板写成 Markdown 列表项（`- No-Unit-Reason: ...`），贡献者按模板如实填写后又会因严格 `^` 行首锚点被误拦。
- **未修后果**：下游按当前方案实现 PR 模板后，极高概率在合并当日即导致全仓已有五端门禁静默失效，或导致 `No-Unit-Reason:` 占位符绕过 / 合法列表写法被误杀。
- **修订要求**：
  1. 在 Decision 3 中明确约束：`.github/pull_request_template.md` **禁止**在任何可见文本或 HTML 注释中出现 `Platform-Parity-Exempt:` 后跟非空文本（如需提及，仅使用无冒号标识符并链接至 `docs/development/change-workflow.md#五端对齐矩阵`）；`No-Unit-Reason:` 示例须置于 HTML 注释内且不留未注释占位行。
  2. 在 Decision 4 中明确：`check_change_unit_archived.py` 匹配 `No-Unit-Reason:` 前先剥离 HTML 注释（`<!--[\s\S]*?-->`），允许可选列表前缀（如 `^\s*(?:[-*]\s+)?No-Unit-Reason:\s*(?P<reason>.+)$`），并拒绝纯占位值（如 `<...>`、`TBD`、`N/A`、`无` 等）。
  3. 在 M1 退出标准中补充强制契约测试：将未编辑的原始 `.github/pull_request_template.md` 正文分别传入 `check_change_unit_archived.py` 与 `check_platform_parity.py`，断言二者均**不会**误判为已声明豁免。

#### `R1-W1` [WARNING] Fast-close 识别词表与 `design-review.md` 末轮 Verdict 提取规则脱离本仓真实归档格式，会误杀合法 PR 并存在未闭环误放风险

- **位置**：`design.md` 关键决策 4（L89–90）与风险 2（L153–154）
- **证据**：
  - **Fast-close 误杀**：抽样核查本仓 `docs/changes/archive/` 中编号 `>= 700` 的 `25` 个真实 fast-close 归档 unit，L89 仅匹配 `as-built` / `事后形成` / `实现完成后` 会漏判 **10/25（40%）**；在近期 `>= 800` 的 `9` 个 fast-close unit 中仍漏判 **3/9（33%）**：
    - `docs/changes/archive/bugfix-802-ci-feedback/design.md`（`# bugfix-802 实现记录` / `本文在实现后整理`）
    - `docs/changes/archive/bugfix-861-mac-markdown-scrollbar/design.md`（`# bugfix-861：事后设计记录` / `本文在实现和复验后整理`）
    - `docs/changes/archive/perf-864-thread-pages-thumbnails/design.md`（`# 快速开发后的实际设计`）
    且 `change-fast-close/SKILL.md:16` 仅写“design 明示事后形成”，并不强制固定字面词。
  - **`design-review.md` 末轮 Verdict 格式覆盖不足与作用域歧义**：
    - 核查本仓 `>= 800` 的全部 `26` 份真实 `design-review.md`，除 `### Verdict`、`Verdict:`、`结论:` 外，还存在 Markdown 表格行（`feat-835`、`perf-832`：`| Verdict | Approved... |`）、无 `Verdict` 词头的加粗列表项（`feat-829`：`- **Approved · 0 CRITICAL / 0 WARNING**`；`perf-838`：`- **Approved**。0 CRITICAL，0 WARNING。`）以及 `**Verdict — Approved**` / `- Verdict 为 **Approved**`（`feat-867`、`perf-856`、`refactor-840`）。按 L154 描述的提取方式会漏掉其中 `4–7` 份近期真实报告。
    - L90 未明确“结论区域”与“整轮正文”的边界：若负向排除 `Issues Found` 扫描整个末轮 `## Round`，多轮复审在 `mode_reason` 或 `### 历史问题闭环` 中提及“Round 1 结论为 Issues Found”会被误杀；若正向匹配 `Approved` 扫描整轮（含 `### Author Resolutions` 或末轮后的非 Round `## ` 附录如 `bugfix-763`），未闭环轮次正文提及“待下轮 Approved”则可能误放。
- **未修后果**：合法的 `change-fast-close` 与真实独立 `change-design-reviewer` 产出的 PR 会在 CI 被反复误拦；反之未闭环设计审查存在被正文提及 `Approved` 误放的缝隙。
- **修订要求**：
  1. 扩充 Fast-close 前 20 行声明匹配覆盖本仓真实常用写法（如 `as-built`、`事后设计`、`事后形成`、`事后整理`、`事后补齐`、`实现后整理`、`实现后形成`、`实现后记录`、`实现完成后`、`实现和复验后整理`、`快速开发.*设计`、`快修后`），同时在 `docs/development/change-workflow.md` 与 CI 报错中明确推荐标准标识（如 `As-built Design` / `事后形成`）。
  2. 明确 `design-review.md` 末轮 Verdict 提取窗口：取最后一个 `## Round` 标题至下一个 `## ` 标题（若有）或文末的范围；若其中存在 `### Verdict` / `### 结论` / `### Conclusion` 子节则仅检查该子节，否则检查该轮首个 `### ` 标题之前的头部摘要区（兼容列表与元数据表格，同时隔离 `### 历史问题闭环` 与 `### Author Resolutions`）；在窗口内校验存在未被否定的 `\bApproved\b` 且不含 `Issues Found` / `Changes Requested` / `Rejected`（已实测匹配全部 `26/26` 份 `>= 800` 真实样本）。

#### `R1-W2` [WARNING] `check_change_unit_archived.py` 的 Git diff 解析与路径分类存在 4 处确定性边界缺陷

- **位置**：`design.md` 关键决策 4（L76, L79–82）与接口表（L120）
- **证据**：
  1. **非 ASCII 文件名引号转义**：本机及默认 Git 配置 `core.quotepath=true`，且本仓已追踪多份中文路径文档（如 `"docs/archive/.../\347\263\273\347\273\237\346\217\220\347\244\272\350\257\215.md"`）。未传 `-c core.quotepath=false` 或 `-z` 时，输出的带引号字符串既不以 `docs/` 开头也不以 `.md` 结尾，会导致纯中文文档 PR 被误判为代码变更而拦截（对照 `scripts/docs_check.py:156-158` 已专门使用 `-z` 规避）。
  2. **重命名格式失配**：Git 默认开启 rename 检测，`git diff --numstat` 输出 `{old => new}` 而 `--name-only` 仅输出 `new`，`--name-status` 输出三列 `R100\told\tnew`。若未统一用 `-z` 解析重命名的源/目标路径，重命名代码文件会在行数汇总时漏匹配为 `0` 行，或遗漏涉及 `packages/product-contracts/` 的移入/移出重命名。
  3. **随包运行时 Prompt / Skill `.md` 被误放为纯文档**：L76 对所有 `*.md` 一律纯文档放行，但本仓 `packages/personal-assistant/assets/skills/**/SKILL.md`、`packages/dsh-integration/assets/interactive-ui/prompt.md`、`packages/dsh-integration/assets/auto/**/policy.md` 均为随包分发的运行时资产，且 `docs/development/change-workflow.md:35` 明确定义随包内置 Skills 为“模型与用户可见的产品契约面”。不将其从纯文档排除，会使修改随包运行时 Skill/Prompt 的非 unit PR 零门禁直接放行。
  4. **包内测试目录与 Rust 测试文件漏识别**：L81 的“`tests/` 目录下”若按顶层前缀实现，会漏掉本仓实际使用的 `apps/desktop/tests/im_auth.rs`、`apps/im-server/tests/*.test.ts`、`packages/*/tests/*` 以及 `apps/desktop/src/local_wire_tests.rs`、`.../tests.rs`，导致极窄小修补单测时被误判为“新增功能代码文件”。
- **未修后果**：中文文档 PR 被误杀、重命名文件绕过行数/契约阈值、随包 Skill/Prompt 运行时行为变更绕过门禁、包内极窄小修补单测被误杀。
- **修订要求**：
  1. 明确所有 `git diff` 调用使用 `-z`（如 `git diff --numstat -z` 与 `git diff --name-status -z`）规范解码非 ASCII 路径及重命名源/目标双路径，并以同一份解析结果驱动文件数、行数、新增文件与 `packages/product-contracts/` 判定。
  2. 纯文档判定（`docs/` 或 `.md`）显式排除随包运行资产路径（如 `packages/*/assets/`、`apps/*/assets/`），确保运行时 Skill/Prompt 改动走正常代码门禁。
  3. 测试路径判定改为按路径段匹配 `"tests" in Path(path).parts` 并兼容 `_tests.rs` / `tests.rs` 命名。
  4. `--base-ref` 探测逻辑明确：只要未以 `origin/` 开头，即优先探测 `origin/<base_ref>` 再回退 `<base_ref>`（避免漏掉带 `/` 的目标分支名如 `release/v1.0`）。

#### `R1-W3` [WARNING] `AGENTS.md` 与 `docs/development/change-workflow.md` 存在小修豁免权冲突，且常驻入口缺少中文 PR 模板指针（含 Agent Context 设计审查）

- **位置**：`design.md` 关键决策 1–3（L53–71）、Agent Context 设计（L98–105）及 `## 本次审查安排`（L143）；对照现状 `AGENTS.md:25,36,38`、`docs/development/change-workflow.md:5-7`、`dev-workflow/SKILL.md:8,11`
- **证据**：
  1. **小修自选出口未彻底清除（CONFIRMED）**：现行 `docs/development/change-workflow.md:5-7` 的 `## 什么时候不建 unit` 仍写“小修与 change unit 的判据见 通用流程”，而 `dev-workflow/SKILL.md:8,11` 正文亦保留“只有本次需要记录正式变更时才建立 unit”“无需对齐的小修直接改”。`design.md` Decision 2（L60）仅描述向 `change-workflow.md` “新增三块精炼本地说明”，未要求改写既有 `## 什么时候不建 unit`；Decision 1 亦未明确要求删除 `AGENTS.md:36` 的旧句“符合‘不建 unit’判据的小修可以直接实施”并同步收敛 `AGENTS.md:25` 路由表文案。当 Agent 按 `AGENTS.md` → `dev-workflow` → `change-workflow.md` 读取规则时，后加载文档中的通用小修出口会直接与新红线冲突。
  2. **PR 模板规则在常驻上下文不可达（CONFIRMED）**：`design.md` L71 指出 Agent 使用 `gh pr create` 不会自动加载 GitHub 网页模板，却仅将要求写入 `docs/development/change-workflow.md` 的 `## 收尾`。实际交付时 Agent 常驻可见 `AGENTS.md`（L38 已有 `PR 目标为 develop` 短提醒），未必在执行 `gh pr create` 前重读 `change-workflow.md`，容易继续产出随意的英文或非用户视角 PR 正文。
- **未修后果**：Agent 仍可在多文档交叉处找到“无需对齐的小修直接改”的解释空间；且通过 CLI 创建 PR 时仍会频繁遗漏中文模板和用户侧分点要求。
- **修订要求**：
  1. 明确删除 `AGENTS.md:36` 的“符合‘不建 unit’判据的小修可以直接实施”并收敛 `AGENTS.md:25` 路由描述；同时将 `docs/development/change-workflow.md:5-7` 既有 `## 什么时候不建 unit` 改写为本仓对通用规则的显式覆盖（明确通用小修判据不授予 Agent 自行跳过权，非纯文档变更仅在用户明确指示且满足极窄机械阈值并附 `No-Unit-Reason:` 时才可豁免）。
  2. 在 `AGENTS.md:38` 既有 PR 基线规则行追加一句简短常驻指针（如“创建 PR 统一按 `.github/pull_request_template.md` 使用中文与用户侧语言分点说明变化”），预算增量极小（当前余量 `50` 行 / `4.5 KiB`）且确保所有交付 Agent 必见。
  3. 在 `## 本次审查安排` 明确实施后 `agent-context-review` 的具体检查对象：通读最终 `AGENTS.md` + `dev-workflow/SKILL.md` + `docs/development/change-workflow.md` + `.github/pull_request_template.md` 组合输入，核实无小修自选冲突与 PR 模板常驻可达。

### Recommendations

- **`R1-R1`**：`design.md` 的 `Runbook for Reviewer`（L169）建议注明时序：在 `feat-877` 尚处 `docs/changes/`（归档前）运行 `check_change_unit_archived.py` 应预期返回 `1`（`still active`），在归档到 `docs/changes/archive/` 后复跑应返回 `0`，与 M1 worker 退出标准第 3 条保持一致。
- **`R1-R2`**：`tests/contract/test_change_skill_archive_contract.py` 当前为 `141` 行，扩充覆盖全部新场景时建议按行为合理复用 helper，保持测试文件精炼可读（控制在约 `300–350` 行以内，便于后续维护）。

### Author Resolutions

- **`R1-C1` [Accepted & Fixed]**：已核实 `scripts/check_platform_parity.py:23-25` 确无行首锚点且不剥 HTML 注释。已修订 `design.md` 现状分析、Decision 3（硬禁模板任何正文/注释出现带冒号的 `Platform-Parity-Exempt:`，且 `No-Unit-Reason:` 示例置于 HTML 注释内不留未注释占位行）、Decision 4（匹配 `No-Unit-Reason:` 前先剥离 HTML 注释、允许可选 `-`/`*` 列表前缀并拒绝纯占位值）及 M1 退出标准（增加用原始 `.github/pull_request_template.md` 正文分别断言不触发 `check_change_unit_archived.py` 与 `check_platform_parity.py` 豁免的契约测试）。
- **`R1-W1` [Accepted & Fixed]**：已按真实归档样本修订 `design.md` Decision 4 与 Decision 2：扩充 Fast-close 前 20 行事后声明匹配词表并在文档/报错推荐标准写法；明确 `design-review.md` 末轮 Verdict 提取窗口（末轮 `## Round` 的 `### Verdict/结论/Conclusion` 子节或首个 `### ` 前头部摘要区，排除 `### 历史问题闭环` / `### Author Resolutions`），校验未被否定的 `\bApproved\b` 且不含 `Issues Found` / `Changes Requested` / `Rejected`。
- **`R1-W2` [Accepted & Fixed]**：已修订 `design.md` Decision 4 与接口表：统一采用 `git diff --name-status -z` / `--numstat -z` 解码非 ASCII 路径及重命名源/目标双路径；纯文档判定显式排除 `packages/*/assets/` 与 `apps/*/assets/` 随包运行资产；测试文件判定改为 `"tests" in Path(p).parts` 并补充 `_tests.rs` / `tests.rs`；`--base-ref` 未以 `origin/` 开头时统一先探测 `origin/<base>` 再回退 `<base>`。
- **`R1-W3` [Accepted & Fixed]**：已修订 `design.md` Decision 1、Decision 2、Agent Context 设计及 `## 本次审查安排`：明确删除 `AGENTS.md:36` 旧小修自选句并收敛 L25 路由，改写 `docs/development/change-workflow.md:5-7` `## 什么时候不建 unit` 为显式覆盖；在 `AGENTS.md:38` PR 基线行追加中文 PR 模板常驻短指针；在审查安排明确实施后 `agent-context-review` 组合通读四份文件正文。
- **`R1-R1` / `R1-R2` [Accepted]**：已同步写入 `Runbook for Reviewer` 的归档前/后双时序验证说明，并在 M1 退出标准补充复用 helper 保持测试精炼的要求。


## Round 2

### Metadata

- **reviewer_target**: 同一独立 Gate 2 Design Reviewer（subagent `f2ba2b58-2202-4cec-832e-66138e7f66dc`），复审对象为 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/unit-feat-877-workflow-enforcement` 中修订后的 `docs/changes/feat-877-workflow-enforcement/design.md`（186 行）及 Round 1 `Author Resolutions`
- **review_mode**: `closure`
- **mode_reason**: 本轮修订完全聚焦于闭环 Round 1 全部 4 项问题（`R1-C1`、`R1-W1`、`R1-W2`、`R1-W3`）与 2 项建议（`R1-R1`、`R1-R2`），未改动 `spec.md` 需求边界、核心架构职责、`no spec delta`、五端对齐矩阵或 Milestone 切分；按 `closure` 模式逐条核验历史问题闭环、实测更新后的匹配规则，并检查改动处有无新引入缺陷。
- **started_at**: `2026-12-06T02:03:56+09:00`
- **completed_at**: `2026-12-06T02:05:00+09:00`
- **duration**: `1m04s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`（`0` 条新 Recommendations）

### Coverage 与证据

- **本轮直接核验证据**：
  - 完整通读修订后的 `docs/changes/feat-877-workflow-enforcement/design.md`（L1–186）与 `design-review.md` Round 1 `Author Resolutions`（L112–118），确认 `spec.md` 无改动。
  - 在受审 worktree 实跑 `./scripts/docs-check` 通过（`245 maintained Markdown sources, 75 required routes`）。
  - 将 `design.md` L101 与 L103–104 指定的 Fast-close 正则与 `design-review.md` 末轮 Verdict 提取/判定规则直接对本仓 `docs/changes/archive/` 全部 `>= 800` 真实归档样本实测：Fast-close 命中 **12/12（100%）**，`design-review.md` 末轮 Verdict 命中 **26/26（100%）**。
  - 核对修订后的 Mermaid 总览、关键决策 1–4、Agent Context 设计、CLI/CI 接口表、本次审查安排、风险与回退、Runbook 及 M1 退出标准之间完全自洽，未发现新引入的边界冲突或遗漏。
- **未变更范围（`retained_from: Round 1`）**：
  - 现状文件基线核实、纯标准库无依赖架构边界、`no spec delta` 归属、`## 五端对齐矩阵` 5 端豁免理由、原型边界判断、无一次性部署迁移结论及 `M1-workflow-enforcement/.gitkeep` 骨架均未受本轮修订影响，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | Accepted & Fixed | `design.md` L21 锁定 `check_platform_parity.py:23-25` 约束；L74 将 `No-Unit-Reason:` 置于 HTML 注释内且不留未注释占位行；L76 硬禁模板任何正文/注释出现带冒号的 `Platform-Parity-Exempt:`；L90 明确剥离 HTML 注释、允许 `-`/`*` 列表前缀并拒绝纯占位值；L152、L162–163、L186 已将“原始模板正文喂给两套脚本均不误触发豁免”纳入审查安排与 M1 强制契约测试。 | **closed** |
| `R1-W1` | Accepted & Fixed | `design.md` L67 在文档与 CI 报错中公开推荐标准写法；L101 扩充 Fast-close 前 20 行匹配词表（本轮实测命中 `>= 800` 全部 `12/12` 真实样本）；L103–104 精确定义末轮 `## Round` 的 Verdict 子节/首个 `### ` 前头部摘要区提取窗口、去除反引号/加粗后的独立词 `\bApproved\b` 及否定/拒绝词排除（本轮实测命中 `>= 800` 全部 `26/26` 真实样本，并隔离 `### 历史问题闭环` 与 `### Author Resolutions`）。 | **closed** |
| `R1-W2` | Accepted & Fixed | `design.md` L84 明确 `--base-ref` 非 `origin/` 开头时先探 `origin/<base_ref>` 再回退 `<base_ref>`（兼容含 `/` 分支）；L85 明确使用 `git diff --name-status -z` 与 `--numstat -z` 零字节解码并同步处理 `R*`/`C*` 源/目标路径；L87–88 纯文档判定显式排除 `packages/*/assets/` 与 `apps/*/assets/`；L93 测试文件按 `"tests" in Path(p).parts` 并兼容 `_tests.rs`/`tests.rs`；L186 已全部映射到 M1 契约测试退出标准。 | **closed** |
| `R1-W3` | Accepted & Fixed | `design.md` L57–59 明确删除 `AGENTS.md:36` 旧小修自选句、收敛 L25 路由并在 L38 PR 基线行追加中文 PR 模板常驻短指针；L66 明确改写 `docs/development/change-workflow.md:5-7` `## 什么时候不建 unit` 为对通用自选权的显式覆盖；L109–116 与 L152 明确实施后 `agent-context-review` 须组合通读四份规则/模板冻结正文。 | **closed** |
| `R1-R1` / `R1-R2` | Accepted | `design.md` L178（Runbook）与 L186（M1 worker 退出标准）已同步补齐归档前（返回 `1`）/归档后（返回 `0`）双时序验证，并纳入复用 helper 保持契约测试精炼的要求。 | **closed** |

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

### Recommendations

无。
