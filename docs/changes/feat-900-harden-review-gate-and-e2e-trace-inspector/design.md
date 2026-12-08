# feat-900: 加固 review.md 归档门禁与新增隔离 E2E 轨迹审计脚本 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `scripts/check_change_unit_archived.py`：PR CI `Change unit is archived` job 的入口脚本，目前对 `design-review.md` 解析末轮 `## Round` 的 `### Verdict`，但对 `review.md` 仅做 `_is_non_empty_file` 检查（第 206–211 行）。
- `tests/contract/test_change_skill_archive_contract.py`：覆盖 `check_change_unit_archived.py` 各类 unit 分支、归档产物、豁免边界和 CI workflow 的契约测试。
- `scripts/e2e-inspect-trace.py`（新增）：面向隔离 `--wt` 运行目录的只读轨迹与 IM 状态审计 CLI，补齐目前 `worktree-runtime.md` 缺少标准化 DSH `.zstd` 轨迹排查工具的空白。
- `tests/unit/test_e2e_inspect_trace.py`（新增）：覆盖 `e2e-inspect-trace.py` 对 `session.v4.jsonl.zstd`、明文 `session*.jsonl`、`callId` 去重、工具报错识别、IM SQLite 只读状态汇总及退出码的测试。
- `docs/development/change-workflow.md` 与 `docs/development/worktree-runtime.md`：同步 Nano 仓归档门禁规则、现场保活顺序、外部账号豁免边界与标准轨迹审计命令。

### 既有约束

- `AGENTS.md` 架构红线：不触碰产品包依赖边界，不引入任何 `packages/`、`apps/`、`src/IM/` 运行时改动；新增脚本仅依赖 Python 标准库及本机/CI 已有工具（`zstd` CLI 或可选 Python `zstandard`），不新增第三方 Python 依赖。
- `check_change_unit_archived.py` 只校验当前 PR 对应 `unit/<type>-<num>` 分支的归档目录，不扫描历史已归档的旧 unit，避免历史格式造成回归。
- 审计脚本只读访问隔离运行目录，严禁读取 `.credentials.yaml`、`channel-credentials-v1.pem`、`.e2e-jwt-secret` 或 `.gateway-config.yaml`，不打印任何密钥或密文。
- Full unit 的 `design.md` 必须包含 `## 五端对齐矩阵`（由 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 自动校验）。

### 可复用能力

- `scripts/check_change_unit_archived.py` 已有 `APPROVED_RE`、`NEGATED_APPROVED_RE`、`BLOCKING_VERDICT_RE`、`_is_placeholder_reason`、`_is_non_empty_file` 等解析工具，可直接复用并扩展出 `validate_review_record(...)`。
- 隔离 E2E 栈由 `scripts/e2e-up.sh` 统一生成 `<wt>/.dsh-runtime/` 与 `<wt>/data/im_service.sqlite3`；实测 DSH v4 轨迹存为 `session.v4.jsonl.zstd`，事件包含 `session`、`tool/call`、`tool/result`（同一 `callId` 会连续写原始与 context-annotated 两条记录，报错时设置 `data.message.isError: true` 与可选 `data.error`）、`assistant/message`、`turn/start`、`turn/end`。

### 相关历史

- `docs/changes/archive/feat-892-agent-credential-handoff-and-dynamic-mcp/` 与 `feat-873-pa-ecosystem-entry/` 的复盘暴露了 `review.md` 仅判非空、`rglob("*.jsonl")` 漏掉 `.zstd` 日志以及未核对 `agent_credential_wakeups.state` 三个本仓工程缺口。
- 通用流程与能力规则的改造已在独立库 `dev-workflow-skills`（PR #1）完成，本 unit 与之配套、各自职责清晰。

## 架构总览

本变更全部位于本仓开发工具链（`scripts/`、`tests/`、`docs/development/`），不改动任何产品运行代码：

