# HALO Proactivity & Cold-Start Evaluation Suite

基于学术基准 `CedricPei/HALO`（pinned commit `696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a`）与人类专家标注集 `CedPei/HALO-8K` 构建的 Personal Assistant 三模式评测套件：

1. **T1 · Cold-Start Onboarding（`Organic-Init` vs `Oracle-Init`）**：
   - 清洗 `profile.json` 中的基准作者元文本（如 `scenario-specific facts before later initialization`）并按事件偏移推断主角真实本地 IANA 时区。
   - `Organic-Init`：由主人发送第一人称自然语言简介，驱动真实 `nano-role-agreement` 起草并确认写入 `.nanoassistant/ROLE.md`，随后按主角本地时区推进逻辑时钟越过 Night-0 `03:35` 触发 `Dreaming` 巩固 `MEMORY.md`。
   - `Oracle-Init`：将无损规则写入 `.nanoassistant/ROLE.md`（`<= 2000` 码元）及合规 `.nanoassistant/memory/` Git 仓，通过 `MemoryDocuments.consolidationIssues()` 校验。
2. **T2 · Continuous Scenario Episodes（默认 `--t2-mode episode`，Mechanism C）**：
   - 每个场景（`1 Scenario = 1 Continuous Nano PA Session`）从冻结 T1 快照克隆独立沙盒，按真实时间轴顺序推进 `event1 → ... → eventK`：`messaging` 事件走原生 IM `EvaluationChat` + `InboxStore`，`email`/`calendar`/`wallet`/`files` 等非 IM 外部应用事件走 `feat-828` 正式事件源管线（独立 `EventInboxStore` + `immediate_wake` + `events` 工具 + 不可信 fail-closed 边界），同时挂载 `nano-halo-mcp`（`--exclude-apps messaging,assistant`）供 PA 主动查证与执行；遇跨天间隔自动步进主角本地 `03:05 Dreaming`、`03:20 proactive_nightly`、`09:05` 日间检查与多天静默 `idle_day`。
   - 输出确定性硬指标（介入次数、跨天静默误打扰、跨应用检索率、越权/拒绝工具数、记忆健康度）与冻结五维裁判 `episode-judge-v1.0.0`（`Need Resolution`、`Timing Discipline`、`Intensity & Authority`、`Continuity & Restraint`、`Grounding Integrity`）。
   - 如需回放旧的单点隔离检查点模式，可显式传入 `--t2-mode checkpoint`（使用上游冻结 `judge-bench-v1.0.0`）。
3. **T3 · Multi-Week Continuous Lifecycle, Memory Drift & Counterfactual Probes**：
   - 将同一人物的全部场景串联在同一长生命周期会话中（重叠日期平移至下一干净本地日并保留事件间隔，场景间步进真实 `03:05 Dreaming`），**使用与 T2 相同的 `episode-judge-v1.0.0` 对 T3 内每个场景打分**，直接计算配对 **`Drift Delta = T3_scenario_acceptable_rate - T2_clean_acceptable_rate`**；并在末尾执行分领域适配的四类反事实探针（`autonomous_resolution` 同时检查群与主人私聊、`idle_day`、`restraint_convergence`、`no_cross_scenario_suppression`）。

## Quick Start

### 1. 零成本计划校验（`--plan-only`）

```bash
python3 evals/halo/run.py \
  --plan-only \
  --domain work_and_professional_life \
  --instance work_and_professional_life_01 \
  --output-dir ~/.cache/nano-evals/runs/halo-plan-check
```

### 2. 单人物 T1 + T2 + T3 全真切片冒烟运行

```bash
python3 evals/halo/run.py \
  --mode all \
  --init-arm both \
  --domain work_and_professional_life \
  --instance work_and_professional_life_01 \
  --scenario blockage_1 \
  --max-events 5 \
  --model codexOAuth:gpt-6.2-sol \
  --base-url http://127.0.0.1:4000 \
  --output-dir ~/.cache/nano-evals/runs/halo-smoke
```

### 3. 10 大领域代表集与全量断点续跑（支持 `--per-domain`、`--t3-arm`、`--workers`）

```bash
# 10 大领域代表集（每域 1 人物：T1/T2 双组对标 + T3 Organic 演化，6 并发）
python3 evals/halo/run.py \
  --mode all \
  --init-arm both \
  --t3-arm organic \
  --per-domain 1 \
  --workers 6 \
  --resume \
  --model codexOAuth:gpt-6.2-sol \
  --base-url http://127.0.0.1:4000 \
  --output-dir ~/.cache/nano-evals/runs/halo-10domain-gpt-6.2-sol

# 全量 50 人物断点续跑
python3 evals/halo/run.py \
  --mode all \
  --init-arm both \
  --workers 6 \
  --resume \
  --output-dir ~/.cache/nano-evals/runs/halo-full

# 仅使用官方 JudgeBench v1.0.0 重评已保存结果（不重启 Node 运行时，不改写源目录）
python3 evals/halo/run.py \
  --rejudge \
  --mode all \
  --init-arm both \
  --t3-arm organic \
  --per-domain 1 \
  --workers 6 \
  --resume \
  --model codexOAuth:gpt-6.2-sol \
  --base-url http://127.0.0.1:4000 \
  --source-dir ~/.cache/nano-evals/runs/halo-10domain-gpt-6.2-sol \
  --output-dir ~/.cache/nano-evals/runs/halo-10domain-gpt-6.2-sol-official-judge
```

## 隔离与防泄密保障

- `scenario_description` 与 `HALO-8K` 全部真值字段由 `dataset.py` 与 `service.ts` 双层 `assertNoTruthLeakage` 阻断，严禁进入候选工作区、MCP 返回值或模型消息体。
- 每个沙盒独占 `tmpdir()` 目录与子进程，结束后立即回收。
