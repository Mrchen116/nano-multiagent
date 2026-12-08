# feat-900: 加固 review.md 归档门禁与新增隔离 E2E 轨迹审计脚本 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `scripts/check_change_unit_archived.py`：PR CI `Change unit is archived` job 的入口脚本，目前对 `design-review.md` 解析末轮 `## Round` 的 `### Verdict`，但对 `review.md` 仅做 `_is_non_empty_file` 检查（第 206–211 行），且在判定 `bugfix-lite`/`fast-close` 前即返回。
- `tests/contract/test_change_skill_archive_contract.py`：覆盖 `check_change_unit_archived.py` 各类 unit 分支、归档产物、豁免边界和 CI workflow 的契约测试。
- `scripts/e2e-inspect-trace.py`（新增）：面向隔离 `--wt` 运行目录的只读轨迹与 IM 状态审计 CLI，补齐目前 `worktree-runtime.md` 缺少标准化 DSH `.zstd` 轨迹排查工具的空白。
- `tests/unit/test_e2e_inspect_trace.py`（新增）：覆盖 `e2e-inspect-trace.py` 对多帧 `session.v4.jsonl.zstd`、明文 `session*.jsonl`、DSH v4 `surfaceOp` 去重合并、工具报错识别、IM SQLite 缺表降级与只读状态汇总及退出码的测试。
- `docs/development/change-workflow.md` 与 `docs/development/worktree-runtime.md`：同步 Nano 仓归档门禁规则、现场保活顺序、外部账号豁免边界与标准轨迹审计命令。

### 既有约束

- `AGENTS.md` 架构红线：不触碰产品包依赖边界，不引入任何 `packages/`、`apps/`、`src/IM/` 运行时改动；新增脚本仅依赖 Python 标准库及本机/CI 已有工具（`zstd` CLI 或可选 Python `zstandard`），不新增第三方 Python 依赖。
- `check_change_unit_archived.py` 只校验当前 PR 对应 `unit/<type>-<num>` 分支的归档目录，不扫描历史已归档的旧 unit，避免历史格式造成回归。
- 审计脚本只读访问隔离运行目录，严禁读取 `.credentials.yaml`、`channel-credentials-v1.pem`、`.e2e-jwt-secret` 或 `.gateway-config.yaml`，不打印任何密钥或密文。
- Full unit 的 `design.md` 必须包含 `## 五端对齐矩阵`（由 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 自动校验）。
- CI `tooling` job 运行 `ruff check .` 与 `ruff format --check .`，新增与修改的 Python 文件须通过 Ruff 检查。

### 可复用能力

- `scripts/check_change_unit_archived.py` 已有 `APPROVED_RE`、`NEGATED_APPROVED_RE`、`BLOCKING_VERDICT_RE`、`_is_placeholder_reason`、`_is_non_empty_file`、`HTML_COMMENT_RE` 等解析原语，可直接复用并扩展出 `validate_review_record(...)`。
- 仓库内 `scripts/proactivity_evidence.py` 虽已有单会话 `.zstd` 读取片段，但其依赖 `httpx`/`yaml`；本 unit 独立新建零第三方依赖的 `scripts/e2e-inspect-trace.py`，确保脱离 `.venv` 也能在任意本机或 CI 环境中直接运行。
- 隔离 E2E 栈由 `scripts/e2e-up.sh` 统一生成 `<wt>/.dsh-runtime/` 与 `<wt>/data/im_service.sqlite3`。DSH v4 持久化格式（见 `@deepseek-ai/dsh-session` 与 `@deepseek-ai/dsh-session-persistence-jsonl`）以 **concatenated multi-frame** `.zstd` 追加写入 `session.v4.jsonl.zstd`：
  - 头行 `type == "session"` 含 `id`、`agentPreset`、`delegationDepth`、`createdAt`；
  - 事件行顶层 `time` 为 epoch ms；
  - `tool/call` 使用 `data.callId`、`data.name`、`data.arguments`；
  - `tool/result` 使用 `data.message.toolCallId`、`data.message.isError`、`data.message.content` 与可选 `data.error`，同一 `toolCallId` 会按 `surfaceOp: "append"` 与 `surfaceOp: { op: "replace", ... }` 写入两次（后者替换展示 `content` 但不一定重复携带 `data.error`）；
  - PTC 子调用写入 `tool/ptc-dispatch`（含 `data.subCallId`、`data.name`、`data.isError`、`data.content`）。
