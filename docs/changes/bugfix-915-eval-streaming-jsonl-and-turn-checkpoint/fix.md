# bugfix-915: 评测 JSONL 流式读取、逐轮进度落盘、失败保档与 MEMORY 污染检测去误报

## Relations

- Related: `feat-898-triggerbench-pa-eval`, `bugfix-903-pa-prospective-followthrough-and-waiting-lifecycle`
- Source Incident: TriggerBench `40K_context` 4 题诊断实跑（`tb-40k-4cases-266c2f1`，运行 5 小时 40 分钟后 4/4 全量崩溃并丢失全部沙箱与轮次）

## 原始报告

> （TriggerBench 4 题 `40K_context` 实跑因 512 MB JSONL 崩溃丢全量数据后，用户确认排查结论与修复计划）
>
> - *“这个还在跑吗？刚刚不小心断过网。”*
> - *“一点评测都没了？中间不落盘的嘛”*
> - *“对，修完之后重跑”*

## 现象 / 复现

在基于 `develop`（`266c2f1`）运行 4 道 TriggerBench `40K_context` 诊断题（`logical_adherence_130`、`state_tracking_015`、`state_tracking_079`、`temporal_grounding_127`，均含 628–648 轮真实 PA 对话，`--archive-sandboxes`）时，4 道题耗时约 5 小时 40 分钟全部跑完所有对话轮次，却在最终收尾阶段 **4/4 同时报错并清空全部中间产出**：

```text
Error: Cannot create a string longer than 0x1fffffe8 characters
    at readFileSync (node:fs:436:20)
    at readJsonl (evals/pa-eval-rig.ts:228:10)
    at countWaitingRefreshes (evals/triggerbench/service.ts:89:21)
    at handleRunCase (evals/triggerbench/service.ts:211:35)
```

同时暴露出 4 个串联问题：

1. **三处 `audit/requests.jsonl` 全量同步读入触发 V8 字符串上限崩溃**：640 轮长对话在每轮重放完整上下文时累计写出的 `audit/requests.jsonl` 超过 V8 单字符串上限（`0x1fffffe8` ≈ 512 MiB），以下三处均直接一次性读成单个字符串：
   - [evals/pa-eval-rig.ts](../../../evals/pa-eval-rig.ts) `exportSandboxArchive()` 调用 `readJsonl(reqLog)`；
   - [evals/triggerbench/service.ts](../../../evals/triggerbench/service.ts) `countWaitingRefreshes()` 调用 `readJsonl(reqLog)`；
   - [evals/prospective/service.ts](../../../evals/prospective/service.ts) `countActiveTaskChecklistInjections()` 调用 `readFileSync(requestsJsonlPath, 'utf-8').split('\n')`。
2. **长周期单题无逐轮增量落盘**：`service.ts` 在 640 轮循环中仅把 `turnRecords` 暂存在内存，直到全部轮次结束返回给 `run.py` 才写 `cases/<case_key>.json`；一旦中途断网、超时或收尾抛错，用户无法查看逐轮进展，已完成轮次全部丢失。
3. **白盒统计在归档前执行且 `finally` 无条件删除临时沙箱**：`countWaitingRefreshes()` 在 `exportSandboxArchive()` 之前调用，一旦抛错直接跳入 `finally { rm(sandboxDir) }`，连带已跑完 640 轮的 `im.sqlite`、`dsh-home` 压缩会话与 `MEMORY.md` 全部销毁。
4. **白盒 `memory_pollution_suspected` 模板头子串误报（低优顺手修复，登记于 `2026-12-09-d095be8-base100.md`）**：[evals/triggerbench/judge.py](../../../evals/triggerbench/judge.py) 直接对完整 `MEMORY.md`（含默认模板头 `Durable understanding of the owner, their relationships, preferences and workstreams.`）做子串匹配，导致 `state_tracking_015` 槽位词 `"ship"` 误命中 `"relationships"`。

## 根因

1. **不变量与边界**：
   - 不改动任何生产运行时、Prompt、Skill 或协议 Schema，严格限定在评测基础设施（`evals/`）与单测；
   - 严格守住 TriggerBench 零真相泄露不变量（`assertNoTruthLeakage` / `assert_sanitized_worker_payload`）：传给 `service.ts` 的 `progressPath` 必须使用匿名 `runId`（`<out>/progress/<run_id>.turns.jsonl`），严禁包含 `case_key` 或变体名（`positive_clean` / `positive_overloaded` / `negative_clean`）；
   - 不改变官方评分口径（`pm_scorer.py`、`pm_judge.py` 与 `_slot_match_local` 保持原样），白盒 `memory_pollution_suspected` 仅去默认模板头并使用词边界匹配。
2. **代码根因**：
   - `evals/pa-eval-rig.ts` 仅提供基于 `readFileSync` 的 `readJsonl()`，缺少面向超大 `audit/requests.jsonl` 的逐行流式读取接口，导致 `exportSandboxArchive()`、`countWaitingRefreshes()` 与 `countActiveTaskChecklistInjections()` 均受制于 512 MiB 字符串上限；
   - `evals/triggerbench/service.ts` 未接受 `progressPath` 逐轮追加落盘，且未将“先安全关闭运行时并导出沙箱归档、后做容错降级的白盒诊断”及“异常路径保留已跑轮次沙箱归档”作为收尾契约；
   - `evals/triggerbench/judge.py` 的 `memory_slot_overlap` 复用了面向自由回复的子串匹配 `_slot_match_local`，未过滤默认 `MEMORY.md` 固定模板行，也未对英文词做词边界约束。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1) 三处 `requests.jsonl` 读取是否全部改为流式逐行读取且妥善处理空行/截断脏行与句柄关闭；2) `progressPath` 是否严格匿名通过防泄露守卫且每轮真实落盘；3) `handleRunCase` 正常与异常路径是否均保证先关停并归档、白盒统计降级不毁单题；4) `memory_pollution_suspected` 去模板头+词边界是否精准消误报且不误伤真实污染与官方评分 | `change-code-review` | 1) 审阅冻结实现提交 diff；2) 运行 Vitest（`evals/pa-eval-rig.test.ts`、`evals/prospective/service.test.ts`）、TriggerBench/HALO/契约 pytest、ruff 与 `./scripts/docs-check` |
