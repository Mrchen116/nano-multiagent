# feat-877: 强制执行开发流程与 PR 变更单元门禁 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围
- `AGENTS.md`（当前 70 行 / 7,694 字节）：所有编码 Agent（Antigravity / Codex / Claude Code，经 `CLAUDE.md -> @AGENTS.md` 适配）的常驻项目规则入口。当前第 36 行仍保留“符合‘不建 unit’判据的小修可以直接实施”，第 38 行缺少中文 PR 模板指针。
- `docs/development/change-workflow.md`（当前 59 行）：Nano 项目特有的开发流程规则页，面向项目维护者与开源贡献者。当前第 5–7 行 `## 什么时候不建 unit` 仍直接委托通用小修判据。
- `.github/pull_request_template.md`（当前不存在；`.github/` 下目前仅有 `ISSUE_TEMPLATE/`、`labels.json`、`workflows/`）：GitHub PR 默认中文描述模板与本仓 PR 正文结构约定。
- `scripts/check_change_unit_archived.py`（当前 101 行）：CI `Change unit is archived` 门禁脚本，目前仅检查 `unit/` 与 `codex/<type>-<num>-*` 分支，对所有非 unit 分支直接 `Skipping ... return 0`，且不检查归档目录内部闭环产物。
- `.github/workflows/ci.yml`（`jobs.archive`，第 13–23 行）：目前使用默认浅克隆 `actions/checkout@v4`（无 `fetch-depth: 0`），仅传入 `GITHUB_HEAD_REF`。
- `tests/contract/test_change_skill_archive_contract.py`（当前 141 行）：锁定 `check_change_unit_archived.py` 行为与 `ci.yml` 接线的契约测试。

### 既有约束
- `scripts/docs_check.py` 强制 `AGENTS.md` 不超过 `120` 行 / `12 KiB`，`CLAUDE.md` 必须仅含 `@AGENTS.md`。
- `AGENTS.md` 单一权威源红线：通用开发流程正文维护在独立仓 `dev-workflow-skills`，本仓 `docs/development/change-workflow.md` 只维护 Nano 项目特有规则，不复制粘贴通用流程。
- `scripts/check_change_unit_archived.py` 在 `jobs.archive` 中于无第三方依赖的 Python 环境中直接执行（不跑 `pip install`），必须保持**纯 Python 标准库**实现，不能直接 `import docs_check` / `check_platform_parity`（二者依赖 `yaml`、`markdown_it`）。
- `scripts/check_platform_parity.py:23-25,106-110` 使用无行首锚点且不剥离 HTML 注释的 `Platform-Parity-Exempt:\s*(?P<reason>\S.*)$`：若 PR 模板中任意可见文本或 HTML 注释包含 `Platform-Parity-Exempt:` 后跟非空字符，会导致全仓五端门禁静默失效。
- `jobs.archive` 与 `jobs.backend` 并行运行，无 `needs` 依赖，快速失败。
- 仓库内包含中文文件名文档（如 `docs/archive/.../*.md`）以及随包运行时 Markdown 资产（`packages/personal-assistant/assets/skills/**/SKILL.md`、`packages/dsh-integration/assets/**/*.md`），且包内存在多处 `apps/*/tests/`、`packages/*/tests/` 与 `*_tests.rs` / `tests.rs`。
- 不修改历史已归档目录 `docs/changes/archive/*`；新门禁只校验当前 PR 关联的变更与归档 unit。

### 可复用能力
- `scripts/check_platform_parity.py` 中的 PR 基线 diff 与豁免解析思路与 `scripts/docs_check.py:156-158` 的 `git -z` 零字节安全路径解析：**沿用同类模式**，在 `scripts/check_change_unit_archived.py` 内以轻量纯标准库实现，规避 `core.quotepath` 中文路径转义与重命名路径失配。
- `docs/changes/archive/*` 既有归档结构与 `dev-workflow-skills` 模板约定（`change-fast-close/assets/design.md` 及本仓真实 fast-close 写法；`change-design-reviewer/references/report.md` 的 `## Round N` + Verdict 区域）：**直接沿用**，不发明新的元文件。
- `tests/contract/test_change_skill_archive_contract.py`：**直接扩展**以覆盖新门禁、原始 PR 模板防误触发契约和 CI 参数接线。