- 当前 `develop` 的 `apps/im-server/src/schema.sql` 尚未合入 `credential_requests` / `agent_credential_wakeups` 表，脚本须通过 `sqlite_master` 动态探测表存在性并在缺表时优雅降级。

### 相关历史

- 对在途开发分支 `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`（及同分支 `feat-873`）交付过程的复盘暴露了 `review.md` 仅判非空、`rglob("*.jsonl")` 漏掉 `.zstd` 日志以及未核对 `agent_credential_wakeups.state` 三个本仓工程缺口。
- 通用流程与能力规则的改造已在独立库 `dev-workflow-skills`（PR #1，提交 `d814033`）完成，本 unit 与之配套、各自职责清晰。

## 架构总览

本变更全部位于本仓开发工具链（`scripts/`、`tests/`、`docs/development/`），不改动任何产品运行代码：

```text
PR / 本地归档检查 ──► scripts/check_change_unit_archived.py
                        ├── 既有: 分支名 / archive 唯一性 / path_kind 判定 / design-review.md 末轮 Approved
                        └── 新增: validate_review_record(review.md, design_path, path_kind)
                                  ├── 键值行按首个 : / ：拆分，仅校验 value（兼容官方模板键名）
                                  ├── 版本锚定 (validated_at / Reviewed HEAD / effective_through)
                                  ├── 顶层/结论/收口 value 无阻塞裁决 (含 Blocked (Inconclusive))
                                  ├── ## 审查结果 表格采用黑名单+正向闭环白名单，未豁免阻塞必拦截
                                  ├── ## 流程收口 开放问题行整值校验，拒绝混入未豁免 inconclusive
                                  └── Full unit 从 design.md ## 本次审查安排 表格能力列提取已选专项并核对覆盖

隔离 E2E 目录 (--wt) ──► scripts/e2e-inspect-trace.py (只读)
                        ├── .dsh-runtime/**/session*.jsonl(.zstd)
                        │     └─► 多帧 zstd 解压 + 尾帧/残缺行容错 + 按 toolCallId 合并 + ptc-dispatch + 精确判错
                        └── data/im_service.sqlite3 (URI mode=ro + query_only)
                              └─► sqlite_master 探测缺表降级 + 白名单列汇总 credential_requests / wakeups
```

## 关键决策

1. **键值行一律先拆 `key` / `value`、只验 `value`，且结果表限定作用域并用“黑名单 + 正向闭环白名单”双重校验**
   - 理由：通用官方模板（`dev-workflow-skills` `assets/review.md`）在键名里自带选项提示（如 `- 整体结论（Approved / Changes Requested / Blocked (Inconclusive)）：`、`- 实际 executed_base / validated_at：`、`- 开放问题 / pending / inconclusive：`）。仅在拆分首个 `:`/`：` 后的 `value` 上校验，可彻底避免键名触发误杀；同时对 `## 审查结果` 表（回退扫描时排除 `## Findings 与关闭`）采用黑名单（阻断任何 `fail`/`pending`/`inconclusive`/`blocked`/`未验证`/`不通过`，含混合写法）+ 正向白名单（未豁免行必须为 `pass`/`passed`/`retained`/`通过`），既杜绝漏拦 `partial`/`TBD`/空白单元格，又避免误伤 `## Findings 与关闭` 中的历史 Round 闭环记录。
   - 拒绝备选：全文盲搜阻塞词或纯黑名单。前者会误杀官方模板键名与历史 Round 1 闭合记录，后者会漏拦 `partial`/`待补验`/空单元格。
   - 风险：旧式无表格纯叙事 `review.md` 将被拒绝；报错信息明确指向标准表头与字段格式，便于立刻修正。