```text
PR / 本地归档检查 ──► scripts/check_change_unit_archived.py
                        ├── 既有: 分支名 / archive 唯一性 / design-review.md 末轮 Approved
                        └── 新增: validate_review_record(review.md, design.md, path_kind)
                                  ├── 版本锚定 (validated_at / Reviewed HEAD / effective_through)
                                  ├── 顶层/收口总评无阻塞裁决 (含 Blocked (Inconclusive))
                                  ├── 结构化审查结果表无未豁免 fail/pending/inconclusive
                                  └── Full unit 核对 design.md 已选高风险专项覆盖

隔离 E2E 目录 (--wt) ──► scripts/e2e-inspect-trace.py (只读)
                        ├── .dsh-runtime/**/session*.jsonl(.zstd) ─► 按 callId 去重聚合 + 报错提取
                        └── data/im_service.sqlite3 (mode=ro)     ─► credential_requests / wakeups 汇总
```

## 关键决策

1. **`review.md` 校验采用“锚定窗口 + 表格语义列解析”，绝不全文盲搜关键字**
   - 理由：`review.md` 的 `## Findings 与关闭` 常记录 Round 1 的历史 `Changes Requested` 或某条曾失败的问题，全文正则匹配会导致大量误报。只检查：① 顶层头段/范围与版本/结论窗和 `## 流程收口` 中的总评是否含阻塞裁决；② Markdown 审查结果表中的判断列（表头匹配 `判断|Verdict|结果|Result|状态|Status`）单元格是否为未豁免的 `fail`/`pending`/`inconclusive`/`未验证`；③ `## 流程收口` 中 `开放问题 / pending / inconclusive` 一行是否列出未关闭项。
   - 拒绝备选：强制要求单一死板标题文案或逐字匹配模板。那样会伤及合理变体（如英文表头或中英混写），而结构化表头+语义列识别既严格又稳健。
   - 风险：极少数非表格叙事体 `review.md` 将被拒绝；这正是本次门禁的目标，且报错文案会直接提示使用标准审查结果表和字段名。

2. **通过 `User-Waived: <非占位理由>` 提供显式可审计豁免，而非隐式忽略 `inconclusive`**
   - 理由：真实业务中确有经用户拍板延后或人工替代验收的条目；要求在同行证据/限制列或收口段写明非占位 `User-Waived: <理由>`（复用 `_is_placeholder_reason` 拦截 `TBD`/`无` 等占位符），既保留灵活性，又杜绝 Agent 擅自把 `inconclusive` 洗白成 `Approved`。

3. **Full unit 专项覆盖核对只绑定 `design.md` `## 本次审查安排` 中实际出现的高风险专项**
   - 理由：零前端或零 Context 改动不应被强行要求填 N/A；从 `design.md` 的 `## 本次审查安排` 区块精确提取已选中的 `product-journey-review`、`frontend-experience-review`、`agent-context-review`，要求它们在 `review.md` 的结果表中均出现且无未豁免阻塞状态，精准防止“设计写了要验、审查悄悄跳过”。

4. **`e2e-inspect-trace.py` 优先复用系统 `zstd -dc` 并回退 Python `zstandard`，且严格以只读 URI 打开 SQLite**
   - 理由：macOS 开发机与 Linux CI 默认易得 `zstd` CLI，避免引入新的 Python 打包依赖；若仅安装 Python `zstandard` 也能无缝工作；SQLite 使用 `file:<path>?mode=ro` 避免锁库或修改正在运行的隔离服务现场；文件发现严格限定 `session*.jsonl.zstd` 与 `session*.jsonl`，绝不触碰任何凭据/配置文件。

## 接口与数据流

### 1. `scripts/check_change_unit_archived.py` 新增公共函数