### 相关历史
- `docs/changes/archive/bugfix-511-unit-archive-ci-guard/`：最初引入 `scripts/check_change_unit_archived.py` 与 `tests/contract/test_change_skill_archive_contract.py`，当时明确保留“非 unit 分支跳过”，导致近期出现多起 `fix/...` 分支修改可见行为/UI 却绿灯合入的绕过案例（如 PR #650）以及 `unit/` 分支漏跑完整流程/审查记录的跳步案例（如 PR #651）。
- `docs/changes/archive/refactor-800-multi-platform-parity/`：引入 `scripts/check_platform_parity.py` 与 `## 五端对齐矩阵`，确立了 `ci.yml` 中 `fetch-depth: 0` + `GITHUB_BASE_REF` / `GITHUB_HEAD_REF` / `GITHUB_PR_BODY` 传参惯例。

## 架构总览

本方案通过**文档规则层（前置约束）+ PR 描述规范层（交付结构）+ CI 机械门禁层（后端硬拦截）**三层协同，确保所有 provider（Antigravity / Codex / Claude Code）与人类开源贡献者都落在同一条可验证轨道上：

```mermaid
flowchart LR
    U["用户自然语言请求 / 排查转修复 / 开源 PR"] --> A["AGENTS.md + dev-workflow\n默认强制流程红线 + PR 模板短指针"]
    A --> B["docs/development/change-workflow.md\n显式覆盖小修自选权 + 开源门禁与模板说明"]
    B --> C[".github/pull_request_template.md\n统一中文用户侧 PR 模板（无自触发豁免串）"]
    C --> D["CI: jobs.archive\nscripts/check_change_unit_archived.py"]
    D -->|"非 unit 纯文档 PR\n(排除 packages/apps runtime assets)"| P1["放行 (Docs-only)"]
    D -->|"unit/* 或 codex/<type>-<num>-*"| V1["唯一归档 + 最小闭环产物校验\n(Full / Bugfix lite / Fast-close)"]
    D -->|"非 unit 代码 PR"| V2["极窄机械豁免校验\n剥离注释 No-Unit-Reason + <=2文件 + <=30行\n+ 无新增功能文件 + 无契约改动"]
```

- **Before**：`AGENTS.md:36` 与 `change-workflow.md:5-7` 留有小修自选口子，`dev-workflow` 仅在用户点名时触发；无统一中文 PR 模板；`check_change_unit_archived.py` 对非 `unit/` 分支直接跳过且不检查归档产物完整性。
- **After**：`AGENTS.md` 删除旧小修自选句、将开发流程提升为首条工作红线并在 PR 基线行挂载中文 PR 模板短指针；`change-workflow.md` 显式覆盖通用小修自选权并面向开源贡献者写清门禁与模板规范；`.github/pull_request_template.md` 统一中文与用户侧语言描述且确保原始模板正文绝不误触发任一豁免正则；`check_change_unit_archived.py` 面向所有修改代码的 PR 强制拦截并精确校验归档闭环产物与极窄豁免边界。

## 关键决策

### 1. `AGENTS.md` 清除小修自选旧句，确立流程首条红线并挂载 PR 模板短指针
- **决策**：
  1. 在 `AGENTS.md` 的 `## 工作红线` 第 1 条明确：本仓凡涉及修改代码、产品行为、UI、契约、脚本或评测的请求，默认一律按开发流程建立 change unit 并沿阶段推进，不以用户是否提及“按开发流程”为前提；排查/运维长对话中途转入改代码时同样适用；是否免建 unit 或改走快速开发须由用户明确提出，严禁 Agent 自行跳过或先改代码后补文档。
  2. 删除 `AGENTS.md:36` 的旧句“符合‘不建 unit’判据的小修可以直接实施”，收敛 `AGENTS.md:25` 路由描述，彻底消除常驻规则内部的自选豁免口子。
  3. 在 `AGENTS.md:38` 既有 PR 基线规则行追加一句简短常驻指针：创建 PR（含 CLI/Agent）统一按 `.github/pull_request_template.md` 使用中文与用户侧语言分点说明变化。