2. **先判定 `path_kind`，再统一调用 `validate_review_record`，并仅从 `design.md` 表格能力列提取高风险专项**
   - 理由：`validate_archived_unit_artifacts` 先确定 `bugfix-lite` / `fast-close` / `full` 和 `design_path`，再统一执行 `validate_review_record`，避免提前返回绕过校验；对 Full unit，仅解析 `design.md` `## 本次审查安排` 节内 Markdown 表格的能力列（表头匹配 `能力|Capability|Skill`），忽略表外引用块/说明并跳过带否定前缀（`无需`/`不适用`/`不涉及`/`无`/`N/A`）的条目，避免误拦如 `refactor-893` 那样“说明无需追加某专项”的合法设计文档。

3. **通过非占位 `User-Waived: <理由>` 提供显式可审计豁免**
   - 理由：经用户明确同意延后或人工替代验收的条目，须在同行证据/限制列或收口对应行显式写明非占位 `User-Waived: <理由>`（复用 `_is_placeholder_reason` 拦截 `TBD`/`无` 等占位值），既保留必要弹性，又杜绝 Agent 擅自洗白 `inconclusive`。

4. **`e2e-inspect-trace.py` 支持多帧 `.zstd`、活栈尾帧容错、SQLite 缺表降级与严格白名单只读查询**
   - 理由：DSH 以 concatenated multi-frame 追加写入 `.zstd`，活栈运行时末尾可能出现未刷完的 torn frame 或半截 JSONL 尾行。优先调用 `zstd -dc`，回退 Python `zstandard.ZstdDecompressor().stream_reader(..., read_across_frames=True)`；单文件尾部截断时记录 `parse_warnings` 并保留已完整解析的事件，不整轮崩溃。SQLite 使用 `f"{db_path.resolve().as_uri()}?mode=ro"` + `PRAGMA query_only = ON`，先查 `sqlite_master` 探测表存在性，缺表时降级返回空汇总，查询严格使用非敏感列白名单，严禁 `SELECT *`。

## 接口与数据流

### 1. `scripts/check_change_unit_archived.py` 改造契约

- `validate_archived_unit_artifacts(unit_dir: Path) -> tuple[str | None, list[str]]`
  - 调整顺序：先检测主文档与 `fix.md`/`design.md` 确定 `path_kind`（`bugfix-lite` / `fast-close` / `full`），校验 `design.md` / `design-review.md`，再对非空 `review.md` 统一调用 `validate_review_record(review_path, design_path=design_path if has_design else None, path_kind=path_kind)`。