- `validate_review_record(review_path: Path, *, design_path: Path | None = None, path_kind: str = "full") -> list[str]`
  - 返回违规消息列表（空列表表示通过），由 `validate_archived_unit_artifacts` 在 `review.md` 非空时自动调用。
  - 检查项：
    1. **版本锚定**：全文（排除 HTML 注释）存在有效非占位版本声明（匹配 `validated_at`、`effective_through`、`Reviewed HEAD`、`受审版本`、`复审提交` 之一且其后带实际 commit/版本标识）。
    2. **总评窗无阻塞裁决**：抽取顶层导语、`## 范围与版本`、`## 结论`/`## Verdict`、`## 流程收口` 中的结论行，若含 `Changes Requested`、`Issues Found`、`Rejected`、`Blocked (Inconclusive)`、`Blocked` 或否定式 `Not Approved` / `未 Approved`，返回错误。
    3. **结构化结果表存在且无未豁免阻塞项**：解析至少一个包含判断列（`判断|Verdict|结果|Result|状态|Status`）的 Markdown 表格，过滤占位空行后须至少有 1 条有效记录；任一行判断格命中 `fail`、`pending`、`inconclusive`、`blocked`、`未验证`、`不通过` 时，若该行其余列不含有效非占位 `User-Waived: <理由>`，返回错误。
    4. **收口开放问题检查**：若 `## 流程收口` 含 `开放问题 / pending / inconclusive` 行，其值若非 `无`/`none`/`0`/`已关闭`/`all closed` 且不含有效 `User-Waived: <理由>`，返回错误。
    5. **Full unit 已选专项覆盖**：当 `path_kind == "full"` 且 `design_path` 存在 `## 本次审查安排` 节时，检测该节中显式出现的专项名（`product-journey-review`、`frontend-experience-review`、`agent-context-review`），核实每个已选专项在 `review.md` 的审查结果表行中均有记录。

### 2. `scripts/e2e-inspect-trace.py` CLI 契约

```text
python3 scripts/e2e-inspect-trace.py --wt <isolated_dir>
  [--json]
  [--fail-on-tool-error]
  [--fail-on-pending-wakeups]
  [--since <iso8601_or_epoch_ms>]
```

- **退出码**：
  - `0`：扫描完成且未触发开启的失败门禁；
  - `1`：触发 `--fail-on-tool-error`（发现任意工具错误）或 `--fail-on-pending-wakeups`（发现未 `acked` 唤醒记录）；
  - `2`：参数错误、`--wt` 目录不存在、或缺少 `zstd` 解压器无法读取 `.zstd` 文件。
- **JSON 输出结构**：
  - `wt_dir`: 规范化路径
  - `sessions`: 每条记录含 `path`, `session_id`, `agent_preset`, `delegation_depth`, `turns`, `tool_calls_total`, `tool_counts`, `tool_errors`（每条含 `call_id`, `tool_name`, `turn`, `step`, `time_ms`, `arguments_preview`, `error_name`, `error_text`）, `latest_assistant_preview`
  - `summary`: `session_count`, `tool_calls_total`, `tool_errors_total`
  - `im_db`: `present`, `path`, `credential_requests_by_status`, `credential_requests`, `wakeups_by_state`, `pending_wakeups`（仅输出 `wakeup_id`/`request_id`/`agent_id`/`state`/`created_at`，绝不输出密钥/密文）

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 本 unit 仅改动仓库 CI 门禁脚本、E2E 轨迹排查脚本与开发文档，不触碰 `src/IM/frontend` 与共享协议 | 无 |
| `Desktop (macOS)` | `platform-exempt` | 不触碰 `apps/desktop`、窗口桥接或客户端构建 | 无 |
| `Desktop (Windows)` | `platform-exempt` | 不触碰 `apps/desktop` 或 Windows 打包脚本 | 无 |
| `iOS` | `platform-exempt` | 不触碰 `src/IM/ios` 或客户端协议 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不触碰 `apps/node` 运行时源码；新增排查脚本运行于开发者本机 Python 环境，兼容 macOS/Linux/Windows 标准库与 `zstd` | 单元测试 `tests/unit/test_e2e_inspect_trace.py` 与 `tests/contract/test_change_skill_archive_contract.py` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：代码正确性、门禁边界与工具实跑审查** | ① `check_change_unit_archived.py` 是否精准拦截无版本/无表/阻塞裁决/未豁免 `inconclusive`/`fail`/`pending`/漏选专项，同时不误伤合法 `review.md` 与历史 Round 闭合叙述；② `e2e-inspect-trace.py` 是否能真实解压扫描 `session.v4.jsonl.zstd`、按 `callId` 去重、捕获 `isError`/`ToolOutputError`/`Error:` 与只读检查 `im_service.sqlite3`，零敏感文件读取且退出码准确；③ 两份开发文档与脚本行为一致，全套本地 CI 检查通过 | `change-code-review`（独立审查者，M1 完成后） | 核对冻结 diff、亲自运行 `pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`，以及在真实/构造的 `.zstd` 轨迹样本上实跑 `scripts/e2e-inspect-trace.py` |