- **理由**：实证表明模型绕过流程的核心诱因是“被动选配措辞 + 自行将 bug/UI 归类为小修”，而 CLI 创建 PR 时常驻上下文缺少模板指针会导致继续输出随意中英文描述；收归判断权给用户且去除啰嗦教程，能在 `120` 行 / `12 KiB` 预算内（当前余量 50 行 / 4.5 KiB）最大化常驻指令信号密度。
- **拒绝备选**：在 `AGENTS.md` 内联“不建 unit 的小修白名单”或逐条写工具调用教程——前者制造滑坡借口，后者冗余低效且已被用户明确否定。
- **风险**：纯文档微调时若用户未说明，Agent 可能多问一句是否建 unit；通过明确范围限定在“修改代码/行为/UI/契约/脚本/评测”与纯文档区分，避免对纯文档笔记过度打扰。

### 2. `docs/development/change-workflow.md` 显式覆盖通用小修自选权，面向开源贡献者自解释
- **决策**：继续将通用方法正文保留在 `dev-workflow-skills`，本仓 `docs/development/change-workflow.md` 做三处精炼更新：
  1. 改写既有 `## 什么时候不建 unit`（L5–7）为**本仓对通用规则的显式覆盖**：明确通用流程的小修判据不授予 Agent 自行跳过权；本仓仅纯文档/研究笔记免建 unit，非纯文档代码改动默认一律建 unit，只有用户明确指示（或开源贡献者提交极窄小修）且同时满足 CI 极窄机械豁免条件并显式附 `No-Unit-Reason:` 时才允许免建 unit。
  2. 新增精炼的**PR 归档与产物门禁**说明：列出 `unit/<type>-<num>-*`（兼容 `codex/<type>-<num>-*`）分支规则、Full / Bugfix lite / Fast-close 各自的最小归档产物及推荐标识（如 Fast-close `design.md` 标题/首部标明 `As-built Design` 或 `事后形成`，`design-review.md` 末轮 `### Verdict` 标明 `Approved`），以及极窄机械豁免的 5 项硬条件与写法示例。
  3. 在 `## 收尾` 明确本仓 PR（含网页与 CLI/Agent 创建）统一按 `.github/pull_request_template.md` 使用中文与用户侧语言分点简述变化。
- **理由**：既守住单一权威源红线、不复制通用流程正文，又堵死 Agent 读完 `AGENTS.md` 后在 `change-workflow.md` 撞回旧小修口子的冲突，同时让未安装 `dev-workflow-skills` 或来自外部 Fork 的开源贡献者仅读本仓文档就能看懂全部 PR 门槛。
- **拒绝备选**：复制整份通用流程到本仓（会与 `dev-workflow-skills` 漂移）；或在新增章节同时保留旧 `## 什么时候不建 unit` 原文（会制造跨节规则冲突）。

### 3. `.github/pull_request_template.md` 统一中文与用户侧语言，且严防误触发门禁豁免正则
- **决策**：新增简洁、高可读性的中文 PR 模板 `.github/pull_request_template.md`，包含 4 个固定区块：
  1. **关联变更单元**：填写 `Change Unit 编号与名称`（如 `feat-877-workflow-enforcement` 及归档路径 `docs/changes/archive/...`）；极窄小修豁免说明放在 HTML 注释内（`<!-- 仅极窄小修豁免时取消注释并填写：No-Unit-Reason: 具体理由 -->`），**绝不留未注释的 `No-Unit-Reason:` 占位行**。
  2. **变更简述（用户视角）**：用中文分点写清对用户/开发者可见的变化，不堆砌内部实现类名或函数名。
  3. **影响范围与多端说明**：简述受影响模块与平台；**禁止在模板任何可见正文或 HTML 注释中出现 `Platform-Parity-Exempt:` 后跟非空字符**（仅通过链接指向 `docs/development/change-workflow.md#五端对齐矩阵`，避免触发 `scripts/check_platform_parity.py:23-25` 的无锚点不剥注释正则）。
  4. **验证情况**：简述实际跑过的本地/真实验证与结果。
