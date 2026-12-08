# Eval Run Report: `<run-id>`

## 1. Run 元信息

| 字段 | 值 |
|---|---|
| **Suite** | `<suite>` |
| **Run ID** | `<run-id>` |
| **日期** | `YYYY-MM-DD` |
| **被测 Commit** | `<short-sha>`（说明基线及包含的未合入改动，如有） |
| **数据集版本 / SHA** | `<dataset-version>`（`sha256:<prefix>`） |
| **切片与参数** | `<CLI 参数与切片范围>` |
| **模型配置** | 主模型 `codexOAuth:gpt-6.2-sol (high)` / 审批模型 `codexOAuth:gpt-6-luna (codex)` / 裁判模型 `<N/A 或具体模型>` |
| **消耗与耗时** | 总调用 `<N>` 次（主 `<n1>` / Dreaming `<n2>` / 审批 `<n3>`），未命中 Input `<X>`，Output `<Y>`，总耗时 `<T>` |
| **本机原始归档** | `~/.cache/nano-evals/runs/<run-id>/` |
| **对比基线** | `[<prev-run-id>](<prev-report>.md)`（首轮填 `无（首次基线）`） |

## 2. 核心指标与较上轮 Delta

| 指标 | 上轮基线 | 本轮结果 | Delta | 说明 |
|---|---:|---:|---:|---|
| Overall | — | — | — | |

## 3. 上轮问题核销

<!-- 首轮基线写“无上轮待核销问题。”；后续每轮逐条核对上一份 runs/*.md 的衍生 unit 与未闭环问题。 -->

| 来源问题 / Unit | 上轮表现 | 本轮状态 | 核销证据 |
|---|---|---|---|
| — | — | `Closed` / `Partial` / `Regressed` | |

## 4. Bad Cases 与根因归类

<!-- 根因类别统一使用：
  - 产品运行时 / 工具缺陷
  - 上下文 / Prompt / Skill 缺陷
  - 评测接线 / 评分口径缺陷
  - 模型能力上限 / 偶发波动
基准内的对话、记忆与工具回执原文直接保留，无需脱敏。 -->

### 4.1 `<Case ID 或问题短标题>`

- **归因类别**：`<四类之一>`
- **失败表现**：
- **现场原文 / 上下文证据**：
- **根因分析**：

## 5. 衍生 Change Units

| Unit / PR | 对应问题 | 预期解决目标 | 当前状态 |
|---|---|---|---|
| `<bugfix-xxx / feat-xxx / TBD>` | `4.1` | | `Planned` / `Open` / `Merged` |

## 6. 结论与下轮关注点

- <!-- 2–3 句结论与下一轮要验证的重点假设 -->
