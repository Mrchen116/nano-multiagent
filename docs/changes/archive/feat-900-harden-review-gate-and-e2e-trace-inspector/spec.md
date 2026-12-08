# feat-900: 加固 review.md 归档门禁与新增隔离 E2E 轨迹审计脚本

## 原始需求

> [Thread: 梳理生产对话并对齐目标; ref=thread_e3f2752a-69d3-497e-b9d1-56ca74dadc8a] 帮我真正分析下到底是我们的开发流程哪里出了问题，让他不做真实验收
>
> 可以，开始改吧，注意dev-workflow是通用的，不是只为本仓服务。改完提个pr

## 澄清记录

- Q1: 根因复盘识别出的 4 项最小改造中，哪些落在通用 `dev-workflow-skills`，哪些落在 Nano 本仓？
  A: 通用流程与能力约束（现场保活交接、三态裁决禁把 `inconclusive` 洗白为 `Approved`、外部账号豁免边界）已在独立库 `dev-workflow-skills`（PR #1）改造；本 unit（`feat-900`）仅负责 Nano 本仓特有的 CI 归档门禁升级、隔离 E2E 栈 DSH `.zstd` 轨迹与 IM 状态审计脚本，以及本仓开发文档同步。

## 用户场景

1. **PR 归档门禁拦截“形式化 `review.md` / 带 `inconclusive` 强行放行”**
   开发者或 Agent 完成一个 change unit 后归档并提 PR。此前 CI 只检查 `review.md` 非空，即使报告里没有受审版本、没有结构化判断表、漏报了设计阶段要求的产品旅程/前端体验/Context 专项，或把 `inconclusive` / `fail` 藏在正文里强行归档，CI 仍一路绿灯。升级后，CI 与本地运行 `scripts/check_change_unit_archived.py` 会直接拦截上述放水情况，并给出明确违规原因；只有经用户明确豁免（`User-Waived: <理由>`）的条目才允许例外放行。
2. **E2E 自测与独立审查一键核查 DSH 压缩轨迹与 IM 状态**
   开发者或独立审查者在隔离 E2E 栈（`--wt <dir>`）跑完真实对话后，不再靠手写临时脚本盲扫 `*.jsonl`（从而漏掉 DSH 实际写入的 `session.v4.jsonl.zstd` 压缩轨迹并错过工具返回报错）。直接运行一条仓库命令即可自动解压扫描全部 DSH 会话日志，列出每次工具调用与所有报错（如 `isError` / `ToolOutputError` / `value is not lossless JSON`），并只读核对隔离 IM 数据库中的凭据请求与持久唤醒状态；启用失败门禁参数时，存在未预期工具报错即返回非零退出码。
3. **团队在开发流程与隔离运行文档中看到清晰的现场保活与审计入口**
   任何接手开发或独立审查的成员查阅 Nano 开发流程与隔离运行文档时，能直接看到 `review.md` 门禁要求、独立审查完成前不得提前停服删目录的顺序约束、外部账号豁免边界，以及标准轨迹审计命令。

## 验收标准

### Requirement: PR 归档门禁对 `review.md` 执行结构化闭环校验

#### Scenario: 完整且全部闭环的 `review.md` 通过校验
- **GIVEN** 一个归档的 Full / Bugfix lite / Fast-close unit 包含非空 `review.md`，其中声明了有效受审版本（如 `validated_at` / `Reviewed HEAD`）、无阻塞整体裁决、结构化审查结果表中每行均为 `pass` 或 `retained`，且覆盖了 `design.md` 中已选专项（若适用）
- **WHEN** 运行 `python3 scripts/check_change_unit_archived.py`
- **THEN** 命令以退出码 `0` 通过

#### Scenario: 缺失版本锚定、缺失结果表或存在阻塞裁决时拦截归档
- **GIVEN** 归档 unit 的 `review.md` 缺少有效受审版本声明、缺少结构化审查结果表，或在整体结论/收口段包含 `Changes Requested` / `Issues Found` / `Rejected` / `Blocked (Inconclusive)`
- **WHEN** 运行 `python3 scripts/check_change_unit_archived.py`
- **THEN** 命令以退出码 `1` 失败，并在 stderr 指明具体缺失或阻塞原因