## 契约层增量 (delta-spec)

- 开发工具链与门禁规范：no spec delta（本 unit 仅升级仓库内部 CI 门禁脚本、开发者 E2E 轨迹检查 CLI 与 `docs/development/` 开发流程文档，不改变任何产品包 `docs/specs/<package>/` 的对外行为契约）。

## 风险与回退

- **风险 1：`review.md` 校验过严误伤合理文档格式**
  - 缓释：表头和版本字段采用清晰的多别名匹配，并将阻塞裁决检查严格限定在总评与收口窗口（排除 `## Findings 与关闭` 历史闭合叙述）；在契约测试中覆盖多种合法格式与非法放水样本。
- **风险 2：运行环境无 `zstd` CLI 导致 `.zstd` 无法解压**
  - 缓释：优先调用 `zstd -dc`，缺失时自动回退 Python `zstandard` 模块，两者均不可用时返回退出码 `2` 并给出明确安装指引，绝不静默跳过。
- **回退**：纯脚本、测试与文档改动，可直接 `git revert` 单次提交无状态残留。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（纯仓库脚本、测试与文档） | 无 | 无 | `python3 -m pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py` |

**Review 驱动方式**: 独立审查者在 worktree 冻结提交上审查 diff，运行上述 pytest 套件、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --self-test`，并直接运行 `python3 scripts/e2e-inspect-trace.py --wt <fixture_or_live_wt>` 验证真实 `.zstd` 轨迹解压与报错退出码。

**验收前置**: 无（可选使用本机已存在的隔离 E2E 目录或单测生成的真实 zstd 压缩 fixture）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 升级 `review.md` 归档门禁、新增 `e2e-inspect-trace.py` 与同步文档 | 无 | `G1` | `scripts/check_change_unit_archived.py`、`scripts/e2e-inspect-trace.py`、`tests/contract/test_change_skill_archive_contract.py`、`tests/unit/test_e2e_inspect_trace.py`、`docs/development/change-workflow.md`、`docs/development/worktree-runtime.md` | **[reviewer]** 覆盖 `spec.md` 全部 Scenario：① `check_change_unit_archived.py` 对合法 `review.md` 及带有效 `User-Waived:` 的例外放行，对无版本、无结果表、阻塞总评、未豁免 `fail/pending/inconclusive`、收口未闭环及 Full unit 漏覆盖已选专项均拦截并给出清晰报错；② `e2e-inspect-trace.py` 能解压并去重解析真实 `session.v4.jsonl.zstd` 与明文 `.jsonl`，准确捕获工具报错并只读检查 `im_service.sqlite3`（零密文输出），`--json`/`--fail-on-tool-error`/`--fail-on-pending-wakeups` 退出码准确；③ 两份开发文档已同步且与脚本一致。<br>**[worker]** ① 完成上述脚本、测试与文档实现；② 跑绿 `pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py tests/contract/test_runtime_dependency_contract.py`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`；③ 在真实 `.zstd` 轨迹样本上实跑 `scripts/e2e-inspect-trace.py` 留存验证记录。 |