- `validate_review_record(review_path: Path, *, design_path: Path | None = None, path_kind: str = "full") -> list[str]`
  - 先剥离 HTML 注释 `HTML_COMMENT_RE`，再依次执行 5 项检查：
    1. **版本锚定**：按行寻找首个 `:`/`：` 拆分后的键值行，若 `key` 命中 `validated_at`、`effective_through`、`Reviewed HEAD`、`受审版本`、`复审提交`（兼容官方双字段键如 ``实际 `executed_base` / `validated_at` ``），核验其 `value` 非空、非占位且包含有效版本标识（如 7–40 位 hex commit SHA、tag/branch ref，或明确非占位提交描述）；至少命中 1 条有效版本锚定行。
    2. **总评窗无阻塞裁决**：仅扫描顶层导语（首个 `##` 前）、`## 范围与版本`、`## 结论`/`## Verdict` 节及 `## 流程收口` 中的结论行。键值行先拆 `key` / `value` 仅检查 `value`（若为非键值独立结论段落则检查该行）；若 `value` 含 `Changes Requested`、`Issues Found`、`Rejected`、`Blocked (Inconclusive)`、`Blocked` 或否定式 `Not Approved` / `未 Approved`（或 `整体结论` 行的 `value` 为空/占位），返回错误。
    3. **审查结果表结构化闭环**：优先在 `## 审查结果`（或 `## Review Results` / `## Validation Results`）节内提取含判断列（表头匹配 `判断|Verdict|结果|Result|状态|Status`）的 Markdown 表格；若文档无该标题，则回退扫描全文表格但**显式排除 `## Findings 与关闭` / `## Findings` 节内的表格**。表内去除分隔行与全空占位行后须至少有 1 条数据行；对每一行：
       - 若判断格（去反引号/粗体后）命中任意阻塞词（`fail`、`failed`、`pending`、`inconclusive`、`blocked`、`未验证`、`不通过`、`partial`、`部分通过`、`待补验`）或为空/占位，必须在该行其余列中找到有效非占位 `User-Waived: <理由>`，否则返回错误；
       - 未豁免行的判断格必须显式命中正向闭环白名单（`pass`、`passed`、`retained`、`通过`、`沿用`），且不得同时混含上述阻塞词，否则返回错误。
    4. **收口开放问题行检查**：在 `## 流程收口` 节内定位键名匹配 `开放问题|pending|inconclusive` 的键值行，拆分出 `value`：去 Markdown 修饰与首尾标点后，若**整值精确匹配**闭环词（`无`、`none`、`0`、`无开放问题`、`已关闭`、`all closed`、`无存活`）则通过；否则必须包含有效非占位 `User-Waived: <理由>`，否则返回错误。
    5. **Full unit 已选高风险专项覆盖**：当 `path_kind == "full"` 且 `design_path` 存在 `## 本次审查安排` 节时，解析该节内 Markdown 表格的能力列（表头匹配 `能力|Capability|Skill`），提取显式列出的 `product-journey-review`、`frontend-experience-review`、`agent-context-review`（跳过表外引用/说明与带否定前缀的条目）。每个已选专项均须在 `review.md` 审查结果表的数据行（任一列）中被显式提及，缺失则报错列出遗漏专项。

### 2. `scripts/e2e-inspect-trace.py` CLI 与数据契约

```text
python3 scripts/e2e-inspect-trace.py --wt <isolated_dir>
  [--json]
  [--fail-on-tool-error]
  [--fail-on-pending-wakeups]
  [--since <iso8601_or_epoch_ms>]
```

- **参数与退出码**：
  - `--since`：接受 epoch ms 整数或 ISO-8601 字符串（无时区时默认按 UTC 解析）；作用于 DSH 事件顶层 `time`（仅保留 `time >= since_ms` 的事件参与工具调用/报错统计）以及 `im_db` 记录的 `created_at`（支持 ISO-8601 或 epoch ms/s 对比）。非法 `--since` 值打印错误到 stderr 并以退出码 `2` 退出。
  - 退出码 `0`：扫描完成且未触发开启的失败门禁；
  - 退出码 `1`：开启 `--fail-on-tool-error` 且 `summary.tool_errors_total > 0`，或开启 `--fail-on-pending-wakeups` 且 `im_db.pending_wakeups` 非空；
  - 退出码 `2`：参数非法、`--wt` 目录不存在，或存在 `.zstd` 文件但 `zstd` CLI 与 Python `zstandard` 均不可用。