#### Scenario: 结果表或收口段存在未豁免的 `fail` / `pending` / `inconclusive` 时拦截归档
- **GIVEN** 归档 unit 的 `review.md` 结果表某行判断为 `fail`、`pending` 或 `inconclusive`（含 `Blocked (Inconclusive)` / `未验证`），且同行未声明非占位 `User-Waived: <理由>`
- **WHEN** 运行 `python3 scripts/check_change_unit_archived.py`
- **THEN** 命令以退出码 `1` 失败，并在 stderr 指出未关闭的判断项

#### Scenario: 显式 `User-Waived:` 理由可放行经用户确认的例外项
- **GIVEN** 归档 unit 的 `review.md` 结果表某行判断为 `inconclusive`，但同行明确给出非占位 `User-Waived: <具体理由>`，且整体裁决非阻塞状态
- **WHEN** 运行 `python3 scripts/check_change_unit_archived.py`
- **THEN** 命令认可该显式豁免并以退出码 `0` 通过

#### Scenario: Full unit 漏覆盖 `design.md` 中已选高风险专项时拦截归档
- **GIVEN** Full unit 的 `design.md` 在 `## 本次审查安排` 中选择了 `product-journey-review`、`frontend-experience-review` 或 `agent-context-review`，但 `review.md` 未在审查结果中记录对应专项判断
- **WHEN** 运行 `python3 scripts/check_change_unit_archived.py`
- **THEN** 命令以退出码 `1` 失败，并在 stderr 列出被遗漏的专项名称

### Requirement: 提供标准化隔离 E2E 轨迹与状态审计脚本

#### Scenario: 自动解压扫描 `.dsh-runtime` 下的 `session.v4.jsonl.zstd` 并捕获工具报错
- **GIVEN** 隔离运行目录下存在压缩的 `session.v4.jsonl.zstd`（以及可选的明文 `session*.jsonl`），其中包含正常工具调用与一条 `isError: true` 或 `Error:` 工具返回
- **WHEN** 运行 `python3 scripts/e2e-inspect-trace.py --wt <dir> --fail-on-tool-error`
- **THEN** 输出清晰列出扫描到的会话、工具调用汇总与该条报错的会话定位、工具名和错误摘要
- **AND** 进程以非零退出码 `1` 退出；若不存在工具报错，则以退出码 `0` 退出

#### Scenario: 只读审计隔离 IM 数据库中的凭据请求与唤醒状态
- **GIVEN** 隔离运行目录下存在 `data/im_service.sqlite3`，包含 `credential_requests` 与 `agent_credential_wakeups` 记录（其中存在未 `acked` 唤醒项）
- **WHEN** 运行 `python3 scripts/e2e-inspect-trace.py --wt <dir> --json --fail-on-pending-wakeups`
- **THEN** 输出合法 JSON，准确统计凭据请求状态分布与未确认唤醒列表（不含任何密钥或密文），不修改数据库文件，且返回退出码 `1`

#### Scenario: 目标目录不存在或缺少轨迹时给出明确可读提示
- **GIVEN** 指向空目录或尚无轨迹的隔离目录
- **WHEN** 运行 `python3 scripts/e2e-inspect-trace.py --wt <dir>`
- **THEN** 脚本清晰报告发现 0 个会话轨迹（对不存在的目录返回明确错误码与提示），不会静默假绿或崩溃

### Requirement: 同步 Nano 开发流程与隔离运行文档

#### Scenario: 文档准确反映新门禁与轨迹审计入口
- **WHEN** 查阅 `docs/development/change-workflow.md` 与 `docs/development/worktree-runtime.md`
- **THEN** 两份文档清晰记录升级后的 `review.md` 归档门禁规则、独立审查完成前禁止停服删目录的顺序约束、外部账号豁免边界，以及 `scripts/e2e-inspect-trace.py` 的标准调用方式
- **AND** `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 全部通过

## 范围与非目标

- **在范围**：
  - 升级 `scripts/check_change_unit_archived.py` 的 `review.md` 结构化闭环检查及对应契约测试 `tests/contract/test_change_skill_archive_contract.py`；
  - 新增 `scripts/e2e-inspect-trace.py` 隔离 E2E 轨迹与 IM 状态只读审计脚本及单元测试；
  - 同步 `docs/development/change-workflow.md` 与 `docs/development/worktree-runtime.md`。
- **非目标**：
  - 不修改 `packages/`、`apps/` 或 `src/IM/` 下的任何产品运行时/前端/iOS 代码；
  - 不回改历史已归档的旧 unit `review.md`（CI 仅校验当前 PR 所属 unit）；
  - 不修改通用技能库 `dev-workflow-skills`（已在独立库 PR #1 处理）。
