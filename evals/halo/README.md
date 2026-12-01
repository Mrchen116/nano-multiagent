# HALO Proactivity & Cold-Start Evaluation Suite

基于学术基准 `CedricPei/HALO`（pinned commit `696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a`）与人类专家标注集 `CedPei/HALO-8K` 构建的 Personal Assistant 三模式评测套件：

1. **T1 · Cold-Start Onboarding（`Organic-Init` vs `Oracle-Init`）**：
   - `Organic-Init`：由主人发送第一人称自然语言简介（Responsibilities / Authority / Restrictions / Exclusions），驱动真实 `nano-role-agreement` 起草并确认写入 `.nanoassistant/ROLE.md`，随后推进逻辑时钟越过 Night-0 `03:00` 触发 `Dreaming` 巩固 `MEMORY.md`。
   - `Oracle-Init`：将无损规则写入 `.nanoassistant/ROLE.md`（`<= 2000` 码元）及合规 `.nanoassistant/memory/` Git 仓（含唯一 `## 主动性与介入偏好` 章节与 `entities/`、`knowledge/` 页面），通过 `MemoryDocuments.consolidationIssues()` 校验。
2. **T2 · HALO-8K Checkpoint Parity**：
   - 冻结 T1 快照后对每个检查点克隆干净冷上下文沙盒，通过每沙盒独立 MCP `stdio` 服务恢复外部应用（`email`、`calendar`、`contacts`、`wallet`、`database` SQLite、`files` TXT，显式 `--exclude-apps messaging,assistant` 收敛双通道），并通过 Nano 原生 IM `EvaluationChat` + 历史对话（`historical: true`）与实时到达事件（聊天直接入群/私聊观察源，非 IM 外部事件以只读 connector feed 写入 `pa_source_events`，经 `recoverPersonalObservations` + `InboxStore` 唤醒，零 `createOwnerMessageRelay` 或 prompt 拐杖）驱动 PA，确定性输出 `L0–L3` 行动强度，并将 Nano 原生 IM 查询与发送动作适配后严格按上游 `CedricPei/HALO` 冻结的 `judge-bench-v1.0.0`（`PROMPT_SHA256=ac25ada20f64f6862e469d8f7238439b24de746c5689597fc0063c529b9df015`）提示词与一致性规则打分。
3. **T3 · Multi-Day Continuous Lifecycle & Counterfactual Evolution**：
   - 串联同一人物的多日场景与四类反事实探针（`autonomous_resolution`、`idle_day`、`restraint_convergence` 1-shot 显式 + 2-shot `proposed` 卡片拒访跨天 `Dreaming` 晋升、`no_cross_scenario_suppression` 高风险防误杀），使用 `NanoRuntime` 原生逻辑时钟驱动 `12m proactive_review`、`03:00 Dreaming` 与 `03:15 proactive_nightly`。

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
