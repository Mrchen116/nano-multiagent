# feat-877: 强制执行开发流程与 PR 变更单元门禁

## 原始需求

> [Thread: 清理无用的 Crewden Agents; ref=thread_6d85f0d1-b8fd-4386-a313-e5c4691a797a] 没有按任何开发流程走，我发现好多次，不但这个thread。分析下原因，我希望改造下仓库的文档或者什么。我要每个需求都按开发流程走

用户补充决策（第二轮批注原话）：
- 关于“按阶段实际 read_file 对应 SKILL.md 后再执行”：`这个稍微有点啰嗦了吧，模型这个能力都没有？`
- 关于“把‘不建 unit 的极窄白名单’直接内联写死在 AGENTS.md”：`这种别写了吧。这种情况我会亲自说的吧`
- 关于本仓 `change-workflow.md` 改造：`我不知道你具体咋做，但你要考虑所有其他用本开源仓开发的人`
- 关于代码 PR 分支、归档及最小闭环产物校验：`好`
- 关于 CI 极窄机械豁免（方案 A）：`按你这个走`
- 关于独立仓 `dev-workflow-skills` 一并微调：`可以一并改`；其中 description 调整：`ok`；正文加“必须先读取对应 SKILL.md”：`这种我觉得没必要，agent不傻`
- 关于可选的 `pull_request_template.md`：`解释下啥意思。PR的文字描述？`
- 第三轮补充关于 `pull_request_template.md`：`我觉得很好啊，现在老是很随意，有的中文有的英文。我觉得有必要搞一个。中文，然后得分点简述讲做了哪几个变化，要用户侧语言。要求unit编号和名字。其他的你来把握，我也不太清楚应该要加哪些东西。`

## 澄清记录

- Q1: `AGENTS.md` 与 `dev-workflow` 的触发规则是否需要逐字教 Agent 怎么读 `SKILL.md`，以及是否把“不建 unit 的小修白名单”内联写进 `AGENTS.md`？
  A: 都不写。不写啰嗦的“怎么读 skill”教条；也不在 `AGENTS.md` 留模型可自行套用的小修白名单——是否免建 unit 或采用快速开发由用户明确提出，其余代码与行为变更默认一律按开发流程走。
- Q2: 本仓 `docs/development/change-workflow.md` 应如何兼顾本仓强约束与开源仓其他贡献者？
  A: 不复制一份通用流程造成双份漂移，但本仓文档与 CI 报错必须面向所有使用本开源仓的贡献者自解释，明确说明本仓默认要求、PR 归档门禁、归档产物要求及极窄豁免写法，避免没装私有配置或来自外部 Fork 的贡献者看不懂拦截原因。
- Q3: CI 对“不建 unit 的极窄小修”如何拦截与放行？
  A: 采用极窄机械豁免（方案 A）：PR 修改代码路径时，默认要求使用 `unit/<type>-<num>-*`（兼容 `codex/<type>-<num>-*`）分支并在 `docs/changes/archive/<unit_id>-*` 完成归档且最小闭环产物齐全；仅当 PR 正文显式包含 `No-Unit-Reason: <理由>`，且代码改动满足 ≤ 2 个文件、总变更 ≤ 30 行、未新增功能文件、未触及 `packages/product-contracts/` 时，才允许非 `unit/` 分支通过，否则直接失败拦截。
- Q4: 独立仓 `dev-workflow-skills` 是否同步微调？
  A: 是，仅调整 `dev-workflow` 的触发描述，使其在“项目规则要求或用户要求”时都适用，不向正文增加冗余提示。
- Q5: 是否需要仓库级 PR 描述模板（`.github/pull_request_template.md`）？格式有什么要求？
  A: 需要。当前 PR 描述过于随意且中英文混杂；统一使用中文模板，包含：Change Unit 编号与名称（或小修豁免说明）、面向用户视角的分点变化简述、涉及平台/影响范围、验证情况及关联归档/风险说明。

## 用户场景