- **理由**：彻底统一 PR 的中文用户侧语言表达，同时从根源杜绝模板占位文本静默绕过五端门禁或 `No-Unit-Reason:` 门禁的灾难性漏洞。

### 4. `check_change_unit_archived.py` 全量覆盖代码 PR，采用零字节 Git 解析并贴合真实归档格式
- **决策**：升级 `scripts/check_change_unit_archived.py`（保持纯标准库）在 `jobs.archive` 对所有 PR 生效，按以下精确规则执行：
  1. **分支识别**：若 `head_ref` 为 `unit/*` 或 `codex/<type>-*`（`type ∈ {feat, bugfix, refactor, perf}`），直接进入 **Unit 归档与闭环产物校验**（即使本次 diff 仅含文档，也必须遵守 unit 归档规则）。
  2. **规范 Git Diff 解析（`-z`）与 `--base-ref` 探测**：
     - 解析 `--base-ref`：只要未以 `origin/` 开头，即先用 `git rev-parse --verify --quiet origin/<base_ref>` 探测，命中用 `origin/<base_ref>`，否则回退 `<base_ref>`（支持含 `/` 的目标分支名如 `release/v1.0`）；未提供时默认 `origin/develop`。
     - 使用 `git diff --name-status -z <base_ref>...<head_sha>` 与 `git diff --numstat -z <base_ref>...<head_sha>` 零字节解码，杜绝 `core.quotepath` 中文路径引号转义；对重命名（`R*`）与复制（`C*`）同时提取源路径与目标路径参与契约/代码路径判定，并以同一份解析结果驱动文件数、总增删行数与新增文件检查。
  3. **纯文档判定（排除随包运行时资产）**：
     - 路径满足 `path.startswith("docs/")` 或 `path.endswith(".md")`，**且不命中随包运行资产前缀**（`packages/*/assets/`、`apps/*/assets/`）视为纯文档文件。
     - 对非 unit 分支，若变更列表为空或所有涉及路径（含重命名源/目标）均为纯文档文件，输出明确跳过原因并返回 `0`。
  4. **非 unit 分支的代码变更 → 极窄机械豁免校验**：若存在任意非纯文档文件（代码路径文件），必须同时满足 5 项硬条件：
     - **显式非占位理由**：先剥离 HTML 注释 `<!--[\s\S]*?-->`，在 PR 正文（`--pr-body` / `GITHUB_PR_BODY`）或本 PR 提交说明（`git log --format=%B <base_ref>..<head_sha>`）中匹配 `^\s*(?:[-*]\s+)?No-Unit-Reason:\s*(?P<reason>.+)$`（多行模式），提取的 `<reason>` 去除空白后非空，且拒绝纯占位值（如 `<...>`、`TBD`、`TODO`、`N/A`、`无`、`理由`、`具体理由` 等）。
     - **文件数阈值**：去重后的变更代码路径文件总数 `<= 2`。
     - **变更行数阈值**：变更代码路径文件的 `added + deleted` 总和 `<= 30`（任一代码路径文件为二进制 `- -` 直接判超限失败）。
     - **无新增功能代码文件**：在 `git diff --name-status -z` 中状态为 `A`（Added）的代码路径文件里，除测试文件外不得有任何新增文件；测试文件判定为：`"tests" in Path(p).parts` 或文件名含 `.test.` / `.spec.` 或以 `test_` 开头或以 `Tests.swift` / `_test.rs` / `_tests.rs` / `tests.rs` / `_test.py` 结尾。
     - **无共享契约改动**：变更涉及的任何路径（含重命名源/目标）均不得以 `packages/product-contracts/` 开头。
     全部满足则打印豁免理由与文件/行数统计并放行；任一项不满足则返回 `1`，逐条列出违规项并给出面向开源贡献者的补救指引（改建 `unit/` 分支与归档目录，或收窄到极窄豁免边界内）。
  5. **Unit 归档目录的最小闭环产物校验**：定位唯一归档目录 `docs/changes/archive/<unit_id>[-*]/` 后依次校验：
     - **首文档**：`spec.md`、`fix.md`、`incident.md`、`motivation.md` 至少存在一个去空白后非空的文件；
     - **独立审查记录**：`review.md` 存在且去空白后非空；
     - **路径细分**：
       - **Bugfix lite**：存在非空 `fix.md` 且不存在 `design.md` → 仅要求 `fix.md` + 非空 `review.md`。
       - **Fast-close（事后补 unit）**：存在非空 `design.md`，且其前 20 行包含事后/as-built 设计声明（正则忽略大小写匹配：`as-built`、`事后(?:形成|设计|整理|补齐|记录)`、`实现(?:完成|和复验)?后(?:整理|形成|记录)`、`快速开发.*设计`、`快修后`）→ 要求首文档 + `design.md` + 非空 `review.md`，不要求 `design-review.md`。
       - **事前 Full unit**（其余情况）→ 必须存在非空 `design.md` 和非空 `design-review.md`，且 `design-review.md` 的末轮 Verdict 判定为通过：
         - **窗口提取**：定位最后一个 `^##\s+Round\b` 标题至下一个 `^##\s+` 标题（若有）或文末；若未出现 `## Round` 标题则取全文；在该段内若存在 `^###\s+(?:Verdict|结论|Conclusion)\b` 子节则仅取该子节（至下一个 `^###\s+` 或段尾），否则取该轮首个 `^###\s+` 标题之前的头部摘要区（兼容列表、加粗结论行与元数据表格，同时彻底隔离 `### 历史问题闭环` 与 `### Author Resolutions`）。
         - **结论判定**：在提取窗口内（去除行内反引号与加粗符号后）必须存在独立词 `\bApproved\b`（且不被 `not approved` / `unapproved` / `未\s*approved` / `待.*approved` 否定），且不得包含 `Issues Found` / `Changes Requested` / `Rejected`（忽略大小写）。
