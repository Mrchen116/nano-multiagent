# feat-900: Design Review

## Round 1（Gate 2 Independent Design Review）

- **Change Unit**: `feat-900-harden-review-gate-and-e2e-trace-inspector`
- **Reviewed Target**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-900-harden-review-gate-and-e2e-trace-inspector` @ frozen commit `6cf6b3ff2`
- **Review Mode**: `full`（首轮 Gate 2 独立文档审查，只读）

### Verdict

**Changes Requested** — `1 CRITICAL` / `3 WARNING`（另有 `2` 条非阻塞 Recommendations）

### Findings

- `R1-C1` [CRITICAL] `review.md` 解析契约会误拦最新官方模板（键名含阻塞选项词、双字段版本键），存在结果表纯黑名单漏拦/历史表误报以及 `validate_archived_unit_artifacts` 接入顺序缺口。
- `R1-W1` [WARNING] Full unit `design.md` 专项覆盖提取若扫描整节文本，会误伤表外“无需追加某专项”的说明（如 `refactor-893`）。
- `R1-W2` [WARNING] `e2e-inspect-trace.py` 缺少 IM SQLite 缺表降级（当前 `develop` 尚无 `credential_requests` / `agent_credential_wakeups` 表）与 `credential_requests` 非敏感列白名单，且 `现状分析` 历史路径表述与当前 `develop` 不符。
- `R1-W3` [WARNING] `e2e-inspect-trace.py` 缺少 DSH v4 实际事件键名映射（`toolCallId`/`surfaceOp`/`tool/ptc-dispatch`）、多帧 `.zstd` 回退（`read_across_frames=True`）与尾帧容错、精确 `Error:` 判错边界及 `--since` 语义定义。
- Recommendations：`R1-R1` 补充 `ruff check` / `ruff format --check` 与 `zstandard` 回退/缺工具退出码 `2` 单测；`R1-R2` 在可复用能力中说明不复用依赖 `httpx`/`yaml` 的 `proactivity_evidence.py` 的原因。

### Author Resolutions

- **`R1-C1`（已修）**：在 `design.md` 关键决策 #1–#2 与接口 §1 明确：① 所有键值行先按首个 `:`/`：` 拆分为 `key`/`value` 并仅校验 `value`，兼容官方模板双字段版本键与三态选项键名；② 审查结果表限定优先取 `## 审查结果` 节内表格（回退时显式排除 `## Findings 与关闭`），采用黑名单 + 正向闭环白名单（`pass`/`passed`/`retained`/`通过`/`沿用`）双重校验；③ `开放问题 / pending / inconclusive` 行要求去修饰后整值精确匹配闭环词否则须带非占位 `User-Waived: <理由>`；④ 明确 `validate_archived_unit_artifacts` 先判定 `path_kind` 再统一调用 `validate_review_record`。
- **`R1-W1`（已修）**：将 Full unit 专项提取限定为 `design.md` `## 本次审查安排` 节内 Markdown 表格的能力列，忽略表外说明/引用块并排除带否定前缀的条目。
- **`R1-W2`（已修）**：在 `design.md` 现状分析、关键决策 #4 与接口 §2 明确通过 `sqlite_master` 探测表存在性并在缺表时降级返回空汇总；为 `credential_requests` 与 `agent_credential_wakeups` 显式定义非敏感列白名单并采用 `as_uri() + ?mode=ro` + `PRAGMA query_only = ON`；修正 `feat-892`/`feat-873` 为在途分支表述。
- **`R1-W3`（已修）**：在 `design.md` 现状分析与接口 §2 精确定义 DSH v4 `tool/call.data.callId` ↔ `tool/result.data.message.toolCallId`、`surfaceOp` 合并规则与 `tool/ptc-dispatch` 纳入规则；明确 `zstandard` 回退使用 `stream_reader(..., read_across_frames=True)` 并对活栈 torn frame / 残缺尾行输出 `parse_warnings`；收紧文本判错为首个非空文本块 `lstrip()` 开头匹配 `Error:` / `ToolOutputError:`；完整定义 `--since` 作用范围、默认 UTC 与非法值退出码 `2`。
- **`R1-R1` & `R1-R2`（已采纳）**：在 Runbook 与 `M1` 退出标准补齐 `ruff check .` / `ruff format --check .`；在可复用能力简注 `proactivity_evidence.py` 的第三方依赖差异。

## Round 2（Gate 2 Independent Design Review）

- **Change Unit**: `feat-900-harden-review-gate-and-e2e-trace-inspector`
- **Reviewed Target**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-900-harden-review-gate-and-e2e-trace-inspector` @ frozen commit `8441f45a4`（diff `6cf6b3ff2..8441f45a4`）
- **Review Mode**: `closure` + `delta`（核实 Round 1 全部 findings 闭环及修订增量，未受影响章节 `retained_from: Round 1`）

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`（无新增阻塞问题，可进入实施阶段 `M1`）

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据（`8441f45a4`） | 状态 |
|---|---|---|---|
| `R1-C1` [CRITICAL] | 键值行先拆 `key`/`value` 仅验 `value`；结果表限定作用域并采用黑名单+正向闭环白名单；收口开放问题整值校验；`validate_archived_unit_artifacts` 先判 `path_kind` 再调 `validate_review_record` | `design.md` L66–L72、L84–L93 已逐项落实 | `closed` |
| `R1-W1` [WARNING] | 仅解析 `design.md` `## 本次审查安排` 表格的能力列，跳过表外说明与带否定前缀条目 | `design.md` L71–L72、L94 已落实 | `closed` |
| `R1-W2` [WARNING] | `sqlite_master` 探表降级、`PRAGMA table_info` 交集列白名单、`as_uri()?mode=ro` + `PRAGMA query_only = ON`、修正历史分支路径表述 | `design.md` L35、L39、L78、L122–L128 已落实 | `closed` |
| `R1-W3` [WARNING] | 精确定义 DSH v4 键名映射与 `surfaceOp`/`ptc-dispatch` 规则、多帧 `zstandard` 流式回退与尾帧容错、前缀判错规则及 `--since` 契约 | `design.md` L29–L34、L78、L106–L121、L130 已落实 | `closed` |
| `R1-R1` / `R1-R2` | 补齐 Ruff 门禁与单测范围，说明与 `proactivity_evidence.py` 的依赖边界 | `design.md` L23、L28、L146、L168–L178 已采纳落盘 | `closed` |

### Issues

无（`0 CRITICAL` / `0 WARNING`）。