1. **日常自然语言提需求或修 Bug（未提“按开发流程”）**
   仓库维护者在会话里直接说“帮我修吧”“按方案 A 改一下”，或在排查、运维、讨论的长对话中途转向修改代码。无论使用的是 Antigravity、Codex 还是 Claude Code，Agent 都会默认按开发流程推进：先明确生命周期路径并立项对齐首文档，再按对应阶段推进设计、实施、独立审查与归档，而不会自行跳过流程直接开 `fix/` 分支写代码或先改代码后补文档。

2. **试图绕开流程的 PR 提交到仓库**
   无论是 Agent 还是开发者误开了一个 `fix/chat-quote-ui`、`chore/xxx` 之类的非 `unit/` 分支并修改了业务代码，或者虽然起了 `unit/` 分支但漏掉了独立代码审查记录（`review.md`）或 Full unit 的设计审查闭环（`design.md` / `design-review.md`），在本地执行校验或提交 PR 触发 CI 时都会被明确拦截，并获得清晰、可操作的失败原因与补救指引。

3. **真正的极窄小修与纯文档改动**
   对于纯文档、研究笔记类 PR，校验直接放行，不强迫建 unit。对于确属极窄范围的代码微调（例如单处 typo、文案或常数修正），贡献者在 PR 说明里显式写明 `No-Unit-Reason: <理由>` 且改动严格落在极窄阈值内时，CI 予以放行；一旦改动超限（超过 2 个代码文件、超过 30 行、新增功能文件或触及共享契约），仍会被拦截并要求走正式 change unit。

4. **开源仓外部贡献者参与开发与统一 PR 描述**
   没有预先了解内部习惯、甚至未安装 `dev-workflow-skills` 的开源贡献者阅读本仓 `AGENTS.md` 与 `docs/development/change-workflow.md`（或看到 CI 拦截输出）时，能够一眼看懂本仓的分支命名、归档目录结构、最小交付文档要求以及极窄小修的豁免条件，不因黑话或缺失说明而卡住。创建 PR 时，无论是人工在 GitHub 网页填写还是 Agent 通过 CLI 提交，都遵循同一份中文 PR 模板：清楚列出 Change Unit 编号与名称、用用户侧语言分点简述做了哪些变化，并交代验证与豁免信息，不再中英文混杂或堆砌内部代码细节。

## 验收标准

### Requirement: 仓库入口规则默认强制所有代码与行为变更走开发流程
#### Scenario: 自然语言提需求或长对话中途转改代码时默认进入开发流程
- **GIVEN** 开发者或 Agent 在本仓读取项目常驻规则（`AGENTS.md`）
- **WHEN** 用户提出代码、产品行为、UI、契约、脚本或评测修改请求（包括未提及“按开发流程”，或在排查/运维对话中途转入修复）
- **THEN** 规则明确将其设为默认强制红线：动代码与建开发分支前必须先确认开发流程路径并按阶段推进，未经用户明确指定不得自行切换为快速开发或免建 unit 小修
- **AND** `AGENTS.md` 保持在仓库既有的行数与字节预算内，不堆砌冗余操作说明或供 Agent 自行套用的小修白名单

### Requirement: 开源仓文档面向所有贡献者清晰交代门禁与豁免规则
#### Scenario: 开源贡献者查阅本仓开发流程文档即可理解 PR 门槛
- **WHEN** 任何贡献者（包括未安装外部 skill 库的开源开发者）查阅本仓 `docs/development/change-workflow.md`
- **THEN** 文档在不复制通用流程正文的前提下，清晰说明本仓默认强制走流程原则、代码 PR 的分支与归档要求、不同路径（Full / Bugfix lite / Fast-close）的最小归档产物以及极窄小修豁免条件和示例

### Requirement: CI 对所有修改代码的 PR 强制执行 change unit 归档与最小闭环产物门禁
#### Scenario: 修改代码但未使用 unit 分支且无合法豁免时被拦截
- **WHEN** 一个修改了非纯文档代码路径的 PR 使用非 `unit/`（且非 `codex/<type>-<num>-*`）分支名，且未满足极窄机械豁免条件
- **THEN** CI 的归档门禁失败（非零退出），并在错误输出中清楚说明缺少归档 change unit、如何改用 `unit/` 分支与归档目录，以及极窄豁免的适用条件