- **理由**：在 25 份近期 fast-close 样本与 26 份 `>= 800` 真实 `design-review.md` 样本上已核实该提取与匹配规则的兼容性，避免误杀合法 PR，同时防住未闭环设计审查误放、中文路径误杀、重命名漏算和随包 Skill/Prompt 运行时资产绕过。

## 接口与数据流

### Agent Context 设计（`AGENTS.md` 消费者视角）
- **Consumer**：所有在本仓启动的编码 Agent（Antigravity、Codex CLI、Claude Code），每轮自动加载 `AGENTS.md` 到高优先级系统规则区；随后按需加载 `dev-workflow/SKILL.md`、`docs/development/change-workflow.md` 及交付模板 `.github/pull_request_template.md`。
- **Context Lifecycle**：静态常驻于 `AGENTS.md`（受 `docs_check.py` `120` 行 / `12 KiB` 硬预算约束），与按需读取的项目流程文档和 PR 模板组成完整闭环。
- **Before → After**：
  - *Before*：`AGENTS.md:36` 写“符合‘不建 unit’判据的小修可以直接实施”，`change-workflow.md:5-7` 直接指向通用小修判据，`## 工作红线` 无流程条款，且常驻上下文无 PR 模板指针。
  - *After*：`AGENTS.md` 删除旧小修自选句，在 `## 工作红线` 首条确立默认强制流程红线，并在 PR 基线行追加 `.github/pull_request_template.md` 中文用户侧描述短指针；`change-workflow.md:5-7` 显式覆盖通用小修自选权。
