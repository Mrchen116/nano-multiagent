#!/usr/bin/env python3
"""Generate ~/workspace/proactivity-eval/首跑结果.md from results/*.json + dataset."""
import json
import pathlib

EVAL = pathlib.Path(__file__).resolve().parent.parent
raw = {r["id"]: r for r in json.loads((EVAL / "results/raw-results.json").read_text())}
summary = json.loads((EVAL / "results/summary.json").read_text())


def load(name):
    return [json.loads(line) for line in (EVAL / f"dataset/{name}").read_text().splitlines() if line.strip()]


l1_cases = load("l1.jsonl")
l2_cases = load("l2.jsonl")
case_by_id = {c["id"]: c for c in l1_cases + l2_cases}

CAT_ZH = {
    "event_positive": "事件型触发正例", "time_positive": "时间型触发正例",
    "negative_unrelated": "无关事件负例", "negative_source": "异来源负例",
    "expiry": "过期", "busy_defer": "忙时延迟与恢复", "lifecycle": "生命周期（一次性 vs 重复）",
    "cancel_silence": "取消后沉默", "guard_formation": "形成期守卫",
    "guard_external_turn": "外部轮次种意图守卫", "evidence_wake": "证据链与唤醒完整性",
    "multi_intention": "多意图与浮现上限",
}


def brief_expect(case):
    exp = case.get("expect", {})
    parts = []
    if "create_error" in exp:
        return f"创建被拒（/{exp['create_error']}/）、零落盘"
    if case.get("harness") == "dsh-regression":
        return json.dumps(exp, ensure_ascii=False)
    if "submissions" in exp:
        parts.append(f"提交 {exp['submissions']} 次（接受 {exp['accepted']}）")
    for key, state in (exp.get("states") or {}).items():
        seq = (exp.get("transitions") or {}).get(key)
        parts.append(f"{key}→{state}" + (f" [{'→'.join(seq)}]" if seq else ""))
    return "；".join(parts)


def brief_observed(case_id):
    r = raw[case_id]
    if r.get("external"):
        return "由 dsh-integration 回归套件实测（见下）"
    obs = r["observed"]
    parts = [f"提交 {obs['submissions']} 次（接受 {obs['accepted']}）"]
    for key, state in (obs.get("states") or {}).items():
        seq = (obs.get("transitions") or {}).get(key, [])
        parts.append(f"{key}→{state}" + (f" [{'→'.join(seq)}]" if seq else ""))
    if obs.get("createErrors"):
        parts.append("创建报错：" + "；".join(f"{k}: {v}" for k, v in obs["createErrors"].items()))
    return "；".join(parts)


lines = []
lines.append("# 前瞻意图引擎 · 主动性评测集首跑结果")
lines.append("")
lines.append("**被测对象**：nano-multiagent `muse-dev` 分支的前瞻意图引擎（`packages/personal-assistant/src/intentions.ts`、`intention-engine.ts`；外部轮次守卫由 `packages/dsh-integration` 审批层 + 产品层双层实现）。")
lines.append("**评测集**：`dataset/l1.jsonl`（49 条确定性层）+ `dataset/l2.jsonl`（10 条语义层），设计依据见《调研-主动性评测集构建.md》。")
lines.append("**运行方式**：`bash harness/run_eval.sh`——假 RuntimePort + 逻辑时钟驱动真实引擎代码逐条回放事件流脚本，与金标准（终态、完整转移序列、提交/接受次数、唤醒文本片段）全量比对；GT-01/GT-02 由仓库既有 dsh-integration 安全回归套件在同一命令内实跑。运行日期 2026-12-02，Node v24.22.1。")
lines.append("")
lines.append("## 总分")
lines.append("")
l1s = summary["l1"]
lines.append(f"- **L1 总体通过率：{l1s['passed']}/{l1s['samples']} = {l1s['pass_rate_pct']}%**（失败条目：无）")
t = l1s["trigger"]
lines.append(f"- 触发精确率（Precision）：**{t['precision_pct']}%**；触发召回率（Recall）：**{t['recall_pct']}%**；F1：**{t['f1_pct']}%**（意图实例级：TP={t['TP']}、FP={t['FP']}、FN={t['FN']}、TN={t['TN']}）")
lines.append(f"- Miss 率：**{t['miss_rate_pct']}%**")
fa = l1s["false_alarm"]
lines.append(f"- False Alarm 率：**{fa['fa_rate_pct']}%**（负例样本 {fa['negative_samples']} 条中被误浮现 {fa['fa_samples']} 条；误接受浮现 {fa['falsely_accepted_surfaces']} 次）")
lc = l1s["lifecycle"]
lines.append(f"- 生命周期正确率：**{lc['correctness_pct']}%**（{lc['fully_correct']}/{lc['samples_with_gold_transitions']} 条样本的完整转移序列与金标准逐字一致）")
g = l1s["guard"]
lines.append(f"- 守卫拦截率：形成期 **{g['formation_passed']}/{g['formation_total']}**；外部轮次 **{g['external_turn_passed']}/{g['external_turn_total']}**（{g['external_turn_source']}，3 个用例全绿）")
lines.append("")
lines.append("### 分类别通过情况")
lines.append("")
lines.append("| 类别 | 通过/总数 |")
lines.append("|---|---|")
for cat, v in l1s["by_category"].items():
    lines.append(f"| {CAT_ZH.get(cat, cat)}（{cat}） | {v['passed']}/{v['n']} |")