- **DSH v4 多帧解压与事件解析**：
  - 文件范围：递归扫描 `<wt>/.dsh-runtime/` 下的 `session*.jsonl.zstd` 与 `session*.jsonl`（绝不触碰 `.credentials.yaml`、`*.pem`、`.gateway-config.yaml` 等敏感文件）。
  - 解压策略：优先执行 `zstd -dc <file>`；当 `zstd` 不在 `PATH` 时回退 `zstandard.ZstdDecompressor().stream_reader(fh, read_across_frames=True)`；若活栈运行中文件末尾出现 torn frame 或残缺 JSON 尾行，保留已完整解码的前序行并在该会话记录 `parse_warnings`，不中止整个审计。
  - `tool/call` 与 `tool/result` 关联去重：
    - `tool/call` 索引键为 `data.callId`，记录 `name`、`arguments`、`turn`、`step`、`time`；
    - `tool/result` 索引键为 `data.message.toolCallId`（回退 `data.message.source.callId`）；同一 `toolCallId` 收到后续 `surfaceOp: { op: "replace", ... }` 记录时合并到同一调用条目，保留首次或任一次出现的 `data.error`，`isError` 取布尔或，更新展示文本，确保 `tool_calls_total` 与 `tool_errors` 按 `toolCallId` 精确去重；
    - `tool/ptc-dispatch` 以 `data.subCallId` 独立计入工具调用与错误检查（标记 `is_ptc: true`）。
  - **精确判错规则**（三者满足其一即为工具错误）：
    1. `data.message.isError is True`（或 `ptc-dispatch` 的 `data.isError is True`）；
    2. `data.error` 非空；
    3. 首个非空文本内容块经 `lstrip()` 后**以** `Error:` 或 `ToolOutputError:` 开头（不做全文本任意位置子串匹配，避免 `read_file`/`grep`/`bash` 输出代码或日志误报）。
- **IM SQLite 只读审计（`im_db`）**：
  - 路径：`<wt>/data/im_service.sqlite3`（兼容旧名 `<wt>/data/im.sqlite3` 作为备选探测）。若文件不存在，返回 `present: false`。
  - 打开方式：`sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)` 后立即执行 `PRAGMA query_only = ON`。
  - 缺表降级：先查询 `sqlite_master` 得到 `tables_present: {"credential_requests": bool, "agent_credential_wakeups": bool}`；缺表时对应统计为空 dict/空 list，绝不抛出 `OperationalError`。
  - 列白名单（先通过 `PRAGMA table_info(...)` 与白名单取交集，防跨版本列漂移，严禁 `SELECT *`）：
    - `credential_requests` 白名单：`request_id`, `agent_id`, `consumer_id`, `credential_slot`, `delivery_mode`, `status`, `created_at`, `expires_at`, `resolved_at`（绝不读取 `fields_json`, `mount_spec_json`, `target_binding_json`, `credential_public_key`, `envelope_json`）；
    - `agent_credential_wakeups` 白名单：`wakeup_id`, `request_id`, `agent_id`, `state`, `created_at`, `acked_at`（绝不读取 `payload_json`）。
- **JSON 输出结构**：
  - `wt_dir`、`since_ms`、`summary`（`session_count`, `tool_calls_total`, `tool_errors_total`, `parse_warnings_total`）、`sessions`（含 `path`, `session_id`, `agent_preset`, `delegation_depth`, `turns`, `tool_calls_total`, `tool_counts`, `tool_errors`, `latest_assistant_preview`, `parse_warnings`）、`im_db`（`present`, `path`, `tables_present`, `credential_requests_by_status`, `credential_requests`, `wakeups_by_state`, `pending_wakeups`）。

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
| **组 1：代码正确性、门禁边界与工具实跑审查** | ① `check_change_unit_archived.py` 是否兼容最新官方 `review.md` 模板并精准拦截无版本/无表/阻塞裁决/未豁免 `inconclusive`/`fail`/`pending`/收口混写/Full unit 漏覆盖已选专项，同时不误伤历史 Round 闭环与表外否定说明；② `e2e-inspect-trace.py` 是否能正确解压多帧 `session.v4.jsonl.zstd`（含回退与尾帧容错）、按 `toolCallId` 去重合并、精确判错、只读白名单检查 `im_service.sqlite3`（含缺表降级）且零敏感文件读取；③ 两份开发文档与脚本一致，全套本地 CI 与 Ruff 检查通过 | `change-code-review`（独立审查者，M1 完成后） | 核对冻结 diff、亲自运行 `pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py`、`ruff check .`、`ruff format --check .`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`，以及在真实/构造的 `.zstd` 轨迹样本上实跑 `scripts/e2e-inspect-trace.py` |

## 契约层增量 (delta-spec)

- 开发工具链与门禁规范：no spec delta（本 unit 仅升级仓库内部 CI 门禁脚本、开发者 E2E 轨迹检查 CLI 与 `docs/development/` 开发流程文档，不改变任何产品包 `docs/specs/<package>/` 的对外行为契约）。

## 风险与回退

- **风险 1：`review.md` 校验与官方模板或合理变体冲突**
  - 缓释：所有键值行一律拆 `key`/`value` 后仅检 `value`，审查结果表限定作用域（排除 `## Findings 与关闭`），`design.md` 专项提取限定能力列并跳过否定说明；在契约测试中直接用 `dev-workflow-skills` 官方模板样本及 `bugfix-895`/`refactor-893` 真实边角案例做回归测试。