- **Interactions**：与独立仓 `dev-workflow-skills/skills/dev-workflow/SKILL.md` 的新触发描述（“项目规则要求或用户要求按开发体系推进……”）形成首尾呼应，跨文档不存在相互打架的小修豁免出口。
- **Validation**：经 `docs_check.py` 核验预算合规，并在实施后由 `agent-context-review` 通读最终冻结版本中的 `AGENTS.md` + `dev-workflow/SKILL.md` + `docs/development/change-workflow.md` + `.github/pull_request_template.md` 组合正文。

### CLI 与 CI 接线接口（`scripts/check_change_unit_archived.py`）

```bash
python3 scripts/check_change_unit_archived.py \
  --base-ref "$GITHUB_BASE_REF" \
  --head-ref "$GITHUB_HEAD_REF"
```

| 参数 / 环境变量 | 含义 | 默认值 |
|---|---|---|
| `--repo-root` | 待检仓库根目录 | `Path.cwd()`（与既有契约测试 `cwd=repo_root` 兼容） |
| `--base-ref` / `GITHUB_BASE_REF` | PR 基线分支或 Git ref（未以 `origin/` 开头时优先探测 `origin/<base>` 再回退 `<base>`） | `origin/develop` |
| `--head-ref` / `GITHUB_HEAD_REF` | PR head 分支名 | 当前分支或空字符串 |
| `--head-sha` | 待比较的 head 提交 | `HEAD` |
| `--pr-body` / `GITHUB_PR_BODY` | PR 正文（剥离 HTML 注释后检测 `No-Unit-Reason:`） | `""` |

`.github/workflows/ci.yml` 中 `jobs.archive` 更新：
- `actions/checkout@v4` 增加 `with: fetch-depth: 0`；
- `Check change unit` step 传入 `GITHUB_BASE_REF`、`GITHUB_HEAD_REF`、`GITHUB_PR_BODY`，并调用 `python3 scripts/check_change_unit_archived.py --base-ref "$GITHUB_BASE_REF" --head-ref "$GITHUB_HEAD_REF"`。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 本次仅变更仓库开发流程文档、中文 PR 模板与 CI 归档门禁脚本，不触及 `src/IM/frontend/` 或共享契约 | 无 |
| `Desktop (macOS)` | `platform-exempt` | 同上，不触及 `apps/desktop/` 或桌面打包/宿主逻辑 | 无 |
| `Desktop (Windows)` | `platform-exempt` | 同上，不触及 Windows 桌面宿主或打包脚本 | 无 |
| `iOS` | `platform-exempt` | 同上，不触及 `src/IM/ios/` 或原生客户端契约 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 同上，不触及 `apps/node/` 运行时或 CLI 生命周期 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（单独立审查者合并承接） | 1) `check_change_unit_archived.py`、`ci.yml` 与契约测试是否正确拦截非 unit 代码 PR、零字节解析中文/重命名路径、排除随包运行时资产、精确校验 Full/Bugfix lite/Fast-close 归档闭环产物、准确执行极窄豁免阈值与报错提示，且原始 `.github/pull_request_template.md` 绝不误触发 `check_change_unit_archived.py` 或 `check_platform_parity.py` 豁免？<br>2) 组合通读最终冻结版本下的 `AGENTS.md` + `dev-workflow/SKILL.md` + `docs/development/change-workflow.md` + `.github/pull_request_template.md`，从当轮 Agent 视角与开源贡献者视角是否无小修自选冲突、PR 模板规则在常驻入口可达、无多余说教且在 `120 行 / 12 KiB` 预算内？ | `change-code-review` + `agent-context-review`（实施后独立审查） | 核对 `origin/develop..HEAD` 完整 diff 与四份规则/模板正文、`pytest tests/contract/test_change_skill_archive_contract.py`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`ruff check/format`，以及归档前后对本 PR 分支运行 `check_change_unit_archived.py` 的输出 |

## 契约层增量 (delta-spec)

- `docs/specs/im/` & `docs/specs/gateway/`: `no spec delta`（本 unit 变更属于仓库开发流程治理、PR 模板与 CI 工程门禁，不改变 IM 或 Gateway/Node/PA 的任何运行时或用户产品契约行为）。

## 风险与回退

