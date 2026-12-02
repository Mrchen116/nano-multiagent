# 主动性评测集（Proactivity Evaluation Set）

针对本 change 的前瞻意图引擎（`packages/personal-assistant` 的 `IntentionStore` /
`IntentionEngine`，以及 `packages/dsh-integration` 的外部轮次审批守卫）构建的
行为评测集。设计方法与来源调研见 `调研-主动性评测集构建.md`（参考 PM-Bench、
ProactiveBench、TriggerBench 的公开设计：分类法先行、正负例对称构造、
False Alarm 与 Miss 等权计分、金标准可回放）。

## 结构

- `dataset/l1.jsonl` — L1 确定性层：事件脚本 + 金标准（终态、完整生命周期
  转移序列、提交/接受次数、唤醒文本片段），可全自动判定。
- `dataset/l2.jsonl` — L2 语义层：语义相近但不应触发、或语义隐含应当触发的
  分歧点样本，作为能力缺口清单保存，不做自动打分。
- `harness/run_eval.sh` — 一键运行：把 `proactivity-eval.test.ts` 临时复制进
  `packages/personal-assistant/tests/` 以真实引擎代码回放 L1 全部样本，再跑
  `packages/dsh-integration` 的 external-event-security 套件（覆盖外部轮次
  守卫样本），最后由 `score.mjs` 汇总到 `results/summary.json`。运行结束会
  删除临时测试文件，仓库工作区保持干净。
- `harness/build_dataset.py` — 数据集生成脚本（样本定义即代码，可复现生成）。
- `harness/make_report.py` — 由 `results/` 生成人类可读报告。
- `results/` — 最近一次运行的评分汇总（`summary.json` / `summary-print.txt`）、
  原始回放结果（`raw-results.json`）与守卫套件结果（`dsh-guard.json`）。
- `首跑结果.md` — 首跑（2026-12-02，L1 49 条时）的完整报告，保留作历史记录。

## 运行

```bash
bash docs/changes/feat-852-prospective-intention-evolution/evaluation/harness/run_eval.sh
```

路径全部相对仓库根解析，无外部依赖路径。

## 最新结果（随 feat-852 演进后）

- L1：**53/53 通过**，Precision / Recall / F1 均为 100%，False Alarm 率 0%，
  Miss 率 0%，生命周期转移序列正确率 100%。
- 守卫：形成期 6/6；外部轮次 2/2（dsh-integration 安全套件 3 个用例全绿）。

数据集从首跑的 L1 49 + L2 10 演进为 L1 53 + L2 7：L2 原指出的三个能力缺口
（意图修订、occurrence 去重、安静时段仲裁）与忙时退避已由 feat-852 实现，
对应用例转为 L1 确定性样本；剩余 L2 样本为语义判断类分歧点。

## 口径说明

L1 全绿证明的是「引擎行为与规格一致」（确定性触发、生命周期、守卫），
不等于语义判断力——「语义相近的事件该不该触发」由 L2 层刻画，目前仅作
分歧点清单、未自动打分。评测集最初在仓库外构建与运行，本目录为应作者
要求纳入本 change 的版本，harness 路径已改为仓库相对路径并在此处复跑通过。