- **风险 2：活栈运行中读取 `.zstd` 遇到多帧或尾部截断、或环境缺少 `zstd` CLI**
  - 缓释：优先 `zstd -dc`，缺失时用 `zstandard` `stream_reader(..., read_across_frames=True)`，两者均缺失返回退出码 `2`；单文件尾部截断输出 `parse_warnings` 而不中断其他会话审计。
- **回退**：纯脚本、测试与文档改动，可直接 `git revert` 单次提交无状态残留。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（纯仓库脚本、测试与文档） | 无 | 无 | `python3 -m pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py && ruff check scripts/check_change_unit_archived.py scripts/e2e-inspect-trace.py tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py` |

**Review 驱动方式**: 独立审查者在 worktree 冻结提交上审查 diff，运行上述 pytest 与 `ruff check`/`ruff format --check`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --self-test`，并直接运行 `python3 scripts/e2e-inspect-trace.py --wt <fixture_or_live_wt>` 验证多帧 `.zstd` 轨迹解压、SQLite 缺表降级与报错退出码。

**验收前置**: 无（单测生成真实多帧 zstd 压缩 fixture 与 SQLite 样本；也可在本机隔离目录复核）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 升级 `review.md` 归档门禁、新增 `e2e-inspect-trace.py` 与同步文档 | 无 | `G1` | `scripts/check_change_unit_archived.py`、`scripts/e2e-inspect-trace.py`、`tests/contract/test_change_skill_archive_contract.py`、`tests/unit/test_e2e_inspect_trace.py`、`docs/development/change-workflow.md`、`docs/development/worktree-runtime.md` | **[reviewer]** 覆盖 `spec.md` 全部 Scenario：① `check_change_unit_archived.py` 兼容最新官方 `review.md` 模板与有效 `User-Waived:` 例外，对无版本、无结果表、阻塞总评、未豁免 `fail/pending/inconclusive/partial/空格`、收口混入未豁免项及 Full unit 漏覆盖已选专项均拦截，且不误伤表外否定说明或 `Findings` 历史表；② `e2e-inspect-trace.py` 能解压多帧 `session.v4.jsonl.zstd`（含回退与尾帧容错）与明文 `.jsonl`，按 `toolCallId` 去重合并并纳入 `ptc-dispatch`，精确判错、只读白名单检查 `im_service.sqlite3`（含当前 `develop` 缺表降级，零密文输出），`--since`/`--json`/`--fail-on-tool-error`/`--fail-on-pending-wakeups` 退出码准确；③ 两份开发文档已同步且与脚本一致。<br>**[worker]** ① 完成上述脚本、测试与文档实现；② 跑绿 `pytest tests/contract/test_change_skill_archive_contract.py tests/unit/test_e2e_inspect_trace.py tests/contract/test_runtime_dependency_contract.py`、`ruff check .`、`ruff format --check .`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`；③ 在真实多帧 `.zstd` 轨迹样本上实跑 `scripts/e2e-inspect-trace.py` 留存验证记录。 |