#### Scenario: 使用 unit 分支但未归档或缺少最小闭环产物时被拦截
- **WHEN** 一个 `unit/`（或 `codex/<type>-<num>-*`）PR 的 unit 目录缺失、仍处于 `active`/`retired`、重复存在，或已归档但缺少首文档或非空 `review.md`
- **THEN** CI 门禁失败并明确指出缺失或不合法的具体文件与位置

#### Scenario: Full unit 与 Bugfix lite / Fast-close 的归档产物区分校验
- **WHEN** 一个已归档的 unit 通过 CI 门禁检查
- **THEN** Full unit（事前设计路径）必须同时具备首文档、`design.md`、`design-review.md`（且末轮结论为 `Approved`）及非空 `review.md`
- **AND** Bugfix lite（含 `fix.md`）只需具备 `fix.md` 与非空 `review.md`，不误要求 `design.md` 或 `design-review.md`
- **AND** Fast-close（事后补 unit，具备标明 as-built / 事后形成的 `design.md`）只需具备首文档、as-built `design.md` 与非空 `review.md`，不误要求未发生过的 `design-review.md`

#### Scenario: 纯文档 PR 直接放行
- **WHEN** 一个非 `unit/` 分支的 PR 仅修改文档与 Markdown 说明（未改动任何代码、脚本或配置逻辑路径）
- **THEN** CI 归档门禁放行并明确说明因纯文档变更跳过

### Requirement: 极窄小修在满足显式声明与机械阈值时允许豁免
#### Scenario: 满足全部极窄条件的小修 PR 放行
- **WHEN** 一个非 `unit/` 分支的代码 PR 在 PR 描述或提交说明中显式写明 `No-Unit-Reason: <非空理由>`，且代码改动满足：修改的代码文件数 ≤ 2、代码总变更行数（增+删）≤ 30、未新增功能代码文件、未触及 `packages/product-contracts/`
- **THEN** CI 归档门禁放行并输出命中的豁免理由与统计摘要

#### Scenario: 声称豁免但超出机械阈值时被拦截
- **WHEN** 一个非 `unit/` 分支的代码 PR 虽然写了 `No-Unit-Reason: <理由>`，但改动文件数 > 2、或总变更行数 > 30、或新增了功能代码文件、或触及了 `packages/product-contracts/`
- **THEN** CI 归档门禁失败，并明确指出违反了哪条机械阈值、需要改建正式 change unit

### Requirement: 提供统一的中文 PR 描述模板并作为交付规范
#### Scenario: 创建 PR 时具备清晰的中文结构化模板
- **WHEN** 维护者、开源贡献者或 Agent 创建 PR（通过 GitHub 网页自动加载模板或遵循仓库模板规范）
- **THEN** 仓库提供 `.github/pull_request_template.md` 中文模板，明确要求填写：Change Unit 编号与名称（或显式 `No-Unit-Reason` 豁免项）、面向用户视角的分点变化简述、受影响范围/端与验证情况
- **AND** `docs/development/change-workflow.md` 明确要求本仓 PR 统一使用该中文模板与用户侧语言分点说明变化，避免中英文混杂与随意格式

## 范围与非目标

- 在范围：
  - 更新本仓 `AGENTS.md` 与 `docs/development/change-workflow.md`，建立默认强制开发流程红线与面向开源贡献者的自解释门禁说明。
  - 新增 `.github/pull_request_template.md` 中文 PR 描述模板，并在 `docs/development/change-workflow.md` 约定 PR 正文统一采用该模板与用户侧语言分点简述变化。
  - 升级本仓 `scripts/check_change_unit_archived.py`、`.github/workflows/ci.yml` 及对应自动化契约测试，覆盖所有修改代码的 PR、归档最小闭环产物校验（区分 Full / Bugfix lite / Fast-close）与极窄机械豁免。
  - 在独立仓 `dev-workflow-skills` 微调 `skills/dev-workflow/SKILL.md` 的触发描述（已在独立仓完成本地改动并验证）。
- 非目标：
  - 不在 `AGENTS.md` 中添加工具调用级教程或面向 Agent 的小修白名单。
  - 不修改既有历史已归档 unit（`docs/changes/archive/*`）的内容，门禁仅核验当前 PR 关联的 unit。
  - 不依赖特定客户端私有 hook（如 `.claude/hooks/`）作为唯一防线。