- **风险 1：外部 Fork PR 或浅克隆环境缺少 `origin/<base_ref>`**
  - 缓解：`ci.yml` 的 `jobs.archive` 显式配置 `fetch-depth: 0`；脚本解析 `--base-ref` 时先探测 `origin/<base_ref>` 再回退 `<base_ref>`，解析失败时给出清晰的 Git 上下文诊断报错而非静默放行。
- **风险 2：PR 模板中误写带冒号的豁免关键字导致现有五端门禁或新门禁被静默绕过**
  - 缓解：模板硬禁 `Platform-Parity-Exempt:` 字样且将 `No-Unit-Reason:` 示例置于 HTML 注释内；`check_change_unit_archived.py` 剥离 HTML 注释并拒绝占位值；契约测试直接用原始 `.github/pull_request_template.md` 验证两套脚本均不误判豁免。
- **风险 3：`design-review.md` 末轮 Verdict 格式多样或正文提及历史 `Issues Found` / 未来 `Approved` 造成误判**
  - 缓解：严格截取末轮 `## Round` 的 Verdict 子节或首个 `### ` 前头部摘要区，避开 `### 历史问题闭环` 与 `### Author Resolutions`，并在契约测试覆盖多轮与多种格式样本。
- **回退方案**：纯脚本与文档变更，直接 revert 对应 commit 即可完整恢复，不涉及任何持久化数据或线上服务迁移。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**: 本 unit 仅改动仓库治理文档、PR 模板、Python 门禁脚本与 CI 配置，无常驻服务和产品 UI。Reviewer 直接读取完整 diff 及规则/模板组合正文，运行 `pytest tests/contract/test_change_skill_archive_contract.py`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`ruff check` / `ruff format --check`；并在时序上核实：归档前对本分支运行 `python3 scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/feat-877-workflow-enforcement` 返回 `1`（`still active`），归档到 `docs/changes/archive/` 后复跑返回 `0`。

**验收前置**: 无（纯本地 Python 3.12 + Git + pytest 环境）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-workflow-enforcement` | 落地强制开发流程文档、中文 PR 模板与 CI 归档门禁 | 无 | G1 | `AGENTS.md`, `docs/development/change-workflow.md`, `.github/pull_request_template.md`, `scripts/check_change_unit_archived.py`, `.github/workflows/ci.yml`, `tests/contract/test_change_skill_archive_contract.py` | **[reviewer]** 1) `AGENTS.md` 删除旧小修自选句、确立默认强制流程首条红线并追加中文 PR 模板短指针（无啰嗦教程、无自选小修白名单且在预算内）；2) `docs/development/change-workflow.md` 改写 `## 什么时候不建 unit` 显式覆盖通用自选权，面向开源贡献者清晰交代归档产物要求、极窄豁免与中文 PR 模板规范且不复制通用流程正文；3) `.github/pull_request_template.md` 为清晰中文模板，包含 Unit 编号与名称、用户侧语言分点变化简述及验证/豁免指引，且原始模板正文绝不触发任一门禁豁免；4) CI 门禁对非 unit 代码 PR 拦截、对满足极窄条件的小修放行、对超限/占位豁免拦截、对纯文档（排除随包运行资产）放行、正确解码中文/重命名路径，并对 unit 分支精确区分 Full / Bugfix lite / Fast-close 闭环产物。<br>**[worker]** 1) `pytest tests/contract/test_change_skill_archive_contract.py` 全部通过（合理复用 helper 保持测试精炼，覆盖 unit/非 unit/纯文档/随包运行资产/中文与重命名路径/豁免命中与各项超限+占位值+列表前缀/原始 PR 模板对 `check_change_unit_archived.py` 与 `check_platform_parity.py` 的双防误触发断言/Full+lite+Fast-close 归档校验/多轮及多格式 `design-review.md` Verdict/含 `/` base-ref/CI YAML 接线）；2) `./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`ruff check`、`ruff format --check` 全部通过；3) 归档前实跑 `scripts/check_change_unit_archived.py` 返回 `1`（`still active`），归档 `feat-877` 后复跑返回 `0`。 |