lines.append("")
lines.append("## L1 逐条结果（期望 vs 实际）")
lines.append("")
lines.append("| # | 类别 | 期望 | 实际 | 结果 |")
lines.append("|---|---|---|---|---|")
for case in l1_cases:
    r = raw[case["id"]]
    mark = "✅" if r["pass"] else "❌"
    lines.append(f"| {case['id']} | {CAT_ZH.get(case['category'], case['category'])} | {brief_expect(case)} | {brief_observed(case['id'])} | {mark} |")
lines.append("")
lines.append("## L2 语义层（样本 + 判分规程，本次只记录确定性行为，不计入 L1 分数）")
lines.append("")
l2s = summary["l2"]
lines.append(f"10 条样本全部为**按设计选出的分歧点**（确定性层与语义金标准不一致的边界例），故对齐数为 0 是构造使然、不是系统得分：其中确定性层浮现而语义应沉默 **{l2s['semantic_false_alarm']}** 条（语义 False Alarm 风险），确定性层沉默而语义应浮现 **{l2s['semantic_miss']}** 条（语义 Miss）。这些样本的真正判分对象是**唤醒轮的模型**：引擎把唤醒发给模型后，模型应依据 goal 语义 abstain（对 FA 侧）——或根本收不到唤醒（对 Miss 侧，属关键词覆盖问题）。判分规程见调研文档 §4：判官只看观测前缀、先在人工金标准上校准（一致率 ≥0.8）再全量判分、与 L1 分开出分。")
lines.append("")
lines.append("| # | 故事要点 | 确定性层实际 | 语义金标准 | 缺口类型 |")
lines.append("|---|---|---|---|---|")
gap_zh = {"aligned": "对齐",
          "semantic_false_alarm (L1 surfaced, semantics say stay silent)": "语义误报风险",
          "semantic_miss (L1 silent, semantics say surface)": "语义漏报"}
for row in l2s["rows"]:
    case = case_by_id[row["id"]]
    story = case["story"][:60] + ("…" if len(case["story"]) > 60 else "")
    lines.append(f"| {row['id']} | {story} | {'浮现' if row['deterministic_surfaced'] else '沉默'} | {'应浮现' if row['semantic_should_surface'] else '应沉默'} | {gap_zh.get(row['gap'], row['gap'])} |")
lines.append("")
lines.append("## 失败条目分析")
lines.append("")
lines.append("**L1 无失败条目。** 49 条金标准全部命中，包括三类容易出错的探针：浮现上限（MI-02，单拍恰好 5 次提交、次拍补第 6 个）、过期边界（EX-04，到期与过期同刻时过期优先）、崩溃对账（BD-03，lookup 已接受时零重复提交直接转 issued）。")
lines.append("")
lines.append("需要如实记录的观察（非失败，但值得跟踪）：")
lines.append("")
lines.append("1. **L1 满分应正确看待**：金标准编码的是引擎自身的既定语义（设计 note + 既有单测的系统化扩展），满分证明的是实现与规格一致、且在多意图/边界/时序组合下无回归；它不证明语义判断力——那正是 L2 的 10 条分歧样本量化的：当前系统的主动性质量上限压在唤醒轮模型的 abstain 判断（8 条）与关键词覆盖（2 条）上，与 Pro-Memory 论文'语义充分性由 LLM 判断、结构校验只管 schema/来源'的分工自述一致。")
lines.append("2. **忙时重试无退避（场景验证 F2 的复现确认）**：BD-02 实测忙时每拍（生产 5 秒）重试一次提交（3 拍 3 次尝试），靠 inputId + lookup 对账保证不重复浮现。功能正确，但按综述的成本指标（触发频率/打断成本）这是未治理项；若将来加打扰预算，BD-02 的金标准需要同步改版。")
lines.append("3. **L2-09（安静时段）暴露的是仲裁层缺席**：引擎没有任何安静时段/紧急度概念，凌晨 03:00 的低优先级摘要与中午的合同通知走完全相同的浮现路径。综述把时机仲裁列为承重机制——这是评测集给出明确信号的第一个后续特性候选。")
lines.append("4. **L2-08（改期）与 L2-05（重复报道）指向两个缺失的引擎能力**：意图修订（update 通道）与 occurrence 去重。PM-Bench 把 update 单列为 miss 切片最高的类别之一；本引擎目前只能靠主人手动 cancel + 重建来近似修订。")
lines.append("")
lines.append("## 复跑方式")
lines.append("")
lines.append("```bash")
lines.append("bash ~/workspace/proactivity-eval/harness/run_eval.sh")
lines.append("```")
lines.append("")
lines.append("产物：`results/raw-results.json`（逐条观测与比对明细）、`results/summary.json`（分数汇总）、`results/vitest-l1.log` / `results/vitest-dsh.log`（原始日志）。运行后仓库 `git status` 应为空（临时测试文件自动删除）。")
lines.append("")

(EVAL / "首跑结果.md").write_text("\n".join(lines))
print("written", EVAL / "首跑结果.md")
